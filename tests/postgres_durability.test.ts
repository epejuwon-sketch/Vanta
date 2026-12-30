import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PostgresAdapter } from '../src/server/db/postgresAdapter.js';
import { runPostgresMigrations } from '../src/server/db/pgMigrations.js';
import { seedDatabase } from '../src/server/db/seed.js';
import { createVantaApp } from '../src/server/app.js';
import type { AppConfig } from '../src/server/config.js';
import { loadConfig } from '../src/server/config.js';
import { PolicyBlockError } from '../src/server/engine/autonomyEngine.js';
import { Keyring } from '../src/server/crypto/keyring.js';

const PG_TEST_URL = process.env.VANTA_TEST_DATABASE_URL?.trim() || null;

function makePgConfig(url: string, workerId: string, poolMax = 10): AppConfig {
  const masterKey = crypto.randomBytes(32);
  return {
    port: 0,
    nodeEnv: 'test',
    isProd: false,
    dbDialect: 'postgres',
    dbPath: ':memory:',
    databaseUrl: url,
    pgPoolMax: poolMax,
    pgIdleTimeoutMs: 10_000,
    pgConnectionTimeoutMs: 2_000,
    pgStatementTimeoutMs: 10_000,
    pgSsl: false,
    pgSslRejectUnauthorized: true,
    workerId,
    taskLeaseMs: 2_000,
    taskHeartbeatMs: 600,
    cookieSecure: false,
    allowedOrigins: ['http://localhost:4320'],
    masterKey,
    masterKeyIsEphemeral: true,
    keyring: Keyring.fromSingleKey(masterKey, 'k1'),
    sessionTtlHours: 24,
    aiKeys: { gemini: null, openai: null, anthropic: null },
    defaultModels: { gemini: 'gemini-2.0-flash', openai: 'gpt-4o-mini', anthropic: 'claude-3-5-sonnet-latest' },
    caravanApi: { baseUrl: null, token: null },
    oauthClients: {
      googleClientId: null,
      googleClientSecret: null,
      metaAppId: null,
      metaAppSecret: null,
      githubClientId: null,
      githubClientSecret: null,
    },
    postgresConfigured: true,
    supabaseConfigured: false,
    trustProxy: false,
  };
}

describe('PostgreSQL Config & Failure Handling (Always Run)', () => {
  it('18. rejects invalid DB_DIALECT and missing/malformed DATABASE_URL', () => {
    const prevDialect = process.env.DB_DIALECT;
    const prevUrl = process.env.DATABASE_URL;
    try {
      process.env.DB_DIALECT = 'oracle';
      assert.throws(() => loadConfig(), /Invalid DB_DIALECT/);

      process.env.DB_DIALECT = 'postgres';
      process.env.DATABASE_URL = 'mysql://not-postgres/db';
      assert.throws(() => loadConfig(), /valid DATABASE_URL/);
    } finally {
      if (prevDialect === undefined) delete process.env.DB_DIALECT;
      else process.env.DB_DIALECT = prevDialect;
      if (prevUrl === undefined) delete process.env.DATABASE_URL;
      else process.env.DATABASE_URL = prevUrl;
    }

    assert.throws(
      () => new PostgresAdapter({ connectionString: 'http://invalid-scheme' }),
      /Invalid PostgreSQL connection string/,
    );
  });

  it('1. handles unreachable PostgreSQL connection failure cleanly', async () => {
    const adapter = new PostgresAdapter({
      connectionString: 'postgresql://nobody:bad@127.0.0.1:59999/nonexistent',
      connectionTimeoutMs: 500,
      maxPoolSize: 2,
    });
    assert.equal(await adapter.isHealthy(), false);
    await adapter.close();
  });
});

describe('REAL PostgreSQL Integration & Multi-Instance Durability Suite', { skip: !PG_TEST_URL }, () => {
  async function resetSchema(db: PostgresAdapter) {
    await db.execute('DROP SCHEMA IF EXISTS public CASCADE');
    await db.execute('CREATE SCHEMA public');
  }

  it('3 & 4. runs versioned migrations transactionally, prevents concurrent races, rolls back bad SQL, and verifies RLS', async () => {
    const db1 = new PostgresAdapter({ connectionString: PG_TEST_URL!, maxPoolSize: 4 });
    const db2 = new PostgresAdapter({ connectionString: PG_TEST_URL!, maxPoolSize: 4 });
    await resetSchema(db1);

    // 4. Two concurrent migration runners racing with pg_advisory_lock
    const [r1, r2] = await Promise.all([
      runPostgresMigrations(db1.pool),
      runPostgresMigrations(db2.pool),
    ]);
    assert.equal(r1.applied.length + r2.applied.length, 5);

    // Verify RLS enabled on ALL public tables
    const rlsCheck = await db1.query<{ tablename: string; rowsecurity: boolean }>(
      `SELECT tablename, rowsecurity FROM pg_tables
       WHERE schemaname = 'public' AND tablename <> 'schema_migrations'`,
    );
    assert.ok(rlsCheck.length >= 30);
    for (const row of rlsCheck) {
      assert.equal(row.rowsecurity, true, `Expected RLS enabled on table '${row.tablename}'`);
    }

    // 3. Migration failure rolls back atomically
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'vanta-bad-mig-'));
    try {
      fs.writeFileSync(
        path.join(tmpDir, '0099_bad.sql'),
        'CREATE TABLE should_rollback (id int); SELECT * FROM nonexistent_table_xyz;',
      );
      await assert.rejects(() => runPostgresMigrations(db1.pool, tmpDir), /rolled back/);
      const exists = await db1.queryOne<{ tablename: string }>(
        "SELECT tablename FROM pg_tables WHERE tablename = 'should_rollback'",
      );
      assert.equal(exists, null);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }

    await db1.close();
    await db2.close();
  });

  it('2, 17, 19 & 20. handles transaction rollback, reconnection, and pool exhaustion cleanly', async () => {
    const db = new PostgresAdapter({
      connectionString: PG_TEST_URL!,
      maxPoolSize: 1,
      connectionTimeoutMs: 400,
    });
    await runPostgresMigrations(db.pool);
    await seedDatabase(db);

    // 20. Transaction rollback preserves state
    await assert.rejects(
      () =>
        db.transaction(async (tx) => {
          await tx.execute(
            "INSERT INTO outbound_idempotency (key, channel, recipient, created_at) VALUES ('rb-test', 'email', 'a@b.c', now())",
          );
          throw new Error('force rollback');
        }),
      /force rollback/,
    );
    const missing = await db.queryOne("SELECT key FROM outbound_idempotency WHERE key = 'rb-test'");
    assert.equal(missing, null);

    // 19. Pool exhaustion surfaces timeout error cleanly instead of hanging
    const heldClient = await db.pool.connect();
    try {
      await assert.rejects(() => db.query('SELECT 1'), /timeout/i);
    } finally {
      heldClient.release();
    }

    // 2 & 17. Reconnects cleanly after releasing connection
    assert.equal(await db.isHealthy(), true);
    await db.close();
  });

  it('5, 6, 7, 8, 9 & 10. enforces FOR UPDATE SKIP LOCKED leasing, fencing, stale worker rejection, recovery, unknown-effect block, and dead-lettering', async () => {
    const dbA = new PostgresAdapter({ connectionString: PG_TEST_URL!, maxPoolSize: 6 });
    const dbB = new PostgresAdapter({ connectionString: PG_TEST_URL!, maxPoolSize: 6 });
    await resetSchema(dbA);
    await runPostgresMigrations(dbA.pool);
    await seedDatabase(dbA);

    const appA = createVantaApp(makePgConfig(PG_TEST_URL!, 'worker-A'), dbA, { startWorker: false });
    const appB = createVantaApp(makePgConfig(PG_TEST_URL!, 'worker-B'), dbB, { startWorker: false });
    const owner = await appA.ctx.auth.registerInitialOwner({
      email: 'pgowner@caravan.test',
      password: 'PgStrongPassword123!',
      displayName: 'PG Owner',
      isAdultAuthorizer: true,
    });

    // Insert 1 queued task
    const created = await appA.ctx.engine.submitCommand({
      command: 'Inspect repository health',
      mode: 'plan',
      priority: 'high',
      workspaceId: 'caravan',
      idempotencyKey: 'pg-lease-001',
      user: owner.user,
    });
    const taskId = created.task.id;
    await dbA.execute("UPDATE tasks SET status = 'queued', retry_count = 0, max_retries = 2 WHERE id = ?", [taskId]);

    // 5 & 6. Two separate PostgreSQL instances race to claim the single task
    const [claimsA, claimsB] = await Promise.all([
      appA.ctx.engine.claimNextQueuedTasks(2),
      appB.ctx.engine.claimNextQueuedTasks(2),
    ]);
    const allClaims = [...claimsA, ...claimsB];
    assert.equal(allClaims.length, 1, 'Exactly one worker instance may claim a task');
    const firstLease = allClaims[0]!;

    // 7 & 8. Simulate worker crash: expire lease in DB, then run recovery from worker-B
    await dbB.execute(
      "UPDATE tasks SET lease_expires_at = now() - interval '10 seconds' WHERE id = ?",
      [taskId],
    );
    const rec = await appB.ctx.engine.recoverExpiredLeases();
    assert.equal(rec.lockAcquired, true);
    assert.equal(rec.requeued, 1);

    // Worker B claims the recovered task (higher fence_version, new lease_token)
    await dbB.execute("UPDATE tasks SET next_retry_at = now() - interval '1 second' WHERE id = ?", [taskId]);
    const secondLease = (await appB.ctx.engine.claimTaskById(taskId))!;
    assert.ok(secondLease);
    assert.ok(secondLease.fenceVersion > firstLease.fenceVersion);

    // 9. Stale Worker A tries to commit its result — MUST BE REJECTED by fence!
    const staleCommit = await appA.ctx.engine.commitCompletionIfFenced(firstLease, {
      evidenceSummary: 'STALE OVERWRITE ATTEMPT',
      finalOutcome: 'BAD',
    });
    assert.equal(staleCommit.committed, false);

    // Newer Worker B commits validly
    const validCommit = await appB.ctx.engine.commitCompletionIfFenced(secondLease, {
      evidenceSummary: 'WORKER B AUTHORITATIVE RESULT',
      finalOutcome: 'OK',
    });
    assert.equal(validCommit.committed, true);
    const finalTask = await appB.ctx.engine.getTaskWithSteps(taskId);
    assert.equal(finalTask?.evidenceSummary, 'WORKER B AUTHORITATIVE RESULT');

    // External side effect unknown -> NEVER auto-retried!
    const extTask = await appA.ctx.engine.submitCommand({
      command: 'Prepare operational briefing',
      mode: 'plan',
      priority: 'medium',
      workspaceId: 'caravan',
      idempotencyKey: 'pg-ext-unknown',
      user: owner.user,
    });
    await dbA.execute(
      "UPDATE tasks SET status = 'running', external_effect_state = 'unknown', lease_expires_at = now() - interval '5 seconds' WHERE id = ?",
      [extTask.task.id],
    );
    const extRec = await appB.ctx.engine.recoverExpiredLeases();
    assert.equal(extRec.blockedUnknownEffect, 1);
    assert.equal((await appA.ctx.engine.getTaskWithSteps(extTask.task.id))?.status, 'blocked');

    // 10. Retry exhaustion -> dead-lettered terminal failed state
    const exhTask = await appA.ctx.engine.submitCommand({
      command: 'Audit governance posture',
      mode: 'plan',
      priority: 'low',
      workspaceId: 'caravan',
      idempotencyKey: 'pg-exhaust-001',
      user: owner.user,
    });
    await dbA.execute(
      "UPDATE tasks SET status = 'running', retry_count = 2, max_retries = 2, lease_expires_at = now() - interval '5 seconds' WHERE id = ?",
      [exhTask.task.id],
    );
    const exhRec = await appB.ctx.engine.recoverExpiredLeases();
    assert.equal(exhRec.deadLettered, 1);
    assert.equal((await appA.ctx.engine.getTaskWithSteps(exhTask.task.id))?.status, 'failed');

    // PostgreSQL GIN tsvector memory search works
    const memHits = await appA.ctx.memory.list({ query: 'funding categories' });
    assert.ok(memHits.length >= 1);

    await dbA.close();
    await dbB.close();
  });

  it('11, 12, 13, 14, 15 & 16. enforces multi-instance idempotency, concurrent approvals, budgets, and shared kill switch', async () => {
    const dbA = new PostgresAdapter({ connectionString: PG_TEST_URL!, maxPoolSize: 6 });
    const dbB = new PostgresAdapter({ connectionString: PG_TEST_URL!, maxPoolSize: 6 });
    await resetSchema(dbA);
    await runPostgresMigrations(dbA.pool);
    await seedDatabase(dbA);

    const appA = createVantaApp(makePgConfig(PG_TEST_URL!, 'inst-A'), dbA, { startWorker: false });
    const appB = createVantaApp(makePgConfig(PG_TEST_URL!, 'inst-B'), dbB, { startWorker: false });
    const owner = await appA.ctx.auth.registerInitialOwner({
      email: 'multi@caravan.test',
      password: 'MultiStrongPassword123!',
      displayName: 'Multi Adult Owner',
      isAdultAuthorizer: true,
    });

    // Session created on Instance A is immediately valid on Instance B
    assert.equal((await appB.ctx.auth.getUserBySessionToken(owner.sessionToken))?.id, owner.user.id);

    // 11. Concurrent duplicate task submission
    const [subA, subB] = await Promise.all([
      appA.ctx.engine.submitCommand({
        command: 'Prepare a growth strategy for CARAVAN',
        mode: 'plan',
        priority: 'medium',
        workspaceId: 'caravan',
        idempotencyKey: 'pg-dup-001',
        user: owner.user,
      }),
      appB.ctx.engine.submitCommand({
        command: 'Prepare a growth strategy for CARAVAN',
        mode: 'plan',
        priority: 'medium',
        workspaceId: 'caravan',
        idempotencyKey: 'pg-dup-001',
        user: owner.user,
      }),
    ]);
    assert.equal(subA.task.id, subB.task.id);
    assert.equal([subA.duplicate, subB.duplicate].filter(Boolean).length, 1);

    // 12. Duplicate external message prevention across instances
    const [m1, m2] = await Promise.all([
      appA.ctx.engine.recordOutboundMessageIdempotent('pg-msg-1', 'email', 'partner@org.test'),
      appB.ctx.engine.recordOutboundMessageIdempotent('pg-msg-1', 'email', 'partner@org.test'),
    ]);
    assert.equal([m1, m2].filter(Boolean).length, 1);

    // 13 & 14. Concurrent budget approvals across instances cannot overshoot ₦25,000 limit
    const e1 = await appA.ctx.finance.proposeExpense(
      { lineItemId: 'line-meta_ads', category: 'meta_ads', vendor: 'Meta', description: 'Run 1', amountNgn: 18000 },
      owner.user.id,
    );
    const e2 = await appB.ctx.finance.proposeExpense(
      { lineItemId: 'line-meta_ads', category: 'meta_ads', vendor: 'Meta', description: 'Run 2', amountNgn: 18000 },
      owner.user.id,
    );
    const results = await Promise.allSettled([
      appA.ctx.engine.decideApproval({ approvalId: e1.approvalId!, decision: 'approved', reason: 'A', user: owner.user }),
      appB.ctx.engine.decideApproval({ approvalId: e2.approvalId!, decision: 'approved', reason: 'B', user: owner.user }),
    ]);
    const okCount = results.filter((r) => r.status === 'fulfilled').length;
    const failCount = results.filter((r) => r.status === 'rejected' && r.reason instanceof PolicyBlockError).length;
    assert.equal(okCount, 1);
    assert.equal(failCount, 1);

    // 15. Kill switch activated on Instance A stops Instance B immediately
    await appA.ctx.policy.activateKillSwitch(owner.user.id, 'Cross-instance halt');
    assert.equal((await appB.ctx.policy.getKillSwitchState()).active, true);
    const blockedOnB = await appB.ctx.engine.submitCommand({
      command: 'Prepare a growth strategy for CARAVAN',
      mode: 'execute',
      priority: 'medium',
      workspaceId: 'caravan',
      idempotencyKey: 'pg-ks-b',
      user: owner.user,
    });
    assert.equal(blockedOnB.task.status, 'blocked');

    // 16. Recovery with kill switch active cancels expired running task instead of re-queueing!
    const stuckTask = await dbA.execute(
      `INSERT INTO tasks (
         id, workspace_id, objective, description, priority, mode, assigned_agent_id,
         status, action_type, risk_tier, idempotency_key, planner_provider, classification,
         created_by, lease_expires_at, created_at, updated_at
       ) VALUES (?, 'caravan', 'Stuck task', 'desc', 'medium', 'execute', 'growth', 'running', 'report.generate', 'low', 'pg-stuck-ks', 'test', 'recommendation', ?, now() - interval '10 seconds', now(), now())`,
      [crypto.randomUUID(), owner.user.id],
    );
    assert.equal(stuckTask.changes, 1);
    const recWithKs = await appB.ctx.engine.recoverExpiredLeases();
    assert.equal(recWithKs.cancelledForKillSwitch, 1);

    await dbA.close();
    await dbB.close();
  });

  it('v0.3 PG parity: rotates keyring with advisory lock, rejects OAuth state replay, and runs health probes cleanly on Postgres', async () => {
    const db = new PostgresAdapter({ connectionString: PG_TEST_URL!, maxPoolSize: 4 });
    await resetSchema(db);
    await runPostgresMigrations(db.pool);
    await seedDatabase(db);

    const k1 = crypto.randomBytes(32);
    const k2 = crypto.randomBytes(32);
    const cfg1 = makePgConfig(PG_TEST_URL!, 'pg-v03-1');
    cfg1.masterKey = k1;
    cfg1.keyring = new Keyring({ activeKeyId: 'k1', keys: { k1 } });
    cfg1.oauthClients = {
      googleClientId: 'mock-g-id',
      googleClientSecret: 'mock-g-secret',
      metaAppId: null,
      metaAppSecret: null,
      githubClientId: null,
      githubClientSecret: null,
    };

    const app1 = createVantaApp(cfg1, db, { startWorker: false });
    const owner = await app1.ctx.auth.registerInitialOwner({
      email: 'v03pg@caravan.test',
      password: 'PgStrongPassword123!',
      displayName: 'PG v03 Owner',
      isAdultAuthorizer: true,
    });

    await app1.ctx.vault.storeCredentials('github', { token: 'pg-gh-secret-1' }, ['read:user'], owner.user.id);

    // Health probe runner SQL (including CASE WHEN & health_probe_history) on real Postgres
    const probeOk = await app1.ctx.healthProbes.runDueProbes(async () => ({
      ok: true,
      httpStatus: 200,
      latencyMs: 31,
    }));
    assert.equal(probeOk.lockAcquired, true);
    assert.equal(probeOk.outcomes[0]?.status, 'healthy');

    // Verify health_probe_history row persisted on PG
    const hist = await db.query<{ status: string }>('SELECT status FROM health_probe_history WHERE integration_id = ?', [
      'github',
    ]);
    assert.equal(hist.length, 1);
    assert.equal(hist[0]?.status, 'healthy');

    // Key rotation k1 -> k2 on real Postgres
    const cfg2 = { ...cfg1, keyring: new Keyring({ activeKeyId: 'k2', keys: { k1, k2 } }) };
    const app2 = createVantaApp(cfg2, db, { startWorker: false });
    const rot = await app2.ctx.vault.rotateEncryptionKeys(owner.user.id);
    assert.equal(rot.lockAcquired, true);
    assert.equal(rot.rotated, 1);
    assert.equal(rot.failed, 0);
    assert.equal((await app2.ctx.vault.canRetireKey('k1')).canRetire, true);

    const ghDec = await app2.ctx.vault.decryptForSystemLifecycle('github');
    assert.equal(ghDec?.credentials.token, 'pg-gh-secret-1');
    assert.equal(ghDec?.keyVersion, 'k2');

    // OAuth state atomic single-use + replay rejection on real Postgres
    const begun = await app2.ctx.oauth.beginAuthorization({
      integrationId: 'gmail',
      userId: owner.user.id,
      redirectUri: 'https://vanta.example.test/cb',
    });
    const prevFetch = globalThis.fetch;
    try {
      globalThis.fetch = async () =>
        new Response(JSON.stringify({ access_token: 'pg-acc', refresh_token: 'pg-ref', expires_in: 3600 }), {
          status: 200,
        });
      const connected = await app2.ctx.oauth.handleCallback({
        integrationId: 'gmail',
        code: 'code-1',
        state: begun.state,
        userId: owner.user.id,
      });
      assert.equal(connected.authenticated, true);
      await assert.rejects(
        () =>
          app2.ctx.oauth.handleCallback({
            integrationId: 'gmail',
            code: 'code-1',
            state: begun.state,
            userId: owner.user.id,
          }),
        /replay rejected/,
      );
    } finally {
      globalThis.fetch = prevFetch;
    }

    await db.close();
  });

  it('v0.4 PG diagnostics: reports latency, pool stats, schema compatibility, backup posture, and detects migration checksum drift', async () => {
    const { collectDatabaseDiagnostics } = await import('../src/server/db/diagnostics.js');
    const db = new PostgresAdapter({ connectionString: PG_TEST_URL!, maxPoolSize: 4 });
    await resetSchema(db);
    await runPostgresMigrations(db.pool);
    await seedDatabase(db);

    const cfg = makePgConfig(PG_TEST_URL!, 'pg-v04-diag');
    const { ctx } = createVantaApp(cfg, db, { startWorker: false });

    const diag = await collectDatabaseDiagnostics(db, cfg, ctx.policy, {
      workerId: ctx.engine.workerId,
      leaseDurationMs: ctx.engine.leaseDurationMs,
      heartbeatIntervalMs: ctx.engine.heartbeatIntervalMs,
    });
    assert.equal(diag.healthy, true);
    assert.equal(diag.dialect, 'postgres');
    assert.equal(diag.migrations.schemaCompatible, true);
    assert.equal(diag.migrations.applied.length, 5);
    assert.equal(diag.migrations.pending.length, 0);
    assert.equal(diag.migrations.checksumDrifts.length, 0);
    assert.equal(diag.backup.configured, false);
    assert.ok(typeof diag.latencyMs === 'number' && diag.latencyMs >= 0);

    // Simulate migration checksum drift on disk vs DB history
    await db.execute(
      `UPDATE schema_migrations SET checksum = 'tampered-checksum-value' WHERE id = '0004_v04_readiness_observability'`,
    );
    const driftDiag = await collectDatabaseDiagnostics(db, cfg, ctx.policy, {
      workerId: ctx.engine.workerId,
      leaseDurationMs: ctx.engine.leaseDurationMs,
      heartbeatIntervalMs: ctx.engine.heartbeatIntervalMs,
    });
    assert.equal(driftDiag.migrations.schemaCompatible, false);
    assert.ok(driftDiag.migrations.checksumDrifts.includes('0004_v04_readiness_observability'));

    await db.close();
  });

  it('v0.7 PG scheduler: enforces single dispatch across two concurrent instances, unique run slots, and heartbeat upserts', async () => {
    const db1 = new PostgresAdapter({ connectionString: PG_TEST_URL!, maxPoolSize: 6 });
    const db2 = new PostgresAdapter({ connectionString: PG_TEST_URL!, maxPoolSize: 6 });
    await resetSchema(db1);
    await runPostgresMigrations(db1.pool);
    await seedDatabase(db1);

    const cfg1 = makePgConfig(PG_TEST_URL!, 'pg-sched-w1', 6);
    const cfg2 = makePgConfig(PG_TEST_URL!, 'pg-sched-w2', 6);
    const schedCfg = {
      schedulerEnabled: true,
      workerEnabled: true,
      maxConcurrency: 2,
      pollIntervalMs: 60_000,
      heartbeatIntervalMs: 500,
      leaseDurationMs: 2_000,
      shutdownTimeoutMs: 2_000,
      maxExecutionMs: 5_000,
      defaultMaxRetries: 1,
      defaultMisfirePolicy: 'skip_to_next' as const,
      misfireGraceMs: 5_000,
    };

    const app1 = createVantaApp(cfg1, db1, { startWorker: false, schedulerConfig: schedCfg });
    const app2 = createVantaApp(cfg2, db2, { startWorker: false, schedulerConfig: schedCfg });
    const { user } = await app1.ctx.auth.registerInitialOwner({
      email: 'sched-owner@vanta.local',
      password: 'StrongPassword!123',
      displayName: 'Scheduler Owner',
      isAdultAuthorizer: true,
    });

    const { job } = await app1.ctx.scheduler.createJob({
      name: 'PG Concurrent Brief',
      command: 'Prepare CARAVAN operational brief',
      mode: 'plan',
      scheduleType: 'once',
      runAt: new Date(Date.now() - 1000).toISOString(),
      createdBy: user.id,
    });

    const [d1, d2] = await Promise.all([
      app1.ctx.scheduler.dispatchDueJobs('pg-sched-w1', 5),
      app2.ctx.scheduler.dispatchDueJobs('pg-sched-w2', 5),
    ]);
    assert.equal(d1.dispatched + d2.dispatched, 1, 'Exactly one instance must dispatch the due slot');

    const runs = await app1.ctx.scheduler.listRuns(job.id);
    assert.equal(runs.length, 1);

    // Direct duplicate slot insert must fail due to UNIQUE(job_id, scheduled_for)
    await assert.rejects(() =>
      db1.execute(
        `INSERT INTO scheduled_job_runs (id, job_id, correlation_id, worker_id, scheduled_for, status, attempt, created_at)
         VALUES ('dup-run-id', ?, 'dup-corr', 'pg-sched-w2', ?, 'claimed', 1, now())`,
        [job.id, runs[0]!.scheduledFor],
      ),
    );

    // Worker heartbeats upsert cleanly across PostgreSQL instances
    await app1.ctx.workerRuntime.start();
    await app2.ctx.workerRuntime.start();
    const hbs = await app1.ctx.workerRuntime.listWorkerHeartbeats();
    assert.ok(hbs.some((h) => h.workerId === 'pg-sched-w1'));
    assert.ok(hbs.some((h) => h.workerId === 'pg-sched-w2'));

    await app1.ctx.workerRuntime.shutdown();
    await app2.ctx.workerRuntime.shutdown();
    await db1.close();
    await db2.close();
  });
});
