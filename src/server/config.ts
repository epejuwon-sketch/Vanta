import path from 'node:path';
import crypto from 'node:crypto';
import fs from 'node:fs';
import type { DatabaseDialect } from './db/types.js';

export interface AppConfig {
  port: number;
  nodeEnv: string;
  isProd: boolean;
  dbDialect: DatabaseDialect;
  dbPath: string;
  databaseUrl: string | null;
  pgPoolMax: number;
  pgIdleTimeoutMs: number;
  pgConnectionTimeoutMs: number;
  pgStatementTimeoutMs: number;
  pgSsl: boolean;
  pgSslRejectUnauthorized: boolean;
  workerId: string;
  taskLeaseMs: number;
  taskHeartbeatMs: number;
  cookieSecure: boolean;
  allowedOrigins: string[];
  masterKey: Buffer;
  masterKeyIsEphemeral: boolean;
  sessionTtlHours: number;
  aiKeys: {
    gemini: string | null;
    openai: string | null;
    anthropic: string | null;
  };
  defaultModels: {
    gemini: string;
    openai: string;
    anthropic: string;
  };
  postgresConfigured: boolean;
  supabaseConfigured: boolean;
  trustProxy: boolean;
}

function parseIntInRange(raw: string | undefined, fallback: number, min: number, max: number, name: string): number {
  if (!raw?.trim()) return fallback;
  const val = Number.parseInt(raw.trim(), 10);
  if (!Number.isInteger(val) || val < min || val > max) {
    throw new Error(`Invalid configuration ${name}='${raw}'. Expected integer between ${min} and ${max}.`);
  }
  return val;
}

function loadMasterKey(isProd: boolean): { key: Buffer; ephemeral: boolean } {
  const raw = process.env.VANTA_MASTER_KEY?.trim();
  if (raw) {
    if (/^[0-9a-fA-F]{64}$/.test(raw)) {
      return { key: Buffer.from(raw, 'hex'), ephemeral: false };
    }
    const derived = crypto.createHash('sha256').update(raw, 'utf8').digest();
    return { key: derived, ephemeral: false };
  }
  if (isProd && process.env.VANTA_ALLOW_EPHEMERAL_KEY !== 'true') {
    throw new Error(
      'FATAL: VANTA_MASTER_KEY must be set in production (32-byte hex string). Set VANTA_ALLOW_EPHEMERAL_KEY=true only for isolated local staging.',
    );
  }
  const ephemeralPath = path.resolve(process.cwd(), 'data', '.dev-master.key');
  try {
    if (process.env.NODE_ENV !== 'test') {
      fs.mkdirSync(path.dirname(ephemeralPath), { recursive: true });
      if (fs.existsSync(ephemeralPath)) {
        const stored = fs.readFileSync(ephemeralPath, 'utf8').trim();
        if (/^[0-9a-fA-F]{64}$/.test(stored)) {
          return { key: Buffer.from(stored, 'hex'), ephemeral: true };
        }
      }
      const generated = crypto.randomBytes(32);
      fs.writeFileSync(ephemeralPath, generated.toString('hex'), { mode: 0o600 });
      return { key: generated, ephemeral: true };
    }
  } catch {
    // Fall through to in-memory key
  }
  return { key: crypto.randomBytes(32), ephemeral: true };
}

export function loadConfig(): AppConfig {
  const nodeEnv = process.env.NODE_ENV ?? 'development';
  const isProd = nodeEnv === 'production';
  const port = parseIntInRange(process.env.PORT, 4320, 1, 65535, 'PORT');
  const databaseUrl = process.env.DATABASE_URL?.trim() || null;
  const rawDialect = process.env.DB_DIALECT?.trim().toLowerCase();

  let dbDialect: DatabaseDialect;
  if (rawDialect === 'postgres' || rawDialect === 'postgresql') {
    dbDialect = 'postgres';
  } else if (rawDialect === 'sqlite') {
    dbDialect = 'sqlite';
  } else if (!rawDialect) {
    dbDialect = databaseUrl ? 'postgres' : 'sqlite';
  } else {
    throw new Error(`Invalid DB_DIALECT='${rawDialect}'. Expected 'sqlite' or 'postgres'.`);
  }

  if (dbDialect === 'postgres' && (!databaseUrl || !/^postgres(ql)?:\/\//i.test(databaseUrl))) {
    throw new Error('DB_DIALECT=postgres requires a valid DATABASE_URL starting with postgres:// or postgresql://.');
  }

  const dbPath = process.env.VANTA_DB_PATH?.trim() || path.resolve(process.cwd(), 'data', 'vanta.sqlite');
  const allowedRaw =
    process.env.VANTA_ALLOWED_ORIGINS?.trim() ||
    `http://localhost:${port},http://127.0.0.1:${port},http://localhost:5173,http://127.0.0.1:5173`;
  const allowedOrigins = allowedRaw
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);

  const { key, ephemeral } = loadMasterKey(isProd);
  const cookieSecure =
    process.env.VANTA_COOKIE_SECURE === 'true' || (isProd && process.env.VANTA_COOKIE_SECURE !== 'false');

  const taskLeaseMs = parseIntInRange(process.env.VANTA_TASK_LEASE_MS, 30_000, 1_000, 600_000, 'VANTA_TASK_LEASE_MS');
  const taskHeartbeatMs = parseIntInRange(
    process.env.VANTA_TASK_HEARTBEAT_MS,
    Math.max(500, Math.floor(taskLeaseMs / 3)),
    250,
    Math.max(250, Math.floor(taskLeaseMs / 2)),
    'VANTA_TASK_HEARTBEAT_MS',
  );

  return {
    port,
    nodeEnv,
    isProd,
    dbDialect,
    dbPath,
    databaseUrl,
    pgPoolMax: parseIntInRange(process.env.PG_POOL_MAX, 10, 1, 200, 'PG_POOL_MAX'),
    pgIdleTimeoutMs: parseIntInRange(process.env.PG_IDLE_TIMEOUT_MS, 30_000, 1_000, 300_000, 'PG_IDLE_TIMEOUT_MS'),
    pgConnectionTimeoutMs: parseIntInRange(
      process.env.PG_CONNECTION_TIMEOUT_MS,
      5_000,
      500,
      60_000,
      'PG_CONNECTION_TIMEOUT_MS',
    ),
    pgStatementTimeoutMs: parseIntInRange(
      process.env.PG_STATEMENT_TIMEOUT_MS,
      15_000,
      500,
      120_000,
      'PG_STATEMENT_TIMEOUT_MS',
    ),
    pgSsl: process.env.PG_SSL === 'true',
    pgSslRejectUnauthorized: process.env.PG_SSL_REJECT_UNAUTHORIZED !== 'false',
    workerId: process.env.VANTA_WORKER_ID?.trim() || `vanta-${crypto.randomUUID().slice(0, 8)}`,
    taskLeaseMs,
    taskHeartbeatMs,
    cookieSecure,
    allowedOrigins,
    masterKey: key,
    masterKeyIsEphemeral: ephemeral,
    sessionTtlHours: 24 * 7,
    aiKeys: {
      gemini: process.env.GEMINI_API_KEY?.trim() || null,
      openai: process.env.OPENAI_API_KEY?.trim() || null,
      anthropic: process.env.ANTHROPIC_API_KEY?.trim() || null,
    },
    defaultModels: {
      gemini: process.env.GEMINI_MODEL?.trim() || 'gemini-2.0-flash',
      openai: process.env.OPENAI_MODEL?.trim() || 'gpt-4o-mini',
      anthropic: process.env.ANTHROPIC_MODEL?.trim() || 'claude-3-5-sonnet-latest',
    },
    postgresConfigured: Boolean(databaseUrl),
    supabaseConfigured: Boolean(process.env.SUPABASE_URL?.trim() && process.env.SUPABASE_SERVICE_ROLE_KEY?.trim()),
    trustProxy: process.env.TRUST_PROXY === 'true',
  };
}
