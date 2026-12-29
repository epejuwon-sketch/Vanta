import fs from 'node:fs';
import path from 'node:path';
import type { DatabaseAdapter } from '../db/types.js';
import { nowIso, parseJsonField } from '../db/types.js';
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
  supported_actions_json: unknown;
  unsupported_notes: string;
  granted_permissions_json: unknown;
  requires_oauth: unknown;
  encrypted_credentials: string | null;
  last_success_at: unknown;
  last_error: string | null;
  updated_at: unknown;
}

export class IntegrationsVault {
  constructor(
    private readonly db: DatabaseAdapter,
    private readonly masterKey: Buffer,
  ) {}

  private mapIntegration(r: IntegrationRow): IntegrationRecord {
    return {
      id: r.id,
      name: r.name,
      category: r.category,
      description: r.description,
      connectionStatus: r.connection_status,
      authStatus: r.auth_status,
      capabilityStatus: r.capability_status,
      healthStatus: r.health_status,
      supportedActions: parseJsonField<string[]>(r.supported_actions_json, []),
      unsupportedNotes: r.unsupported_notes,
      grantedPermissions: parseJsonField<string[]>(r.granted_permissions_json, []),
      requiresOAuth: this.db.fromBool(r.requires_oauth),
      lastSuccessAt: this.db.toIso(r.last_success_at),
      lastError: r.last_error,
      hasStoredSecret: Boolean(r.encrypted_credentials),
      updatedAt: this.db.toIso(r.updated_at) ?? nowIso(),
    };
  }

  public async list(): Promise<IntegrationRecord[]> {
    const rows = await this.db.query<IntegrationRow>('SELECT * FROM integrations ORDER BY category, name');
    return rows.map((r) => this.mapIntegration(r));
  }

  public async get(id: string): Promise<IntegrationRecord | null> {
    const row = await this.db.queryOne<IntegrationRow>('SELECT * FROM integrations WHERE id = ?', [id]);
    return row ? this.mapIntegration(row) : null;
  }

  public async storeCredentials(
    id: string,
    credentials: Record<string, string>,
    permissions: string[],
    actorId: string,
  ): Promise<IntegrationRecord> {
    const existing = await this.db.queryOne<IntegrationRow>('SELECT * FROM integrations WHERE id = ?', [id]);
    if (!existing) throw new Error('Integration not found.');
    if (Object.keys(credentials).length === 0) {
      throw new Error('At least one credential field is required.');
    }

    const encrypted = encryptSecret(JSON.stringify(credentials), this.masterKey);
    const ts = nowIso();
    await this.db.execute(
      `UPDATE integrations
       SET encrypted_credentials = ?,
           granted_permissions_json = ?,
           connection_status = 'disconnected',
           auth_status = 'unauthenticated',
           capability_status = 'awaiting_configuration',
           health_status = 'unknown',
           last_error = 'Credentials encrypted and stored. Live external verification has not yet run.',
           updated_at = ?
       WHERE id = ?`,
      [encrypted, JSON.stringify(permissions), ts, id],
    );

    await recordAuditEvent(this.db, {
      actorId,
      actorType: 'user',
      action: 'integration.store_credentials',
      resourceType: 'integration',
      resourceId: id,
      outcome: 'success',
      metadata: { fieldsStored: Object.keys(credentials), permissions },
    });

    return (await this.get(id))!;
  }

  public async disconnect(id: string, actorId: string): Promise<IntegrationRecord> {
    const existing = await this.db.queryOne<IntegrationRow>('SELECT * FROM integrations WHERE id = ?', [id]);
    if (!existing) throw new Error('Integration not found.');
    const ts = nowIso();
    await this.db.execute(
      `UPDATE integrations
       SET encrypted_credentials = NULL,
           connection_status = 'disconnected',
           auth_status = 'not_configured',
           capability_status = ?,
           health_status = 'unavailable',
           granted_permissions_json = '[]',
           last_error = 'Disconnected by user.',
           updated_at = ?
       WHERE id = ?`,
      [id === 'browser_automation' ? 'planned' : 'awaiting_configuration', ts, id],
    );

    await recordAuditEvent(this.db, {
      actorId,
      actorType: 'user',
      action: 'integration.disconnect',
      resourceType: 'integration',
      resourceId: id,
      outcome: 'success',
    });

    return (await this.get(id))!;
  }

  public async markExpired(id: string, reason: string): Promise<void> {
    await this.db.execute(
      `UPDATE integrations
       SET auth_status = 'expired',
           connection_status = 'error',
           health_status = 'degraded',
           last_error = ?,
           updated_at = ?
       WHERE id = ?`,
      [reason, nowIso(), id],
    );
  }

  public async decryptForAuthorizedAgent(
    id: string,
    agentId: string,
    action: string,
  ): Promise<Record<string, string>> {
    const row = await this.db.queryOne<IntegrationRow>('SELECT * FROM integrations WHERE id = ?', [id]);
    if (!row || !row.encrypted_credentials) {
      throw new Error(`Integration '${id}' has no stored credentials.`);
    }
    if (row.auth_status === 'expired') {
      throw new Error(`Integration '${id}' credentials are expired. Re-authentication required.`);
    }
    const perm = await this.db.queryOne<{ allowed_actions_json: unknown }>(
      `SELECT allowed_actions_json FROM integration_permissions
       WHERE integration_id = ? AND agent_id = ?`,
      [id, agentId],
    );

    if (!perm) {
      await recordAuditEvent(this.db, {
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

    const allowed = parseJsonField<string[]>(perm.allowed_actions_json, []);
    if (!allowed.includes(action)) {
      throw new Error(`Agent '${agentId}' is not permitted to perform '${action}' on '${id}'.`);
    }

    return JSON.parse(decryptSecret(row.encrypted_credentials, this.masterKey)) as Record<string, string>;
  }

  public async inspectLocalRepositoryReadonly(repoRoot = process.cwd()): Promise<{
    rootExists: boolean;
    topLevelEntries: string[];
    fileCountSample: number;
    hasPackageJson: boolean;
    hasPostgresMigration: boolean;
    checkedAt: string;
  }> {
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
    await this.db.execute(
      `UPDATE integrations SET last_success_at = ?, health_status = 'healthy', updated_at = ? WHERE id = 'github'`,
      [ts, ts],
    );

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
