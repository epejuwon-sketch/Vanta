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

  // Run startup lease recovery and hydrate AI verification state BEFORE launching worker ticks!
  await ctx.aiRouter.hydrateVerificationState();
  const recovery = await ctx.engine.recoverExpiredLeases();
  logEvent('info', 'autonomy.startup_recovery', { ...recovery, workerId: ctx.engine.workerId });

  ctx.engine.startWorker(2500);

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
    });
  });

  const shutdown = async () => {
    logEvent('info', 'vanta.shutdown_initiated');
    ctx.engine.stopWorker();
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
