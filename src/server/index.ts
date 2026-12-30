import { serve } from '@hono/node-server';
import { loadConfig } from './config.js';
import { createDatabaseFromConfig } from './db/factory.js';
import { seedDatabase } from './db/seed.js';
import { createVantaApp } from './app.js';
import { logEvent } from './logger.js';

async function main() {
  const config = loadConfig();
  const db = await createDatabaseFromConfig(config);
  await seedDatabase(db);

  const { app, ctx } = createVantaApp(config, db, { startWorker: false });

  // Restore durable encrypted credentials, provider verifications, and settings BEFORE hydrating AI keys!
  if (ctx.firestoreStore?.isEnabled()) {
    await ctx.firestoreStore.hydrateAll({ ensureOpenPreviewUser: ctx.ensureOpenPreviewUser });
  }
  await ctx.aiRouter.hydrateVaultKeys(ctx.vault);
  await ctx.aiRouter.hydrateVerificationState();
  const recovery = await ctx.engine.recoverExpiredLeases();
  logEvent('info', 'autonomy.startup_recovery', { ...recovery, workerId: ctx.engine.workerId });

  try {
    const { collectDatabaseDiagnostics } = await import('./db/diagnostics.js');
    const { fetchCiStatus } = await import('./integrations/ciStatus.js');
    const { buildStartupReadinessReport } = await import('./staging.js');
    const dbDiag = await collectDatabaseDiagnostics(db, config, ctx.policy, {
      workerId: ctx.engine.workerId,
      leaseDurationMs: ctx.engine.leaseDurationMs,
      heartbeatIntervalMs: ctx.engine.heartbeatIntervalMs,
    });
    const ci = await fetchCiStatus({
      githubRepo: config.ciConfig?.githubRepo ?? null,
      githubToken: config.ciConfig?.githubToken ?? null,
    });
    const report = buildStartupReadinessReport({
      environment: config.vantaEnv ?? (config.isProd ? 'production' : 'development'),
      config,
      dbDiagnostics: dbDiag,
      aiProviders: ctx.aiRouter.listProviderStatuses(),
      integrations: await ctx.vault.list(),
      ciStatus: ci,
    });
    logEvent('info', 'vanta.startup_readiness', {
      environment: report.environment,
      stagingReady: report.stagingReady,
      summary: report.summary,
    });
  } catch (err) {
    logEvent('warn', 'vanta.startup_readiness_failed', { error: (err as Error).message });
  }

  await ctx.workerRuntime.start();

  if (
    (await ctx.auth.userCount()) === 0 &&
    process.env.VANTA_BOOTSTRAP_EMAIL &&
    process.env.VANTA_BOOTSTRAP_PASSWORD
  ) {
    try {
      await ctx.auth.registerInitialOwner({
        email: process.env.VANTA_BOOTSTRAP_EMAIL,
        password: process.env.VANTA_BOOTSTRAP_PASSWORD,
        displayName: process.env.VANTA_BOOTSTRAP_NAME || 'VANTA Owner',
        isAdultAuthorizer: process.env.VANTA_BOOTSTRAP_ADULT_AUTHORIZER === 'true',
      });
      logEvent('info', 'auth.bootstrap_owner_created', { email: process.env.VANTA_BOOTSTRAP_EMAIL });
    } catch (err) {
      logEvent('warn', 'auth.bootstrap_skipped', { reason: (err as Error).message });
    }
  }

  if (config.masterKeyIsEphemeral) {
    logEvent('warn', 'security.ephemeral_master_key', {
      message: 'VANTA_MASTER_KEY is not set. Using a local generated dev key stored under data/.dev-master.key.',
    });
  }

  const server = serve({ fetch: app.fetch, port: config.port }, (info) => {
    logEvent('info', 'vanta.server_started', {
      url: `http://localhost:${info.port}`,
      dbDialect: db.dialect,
      dbPath: db.dialect === 'sqlite' ? config.dbPath : '[postgresql]',
      workerId: ctx.engine.workerId,
      schedulerEnabled: ctx.schedulerConfig.schedulerEnabled,
      workerEnabled: ctx.schedulerConfig.workerEnabled,
      maxConcurrency: ctx.schedulerConfig.maxConcurrency,
    });
  });

  const shutdown = async () => {
    logEvent('info', 'vanta.shutdown_initiated');
    await ctx.workerRuntime.shutdown();
    server.close(async () => {
      try {
        await db.close();
      } finally {
        process.exit(0);
      }
    });
  };

  process.on('SIGTERM', () => void shutdown());
  process.on('SIGINT', () => void shutdown());
}

main().catch((err) => {
  logEvent('error', 'vanta.startup_failed', { error: (err as Error).message });
  process.exit(1);
});
