import { Keyring } from '../src/server/crypto/keyring.js';
import { resolveVantaEnv } from '../src/server/staging.js';

export type PreflightStatus =
  | 'READY'
  | 'CONFIGURATION_REQUIRED'
  | 'INVALID_CONFIGURATION'
  | 'SECURITY_BLOCKED'
  | 'UNVERIFIED';

export interface PreflightCheck {
  id: string;
  label: string;
  status: PreflightStatus;
  detail: string;
}

function isLocalHostname(hostname: string): boolean {
  const h = hostname.toLowerCase();
  return h === 'localhost' || h === '127.0.0.1' || h === '::1';
}

export function evaluateStagingPreflight(env: NodeJS.ProcessEnv = process.env): {
  overallStatus: PreflightStatus;
  checks: PreflightCheck[];
} {
  const checks: PreflightCheck[] = [];

  // 1. VANTA_ENV
  let vantaEnv: string;
  try {
    vantaEnv = resolveVantaEnv(env.VANTA_ENV, env.NODE_ENV);
    if (vantaEnv === 'staging') {
      checks.push({ id: 'env', label: 'VANTA_ENV', status: 'READY', detail: 'Explicitly set to staging.' });
    } else if (vantaEnv === 'production') {
      checks.push({
        id: 'env',
        label: 'VANTA_ENV',
        status: 'SECURITY_BLOCKED',
        detail: 'VANTA_ENV=production detected during staging preflight. Aborting to protect production.',
      });
    } else {
      checks.push({
        id: 'env',
        label: 'VANTA_ENV',
        status: 'CONFIGURATION_REQUIRED',
        detail: `Currently '${vantaEnv}'. Set VANTA_ENV=staging for staging activation.`,
      });
    }
  } catch (err) {
    checks.push({
      id: 'env',
      label: 'VANTA_ENV',
      status: 'INVALID_CONFIGURATION',
      detail: (err as Error).message,
    });
    vantaEnv = 'invalid';
  }

  // 2. Encryption keyring / master key
  const keyringJson = env.VANTA_KEYRING_JSON?.trim();
  const activeKeyId = env.VANTA_ACTIVE_KEY_ID?.trim();
  const legacyMaster = env.VANTA_MASTER_KEY?.trim();
  const allowEphemeral = env.VANTA_ALLOW_EPHEMERAL_KEY === 'true';

  if (allowEphemeral) {
    checks.push({
      id: 'keyring',
      label: 'Encryption Keyring',
      status: 'SECURITY_BLOCKED',
      detail: 'VANTA_ALLOW_EPHEMERAL_KEY=true is prohibited in staging.',
    });
  } else if (!keyringJson && !legacyMaster) {
    checks.push({
      id: 'keyring',
      label: 'Encryption Keyring',
      status: 'CONFIGURATION_REQUIRED',
      detail: 'VANTA_KEYRING_JSON and VANTA_ACTIVE_KEY_ID are not set.',
    });
  } else {
    try {
      const { keyring } = Keyring.fromEnv({ keyringJson, activeKeyId, legacyMasterKey: legacyMaster });
      const sample = keyring.encrypt('__preflight__');
      const back = keyring.decrypt(sample.ciphertext);
      if (back.plaintext !== '__preflight__') throw new Error('Round-trip mismatch');
      checks.push({
        id: 'keyring',
        label: 'Encryption Keyring',
        status: 'READY',
        detail: keyringJson
          ? `Keyring verified (activeKeyId='${keyring.activeKeyId}', ${keyring.listKeyIds().length} version(s)).`
          : `Legacy VANTA_MASTER_KEY verified (activeKeyId='${keyring.activeKeyId}'). Prefer VANTA_KEYRING_JSON.`,
      });
    } catch {
      checks.push({
        id: 'keyring',
        label: 'Encryption Keyring',
        status: 'INVALID_CONFIGURATION',
        detail: 'Keyring failed parsing or encrypt/decrypt round-trip check (raw values redacted).',
      });
    }
  }

  // 3. Hosted PostgreSQL, TLS & isolation
  const dbUrl = env.DATABASE_URL?.trim();
  const dialect = env.DB_DIALECT?.trim().toLowerCase();
  const pgSsl = env.PG_SSL === 'true';
  const pgSslStrict = env.PG_SSL_REJECT_UNAUTHORIZED !== 'false';
  const denylist = (env.VANTA_PROD_HOST_DENYLIST ?? '')
    .split(',')
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);

  if (dialect === 'sqlite') {
    checks.push({
      id: 'database',
      label: 'Hosted PostgreSQL',
      status: 'INVALID_CONFIGURATION',
      detail: 'DB_DIALECT=sqlite is not allowed for staging; use PostgreSQL.',
    });
  } else if (!dbUrl) {
    checks.push({
      id: 'database',
      label: 'Hosted PostgreSQL',
      status: 'CONFIGURATION_REQUIRED',
      detail: 'DATABASE_URL is not configured.',
    });
  } else if (!/^postgres(ql)?:\/\//i.test(dbUrl)) {
    checks.push({
      id: 'database',
      label: 'Hosted PostgreSQL',
      status: 'INVALID_CONFIGURATION',
      detail: 'DATABASE_URL must start with postgres:// or postgresql://.',
    });
  } else {
    try {
      const parsed = new URL(dbUrl);
      const local = isLocalHostname(parsed.hostname);
      const matchesProd = denylist.some(
        (d) => parsed.hostname.toLowerCase() === d || parsed.hostname.toLowerCase().endsWith(`.${d}`),
      );
      if (matchesProd) {
        checks.push({
          id: 'database',
          label: 'Hosted PostgreSQL',
          status: 'SECURITY_BLOCKED',
          detail: 'DATABASE_URL host matches VANTA_PROD_HOST_DENYLIST.',
        });
      } else if (!pgSsl && !(env.VANTA_ALLOW_INSECURE_LOCAL_DB === 'true' && local)) {
        checks.push({
          id: 'database',
          label: 'Hosted PostgreSQL',
          status: 'SECURITY_BLOCKED',
          detail: 'PG_SSL must be true for staging PostgreSQL connections.',
        });
      } else if (pgSsl && !pgSslStrict) {
        checks.push({
          id: 'database',
          label: 'Hosted PostgreSQL',
          status: 'SECURITY_BLOCKED',
          detail: 'PG_SSL_REJECT_UNAUTHORIZED must not be false.',
        });
      } else {
        checks.push({
          id: 'database',
          label: 'Hosted PostgreSQL',
          status: 'UNVERIFIED',
          detail: 'Configuration valid (TLS + isolation). Run live DB diagnostics to verify connectivity & migrations.',
        });
      }
    } catch {
      checks.push({
        id: 'database',
        label: 'Hosted PostgreSQL',
        status: 'INVALID_CONFIGURATION',
        detail: 'DATABASE_URL could not be parsed (value redacted).',
      });
    }
  }

  // 4. Secure cookies
  const cookieSecure = env.VANTA_COOKIE_SECURE === 'true';
  checks.push({
    id: 'cookies',
    label: 'Secure Cookies',
    status: cookieSecure ? 'READY' : 'SECURITY_BLOCKED',
    detail: cookieSecure
      ? 'VANTA_COOKIE_SECURE=true.'
      : 'VANTA_COOKIE_SECURE must be true in staging.',
  });

  // 5. Allowed origins
  const originsRaw = env.VANTA_ALLOWED_ORIGINS?.trim();
  if (!originsRaw) {
    checks.push({
      id: 'origins',
      label: 'Allowed Origins',
      status: 'CONFIGURATION_REQUIRED',
      detail: 'VANTA_ALLOWED_ORIGINS is not set.',
    });
  } else {
    const origins = originsRaw.split(',').map((s) => s.trim()).filter(Boolean);
    const hasWildcard = origins.some((o) => o.includes('*'));
    const badOrigin = origins.find((o) => {
      try {
        const u = new URL(o);
        return u.protocol !== 'https:' && !isLocalHostname(u.hostname);
      } catch {
        return true;
      }
    });
    if (hasWildcard) {
      checks.push({
        id: 'origins',
        label: 'Allowed Origins',
        status: 'SECURITY_BLOCKED',
        detail: 'Wildcard origins are prohibited in staging.',
      });
    } else if (badOrigin) {
      checks.push({
        id: 'origins',
        label: 'Allowed Origins',
        status: 'INVALID_CONFIGURATION',
        detail: 'All non-localhost origins must be valid HTTPS URLs.',
      });
    } else {
      checks.push({
        id: 'origins',
        label: 'Allowed Origins',
        status: 'READY',
        detail: `${origins.length} explicit HTTPS/local origin(s) configured.`,
      });
    }
  }

  // 6. Backups & restore drill evidence (never trust config vars alone!)
  const backupDeclared = Boolean(env.VANTA_BACKUP_PROVIDER?.trim() && env.VANTA_BACKUP_SCHEDULE?.trim());
  const restoreDrillAt = env.VANTA_LAST_RESTORE_DRILL_AT?.trim();
  if (!backupDeclared) {
    checks.push({
      id: 'backups',
      label: 'Backup & Restore Drill',
      status: 'CONFIGURATION_REQUIRED',
      detail: 'Automated backups not declared (VANTA_BACKUP_PROVIDER / VANTA_BACKUP_SCHEDULE unset).',
    });
  } else if (!restoreDrillAt) {
    checks.push({
      id: 'backups',
      label: 'Backup & Restore Drill',
      status: 'UNVERIFIED',
      detail: 'Backup metadata declared, but no restore drill evidence recorded (VANTA_LAST_RESTORE_DRILL_AT unset).',
    });
  } else {
    checks.push({
      id: 'backups',
      label: 'Backup & Restore Drill',
      status: 'READY',
      detail: `Backup metadata declared and restore drill recorded (${restoreDrillAt}).`,
    });
  }

  // 7. Gemini AI provider
  checks.push({
    id: 'gemini',
    label: 'Google Gemini API',
    status: env.GEMINI_API_KEY?.trim() ? 'UNVERIFIED' : 'CONFIGURATION_REQUIRED',
    detail: env.GEMINI_API_KEY?.trim()
      ? 'GEMINI_API_KEY present. Run `npm run smoke:gemini` to live-verify.'
      : 'GEMINI_API_KEY not configured.',
  });

  // 8. CARAVAN read-only connector
  const caravanReady = Boolean(env.CARAVAN_API_BASE_URL?.trim() && env.CARAVAN_API_TOKEN?.trim());
  const caravanPathReady = Boolean(env.CARAVAN_HEALTH_PATH?.trim() || env.CARAVAN_OPPORTUNITIES_PATH?.trim());
  checks.push({
    id: 'caravan',
    label: 'CARAVAN Read-Only API',
    status: !caravanReady || !caravanPathReady ? 'CONFIGURATION_REQUIRED' : 'UNVERIFIED',
    detail: !caravanReady
      ? 'CARAVAN_API_BASE_URL / CARAVAN_API_TOKEN not configured.'
      : !caravanPathReady
        ? 'Credentials set, but no verified GET paths configured.'
        : 'Configured. Run `npm run smoke:caravan` to live-verify (GET-only).',
  });

  // 9. GitHub Actions CI monitoring
  checks.push({
    id: 'ci',
    label: 'GitHub Actions CI Feed',
    status: env.GITHUB_REPO?.trim() && env.GITHUB_CI_READ_TOKEN?.trim() ? 'UNVERIFIED' : 'CONFIGURATION_REQUIRED',
    detail:
      env.GITHUB_REPO?.trim() && env.GITHUB_CI_READ_TOKEN?.trim()
        ? 'GITHUB_REPO and read token set. Verify via GET /api/v1/diagnostics/ci.'
        : 'GITHUB_REPO / GITHUB_CI_READ_TOKEN not configured.',
  });

  const priority: Record<PreflightStatus, number> = {
    SECURITY_BLOCKED: 5,
    INVALID_CONFIGURATION: 4,
    CONFIGURATION_REQUIRED: 3,
    UNVERIFIED: 2,
    READY: 1,
  };
  let overallStatus: PreflightStatus = 'READY';
  for (const c of checks) {
    if (priority[c.status] > priority[overallStatus]) overallStatus = c.status;
  }

  return { overallStatus, checks };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const result = evaluateStagingPreflight(process.env);
  console.log(`VANTA Staging Preflight — OVERALL: ${result.overallStatus}`);
  for (const c of result.checks) {
    console.log(`  [${c.status}] ${c.label}: ${c.detail}`);
  }
  if (result.overallStatus === 'SECURITY_BLOCKED' || result.overallStatus === 'INVALID_CONFIGURATION') {
    process.exit(1);
  }
  if (result.overallStatus === 'CONFIGURATION_REQUIRED') {
    process.exit(2);
  }
}
