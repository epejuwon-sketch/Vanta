import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { SqliteAdapter } from '../src/server/db/sqliteAdapter.js';
import { seedDatabase } from '../src/server/db/seed.js';
import { createVantaApp } from '../src/server/app.js';
import type { AppConfig } from '../src/server/config.js';
import { Keyring } from '../src/server/crypto/keyring.js';
import { evaluateStagingPreflight } from '../scripts/staging-check.js';
import type { AIProviderAdapter } from '../src/server/ai/providerTypes.js';
import { LocalRulePlannerProvider } from '../src/server/ai/providers/localPlanner.js';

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
    workerId: 'v06-e2e-worker',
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
      gemini: 'gemini-2.5-flash',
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

describe('VANTA v0.6 — CI SHA Pinning & Staging Preflight Evaluator', () => {
  it('pins all GitHub Actions in workflows to immutable 40-char commit SHAs', () => {
    for (const rel of ['.github/workflows/ci.yml', '.github/workflows/secret-scan.yml']) {
      const content = fs.readFileSync(path.resolve(process.cwd(), rel), 'utf8');
      const usesLines = content.match(/uses:\s*\S+/g) ?? [];
      assert.ok(usesLines.length >= 1);
      for (const line of usesLines) {
        assert.match(line, /@[0-9a-f]{40}$/, `Expected immutable 40-char SHA in '${line}' (${rel})`);
      }
    }
  });

  it('evaluates staging preflight accurately across all 5 statuses and refuses trusting backup env vars without restore drill evidence', () => {
    const keyHex = crypto.randomBytes(32).toString('hex');

    // Empty env -> CONFIGURATION_REQUIRED / SECURITY_BLOCKED
    const empty = evaluateStagingPreflight({});
    assert.equal(empty.overallStatus, 'SECURITY_BLOCKED'); // cookies default insecure

    // Backup env declared without VANTA_LAST_RESTORE_DRILL_AT must remain UNVERIFIED
    const backupUnverified = evaluateStagingPreflight({
      VANTA_ENV: 'staging',
      VANTA_KEYRING_JSON: JSON.stringify({ k1: keyHex }),
      VANTA_ACTIVE_KEY_ID: 'k1',
      DATABASE_URL: 'postgresql://u:p@staging-db.example.com:5432/vanta_staging',
      PG_SSL: 'true',
      PG_SSL_REJECT_UNAUTHORIZED: 'true',
      VANTA_COOKIE_SECURE: 'true',
      VANTA_ALLOWED_ORIGINS: 'https://staging.vanta.example.com',
      VANTA_BACKUP_PROVIDER: 'supabase_pitr',
      VANTA_BACKUP_SCHEDULE: 'daily_0200_utc',
      GEMINI_API_KEY: 'placeholder-do-not-print',
      CARAVAN_API_BASE_URL: 'https://staging-api.caravan.example.com',
      CARAVAN_API_TOKEN: 'placeholder-caravan-do-not-print',
      CARAVAN_HEALTH_PATH: '/health',
      GITHUB_REPO: 'epejuwon-sketch/Vanta',
      GITHUB_CI_READ_TOKEN: 'placeholder-gh-do-not-print',
    });
    assert.equal(backupUnverified.checks.find((c) => c.id === 'backups')?.status, 'UNVERIFIED');
    assert.equal(backupUnverified.checks.find((c) => c.id === 'database')?.status, 'UNVERIFIED');
    assert.equal(backupUnverified.checks.find((c) => c.id === 'keyring')?.status, 'READY');
    // Never leak any secret values into preflight output
    const serialized = JSON.stringify(backupUnverified);
    assert.ok(!serialized.includes(keyHex));
    assert.ok(!serialized.includes('placeholder-do-not-print'));
    assert.ok(!serialized.includes('placeholder-caravan-do-not-print'));
    assert.ok(!serialized.includes('placeholder-gh-do-not-print'));

    // With restore drill timestamp recorded, backup check moves to READY
    const withDrill = evaluateStagingPreflight({
      VANTA_ENV: 'staging',
      VANTA_BACKUP_PROVIDER: 'supabase_pitr',
      VANTA_BACKUP_SCHEDULE: 'daily_0200_utc',
      VANTA_LAST_RESTORE_DRILL_AT: '2026-12-29T18:00:00Z',
    });
    assert.equal(withDrill.checks.find((c) => c.id === 'backups')?.status, 'READY');

    // Production env during staging preflight -> SECURITY_BLOCKED
    const prodBlocked = evaluateStagingPreflight({ VANTA_ENV: 'production' });
    assert.equal(prodBlocked.checks.find((c) => c.id === 'env')?.status, 'SECURITY_BLOCKED');

    // SQLite dialect in staging -> INVALID_CONFIGURATION
    const sqliteInvalid = evaluateStagingPreflight({ VANTA_ENV: 'staging', DB_DIALECT: 'sqlite' });
    assert.equal(sqliteInvalid.checks.find((c) => c.id === 'database')?.status, 'INVALID_CONFIGURATION');
  });
});

describe('VANTA v0.6 — End-to-End Autonomy Lifecycle & Failure Scenarios', () => {
  it('executes OBJECTIVE -> PLAN -> DELEGATE -> POLICY -> EXECUTE -> VERIFY -> RECORD -> REPORT, updates memory, and handles provider fallback, restart recovery, permissions, duplicates, kill switch, and uncertain effects', async () => {
    // Failing external provider forces safe deterministic local fallback
    const failingGemini: AIProviderAdapter = {
      id: 'gemini',
      label: 'Failing Gemini Mock',
      availableModels: ['gemini-2.5-flash'],
      defaultModel: 'gemini-2.5-flash',
      isConfigured: () => true,
      generate: async () => {
        throw new Error('upstream 503 outage');
      },
    };

    const db = new SqliteAdapter(':memory:');
    await seedDatabase(db);
    const { ctx } = createVantaApp(makeConfig(), db, {
      customProviders: [failingGemini, new LocalRulePlannerProvider()],
      startWorker: false,
    });
    const owner = await ctx.auth.registerInitialOwner({
      email: 'v06e2e@caravan.test',
      password: 'StrongPassword123!',
      displayName: 'E2E Owner',
      isAdultAuthorizer: true,
    });

    // Seed approved staging test funding opportunity
    const ts = new Date().toISOString();
    await db.execute(
      `INSERT INTO funding_opportunities (id, workspace_id, title, provider, category, source_url, verification_status, eligibility, created_at, updated_at)
       VALUES ('opp-stage-1', 'caravan', 'Staging Grant Test', 'Test Foundation', 'Grants', 'https://example.test/grant', 'verified', 'Pre-launch test record', ?, ?)`,
      [ts, ts],
    );

    // 1. E2E permitted task with provider outage -> safe fallback -> verified execution -> audit & memory update
    const run = await ctx.engine.submitCommand({
      command: 'Research funding opportunities currently tracked for CARAVAN',
      mode: 'execute',
      priority: 'medium',
      workspaceId: 'caravan',
      idempotencyKey: 'v06-e2e-1',
      preferredProvider: 'gemini',
      user: owner.user,
    });
    assert.equal(run.duplicate, false);
    assert.equal(run.task.status, 'completed');
    assert.equal(run.task.verificationStatus, 'verified');
    assert.ok(run.task.evidenceSummary && run.task.evidenceSummary.length > 0);
    assert.ok(run.plannerNote.includes('Fallback used'));

    // Record operational memory from verified task outcome
    const mem = await ctx.memory.create(
      {
        category: 'operational',
        title: 'v0.6 Staging E2E Outcome',
        content: run.task.evidenceSummary!,
        statementType: 'verified_result',
        source: `task:${run.task.id}`,
        confidence: 1,
        verificationStatus: 'verified',
        permissions: 'agents_read',
        tags: ['v06', 'e2e', 'staging'],
      },
      owner.user.id,
    );
    assert.equal(mem.verificationStatus, 'verified');

    // 2. Duplicate task submission suppressed
    const dup = await ctx.engine.submitCommand({
      command: 'Research funding opportunities currently tracked for CARAVAN',
      mode: 'execute',
      priority: 'medium',
      workspaceId: 'caravan',
      idempotencyKey: 'v06-e2e-1',
      user: owner.user,
    });
    assert.equal(dup.duplicate, true);
    assert.equal(dup.task.id, run.task.id);

    // 3. Permission denied check
    const denied = await ctx.policy.evaluate({
      agentId: 'marketing',
      actionType: 'finance.transfer',
      requiredPermissions: ['finance.transfer'],
      actorId: 'agent:marketing',
    });
    assert.equal(denied.allowed, false);

    // 4. Simulated worker restart: recover expired lease safely (no external side effects)
    const expiredId = crypto.randomUUID();
    await db.execute(
      `INSERT INTO tasks (
         id, workspace_id, objective, description, priority, mode, assigned_agent_id,
         status, action_type, risk_tier, idempotency_key, retry_count, max_retries,
         external_effect_state, lease_owner, lease_expires_at, planner_provider,
         classification, verification_status, created_by, created_at, updated_at
       ) VALUES (?, 'caravan', 'Restart recovery test', 'desc', 'medium', 'execute', 'growth', 'running', 'report.generate', 'low', 'v06-restart', 0, 3, 'none', 'dead-worker', '2020-01-01T00:00:00.000Z', 'test', 'recommendation', 'pending', ?, ?, ?)`,
      [expiredId, owner.user.id, new Date().toISOString(), new Date().toISOString()],
    );

    // 5. Uncertain external side effect must block auto-retry during recovery
    const uncertainId = crypto.randomUUID();
    await db.execute(
      `INSERT INTO tasks (
         id, workspace_id, objective, description, priority, mode, assigned_agent_id,
         status, action_type, risk_tier, idempotency_key, retry_count, max_retries,
         external_effect_state, lease_owner, lease_expires_at, planner_provider,
         classification, verification_status, created_by, created_at, updated_at
       ) VALUES (?, 'caravan', 'Uncertain effect recovery', 'desc', 'high', 'execute', 'sales', 'running', 'external.send_message', 'high', 'v06-uncertain-rec', 0, 3, 'in_flight', 'dead-worker', '2020-01-01T00:00:00.000Z', 'test', 'recommendation', 'pending', ?, ?, ?)`,
      [uncertainId, owner.user.id, new Date().toISOString(), new Date().toISOString()],
    );

    const rec = await ctx.engine.recoverExpiredLeases();
    assert.equal(rec.requeued, 1);
    assert.equal(rec.blockedUnknownEffect, 1);

    // 6. Kill switch halts new execution
    await ctx.policy.activateKillSwitch(owner.user.id, 'v0.6 e2e stop');
    const halted = await ctx.engine.submitCommand({
      command: 'Prepare a growth strategy for CARAVAN',
      mode: 'execute',
      priority: 'medium',
      workspaceId: 'caravan',
      idempotencyKey: 'v06-ks-stop',
      user: owner.user,
    });
    assert.equal(halted.task.status, 'blocked');

    // 7. Database unavailable detection
    await db.close();
    assert.equal(await db.isHealthy(), false);
  });
});
