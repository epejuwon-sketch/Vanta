import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { SqliteAdapter } from '../src/server/db/sqliteAdapter.js';
import { seedDatabase } from '../src/server/db/seed.js';
import { createVantaApp } from '../src/server/app.js';
import type { AppConfig } from '../src/server/config.js';
import { Keyring } from '../src/server/crypto/keyring.js';
import { OpenAIProvider } from '../src/server/ai/providers/openai.js';
import { AnthropicProvider } from '../src/server/ai/providers/anthropic.js';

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
    workerId: 'v09-chat-worker',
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
    openPreview: true,
    ciConfig: { githubRepo: null, githubToken: null },
    ...overrides,
  };
}

describe('VANTA ChatGPT-Style Chat API & Open-Preview Mode', () => {
  it('opens straight into chat when openPreview is true in non-production, and blocks bypass in production', async () => {
    const devDb = new SqliteAdapter(':memory:');
    await seedDatabase(devDb);
    const { app: devApp } = createVantaApp(makeConfig({ vantaEnv: 'development', openPreview: true }), devDb, {
      startWorker: false,
    });

    const statusRes = await devApp.request('/api/v1/auth/status');
    assert.equal(statusRes.status, 200);
    const statusJson = (await statusRes.json()) as { authenticated: boolean; authBypassed: boolean; user: { role: string; isAdultAuthorizer: boolean } };
    assert.equal(statusJson.authenticated, true);
    assert.equal(statusJson.authBypassed, true);
    assert.equal(statusJson.user.role, 'owner');
    assert.equal(statusJson.user.isAdultAuthorizer, false);

    const metaRes = await devApp.request('/api/v1/chat/meta');
    assert.equal(metaRes.status, 200);

    // Production MUST strictly ignore openPreview
    const prodDb = new SqliteAdapter(':memory:');
    await seedDatabase(prodDb);
    const { app: prodApp } = createVantaApp(makeConfig({ vantaEnv: 'production', isProd: true, openPreview: true }), prodDb, {
      startWorker: false,
    });
    const prodMeta = await prodApp.request('/api/v1/chat/meta');
    assert.equal(prodMeta.status, 401);
  });

  it('supports full conversation CRUD, friendly needsApiKey reply when unconfigured, and live multi-turn Gemini chat', async () => {
    const db = new SqliteAdapter(':memory:');
    await seedDatabase(db);
    const { app } = createVantaApp(makeConfig({ openPreview: true }), db, { startWorker: false });

    // Create conversation
    const createRes = await app.request('/api/v1/chat/conversations', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ assistantId: 'vanta' }),
    });
    assert.equal(createRes.status, 201);
    const { conversation } = (await createRes.json()) as { conversation: { id: string } };

    // Send message before any AI key is configured
    const noKeyRes = await app.request(`/api/v1/chat/conversations/${conversation.id}/messages`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ content: 'Hello VANTA, help me plan CARAVAN launch' }),
    });
    assert.equal(noKeyRes.status, 200);
    const noKeyJson = (await noKeyRes.json()) as {
      conversationTitle: string;
      needsApiKey: boolean;
      assistantMessage: { content: string; needsApiKey: boolean };
    };
    assert.equal(noKeyJson.needsApiKey, true);
    assert.equal(noKeyJson.assistantMessage.needsApiKey, true);
    assert.match(noKeyJson.conversationTitle, /Hello VANTA/);

    // Save a Gemini key into encrypted vault (no live call during save)
    const putKey = await app.request('/api/v1/ai/providers/gemini/key', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ apiKey: 'test-gemini-chat-placeholder-01', verifyNow: false }),
    });
    assert.equal(putKey.status, 200);

    // Send a second message with mocked Gemini verifying multi-turn history is sent
    const origFetch = globalThis.fetch;
    try {
      let receivedContentsCount = 0;
      globalThis.fetch = (async (_url: string | URL | Request, init?: RequestInit) => {
        const parsed = JSON.parse(String(init?.body ?? '{}')) as { contents?: unknown[] };
        receivedContentsCount = parsed.contents?.length ?? 0;
        return new Response(
          JSON.stringify({
            candidates: [{ content: { parts: [{ text: 'Here are 3 crisp launch steps for CARAVAN.' }] } }],
            usageMetadata: { promptTokenCount: 80, candidatesTokenCount: 25 },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }) as typeof fetch;

      const liveRes = await app.request(`/api/v1/chat/conversations/${conversation.id}/messages`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ content: 'Give me 3 concrete steps.' }),
      });
      assert.equal(liveRes.status, 200);
      const liveJson = (await liveRes.json()) as {
        needsApiKey: boolean;
        assistantMessage: { content: string; providerId: string };
      };
      assert.equal(liveJson.needsApiKey, false);
      assert.equal(liveJson.assistantMessage.providerId, 'gemini');
      assert.match(liveJson.assistantMessage.content, /3 crisp launch steps/);
      assert.ok(receivedContentsCount >= 3, `Expected multi-turn history >= 3, got ${receivedContentsCount}`);
    } finally {
      globalThis.fetch = origFetch;
    }

    // List, reload, and delete
    const listRes = await app.request('/api/v1/chat/conversations');
    assert.equal(listRes.status, 200);
    const listJson = (await listRes.json()) as { conversations: Array<{ id: string }> };
    assert.equal(listJson.conversations.length, 1);

    const getRes = await app.request(`/api/v1/chat/conversations/${conversation.id}`);
    assert.equal(getRes.status, 200);
    const getJson = (await getRes.json()) as { messages: unknown[] };
    assert.equal(getJson.messages.length, 4);

    const delRes = await app.request(`/api/v1/chat/conversations/${conversation.id}`, { method: 'DELETE' });
    assert.equal(delRes.status, 200);
    const afterDel = await app.request(`/api/v1/chat/conversations/${conversation.id}`);
    assert.equal(afterDel.status, 404);
  });

  it('supports OpenAI and Anthropic multi-turn generateChat() with mocked fetch', async () => {
    const origFetch = globalThis.fetch;
    try {
      globalThis.fetch = (async (url: string | URL | Request) => {
        const u = String(url);
        if (u.includes('api.openai.com')) {
          return new Response(
            JSON.stringify({
              choices: [{ message: { content: 'OpenAI reply ok' } }],
              usage: { prompt_tokens: 10, completion_tokens: 5 },
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          );
        }
        return new Response(
          JSON.stringify({
            content: [{ type: 'text', text: 'Anthropic reply ok' }],
            usage: { input_tokens: 12, output_tokens: 6 },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }) as typeof fetch;

      const oa = new OpenAIProvider('test-openai-placeholder-key', 'gpt-4o-mini');
      const oaRes = await oa.generateChat({
        systemPrompt: 'Be helpful.',
        messages: [{ role: 'user', content: 'Hi' }],
      });
      assert.equal(oaRes.rawText, 'OpenAI reply ok');

      const an = new AnthropicProvider('test-anthropic-placeholder-key', 'claude-3-5-sonnet-latest');
      const anRes = await an.generateChat({
        systemPrompt: 'Be helpful.',
        messages: [{ role: 'user', content: 'Hi' }],
      });
      assert.equal(anRes.rawText, 'Anthropic reply ok');
    } finally {
      globalThis.fetch = origFetch;
    }
  });

  it('auto-falls back on Gemini HTTP 404 and discovers a live model via /v1beta/models when needed', async () => {
    const origFetch = globalThis.fetch;
    const { GeminiProvider } = await import('../src/server/ai/providers/gemini.js');
    try {
      const calledUrls: string[] = [];
      globalThis.fetch = (async (url: string | URL | Request, init?: RequestInit) => {
        const u = String(url);
        calledUrls.push(u);
        if (u.includes('models/gemini-2.5-flash:generateContent') || u.includes('gemini-4-hydrogen') || u.includes('gemini-3.8-flash') || u.includes('gemini-3.5-flash-lite')) {
          return new Response(JSON.stringify({ error: { message: 'model not found' } }), { status: 404 });
        }
        if (u.endsWith('/v1beta/models') && (!init?.method || init.method === 'GET')) {
          return new Response(
            JSON.stringify({
              models: [
                { name: 'models/gemini-9-future-flash', supportedGenerationMethods: ['generateContent'] },
              ],
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          );
        }
        if (u.includes('gemini-9-future-flash:generateContent')) {
          return new Response(
            JSON.stringify({
              candidates: [{ content: { parts: [{ text: 'Hello from discovered Gemini model!' }] } }],
              usageMetadata: { promptTokenCount: 20, candidatesTokenCount: 8 },
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          );
        }
        return new Response('unexpected', { status: 500 });
      }) as typeof fetch;

      const gemini = new GeminiProvider('test-gemini-404-fallback-key', 'gemini-2.5-flash');
      const res = await gemini.generateChat({
        systemPrompt: 'Be helpful.',
        messages: [{ role: 'user', content: 'Hi' }],
      });
      assert.equal(res.model, 'gemini-9-future-flash');
      assert.equal(res.rawText, 'Hello from discovered Gemini model!');
      assert.ok(calledUrls.some((u) => u.endsWith('/v1beta/models')));
    } finally {
      globalThis.fetch = origFetch;
    }
  });

  it('auto-falls back from a timed-out thinking model to gemini-3.5-flash-lite with minimal thinkingLevel', async () => {
    const origFetch = globalThis.fetch;
    const { GeminiProvider } = await import('../src/server/ai/providers/gemini.js');
    try {
      const seenConfigs: Array<{ url: string; thinkingLevel?: string }> = [];
      globalThis.fetch = (async (url: string | URL | Request, init?: RequestInit) => {
        const u = String(url);
        const body = JSON.parse(String(init?.body ?? '{}')) as { generationConfig?: { thinkingConfig?: { thinkingLevel?: string } } };
        seenConfigs.push({ url: u, thinkingLevel: body.generationConfig?.thinkingConfig?.thinkingLevel });
        if (u.includes('gemini-4-hydrogen')) {
          const err = new Error('aborted');
          err.name = 'AbortError';
          throw err;
        }
        return new Response(
          JSON.stringify({
            candidates: [{ content: { parts: [{ text: 'Fast reply from Flash-Lite!' }] } }],
            usageMetadata: { promptTokenCount: 15, candidatesTokenCount: 6 },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }) as typeof fetch;

      const gemini = new GeminiProvider('test-gemini-timeout-fallback-key', 'gemini-4-hydrogen');
      const res = await gemini.generateChat({
        systemPrompt: 'Be concise.',
        messages: [{ role: 'user', content: 'Hi' }],
      });
      assert.equal(res.model, 'gemini-3.5-flash-lite');
      assert.equal(res.rawText, 'Fast reply from Flash-Lite!');
      assert.equal(seenConfigs[0]?.thinkingLevel, 'low');
      assert.equal(seenConfigs[1]?.thinkingLevel, 'minimal');
    } finally {
      globalThis.fetch = origFetch;
    }
  });

  it('auto-saves Remember commands, injects persistent memory across new chats, syncs non-secret memories, and blocks secrets', async () => {
    const db = new SqliteAdapter(':memory:');
    await seedDatabase(db);
    const { app } = createVantaApp(makeConfig({ openPreview: true }), db, { startWorker: false });

    // 1. Create chat #1 and tell VANTA to remember a preference (no AI key yet!)
    const c1 = (await (await app.request('/api/v1/chat/conversations', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ assistantId: 'vanta' }),
    })).json()) as { conversation: { id: string } };

    const remRes = await app.request(`/api/v1/chat/conversations/${c1.conversation.id}/messages`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ content: 'Remember that I prefer concise bullet points for every answer' }),
    });
    assert.equal(remRes.status, 200);
    const remJson = (await remRes.json()) as {
      savedMemory: { id: string; content: string } | null;
      assistantMessage: { content: string };
    };
    assert.ok(remJson.savedMemory);
    assert.match(remJson.savedMemory.content, /concise bullet points/i);
    assert.match(remJson.assistantMessage.content, /persistent memory/i);

    // 2. Save mocked Gemini key & start a BRAND-NEW chat #2 -> verify memory injected in systemInstruction!
    await app.request('/api/v1/ai/providers/gemini/key', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ apiKey: 'test-gemini-memory-key-0001', verifyNow: false }),
    });
    const c2 = (await (await app.request('/api/v1/chat/conversations', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ assistantId: 'vanta' }),
    })).json()) as { conversation: { id: string } };

    const origFetch = globalThis.fetch;
    let seenSystemPrompt = '';
    try {
      globalThis.fetch = (async (_url: string | URL | Request, init?: RequestInit) => {
        const body = JSON.parse(String(init?.body ?? '{}')) as { systemInstruction?: { parts?: Array<{ text?: string }> } };
        seenSystemPrompt = body.systemInstruction?.parts?.[0]?.text ?? '';
        return new Response(
          JSON.stringify({
            candidates: [{ content: { parts: [{ text: '- Point 1\n- Point 2' }] } }],
            usageMetadata: { promptTokenCount: 40, candidatesTokenCount: 10 },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }) as typeof fetch;

      const qRes = await app.request(`/api/v1/chat/conversations/${c2.conversation.id}/messages`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ content: 'Summarize CARAVAN goals' }),
      });
      assert.equal(qRes.status, 200);
      const qJson = (await qRes.json()) as { usedMemoryCount: number };
      assert.ok(qJson.usedMemoryCount >= 1);
      assert.match(seenSystemPrompt, /PERSISTENT MEMORY/);
      assert.match(seenSystemPrompt, /concise bullet points/i);
    } finally {
      globalThis.fetch = origFetch;
    }

    // 3. Test cold-restart sync endpoint restores new memory, deduplicates existing, and blocks secrets
    const syncRes = await app.request('/api/v1/chat/memory/sync', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        memories: [
          { category: 'personal', title: 'Dup', content: 'I prefer concise bullet points for every answer' },
          { category: 'business', title: 'Region', content: 'CARAVAN launches first in Nigeria' },
          { category: 'personal', title: 'Bad Secret', content: 'sk-1234567890abcdefghijklmnop' },
        ],
      }),
    });
    assert.equal(syncRes.status, 200);
    const syncJson = (await syncRes.json()) as { restored: number; memories: Array<{ content: string }> };
    assert.equal(syncJson.restored, 1);
    assert.equal(syncJson.memories.some((m) => m.content.includes('launches first in Nigeria')), true);
    assert.equal(syncJson.memories.some((m) => m.content.includes('sk-1234567890')), false);
  });
});
