import { describe, it, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { SqliteAdapter } from '../src/server/db/sqliteAdapter.js';
import { seedDatabase } from '../src/server/db/seed.js';
import { createVantaApp } from '../src/server/app.js';
import type { AppConfig } from '../src/server/config.js';
import { Keyring } from '../src/server/crypto/keyring.js';

const originalFetch = globalThis.fetch;

afterEach(() => {
  globalThis.fetch = originalFetch;
});

function makeConfig(overrides?: Partial<AppConfig>): AppConfig {
  const masterKey = overrides?.masterKey ?? crypto.randomBytes(32);
  return {
    port: 0,
    nodeEnv: 'test',
    vantaEnv: 'development',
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
    workerId: 'v12-quick-connect-worker',
    taskLeaseMs: 10_000,
    taskHeartbeatMs: 3_000,
    cookieSecure: false,
    allowedOrigins: ['http://localhost:5173'],
    masterKey,
    masterKeyIsEphemeral: false,
    keyring: overrides?.keyring ?? Keyring.fromSingleKey(masterKey, 'k1'),
    sessionTtlHours: 24,
    aiKeys: { gemini: null, openai: null, anthropic: null },
    defaultModels: {
      gemini: 'gemini-3.5-flash-lite',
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
    openPreview: true,
    ciConfig: { githubRepo: null, githubToken: null },
    ...overrides,
  };
}

describe('VANTA Integrations Quick Connect & Google OAuth Bundle', () => {
  it('auto-detects pasted keys by prefix and encrypts them without echoing secrets back', async () => {
    const db = new SqliteAdapter(':memory:');
    await seedDatabase(db);
    const { app } = createVantaApp(makeConfig({ openPreview: true }), db, { startWorker: false });

    const fakeGithub = ['ghp', '1234567890abcdefghijklmnopqrst'].join('_');
    const ghRes = await app.request('/api/v1/integrations/quick-connect', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ secret: fakeGithub, targetId: 'auto' }),
    });
    assert.equal(ghRes.status, 200);
    const ghText = await ghRes.text();
    assert.ok(!ghText.includes(fakeGithub), 'Secret must never be echoed in response');
    const ghJson = JSON.parse(ghText) as { targetId: string; kind: string };
    assert.equal(ghJson.targetId, 'github');
    assert.equal(ghJson.kind, 'integration');

    const fakeSupa = ['sbp', '1234567890abcdefghijklmnop'].join('_');
    const supaRes = await app.request('/api/v1/integrations/quick-connect', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ secret: fakeSupa, targetId: 'auto' }),
    });
    assert.equal(supaRes.status, 200);
    assert.equal(((await supaRes.json()) as { targetId: string }).targetId, 'supabase');

    const unknownRes = await app.request('/api/v1/integrations/quick-connect', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ secret: 'generic-token-value-12345', targetId: 'auto' }),
    });
    assert.equal(unknownRes.status, 400);
  });

  it('builds a single PKCE Google bundle OAuth URL covering gmail, google_calendar, and google_ads', async () => {
    const db = new SqliteAdapter(':memory:');
    await seedDatabase(db);
    const { app } = createVantaApp(
      makeConfig({
        openPreview: true,
        oauthClients: {
          googleClientId: 'google-client-id-123',
          googleClientSecret: 'google-client-secret-123',
          metaAppId: null,
          metaAppSecret: null,
          githubClientId: null,
          githubClientSecret: null,
        },
      }),
      db,
      { startWorker: false },
    );

    const statusRes = await app.request('/api/v1/integrations/quick-connect/status');
    assert.equal(statusRes.status, 200);
    const status = (await statusRes.json()) as {
      googleBundleConfigured: boolean;
      googleServices: string[];
      githubConfigured: boolean;
    };
    assert.equal(status.googleBundleConfigured, true);
    assert.equal(status.githubConfigured, false);
    assert.deepEqual(status.googleServices, ['gmail', 'google_calendar', 'google_ads']);

    const beginRes = await app.request('/api/v1/integrations/oauth/google-bundle/begin', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ redirectUri: 'https://vanta-caravan.cloud.run/integrations/oauth/callback' }),
    });
    assert.equal(beginRes.status, 200);
    const begin = (await beginRes.json()) as { authorizationUrl: string; services: string[]; scopes: string[] };
    assert.ok(begin.authorizationUrl.startsWith('https://accounts.google.com/o/oauth2/v2/auth'));
    assert.ok(begin.scopes.some((s) => s.includes('gmail.readonly')));
    assert.ok(begin.scopes.some((s) => s.includes('calendar.readonly')));
    assert.ok(begin.scopes.some((s) => s.includes('adwords')));
    assert.deepEqual(begin.services, ['gmail', 'google_calendar', 'google_ads']);

    // Ensure a single-Gmail OAuth state cannot be exchanged through the bundle callback
    const gmailOnlyRes = await app.request('/api/v1/integrations/gmail/oauth/begin', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ redirectUri: 'https://vanta-caravan.cloud.run/integrations/oauth/callback' }),
    });
    assert.equal(gmailOnlyRes.status, 200);
    const gmailOnly = (await gmailOnlyRes.json()) as { state: string };
    const rejectedBundleRes = await app.request('/api/v1/integrations/oauth/google-bundle/callback', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ code: 'dummy-code', state: gmailOnly.state }),
    });
    assert.equal(rejectedBundleRes.status, 400);
    const rejectedBody = (await rejectedBundleRes.json()) as { error: string };
    assert.match(rejectedBody.error, /not issued for the Google account bundle/i);
  });
});
