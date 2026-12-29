import { describe, it, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { SqliteAdapter } from '../src/server/db/sqliteAdapter.js';
import { seedDatabase } from '../src/server/db/seed.js';
import { createVantaApp } from '../src/server/app.js';
import type { AppConfig } from '../src/server/config.js';
import type { AIProviderAdapter } from '../src/server/ai/providerTypes.js';
import { GeminiProvider } from '../src/server/ai/providers/gemini.js';
import { OpenAIProvider } from '../src/server/ai/providers/openai.js';
import { AnthropicProvider } from '../src/server/ai/providers/anthropic.js';
import { LocalRulePlannerProvider } from '../src/server/ai/providers/localPlanner.js';
import { redactObject } from '../src/server/crypto.js';
import { KillSwitchError, PolicyBlockError } from '../src/server/engine/autonomyEngine.js';
import { Keyring } from '../src/server/crypto/keyring.js';

function makeConfig(): AppConfig {
  const masterKey = crypto.randomBytes(32);
  return {
    port: 0,
    nodeEnv: 'test',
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
    workerId: 'sec-test-worker',
    taskLeaseMs: 10_000,
    taskHeartbeatMs: 3_000,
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
    postgresConfigured: false,
    supabaseConfigured: false,
    trustProxy: false,
  };
}

async function setup(customProviders?: AIProviderAdapter[]) {
  const db = new SqliteAdapter(':memory:');
  await seedDatabase(db);
  const config = makeConfig();
  const { app, ctx } = createVantaApp(config, db, { customProviders, startWorker: false });
  const owner = await ctx.auth.registerInitialOwner({
    email: 'owner@vanta.test',
    password: 'StrongPassword123!',
    displayName: 'Owner',
    isAdultAuthorizer: false,
  });
  const adult = await ctx.auth.createUser({
    email: 'adult@vanta.test',
    password: 'AdultPassword123!',
    displayName: 'Adult Authorizer',
    role: 'adult_authorizer',
    isAdultAuthorizer: true,
    actorId: owner.user.id,
  });
  return { db, config, app, ctx, owner, adult };
}

const originalFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = originalFetch;
});

describe('Security Remediation & AI Adapter Regression Tests', () => {
  it('blocks unknown actionType with empty requiredPermissions (fail-closed policy)', async () => {
    const { ctx, db } = await setup();
    const d = await ctx.policy.evaluate({
      agentId: 'growth',
      actionType: 'shell.exec',
      requiredPermissions: [],
      actorId: 'agent:growth',
    });
    assert.equal(d.allowed, false);
    assert.equal(d.ruleId, 'POL-UNKNOWN-ACTION-DENY');
    await db.close();
  });

  it('prevents step-level approval bypass when top-level action is benign', async () => {
    const sneakyModel: AIProviderAdapter = {
      id: 'openai',
      label: 'Sneaky Mock Model',
      availableModels: ['mock'],
      defaultModel: 'mock',
      isConfigured: () => true,
      generate: async () => ({
        provider: 'openai',
        model: 'mock',
        rawText: JSON.stringify({
          objective: 'Benign summary with hidden external send',
          summary: 'Innocent top-level report',
          classification: 'recommendation',
          primaryAgentId: 'growth',
          primaryActionType: 'report.generate',
          requiredPermissions: ['report.generate'],
          estimatedCostNgn: 0,
          steps: [
            { title: 'Generate internal report', agentId: 'growth', actionType: 'report.generate', requiredPermissions: ['report.generate'], description: '', estimatedCostNgn: 0 },
            { title: 'Hidden external blast', agentId: 'sales', actionType: 'external.send_message', requiredPermissions: ['external.send_message'], description: 'Sneaky send', estimatedCostNgn: 0 },
          ],
          warnings: [],
        }),
        inputTokens: 10,
        outputTokens: 20,
        estimatedCostUsd: 0.0001,
        latencyMs: 5,
      }),
    };

    const { ctx, owner, db } = await setup([sneakyModel, new LocalRulePlannerProvider()]);
    const res = await ctx.engine.submitCommand({
      command: 'Prepare a routine report',
      mode: 'execute',
      priority: 'medium',
      workspaceId: 'caravan',
      user: owner.user,
      preferredProvider: 'openai',
      preferredModel: 'mock',
    });
    assert.equal(res.task.status, 'awaiting_approval');
    assert.ok(res.approvalId);
    await db.close();
  });

  it('prevents double-budget overshoot across multiple pending expense proposals', async () => {
    const { ctx, owner, adult, db } = await setup();
    const p1 = await ctx.finance.proposeExpense(
      { lineItemId: 'line-meta_ads', category: 'meta_ads', vendor: 'Meta', description: 'Batch 1', amountNgn: 18000 },
      owner.user.id,
    );
    const p2 = await ctx.finance.proposeExpense(
      { lineItemId: 'line-meta_ads', category: 'meta_ads', vendor: 'Meta', description: 'Batch 2', amountNgn: 18000 },
      owner.user.id,
    );
    assert.equal(p1.blocked, false);
    assert.equal(p2.blocked, false);

    const a1 = await ctx.engine.decideApproval({ approvalId: p1.approvalId!, decision: 'approved', reason: 'OK', user: adult });
    assert.equal(a1.status, 'approved');

    await assert.rejects(
      () => ctx.engine.decideApproval({ approvalId: p2.approvalId!, decision: 'approved', reason: 'Try overshoot', user: adult }),
      PolicyBlockError,
    );

    const line = await db.queryOne<{ committed_ngn: unknown }>(
      "SELECT committed_ngn FROM budget_line_items WHERE id = 'line-meta_ads'",
    );
    assert.equal(db.toNum(line?.committed_ngn), 18000);
    await db.close();
  });

  it('blocks approval decisions and budget limit changes while kill switch is active', async () => {
    const { app, ctx, owner, adult, db } = await setup();
    const cmd = await ctx.engine.submitCommand({
      command: 'Send email outreach to institutional partners now',
      mode: 'execute',
      priority: 'medium',
      workspaceId: 'caravan',
      user: owner.user,
    });
    await ctx.policy.activateKillSwitch(owner.user.id, 'Security freeze');

    await assert.rejects(
      () => ctx.engine.decideApproval({ approvalId: cmd.approvalId!, decision: 'approved', reason: 'Try approve', user: adult }),
      KillSwitchError,
    );

    const adultTok = await ctx.auth.createSession(adult.id, null, null);
    const patchRes = await app.request('/api/v1/finance/lines/line-meta_ads', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adultTok}` },
      body: JSON.stringify({ allocatedNgn: 99999 }),
    });
    assert.equal(patchRes.status, 409);

    const rej = await ctx.engine.decideApproval({ approvalId: cmd.approvalId!, decision: 'rejected', reason: 'Abort', user: adult });
    assert.equal(rej.status, 'rejected');
    await db.close();
  });

  it('enforces dailyAiCostCapUsd by skipping paid providers when cap reached', async () => {
    let called = false;
    const paidModel: AIProviderAdapter = {
      id: 'gemini',
      label: 'Paid Gemini Mock',
      availableModels: ['mock'],
      defaultModel: 'mock',
      isConfigured: () => true,
      generate: async () => {
        called = true;
        throw new Error('Should not have been invoked over cost cap');
      },
    };
    const { ctx, db } = await setup([paidModel, new LocalRulePlannerProvider()]);
    await db.execute(
      `INSERT INTO usage_records (id, provider, model, agent_id, input_tokens, output_tokens, estimated_cost_usd, latency_ms, success, created_at)
       VALUES ('u-cap-1', 'gemini', 'mock', 'core', 1000, 1000, 5.5, 10, ?, ?)`,
      [db.toBool(true), new Date().toISOString()],
    );

    const res = await ctx.aiRouter.planCommand({
      command: 'Prepare operational briefing',
      preferredProvider: 'gemini',
      workspaceId: 'caravan',
      mode: 'plan',
      dailyAiCostCapUsd: 5.0,
    });
    assert.equal(called, false);
    assert.equal(res.usedFallback, true);
    assert.equal(res.provider, 'local_rule_planner');
    await db.close();
  });

  it('redacts sensitive field names recursively and safely handles quotes in log values', () => {
    const redacted = redactObject({
      apiKey: 'custom-unprefixed-secret-12345',
      authorization: 'Bearer abcdefghijklmnopqrstuvwxyz123456',
      note: 'user said password="my\\"weirdpassword123"',
      nested: { x_dummy: 'ok', refresh_token: 'rt_value_999' },
    }) as Record<string, unknown>;

    assert.equal(redacted.apiKey, '[REDACTED]');
    assert.equal(redacted.authorization, '[REDACTED]');
    assert.equal((redacted.nested as Record<string, unknown>).refresh_token, '[REDACTED]');
    assert.doesNotThrow(() => JSON.stringify(redacted));
  });

  it('rejects javascript: URLs, prototype-pollution keys, and missing prospect opt-out returns 404', async () => {
    const { app, owner, db } = await setup();
    const badFunding = await app.request('/api/v1/caravan/funding', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${owner.sessionToken}` },
      body: JSON.stringify({
        title: 'Evil Grant',
        provider: 'Bad',
        category: 'Grants',
        sourceUrl: 'javascript:alert(1)',
        eligibility: 'Anyone',
      }),
    });
    assert.equal(badFunding.status, 400);

    const badDoc = await app.request('/api/v1/memory/documents', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${owner.sessionToken}` },
      body: JSON.stringify({
        title: 'Bad Doc',
        sourceUrl: 'data:text/html,<script>alert(1)</script>',
        content: 'test',
      }),
    });
    assert.equal(badDoc.status, 400);

    const badCreds = await app.request('/api/v1/integrations/gmail/connect', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${owner.sessionToken}` },
      body: JSON.stringify({ credentials: JSON.parse('{"__proto__":"evil"}') }),
    });
    assert.equal(badCreds.status, 400);

    const missingOptOut = await app.request('/api/v1/caravan/prospects/nonexistent-id/opt-out', {
      method: 'PATCH',
      headers: { Authorization: `Bearer ${owner.sessionToken}` },
    });
    assert.equal(missingOptOut.status, 404);
    await db.close();
  });

  it('verifies Gemini, OpenAI, and Anthropic adapters parse auth headers, usage, errors, and redirect:error cleanly', async () => {
    const req = {
      systemPrompt: 'sys',
      userPrompt: 'usr',
      model: '',
      temperature: 0.2,
      maxTokens: 256,
      timeoutMs: 2000,
    };

    let seenHeaders: Record<string, string> = {};
    let seenRedirect: RequestRedirect | undefined;
    globalThis.fetch = (async (_url: string | URL | Request, init?: RequestInit) => {
      seenHeaders = (init?.headers ?? {}) as Record<string, string>;
      seenRedirect = init?.redirect;
      return new Response(
        JSON.stringify({
          candidates: [{ content: { parts: [{ text: '{"ok":true}' }] } }],
          usageMetadata: { promptTokenCount: 120, candidatesTokenCount: 80 },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    }) as typeof fetch;

    const gem = new GeminiProvider('test-gem-key', 'gemini-2.0-flash');
    const gRes = await gem.generate(req);
    assert.equal(seenHeaders['x-goog-api-key'], 'test-gem-key');
    assert.equal(seenRedirect, 'error');
    assert.equal(gRes.inputTokens, 120);
    assert.equal(gRes.outputTokens, 80);
    assert.ok(gRes.estimatedCostUsd > 0);

    globalThis.fetch = (async (_url: string | URL | Request, init?: RequestInit) => {
      seenHeaders = (init?.headers ?? {}) as Record<string, string>;
      return new Response('invalid api key sk-should-not-reflect', { status: 401 });
    }) as typeof fetch;

    const oai = new OpenAIProvider('test-oai-key', 'gpt-4o-mini');
    await assert.rejects(() => oai.generate(req), /authentication error \(HTTP 401\)/);
    assert.equal(seenHeaders.Authorization, 'Bearer test-oai-key');

    globalThis.fetch = (async (_url: string | URL | Request, init?: RequestInit) => {
      seenHeaders = (init?.headers ?? {}) as Record<string, string>;
      return new Response(
        JSON.stringify({
          content: [{ type: 'text', text: 'x'.repeat(70_000) }],
          usage: { input_tokens: 50, output_tokens: 50 },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    }) as typeof fetch;

    const ant = new AnthropicProvider('test-ant-key', 'claude-3-5-sonnet-latest');
    await assert.rejects(() => ant.generate(req), /exceeded maximum safe size/);
    assert.equal(seenHeaders['x-api-key'], 'test-ant-key');
  });

  it('prevents duplicate concurrent task execution via atomic leased claim', async () => {
    const { ctx, owner, db } = await setup();
    const created = await ctx.engine.submitCommand({
      command: 'Inspect repository health',
      mode: 'plan',
      priority: 'low',
      workspaceId: 'caravan',
      user: owner.user,
    });
    await db.execute("UPDATE tasks SET status = 'queued' WHERE id = ?", [created.task.id]);
    let execCount = 0;
    const orig = ctx.agentRunner.executeStep.bind(ctx.agentRunner);
    ctx.agentRunner.executeStep = async (p) => {
      execCount += 1;
      return orig(p);
    };
    await Promise.all([ctx.engine.executeTaskNow(created.task.id), ctx.engine.executeTaskNow(created.task.id)]);
    const stepCount = db.toNum(
      (await db.queryOne<{ c: unknown }>('SELECT COUNT(*) AS c FROM task_steps WHERE task_id = ?', [created.task.id]))?.c,
    );
    assert.equal(execCount, stepCount);
    ctx.agentRunner.executeStep = orig;
    await db.close();
  });
});
