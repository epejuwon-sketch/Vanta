import { describe, it, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { SqliteAdapter } from '../src/server/db/sqliteAdapter.js';
import { seedDatabase } from '../src/server/db/seed.js';
import { createVantaApp } from '../src/server/app.js';
import type { AppConfig } from '../src/server/config.js';
import { Keyring } from '../src/server/crypto/keyring.js';
import { GeminiProvider } from '../src/server/ai/providers/gemini.js';
import { searchWebSourcesAndPhotos } from '../src/server/ai/webLookup.js';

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
    workerId: 'v10-multimodal-worker',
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

describe('VANTA Multimodal, File Generation, Image Gen & Grounding', () => {
  it('GeminiProvider.generateChat sends inlineData attachments, google_search tool, and parses groundingMetadata', async () => {
    let seenBody: Record<string, unknown> | null = null;
    globalThis.fetch = (async (_url: string | URL | Request, init?: RequestInit) => {
      seenBody = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
      return new Response(
        JSON.stringify({
          candidates: [
            {
              content: {
                parts: [{ text: 'That looks like a clean screenshot of ' }, { text: 'a funding portal.' }],
              },
              groundingMetadata: {
                webSearchQueries: ['africa startup grants 2026'],
                groundingChunks: [
                  { web: { uri: 'https://example.org/grants', title: 'Africa Grants Directory' } },
                  { web: { uri: 'javascript:alert(1)', title: 'Bad Link' } },
                ],
              },
            },
          ],
          usageMetadata: { promptTokenCount: 25, candidatesTokenCount: 14 },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    }) as typeof fetch;

    const provider = new GeminiProvider('AIzaTestKey1234567890', 'gemini-3.5-flash-lite');
    const res = await provider.generateChat({
      systemPrompt: 'You are VANTA.',
      messages: [{ role: 'user', content: 'Describe this image and find grants' }],
      attachments: [
        {
          name: 'portal.png',
          mimeType: 'image/png',
          sizeBytes: 120,
          base64Data: Buffer.from('fake-png-bytes').toString('base64'),
        },
      ],
      enableWebSearch: true,
    });

    assert.equal(res.rawText, 'That looks like a clean screenshot of a funding portal.');
    assert.deepEqual(res.searchQueries, ['africa startup grants 2026']);
    assert.equal(res.sources?.length, 1);
    assert.equal(res.sources?.[0]?.url, 'https://example.org/grants');

    const contents = (seenBody as { contents?: Array<{ parts?: Array<Record<string, unknown>> }> } | null)?.contents;
    const inlinePart = contents?.[0]?.parts?.find((p) => 'inlineData' in p);
    assert.ok(inlinePart, 'Expected inlineData part for image attachment');
    assert.deepEqual((seenBody as { tools?: unknown } | null)?.tools, [{ google_search: {} }]);
  });

  it('GeminiProvider.generateChat retries seamlessly without google_search when rejected with 403/400', async () => {
    let calls = 0;
    globalThis.fetch = (async (_url: string | URL | Request, init?: RequestInit) => {
      calls += 1;
      const body = JSON.parse(String(init?.body ?? '{}')) as { tools?: unknown };
      if (calls === 1) {
        assert.ok(body.tools, 'First call should include google_search tool');
        return new Response(
          JSON.stringify({ error: { message: 'google_search grounding requires billing' } }),
          { status: 400, headers: { 'Content-Type': 'application/json' } },
        );
      }
      assert.equal(body.tools, undefined, 'Fallback call must omit tools');
      return new Response(
        JSON.stringify({
          candidates: [{ content: { parts: [{ text: 'Reply without grounding succeeded.' }] } }],
          usageMetadata: { promptTokenCount: 10, candidatesTokenCount: 6 },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    }) as typeof fetch;

    const provider = new GeminiProvider('AIzaTestKey1234567890', 'gemini-3.5-flash-lite');
    const res = await provider.generateChat({
      systemPrompt: 'You are VANTA.',
      messages: [{ role: 'user', content: 'Latest news?' }],
      enableWebSearch: true,
    });
    assert.equal(calls, 2);
    assert.equal(res.rawText, 'Reply without grounding succeeded.');
  });

  it('GeminiProvider.generateImage falls back to nano-banana-2.1 on 404 and fails honestly on 403', async () => {
    const calledUrls: string[] = [];
    globalThis.fetch = (async (url: string | URL | Request) => {
      const u = String(url);
      calledUrls.push(u);
      if (u.includes('gemini-nano-banana-3')) {
        return new Response(JSON.stringify({ error: { message: 'model not found' } }), { status: 404 });
      }
      return new Response(
        JSON.stringify({
          candidates: [
            {
              content: {
                parts: [
                  { text: 'Aurora sphere rendered.' },
                  { inlineData: { mimeType: 'image/png', data: Buffer.from('PNGDATA').toString('base64') } },
                ],
              },
            },
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    }) as typeof fetch;

    const provider = new GeminiProvider('AIzaTestKey1234567890', 'gemini-3.5-flash-lite');
    const img = await provider.generateImage('crystalline aurora orb');
    assert.equal(img.model, 'gemini-nano-banana-2.1');
    assert.equal(img.mimeType, 'image/png');
    assert.equal(img.caption, 'Aurora sphere rendered.');
    assert.ok(calledUrls[0]?.includes('gemini-nano-banana-3'));
    assert.ok(calledUrls[1]?.includes('gemini-nano-banana-2.1'));

    // 403 must throw honest billing-enabled message, never fabricate an image
    globalThis.fetch = (async () =>
      new Response(JSON.stringify({ error: { message: 'Quota exceeded for free tier' } }), { status: 403 })) as typeof fetch;
    await assert.rejects(() => provider.generateImage('sunset'), /billing-enabled Google AI Studio API key/i);
  });

  it('searchWebSourcesAndPhotos returns verified Wikipedia links + Wikimedia images and never throws on outage', async () => {
    globalThis.fetch = (async () =>
      new Response(
        JSON.stringify({
          query: {
            pages: {
              '1': {
                index: 1,
                title: 'Lagos',
                fullurl: 'https://en.wikipedia.org/wiki/Lagos',
                extract: 'Lagos is the largest city in Nigeria.',
                thumbnail: { source: 'https://upload.wikimedia.org/wikipedia/commons/thumb/lagos.jpg' },
              },
              '2': {
                index: 2,
                title: 'Untrusted',
                fullurl: 'https://evil.example/phish',
                thumbnail: { source: 'https://evil.example/tracker.png' },
              },
            },
          },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      )) as typeof fetch;

    const ok = await searchWebSourcesAndPhotos('Show me pictures of Lagos');
    assert.equal(ok.sources.length, 1);
    assert.equal(ok.sources[0]?.title, 'Lagos');
    assert.equal(ok.images.length, 1);
    assert.ok(ok.images[0]?.imageUrl.startsWith('https://upload.wikimedia.org/'));

    globalThis.fetch = (async () => {
      throw new Error('network down');
    }) as typeof fetch;
    const failed = await searchWebSourcesAndPhotos('Lagos');
    assert.deepEqual(failed, { sources: [], images: [], searchQueries: [] });
  });

  it('persists attachments, sources, and generated media across chat endpoints', async () => {
    const db = new SqliteAdapter(':memory:');
    await seedDatabase(db);
    const { app } = createVantaApp(
      makeConfig({ openPreview: true, aiKeys: { gemini: 'AIzaTestKey1234567890', openai: null, anthropic: null } }),
      db,
      { startWorker: false },
    );

    globalThis.fetch = (async (url: string | URL | Request) => {
      const u = String(url);
      if (u.includes('en.wikipedia.org')) {
        return new Response(
          JSON.stringify({
            query: {
              pages: {
                '10': {
                  index: 1,
                  title: 'Grant (money)',
                  fullurl: 'https://en.wikipedia.org/wiki/Grant_(money)',
                  extract: 'Non-repayable funds.',
                  thumbnail: { source: 'https://upload.wikimedia.org/wikipedia/commons/grant.jpg' },
                },
              },
            },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (u.includes('gemini-nano-banana-3')) {
        return new Response(
          JSON.stringify({
            candidates: [
              {
                content: {
                  parts: [
                    { text: 'Here is your visual.' },
                    { inlineData: { mimeType: 'image/png', data: Buffer.from('IMG').toString('base64') } },
                  ],
                },
              },
            ],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      return new Response(
        JSON.stringify({
          candidates: [
            {
              content: {
                parts: [{ text: 'Here is your file:\n```file:notes.txt\nHello CARAVAN\n```' }],
              },
            },
          ],
          usageMetadata: { promptTokenCount: 20, candidatesTokenCount: 15 },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    }) as typeof fetch;

    const createRes = await app.request('/api/v1/chat/conversations', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ assistantId: 'vanta' }),
    });
    const { conversation } = (await createRes.json()) as { conversation: { id: string } };

    // 1. Send message with attachment + webSearch
    const msgRes = await app.request(`/api/v1/chat/conversations/${conversation.id}/messages`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        content: 'Search websites about grants and generate notes.txt',
        webSearch: true,
        attachments: [
          {
            name: 'brief.txt',
            mimeType: 'text/plain',
            sizeBytes: 12,
            base64Data: Buffer.from('CARAVAN info').toString('base64'),
          },
        ],
      }),
    });
    assert.equal(msgRes.status, 200);
    const msgJson = (await msgRes.json()) as {
      userMessage: { attachments: Array<{ name: string; kind: string }> };
      assistantMessage: {
        content: string;
        sources: { websites: Array<{ url: string }>; images: Array<{ imageUrl: string }> } | null;
      };
    };
    assert.equal(msgJson.userMessage.attachments[0]?.name, 'brief.txt');
    assert.equal(msgJson.userMessage.attachments[0]?.kind, 'file');
    assert.match(msgJson.assistantMessage.content, /```file:notes\.txt/);
    assert.equal(msgJson.assistantMessage.sources?.websites[0]?.url, 'https://en.wikipedia.org/wiki/Grant_(money)');
    assert.equal(msgJson.assistantMessage.sources?.images[0]?.imageUrl, 'https://upload.wikimedia.org/wikipedia/commons/grant.jpg');

    // 2. Generate image directly into conversation
    const mediaRes = await app.request('/api/v1/chat/media/generate', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ prompt: 'icy blue orb logo', conversationId: conversation.id }),
    });
    assert.equal(mediaRes.status, 200);
    const mediaJson = (await mediaRes.json()) as {
      assistantMessage: { media: Array<{ kind: string; dataUrl: string; model: string }> };
    };
    assert.equal(mediaJson.assistantMessage.media[0]?.kind, 'image');
    assert.ok(mediaJson.assistantMessage.media[0]?.dataUrl.startsWith('data:image/png;base64,'));

    // 3. Reload conversation and verify persisted attachments, sources, and media
    const loadRes = await app.request(`/api/v1/chat/conversations/${conversation.id}`);
    assert.equal(loadRes.status, 200);
    const loadJson = (await loadRes.json()) as {
      messages: Array<{
        attachments?: Array<{ name: string }>;
        sources?: { websites: Array<{ title: string }> } | null;
        media?: Array<{ kind: string }>;
      }>;
    };
    assert.equal(loadJson.messages.length, 4);
    assert.equal(loadJson.messages[0]?.attachments?.[0]?.name, 'brief.txt');
    assert.equal(loadJson.messages[1]?.sources?.websites[0]?.title, 'Grant (money)');
    assert.equal(loadJson.messages[3]?.media?.[0]?.kind, 'image');
  });
});
