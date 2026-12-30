import fs from 'node:fs';
import path from 'node:path';
import type { DatabaseAdapter } from '../db/types.js';
import { nowIso, parseJsonField } from '../db/types.js';
import { Keyring } from '../crypto/keyring.js';
import { recordAuditEvent } from '../audit.js';
import type { CapabilityStatus, IntegrationRecord } from '../../shared/types.js';

import type { CredentialPersistence } from '../db/firestorePersistence.js';
import { getProviderRegistryEntry, checkProviderEnvPresence } from './providerRegistry.js';

export interface RotationReport {
  lockAcquired: boolean;
  activeKeyId: string;
  scanned: number;
  rotated: number;
  alreadyCurrent: number;
  failed: number;
  errors: Array<{ integrationId: string; error: string }>;
}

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
  key_version: string | null;
  token_expires_at: unknown;
  last_probe_at?: unknown;
  next_probe_at?: unknown;
  last_probe_latency_ms?: unknown;
  last_verified_at?: unknown;
  last_failure_category?: string | null;
  disabled?: unknown;
  last_success_at: unknown;
  last_error: string | null;
  updated_at: unknown;
}

export class IntegrationsVault {
  private readonly keyring: Keyring;
  private persistence: Pick<CredentialPersistence, 'saveIntegrationRow'> | null = null;

  constructor(
    private readonly db: DatabaseAdapter,
    keyOrKeyring: Buffer | Keyring,
  ) {
    this.keyring = Buffer.isBuffer(keyOrKeyring) ? Keyring.fromSingleKey(keyOrKeyring, 'k1') : keyOrKeyring;
  }

  public setPersistence(persistence: Pick<CredentialPersistence, 'saveIntegrationRow'> | null): void {
    this.persistence = persistence;
  }

  public getKeyringSummary(): { activeKeyId: string; keyIds: string[] } {
    return this.keyring.toJSON();
  }

  private mapIntegration(r: IntegrationRow): IntegrationRecord {
    const entry = getProviderRegistryEntry(r.id);
    const envCheck = checkProviderEnvPresence(r.id);
    const hasSecret = Boolean(r.encrypted_credentials);
    const disabled = this.db.fromBool(r.disabled);
    const lastVerifiedAt = this.db.toIso(r.last_verified_at);
    const lastSuccessAt = this.db.toIso(r.last_success_at);
    const grantedPermissions = parseJsonField<string[]>(r.granted_permissions_json, []);
    const credentialConfigured = hasSecret || envCheck.allEnvPresent;
    const verified = Boolean(lastVerifiedAt && r.health_status === 'healthy' && r.auth_status === 'authenticated');

    const permissionLevel: IntegrationRecord['permissionLevel'] =
      grantedPermissions.length === 0 ? 'none' : 'read_only';

    let nextRecommendedAction = entry?.reconnectGuidance ?? 'Configure credentials in server environment or encrypted vault.';
    if (disabled) {
      nextRecommendedAction = 'Integration is disabled by operator. Re-enable to resume checks.';
    } else if (r.id === 'browser_automation') {
      nextRecommendedAction = 'Planned only — no isolated browser worker runtime attached.';
    } else if (r.auth_status === 'expired') {
      nextRecommendedAction = 'Stored token expired or was rejected. Re-authorise or refresh token.';
    } else if (!credentialConfigured && r.id !== 'github') {
      nextRecommendedAction = envCheck.missing.length > 0
        ? `Set required env var(s): ${envCheck.missing.join(', ')}.`
        : entry?.reconnectGuidance ?? 'Store a scoped read-only credential in the encrypted vault.';
    } else if (credentialConfigured && !verified) {
      nextRecommendedAction = entry?.verifiedReadOnlyProbeAvailable
        ? 'Credentials present but unverified. Run a read-only Health Probe to verify.'
        : 'Credentials present. Awaiting verified read-only health check endpoint.';
    } else if (verified) {
      nextRecommendedAction = 'Healthy and verified (read-only). Monitor probe history.';
    }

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
      grantedPermissions,
      requiresOAuth: this.db.fromBool(r.requires_oauth),
      lastSuccessAt,
      lastError: r.last_error,
      hasStoredSecret: hasSecret,
      updatedAt: this.db.toIso(r.updated_at) ?? nowIso(),
      credentialConfigured,
      verified,
      disabled,
      lastProbeAt: this.db.toIso(r.last_probe_at),
      nextProbeAt: this.db.toIso(r.next_probe_at),
      lastProbeLatencyMs:
        r.last_probe_latency_ms === null || r.last_probe_latency_ms === undefined
          ? null
          : this.db.toNum(r.last_probe_latency_ms),
      lastVerifiedAt,
      lastFailureCategory: r.last_failure_category ?? null,
      permissionLevel,
      requiresAdultAccount: entry?.requiresAdultAccount ?? false,
      nextRecommendedAction,
    };
  }

  public async list(): Promise<IntegrationRecord[]> {
    const rows = await this.db.query<IntegrationRow>(
      "SELECT * FROM integrations WHERE id NOT LIKE 'ai_provider_%' ORDER BY category, name",
    );
    return rows.map((r) => this.mapIntegration(r));
  }

  public async get(id: string): Promise<IntegrationRecord | null> {
    const row = await this.db.queryOne<IntegrationRow>('SELECT * FROM integrations WHERE id = ?', [id]);
    return row ? this.mapIntegration(row) : null;
  }

  public async storeAiProviderKey(
    providerId: 'gemini' | 'openai' | 'anthropic',
    apiKey: string,
    actorId: string,
  ): Promise<{ keyVersion: string; updatedAt: string }> {
    const trimmed = apiKey.trim();
    if (trimmed.length < 12 || trimmed.length > 512) {
      throw new Error('API key length looks invalid (expected 12–512 characters).');
    }
    if (/\s/.test(trimmed)) {
      throw new Error('API key must not contain whitespace.');
    }
    const rowId = `ai_provider_${providerId}`;
    const labelMap = { gemini: 'Google Gemini', openai: 'OpenAI', anthropic: 'Anthropic' } as const;
    const { ciphertext, keyId } = this.keyring.encrypt(JSON.stringify({ apiKey: trimmed }));
    const ts = nowIso();
    const existing = await this.db.queryOne<{ id: string }>('SELECT id FROM integrations WHERE id = ?', [rowId]);
    if (existing) {
      await this.db.execute(
        `UPDATE integrations
         SET encrypted_credentials = ?, key_version = ?, auth_status = 'unauthenticated',
             capability_status = 'awaiting_configuration', health_status = 'unknown',
             last_error = 'API key saved (encrypted). Run Verify Live to confirm.', updated_at = ?
         WHERE id = ?`,
        [ciphertext, keyId, ts, rowId],
      );
    } else {
      await this.db.execute(
        `INSERT INTO integrations (
           id, name, category, description, connection_status, auth_status, capability_status,
           health_status, supported_actions_json, unsupported_notes, granted_permissions_json,
           requires_oauth, encrypted_credentials, key_version, disabled, last_error, updated_at
         ) VALUES (?, ?, 'ai_provider', ?, 'disconnected', 'unauthenticated', 'awaiting_configuration',
                   'unknown', '["ai.plan","ai.agent_analysis"]', 'Internal server-side AI key only.', '["ai.read"]',
                   ?, ?, ?, ?, 'API key saved (encrypted). Run Verify Live to confirm.', ?)`,
        [
          rowId,
          `${labelMap[providerId]} API Key`,
          `Encrypted server-side API key for ${labelMap[providerId]}. Never exposed to the browser.`,
          this.db.toBool(false),
          ciphertext,
          keyId,
          this.db.toBool(false),
          ts,
        ],
      );
    }
    await this.persistence?.saveIntegrationRow(rowId);
    await recordAuditEvent(this.db, {
      actorId,
      actorType: 'user',
      action: 'ai_provider.key_stored',
      resourceType: 'ai_provider',
      resourceId: providerId,
      outcome: 'success',
      metadata: { keyVersion: keyId, keyLength: trimmed.length },
    });
    return { keyVersion: keyId, updatedAt: ts };
  }

  public async getAiProviderKey(providerId: 'gemini' | 'openai' | 'anthropic'): Promise<string | null> {
    const row = await this.db.queryOne<{ encrypted_credentials: string | null }>(
      'SELECT encrypted_credentials FROM integrations WHERE id = ?',
      [`ai_provider_${providerId}`],
    );
    if (!row?.encrypted_credentials) return null;
    try {
      const { plaintext } = this.keyring.decrypt(row.encrypted_credentials);
      const parsed = JSON.parse(plaintext) as { apiKey?: string };
      return parsed.apiKey?.trim() || null;
    } catch {
      return null;
    }
  }

  public async removeAiProviderKey(providerId: 'gemini' | 'openai' | 'anthropic', actorId: string): Promise<void> {
    const rowId = `ai_provider_${providerId}`;
    await this.db.execute(
      `UPDATE integrations
       SET encrypted_credentials = NULL, key_version = NULL, auth_status = 'not_configured',
           health_status = 'unavailable', last_error = 'API key removed by operator.', updated_at = ?
       WHERE id = ?`,
      [nowIso(), rowId],
    );
    await this.persistence?.saveIntegrationRow(rowId);
    await recordAuditEvent(this.db, {
      actorId,
      actorType: 'user',
      action: 'ai_provider.key_removed',
      resourceType: 'ai_provider',
      resourceId: providerId,
      outcome: 'success',
    });
  }

  public async listAiProviderKeyMeta(): Promise<
    Array<{ providerId: 'gemini' | 'openai' | 'anthropic'; hasVaultKey: boolean; keyVersion: string | null; updatedAt: string | null }>
  > {
    const rows = await this.db.query<{
      id: string;
      encrypted_credentials: string | null;
      key_version: string | null;
      updated_at: unknown;
    }>("SELECT id, encrypted_credentials, key_version, updated_at FROM integrations WHERE id LIKE 'ai_provider_%'");
    const byId = new Map(rows.map((r) => [r.id, r]));
    return (['gemini', 'openai', 'anthropic'] as const).map((providerId) => {
      const r = byId.get(`ai_provider_${providerId}`);
      return {
        providerId,
        hasVaultKey: Boolean(r?.encrypted_credentials),
        keyVersion: r?.key_version ?? null,
        updatedAt: r ? this.db.toIso(r.updated_at) : null,
      };
    });
  }

  public async storeCredentials(
    id: string,
    credentials: Record<string, string>,
    permissions: string[],
    actorId: string,
    options?: {
      tokenExpiresAt?: string | null;
      verifiedAuthenticated?: boolean;
    },
  ): Promise<IntegrationRecord> {
    const existing = await this.db.queryOne<IntegrationRow>('SELECT * FROM integrations WHERE id = ?', [id]);
    if (!existing) throw new Error('Integration not found.');
    if (Object.keys(credentials).length === 0) {
      throw new Error('At least one credential field is required.');
    }

    // Read-only enforcement during v0.3: deny any write-level permission claims
    const safePerms = permissions.filter((p) => !/write|send|publish|delete|admin|spend|transfer/i.test(p));

    const { ciphertext, keyId } = this.keyring.encrypt(JSON.stringify(credentials));
    const ts = nowIso();
    const isAuth = Boolean(options?.verifiedAuthenticated);

    await this.db.execute(
      `UPDATE integrations
       SET encrypted_credentials = ?,
           key_version = ?,
           token_expires_at = ?,
           granted_permissions_json = ?,
           connection_status = ?,
           auth_status = ?,
           capability_status = ?,
           health_status = ?,
           last_error = ?,
           updated_at = ?
       WHERE id = ?`,
      [
        ciphertext,
        keyId,
        options?.tokenExpiresAt ?? null,
        JSON.stringify(safePerms),
        isAuth ? 'connected' : 'disconnected',
        isAuth ? 'authenticated' : 'unauthenticated',
        'awaiting_configuration',
        'unknown',
        isAuth ? null : 'Credentials encrypted and stored. Live external verification has not yet run.',
        ts,
        id,
      ],
    );

    await this.persistence?.saveIntegrationRow(id);
    await recordAuditEvent(this.db, {
      actorId,
      actorType: 'user',
      action: 'integration.store_credentials',
      resourceType: 'integration',
      resourceId: id,
      outcome: 'success',
      metadata: { fieldsStored: Object.keys(credentials), permissions: safePerms, keyVersion: keyId },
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
           key_version = NULL,
           token_expires_at = NULL,
           connection_status = 'disconnected',
           auth_status = 'not_configured',
           capability_status = ?,
           health_status = 'unavailable',
           granted_permissions_json = '[]',
           probe_backoff_failures = 0,
           next_probe_at = NULL,
           last_error = 'Disconnected by user.',
           updated_at = ?
       WHERE id = ?`,
      [id === 'browser_automation' ? 'planned' : 'awaiting_configuration', ts, id],
    );

    await this.persistence?.saveIntegrationRow(id);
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

  public async setDisabled(id: string, disabled: boolean, actorId: string): Promise<IntegrationRecord> {
    const existing = await this.db.queryOne<IntegrationRow>('SELECT * FROM integrations WHERE id = ?', [id]);
    if (!existing) throw new Error('Integration not found.');
    await this.db.execute(
      `UPDATE integrations SET disabled = ?, updated_at = ? WHERE id = ?`,
      [this.db.toBool(disabled), nowIso(), id],
    );
    await this.persistence?.saveIntegrationRow(id);
    await recordAuditEvent(this.db, {
      actorId,
      actorType: 'user',
      action: disabled ? 'integration.disable' : 'integration.enable',
      resourceType: 'integration',
      resourceId: id,
      outcome: 'success',
    });
    return (await this.get(id))!;
  }

  public async getDiagnostics(id: string): Promise<{
    integration: IntegrationRecord;
    registry: ReturnType<typeof getProviderRegistryEntry>;
    envPresence: ReturnType<typeof checkProviderEnvPresence>;
    probeHistory: unknown[];
    recentAuditEvents: unknown[];
  } | null> {
    const integration = await this.get(id);
    if (!integration) return null;
    const probeHistory = await this.db.query(
      `SELECT id, integration_id, status, http_status, latency_ms, error_summary, checked_at
       FROM health_probe_history
       WHERE integration_id = ?
       ORDER BY checked_at DESC
       LIMIT 20`,
      [id],
    );
    const recentAuditEvents = await this.db.query(
      `SELECT id, actor_id, actor_type, action, outcome, metadata_json, created_at
       FROM audit_events
       WHERE resource_id = ? AND resource_type = 'integration'
       ORDER BY created_at DESC
       LIMIT 20`,
      [id],
    );
    return {
      integration,
      registry: getProviderRegistryEntry(id),
      envPresence: checkProviderEnvPresence(id),
      probeHistory,
      recentAuditEvents,
    };
  }

  public async markExpired(id: string, reason: string): Promise<void> {
    await this.db.execute(
      `UPDATE integrations
       SET auth_status = 'expired',
           connection_status = 'error',
           health_status = 'degraded',
           last_failure_category = 'expired',
           last_error = ?,
           updated_at = ?
       WHERE id = ?`,
      [reason, nowIso(), id],
    );
    await this.persistence?.saveIntegrationRow(id);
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
    const expiresIso = this.db.toIso(row.token_expires_at);
    if (expiresIso && new Date(expiresIso).getTime() <= Date.now()) {
      await this.markExpired(id, 'Stored access token has expired.');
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
      await recordAuditEvent(this.db, {
        actorId: agentId,
        actorType: 'agent',
        action: `integration.access:${action}`,
        resourceType: 'integration',
        resourceId: id,
        outcome: 'denied',
        metadata: { reason: 'action_scope_denied' },
      });
      throw new Error(`Agent '${agentId}' is not permitted to perform '${action}' on '${id}'.`);
    }

    const { plaintext } = this.keyring.decrypt(row.encrypted_credentials);
    return JSON.parse(plaintext) as Record<string, string>;
  }

  /**
   * Decrypts stored credentials for internal server lifecycle operations ONLY
   * (e.g., OAuth token refresh, revocation, read-only health probes).
   */
  public async decryptForSystemLifecycle(id: string): Promise<{
    credentials: Record<string, string>;
    keyVersion: string;
    tokenExpiresAt: string | null;
    authStatus: IntegrationRow['auth_status'];
  } | null> {
    const row = await this.db.queryOne<IntegrationRow>('SELECT * FROM integrations WHERE id = ?', [id]);
    if (!row || !row.encrypted_credentials) return null;
    const { plaintext, keyId } = this.keyring.decrypt(row.encrypted_credentials);
    return {
      credentials: JSON.parse(plaintext) as Record<string, string>,
      keyVersion: keyId,
      tokenExpiresAt: this.db.toIso(row.token_expires_at),
      authStatus: row.auth_status,
    };
  }

  /**
   * Safely rotates all stored encrypted credentials to the keyring's active key.
   * - Protected by distributed advisory lock.
   * - Verifies round-trip decryption before replacing ciphertext.
   * - Uses conditional UPDATE per row so interrupted rotation stays recoverable.
   * - Never logs secret values.
   */
  public async rotateEncryptionKeys(
    actorId: string,
    options?: { failAfterCount?: number },
  ): Promise<RotationReport> {
    const empty: RotationReport = {
      lockAcquired: false,
      activeKeyId: this.keyring.activeKeyId,
      scanned: 0,
      rotated: 0,
      alreadyCurrent: 0,
      failed: 0,
      errors: [],
    };

    const locked = await this.db.withAdvisoryLock('vanta:key_rotation', async () => {
      const report: RotationReport = { ...empty, lockAcquired: true };
      const rows = await this.db.query<{ id: string; encrypted_credentials: string }>(
        'SELECT id, encrypted_credentials FROM integrations WHERE encrypted_credentials IS NOT NULL ORDER BY id ASC',
      );
      report.scanned = rows.length;

      for (const row of rows) {
        if (options?.failAfterCount !== undefined && report.rotated >= options.failAfterCount) {
          report.failed += 1;
          report.errors.push({ integrationId: row.id, error: 'Simulated interruption during key rotation.' });
          break;
        }

        try {
          const currentKeyId = this.keyring.extractKeyId(row.encrypted_credentials);
          if (currentKeyId === this.keyring.activeKeyId) {
            report.alreadyCurrent += 1;
            continue;
          }

          const { plaintext } = this.keyring.decrypt(row.encrypted_credentials);
          const reEncrypted = this.keyring.encrypt(plaintext);
          // Mandatory round-trip verification BEFORE replacing persisted ciphertext
          const verified = this.keyring.decrypt(reEncrypted.ciphertext);
          if (verified.plaintext !== plaintext || verified.keyId !== this.keyring.activeKeyId) {
            throw new Error('Round-trip verification failed after re-encryption.');
          }

          const res = await this.db.execute(
            `UPDATE integrations
             SET encrypted_credentials = ?, key_version = ?, updated_at = ?
             WHERE id = ? AND encrypted_credentials = ?`,
            [reEncrypted.ciphertext, reEncrypted.keyId, nowIso(), row.id, row.encrypted_credentials],
          );

          if (res.changes === 1) {
            report.rotated += 1;
            await this.persistence?.saveIntegrationRow(row.id);
          } else {
            report.failed += 1;
            report.errors.push({ integrationId: row.id, error: 'Concurrent credential modification detected; skipped.' });
          }
        } catch (err) {
          report.failed += 1;
          report.errors.push({ integrationId: row.id, error: (err as Error).message });
        }
      }

      await recordAuditEvent(this.db, {
        actorId,
        actorType: 'system',
        action: 'vault.key_rotation',
        resourceType: 'keyring',
        resourceId: this.keyring.activeKeyId,
        outcome: report.failed === 0 ? 'success' : 'failure',
        metadata: {
          activeKeyId: report.activeKeyId,
          scanned: report.scanned,
          rotated: report.rotated,
          alreadyCurrent: report.alreadyCurrent,
          failed: report.failed,
        },
      });

      return report;
    });

    return locked.acquired && locked.result ? locked.result : empty;
  }

  /**
   * Checks whether an old key version can be safely retired (zero stored records reference it).
   */
  public async canRetireKey(keyId: string): Promise<{
    canRetire: boolean;
    dependentIntegrations: string[];
    reason: string;
  }> {
    if (keyId === this.keyring.activeKeyId) {
      return {
        canRetire: false,
        dependentIntegrations: [],
        reason: `Key '${keyId}' is the active encryption key and cannot be retired.`,
      };
    }

    const rows = await this.db.query<{ id: string; encrypted_credentials: string }>(
      'SELECT id, encrypted_credentials FROM integrations WHERE encrypted_credentials IS NOT NULL',
    );
    const dependents: string[] = [];
    for (const row of rows) {
      try {
        if (this.keyring.extractKeyId(row.encrypted_credentials) === keyId) {
          dependents.push(row.id);
        }
      } catch {
        dependents.push(`${row.id}:unparseable_envelope`);
      }
    }

    if (dependents.length > 0) {
      return {
        canRetire: false,
        dependentIntegrations: dependents,
        reason: `Cannot retire key '${keyId}' because ${dependents.length} integration record(s) still depend on it.`,
      };
    }

    return {
      canRetire: true,
      dependentIntegrations: [],
      reason: `No encrypted records depend on key '${keyId}'. Safe to remove from VANTA_KEYRING_JSON.`,
    };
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
