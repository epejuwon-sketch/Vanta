import type { AppConfig } from './config.js';
import type { AIProviderStatus, DatabaseDiagnostics, IntegrationRecord } from '../shared/types.js';
import type { CiStatusSummary } from './integrations/ciStatus.js';

export type VantaEnvironment = 'development' | 'test' | 'staging' | 'production';

export type ReadinessState =
  | 'missing_configuration'
  | 'invalid_configuration'
  | 'configured_unverified'
  | 'verified'
  | 'operational_failure';

export interface ReadinessCheckItem {
  id: string;
  label: string;
  category: 'environment' | 'security' | 'database' | 'ai_provider' | 'integration' | 'ci';
  state: ReadinessState;
  detail: string;
  requiredForStaging: boolean;
}

export interface StartupReadinessReport {
  environment: VantaEnvironment;
  stagingReady: boolean;
  checks: ReadinessCheckItem[];
  summary: Record<ReadinessState, number>;
  generatedAt: string;
}

export interface StagingValidationResult {
  valid: boolean;
  environment: VantaEnvironment;
  errors: string[];
  warnings: string[];
}

function isLocalHostname(hostname: string): boolean {
  const h = hostname.toLowerCase();
  return h === 'localhost' || h === '127.0.0.1' || h === '::1';
}

export function resolveVantaEnv(rawVantaEnv?: string, nodeEnv?: string): VantaEnvironment {
  const v = rawVantaEnv?.trim().toLowerCase();
  if (v === 'staging' || v === 'production' || v === 'development' || v === 'test') {
    return v;
  }
  if (v) {
    throw new Error(`Invalid VANTA_ENV='${rawVantaEnv}'. Expected 'development', 'test', 'staging', or 'production'.`);
  }
  const n = nodeEnv?.trim().toLowerCase();
  if (n === 'production') return 'production';
  if (n === 'test') return 'test';
  return 'development';
}

/**
 * Validates security, isolation, TLS, cookie, keyring, and origin invariants
 * for dedicated `staging` and `production` environments.
 * NEVER includes secret values in error or warning messages.
 */
export function validateStagingOrProdConfig(
  config: AppConfig,
  env: {
    vantaEnv: VantaEnvironment;
    allowEphemeralKey?: boolean;
    allowInsecureLocalDb?: boolean;
    prodHostDenylist?: string[];
    keyringEnvConfigured?: boolean;
  },
): StagingValidationResult {
  const errors: string[] = [];
  const warnings: string[] = [];
  const strict = env.vantaEnv === 'staging' || env.vantaEnv === 'production';

  if (!strict) {
    return { valid: true, environment: env.vantaEnv, errors, warnings };
  }

  // 1. Keyring & master key (no ephemeral fallbacks in staging or production!)
  if (config.masterKeyIsEphemeral || env.allowEphemeralKey) {
    errors.push(
      `Ephemeral encryption keys are prohibited when VANTA_ENV=${env.vantaEnv}. Configure VANTA_KEYRING_JSON and VANTA_ACTIVE_KEY_ID.`,
    );
  } else if (env.keyringEnvConfigured === false) {
    warnings.push('Using legacy VANTA_MASTER_KEY; prefer multi-version VANTA_KEYRING_JSON for safe key rotation.');
  }

  // 2. Database dialect, URL, TLS & staging/production isolation
  if (config.dbDialect !== 'postgres' || !config.databaseUrl) {
    errors.push(`VANTA_ENV=${env.vantaEnv} requires DB_DIALECT=postgres and a valid DATABASE_URL.`);
  } else {
    try {
      const parsed = new URL(config.databaseUrl);
      const local = isLocalHostname(parsed.hostname);
      if (!config.pgSsl && !(env.allowInsecureLocalDb && local)) {
        errors.push(`VANTA_ENV=${env.vantaEnv} requires PG_SSL=true for PostgreSQL connections.`);
      }
      if (config.pgSsl && !config.pgSslRejectUnauthorized) {
        errors.push(`VANTA_ENV=${env.vantaEnv} requires PG_SSL_REJECT_UNAUTHORIZED=true (strict TLS certificate verification).`);
      }
      if (env.vantaEnv === 'staging') {
        const deny = (env.prodHostDenylist ?? []).map((h) => h.trim().toLowerCase()).filter(Boolean);
        if (deny.some((d) => parsed.hostname.toLowerCase() === d || parsed.hostname.toLowerCase().endsWith(`.${d}`))) {
          errors.push('Staging DATABASE_URL host matches VANTA_PROD_HOST_DENYLIST. Staging must remain isolated from production.');
        }
        if (/\b(prod|production)\b/i.test(parsed.pathname) && !/staging/i.test(parsed.pathname)) {
          warnings.push('Staging DATABASE_URL database name appears to reference production; verify environment isolation.');
        }
      }
    } catch {
      errors.push('DATABASE_URL could not be parsed as a valid URL.');
    }
  }

  // 3. Session cookie security
  if (!config.cookieSecure) {
    errors.push(`VANTA_ENV=${env.vantaEnv} requires VANTA_COOKIE_SECURE=true.`);
  }

  // 4. Allowed origins (no wildcards; HTTPS required outside localhost)
  if (config.allowedOrigins.length === 0) {
    errors.push('VANTA_ALLOWED_ORIGINS must specify at least one explicit origin.');
  } else {
    for (const origin of config.allowedOrigins) {
      if (origin === '*' || origin.includes('*')) {
        errors.push(`Wildcard CORS/CSRF origin '${origin}' is prohibited in ${env.vantaEnv}.`);
        continue;
      }
      try {
        const u = new URL(origin);
        if (u.protocol !== 'https:' && !isLocalHostname(u.hostname)) {
          errors.push(`Origin '${origin}' must use HTTPS in ${env.vantaEnv}.`);
        }
      } catch {
        errors.push(`Origin '${origin}' in VANTA_ALLOWED_ORIGINS is not a valid URL.`);
      }
    }
  }

  // 5. CARAVAN isolation check in staging
  if (env.vantaEnv === 'staging' && config.caravanApi.baseUrl) {
    try {
      const cUrl = new URL(config.caravanApi.baseUrl);
      const deny = (env.prodHostDenylist ?? []).map((h) => h.trim().toLowerCase()).filter(Boolean);
      if (deny.some((d) => cUrl.hostname.toLowerCase() === d || cUrl.hostname.toLowerCase().endsWith(`.${d}`))) {
        errors.push('Staging CARAVAN_API_BASE_URL matches VANTA_PROD_HOST_DENYLIST.');
      }
    } catch {
      errors.push('CARAVAN_API_BASE_URL is not a valid URL.');
    }
  }

  // 6. Keyring consistency self-test (no secrets returned)
  try {
    const sample = config.keyring.encrypt('__vanta_readiness_check__');
    const roundTrip = config.keyring.decrypt(sample.ciphertext);
    if (roundTrip.plaintext !== '__vanta_readiness_check__') {
      errors.push('Encryption keyring round-trip verification failed.');
    }
  } catch {
    errors.push('Encryption keyring failed self-test verification.');
  }

  return {
    valid: errors.length === 0,
    environment: env.vantaEnv,
    errors,
    warnings,
  };
}

export function buildStartupReadinessReport(input: {
  environment: VantaEnvironment;
  config: AppConfig;
  dbDiagnostics: DatabaseDiagnostics;
  aiProviders: AIProviderStatus[];
  integrations: IntegrationRecord[];
  ciStatus: CiStatusSummary;
}): StartupReadinessReport {
  const checks: ReadinessCheckItem[] = [];
  const { config, environment, dbDiagnostics, aiProviders, integrations, ciStatus } = input;
  const strict = environment === 'staging' || environment === 'production';

  // Environment & security checks
  checks.push({
    id: 'keyring',
    label: 'Encryption Keyring',
    category: 'security',
    state: config.masterKeyIsEphemeral
      ? strict
        ? 'invalid_configuration'
        : 'configured_unverified'
      : 'verified',
    detail: config.masterKeyIsEphemeral
      ? 'Ephemeral key active (acceptable only for local dev/test).'
      : `Active key '${config.keyring.activeKeyId}' (${config.keyring.listKeyIds().length} version(s) loaded).`,
    requiredForStaging: true,
  });

  checks.push({
    id: 'cookies',
    label: 'Session Cookie Security',
    category: 'security',
    state: config.cookieSecure ? 'verified' : strict ? 'invalid_configuration' : 'configured_unverified',
    detail: config.cookieSecure ? 'Secure HttpOnly SameSite=Lax cookies enabled.' : 'VANTA_COOKIE_SECURE=false (local HTTP dev only).',
    requiredForStaging: true,
  });

  checks.push({
    id: 'database_conn',
    label: 'Database Connectivity & Schema',
    category: 'database',
    state: !dbDiagnostics.healthy
      ? 'operational_failure'
      : !dbDiagnostics.migrations.schemaCompatible
        ? 'invalid_configuration'
        : strict && !config.pgSsl
          ? 'invalid_configuration'
          : 'verified',
    detail: !dbDiagnostics.healthy
      ? `Database unhealthy (${dbDiagnostics.dialect}).`
      : `${dbDiagnostics.dialect.toUpperCase()} healthy (${dbDiagnostics.latencyMs ?? 0}ms), ${dbDiagnostics.migrations.applied.length}/${dbDiagnostics.migrations.expected.length} migrations applied, drifts=${dbDiagnostics.migrations.checksumDrifts.length}.`,
    requiredForStaging: true,
  });

  const restoreDrillAt = process.env.VANTA_LAST_RESTORE_DRILL_AT?.trim() || null;
  checks.push({
    id: 'database_backup',
    label: 'Database Backup & Restore Drill',
    category: 'database',
    state: !dbDiagnostics.backup.configured
      ? 'missing_configuration'
      : restoreDrillAt
        ? 'verified'
        : 'configured_unverified',
    detail: !dbDiagnostics.backup.configured
      ? dbDiagnostics.backup.note
      : restoreDrillAt
        ? `Backup metadata declared and restore drill recorded (${restoreDrillAt}).`
        : 'Backup metadata declared, but no restore drill evidence recorded (VANTA_LAST_RESTORE_DRILL_AT unset).',
    requiredForStaging: true,
  });

  // AI providers
  for (const p of aiProviders) {
    if (p.id === 'local_rule_planner') continue;
    checks.push({
      id: `ai:${p.id}`,
      label: `AI Provider: ${p.label}`,
      category: 'ai_provider',
      state: !p.configured
        ? 'missing_configuration'
        : p.verified && p.healthStatus === 'healthy'
          ? 'verified'
          : p.healthStatus === 'unavailable'
            ? 'operational_failure'
            : 'configured_unverified',
      detail: p.lastError ?? p.note,
      requiredForStaging: p.id === 'gemini',
    });
  }

  // CARAVAN connector
  const caravan = integrations.find((i) => i.id === 'caravan_backend');
  checks.push({
    id: 'integration:caravan_backend',
    label: 'CARAVAN Read-Only Connector',
    category: 'integration',
    state: !config.caravanApi.baseUrl || !config.caravanApi.token
      ? 'missing_configuration'
      : caravan?.verified
        ? 'verified'
        : caravan?.healthStatus === 'unavailable'
          ? 'operational_failure'
          : 'configured_unverified',
    detail: caravan?.nextRecommendedAction ?? 'Configure CARAVAN_API_BASE_URL and CARAVAN_API_TOKEN.',
    requiredForStaging: false,
  });

  // CI status
  checks.push({
    id: 'ci:github_actions',
    label: 'CI Pipeline Status (GitHub Actions)',
    category: 'ci',
    state: ciStatus.status === 'awaiting_configuration'
      ? 'missing_configuration'
      : ciStatus.status === 'error'
        ? 'operational_failure'
        : ciStatus.buildVerificationStatus === 'passing'
          ? 'verified'
          : ciStatus.buildVerificationStatus === 'failing'
            ? 'operational_failure'
            : 'configured_unverified',
    detail: ciStatus.note,
    requiredForStaging: false,
  });

  const summary: Record<ReadinessState, number> = {
    missing_configuration: 0,
    invalid_configuration: 0,
    configured_unverified: 0,
    verified: 0,
    operational_failure: 0,
  };
  for (const c of checks) summary[c.state] += 1;

  const stagingReady = checks
    .filter((c) => c.requiredForStaging)
    .every((c) => c.state === 'verified');

  return {
    environment,
    stagingReady,
    checks,
    summary,
    generatedAt: new Date().toISOString(),
  };
}
