import pg from 'pg';
import crypto from 'node:crypto';
import {
  type DatabaseAdapter,
  type PoolStats,
  type QueryExecutor,
  fromBoolValue,
  toIsoValue,
  toNumValue,
  translatePlaceholdersToPg,
} from './types.js';
import { logEvent } from '../logger.js';

const { Pool } = pg;

export interface PostgresPoolConfig {
  connectionString: string;
  maxPoolSize?: number;
  idleTimeoutMs?: number;
  connectionTimeoutMs?: number;
  statementTimeoutMs?: number;
  ssl?: boolean | { rejectUnauthorized: boolean };
}

function lockIdFromName(name: string): string {
  // Deterministic signed 64-bit integer from SHA-256 for pg_try_advisory_lock
  const hash = crypto.createHash('sha256').update(name, 'utf8').digest();
  return hash.readBigInt64BE(0).toString();
}

function normalizePgParams(params: unknown[]): unknown[] {
  return params.map((p) => {
    if (p === undefined) return null;
    return p;
  });
}

function wrapClient(client: pg.PoolClient): QueryExecutor {
  return {
    dialect: 'postgres',
    toBool: (v: boolean) => Boolean(v),
    fromBool: fromBoolValue,
    toNum: toNumValue,
    toIso: toIsoValue,
    async query<T = Record<string, unknown>>(sql: string, params: unknown[] = []): Promise<T[]> {
      const res = await client.query(translatePlaceholdersToPg(sql), normalizePgParams(params));
      return res.rows as T[];
    },
    async queryOne<T = Record<string, unknown>>(sql: string, params: unknown[] = []): Promise<T | null> {
      const res = await client.query(translatePlaceholdersToPg(sql), normalizePgParams(params));
      return (res.rows[0] ?? null) as T | null;
    },
    async execute(sql: string, params: unknown[] = []): Promise<{ changes: number }> {
      const res = await client.query(translatePlaceholdersToPg(sql), normalizePgParams(params));
      return { changes: Number(res.rowCount ?? 0) };
    },
  };
}

export class PostgresAdapter implements DatabaseAdapter {
  public readonly dialect = 'postgres' as const;
  public readonly pool: pg.Pool;
  private closed = false;

  constructor(config: PostgresPoolConfig) {
    if (!config.connectionString || !/^postgres(ql)?:\/\//i.test(config.connectionString)) {
      throw new Error('Invalid PostgreSQL connection string. Must start with postgres:// or postgresql://');
    }

    const max = config.maxPoolSize ?? 10;
    if (!Number.isInteger(max) || max < 1 || max > 200) {
      throw new Error(`Invalid PG_POOL_MAX value (${max}). Expected integer between 1 and 200.`);
    }

    this.pool = new Pool({
      connectionString: config.connectionString,
      max,
      idleTimeoutMillis: config.idleTimeoutMs ?? 30_000,
      connectionTimeoutMillis: config.connectionTimeoutMs ?? 5_000,
      statement_timeout: config.statementTimeoutMs ?? 15_000,
      ssl: config.ssl,
      application_name: 'vanta-os',
    });

    this.pool.on('error', (err) => {
      logEvent('error', 'postgres.pool_idle_error', { error: err.message });
    });
  }

  public toBool(value: boolean): boolean {
    return Boolean(value);
  }

  public fromBool(value: unknown): boolean {
    return fromBoolValue(value);
  }

  public toNum(value: unknown): number {
    return toNumValue(value);
  }

  public toIso(value: unknown): string | null {
    return toIsoValue(value);
  }

  public async query<T = Record<string, unknown>>(sql: string, params: unknown[] = []): Promise<T[]> {
    const res = await this.pool.query(translatePlaceholdersToPg(sql), normalizePgParams(params));
    return res.rows as T[];
  }

  public async queryOne<T = Record<string, unknown>>(sql: string, params: unknown[] = []): Promise<T | null> {
    const res = await this.pool.query(translatePlaceholdersToPg(sql), normalizePgParams(params));
    return (res.rows[0] ?? null) as T | null;
  }

  public async execute(sql: string, params: unknown[] = []): Promise<{ changes: number }> {
    const res = await this.pool.query(translatePlaceholdersToPg(sql), normalizePgParams(params));
    return { changes: Number(res.rowCount ?? 0) };
  }

  public async transaction<T>(fn: (tx: QueryExecutor) => Promise<T>): Promise<T> {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      const result = await fn(wrapClient(client));
      await client.query('COMMIT');
      return result;
    } catch (err) {
      try {
        await client.query('ROLLBACK');
      } catch {
        // Connection may already be terminated
      }
      throw err;
    } finally {
      client.release();
    }
  }

  public async withAdvisoryLock<T>(lockName: string, fn: () => Promise<T>): Promise<{ acquired: boolean; result?: T }> {
    const lockId = lockIdFromName(lockName);
    const client = await this.pool.connect();
    let acquired = false;
    try {
      const res = await client.query<{ locked: boolean }>('SELECT pg_try_advisory_lock($1::bigint) AS locked', [lockId]);
      acquired = Boolean(res.rows[0]?.locked);
      if (!acquired) {
        return { acquired: false };
      }
      const result = await fn();
      return { acquired: true, result };
    } finally {
      if (acquired) {
        try {
          await client.query('SELECT pg_advisory_unlock($1::bigint)', [lockId]);
        } catch {
          // Session close automatically releases advisory lock
        }
      }
      client.release();
    }
  }

  public async isHealthy(): Promise<boolean> {
    if (this.closed) return false;
    try {
      const row = await this.queryOne<{ ok: number }>('SELECT 1 AS ok');
      return Number(row?.ok) === 1;
    } catch {
      return false;
    }
  }

  public getPoolStats(): PoolStats {
    return {
      total: this.pool.totalCount,
      idle: this.pool.idleCount,
      waiting: this.pool.waitingCount,
    };
  }

  public async close(): Promise<void> {
    if (!this.closed) {
      this.closed = true;
      await this.pool.end();
    }
  }
}
