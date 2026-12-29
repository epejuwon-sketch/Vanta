import path from 'node:path';
import crypto from 'node:crypto';
import fs from 'node:fs';

export interface AppConfig {
  port: number;
  nodeEnv: string;
  isProd: boolean;
  dbPath: string;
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

function loadMasterKey(isProd: boolean): { key: Buffer; ephemeral: boolean } {
  const raw = process.env.VANTA_MASTER_KEY?.trim();
  if (raw) {
    if (/^[0-9a-fA-F]{64}$/.test(raw)) {
      return { key: Buffer.from(raw, 'hex'), ephemeral: false };
    }
    // Derive a deterministic 32-byte key from supplied string
    const derived = crypto.createHash('sha256').update(raw, 'utf8').digest();
    return { key: derived, ephemeral: false };
  }
  if (isProd && process.env.VANTA_ALLOW_EPHEMERAL_KEY !== 'true') {
    throw new Error(
      'FATAL: VANTA_MASTER_KEY must be set in production (32-byte hex string). Set VANTA_ALLOW_EPHEMERAL_KEY=true only for isolated local staging.',
    );
  }
  // Ephemeral key for zero-credential local dev ONLY — never hardcoded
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
  const port = Number.parseInt(process.env.PORT ?? '4320', 10) || 4320;
  const dbPath = process.env.VANTA_DB_PATH?.trim() || path.resolve(process.cwd(), 'data', 'vanta.sqlite');
  const allowedRaw =
    process.env.VANTA_ALLOWED_ORIGINS?.trim() ||
    `http://localhost:${port},http://127.0.0.1:${port},http://localhost:5173,http://127.0.0.1:5173`;
  const allowedOrigins = allowedRaw
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);

  const { key, ephemeral } = loadMasterKey(isProd);
  const cookieSecure = process.env.VANTA_COOKIE_SECURE === 'true' || (isProd && process.env.VANTA_COOKIE_SECURE !== 'false');

  return {
    port,
    nodeEnv,
    isProd,
    dbPath,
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
    postgresConfigured: Boolean(process.env.DATABASE_URL?.trim()),
    supabaseConfigured: Boolean(process.env.SUPABASE_URL?.trim() && process.env.SUPABASE_SERVICE_ROLE_KEY?.trim()),
    trustProxy: process.env.TRUST_PROXY === 'true',
  };
}
