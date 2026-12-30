import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import type pg from 'pg';
import { logEvent } from '../logger.js';

const MIGRATION_LOCK_KEY = 'vanta:pg:schema_migrations';

function lockIdFromName(name: string): string {
  const hash = crypto.createHash('sha256').update(name, 'utf8').digest();
  return hash.readBigInt64BE(0).toString();
}

export interface MigrationRunResult {
  applied: string[];
  skipped: string[];
}

function sha256(text: string): string {
  return crypto.createHash('sha256').update(text, 'utf8').digest('hex');
}

export async function runPostgresMigrations(
  pool: pg.Pool,
  migrationsDir = path.resolve(process.cwd(), 'db', 'migrations', 'postgres'),
): Promise<MigrationRunResult> {
  if (!fs.existsSync(migrationsDir)) {
    throw new Error(`PostgreSQL migrations directory not found: ${migrationsDir}`);
  }

  const files = fs
    .readdirSync(migrationsDir)
    .filter((f) => /^\d+_.+\.sql$/.test(f))
    .sort();

  if (files.length === 0) {
    throw new Error(`No PostgreSQL migration files found in: ${migrationsDir}`);
  }

  const client = await pool.connect();
  const lockId = lockIdFromName(MIGRATION_LOCK_KEY);
  const applied: string[] = [];
  const skipped: string[] = [];

  try {
    // Distributed lock prevents concurrent migration races across multiple VANTA instances
    await client.query('SELECT pg_advisory_lock($1::bigint)', [lockId]);

    await client.query(`
      CREATE TABLE IF NOT EXISTS schema_migrations (
        id TEXT PRIMARY KEY,
        checksum TEXT NOT NULL,
        applied_at TIMESTAMPTZ NOT NULL DEFAULT now()
      )
    `);
    // Handle pre-existing table created without checksum column
    await client.query(`ALTER TABLE schema_migrations ADD COLUMN IF NOT EXISTS checksum TEXT NOT NULL DEFAULT ''`);

    const existingRows = await client.query<{ id: string; checksum: string }>(
      'SELECT id, checksum FROM schema_migrations',
    );
    const existing = new Map(existingRows.rows.map((r) => [r.id, r.checksum]));

    for (const file of files) {
      const id = file.replace(/\.sql$/, '');
      const fullPath = path.join(migrationsDir, file);
      const sql = fs.readFileSync(fullPath, 'utf8');
      const checksum = sha256(sql);

      if (existing.has(id)) {
        const stored = existing.get(id);
        if (stored && stored !== checksum) {
          throw new Error(
            `Migration checksum mismatch for '${id}'. Existing file was modified after being applied — refusing to proceed.`,
          );
        }
        skipped.push(id);
        continue;
      }

      await client.query('BEGIN');
      try {
        await client.query(sql);
        await client.query('INSERT INTO schema_migrations (id, checksum, applied_at) VALUES ($1, $2, now())', [
          id,
          checksum,
        ]);
        await client.query('COMMIT');
        applied.push(id);
        logEvent('info', 'postgres.migration_applied', { id });
      } catch (err) {
        await client.query('ROLLBACK');
        throw new Error(`PostgreSQL migration '${id}' failed and was rolled back: ${(err as Error).message}`);
      }
    }

    await verifyRequiredSchema(client);
    return { applied, skipped };
  } finally {
    try {
      await client.query('SELECT pg_advisory_unlock($1::bigint)', [lockId]);
    } catch {
      // Connection closing automatically releases session advisory lock
    }
    client.release();
  }
}

const REQUIRED_TABLES = [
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

export interface MigrationStatusReport {
  expected: string[];
  applied: string[];
  pending: string[];
  checksumDrifts: string[];
  schemaCompatible: boolean;
  missingTables: string[];
  missingLeaseColumns: string[];
}

export async function inspectPostgresMigrationStatus(
  pool: pg.Pool,
  migrationsDir = path.resolve(process.cwd(), 'db', 'migrations', 'postgres'),
): Promise<MigrationStatusReport> {
  const files = fs.existsSync(migrationsDir)
    ? fs
        .readdirSync(migrationsDir)
        .filter((f) => /^\d+_.+\.sql$/.test(f))
        .sort()
    : [];
  const expected = files.map((f) => f.replace(/\.sql$/, ''));
  const expectedChecksums = new Map<string, string>();
  for (const file of files) {
    expectedChecksums.set(file.replace(/\.sql$/, ''), sha256(fs.readFileSync(path.join(migrationsDir, file), 'utf8')));
  }

  let appliedRows: Array<{ id: string; checksum: string }> = [];
  try {
    const res = await pool.query<{ id: string; checksum: string }>('SELECT id, checksum FROM schema_migrations ORDER BY id ASC');
    appliedRows = res.rows;
  } catch {
    appliedRows = [];
  }

  const applied = appliedRows.map((r) => r.id);
  const appliedSet = new Set(applied);
  const pending = expected.filter((id) => !appliedSet.has(id));
  const checksumDrifts: string[] = [];
  for (const row of appliedRows) {
    const disk = expectedChecksums.get(row.id);
    if (disk && row.checksum && row.checksum !== disk) {
      checksumDrifts.push(row.id);
    }
  }

  const tablesRes = await pool.query<{ tablename: string }>(
    `SELECT tablename FROM pg_tables WHERE schemaname = 'public'`,
  );
  const presentTables = new Set(tablesRes.rows.map((r) => r.tablename));
  const missingTables = REQUIRED_TABLES.filter((t) => !presentTables.has(t));

  const leaseColRes = await pool.query<{ column_name: string }>(
    `SELECT column_name FROM information_schema.columns
     WHERE table_name = 'tasks'
       AND column_name IN ('lease_token', 'fence_version', 'lease_expires_at', 'external_effect_state')`,
  );
  const presentCols = new Set(leaseColRes.rows.map((r) => r.column_name));
  const missingLeaseColumns = ['lease_token', 'fence_version', 'lease_expires_at', 'external_effect_state'].filter(
    (c) => !presentCols.has(c),
  );

  return {
    expected,
    applied,
    pending,
    checksumDrifts,
    schemaCompatible: missingTables.length === 0 && missingLeaseColumns.length === 0 && checksumDrifts.length === 0,
    missingTables,
    missingLeaseColumns,
  };
}

async function verifyRequiredSchema(client: pg.PoolClient): Promise<void> {
  const res = await client.query<{ tablename: string }>(
    `SELECT tablename FROM pg_tables WHERE schemaname = 'public'`,
  );
  const present = new Set(res.rows.map((r) => r.tablename));
  const missing = REQUIRED_TABLES.filter((t) => !present.has(t));
  if (missing.length > 0) {
    throw new Error(`Schema compatibility check failed. Missing tables: ${missing.join(', ')}`);
  }

  const leaseCol = await client.query<{ column_name: string }>(
    `SELECT column_name FROM information_schema.columns WHERE table_name = 'tasks' AND column_name IN ('lease_token', 'fence_version', 'lease_expires_at', 'external_effect_state')`,
  );
  if (leaseCol.rows.length < 4) {
    throw new Error('Schema compatibility check failed: tasks table is missing durable leasing columns.');
  }
}
