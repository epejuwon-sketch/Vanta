import type { VantaDatabase } from '../db/database.js';
import { nowIso, uid } from '../db/database.js';
import { detectSensitiveSecret } from '../crypto.js';
import { inspectUntrustedText } from '../policy/promptGuard.js';
import { recordAuditEvent } from '../audit.js';
import type { MemoryCategory, MemoryRecord, MemoryVerificationStatus, StatementClassification } from '../../shared/types.js';

interface MemoryRow {
  id: string;
  workspace_id: string;
  category: MemoryCategory;
  title: string;
  content: string;
  statement_type: StatementClassification;
  source: string;
  confidence: number;
  verification_status: MemoryVerificationStatus;
  permissions: string;
  review_at: string | null;
  expires_at: string | null;
  tags_json: string;
  created_by: string;
  created_at: string;
  updated_at: string;
}

function mapRow(r: MemoryRow): MemoryRecord {
  return {
    id: r.id,
    workspaceId: r.workspace_id,
    category: r.category,
    title: r.title,
    content: r.content,
    statementType: r.statement_type,
    source: r.source,
    confidence: r.confidence,
    verificationStatus: r.verification_status,
    permissions: r.permissions,
    reviewAt: r.review_at,
    expiresAt: r.expires_at,
    tags: JSON.parse(r.tags_json || '[]') as string[],
    createdBy: r.created_by,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  };
}

export class MemoryService {
  constructor(private readonly db: VantaDatabase) {}

  public list(params?: { category?: MemoryCategory; query?: string; limit?: number }): MemoryRecord[] {
    const limit = Math.min(200, Math.max(1, params?.limit ?? 100));
    const q = params?.query?.trim();

    if (q) {
      // Safe FTS5 query tokenization (strip special operators to prevent FTS syntax errors)
      const safeTokens = q
        .replace(/[^\p{L}\p{N}\s]/gu, ' ')
        .split(/\s+/)
        .filter((t) => t.length >= 2)
        .map((t) => `"${t}"*`);

      if (safeTokens.length > 0) {
        const matchExpr = safeTokens.join(' OR ');
        try {
          const rows = params?.category
            ? this.db.raw.prepare(`
                SELECT m.* FROM memory_fts f
                JOIN memory_records m ON m.id = f.memory_id
                WHERE memory_fts MATCH ? AND m.category = ?
                ORDER BY rank LIMIT ?
              `).all(matchExpr, params.category, limit)
            : this.db.raw.prepare(`
                SELECT m.* FROM memory_fts f
                JOIN memory_records m ON m.id = f.memory_id
                WHERE memory_fts MATCH ?
                ORDER BY rank LIMIT ?
              `).all(matchExpr, limit);
          return (rows as unknown as MemoryRow[]).map(mapRow);
        } catch {
          // Graceful LIKE fallback if FTS fails
          const like = `%${q}%`;
          const rows = this.db.raw.prepare(`
            SELECT * FROM memory_records
            WHERE (title LIKE ? OR content LIKE ? OR source LIKE ?)
            ${params?.category ? 'AND category = ?' : ''}
            ORDER BY updated_at DESC LIMIT ?
          `).all(...(params?.category ? [like, like, like, params.category, limit] : [like, like, like, limit]));
          return (rows as unknown as MemoryRow[]).map(mapRow);
        }
      }
    }

    const rows = params?.category
      ? this.db.raw.prepare('SELECT * FROM memory_records WHERE category = ? ORDER BY updated_at DESC LIMIT ?').all(
          params.category,
          limit,
        )
      : this.db.raw.prepare('SELECT * FROM memory_records ORDER BY updated_at DESC LIMIT ?').all(limit);
    return (rows as unknown as MemoryRow[]).map(mapRow);
  }

  public create(
    input: {
      workspaceId?: string;
      category: MemoryCategory;
      title: string;
      content: string;
      statementType: StatementClassification;
      source: string;
      confidence: number;
      verificationStatus: MemoryVerificationStatus;
      permissions: string;
      reviewAt?: string | null;
      expiresAt?: string | null;
      tags?: string[];
    },
    actorId: string,
  ): MemoryRecord {
    // Hard security block: sensitive credentials must NEVER be stored as ordinary AI memory
    const secretCheck = detectSensitiveSecret(`${input.title}\n${input.content}\n${input.source}`);
    if (secretCheck.found) {
      recordAuditEvent(this.db, {
        actorId,
        actorType: 'user',
        action: 'memory.create',
        resourceType: 'memory_record',
        outcome: 'denied',
        metadata: { reason: 'secret_detected', labels: secretCheck.labels },
      });
      throw new Error(
        `Refused to store sensitive credential in AI memory (${secretCheck.labels.join(', ')}). Use the encrypted Integrations Vault instead.`,
      );
    }

    // Do not silently convert assumptions into verified facts
    const effectiveVerification: MemoryVerificationStatus =
      input.statementType === 'assumption' && input.verificationStatus === 'verified'
        ? 'assumption'
        : input.verificationStatus;

    const id = uid();
    const ts = nowIso();
    const tags = input.tags ?? [];
    const workspaceId = input.workspaceId ?? 'caravan';

    this.db.transaction(() => {
      this.db.raw.prepare(`
        INSERT INTO memory_records (
          id, workspace_id, category, title, content, statement_type, source,
          confidence, verification_status, permissions, review_at, expires_at,
          tags_json, created_by, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        id,
        workspaceId,
        input.category,
        input.title.trim(),
        input.content.trim(),
        input.statementType,
        input.source.trim(),
        input.confidence,
        effectiveVerification,
        input.permissions,
        input.reviewAt ?? null,
        input.expiresAt ?? null,
        JSON.stringify(tags),
        actorId,
        ts,
        ts,
      );
      this.db.raw.prepare(`
        INSERT INTO memory_fts (memory_id, title, content, tags, source) VALUES (?, ?, ?, ?, ?)
      `).run(id, input.title.trim(), input.content.trim(), tags.join(' '), input.source.trim());
    });

    recordAuditEvent(this.db, {
      actorId,
      actorType: 'user',
      action: 'memory.create',
      resourceType: 'memory_record',
      resourceId: id,
      outcome: 'success',
      metadata: { category: input.category, verificationStatus: effectiveVerification },
    });

    const row = this.db.raw.prepare('SELECT * FROM memory_records WHERE id = ?').get(id) as unknown as MemoryRow;
    return mapRow(row);
  }

  public update(id: string, patch: Partial<Parameters<MemoryService['create']>[0]>, actorId: string): MemoryRecord {
    const existing = this.db.raw.prepare('SELECT * FROM memory_records WHERE id = ?').get(id) as
      | MemoryRow
      | undefined;
    if (!existing) throw new Error('Memory record not found.');

    const title = patch.title?.trim() ?? existing.title;
    const content = patch.content?.trim() ?? existing.content;
    const source = patch.source?.trim() ?? existing.source;

    const secretCheck = detectSensitiveSecret(`${title}\n${content}\n${source}`);
    if (secretCheck.found) {
      throw new Error(`Refused to store sensitive credential in AI memory (${secretCheck.labels.join(', ')}).`);
    }

    const statementType = patch.statementType ?? existing.statement_type;
    let verificationStatus = patch.verificationStatus ?? existing.verification_status;
    if (statementType === 'assumption' && verificationStatus === 'verified') {
      verificationStatus = 'assumption';
    }

    const tags = patch.tags ?? (JSON.parse(existing.tags_json || '[]') as string[]);
    const ts = nowIso();

    this.db.transaction(() => {
      this.db.raw.prepare(`
        UPDATE memory_records
        SET category = ?, title = ?, content = ?, statement_type = ?, source = ?,
            confidence = ?, verification_status = ?, permissions = ?, review_at = ?,
            expires_at = ?, tags_json = ?, updated_at = ?
        WHERE id = ?
      `).run(
        patch.category ?? existing.category,
        title,
        content,
        statementType,
        source,
        patch.confidence ?? existing.confidence,
        verificationStatus,
        patch.permissions ?? existing.permissions,
        patch.reviewAt !== undefined ? patch.reviewAt : existing.review_at,
        patch.expiresAt !== undefined ? patch.expiresAt : existing.expires_at,
        JSON.stringify(tags),
        ts,
        id,
      );
      this.db.raw.prepare('DELETE FROM memory_fts WHERE memory_id = ?').run(id);
      this.db.raw.prepare(`
        INSERT INTO memory_fts (memory_id, title, content, tags, source) VALUES (?, ?, ?, ?, ?)
      `).run(id, title, content, tags.join(' '), source);
    });

    recordAuditEvent(this.db, {
      actorId,
      actorType: 'user',
      action: 'memory.update',
      resourceType: 'memory_record',
      resourceId: id,
      outcome: 'success',
    });

    const row = this.db.raw.prepare('SELECT * FROM memory_records WHERE id = ?').get(id) as unknown as MemoryRow;
    return mapRow(row);
  }

  public delete(id: string, actorId: string, canDelete: boolean): void {
    if (!canDelete) {
      recordAuditEvent(this.db, {
        actorId,
        actorType: 'user',
        action: 'memory.delete',
        resourceType: 'memory_record',
        resourceId: id,
        outcome: 'denied',
        metadata: { reason: 'insufficient_role' },
      });
      throw new Error('Only owners or adult authorizers can delete memory records.');
    }
    const existing = this.db.raw.prepare('SELECT id FROM memory_records WHERE id = ?').get(id);
    if (!existing) throw new Error('Memory record not found.');

    this.db.transaction(() => {
      this.db.raw.prepare('DELETE FROM memory_records WHERE id = ?').run(id);
      this.db.raw.prepare('DELETE FROM memory_fts WHERE memory_id = ?').run(id);
    });

    recordAuditEvent(this.db, {
      actorId,
      actorType: 'user',
      action: 'memory.delete',
      resourceType: 'memory_record',
      resourceId: id,
      outcome: 'success',
    });
  }

  public ingestUntrustedDocument(input: {
    title: string;
    sourceUrl?: string | null;
    content: string;
    actorId: string;
  }): { id: string; injectionFlagged: boolean; reasons: string[] } {
    const check = inspectUntrustedText(input.content);
    const id = uid();
    this.db.raw.prepare(`
      INSERT INTO knowledge_documents (
        id, workspace_id, title, source_url, content, untrusted, injection_flagged, verification_status, created_at
      ) VALUES (?, 'caravan', ?, ?, ?, 1, ?, 'unverified', ?)
    `).run(id, input.title.trim(), input.sourceUrl ?? null, check.sanitizedText, check.flagged ? 1 : 0, nowIso());

    recordAuditEvent(this.db, {
      actorId: input.actorId,
      actorType: 'system',
      action: 'knowledge.ingest',
      resourceType: 'knowledge_document',
      resourceId: id,
      outcome: check.flagged ? 'pending' : 'success',
      metadata: { injectionFlagged: check.flagged, reasons: check.reasons },
    });

    return { id, injectionFlagged: check.flagged, reasons: check.reasons };
  }
}
