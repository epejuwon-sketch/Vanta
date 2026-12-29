import { serve } from '@hono/node-server';
import { loadConfig } from './config.js';
import { VantaDatabase } from './db/database.js';
import { seedDatabase } from './db/seed.js';
import { createVantaApp } from './app.js';
import { logEvent } from './logger.js';

const config = loadConfig();
const db = new VantaDatabase(config.dbPath);
seedDatabase(db);

const { app, ctx } = createVantaApp(config, db, { startWorker: true });

// Optional env-driven bootstrap owner ONLY when users table is empty
if (
  ctx.auth.userCount() === 0 &&
  process.env.VANTA_BOOTSTRAP_EMAIL &&
  process.env.VANTA_BOOTSTRAP_PASSWORD
) {
  try {
    ctx.auth.registerInitialOwner({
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

const server = serve(
  {
    fetch: app.fetch,
    port: config.port,
  },
  (info) => {
    logEvent('info', 'vanta.server_started', {
      url: `http://localhost:${info.port}`,
      dbPath: config.dbPath,
      postgresConfigured: config.postgresConfigured,
    });
  },
);

const shutdown = () => {
  logEvent('info', 'vanta.shutdown_initiated');
  ctx.engine.stopWorker();
  db.close();
  server.close(() => process.exit(0));
};

process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);
