import type { DatabaseAdapter } from '../db/types.js';
import { nowIso, parseJsonField, uid } from '../db/types.js';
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
  confidence: unknown;
  verification_status: MemoryVerificationStatus;
  permissions: string;
  review_at: unknown;
  expires_at: unknown;
  tags_json: unknown;
  created_by: string;
  created_at: unknown;
  updated_at: unknown;
}

export class MemoryService {
  constructor(private readonly db: DatabaseAdapter) {}

  private mapRow(r: MemoryRow): MemoryRecord {
    return {
      id: r.id,
      workspaceId: r.workspace_id,
      category: r.category,
      title: r.title,
      content: r.content,
      statementType: r.statement_type,
      source: r.source,
      confidence: this.db.toNum(r.confidence),
      verificationStatus: r.verification_status,
      permissions: r.permissions,
      reviewAt: this.db.toIso(r.review_at),
      expiresAt: this.db.toIso(r.expires_at),
      tags: parseJsonField<string[]>(r.tags_json, []),
      createdBy: r.created_by,
      createdAt: this.db.toIso(r.created_at) ?? nowIso(),
      updatedAt: this.db.toIso(r.updated_at) ?? nowIso(),
    };
  }

  public async list(params?: { category?: MemoryCategory; query?: string; limit?: number }): Promise<MemoryRecord[]> {
    const limit = Math.min(200, Math.max(1, params?.limit ?? 100));
    const q = params?.query?.trim();

    if (q) {
      if (this.db.dialect === 'postgres') {
        const rows = params?.category
          ? await this.db.query<MemoryRow>(
              `SELECT * FROM memory_records
               WHERE category = ?
                 AND to_tsvector('english', coalesce(title, '') || ' ' || coalesce(content, '') || ' ' || coalesce(source, ''))
                     @@ plainto_tsquery('english', ?)
               ORDER BY updated_at DESC LIMIT ?`,
              [params.category, q, limit],
            )
          : await this.db.query<MemoryRow>(
              `SELECT * FROM memory_records
               WHERE to_tsvector('english', coalesce(title, '') || ' ' || coalesce(content, '') || ' ' || coalesce(source, ''))
                     @@ plainto_tsquery('english', ?)
               ORDER BY updated_at DESC LIMIT ?`,
              [q, limit],
            );
        return rows.map((r) => this.mapRow(r));
      }

      // SQLite FTS5
      const safeTokens = q
        .replace(/[^\p{L}\p{N}\s]/gu, ' ')
        .split(/\s+/)
        .filter((t) => t.length >= 2)
        .map((t) => `"${t}"*`);

      if (safeTokens.length > 0) {
        const matchExpr = safeTokens.join(' OR ');
        try {
          const rows = params?.category
            ? await this.db.query<MemoryRow>(
                `SELECT m.* FROM memory_fts f
                 JOIN memory_records m ON m.id = f.memory_id
                 WHERE memory_fts MATCH ? AND m.category = ?
                 ORDER BY rank LIMIT ?`,
                [matchExpr, params.category, limit],
              )
            : await this.db.query<MemoryRow>(
                `SELECT m.* FROM memory_fts f
                 JOIN memory_records m ON m.id = f.memory_id
                 WHERE memory_fts MATCH ?
                 ORDER BY rank LIMIT ?`,
                [matchExpr, limit],
              );
          return rows.map((r) => this.mapRow(r));
        } catch {
          const like = `%${q}%`;
          const rows = params?.category
            ? await this.db.query<MemoryRow>(
                `SELECT * FROM memory_records
                 WHERE (title LIKE ? OR content LIKE ? OR source LIKE ?) AND category = ?
                 ORDER BY updated_at DESC LIMIT ?`,
                [like, like, like, params.category, limit],
              )
            : await this.db.query<MemoryRow>(
                `SELECT * FROM memory_records
                 WHERE (title LIKE ? OR content LIKE ? OR source LIKE ?)
                 ORDER BY updated_at DESC LIMIT ?`,
                [like, like, like, limit],
              );
          return rows.map((r) => this.mapRow(r));
        }
      }
    }

    const rows = params?.category
      ? await this.db.query<MemoryRow>(
          'SELECT * FROM memory_records WHERE category = ? ORDER BY updated_at DESC LIMIT ?',
          [params.category, limit],
        )
      : await this.db.query<MemoryRow>('SELECT * FROM memory_records ORDER BY updated_at DESC LIMIT ?', [limit]);
    return rows.map((r) => this.mapRow(r));
  }

  public async create(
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
  ): Promise<MemoryRecord> {
    const secretCheck = detectSensitiveSecret(`${input.title}\n${input.content}\n${input.source}`);
    if (secretCheck.found) {
      await recordAuditEvent(this.db, {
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

    const effectiveVerification: MemoryVerificationStatus =
      input.statementType === 'assumption' && input.verificationStatus === 'verified'
        ? 'assumption'
        : input.verificationStatus;

    const id = uid();
    const ts = nowIso();
    const tags = input.tags ?? [];
    const workspaceId = input.workspaceId ?? 'caravan';

    await this.db.transaction(async (tx) => {
      await tx.execute(
        `INSERT INTO memory_records (
           id, workspace_id, category, title, content, statement_type, source,
           confidence, verification_status, permissions, review_at, expires_at,
           tags_json, created_by, created_at, updated_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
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
        ],
      );
      if (tx.dialect === 'sqlite') {
        await tx.execute(
          'INSERT INTO memory_fts (memory_id, title, content, tags, source) VALUES (?, ?, ?, ?, ?)',
          [id, input.title.trim(), input.content.trim(), tags.join(' '), input.source.trim()],
        );
      }
      await recordAuditEvent(tx, {
        actorId,
        actorType: 'user',
        action: 'memory.create',
        resourceType: 'memory_record',
        resourceId: id,
        outcome: 'success',
        metadata: { category: input.category, verificationStatus: effectiveVerification },
      });
    });

    const row = await this.db.queryOne<MemoryRow>('SELECT * FROM memory_records WHERE id = ?', [id]);
    return this.mapRow(row!);
  }

  public async update(
    id: string,
    patch: Partial<Parameters<MemoryService['create']>[0]>,
    actorId: string,
  ): Promise<MemoryRecord> {
    const existing = await this.db.queryOne<MemoryRow>('SELECT * FROM memory_records WHERE id = ?', [id]);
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

    const tags = patch.tags ?? parseJsonField<string[]>(existing.tags_json, []);
    const ts = nowIso();

    await this.db.transaction(async (tx) => {
      await tx.execute(
        `UPDATE memory_records
         SET category = ?, title = ?, content = ?, statement_type = ?, source = ?,
             confidence = ?, verification_status = ?, permissions = ?, review_at = ?,
             expires_at = ?, tags_json = ?, updated_at = ?
         WHERE id = ?`,
        [
          patch.category ?? existing.category,
          title,
          content,
          statementType,
          source,
          patch.confidence ?? this.db.toNum(existing.confidence),
          verificationStatus,
          patch.permissions ?? existing.permissions,
          patch.reviewAt !== undefined ? patch.reviewAt : this.db.toIso(existing.review_at),
          patch.expiresAt !== undefined ? patch.expiresAt : this.db.toIso(existing.expires_at),
          JSON.stringify(tags),
          ts,
          id,
        ],
      );
      if (tx.dialect === 'sqlite') {
        await tx.execute('DELETE FROM memory_fts WHERE memory_id = ?', [id]);
        await tx.execute(
          'INSERT INTO memory_fts (memory_id, title, content, tags, source) VALUES (?, ?, ?, ?, ?)',
          [id, title, content, tags.join(' '), source],
        );
      }
      await recordAuditEvent(tx, {
        actorId,
        actorType: 'user',
        action: 'memory.update',
        resourceType: 'memory_record',
        resourceId: id,
        outcome: 'success',
      });
    });

    const row = await this.db.queryOne<MemoryRow>('SELECT * FROM memory_records WHERE id = ?', [id]);
    return this.mapRow(row!);
  }

  public async delete(id: string, actorId: string, canDelete: boolean): Promise<void> {
    if (!canDelete) {
      await recordAuditEvent(this.db, {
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
    const existing = await this.db.queryOne<{ id: string }>('SELECT id FROM memory_records WHERE id = ?', [id]);
    if (!existing) throw new Error('Memory record not found.');

    await this.db.transaction(async (tx) => {
      await tx.execute('DELETE FROM memory_records WHERE id = ?', [id]);
      if (tx.dialect === 'sqlite') {
        await tx.execute('DELETE FROM memory_fts WHERE memory_id = ?', [id]);
      }
      await recordAuditEvent(tx, {
        actorId,
        actorType: 'user',
        action: 'memory.delete',
        resourceType: 'memory_record',
        resourceId: id,
        outcome: 'success',
      });
    });
  }

  public async ingestUntrustedDocument(input: {
    title: string;
    sourceUrl?: string | null;
    content: string;
    actorId: string;
  }): Promise<{ id: string; injectionFlagged: boolean; reasons: string[] }> {
    const check = inspectUntrustedText(input.content);
    const id = uid();
    await this.db.execute(
      `INSERT INTO knowledge_documents (
         id, workspace_id, title, source_url, content, untrusted, injection_flagged, verification_status, created_at
       ) VALUES (?, 'caravan', ?, ?, ?, ?, ?, 'unverified', ?)`,
      [id, input.title.trim(), input.sourceUrl ?? null, check.sanitizedText, this.db.toBool(true), this.db.toBool(check.flagged), nowIso()],
    );

    await recordAuditEvent(this.db, {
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
