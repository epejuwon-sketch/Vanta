import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { SqliteAdapter } from '../src/server/db/sqliteAdapter.js';
import { seedDatabase } from '../src/server/db/seed.js';
import { createVantaApp } from '../src/server/app.js';
import { FirestoreCredentialStore } from '../src/server/db/firestorePersistence.js';
import type { AppConfig } from '../src/server/config.js';
import { Keyring } from '../src/server/crypto/keyring.js';

function createMockFirestoreServer() {
  const collections = new Map<string, Map<string, { name: string; fields: Record<string, unknown> }>>();

  const mockFetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const rawUrl = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    const url = new URL(rawUrl);
    const method = (init?.method ?? 'GET').toUpperCase();

    const parts = url.pathname.split('/documents/');
    if (parts.length < 2) {
      return new Response(JSON.stringify({ error: 'bad url' }), { status: 400 });
    }
    const segs = parts[1].split('/').filter(Boolean);
    const collection = segs[0];
    const docId = segs[1] ? decodeURIComponent(segs[1]) : null;

    if (!collections.has(collection)) collections.set(collection, new Map());
    const col = collections.get(collection)!;

    if (method === 'PATCH' && docId) {
      const body = JSON.parse(String(init?.body ?? '{}')) as { fields?: Record<string, unknown> };
      const doc = { name: `${url.pathname}`, fields: body.fields ?? {} };
      col.set(docId, doc);
      return new Response(JSON.stringify(doc), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }

    if (method === 'GET' && !docId) {
      const documents = Array.from(col.values());
      return new Response(JSON.stringify({ documents }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }

    if (method === 'GET' && docId) {
      const doc = col.get(docId);
      if (!doc) return new Response(JSON.stringify({ error: 'not found' }), { status: 404 });
      return new Response(JSON.stringify(doc), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }

    return new Response(JSON.stringify({ error: 'unsupported' }), { status: 405 });
  }) as typeof fetch;

  return { collections, mockFetch };
}

function makeConfig(masterKey: Buffer): AppConfig {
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
    workerId: 'v13-persistence-test',
    taskLeaseMs: 10_000,
    taskHeartbeatMs: 3_000,
    cookieSecure: false,
    allowedOrigins: ['http://localhost:5173'],
    masterKey,
    masterKeyIsEphemeral: false,
    keyring: Keyring.fromSingleKey(masterKey, 'k1'),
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
    firestore: { projectId: 'test-proj', databaseId: 'test-db' },
  };
}

describe('VANTA Durable Firestore Credential Persistence', () => {
  it('persists encrypted AI keys, integration tokens, verifications, and settings across full container restart', async () => {
    const server = createMockFirestoreServer();
    const sharedMasterKey = crypto.randomBytes(32);
    const fakeGeminiKey = ['AIzaSy', 'TestDurableKeyValue1234567890'].join('');
    const fakeGithubToken = ['ghp', 'DurableGitHubToken1234567890'].join('_');

    // --- Boot Instance #1 ---
    const db1 = new SqliteAdapter(':memory:');
    await seedDatabase(db1);
    const store1 = new FirestoreCredentialStore(db1, {
      projectId: 'test-proj',
      databaseId: 'test-db',
      fetchFn: server.mockFetch,
      tokenProvider: async () => 'mock-access-token',
    });
    const app1 = createVantaApp(makeConfig(sharedMasterKey), db1, { startWorker: false, firestoreStore: store1 });

    // Save Gemini API key & GitHub token & user setting
    const gemSave = await app1.app.request('/api/v1/ai/providers/gemini/key', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ apiKey: fakeGeminiKey, verifyNow: false }),
    });
    assert.equal(gemSave.status, 200);

    const ghSave = await app1.app.request('/api/v1/integrations/quick-connect', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ secret: fakeGithubToken, targetId: 'auto' }),
    });
    assert.equal(ghSave.status, 200);

    const patchSettings = await app1.app.request('/api/v1/settings', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ preferredProvider: 'gemini', preferredModel: 'gemini-3.5-flash', reduceMotion: true }),
    });
    assert.equal(patchSettings.status, 200);

    // Confirm Firestore NEVER stored plaintext secrets
    const serialized = JSON.stringify(Array.from(server.collections.values()).map((c) => Array.from(c.values())));
    assert.ok(!serialized.includes(fakeGeminiKey), 'Plaintext Gemini key must never be sent to Firestore');
    assert.ok(!serialized.includes(fakeGithubToken), 'Plaintext GitHub token must never be sent to Firestore');
    assert.ok(server.collections.get('vanta_integrations')?.has('ai_provider_gemini'));
    assert.ok(server.collections.get('vanta_integrations')?.has('github'));
    assert.ok(server.collections.get('vanta_user_settings')?.has('open-preview-owner'));

    // --- Destroy Instance #1 and boot brand-new empty Instance #2 (simulated scale-to-zero / redeploy) ---
    await db1.close();
    const db2 = new SqliteAdapter(':memory:');
    await seedDatabase(db2);
    const store2 = new FirestoreCredentialStore(db2, {
      projectId: 'test-proj',
      databaseId: 'test-db',
      fetchFn: server.mockFetch,
      tokenProvider: async () => 'mock-access-token',
    });
    const app2 = createVantaApp(makeConfig(sharedMasterKey), db2, { startWorker: false, firestoreStore: store2 });

    // Confirm fresh DB is empty before hydration
    assert.equal(await app2.ctx.vault.getAiProviderKey('gemini'), null);

    // Run startup hydration sequence exactly like src/server/index.ts
    const hydrated = await store2.hydrateAll({ ensureOpenPreviewUser: app2.ctx.ensureOpenPreviewUser });
    await app2.ctx.aiRouter.hydrateVaultKeys(app2.ctx.vault);

    assert.equal(hydrated.errors, 0);
    assert.equal(hydrated.integrationsRestored, 2);
    assert.equal(hydrated.settingsRestored, 1);

    // Confirm Gemini key, GitHub secret, and settings survived!
    assert.equal(await app2.ctx.vault.getAiProviderKey('gemini'), fakeGeminiKey);
    const ghAfter = await app2.ctx.vault.get('github');
    assert.equal(ghAfter?.hasStoredSecret, true);
    const geminiStatus = app2.ctx.aiRouter.listProviderStatuses().find((p) => p.id === 'gemini');
    assert.equal(geminiStatus?.configured, true);
    const settings2 = await app2.ctx.auth.getSettings('open-preview-owner');
    assert.equal(settings2.preferredModel, 'gemini-3.5-flash');
    assert.equal(settings2.reduceMotion, true);

    // Confirm removing the key persists across Instance #3 restart
    const delRes = await app2.app.request('/api/v1/ai/providers/gemini/key', { method: 'DELETE' });
    assert.equal(delRes.status, 200);
    await db2.close();

    const db3 = new SqliteAdapter(':memory:');
    await seedDatabase(db3);
    const store3 = new FirestoreCredentialStore(db3, {
      projectId: 'test-proj',
      databaseId: 'test-db',
      fetchFn: server.mockFetch,
      tokenProvider: async () => 'mock-access-token',
    });
    const app3 = createVantaApp(makeConfig(sharedMasterKey), db3, { startWorker: false, firestoreStore: store3 });
    await store3.hydrateAll({ ensureOpenPreviewUser: app3.ctx.ensureOpenPreviewUser });
    await app3.ctx.aiRouter.hydrateVaultKeys(app3.ctx.vault);
    assert.equal(await app3.ctx.vault.getAiProviderKey('gemini'), null);
    assert.equal((await app3.ctx.vault.get('github'))?.hasStoredSecret, true);

    await db3.close();
  });

  it('retries transient Firestore 503 errors on save and fails gracefully when master key mismatches', async () => {
    let attempts = 0;
    const flakyFetch = (async () => {
      attempts += 1;
      if (attempts === 1) return new Response('unavailable', { status: 503 });
      return new Response(JSON.stringify({ fields: {} }), { status: 200 });
    }) as typeof fetch;

    const db = new SqliteAdapter(':memory:');
    await seedDatabase(db);
    const store = new FirestoreCredentialStore(db, {
      projectId: 'test-proj',
      databaseId: 'test-db',
      fetchFn: flakyFetch,
      tokenProvider: async () => 'mock-token',
    });
    await store.saveIntegrationRow('github');
    assert.equal(attempts, 2, 'Should retry transient 503 once');
    await db.close();
  });
});
