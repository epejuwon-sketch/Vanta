import { redactObject } from '../crypto.js';
import { inspectUntrustedText } from '../policy/promptGuard.js';

export interface CaravanConnectorConfig {
  baseUrl: string | null;
  token: string | null;
  requireHttps?: boolean;
  timeoutMs?: number;
}

export interface CaravanReadResult<T = Record<string, unknown>> {
  status: 'ok' | 'awaiting_configuration' | 'error';
  data: T | null;
  httpStatus: number | null;
  injectionFlagged: boolean;
  injectionReasons: string[];
  error: string | null;
}

/**
 * Strictly READ-ONLY CARAVAN connector architecture.
 * NOTE: No CARAVAN repository or live API specification is attached in this workspace.
 * Paths are configurable and live connectivity stays `awaiting_configuration` until
 * CARAVAN_API_BASE_URL and CARAVAN_API_TOKEN are provided.
 */
export class CaravanReadOnlyConnector {
  private readonly baseUrl: string | null;
  private readonly token: string | null;
  private readonly requireHttps: boolean;
  private readonly timeoutMs: number;

  constructor(config: CaravanConnectorConfig) {
    this.requireHttps = config.requireHttps ?? true;
    this.timeoutMs = config.timeoutMs ?? 8_000;
    this.token = config.token?.trim() || null;

    if (config.baseUrl?.trim()) {
      const parsed = new URL(config.baseUrl.trim());
      if (this.requireHttps && parsed.protocol !== 'https:' && parsed.hostname !== 'localhost' && parsed.hostname !== '127.0.0.1') {
        throw new Error('CARAVAN_API_BASE_URL must use HTTPS in production.');
      }
      if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
        throw new Error('CARAVAN_API_BASE_URL must use http:// or https://.');
      }
      this.baseUrl = parsed.toString().replace(/\/$/, '');
    } else {
      this.baseUrl = null;
    }
  }

  public isConfigured(): boolean {
    return Boolean(this.baseUrl && this.token);
  }

  /**
   * Unconditionally refuses write operations during v0.3.
   */
  public async writeForbidden(): Promise<never> {
    throw new Error('CARAVAN connector is strictly READ-ONLY in v0.3. Write operations are prohibited.');
  }

  public async readEndpoint<T = Record<string, unknown>>(
    method: string,
    relativePath: string,
  ): Promise<CaravanReadResult<T>> {
    if (method.toUpperCase() !== 'GET') {
      throw new Error(`CARAVAN connector denied HTTP method '${method}'. Only GET (read-only) requests are permitted.`);
    }
    if (!this.isConfigured()) {
      return {
        status: 'awaiting_configuration',
        data: null,
        httpStatus: null,
        injectionFlagged: false,
        injectionReasons: [],
        error: 'CARAVAN_API_BASE_URL and CARAVAN_API_TOKEN are not configured.',
      };
    }
    if (!relativePath.startsWith('/') || relativePath.includes('..') || relativePath.includes('//')) {
      throw new Error(`Invalid relative CARAVAN API path '${relativePath}'.`);
    }

    const url = `${this.baseUrl}${relativePath}`;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);

    try {
      const res = await fetch(url, {
        method: 'GET',
        headers: {
          Authorization: `Bearer ${this.token}`,
          Accept: 'application/json',
        },
        redirect: 'error',
        signal: controller.signal,
      });

      if (!res.ok) {
        return {
          status: 'error',
          data: null,
          httpStatus: res.status,
          injectionFlagged: false,
          injectionReasons: [],
          error: `CARAVAN API returned HTTP ${res.status}.`,
        };
      }

      const rawText = await res.text();
      if (rawText.length > 262_144) {
        return {
          status: 'error',
          data: null,
          httpStatus: res.status,
          injectionFlagged: false,
          injectionReasons: [],
          error: 'CARAVAN API response exceeded safe size limit (256 KiB).',
        };
      }

      // Parse JSON first, then inspect/sanitize every untrusted string value so
      // injected payloads cannot break JSON framing or slip through unflagged.
      const parsed = JSON.parse(rawText) as unknown;
      const injectionReasons: string[] = [];
      let injectionFlagged = false;

      const sanitizeDeep = (value: unknown): unknown => {
        if (typeof value === 'string') {
          const check = inspectUntrustedText(value);
          if (check.flagged) {
            injectionFlagged = true;
            for (const r of check.reasons) {
              if (!injectionReasons.includes(r)) injectionReasons.push(r);
            }
          }
          return check.sanitizedText;
        }
        if (Array.isArray(value)) return value.map(sanitizeDeep);
        if (value && typeof value === 'object') {
          const out: Record<string, unknown> = {};
          for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
            if (k === '__proto__' || k === 'constructor' || k === 'prototype') continue;
            out[k] = sanitizeDeep(v);
          }
          return out;
        }
        return value;
      };

      const sanitized = sanitizeDeep(parsed);
      const clean = redactObject(sanitized) as T;

      return {
        status: 'ok',
        data: clean,
        httpStatus: res.status,
        injectionFlagged,
        injectionReasons,
        error: null,
      };
    } catch (err) {
      return {
        status: 'error',
        data: null,
        httpStatus: null,
        injectionFlagged: false,
        injectionReasons: [],
        error: (err as Error).name === 'AbortError' ? 'CARAVAN API request timed out.' : 'Failed to read CARAVAN API.',
      };
    } finally {
      clearTimeout(timer);
    }
  }
}
