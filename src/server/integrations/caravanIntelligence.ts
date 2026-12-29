import { z } from 'zod';
import type { DatabaseAdapter } from '../db/types.js';
import { nowIso, parseJsonField, uid } from '../db/types.js';
import type { CaravanReadOnlyConnector } from './caravanConnector.js';
import { inspectUntrustedText } from '../policy/promptGuard.js';

/**
 * Strict read-only schemas for generic CARAVAN intelligence payloads.
 * Unavailable fields remain `null` — NEVER fabricated.
 *
 * IMPORTANT: No CARAVAN repository or live API specification is attached in this workspace.
 * Endpoint paths MUST be explicitly supplied via environment configuration once verified.
 */
export const CaravanOpportunitySchema = z.object({
  id: z.string().min(1).max(160),
  title: z.string().min(1).max(300),
  provider: z.string().max(200).nullable().optional().default(null),
  category: z.string().max(120).nullable().optional().default(null),
  deadline: z.string().max(80).nullable().optional().default(null),
  eligibility: z.string().max(2000).nullable().optional().default(null),
  applicantCategories: z.array(z.string().max(120)).optional().default([]),
  verificationStatus: z
    .enum(['verified', 'pending', 'unverified', 'expired', 'unknown'])
    .optional()
    .default('unverified'),
  sourceUrl: z.string().max(500).nullable().optional().default(null),
  updatedAt: z.string().max(80).nullable().optional().default(null),
});

export const CaravanOpportunitiesEnvelopeSchema = z.object({
  opportunities: z.array(CaravanOpportunitySchema).max(200),
  sourceTimestamp: z.string().max(80).nullable().optional().default(null),
});

export const CaravanOperationalHealthSchema = z.object({
  status: z.enum(['ok', 'degraded', 'unavailable', 'unknown']).default('unknown'),
  environment: z.string().max(64).nullable().optional().default(null),
  version: z.string().max(64).nullable().optional().default(null),
  timestamp: z.string().max(80).nullable().optional().default(null),
});

export const CaravanAggregateMetricsSchema = z.object({
  visitors: z.number().nonnegative().nullable().optional().default(null),
  registrations: z.number().nonnegative().nullable().optional().default(null),
  activeUsers: z.number().nonnegative().nullable().optional().default(null),
  verifiedOpportunities: z.number().nonnegative().nullable().optional().default(null),
  billingEnabled: z.boolean().nullable().optional().default(null),
  periodLabel: z.string().max(120).nullable().optional().default(null),
  asOf: z.string().max(80).nullable().optional().default(null),
});

export type CaravanIntelCategory = 'opportunities' | 'health' | 'metrics';

export interface CaravanIntelligenceResult<T> {
  category: CaravanIntelCategory;
  status: 'ok' | 'awaiting_configuration' | 'schema_error' | 'error';
  data: T | null;
  sourceOrigin: string | null;
  endpointPath: string | null;
  httpStatus: number | null;
  schemaValid: boolean;
  injectionFlagged: boolean;
  injectionReasons: string[];
  error: string | null;
  snapshotId: string | null;
  fetchedAt: string;
}

export interface CaravanConfiguredPaths {
  healthPath: string | null;
  opportunitiesPath: string | null;
  metricsPath: string | null;
}

export class CaravanIntelligenceService {
  constructor(
    private readonly db: DatabaseAdapter,
    private readonly connector: CaravanReadOnlyConnector,
    private readonly configuredPaths: CaravanConfiguredPaths,
    private readonly sourceOrigin: string | null,
  ) {}

  public getStatus() {
    const hasAnyPath = Boolean(
      this.configuredPaths.healthPath ||
        this.configuredPaths.opportunitiesPath ||
        this.configuredPaths.metricsPath,
    );
    return {
      configured: this.connector.isConfigured(),
      apiSpecAttached: false,
      mode: 'read_only' as const,
      pathsConfigured: {
        health: Boolean(this.configuredPaths.healthPath),
        opportunities: Boolean(this.configuredPaths.opportunitiesPath),
        metrics: Boolean(this.configuredPaths.metricsPath),
      },
      capabilityStatus: !this.connector.isConfigured()
        ? 'awaiting_configuration'
        : hasAnyPath
          ? 'partially_operational'
          : 'awaiting_configuration',
      note: !this.connector.isConfigured()
        ? 'CARAVAN_API_BASE_URL and CARAVAN_API_TOKEN are not configured. No undocumented endpoints are assumed.'
        : hasAnyPath
          ? 'Read-only CARAVAN connector configured with explicit GET paths. Verification requires an authenticated test.'
          : 'CARAVAN credentials configured, but no verified GET endpoint paths (CARAVAN_HEALTH_PATH / CARAVAN_OPPORTUNITIES_PATH / CARAVAN_METRICS_PATH) are set.',
    };
  }

  public async fetchCategory(category: CaravanIntelCategory): Promise<CaravanIntelligenceResult<unknown>> {
    const path =
      category === 'health'
        ? this.configuredPaths.healthPath
        : category === 'opportunities'
          ? this.configuredPaths.opportunitiesPath
          : this.configuredPaths.metricsPath;

    const schema =
      category === 'health'
        ? CaravanOperationalHealthSchema
        : category === 'opportunities'
          ? CaravanOpportunitiesEnvelopeSchema
          : CaravanAggregateMetricsSchema;

    const fetchedAt = nowIso();

    if (!this.connector.isConfigured() || !path) {
      return {
        category,
        status: 'awaiting_configuration',
        data: null,
        sourceOrigin: this.sourceOrigin,
        endpointPath: path ?? null,
        httpStatus: null,
        schemaValid: false,
        injectionFlagged: false,
        injectionReasons: [],
        error: !this.connector.isConfigured()
          ? 'CARAVAN connector awaiting configuration (CARAVAN_API_BASE_URL / CARAVAN_API_TOKEN).'
          : `No verified GET endpoint configured for CARAVAN '${category}'.`,
        snapshotId: null,
        fetchedAt,
      };
    }

    const res = await this.connector.readEndpoint<unknown>('GET', path);

    if (res.status !== 'ok') {
      const safeErr = res.error ? inspectUntrustedText(res.error).sanitizedText.slice(0, 300) : 'Upstream request failed.';
      const snapshotId = await this.saveSnapshot({
        category,
        endpointPath: path,
        httpStatus: res.httpStatus,
        schemaValid: false,
        injectionFlagged: res.injectionFlagged,
        injectionReasons: res.injectionReasons,
        recordCount: 0,
        payload: null,
        errorSummary: safeErr,
        fetchedAt,
      });
      return {
        category,
        status: res.status === 'awaiting_configuration' ? 'awaiting_configuration' : 'error',
        data: null,
        sourceOrigin: this.sourceOrigin,
        endpointPath: path,
        httpStatus: res.httpStatus,
        schemaValid: false,
        injectionFlagged: res.injectionFlagged,
        injectionReasons: res.injectionReasons,
        error: safeErr,
        snapshotId,
        fetchedAt,
      };
    }

    const parsed = schema.safeParse(res.data);
    if (!parsed.success) {
      const issueMsg = parsed.error.issues[0]
        ? `${parsed.error.issues[0].path.join('.') || 'root'}: ${parsed.error.issues[0].message}`
        : 'Response schema mismatch.';
      const snapshotId = await this.saveSnapshot({
        category,
        endpointPath: path,
        httpStatus: res.httpStatus,
        schemaValid: false,
        injectionFlagged: res.injectionFlagged,
        injectionReasons: res.injectionReasons,
        recordCount: 0,
        payload: null,
        errorSummary: `Unexpected response schema (${issueMsg})`,
        fetchedAt,
      });
      return {
        category,
        status: 'schema_error',
        data: null,
        sourceOrigin: this.sourceOrigin,
        endpointPath: path,
        httpStatus: res.httpStatus,
        schemaValid: false,
        injectionFlagged: res.injectionFlagged,
        injectionReasons: res.injectionReasons,
        error: `Unexpected CARAVAN response schema (${issueMsg}).`,
        snapshotId,
        fetchedAt,
      };
    }

    const recordCount =
      category === 'opportunities'
        ? (parsed.data as z.infer<typeof CaravanOpportunitiesEnvelopeSchema>).opportunities.length
        : 1;

    const snapshotId = await this.saveSnapshot({
      category,
      endpointPath: path,
      httpStatus: res.httpStatus,
      schemaValid: true,
      injectionFlagged: res.injectionFlagged,
      injectionReasons: res.injectionReasons,
      recordCount,
      payload: parsed.data,
      errorSummary: null,
      fetchedAt,
    });

    return {
      category,
      status: 'ok',
      data: parsed.data,
      sourceOrigin: this.sourceOrigin,
      endpointPath: path,
      httpStatus: res.httpStatus,
      schemaValid: true,
      injectionFlagged: res.injectionFlagged,
      injectionReasons: res.injectionReasons,
      error: null,
      snapshotId,
      fetchedAt,
    };
  }

  public async listRecentSnapshots(limit = 20) {
    const rows = await this.db.query<{
      id: string;
      category: string;
      endpoint_path: string;
      source_origin: string;
      http_status: unknown;
      schema_valid: unknown;
      injection_flagged: unknown;
      injection_reasons_json: unknown;
      record_count: unknown;
      payload_json: unknown;
      error_summary: string | null;
      fetched_at: unknown;
    }>('SELECT * FROM caravan_intelligence_snapshots ORDER BY fetched_at DESC LIMIT ?', [Math.min(100, Math.max(1, limit))]);

    return rows.map((r) => ({
      id: r.id,
      category: r.category,
      endpointPath: r.endpoint_path,
      sourceOrigin: r.source_origin,
      httpStatus: r.http_status === null || r.http_status === undefined ? null : this.db.toNum(r.http_status),
      schemaValid: this.db.fromBool(r.schema_valid),
      injectionFlagged: this.db.fromBool(r.injection_flagged),
      injectionReasons: parseJsonField<string[]>(r.injection_reasons_json, []),
      recordCount: this.db.toNum(r.record_count),
      payload: parseJsonField<unknown>(r.payload_json, null),
      errorSummary: r.error_summary,
      fetchedAt: this.db.toIso(r.fetched_at),
    }));
  }

  private async saveSnapshot(entry: {
    category: CaravanIntelCategory;
    endpointPath: string;
    httpStatus: number | null;
    schemaValid: boolean;
    injectionFlagged: boolean;
    injectionReasons: string[];
    recordCount: number;
    payload: unknown;
    errorSummary: string | null;
    fetchedAt: string;
  }): Promise<string> {
    const id = uid();
    await this.db.execute(
      `INSERT INTO caravan_intelligence_snapshots (
         id, category, endpoint_path, source_origin, http_status,
         schema_valid, injection_flagged, injection_reasons_json,
         record_count, payload_json, error_summary, fetched_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        id,
        entry.category,
        entry.endpointPath,
        this.sourceOrigin ?? 'unconfigured',
        entry.httpStatus,
        this.db.toBool(entry.schemaValid),
        this.db.toBool(entry.injectionFlagged),
        JSON.stringify(entry.injectionReasons),
        entry.recordCount,
        entry.payload === null ? null : JSON.stringify(entry.payload),
        entry.errorSummary,
        entry.fetchedAt,
      ],
    );
    return id;
  }
}
