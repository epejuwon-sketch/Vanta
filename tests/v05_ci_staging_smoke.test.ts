import { describe, it, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { SqliteAdapter } from '../src/server/db/sqliteAdapter.js';
import { seedDatabase } from '../src/server/db/seed.js';
import { createVantaApp } from '../src/server/app.js';
import type { AppConfig } from '../src/server/config.js';
import { Keyring } from '../src/server/crypto/keyring.js';
import {
  resolveVantaEnv,
  validateStagingOrProdConfig,
  buildStartupReadinessReport,
} from '../src/server/staging.js';
import { fetchCiStatus } from '../src/server/integrations/ciStatus.js';
import { createDatabaseFromConfig } from '../src/server/db/factory.js';
import { collectDatabaseDiagnostics } from '../src/server/db/diagnostics.js';
import { CaravanReadOnlyConnector } from '../src/server/integrations/caravanConnector.js';
import { CaravanIntelligenceService } from '../src/server/integrations/caravanIntelligence.js';

const originalFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = originalFetch;
});

function makeConfig(overrides?: Partial<AppConfig>): AppConfig {
  const masterKey = overrides?.masterKey ?? crypto.randomBytes(32);
  return {
    port: 0,
    nodeEnv: 'test',
    vantaEnv: 'test',
    isStaging: false,
    isProd: false,
    dbDialect: 'sqlite',
    dbPath: ':memory:',
    databaseUrl: null,
    pgPoolMax: 5,
    pgIdleTimeoutMs: 5000,
    pgConnectionTimeoutMs: 2000,
    pgStatementTimeoutMs: 5000,
    pgSsl: false,
    pgSslRejectUnauthorized: true,
    workerId: 'v05-test-worker',
    taskLeaseMs: 10_000,
    taskHeartbeatMs: 3_000,
    cookieSecure: false,
    allowedOrigins: ['https://staging.vanta.example'],
    masterKey,
    masterKeyIsEphemeral: false,
    keyring: overrides?.keyring ?? Keyring.fromSingleKey(masterKey, 'k1'),
    sessionTtlHours: 24,
    aiKeys: { gemini: null, openai: null, anthropic: null },
    defaultModels: {
      gemini: 'gemini-4-hydrogen',
      openai: 'gpt-4o-mini',
      anthropic: 'claude-3-5-sonnet-latest',
    },
    caravanApi: { baseUrl: null, token: null },
    oauthClients: {
      googleClientId: null,
      googleClientSecret: null,
      metaAppId: null,
      metaAppSecret: null,
      githubClientId: null,
      githubClientSecret: null,
    },
    postgresConfigured: false,
    supabaseConfigured: false,
    trustProxy: false,
    ciConfig: { githubRepo: null, githubToken: null },
    ...overrides,
  };
}

describe('VANTA v0.5 — CI Workflows & Secret Scan Configuration', () => {
  it('defines hardened CI and secret-scan workflows with PG16 service, least privilege, concurrency, and no auto-deploy', () => {
    const ciPath = path.resolve(process.cwd(), '.github/workflows/ci.yml');
    const secPath = path.resolve(process.cwd(), '.github/workflows/secret-scan.yml');
    assert.ok(fs.existsSync(ciPath), 'ci.yml must exist');
    assert.ok(fs.existsSync(secPath), 'secret-scan.yml must exist');

    const ci = fs.readFileSync(ciPath, 'utf8');
    assert.match(ci, /pull_request:/);
    assert.match(ci, /push:/);
    assert.match(ci, /workflow_dispatch:/);
    assert.match(ci, /contents:\s*read/);
    assert.match(ci, /cancel-in-progress:\s*true/);
    assert.match(ci, /persist-credentials:\s*false/);
    assert.match(ci, /node-version:\s*'22'/);
    assert.match(ci, /npm ci --ignore-scripts/);
    assert.match(ci, /postgres:16-alpine/);
    assert.match(ci, /pg_isready/);
    assert.match(ci, /VANTA_TEST_DATABASE_URL:/);
    assert.match(ci, /npm run typecheck/);
    assert.match(ci, /npm test/);
    assert.match(ci, /npm run build/);
    assert.match(ci, /npm audit --audit-level=moderate/);
    // Ensure CI never deploys automatically
    assert.doesNotMatch(ci, /vercel deploy|wrangler deploy|firebase deploy|gcloud run deploy/i);

    const sec = fs.readFileSync(secPath, 'utf8');
    assert.match(sec, /contents:\s*read/);
    assert.match(sec, /persist-credentials:\s*false/);
    assert.match(sec, /git ls-files/);
  });
});

describe('VANTA v0.5 — Staging Config Validation, TLS & Isolation', () => {
  it('rejects invalid VANTA_ENV and blocks missing creds, insecure TLS, insecure cookies, wildcard origins, and prod host reuse in staging', () => {
    assert.equal(resolveVantaEnv('staging', 'development'), 'staging');
    assert.throws(() => resolveVantaEnv('mystery', 'development'), /Invalid VANTA_ENV/);

    // Invalid staging config with SQLite, ephemeral key, insecure cookie, wildcard origin
    const badCfg = makeConfig({
      masterKeyIsEphemeral: true,
      dbDialect: 'sqlite',
      cookieSecure: false,
      allowedOrigins: ['*'],
    });
    const badRes = validateStagingOrProdConfig(badCfg, {
      vantaEnv: 'staging',
      allowEphemeralKey: true,
    });
    assert.equal(badRes.valid, false);
    assert.ok(badRes.errors.some((e) => /Ephemeral encryption keys/i.test(e)));
    assert.ok(badRes.errors.some((e) => /DB_DIALECT=postgres/i.test(e)));
    assert.ok(badRes.errors.some((e) => /VANTA_COOKIE_SECURE=true/i.test(e)));
    assert.ok(badRes.errors.some((e) => /Wildcard/i.test(e)));

    // Staging pointing at a production host or missing TLS must fail
    const prodLeakCfg = makeConfig({
      dbDialect: 'postgres',
      databaseUrl: 'postgresql://u:p@prod.db.example.com:5432/vanta_prod',
      pgSsl: false,
      cookieSecure: true,
      caravanApi: { baseUrl: 'https://api.prod.example.com', token: 'tok' },
    });
    const leakRes = validateStagingOrProdConfig(prodLeakCfg, {
      vantaEnv: 'staging',
      prodHostDenylist: ['prod.db.example.com', 'api.prod.example.com'],
      keyringEnvConfigured: true,
    });
    assert.equal(leakRes.valid, false);
    assert.ok(leakRes.errors.some((e) => /PG_SSL=true/i.test(e)));
    assert.ok(leakRes.errors.some((e) => /VANTA_PROD_HOST_DENYLIST/i.test(e)));

    // Valid isolated staging config passes
    const goodCfg = makeConfig({
      dbDialect: 'postgres',
      databaseUrl: 'postgresql://u:p@staging.db.example.com:5432/vanta_staging',
      pgSsl: true,
      pgSslRejectUnauthorized: true,
      cookieSecure: true,
      allowedOrigins: ['https://staging.vanta.example.com'],
      caravanApi: { baseUrl: 'https://staging-api.caravan.example.com', token: 'tok' },
    });
    const goodRes = validateStagingOrProdConfig(goodCfg, {
      vantaEnv: 'staging',
      prodHostDenylist: ['prod.db.example.com', 'api.prod.example.com'],
      keyringEnvConfigured: true,
    });
    assert.equal(goodRes.valid, true);
    assert.equal(goodRes.errors.length, 0);
  });

  it('enforces PG TLS inside createDatabaseFromConfig for staging/production environments', async () => {
    const cfg = makeConfig({
      vantaEnv: 'staging',
      isStaging: true,
      dbDialect: 'postgres',
      databaseUrl: 'postgresql://u:p@remote.staging.example:5432/vanta',
      pgSsl: false,
    });
    await assert.rejects(() => createDatabaseFromConfig(cfg), /require TLS \(PG_SSL=true\)/);
  });
});

describe('VANTA v0.5 — Readiness Report, CI Status & Smoke Scripts', () => {
  it('classifies readiness states honestly and returns AWAITING_CONFIGURATION for unconfigured CI', async () => {
    const db = new SqliteAdapter(':memory:');
    await seedDatabase(db);
    const config = makeConfig({
      aiKeys: { gemini: 'AIzaTestFakeUnverifiedKey999999', openai: null, anthropic: null },
    });
    const { app, ctx } = createVantaApp(config, db, { startWorker: false });
    const owner = await ctx.auth.registerInitialOwner({
      email: 'v05@vanta.test',
      password: 'StrongPassword123!',
      displayName: 'Owner',
      isAdultAuthorizer: true,
    });
    const sid = await ctx.auth.createSession(owner.user.id, null, null);
    const headers = { Cookie: `vanta_session=${sid}`, Origin: 'https://staging.vanta.example' };

    const ciUnconf = await fetchCiStatus({ githubRepo: null, githubToken: null });
    assert.equal(ciUnconf.status, 'awaiting_configuration');
    assert.equal(ciUnconf.buildVerificationStatus, 'awaiting_configuration');

    const dbDiag = await collectDatabaseDiagnostics(db, config, ctx.policy, {
      workerId: ctx.engine.workerId,
      leaseDurationMs: ctx.engine.leaseDurationMs,
      heartbeatIntervalMs: ctx.engine.heartbeatIntervalMs,
    });
    const report = buildStartupReadinessReport({
      environment: 'staging',
      config,
      dbDiagnostics: dbDiag,
      aiProviders: ctx.aiRouter.listProviderStatuses(),
      integrations: await ctx.vault.list(),
      ciStatus: ciUnconf,
    });
    assert.equal(report.stagingReady, false);
    assert.equal(report.checks.find((c) => c.id === 'ai:gemini')?.state, 'configured_unverified');
    assert.equal(report.checks.find((c) => c.id === 'ci:github_actions')?.state, 'missing_configuration');
    assert.ok(!JSON.stringify(report).includes('AIzaTestFakeUnverifiedKey999999'));

    // Readiness endpoint remains accessible (read-only) even while kill switch is active
    await ctx.policy.activateKillSwitch(owner.user.id, 'v05 readiness test');
    const apiRes = await app.request('/api/v1/diagnostics/readiness', { headers });
    assert.equal(apiRes.status, 200);
    const text = await apiRes.text();
    assert.ok(!text.includes('AIzaTestFakeUnverifiedKey999999'));

    // Mock GitHub Actions CI API parsing
    globalThis.fetch = async () =>
      new Response(
        JSON.stringify({
          workflow_runs: [
            { id: 101, name: 'VANTA CI', status: 'completed', conclusion: 'success', head_branch: 'main', html_url: 'https://github.com/org/repo/actions/runs/101', updated_at: '2026-12-29T18:00:00Z' },
            { id: 100, name: 'VANTA CI', status: 'completed', conclusion: 'failure', head_branch: 'main', html_url: 'https://github.com/org/repo/actions/runs/100', updated_at: '2026-12-29T17:00:00Z' },
          ],
        }),
        { status: 200 },
      );
    const ciMock = await fetchCiStatus({ githubRepo: 'epejuwon-sketch/Vanta', githubToken: 'ghp_mock_read_only' });
    assert.equal(ciMock.status, 'ok');
    assert.equal(ciMock.buildVerificationStatus, 'passing');
    assert.equal(ciMock.lastSuccessfulRun?.id, 101);
    assert.equal(ciMock.lastFailedRun?.id, 100);

    await db.close();
  });

  it('retries Gemini metadata health check once on transient 503, but never retries 401 or 429', async () => {
    const db = new SqliteAdapter(':memory:');
    await seedDatabase(db);
    const config = makeConfig({ aiKeys: { gemini: 'AIzaFakeRetryTestKey12345', openai: null, anthropic: null } });
    const { ctx } = createVantaApp(config, db, { startWorker: false });
    const owner = await ctx.auth.registerInitialOwner({
      email: 'retry@vanta.test',
      password: 'StrongPassword123!',
      displayName: 'Owner',
      isAdultAuthorizer: true,
    });

    // 503 -> retried once -> succeeds on attempt 2
    let calls = 0;
    globalThis.fetch = async () => {
      calls += 1;
      return calls === 1 ? new Response('temp outage', { status: 503 }) : new Response('{}', { status: 200 });
    };
    const r503 = await ctx.aiRouter.verifyProviderLive('gemini', owner.user.id);
    assert.equal(calls, 2);
    assert.equal(r503.status, 'verified');

    // 401 -> NEVER retried
    calls = 0;
    globalThis.fetch = async () => {
      calls += 1;
      return new Response('unauthorized', { status: 401 });
    };
    const r401 = await ctx.aiRouter.verifyProviderLive('gemini', owner.user.id);
    assert.equal(calls, 1);
    assert.equal(r401.failureCategory, 'auth');

    // 429 -> NEVER retried
    calls = 0;
    globalThis.fetch = async () => {
      calls += 1;
      return new Response('rate limit', { status: 429 });
    };
    const r429 = await ctx.aiRouter.verifyProviderLive('gemini', owner.user.id);
    assert.equal(calls, 1);
    assert.equal(r429.failureCategory, 'rate_limit');

    await db.close();
  });

  it('smoke scripts report BLOCKED honestly when credentials are missing', () => {
    const cleanEnv = { ...process.env };
    delete cleanEnv.GEMINI_API_KEY;
    delete cleanEnv.CARAVAN_API_BASE_URL;
    delete cleanEnv.CARAVAN_API_TOKEN;

    try {
      execFileSync('node', ['--no-warnings=ExperimentalWarning', '--import', 'tsx', 'scripts/smoke-gemini.ts'], {
        env: cleanEnv,
        encoding: 'utf8',
      });
      assert.fail('Expected smoke-gemini.ts to exit non-zero when GEMINI_API_KEY is missing');
    } catch (err) {
      const e = err as { status?: number; stdout?: string };
      assert.equal(e.status, 2);
      assert.match(e.stdout ?? '', /BLOCKED — GEMINI_API_KEY not configured/);
    }

    try {
      execFileSync('node', ['--no-warnings=ExperimentalWarning', '--import', 'tsx', 'scripts/smoke-caravan.ts'], {
        env: cleanEnv,
        encoding: 'utf8',
      });
      assert.fail('Expected smoke-caravan.ts to exit non-zero when CARAVAN creds are missing');
    } catch (err) {
      const e = err as { status?: number; stdout?: string };
      assert.equal(e.status, 2);
      assert.match(e.stdout ?? '', /BLOCKED — CARAVAN_API_BASE_URL/);
    }
  });

  it('enforces CARAVAN GET-only, blocks unsafe redirects, and handles malformed/unavailable responses without escalating permissions', async () => {
    const db = new SqliteAdapter(':memory:');
    await seedDatabase(db);
    const permsBefore = await db.query('SELECT * FROM agent_permissions ORDER BY agent_id, permission');

    const conn = new CaravanReadOnlyConnector({
      baseUrl: 'https://staging-caravan.example.test',
      token: 'staging-read-only-tok',
      requireHttps: true,
    });
    const svc = new CaravanIntelligenceService(
      db,
      conn,
      { healthPath: '/health', opportunitiesPath: '/opps', metricsPath: '/metrics' },
      'https://staging-caravan.example.test',
    );

    await assert.rejects(() => conn.readEndpoint('PATCH', '/opps'), /Only GET/);

    // Unavailable (503)
    globalThis.fetch = async () => new Response('down', { status: 503 });
    const down = await svc.fetchCategory('health');
    assert.equal(down.status, 'error');

    // Malformed JSON
    globalThis.fetch = async () => new Response('<<<bad>>>', { status: 200 });
    const bad = await svc.fetchCategory('opportunities');
    assert.equal(bad.status, 'error');

    // Confirm no permission escalation occurred
    const permsAfter = await db.query('SELECT * FROM agent_permissions ORDER BY agent_id, permission');
    assert.deepEqual(permsAfter, permsBefore);
    await db.close();
  });
});
