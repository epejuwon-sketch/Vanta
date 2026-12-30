import type { DatabaseAdapter } from './types.js';
import { nowIso } from './types.js';
import type { DatabaseDiagnostics } from '../../shared/types.js';
import type { AppConfig } from '../config.js';
import { PostgresAdapter } from './postgresAdapter.js';
import { inspectPostgresMigrationStatus } from './pgMigrations.js';
import { SQLITE_MIGRATION_IDS } from './migrations.js';
import type { PolicyEngine } from '../policy/policyEngine.js';

const SQLITE_REQUIRED_TABLES = [
  'users',
  'sessions',
  'user_settings',
  'organisations',
  'business_workspaces',
  'kill_switch_state',
  'agents',
  'agent_permissions',
  'tasks',
  'task_steps',
  'approvals',
  'integrations',
  'execution_logs',
  'audit_events',
  'memory_records',
  'budgets',
  'budget_line_items',
  'expenses',
  'usage_records',
  'prospects',
  'funding_opportunities',
  'campaigns',
  'outbound_idempotency',
  'oauth_states',
  'health_probe_history',
  'provider_verifications',
  'caravan_intelligence_snapshots',
  'scheduled_jobs',
  'scheduled_job_runs',
  'worker_heartbeats',
];

/**
 * Collects non-sensitive hosted database readiness diagnostics:
 * connectivity latency, pool state, migration status & checksum drift,
 * schema compatibility, backup configuration status, and recovery readiness.
 * NEVER exposes DATABASE_URL, passwords, or raw connection strings.
 */
export async function collectDatabaseDiagnostics(
  db: DatabaseAdapter,
  config: AppConfig,
  policy: PolicyEngine,
  workerInfo: { workerId: string; leaseDurationMs: number; heartbeatIntervalMs: number },
): Promise<DatabaseDiagnostics> {
  const start = Date.now();
  const healthy = await db.isHealthy();
  const latencyMs = healthy ? Date.now() - start : null;
  const pool = db.getPoolStats();

  let migrations: DatabaseDiagnostics['migrations'] = {
    expected: [],
    applied: [],
    pending: [],
    checksumDrifts: [],
    schemaCompatible: false,
    missingTables: [],
    missingLeaseColumns: [],
  };

  let expiredRunningTasks = 0;
  let blockedUnknownEffectTasks = 0;
  let killSwitchActive: boolean | null = null;

  if (healthy) {
    if (db instanceof PostgresAdapter) {
      migrations = await inspectPostgresMigrationStatus(db.pool);
    } else {
      const appliedRows = await db.query<{ id: string }>('SELECT id FROM schema_migrations ORDER BY id ASC');
      const applied = appliedRows.map((r) => r.id);
      const appliedSet = new Set(applied);
      const pending = SQLITE_MIGRATION_IDS.filter((id) => !appliedSet.has(id));

      const tablesRows = await db.query<{ name: string }>(
        `SELECT name FROM sqlite_master WHERE type = 'table'`,
      );
      const presentTables = new Set(tablesRows.map((r) => r.name));
      const missingTables = SQLITE_REQUIRED_TABLES.filter((t) => !presentTables.has(t));

      const colRows = await db.query<{ name: string }>('PRAGMA table_info(tasks)');
      const presentCols = new Set(colRows.map((r) => r.name));
      const missingLeaseColumns = ['lease_token', 'fence_version', 'lease_expires_at', 'external_effect_state'].filter(
        (c) => !presentCols.has(c),
      );

      migrations = {
        expected: SQLITE_MIGRATION_IDS,
        applied,
        pending,
        checksumDrifts: [],
        schemaCompatible: missingTables.length === 0 && missingLeaseColumns.length === 0 && pending.length === 0,
        missingTables,
        missingLeaseColumns,
      };
    }

    try {
      const expired = await db.queryOne<{ cnt: unknown }>(
        `SELECT COUNT(*) AS cnt FROM tasks WHERE status = 'running' AND (lease_expires_at IS NULL OR lease_expires_at <= ?)`,
        [nowIso()],
      );
      expiredRunningTasks = db.toNum(expired?.cnt);

      const unknown = await db.queryOne<{ cnt: unknown }>(
        `SELECT COUNT(*) AS cnt FROM tasks WHERE status = 'blocked' AND failure_class = 'unknown_external_effect'`,
      );
      blockedUnknownEffectTasks = db.toNum(unknown?.cnt);

      killSwitchActive = (await policy.getKillSwitchState()).active;
    } catch {
      // Leave recovery metrics null/zero if tables are still missing
    }
  }

  const backupProvider = config.backupConfig?.provider ?? null;
  const backupSchedule = config.backupConfig?.schedule ?? null;
  const backupRetention = config.backupConfig?.retentionDays ?? null;
  const backupConfigured = Boolean(backupProvider && backupSchedule);

  return {
    dialect: db.dialect,
    engine: db.dialect === 'postgres' ? 'postgresql (pg pool)' : 'sqlite (node:sqlite WAL)',
    healthy,
    latencyMs,
    pool,
    migrations,
    backup: {
      configured: backupConfigured,
      provider: backupProvider,
      schedule: backupSchedule,
      retentionDays: backupRetention,
      note: backupConfigured
        ? 'Backup metadata declared via environment variables. Periodically verify restore drills independently.'
        : db.dialect === 'sqlite'
          ? 'Local SQLite dev file — no automated off-site backup configured.'
          : 'No automated backup configuration declared (set VANTA_BACKUP_PROVIDER, VANTA_BACKUP_SCHEDULE, VANTA_BACKUP_RETENTION_DAYS after enabling provider backups/PITR).',
    },
    recovery: {
      workerId: workerInfo.workerId,
      leaseDurationMs: workerInfo.leaseDurationMs,
      heartbeatIntervalMs: workerInfo.heartbeatIntervalMs,
      expiredRunningTasks,
      blockedUnknownEffectTasks,
      killSwitchActive,
    },
    checkedAt: nowIso(),
  };
}
