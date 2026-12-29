import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';
import { runMigrations } from './migrations.js';
import {
  type DatabaseAdapter,
  type PoolStats,
  type QueryExecutor,
  fromBoolValue,
  toIsoValue,
  toNumValue,
} from './types.js';

function normalizeSqliteParams(params: unknown[]): Array<string | number | bigint | Uint8Array | null> {
  return params.map((p) => {
    if (p === undefined || p === null) return null;
    if (typeof p === 'boolean') return p ? 1 : 0;
    if (p instanceof Date) return p.toISOString();
    if (typeof p === 'string' || typeof p === 'number' || typeof p === 'bigint' || p instanceof Uint8Array) {
      return p;
    }
    return JSON.stringify(p);
  });
}

export class SqliteAdapter implements DatabaseAdapter {
  public readonly dialect = 'sqlite' as const;
  public readonly raw: DatabaseSync;
  public readonly dbPath: string;
  private closed = false;
  private readonly heldLocks = new Set<string>();
  private txChain: Promise<unknown> = Promise.resolve();

  constructor(dbPath: string) {
    this.dbPath = dbPath;
    if (dbPath !== ':memory:') {
      fs.mkdirSync(path.dirname(dbPath), { recursive: true });
    }
    this.raw = new DatabaseSync(dbPath);
    this.raw.exec('PRAGMA foreign_keys = ON;');
    this.raw.exec('PRAGMA journal_mode = WAL;');
    this.raw.exec('PRAGMA busy_timeout = 5000;');
    runMigrations(this.raw);
  }

  public toBool(value: boolean): number {
    return value ? 1 : 0;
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
    const stmt = this.raw.prepare(sql);
    const rows = stmt.all(...normalizeSqliteParams(params));
    return rows as unknown as T[];
  }

  public async queryOne<T = Record<string, unknown>>(sql: string, params: unknown[] = []): Promise<T | null> {
    const stmt = this.raw.prepare(sql);
    const row = stmt.get(...normalizeSqliteParams(params));
    return (row ?? null) as unknown as T | null;
  }

  public async execute(sql: string, params: unknown[] = []): Promise<{ changes: number }> {
    const stmt = this.raw.prepare(sql);
    const res = stmt.run(...normalizeSqliteParams(params));
    return { changes: Number(res.changes ?? 0) };
  }

  public async transaction<T>(fn: (tx: QueryExecutor) => Promise<T>): Promise<T> {
    // Serialize async transactions on the single SQLite connection so concurrent callers never interleave BEGIN/COMMIT
    const run = async (): Promise<T> => {
      this.raw.exec('BEGIN IMMEDIATE;');
      try {
        const result = await fn(this);
        this.raw.exec('COMMIT;');
        return result;
      } catch (err) {
        try {
          this.raw.exec('ROLLBACK;');
        } catch {
          // Ignore rollback failure when DB is already closed/aborted
        }
        throw err;
      }
    };
    const next = this.txChain.then(run, run);
    this.txChain = next.then(
      () => undefined,
      () => undefined,
    );
    return next;
  }

  public async withAdvisoryLock<T>(lockName: string, fn: () => Promise<T>): Promise<{ acquired: boolean; result?: T }> {
    if (this.heldLocks.has(lockName)) {
      return { acquired: false };
    }
    this.heldLocks.add(lockName);
    try {
      const result = await fn();
      return { acquired: true, result };
    } finally {
      this.heldLocks.delete(lockName);
    }
  }

  public async isHealthy(): Promise<boolean> {
    if (this.closed) return false;
    try {
      const row = await this.queryOne<{ ok?: number }>('SELECT 1 AS ok');
      return row?.ok === 1;
    } catch {
      return false;
    }
  }

  public getPoolStats(): PoolStats {
    return { total: this.closed ? 0 : 1, idle: this.closed ? 0 : 1, waiting: 0 };
  }

  public async close(): Promise<void> {
    if (!this.closed) {
      this.closed = true;
      this.raw.close();
    }
  }
}
