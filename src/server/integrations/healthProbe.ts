import type { DatabaseAdapter } from '../db/types.js';
import { nowIso, uid } from '../db/types.js';
import { createNotification } from '../audit.js';
import type { IntegrationsVault } from './vault.js';
import { inspectUntrustedText } from '../policy/promptGuard.js';

export interface ProbeOutcome {
  integrationId: string;
  status: 'healthy' | 'degraded' | 'unavailable' | 'expired' | 'rate_limited' | 'skipped';
  httpStatus: number | null;
  latencyMs: number;
  error: string | null;
  nextProbeAt: string | null;
}

export type CustomProbeFn = (
  integrationId: string,
  credentials: Record<string, string>,
) => Promise<{ ok: boolean; httpStatus: number | null; latencyMs: number; retryAfterSeconds?: number | null; error?: string | null }>;

/**
 * Scheduled, strictly read-only integration health probe service.
 * - Uses distributed advisory lock (`vanta:health_probes`).
 * - Applies exponential backoff (capped at 6 hours) to avoid hammering unavailable providers.
 * - NEVER sends messages, publishes content, spends money, mutates customer data, or grants agent permissions.
 */
export class IntegrationHealthProbeRunner {
  private readonly baseBackoffMs: number;
  private readonly maxBackoffMs: number;

  constructor(
    private readonly db: DatabaseAdapter,
    private readonly vault: IntegrationsVault,
    options?: { baseBackoffMs?: number; maxBackoffMs?: number },
  ) {
    this.baseBackoffMs = options?.baseBackoffMs ?? 60_000;
    this.maxBackoffMs = options?.maxBackoffMs ?? 6 * 60 * 60 * 1000;
  }

  public async runDueProbes(customProbe?: CustomProbeFn): Promise<{ lockAcquired: boolean; outcomes: ProbeOutcome[] }> {
    const locked = await this.db.withAdvisoryLock('vanta:health_probes', async () => {
      const now = nowIso();
      const rows = await this.db.query<{
        id: string;
        encrypted_credentials: string | null;
        token_expires_at: unknown;
        next_probe_at: unknown;
        probe_backoff_failures: unknown;
        disabled?: unknown;
      }>(
        `SELECT id, encrypted_credentials, token_expires_at, next_probe_at, probe_backoff_failures, disabled
         FROM integrations
         WHERE encrypted_credentials IS NOT NULL AND id NOT LIKE 'ai_provider_%'`,
      );

      const outcomes: ProbeOutcome[] = [];
      for (const row of rows) {
        if (this.db.fromBool(row.disabled)) {
          outcomes.push({
            integrationId: row.id,
            status: 'skipped',
            httpStatus: null,
            latencyMs: 0,
            error: 'Integration is disabled by operator.',
            nextProbeAt: null,
          });
          continue;
        }
        const nextProbeIso = this.db.toIso(row.next_probe_at);
        if (nextProbeIso && new Date(nextProbeIso).getTime() > new Date(now).getTime()) {
          outcomes.push({
            integrationId: row.id,
            status: 'skipped',
            httpStatus: null,
            latencyMs: 0,
            error: `Backing off until ${nextProbeIso}.`,
            nextProbeAt: nextProbeIso,
          });
          continue;
        }
        outcomes.push(await this.probeOne(row.id, this.db.toNum(row.probe_backoff_failures), customProbe));
      }
      return outcomes;
    });

    return { lockAcquired: locked.acquired, outcomes: locked.result ?? [] };
  }

  private async probeOne(
    integrationId: string,
    priorFailures: number,
    customProbe?: CustomProbeFn,
  ): Promise<ProbeOutcome> {
    const ts = nowIso();
    let stored: Awaited<ReturnType<IntegrationsVault['decryptForSystemLifecycle']>>;

    try {
      stored = await this.vault.decryptForSystemLifecycle(integrationId);
    } catch (err) {
      return this.recordResult(integrationId, priorFailures, 'degraded', null, 0, (err as Error).message, null);
    }
    if (!stored) {
      return { integrationId, status: 'skipped', httpStatus: null, latencyMs: 0, error: 'No credentials stored.', nextProbeAt: null };
    }

    if (stored.tokenExpiresAt && new Date(stored.tokenExpiresAt).getTime() <= Date.now()) {
      await this.vault.markExpired(integrationId, 'Access token expired.');
      await createNotification(this.db, {
        severity: 'warning',
        title: `Integration Token Expired: ${integrationId}`,
        message: 'Stored credential has expired. Re-authenticate or refresh token in Integrations.',
      });
      return this.recordResult(integrationId, priorFailures, 'expired', null, 0, 'Access token expired.', null);
    }

    if (!customProbe) {
      // Safe read-only default: never invent unconfigured remote probe endpoints!
      const result = await this.defaultReadOnlyProbe(integrationId, stored.credentials);
      if (result === null) {
        await this.db.execute(
          'UPDATE integrations SET last_probe_at = ?, updated_at = ? WHERE id = ?',
          [ts, ts, integrationId],
        );
        return {
          integrationId,
          status: 'skipped',
          httpStatus: null,
          latencyMs: 0,
          error: 'No verified read-only health endpoint configured for this provider.',
          nextProbeAt: null,
        };
      }
      return this.classifyAndRecord(integrationId, priorFailures, result);
    }

    try {
      const res = await customProbe(integrationId, stored.credentials);
      return this.classifyAndRecord(integrationId, priorFailures, res);
    } catch {
      return this.recordResult(integrationId, priorFailures, 'unavailable', null, 0, 'Network error or probe timeout.', null);
    }
  }

  private async defaultReadOnlyProbe(
    integrationId: string,
    credentials: Record<string, string>,
  ): Promise<{ ok: boolean; httpStatus: number | null; latencyMs: number; retryAfterSeconds?: number | null; error?: string | null } | null> {
    if (integrationId === 'github' && credentials.token) {
      const start = Date.now();
      const res = await fetch('https://api.github.com/user', {
        method: 'GET',
        headers: {
          Authorization: `Bearer ${credentials.token}`,
          Accept: 'application/vnd.github+json',
          'User-Agent': 'VANTA-OS-HealthProbe',
        },
        redirect: 'error',
      });
      return { ok: res.ok, httpStatus: res.status, latencyMs: Date.now() - start, retryAfterSeconds: parseRetryAfter(res.headers.get('retry-after')) };
    }
    if (integrationId === 'cloudflare' && credentials.token) {
      const start = Date.now();
      const res = await fetch('https://api.cloudflare.com/client/v4/user/tokens/verify', {
        method: 'GET',
        headers: { Authorization: `Bearer ${credentials.token}` },
        redirect: 'error',
      });
      return { ok: res.ok, httpStatus: res.status, latencyMs: Date.now() - start, retryAfterSeconds: parseRetryAfter(res.headers.get('retry-after')) };
    }
    return null;
  }

  private async classifyAndRecord(
    integrationId: string,
    priorFailures: number,
    res: { ok: boolean; httpStatus: number | null; latencyMs: number; retryAfterSeconds?: number | null; error?: string | null },
  ): Promise<ProbeOutcome> {
    // Sanitize untrusted provider error text so prompt injections cannot slip into DB/alerts
    const guard = res.error ? inspectUntrustedText(res.error) : null;
    const rawErr = guard
      ? guard.flagged
        ? `[REDACTED_UNTRUSTED_PROVIDER_ERROR: ${guard.reasons.join('; ')}]`
        : guard.sanitizedText.slice(0, 300)
      : null;

    if (res.ok) {
      return this.recordResult(integrationId, priorFailures, 'healthy', res.httpStatus, res.latencyMs, null, null);
    }
    if (res.httpStatus === 401 || res.httpStatus === 403) {
      await this.vault.markExpired(integrationId, `Authentication failed (HTTP ${res.httpStatus}).`);
      await createNotification(this.db, {
        severity: 'warning',
        title: `Integration Auth Failure: ${integrationId}`,
        message: `Health probe returned HTTP ${res.httpStatus}. Token may be revoked or expired.`,
      });
      return this.recordResult(integrationId, priorFailures, 'expired', res.httpStatus, res.latencyMs, `HTTP ${res.httpStatus} auth failure`, null);
    }
    if (res.httpStatus === 429) {
      return this.recordResult(
        integrationId,
        priorFailures,
        'rate_limited',
        429,
        res.latencyMs,
        rawErr ?? 'Provider rate limit exceeded (HTTP 429).',
        res.retryAfterSeconds ?? null,
      );
    }
    return this.recordResult(
      integrationId,
      priorFailures,
      'unavailable',
      res.httpStatus,
      res.latencyMs,
      rawErr ?? `Provider returned HTTP ${res.httpStatus ?? 'error'}.`,
      null,
    );
  }

  private async recordResult(
    integrationId: string,
    priorFailures: number,
    status: ProbeOutcome['status'],
    httpStatus: number | null,
    latencyMs: number,
    error: string | null,
    retryAfterSeconds: number | null,
  ): Promise<ProbeOutcome> {
    const ts = nowIso();
    const isOk = status === 'healthy';
    const failures = isOk ? 0 : priorFailures + 1;
    const backoffMs = isOk
      ? 5 * 60_000
      : retryAfterSeconds !== null
        ? Math.min(this.maxBackoffMs, retryAfterSeconds * 1000)
        : Math.min(this.maxBackoffMs, this.baseBackoffMs * 2 ** Math.min(failures, 10));
    const nextProbeAt = new Date(Date.now() + backoffMs).toISOString();

    const failureCategory = isOk ? null : status;
    await this.db.execute(
      `UPDATE integrations
       SET health_status = ?,
           connection_status = ?,
           auth_status = CASE WHEN ? = 'expired' THEN 'expired' WHEN ? = 'healthy' THEN 'authenticated' ELSE auth_status END,
           last_probe_at = ?,
           next_probe_at = ?,
           probe_backoff_failures = ?,
           last_probe_latency_ms = ?,
           last_success_at = CASE WHEN ? = 'healthy' THEN ? ELSE last_success_at END,
           last_verified_at = CASE WHEN ? = 'healthy' THEN ? ELSE last_verified_at END,
           last_failure_category = ?,
           last_error = ?,
           updated_at = ?
       WHERE id = ?`,
      [
        status === 'healthy' ? 'healthy' : status === 'expired' || status === 'rate_limited' ? 'degraded' : 'unavailable',
        status === 'healthy' ? 'connected' : 'error',
        status,
        status,
        ts,
        nextProbeAt,
        failures,
        latencyMs,
        status,
        ts,
        status,
        ts,
        failureCategory,
        error,
        ts,
        integrationId,
      ],
    );

    await this.db.execute(
      `INSERT INTO health_probe_history (id, integration_id, status, http_status, latency_ms, error_summary, checked_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
      [uid(), integrationId, status, httpStatus, latencyMs, error, ts],
    );

    return { integrationId, status, httpStatus, latencyMs, error, nextProbeAt };
  }
}

function parseRetryAfter(header: string | null): number | null {
  if (!header) return null;
  const sec = Number.parseInt(header.trim(), 10);
  return Number.isFinite(sec) && sec >= 0 && sec <= 3600 ? sec : null;
}
