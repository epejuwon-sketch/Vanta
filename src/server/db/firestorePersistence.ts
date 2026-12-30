import type { DatabaseAdapter } from './types.js';
import { logEvent } from '../logger.js';

export interface FirestorePersistenceConfig {
  projectId: string;
  databaseId: string;
  fetchFn?: typeof fetch;
  tokenProvider?: () => Promise<string>;
  timeoutMs?: number;
}

export interface CredentialPersistence {
  isEnabled(): boolean;
  saveIntegrationRow(id: string): Promise<void>;
  saveProviderVerification(entry: {
    id: string;
    provider: string;
    model: string;
    verificationMode: string;
    status: string;
    httpStatus: number | null;
    latencyMs: number;
    failureCategory: string | null;
    errorSummary: string | null;
    estimatedCostUsd: number;
    verifiedBy: string;
    checkedAt: string;
  }): Promise<void>;
  saveUserSettings(userId: string): Promise<void>;
  hydrateAll(options?: { ensureOpenPreviewUser?: () => Promise<unknown> }): Promise<{
    integrationsRestored: number;
    verificationsRestored: number;
    settingsRestored: number;
    errors: number;
  }>;
  getStatus(): {
    enabled: boolean;
    backend: 'firestore' | 'none';
    projectId: string | null;
    databaseId: string | null;
    lastHydratedAt: string | null;
    lastHydratedCount: number;
    lastSyncAt: string | null;
    lastError: string | null;
  };
}

type FirestoreValue =
  | { stringValue: string }
  | { integerValue: string }
  | { doubleValue: number }
  | { booleanValue: boolean }
  | { nullValue: null };

interface FirestoreDocument {
  name?: string;
  fields?: Record<string, FirestoreValue>;
}

interface FirestoreListResponse {
  documents?: FirestoreDocument[];
  nextPageToken?: string;
}

const INTEGRATION_COLUMNS = [
  'id',
  'name',
  'category',
  'description',
  'connection_status',
  'auth_status',
  'capability_status',
  'health_status',
  'supported_actions_json',
  'unsupported_notes',
  'granted_permissions_json',
  'requires_oauth',
  'encrypted_credentials',
  'key_version',
  'token_expires_at',
  'last_probe_at',
  'next_probe_at',
  'probe_backoff_failures',
  'last_probe_latency_ms',
  'last_verified_at',
  'last_failure_category',
  'disabled',
  'last_success_at',
  'last_error',
  'updated_at',
] as const;

const USER_SETTINGS_COLUMNS = [
  'user_id',
  'preferred_provider',
  'preferred_model',
  'temperature',
  'max_tokens',
  'global_autonomy_level',
  'voice_enabled',
  'notifications_enabled',
  'daily_ai_cost_cap_usd',
  'reduce_motion',
  'updated_at',
] as const;

function encodeValue(val: unknown): FirestoreValue {
  if (val === null || val === undefined) return { nullValue: null };
  if (typeof val === 'boolean') return { booleanValue: val };
  if (typeof val === 'number') {
    if (!Number.isFinite(val)) return { nullValue: null };
    return Number.isInteger(val) ? { integerValue: String(val) } : { doubleValue: val };
  }
  return { stringValue: String(val) };
}

function decodeValue(val: FirestoreValue | undefined): string | number | boolean | null {
  if (!val || 'nullValue' in val) return null;
  if ('stringValue' in val) return val.stringValue;
  if ('booleanValue' in val) return val.booleanValue;
  if ('integerValue' in val) {
    const parsed = Number.parseInt(val.integerValue, 10);
    return Number.isNaN(parsed) ? null : parsed;
  }
  if ('doubleValue' in val) return Number.isFinite(val.doubleValue) ? val.doubleValue : null;
  return null;
}

function encodeFields(record: Record<string, unknown>, keys: readonly string[]): Record<string, FirestoreValue> {
  const fields: Record<string, FirestoreValue> = {};
  for (const k of keys) {
    fields[k] = encodeValue(record[k]);
  }
  return fields;
}

function safeDocId(raw: string): string {
  // Firestore document IDs must not contain '/' and should remain URL-safe.
  return encodeURIComponent(raw.replaceAll('/', '_'));
}

export class FirestoreCredentialStore implements CredentialPersistence {
  private readonly projectId: string;
  private readonly databaseId: string;
  private readonly fetchFn: typeof fetch;
  private readonly customTokenProvider?: () => Promise<string>;
  private readonly timeoutMs: number;
  private cachedToken: { token: string; expiresAtMs: number } | null = null;
  private lastHydratedAt: string | null = null;
  private lastHydratedCount = 0;
  private lastSyncAt: string | null = null;
  private lastError: string | null = null;

  constructor(
    private readonly db: DatabaseAdapter,
    cfg: FirestorePersistenceConfig,
  ) {
    this.projectId = cfg.projectId.trim();
    this.databaseId = cfg.databaseId.trim();
    this.fetchFn = cfg.fetchFn ?? globalThis.fetch;
    this.customTokenProvider = cfg.tokenProvider;
    this.timeoutMs = cfg.timeoutMs ?? 8000;
  }

  public isEnabled(): boolean {
    return Boolean(this.projectId && this.databaseId);
  }

  public getStatus() {
    return {
      enabled: this.isEnabled(),
      backend: this.isEnabled() ? ('firestore' as const) : ('none' as const),
      projectId: this.isEnabled() ? this.projectId : null,
      databaseId: this.isEnabled() ? this.databaseId : null,
      lastHydratedAt: this.lastHydratedAt,
      lastHydratedCount: this.lastHydratedCount,
      lastSyncAt: this.lastSyncAt,
      lastError: this.lastError,
    };
  }

  private get baseDocumentsUrl(): string {
    return `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(this.projectId)}/databases/${encodeURIComponent(this.databaseId)}/documents`;
  }

  private async getAccessToken(): Promise<string> {
    if (this.customTokenProvider) return this.customTokenProvider();
    if (this.cachedToken && Date.now() < this.cachedToken.expiresAtMs - 60_000) {
      return this.cachedToken.token;
    }
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 5000);
    try {
      const res = await this.fetchFn(
        'http://metadata.google.internal/computeMetadata/v1/instance/service-accounts/default/token',
        {
          headers: { 'Metadata-Flavor': 'Google' },
          signal: ctrl.signal,
        },
      );
      if (!res.ok) {
        throw new Error(`Metadata server token fetch failed (HTTP ${res.status}).`);
      }
      const data = (await res.json()) as { access_token?: string; expires_in?: number };
      if (!data.access_token) {
        throw new Error('Metadata server returned no access_token.');
      }
      const ttlMs = typeof data.expires_in === 'number' && data.expires_in > 0 ? data.expires_in * 1000 : 300_000;
      this.cachedToken = { token: data.access_token, expiresAtMs: Date.now() + ttlMs };
      return data.access_token;
    } finally {
      clearTimeout(timer);
    }
  }

  private async requestWithRetry(
    url: string,
    init: RequestInit,
    allowRetry: boolean,
  ): Promise<Response> {
    const token = await this.getAccessToken();
    const maxAttempts = allowRetry ? 2 : 1;
    let lastErr: unknown = null;

    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), this.timeoutMs);
      try {
        const res = await this.fetchFn(url, {
          ...init,
          headers: {
            Authorization: `Bearer ${token}`,
            Accept: 'application/json',
            ...(init.headers ?? {}),
          },
          signal: ctrl.signal,
        });
        if ((res.status === 429 || res.status >= 500) && attempt < maxAttempts) {
          await new Promise((r) => setTimeout(r, 250));
          continue;
        }
        return res;
      } catch (err) {
        lastErr = err;
        if (attempt < maxAttempts) {
          await new Promise((r) => setTimeout(r, 250));
          continue;
        }
      } finally {
        clearTimeout(timer);
      }
    }
    throw lastErr instanceof Error ? lastErr : new Error('Firestore request failed.');
  }

  private async upsertDoc(collection: string, docId: string, fields: Record<string, FirestoreValue>): Promise<void> {
    const url = `${this.baseDocumentsUrl}/${collection}/${safeDocId(docId)}`;
    const res = await this.requestWithRetry(
      url,
      {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ fields }),
      },
      true,
    );
    if (!res.ok) {
      const errMsg = `Firestore save to ${collection}/${docId} failed (HTTP ${res.status}).`;
      this.lastError = errMsg;
      logEvent('error', 'firestore.save_failed', { collection, docId, httpStatus: res.status });
      throw new Error(errMsg);
    }
    this.lastSyncAt = new Date().toISOString();
    this.lastError = null;
  }

  private async listCollection(collection: string): Promise<FirestoreDocument[]> {
    const docs: FirestoreDocument[] = [];
    let pageToken: string | undefined;

    do {
      const url = new URL(`${this.baseDocumentsUrl}/${collection}`);
      url.searchParams.set('pageSize', '200');
      if (pageToken) url.searchParams.set('pageToken', pageToken);
      const res = await this.requestWithRetry(url.toString(), { method: 'GET' }, true);
      if (res.status === 404) return [];
      if (!res.ok) {
        throw new Error(`Firestore list ${collection} failed (HTTP ${res.status}).`);
      }
      const data = (await res.json()) as FirestoreListResponse;
      if (Array.isArray(data.documents)) {
        docs.push(...data.documents);
      }
      pageToken = data.nextPageToken;
    } while (pageToken);

    return docs;
  }

  public async saveIntegrationRow(id: string): Promise<void> {
    if (!this.isEnabled()) return;
    const row = await this.db.queryOne<Record<string, unknown>>(
      'SELECT * FROM integrations WHERE id = ?',
      [id],
    );
    if (!row) return;
    // Note: encrypted_credentials is already AES-256-GCM encrypted before entering the DB.
    const fields = encodeFields(row, INTEGRATION_COLUMNS);
    await this.upsertDoc('vanta_integrations', id, fields);
    logEvent('info', 'firestore.integration_saved', {
      integrationId: id,
      hasEncryptedCredentials: Boolean(row.encrypted_credentials),
      keyVersion: row.key_version ?? null,
    });
  }

  public async saveProviderVerification(entry: {
    id: string;
    provider: string;
    model: string;
    verificationMode: string;
    status: string;
    httpStatus: number | null;
    latencyMs: number;
    failureCategory: string | null;
    errorSummary: string | null;
    estimatedCostUsd: number;
    verifiedBy: string;
    checkedAt: string;
  }): Promise<void> {
    if (!this.isEnabled()) return;
    try {
      const fields: Record<string, FirestoreValue> = {
        id: encodeValue(entry.id),
        provider: encodeValue(entry.provider),
        model: encodeValue(entry.model),
        verification_mode: encodeValue(entry.verificationMode),
        status: encodeValue(entry.status),
        http_status: encodeValue(entry.httpStatus),
        latency_ms: encodeValue(entry.latencyMs),
        failure_category: encodeValue(entry.failureCategory),
        error_summary: encodeValue(entry.errorSummary),
        estimated_cost_usd: encodeValue(entry.estimatedCostUsd),
        verified_by: encodeValue(entry.verifiedBy),
        checked_at: encodeValue(entry.checkedAt),
      };
      await this.upsertDoc('vanta_provider_verifications', entry.provider, fields);
    } catch (err) {
      logEvent('warn', 'firestore.verification_save_failed', {
        provider: entry.provider,
        error: (err as Error).message,
      });
    }
  }

  public async saveUserSettings(userId: string): Promise<void> {
    if (!this.isEnabled()) return;
    const row = await this.db.queryOne<Record<string, unknown>>(
      'SELECT * FROM user_settings WHERE user_id = ?',
      [userId],
    );
    if (!row) return;
    try {
      await this.upsertDoc('vanta_user_settings', userId, encodeFields(row, USER_SETTINGS_COLUMNS));
    } catch (err) {
      logEvent('warn', 'firestore.user_settings_save_failed', {
        userId,
        error: (err as Error).message,
      });
    }
  }

  public async hydrateAll(options?: { ensureOpenPreviewUser?: () => Promise<unknown> }): Promise<{
    integrationsRestored: number;
    verificationsRestored: number;
    settingsRestored: number;
    errors: number;
  }> {
    if (!this.isEnabled()) {
      return { integrationsRestored: 0, verificationsRestored: 0, settingsRestored: 0, errors: 0 };
    }

    let integrationsRestored = 0;
    let verificationsRestored = 0;
    let settingsRestored = 0;
    let errors = 0;

    try {
      const intgDocs = await this.listCollection('vanta_integrations');
      for (const doc of intgDocs) {
        const f = doc.fields;
        if (!f) continue;
        const id = decodeValue(f.id);
        if (typeof id !== 'string' || !id) continue;
        try {
          const vals: Record<string, string | number | boolean | null> = {};
          for (const col of INTEGRATION_COLUMNS) {
            vals[col] = decodeValue(f[col]);
          }
          const existing = await this.db.queryOne<{ id: string }>('SELECT id FROM integrations WHERE id = ?', [id]);
          if (existing) {
            await this.db.execute(
              `UPDATE integrations
               SET connection_status = ?,
                   auth_status = ?,
                   capability_status = ?,
                   health_status = ?,
                   granted_permissions_json = ?,
                   encrypted_credentials = ?,
                   key_version = ?,
                   token_expires_at = ?,
                   last_probe_at = ?,
                   next_probe_at = ?,
                   probe_backoff_failures = ?,
                   last_probe_latency_ms = ?,
                   last_verified_at = ?,
                   last_failure_category = ?,
                   disabled = ?,
                   last_success_at = ?,
                   last_error = ?,
                   updated_at = ?
               WHERE id = ?`,
              [
                String(vals.connection_status ?? 'disconnected'),
                String(vals.auth_status ?? 'not_configured'),
                String(vals.capability_status ?? 'awaiting_configuration'),
                String(vals.health_status ?? 'unknown'),
                String(vals.granted_permissions_json ?? '[]'),
                vals.encrypted_credentials === null ? null : String(vals.encrypted_credentials),
                vals.key_version === null ? null : String(vals.key_version),
                vals.token_expires_at === null ? null : String(vals.token_expires_at),
                vals.last_probe_at === null ? null : String(vals.last_probe_at),
                vals.next_probe_at === null ? null : String(vals.next_probe_at),
                typeof vals.probe_backoff_failures === 'number' ? vals.probe_backoff_failures : 0,
                typeof vals.last_probe_latency_ms === 'number' ? vals.last_probe_latency_ms : null,
                vals.last_verified_at === null ? null : String(vals.last_verified_at),
                vals.last_failure_category === null ? null : String(vals.last_failure_category),
                this.db.toBool(Boolean(vals.disabled)),
                vals.last_success_at === null ? null : String(vals.last_success_at),
                vals.last_error === null ? null : String(vals.last_error),
                String(vals.updated_at ?? new Date().toISOString()),
                id,
              ],
            );
          } else {
            await this.db.execute(
              `INSERT INTO integrations (
                 id, name, category, description, connection_status, auth_status, capability_status,
                 health_status, supported_actions_json, unsupported_notes, granted_permissions_json,
                 requires_oauth, encrypted_credentials, key_version, token_expires_at,
                 last_probe_at, next_probe_at, probe_backoff_failures, last_probe_latency_ms,
                 last_verified_at, last_failure_category, disabled, last_success_at, last_error, updated_at
               ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
              [
                id,
                String(vals.name ?? id),
                String(vals.category ?? 'ai_provider'),
                String(vals.description ?? ''),
                String(vals.connection_status ?? 'disconnected'),
                String(vals.auth_status ?? 'not_configured'),
                String(vals.capability_status ?? 'awaiting_configuration'),
                String(vals.health_status ?? 'unknown'),
                String(vals.supported_actions_json ?? '[]'),
                String(vals.unsupported_notes ?? ''),
                String(vals.granted_permissions_json ?? '[]'),
                this.db.toBool(Boolean(vals.requires_oauth)),
                vals.encrypted_credentials === null ? null : String(vals.encrypted_credentials),
                vals.key_version === null ? null : String(vals.key_version),
                vals.token_expires_at === null ? null : String(vals.token_expires_at),
                vals.last_probe_at === null ? null : String(vals.last_probe_at),
                vals.next_probe_at === null ? null : String(vals.next_probe_at),
                typeof vals.probe_backoff_failures === 'number' ? vals.probe_backoff_failures : 0,
                typeof vals.last_probe_latency_ms === 'number' ? vals.last_probe_latency_ms : null,
                vals.last_verified_at === null ? null : String(vals.last_verified_at),
                vals.last_failure_category === null ? null : String(vals.last_failure_category),
                this.db.toBool(Boolean(vals.disabled)),
                vals.last_success_at === null ? null : String(vals.last_success_at),
                vals.last_error === null ? null : String(vals.last_error),
                String(vals.updated_at ?? new Date().toISOString()),
              ],
            );
          }
          integrationsRestored += 1;
        } catch (err) {
          errors += 1;
          logEvent('warn', 'firestore.hydrate_integration_failed', {
            integrationId: id,
            error: (err as Error).message,
          });
        }
      }
    } catch (err) {
      errors += 1;
      this.lastError = (err as Error).message;
      logEvent('error', 'firestore.hydrate_integrations_failed', { error: (err as Error).message });
    }

    try {
      const verDocs = await this.listCollection('vanta_provider_verifications');
      for (const doc of verDocs) {
        const f = doc.fields;
        if (!f) continue;
        const id = decodeValue(f.id);
        const provider = decodeValue(f.provider);
        if (typeof id !== 'string' || typeof provider !== 'string') continue;
        try {
          await this.db.execute(
            `INSERT INTO provider_verifications (
               id, provider, model, verification_mode, status, http_status, latency_ms,
               failure_category, error_summary, estimated_cost_usd, verified_by, checked_at
             ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
             ON CONFLICT (id) DO NOTHING`,
            [
              id,
              provider,
              String(decodeValue(f.model) ?? ''),
              String(decodeValue(f.verification_mode) ?? 'metadata_health_check'),
              String(decodeValue(f.status) ?? 'unverified'),
              typeof decodeValue(f.http_status) === 'number' ? Number(decodeValue(f.http_status)) : null,
              typeof decodeValue(f.latency_ms) === 'number' ? Number(decodeValue(f.latency_ms)) : 0,
              decodeValue(f.failure_category) === null ? null : String(decodeValue(f.failure_category)),
              decodeValue(f.error_summary) === null ? null : String(decodeValue(f.error_summary)),
              typeof decodeValue(f.estimated_cost_usd) === 'number' ? Number(decodeValue(f.estimated_cost_usd)) : 0,
              String(decodeValue(f.verified_by) ?? 'system'),
              String(decodeValue(f.checked_at) ?? new Date().toISOString()),
            ],
          );
          verificationsRestored += 1;
        } catch (err) {
          errors += 1;
          logEvent('warn', 'firestore.hydrate_verification_failed', {
            provider,
            error: (err as Error).message,
          });
        }
      }
    } catch (err) {
      errors += 1;
      logEvent('warn', 'firestore.hydrate_verifications_failed', { error: (err as Error).message });
    }

    try {
      const settingsDocs = await this.listCollection('vanta_user_settings');
      if (settingsDocs.length > 0 && options?.ensureOpenPreviewUser) {
        await options.ensureOpenPreviewUser();
      }
      for (const doc of settingsDocs) {
        const f = doc.fields;
        if (!f) continue;
        const userId = decodeValue(f.user_id);
        if (typeof userId !== 'string' || !userId) continue;
        const userExists = await this.db.queryOne<{ id: string }>('SELECT id FROM users WHERE id = ?', [userId]);
        if (!userExists) continue;
        try {
          const existing = await this.db.queryOne<{ user_id: string }>(
            'SELECT user_id FROM user_settings WHERE user_id = ?',
            [userId],
          );
          const preferredProvider = String(decodeValue(f.preferred_provider) ?? 'gemini');
          const preferredModel = String(decodeValue(f.preferred_model) ?? 'gemini-3.5-flash-lite');
          const temperature = typeof decodeValue(f.temperature) === 'number' ? Number(decodeValue(f.temperature)) : 0.2;
          const maxTokens = typeof decodeValue(f.max_tokens) === 'number' ? Number(decodeValue(f.max_tokens)) : 2048;
          const autonomy = String(decodeValue(f.global_autonomy_level) ?? 'supervised_autonomous');
          const voiceEnabled = this.db.toBool(decodeValue(f.voice_enabled) !== false && decodeValue(f.voice_enabled) !== 0);
          const notifEnabled = this.db.toBool(decodeValue(f.notifications_enabled) !== false && decodeValue(f.notifications_enabled) !== 0);
          const dailyCap = typeof decodeValue(f.daily_ai_cost_cap_usd) === 'number' ? Number(decodeValue(f.daily_ai_cost_cap_usd)) : 5.0;
          const reduceMotion = this.db.toBool(Boolean(decodeValue(f.reduce_motion)));
          const updatedAt = String(decodeValue(f.updated_at) ?? new Date().toISOString());

          if (existing) {
            await this.db.execute(
              `UPDATE user_settings
               SET preferred_provider = ?, preferred_model = ?, temperature = ?, max_tokens = ?,
                   global_autonomy_level = ?, voice_enabled = ?, notifications_enabled = ?,
                   daily_ai_cost_cap_usd = ?, reduce_motion = ?, updated_at = ?
               WHERE user_id = ?`,
              [
                preferredProvider,
                preferredModel,
                temperature,
                maxTokens,
                autonomy,
                voiceEnabled,
                notifEnabled,
                dailyCap,
                reduceMotion,
                updatedAt,
                userId,
              ],
            );
          } else {
            await this.db.execute(
              `INSERT INTO user_settings (
                 user_id, preferred_provider, preferred_model, temperature, max_tokens,
                 global_autonomy_level, voice_enabled, notifications_enabled,
                 daily_ai_cost_cap_usd, reduce_motion, updated_at
               ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
              [
                userId,
                preferredProvider,
                preferredModel,
                temperature,
                maxTokens,
                autonomy,
                voiceEnabled,
                notifEnabled,
                dailyCap,
                reduceMotion,
                updatedAt,
              ],
            );
          }
          settingsRestored += 1;
        } catch (err) {
          errors += 1;
          logEvent('warn', 'firestore.hydrate_user_settings_failed', {
            userId,
            error: (err as Error).message,
          });
        }
      }
    } catch (err) {
      errors += 1;
      logEvent('warn', 'firestore.hydrate_settings_failed', { error: (err as Error).message });
    }

    this.lastHydratedAt = new Date().toISOString();
    this.lastHydratedCount = integrationsRestored;
    if (errors === 0) this.lastError = null;
    logEvent('info', 'firestore.hydrate_complete', {
      projectId: this.projectId,
      databaseId: this.databaseId,
      integrationsRestored,
      verificationsRestored,
      settingsRestored,
      errors,
    });
    return { integrationsRestored, verificationsRestored, settingsRestored, errors };
  }
}
