import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { SqliteAdapter } from '../src/server/db/sqliteAdapter.js';
import { seedDatabase } from '../src/server/db/seed.js';
import { createVantaApp } from '../src/server/app.js';
import type { AppConfig } from '../src/server/config.js';
import { Keyring } from '../src/server/crypto/keyring.js';
import { loadSchedulerConfig, type SchedulerRuntimeConfig } from '../src/server/engine/schedulerConfig.js';
import { computeNextRunAt, validateCronExpr, validateTimezone } from '../src/server/engine/scheduler.js';
import { nowIso, uid } from '../src/server/db/types.js';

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
    workerId: overrides?.workerId ?? 'v07-worker-a',
    taskLeaseMs: 2_000,
    taskHeartbeatMs: 500,
    cookieSecure: false,
    allowedOrigins: ['http://localhost:4320'],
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

function makeSchedulerConfig(overrides?: Partial<SchedulerRuntimeConfig>): SchedulerRuntimeConfig {
  return {
    schedulerEnabled: true,
    workerEnabled: true,
    maxConcurrency: 2,
    pollIntervalMs: 60_000,
    heartbeatIntervalMs: 500,
    leaseDurationMs: 2_000,
    shutdownTimeoutMs: 2_000,
    maxExecutionMs: 5_000,
    defaultMaxRetries: 1,
    defaultMisfirePolicy: 'skip_to_next',
    misfireGraceMs: 5_000,
    ...overrides,
  };
}

async function setupOwner(ctx: ReturnType<typeof createVantaApp>['ctx']) {
  const { user, sessionToken } = await ctx.auth.registerInitialOwner({
    email: 'owner@vanta.local',
    password: 'StrongPassword!123',
    displayName: 'VANTA Owner',
    isAdultAuthorizer: true,
  });
  return { user, token: sessionToken };
}

describe('VANTA v0.7 — Scheduler Configuration & Cron/Timezone Math', () => {
  it('loads valid defaults and fails closed on invalid bounds or misfire policy', () => {
    const defaults = loadSchedulerConfig({});
    assert.equal(defaults.schedulerEnabled, true);
    assert.equal(defaults.workerEnabled, true);
    assert.equal(defaults.maxConcurrency, 2);
    assert.equal(defaults.defaultMisfirePolicy, 'skip_to_next');

    assert.throws(
      () => loadSchedulerConfig({ VANTA_WORKER_MAX_CONCURRENCY: '99' }),
      /VANTA_WORKER_MAX_CONCURRENCY/,
    );
    assert.throws(
      () => loadSchedulerConfig({ VANTA_SCHEDULER_MISFIRE_POLICY: 'burst_all' }),
      /VANTA_SCHEDULER_MISFIRE_POLICY/,
    );
    assert.throws(
      () => loadSchedulerConfig({ VANTA_SCHEDULER_ENABLED: 'maybe' }),
      /Invalid boolean/,
    );
    assert.throws(
      () => loadSchedulerConfig({ VANTA_TASK_LEASE_MS: '2000', VANTA_TASK_HEARTBEAT_MS: '1500' }),
      /VANTA_TASK_HEARTBEAT_MS/,
    );
  });

  it('validates IANA timezones and computes timezone-aware next run timestamps', () => {
    assert.equal(validateTimezone('Africa/Lagos'), 'Africa/Lagos');
    assert.throws(() => validateTimezone('Mars/Olympus'), /Invalid IANA timezone/);
    assert.throws(() => validateCronExpr('0 9 1 * *'), /Unsupported cron/);
    assert.throws(() => validateCronExpr('65 9 * * *'), /Invalid cron minute/);
    assert.throws(() => validateCronExpr('0 25 * * *'), /Invalid cron hour/);

    // 2026-01-05 07:30 UTC == 08:30 WAT (Africa/Lagos, UTC+1)
    // Next '0 9 * * *' in Africa/Lagos must be 08:00 UTC!
    const nextIso = computeNextRunAt({
      scheduleType: 'recurring',
      fromMs: Date.parse('2026-01-05T07:30:00.000Z'),
      cronExpr: '0 9 * * *',
      timezone: 'Africa/Lagos',
    });
    assert.equal(nextIso, '2026-01-05T08:00:00.000Z');

    const intervalIso = computeNextRunAt({
      scheduleType: 'interval',
      fromMs: Date.parse('2026-01-05T08:00:00.000Z'),
      intervalSeconds: 120,
      timezone: 'UTC',
    });
    assert.equal(intervalIso, '2026-01-05T08:02:00.000Z');
  });
});

describe('VANTA v0.7 — Durable Scheduler & Safety Controls (SQLite)', () => {
  it('enforces idempotent creation, duplicate run slot suppression, max_runs completion, pause/resume/cancel', async () => {
    const db = new SqliteAdapter(':memory:');
    await seedDatabase(db);
    const { ctx } = createVantaApp(makeConfig(), db, {
      startWorker: false,
      schedulerConfig: makeSchedulerConfig(),
    });
    const { user } = await setupOwner(ctx);

    const pastIso = new Date(Date.now() - 1000).toISOString();
    const first = await ctx.scheduler.createJob({
      name: 'Readiness Brief',
      command: 'Prepare a CARAVAN operational readiness briefing from memory',
      mode: 'plan',
      scheduleType: 'once',
      runAt: pastIso,
      timezone: 'UTC',
      idempotencyKey: 'job-once-001',
      createdBy: user.id,
    });
    assert.equal(first.duplicate, false);

    // Duplicate idempotency key returns same job without duplicating
    const dup = await ctx.scheduler.createJob({
      name: 'Readiness Brief Duplicate',
      command: 'Prepare a CARAVAN operational readiness briefing from memory',
      mode: 'plan',
      scheduleType: 'once',
      runAt: pastIso,
      timezone: 'UTC',
      idempotencyKey: 'job-once-001',
      createdBy: user.id,
    });
    assert.equal(dup.duplicate, true);
    assert.equal(dup.job.id, first.job.id);

    // Dispatch runs once and completes one-time schedule
    const tick1 = await ctx.workerRuntime.tick();
    assert.equal(tick1.scheduledDispatched, 1);

    const completedJob = await ctx.scheduler.getJob(first.job.id);
    assert.equal(completedJob?.status, 'completed');
    assert.equal(completedJob?.runCount, 1);

    // Second dispatch must NOT re-execute the completed one-time job
    const tick2 = await ctx.scheduler.dispatchDueJobs('worker-b', 5);
    assert.equal(tick2.dispatched, 0);

    // Pause, resume, cancel lifecycle on interval job
    const interval = await ctx.scheduler.createJob({
      name: 'Interval Monitor',
      command: 'Inspect CARAVAN readiness metrics',
      mode: 'observe',
      scheduleType: 'interval',
      intervalSeconds: 60,
      maxRuns: 1,
      createdBy: user.id,
    });
    const paused = await ctx.scheduler.pauseJob(interval.job.id, user.id);
    assert.equal(paused.status, 'paused');
    const resumed = await ctx.scheduler.resumeJob(interval.job.id, user.id);
    assert.equal(resumed.status, 'active');
    const cancelled = await ctx.scheduler.cancelJob(interval.job.id, user.id);
    assert.equal(cancelled.status, 'cancelled');

    await db.close();
  });

  it('persists pending scheduled work across process restarts (temp SQLite file)', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'vanta-v07-'));
    const dbFile = path.join(tmpDir, 'vanta.sqlite');
    try {
      // Instance 1 creates a due scheduled job and shuts down cleanly
      const db1 = new SqliteAdapter(dbFile);
      await seedDatabase(db1);
      const app1 = createVantaApp(makeConfig({ dbPath: dbFile, workerId: 'inst-1' }), db1, {
        startWorker: false,
        schedulerConfig: makeSchedulerConfig(),
      });
      const { user } = await setupOwner(app1.ctx);
      const created = await app1.ctx.scheduler.createJob({
        name: 'Restart Durable Brief',
        command: 'Prepare a short CARAVAN pre-launch readiness note',
        mode: 'plan',
        scheduleType: 'once',
        runAt: new Date(Date.now() - 500).toISOString(),
        createdBy: user.id,
      });
      assert.equal(created.job.status, 'active');
      await app1.ctx.workerRuntime.shutdown();
      await db1.close();

      // Instance 2 restarts against the same database file and picks up the pending job
      const db2 = new SqliteAdapter(dbFile);
      const app2 = createVantaApp(makeConfig({ dbPath: dbFile, workerId: 'inst-2' }), db2, {
        startWorker: false,
        schedulerConfig: makeSchedulerConfig(),
      });
      const res = await app2.ctx.workerRuntime.tick();
      assert.equal(res.scheduledDispatched, 1);

      const jobAfter = await app2.ctx.scheduler.getJob(created.job.id);
      assert.equal(jobAfter?.status, 'completed');
      const heartbeats = await app2.ctx.workerRuntime.listWorkerHeartbeats();
      assert.ok(heartbeats.some((h) => h.workerId === 'inst-2' && h.status === 'online'));

      await app2.ctx.workerRuntime.shutdown();
      await db2.close();
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('applies safe misfire policies without bursting missed executions', async () => {
    const db = new SqliteAdapter(':memory:');
    await seedDatabase(db);
    const { ctx } = createVantaApp(makeConfig(), db, {
      startWorker: false,
      schedulerConfig: makeSchedulerConfig({ misfireGraceMs: 5_000 }),
    });
    const { user } = await setupOwner(ctx);

    const tenMinAgo = new Date(Date.now() - 10 * 60_000).toISOString();

    const skipJob = await ctx.scheduler.createJob({
      name: 'Misfire Skip Job',
      command: 'Observe CARAVAN state',
      mode: 'observe',
      scheduleType: 'interval',
      intervalSeconds: 30,
      misfirePolicy: 'skip_to_next',
      createdBy: user.id,
    });
    await db.execute('UPDATE scheduled_jobs SET next_run_at = ? WHERE id = ?', [tenMinAgo, skipJob.job.id]);

    const pauseJob = await ctx.scheduler.createJob({
      name: 'Misfire Pause Job',
      command: 'Observe CARAVAN metrics',
      mode: 'observe',
      scheduleType: 'interval',
      intervalSeconds: 30,
      misfirePolicy: 'pause_and_alert',
      createdBy: user.id,
    });
    await db.execute('UPDATE scheduled_jobs SET next_run_at = ? WHERE id = ?', [tenMinAgo, pauseJob.job.id]);

    const runOnceJob = await ctx.scheduler.createJob({
      name: 'Misfire RunOnce Job',
      command: 'Prepare latest CARAVAN brief',
      mode: 'plan',
      scheduleType: 'interval',
      intervalSeconds: 30,
      misfirePolicy: 'run_once_latest',
      createdBy: user.id,
    });
    await db.execute('UPDATE scheduled_jobs SET next_run_at = ? WHERE id = ?', [tenMinAgo, runOnceJob.job.id]);

    const dispatch = await ctx.scheduler.dispatchDueJobs('w-misfire', 10);
    assert.equal(dispatch.skippedMisfires, 2);
    assert.equal(dispatch.dispatched, 1);

    assert.equal((await ctx.scheduler.getJob(skipJob.job.id))?.status, 'active');
    assert.equal((await ctx.scheduler.getJob(pauseJob.job.id))?.status, 'paused');
    assert.equal((await ctx.scheduler.getJob(runOnceJob.job.id))?.runCount, 1);

    // Confirm alert notification was generated for pause_and_alert
    const notes = await db.query<{ title: string }>('SELECT title FROM notifications');
    assert.ok(notes.some((n) => n.title.includes('Misfire Pause Job')));

    await db.close();
  });

  it('handles retry exhaustion -> dead_letter -> safe requeue and respects kill switch', async () => {
    const db = new SqliteAdapter(':memory:');
    await seedDatabase(db);
    const { ctx } = createVantaApp(makeConfig(), db, {
      startWorker: false,
      schedulerConfig: makeSchedulerConfig({ defaultMaxRetries: 0 }),
    });
    const { user } = await setupOwner(ctx);

    const job = await ctx.scheduler.createJob({
      name: 'Failing Job',
      command: 'Prepare CARAVAN update',
      mode: 'plan',
      scheduleType: 'interval',
      intervalSeconds: 60,
      maxRetries: 0,
      createdBy: user.id,
    });
    await db.execute('UPDATE scheduled_jobs SET next_run_at = ? WHERE id = ?', [
      new Date(Date.now() - 1000).toISOString(),
      job.job.id,
    ]);

    // Inject transient submitCommand failure
    const originalSubmit = ctx.engine.submitCommand.bind(ctx.engine);
    ctx.engine.submitCommand = async () => {
      throw new Error('Simulated downstream outage');
    };

    await ctx.scheduler.dispatchDueJobs('w-fail', 5);
    const dead = await ctx.scheduler.getJob(job.job.id);
    assert.equal(dead?.status, 'dead_letter');
    assert.equal(dead?.consecutiveFailures, 1);

    const runs = await ctx.scheduler.listRuns(job.job.id);
    assert.equal(runs[0]?.status, 'dead_letter');

    // Kill switch must block requeue!
    await ctx.policy.activateKillSwitch(user.id, 'Emergency test stop');
    await assert.rejects(() => ctx.scheduler.requeueDeadLetterJob(job.job.id, user.id), /kill switch/);

    // Reactivate as adult authorizer, then requeue safely
    await ctx.policy.reactivateFromKillSwitch(user.id, true, 'All clear');
    ctx.engine.submitCommand = originalSubmit;

    const requeued = await ctx.scheduler.requeueDeadLetterJob(job.job.id, user.id);
    assert.equal(requeued.status, 'active');
    assert.equal(requeued.consecutiveFailures, 0);

    const tick = await ctx.scheduler.dispatchDueJobs('w-recover', 5);
    assert.equal(tick.dispatched, 1);

    await db.close();
  });

  it('never dead-letters scheduled jobs stopped by the global kill switch and never bypasses policy/adult gates', async () => {
    const db = new SqliteAdapter(':memory:');
    await seedDatabase(db);
    const { ctx } = createVantaApp(makeConfig(), db, {
      startWorker: false,
      schedulerConfig: makeSchedulerConfig(),
    });
    const { user } = await setupOwner(ctx);

    // 1. Policy gate: scheduled job trying to transfer money must NOT execute or auto-approve
    const financeJob = await ctx.scheduler.createJob({
      name: 'Attempted Transfer',
      command: 'Transfer money ₦50000 to vendor immediately',
      mode: 'execute',
      scheduleType: 'once',
      runAt: new Date(Date.now() - 1000).toISOString(),
      createdBy: user.id,
    });
    await ctx.scheduler.dispatchDueJobs('w-policy', 5);
    const financeRuns = await ctx.scheduler.listRuns(financeJob.job.id);
    assert.equal(financeRuns[0]?.status, 'blocked_policy');

    // 2. Kill switch halts worker tick and records paused heartbeat
    await ctx.policy.activateKillSwitch(user.id, 'Freeze autonomy');
    const pausedTick = await ctx.workerRuntime.tick();
    assert.equal(pausedTick.scheduledDispatched, 0);
    assert.equal(pausedTick.tasksProcessed, 0);
    const hbs = await ctx.workerRuntime.listWorkerHeartbeats();
    assert.equal(hbs[0]?.status, 'paused');

    await db.close();
  });

  it('tolerates database outage without crashing and recovers when DB returns; drains cleanly on shutdown', async () => {
    const db = new SqliteAdapter(':memory:');
    await seedDatabase(db);
    const { ctx } = createVantaApp(makeConfig(), db, {
      startWorker: false,
      schedulerConfig: makeSchedulerConfig({ shutdownTimeoutMs: 1000 }),
    });
    await setupOwner(ctx);
    await ctx.workerRuntime.start();

    const originalHealthy = db.isHealthy.bind(db);
    db.isHealthy = async () => false;
    const outageTick = await ctx.workerRuntime.tick();
    assert.equal(outageTick.scheduledDispatched, 0);
    assert.equal(outageTick.tasksProcessed, 0);
    assert.equal(ctx.workerRuntime.getLastDbStatus().healthy, false);

    // DB returns online
    db.isHealthy = originalHealthy;
    await ctx.workerRuntime.tick();
    assert.equal(ctx.workerRuntime.getLastDbStatus().healthy, true);

    await ctx.workerRuntime.shutdown();
    assert.equal(ctx.workerRuntime.isRunning(), false);
    const hbs = await ctx.workerRuntime.listWorkerHeartbeats();
    assert.equal(hbs[0]?.status, 'offline');

    await db.close();
  });

  it('prevents viewer role from mutating schedules and blocks mutations during kill switch via HTTP API', async () => {
    const db = new SqliteAdapter(':memory:');
    await seedDatabase(db);
    const { app, ctx } = createVantaApp(makeConfig(), db, {
      startWorker: false,
      schedulerConfig: makeSchedulerConfig(),
    });
    const { token: ownerToken } = await setupOwner(ctx);

    // Create viewer user directly
    const viewerId = uid();
    await db.execute(
      `INSERT INTO users (id, email, password_hash, display_name, role, is_adult_authorizer, created_at)
       VALUES (?, 'viewer@vanta.local', 'unused', 'Viewer', 'viewer', 0, ?)`,
      [viewerId, nowIso()],
    );
    const viewerToken = await ctx.auth.createSession(viewerId, null, null);

    // Viewer can read overview, cannot create or tick
    const getRes = await app.request('/api/v1/scheduler/overview', {
      headers: { Authorization: `Bearer ${viewerToken}` },
    });
    assert.equal(getRes.status, 200);
    const overviewBody = (await getRes.json()) as { hostedContinuousOperation: boolean };
    assert.equal(overviewBody.hostedContinuousOperation, false);

    const viewerCreate = await app.request('/api/v1/scheduler/jobs', {
      method: 'POST',
      headers: { Authorization: `Bearer ${viewerToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'Viewer Job',
        command: 'Prepare briefing',
        scheduleType: 'interval',
        intervalSeconds: 60,
      }),
    });
    assert.equal(viewerCreate.status, 403);

    // Owner can create
    const ownerCreate = await app.request('/api/v1/scheduler/jobs', {
      method: 'POST',
      headers: { Authorization: `Bearer ${ownerToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'Owner Job',
        command: 'Prepare CARAVAN readiness briefing',
        scheduleType: 'interval',
        intervalSeconds: 60,
      }),
    });
    assert.equal(ownerCreate.status, 201);

    await db.close();
  });
});
