import fs from 'node:fs';
import path from 'node:path';
import type { VantaDatabase } from '../db/database.js';
import { nowIso } from '../db/database.js';
import { decryptSecret, encryptSecret } from '../crypto.js';
import { recordAuditEvent } from '../audit.js';
import type { CapabilityStatus, IntegrationRecord } from '../../shared/types.js';

interface IntegrationRow {
  id: string;
  name: string;
  category: string;
  description: string;
  connection_status: 'connected' | 'disconnected' | 'error';
  auth_status: 'authenticated' | 'unauthenticated' | 'expired' | 'not_configured';
  capability_status: CapabilityStatus;
  health_status: 'healthy' | 'degraded' | 'unavailable' | 'unknown';
  supported_actions_json: string;
  unsupported_notes: string;
  granted_permissions_json: string;
  requires_oauth: number;
  encrypted_credentials: string | null;
  last_success_at: string | null;
  last_error: string | null;
  updated_at: string;
}

function mapIntegration(r: IntegrationRow): IntegrationRecord {
  return {
    id: r.id,
    name: r.name,
    category: r.category,
    description: r.description,
    connectionStatus: r.connection_status,
    authStatus: r.auth_status,
    capabilityStatus: r.capability_status,
    healthStatus: r.health_status,
    supportedActions: JSON.parse(r.supported_actions_json || '[]') as string[],
    unsupportedNotes: r.unsupported_notes,
    grantedPermissions: JSON.parse(r.granted_permissions_json || '[]') as string[],
    requiresOAuth: r.requires_oauth === 1,
    lastSuccessAt: r.last_success_at,
    lastError: r.last_error,
    hasStoredSecret: Boolean(r.encrypted_credentials),
    updatedAt: r.updated_at,
  };
}

export class IntegrationsVault {
  constructor(
    private readonly db: VantaDatabase,
    private readonly masterKey: Buffer,
  ) {}

  public list(): IntegrationRecord[] {
    const rows = this.db.raw.prepare('SELECT * FROM integrations ORDER BY category, name').all() as unknown as IntegrationRow[];
    return rows.map(mapIntegration);
  }

  public get(id: string): IntegrationRecord | null {
    const row = this.db.raw.prepare('SELECT * FROM integrations WHERE id = ?').get(id) as unknown as IntegrationRow | undefined;
    return row ? mapIntegration(row) : null;
  }

  public storeCredentials(
    id: string,
    credentials: Record<string, string>,
    permissions: string[],
    actorId: string,
  ): IntegrationRecord {
    const existing = this.db.raw.prepare('SELECT * FROM integrations WHERE id = ?').get(id) as unknown as IntegrationRow | undefined;
    if (!existing) throw new Error('Integration not found.');
    if (Object.keys(credentials).length === 0) {
      throw new Error('At least one credential field is required.');
    }

    const encrypted = encryptSecret(JSON.stringify(credentials), this.masterKey);
    const ts = nowIso();
    // Storing credentials does NOT fabricate verified live connection!
    // Status honestly becomes awaiting_approval / unauthenticated until a real health probe verifies it.
    this.db.raw.prepare(`
      UPDATE integrations
      SET encrypted_credentials = ?,
          granted_permissions_json = ?,
          connection_status = 'disconnected',
          auth_status = 'unauthenticated',
          capability_status = 'awaiting_configuration',
          health_status = 'unknown',
          last_error = 'Credentials encrypted and stored. Live external verification has not yet run.',
          updated_at = ?
      WHERE id = ?
    `).run(encrypted, JSON.stringify(permissions), ts, id);

    recordAuditEvent(this.db, {
      actorId,
      actorType: 'user',
      action: 'integration.store_credentials',
      resourceType: 'integration',
      resourceId: id,
      outcome: 'success',
      metadata: { fieldsStored: Object.keys(credentials), permissions },
    });

    return this.get(id)!;
  }

  public disconnect(id: string, actorId: string): IntegrationRecord {
    const existing = this.db.raw.prepare('SELECT * FROM integrations WHERE id = ?').get(id) as unknown as IntegrationRow | undefined;
    if (!existing) throw new Error('Integration not found.');
    const ts = nowIso();
    this.db.raw.prepare(`
      UPDATE integrations
      SET encrypted_credentials = NULL,
          connection_status = 'disconnected',
          auth_status = 'not_configured',
          capability_status = ?,
          health_status = 'unavailable',
          granted_permissions_json = '[]',
          last_error = 'Disconnected by user.',
          updated_at = ?
      WHERE id = ?
    `).run(id === 'browser_automation' ? 'planned' : 'awaiting_configuration', ts, id);

    recordAuditEvent(this.db, {
      actorId,
      actorType: 'user',
      action: 'integration.disconnect',
      resourceType: 'integration',
      resourceId: id,
      outcome: 'success',
    });

    return this.get(id)!;
  }

  public markExpired(id: string, reason: string): void {
    this.db.raw.prepare(`
      UPDATE integrations
      SET auth_status = 'expired',
          connection_status = 'error',
          health_status = 'degraded',
          last_error = ?,
          updated_at = ?
      WHERE id = ?
    `).run(reason, nowIso(), id);
  }

  public decryptForAuthorizedAgent(
    id: string,
    agentId: string,
    action: string,
  ): Record<string, string> {
    const row = this.db.raw.prepare('SELECT * FROM integrations WHERE id = ?').get(id) as unknown as IntegrationRow | undefined;
    if (!row || !row.encrypted_credentials) {
      throw new Error(`Integration '${id}' has no stored credentials.`);
    }
    if (row.auth_status === 'expired') {
      throw new Error(`Integration '${id}' credentials are expired. Re-authentication required.`);
    }
    const perm = this.db.raw.prepare(`
      SELECT allowed_actions_json FROM integration_permissions
      WHERE integration_id = ? AND agent_id = ?
    `).get(id, agentId) as { allowed_actions_json: string } | undefined;

    if (!perm) {
      recordAuditEvent(this.db, {
        actorId: agentId,
        actorType: 'agent',
        action: `integration.access:${action}`,
        resourceType: 'integration',
        resourceId: id,
        outcome: 'denied',
        metadata: { reason: 'agent_isolation_no_grant' },
      });
      throw new Error(`Agent '${agentId}' is not authorized to access credentials for '${id}'.`);
    }

    const allowed = JSON.parse(perm.allowed_actions_json || '[]') as string[];
    if (!allowed.includes(action)) {
      throw new Error(`Agent '${agentId}' is not permitted to perform '${action}' on '${id}'.`);
    }

    return JSON.parse(decryptSecret(row.encrypted_credentials, this.masterKey)) as Record<string, string>;
  }

  public inspectLocalRepositoryReadonly(repoRoot = process.cwd()): {
    rootExists: boolean;
    topLevelEntries: string[];
    fileCountSample: number;
    hasPackageJson: boolean;
    hasPostgresMigration: boolean;
    checkedAt: string;
  } {
    const rootExists = fs.existsSync(repoRoot);
    if (!rootExists) {
      return {
        rootExists: false,
        topLevelEntries: [],
        fileCountSample: 0,
        hasPackageJson: false,
        hasPostgresMigration: false,
        checkedAt: nowIso(),
      };
    }
    const entries = fs.readdirSync(repoRoot).filter((e) => e !== 'node_modules' && e !== '.git' && e !== 'dist');
    const countFiles = (dir: string, depth: number): number => {
      if (depth > 3) return 0;
      let total = 0;
      for (const name of fs.readdirSync(dir)) {
        if (name === 'node_modules' || name === '.git' || name === 'dist' || name === 'data') continue;
        const full = path.join(dir, name);
        const stat = fs.statSync(full);
        if (stat.isDirectory()) total += countFiles(full, depth + 1);
        else total += 1;
      }
      return total;
    };

    const ts = nowIso();
    this.db.raw.prepare(`
      UPDATE integrations SET last_success_at = ?, health_status = 'healthy', updated_at = ? WHERE id = 'github'
    `).run(ts, ts);

    return {
      rootExists: true,
      topLevelEntries: entries.slice(0, 30),
      fileCountSample: countFiles(repoRoot, 0),
      hasPackageJson: fs.existsSync(path.join(repoRoot, 'package.json')),
      hasPostgresMigration: fs.existsSync(path.join(repoRoot, 'db/migrations/postgres/0001_initial_schema.sql')),
      checkedAt: ts,
    };
  }
}
