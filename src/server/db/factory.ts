import type { AppConfig } from '../config.js';
import type { DatabaseAdapter } from './types.js';
import { SqliteAdapter } from './sqliteAdapter.js';
import { PostgresAdapter } from './postgresAdapter.js';
import { runPostgresMigrations } from './pgMigrations.js';

export async function createDatabaseFromConfig(config: AppConfig): Promise<DatabaseAdapter> {
  if (config.dbDialect === 'postgres') {
    if (!config.databaseUrl) {
      throw new Error('DB_DIALECT=postgres requires DATABASE_URL to be configured.');
    }
    const adapter = new PostgresAdapter({
      connectionString: config.databaseUrl,
      maxPoolSize: config.pgPoolMax,
      idleTimeoutMs: config.pgIdleTimeoutMs,
      connectionTimeoutMs: config.pgConnectionTimeoutMs,
      statementTimeoutMs: config.pgStatementTimeoutMs,
      ssl: config.pgSsl ? { rejectUnauthorized: config.pgSslRejectUnauthorized } : false,
    });
    const ok = await adapter.isHealthy();
    if (!ok) {
      await adapter.close();
      throw new Error('Failed to connect to PostgreSQL database at configured DATABASE_URL.');
    }
    await runPostgresMigrations(adapter.pool);
    return adapter;
  }

  return new SqliteAdapter(config.dbPath);
}
