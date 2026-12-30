import path from 'node:path';
import crypto from 'node:crypto';
import fs from 'node:fs';
import type { DatabaseDialect } from './db/types.js';

import { Keyring } from './crypto/keyring.js';
import { resolveVantaEnv, validateStagingOrProdConfig, type VantaEnvironment } from './staging.js';

export interface AppConfig {
  port: number;
  nodeEnv: string;
  vantaEnv?: VantaEnvironment;
  isStaging?: boolean;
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
  keyring: Keyring;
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
  caravanApi: {
    baseUrl: string | null;
    token: string | null;
    healthPath?: string | null;
    opportunitiesPath?: string | null;
    metricsPath?: string | null;
  };
  backupConfig?: {
    provider: string | null;
    schedule: string | null;
    retentionDays: number | null;
  };
  oauthClients: {
    googleClientId: string | null;
    googleClientSecret: string | null;
    metaAppId: string | null;
    metaAppSecret: string | null;
    githubClientId: string | null;
    githubClientSecret: string | null;
  };
  postgresConfigured: boolean;
  supabaseConfigured: boolean;
  trustProxy: boolean;
  /** Non-production only: opens the app straight into chat without a login wall. */
  openPreview?: boolean;
  ciConfig?: {
    githubRepo: string | null;
    githubToken: string | null;
  };
  /** Optional durable Firestore Enterprise store for encrypted vault credentials & settings. */
  firestore?: {
    projectId: string;
    databaseId: string;
  } | null;
}

function parseIntInRange(raw: string | undefined, fallback: number, min: number, max: number, name: string): number {
  if (!raw?.trim()) return fallback;
  const val = Number.parseInt(raw.trim(), 10);
  if (!Number.isInteger(val) || val < min || val > max) {
    throw new Error(`Invalid configuration ${name}='${raw}'. Expected integer between ${min} and ${max}.`);
  }
  return val;
}

function loadKeyring(isProd: boolean): { keyring: Keyring; masterKey: Buffer; ephemeral: boolean } {
  const keyringJson = process.env.VANTA_KEYRING_JSON?.trim();
  const activeKeyId = process.env.VANTA_ACTIVE_KEY_ID?.trim();
  const legacyMasterKey = process.env.VANTA_MASTER_KEY?.trim();

  if (keyringJson || legacyMasterKey) {
    const { keyring, isEphemeral } = Keyring.fromEnv({ keyringJson, activeKeyId, legacyMasterKey });
    const dummy = keyring.encrypt('__check__');
    keyring.decrypt(dummy.ciphertext);
    const derivedMaster = legacyMasterKey
      ? /^[0-9a-fA-F]{64}$/.test(legacyMasterKey)
        ? Buffer.from(legacyMasterKey, 'hex')
        : crypto.createHash('sha256').update(legacyMasterKey, 'utf8').digest()
      : crypto.randomBytes(32);
    return { keyring, masterKey: derivedMaster, ephemeral: isEphemeral };
  }

  if (isProd && process.env.VANTA_ALLOW_EPHEMERAL_KEY !== 'true') {
    throw new Error(
      'FATAL: VANTA_KEYRING_JSON or VANTA_MASTER_KEY must be set in production. Set VANTA_ALLOW_EPHEMERAL_KEY=true only for isolated local staging.',
    );
  }
  const ephemeralPath = path.resolve(process.cwd(), 'data', '.dev-master.key');
  try {
    if (process.env.NODE_ENV !== 'test') {
      fs.mkdirSync(path.dirname(ephemeralPath), { recursive: true });
      if (fs.existsSync(ephemeralPath)) {
        const stored = fs.readFileSync(ephemeralPath, 'utf8').trim();
        if (/^[0-9a-fA-F]{64}$/.test(stored)) {
          const buf = Buffer.from(stored, 'hex');
          return { keyring: Keyring.fromSingleKey(buf, 'k1'), masterKey: buf, ephemeral: true };
        }
      }
      const generated = crypto.randomBytes(32);
      fs.writeFileSync(ephemeralPath, generated.toString('hex'), { mode: 0o600 });
      return { keyring: Keyring.fromSingleKey(generated, 'k1'), masterKey: generated, ephemeral: true };
    }
  } catch {
    // Fall through to in-memory key
  }
  const generated = crypto.randomBytes(32);
  return { keyring: Keyring.fromSingleKey(generated, 'k1'), masterKey: generated, ephemeral: true };
}

export function loadConfig(): AppConfig {
  const nodeEnv = process.env.NODE_ENV ?? 'development';
  const vantaEnv = resolveVantaEnv(process.env.VANTA_ENV, nodeEnv);
  const isStaging = vantaEnv === 'staging';
  const isProd = vantaEnv === 'production';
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

  const { keyring, masterKey, ephemeral } = loadKeyring(isProd || isStaging);
  const cookieSecure =
    process.env.VANTA_COOKIE_SECURE === 'true' || ((isProd || isStaging) && process.env.VANTA_COOKIE_SECURE !== 'false');

  const taskLeaseMs = parseIntInRange(process.env.VANTA_TASK_LEASE_MS, 30_000, 1_000, 600_000, 'VANTA_TASK_LEASE_MS');
  const taskHeartbeatMs = parseIntInRange(
    process.env.VANTA_TASK_HEARTBEAT_MS,
    Math.max(500, Math.floor(taskLeaseMs / 3)),
    250,
    Math.max(250, Math.floor(taskLeaseMs / 2)),
    'VANTA_TASK_HEARTBEAT_MS',
  );

  const config: AppConfig = {
    port,
    nodeEnv,
    vantaEnv,
    isStaging,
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
    masterKey,
    keyring,
    masterKeyIsEphemeral: ephemeral,
    sessionTtlHours: 24 * 7,
    aiKeys: {
      gemini: process.env.GEMINI_API_KEY?.trim() || null,
      openai: process.env.OPENAI_API_KEY?.trim() || null,
      anthropic: process.env.ANTHROPIC_API_KEY?.trim() || null,
    },
    defaultModels: {
      gemini: process.env.GEMINI_MODEL?.trim() || 'gemini-3.5-flash-lite',
      openai: process.env.OPENAI_MODEL?.trim() || 'gpt-4o-mini',
      anthropic: process.env.ANTHROPIC_MODEL?.trim() || 'claude-3-5-sonnet-latest',
    },
    caravanApi: {
      baseUrl: process.env.CARAVAN_API_BASE_URL?.trim() || null,
      token: process.env.CARAVAN_API_TOKEN?.trim() || null,
      healthPath: process.env.CARAVAN_HEALTH_PATH?.trim() || null,
      opportunitiesPath: process.env.CARAVAN_OPPORTUNITIES_PATH?.trim() || null,
      metricsPath: process.env.CARAVAN_METRICS_PATH?.trim() || null,
    },
    backupConfig: {
      provider: process.env.VANTA_BACKUP_PROVIDER?.trim() || null,
      schedule: process.env.VANTA_BACKUP_SCHEDULE?.trim() || null,
      retentionDays: process.env.VANTA_BACKUP_RETENTION_DAYS?.trim()
        ? parseIntInRange(process.env.VANTA_BACKUP_RETENTION_DAYS, 30, 1, 3650, 'VANTA_BACKUP_RETENTION_DAYS')
        : null,
    },
    oauthClients: {
      googleClientId: process.env.GOOGLE_OAUTH_CLIENT_ID?.trim() || null,
      googleClientSecret: process.env.GOOGLE_OAUTH_CLIENT_SECRET?.trim() || null,
      metaAppId: process.env.META_APP_ID?.trim() || null,
      metaAppSecret: process.env.META_APP_SECRET?.trim() || null,
      githubClientId: process.env.GITHUB_OAUTH_CLIENT_ID?.trim() || null,
      githubClientSecret: process.env.GITHUB_OAUTH_CLIENT_SECRET?.trim() || null,
    },
    postgresConfigured: Boolean(databaseUrl),
    supabaseConfigured: Boolean(process.env.SUPABASE_URL?.trim() && process.env.SUPABASE_SERVICE_ROLE_KEY?.trim()),
    trustProxy: process.env.TRUST_PROXY === 'true',
    openPreview: process.env.VANTA_OPEN_PREVIEW === 'true' && vantaEnv !== 'production',
    ciConfig: {
      githubRepo: process.env.GITHUB_REPO?.trim() || null,
      githubToken: process.env.GITHUB_CI_READ_TOKEN?.trim() || null,
    },
    firestore:
      process.env.VANTA_FIRESTORE_PROJECT?.trim() && process.env.VANTA_FIRESTORE_DATABASE?.trim()
        ? {
            projectId: process.env.VANTA_FIRESTORE_PROJECT.trim(),
            databaseId: process.env.VANTA_FIRESTORE_DATABASE.trim(),
          }
        : null,
  };

  if (isStaging || isProd) {
    const validation = validateStagingOrProdConfig(config, {
      vantaEnv,
      allowEphemeralKey: process.env.VANTA_ALLOW_EPHEMERAL_KEY === 'true',
      allowInsecureLocalDb: process.env.VANTA_ALLOW_INSECURE_LOCAL_DB === 'true',
      prodHostDenylist: (process.env.VANTA_PROD_HOST_DENYLIST ?? '').split(','),
      keyringEnvConfigured: Boolean(process.env.VANTA_KEYRING_JSON?.trim()),
    });
    if (!validation.valid) {
      throw new Error(`Invalid ${vantaEnv} configuration:\n- ${validation.errors.join('\n- ')}`);
    }
  }

  return config;
}
