import { Hono, type Context } from 'hono';
import type { ContentfulStatusCode } from 'hono/utils/http-status';
import { setCookie, deleteCookie } from 'hono/cookie';
import { serveStatic } from '@hono/node-server/serve-static';
import fs from 'node:fs';
import path from 'node:path';
import type { AppConfig } from './config.js';
import type { VantaDatabase } from './db/database.js';
import { nowIso, uid } from './db/database.js';
import { AuthError, AuthService } from './auth/authService.js';
import {
  type AppEnv,
  SESSION_COOKIE_NAME,
  csrfOriginMiddleware,
  extractToken,
  rateLimitMiddleware,
  requireAuth,
  requireRole,
  securityHeadersMiddleware,
} from './auth/middleware.js';
import { PolicyEngine } from './policy/policyEngine.js';
import { AIRouter } from './ai/router.js';
import type { AIProviderAdapter } from './ai/providerTypes.js';
import { IntegrationsVault } from './integrations/vault.js';
import { AgentRunner } from './agents/runner.js';
import { AutonomyEngine, KillSwitchError, PolicyBlockError } from './engine/autonomyEngine.js';
import { MemoryService } from './memory/memoryService.js';
import { FinanceService } from './finance/financeService.js';
import { recordAuditEvent } from './audit.js';
import {
  ApprovalDecisionSchema,
  CommandInputSchema,
  ConnectIntegrationSchema,
  CreateCampaignItemSchema,
  CreateExpenseSchema,
  CreateFundingOpportunitySchema,
  CreateMemorySchema,
  CreateProspectSchema,
  IngestDocumentSchema,
  KillSwitchSchema,
  LoginSchema,
  MemoryCategorySchema,
  RegisterSchema,
  UpdateBudgetLineSchema,
  UpdateMemorySchema,
  UpdateSettingsSchema,
} from '../shared/schemas.js';
import type { AgentSummary, AIProviderId } from '../shared/types.js';

export interface VantaContext {
  config: AppConfig;
  db: VantaDatabase;
  auth: AuthService;
  policy: PolicyEngine;
  aiRouter: AIRouter;
  vault: IntegrationsVault;
  agentRunner: AgentRunner;
  engine: AutonomyEngine;
  memory: MemoryService;
  finance: FinanceService;
}

export function createVantaApp(
  config: AppConfig,
  db: VantaDatabase,
  options?: { customProviders?: AIProviderAdapter[]; startWorker?: boolean },
): { app: Hono<AppEnv>; ctx: VantaContext } {
  const auth = new AuthService(db, config.sessionTtlHours);
  const policy = new PolicyEngine(db);
  const aiRouter = new AIRouter(db, config, options?.customProviders);
  const vault = new IntegrationsVault(db, config.masterKey);
  const agentRunner = new AgentRunner(db, vault);
  const engine = new AutonomyEngine(db, policy, aiRouter, agentRunner);
  const memory = new MemoryService(db);
  const finance = new FinanceService(db, policy);

  if (options?.startWorker !== false) {
    engine.startWorker(2500);
  }

  const ctx: VantaContext = { config, db, auth, policy, aiRouter, vault, agentRunner, engine, memory, finance };
  const app = new Hono<AppEnv>();

  app.use('*', securityHeadersMiddleware());
  app.use('/api/*', rateLimitMiddleware(180, 60_000, config.trustProxy));
  app.use('/api/*', csrfOriginMiddleware(config.allowedOrigins));

  // Public minimal health probe
  app.get('/api/v1/health', (c) => {
    const dbOk = db.isHealthy();
    let killSwitchActive: boolean | null = null;
    if (dbOk) {
      try {
        killSwitchActive = policy.getKillSwitchState().active;
      } catch {
        killSwitchActive = null;
      }
    }
    return c.json(
      {
        status: dbOk ? 'ok' : 'degraded',
        service: 'VANTA OS',
        database: { engine: 'sqlite (node:sqlite)', healthy: dbOk, postgresConfigured: config.postgresConfigured },
        autonomyWorker: { running: engine.isRunning(), lastTickAt: engine.lastTickAt },
        killSwitchActive,
        timestamp: nowIso(),
      },
      dbOk ? 200 : 503,
    );
  });

  // Auth status (public)
  app.get('/api/v1/auth/status', (c) => {
    const token = extractToken(c);
    const user = auth.getUserBySessionToken(token);
    return c.json({
      needsInitialSetup: auth.userCount() === 0,
      authenticated: Boolean(user),
      user,
    });
  });

  // Initial owner bootstrap (ONLY works when 0 users exist)
  app.post('/api/v1/auth/setup', async (c) => {
    try {
      const body = RegisterSchema.parse(await c.req.json());
      const { user, sessionToken } = auth.registerInitialOwner(body);
      setCookie(c, SESSION_COOKIE_NAME, sessionToken, {
        httpOnly: true,
        sameSite: 'Lax',
        secure: config.cookieSecure,
        path: '/',
        maxAge: config.sessionTtlHours * 3600,
      });
      return c.json({ user }, 201);
    } catch (err) {
      return handleApiError(c, err);
    }
  });

  app.post('/api/v1/auth/login', async (c) => {
    try {
      const body = LoginSchema.parse(await c.req.json());
      const { user, sessionToken } = auth.login({
        email: body.email,
        password: body.password,
        userAgent: c.req.header('user-agent') ?? null,
        ipAddress: config.trustProxy ? c.req.header('x-forwarded-for')?.split(',')[0]?.trim() ?? null : null,
      });
      setCookie(c, SESSION_COOKIE_NAME, sessionToken, {
        httpOnly: true,
        sameSite: 'Lax',
        secure: config.cookieSecure,
        path: '/',
        maxAge: config.sessionTtlHours * 3600,
      });
      return c.json({ user });
    } catch (err) {
      return handleApiError(c, err);
    }
  });

  app.post('/api/v1/auth/logout', (c) => {
    const token = extractToken(c);
    auth.logout(token);
    deleteCookie(c, SESSION_COOKIE_NAME, { path: '/' });
    return c.json({ ok: true });
  });

  // Protected API middleware
  const api = new Hono<AppEnv>();
  api.use('*', requireAuth(auth));

  // Overview summary
  api.get('/overview', (c) => {
    const killSwitch = policy.getKillSwitchState();
    const taskCounts = db.raw.prepare(`
      SELECT status, COUNT(*) AS cnt FROM tasks GROUP BY status
    `).all() as Array<{ status: string; cnt: number }>;
    const countMap = Object.fromEntries(taskCounts.map((r) => [r.status, r.cnt]));
    const pendingApprovals = (
      db.raw.prepare("SELECT COUNT(*) AS cnt FROM approvals WHERE status = 'pending'").get() as { cnt: number }
    ).cnt;
    const activeAgents = (
      db.raw.prepare("SELECT COUNT(*) AS cnt FROM agents WHERE status = 'active'").get() as { cnt: number }
    ).cnt;
    const totalAgents = (db.raw.prepare('SELECT COUNT(*) AS cnt FROM agents').get() as { cnt: number }).cnt;
    const memoryCount = (db.raw.prepare('SELECT COUNT(*) AS cnt FROM memory_records').get() as { cnt: number }).cnt;
    const fundingCount = (db.raw.prepare('SELECT COUNT(*) AS cnt FROM funding_opportunities').get() as { cnt: number }).cnt;
    const prospectCount = (db.raw.prepare('SELECT COUNT(*) AS cnt FROM prospects').get() as { cnt: number }).cnt;
    const notifications = db.raw.prepare(
      'SELECT * FROM notifications ORDER BY created_at DESC LIMIT 6',
    ).all();
    const providers = aiRouter.listProviderStatuses();
    const liveLlmConfigured = providers.some((p) => p.id !== 'local_rule_planner' && p.configured);
    const fin = finance.getOverview();

    return c.json({
      systemStatus: killSwitch.active ? 'stopped' : db.isHealthy() ? 'operational' : 'degraded',
      killSwitch,
      runtimeHonesty: {
        continuousExecution: engine.isRunning()
          ? 'In-process worker active while this server stays running. 24/7 operation requires persistent host/scheduler infrastructure.'
          : 'Background worker stopped.',
        liveLlmConfigured,
        databaseMode: config.postgresConfigured
          ? 'PostgreSQL URL detected (SQLite active locally; apply db/migrations/postgres/0001_initial_schema.sql for cloud migration).'
          : 'Local persistent SQLite (WAL mode). PostgreSQL/Supabase migration SQL ready.',
        caravanAnalyticsStatus: 'unavailable',
        billingEnabled: false,
      },
      metrics: {
        activeAgents,
        totalAgents,
        queuedTasks: countMap.queued ?? 0,
        runningTasks: countMap.running ?? 0,
        completedTasks: countMap.completed ?? 0,
        failedTasks: countMap.failed ?? 0,
        blockedTasks: countMap.blocked ?? 0,
        pendingApprovals,
        memoryRecords: memoryCount,
        fundingOpportunities: fundingCount,
        prospects: prospectCount,
      },
      caravan: {
        lifecycleStage: 'pre_launch',
        visitors: null,
        registrations: null,
        activeUsers: null,
        paidCustomers: null,
        revenueNgn: null,
        analyticsNote: 'Unavailable — CARAVAN backend analytics not connected.',
      },
      budgetTotals: fin.totals,
      notifications,
      providers,
    });
  });

  // Command Center
  api.post('/command', async (c) => {
    try {
      const user = c.get('user');
      if (user.role === 'viewer') {
        return c.json({ error: 'Viewer role cannot issue executive commands.' }, 403);
      }
      const body = CommandInputSchema.parse(await c.req.json());
      const settings = auth.getSettings(user.id);
      const result = await engine.submitCommand({
        command: body.command,
        mode: body.mode,
        priority: body.priority,
        workspaceId: body.workspaceId,
        idempotencyKey: body.idempotencyKey,
        user,
        preferredProvider: settings.preferredProvider as AIProviderId,
        preferredModel: settings.preferredModel as string,
        temperature: settings.temperature as number,
        maxTokens: settings.maxTokens as number,
        dailyAiCostCapUsd: settings.dailyAiCostCapUsd as number,
      });
      return c.json(result, result.duplicate ? 200 : 201);
    } catch (err) {
      return handleApiError(c, err);
    }
  });

  // Tasks
  api.get('/tasks', (c) => {
    return c.json({ tasks: engine.listTasks(100) });
  });

  api.get('/tasks/:id', (c) => {
    const task = engine.getTaskWithSteps(c.req.param('id'));
    if (!task) return c.json({ error: 'Task not found.' }, 404);
    return c.json({ task });
  });

  api.post('/tasks/:id/cancel', requireRole(['owner', 'adult_authorizer', 'operator']), (c) => {
    try {
      const task = engine.cancelTask(c.req.param('id'), c.get('user').id);
      return c.json({ task });
    } catch (err) {
      return handleApiError(c, err);
    }
  });

  // Agents
  api.get('/agents', (c) => {
    const rows = db.raw.prepare('SELECT * FROM agents ORDER BY name ASC').all() as Array<{
      id: AgentSummary['id'];
      name: string;
      role_title: string;
      description: string;
      status: AgentSummary['status'];
      instructions: string;
      allowed_tools_json: string;
      denied_actions_json: string;
      max_concurrent_tasks: number;
      daily_cost_limit_ngn: number;
    }>;

    const agents: AgentSummary[] = rows.map((r) => {
      const counts = db.raw.prepare(`
        SELECT status, COUNT(*) AS c FROM tasks WHERE assigned_agent_id = ? GROUP BY status
      `).all(r.id) as Array<{ status: string; c: number }>;
      const cm = Object.fromEntries(counts.map((x) => [x.status, x.c]));
      const activeTask = db.raw.prepare(`
        SELECT objective FROM tasks WHERE assigned_agent_id = ? AND status IN ('running', 'queued', 'awaiting_approval')
        ORDER BY updated_at DESC LIMIT 1
      `).get(r.id) as { objective: string } | undefined;
      const usage = db.raw.prepare(`
        SELECT COALESCE(SUM(input_tokens + output_tokens), 0) AS tokens, COALESCE(SUM(estimated_cost_usd), 0) AS cost
        FROM usage_records WHERE agent_id = ?
      `).get(r.id) as { tokens: number; cost: number };

      return {
        id: r.id,
        name: r.name,
        roleTitle: r.role_title,
        description: r.description,
        status: r.status,
        allowedTools: JSON.parse(r.allowed_tools_json || '[]') as string[],
        deniedActions: JSON.parse(r.denied_actions_json || '[]') as string[],
        maxConcurrentTasks: r.max_concurrent_tasks,
        dailyCostLimitNgn: r.daily_cost_limit_ngn,
        instructions: r.instructions,
        metrics: {
          completedTasks: cm.completed ?? 0,
          failedTasks: cm.failed ?? 0,
          awaitingApproval: cm.awaiting_approval ?? 0,
          totalTokensUsed: usage.tokens,
          estimatedCostUsd: Number(usage.cost.toFixed(6)),
        },
        currentAssignment: activeTask?.objective ?? null,
      };
    });

    const perms = db.raw.prepare('SELECT * FROM agent_permissions ORDER BY agent_id, permission').all();
    return c.json({ agents, permissions: perms });
  });

  api.get('/agents/messages', (c) => {
    const messages = db.raw.prepare('SELECT * FROM agent_messages ORDER BY created_at DESC LIMIT 100').all();
    return c.json({ messages });
  });

  // Activity & Audit Logs
  api.get('/activity', (c) => {
    const executionLogs = db.raw.prepare('SELECT * FROM execution_logs ORDER BY created_at DESC LIMIT 120').all();
    const auditEvents = db.raw.prepare('SELECT * FROM audit_events ORDER BY created_at DESC LIMIT 120').all();
    const notifications = db.raw.prepare('SELECT * FROM notifications ORDER BY created_at DESC LIMIT 50').all();
    return c.json({ executionLogs, auditEvents, notifications });
  });

  // CARAVAN Workspace
  api.get('/caravan/overview', (c) => {
    const ws = db.raw.prepare('SELECT * FROM business_workspaces WHERE id = ?').get('caravan') as
      | {
          id: string;
          name: string;
          lifecycle_stage: string;
          billing_enabled: number;
          summary: string;
          target_audiences_json: string;
          funding_categories_json: string;
          objectives_json: string;
          revenue_model_proposal: string;
          launch_readiness_json: string;
          updated_at: string;
        }
      | undefined;

    const prospects = db.raw.prepare('SELECT * FROM prospects ORDER BY updated_at DESC').all();
    const funding = db.raw.prepare('SELECT * FROM funding_opportunities ORDER BY updated_at DESC').all();
    const campaigns = db.raw.prepare('SELECT * FROM campaigns ORDER BY updated_at DESC').all();
    const integrations = vault.list().filter((i) =>
      ['caravan_backend', 'supabase', 'cloudflare', 'vercel', 'github'].includes(i.id),
    );

    return c.json({
      workspace: ws
        ? {
            id: ws.id,
            name: ws.name,
            lifecycleStage: ws.lifecycle_stage,
            billingEnabled: ws.billing_enabled === 1,
            summary: ws.summary,
            targetAudiences: JSON.parse(ws.target_audiences_json || '[]'),
            fundingCategories: JSON.parse(ws.funding_categories_json || '[]'),
            objectives: JSON.parse(ws.objectives_json || '[]'),
            revenueModelProposal: ws.revenue_model_proposal,
            launchReadiness: JSON.parse(ws.launch_readiness_json || '[]'),
            updatedAt: ws.updated_at,
          }
        : null,
      analytics: {
        visitors: null,
        registrations: null,
        activeUsers: null,
        conversionRate: null,
        paidCustomers: null,
        revenueNgn: null,
        partnerships: (prospects as Array<{ status: string }>).filter((p) => p.status === 'partnered').length,
        status: 'unavailable',
        note: 'CARAVAN is in pre-launch development with billing disabled. Live analytics appear only after connecting the CARAVAN backend.',
      },
      prospects,
      fundingOpportunities: funding.map((f) => {
        const rec = f as Record<string, unknown>;
        return {
          ...rec,
          applicantCategories: JSON.parse((rec.applicant_categories_json as string) || '[]'),
        };
      }),
      campaigns,
      technicalStatus: integrations,
      financeSummary: finance.getOverview().totals,
    });
  });

  // CARAVAN Prospects CRUD
  api.post('/caravan/prospects', requireRole(['owner', 'adult_authorizer', 'operator']), async (c) => {
    try {
      const body = CreateProspectSchema.parse(await c.req.json());
      const id = uid();
      const ts = nowIso();
      db.raw.prepare(`
        INSERT INTO prospects (
          id, workspace_id, organisation, contact_name, contact_email, category,
          status, notes, source_url, follow_up_date, opted_out, created_at, updated_at
        ) VALUES (?, 'caravan', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        id,
        body.organisation,
        body.contactName,
        body.contactEmail,
        body.category,
        body.optedOut ? 'opted_out' : body.status,
        body.notes,
        body.sourceUrl,
        body.followUpDate ?? null,
        body.optedOut ? 1 : 0,
        ts,
        ts,
      );
      recordAuditEvent(db, {
        actorId: c.get('user').id,
        actorType: 'user',
        action: 'prospect.create',
        resourceType: 'prospect',
        resourceId: id,
        outcome: 'success',
      });
      return c.json({ prospect: db.raw.prepare('SELECT * FROM prospects WHERE id = ?').get(id) }, 201);
    } catch (err) {
      return handleApiError(c, err);
    }
  });

  api.patch('/caravan/prospects/:id/opt-out', requireRole(['owner', 'adult_authorizer', 'operator']), (c) => {
    const id = c.req.param('id');
    const result = db.raw.prepare(
      "UPDATE prospects SET opted_out = 1, status = 'opted_out', updated_at = ? WHERE id = ?",
    ).run(nowIso(), id);
    if (result.changes === 0) {
      return c.json({ error: 'Prospect not found.' }, 404);
    }
    recordAuditEvent(db, {
      actorId: c.get('user').id,
      actorType: 'user',
      action: 'prospect.opt_out',
      resourceType: 'prospect',
      resourceId: id,
      outcome: 'success',
    });
    return c.json({ prospect: db.raw.prepare('SELECT * FROM prospects WHERE id = ?').get(id) });
  });

  // CARAVAN Funding Opportunities CRUD
  api.post('/caravan/funding', requireRole(['owner', 'adult_authorizer', 'operator']), async (c) => {
    try {
      const body = CreateFundingOpportunitySchema.parse(await c.req.json());
      const id = uid();
      const ts = nowIso();
      db.raw.prepare(`
        INSERT INTO funding_opportunities (
          id, workspace_id, title, provider, category, source_url, eligibility,
          applicant_categories_json, deadline, funding_amount, verification_status,
          evidence_notes, created_at, updated_at
        ) VALUES (?, 'caravan', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        id,
        body.title,
        body.provider,
        body.category,
        body.sourceUrl,
        body.eligibility,
        JSON.stringify(body.applicantCategories),
        body.deadline ?? null,
        body.fundingAmount,
        body.verificationStatus,
        body.evidenceNotes,
        ts,
        ts,
      );
      return c.json({ opportunity: db.raw.prepare('SELECT * FROM funding_opportunities WHERE id = ?').get(id) }, 201);
    } catch (err) {
      return handleApiError(c, err);
    }
  });

  // CARAVAN Campaigns CRUD
  api.post('/caravan/campaigns', requireRole(['owner', 'adult_authorizer', 'operator']), async (c) => {
    try {
      const body = CreateCampaignItemSchema.parse(await c.req.json());
      const id = uid();
      const ts = nowIso();
      // External publishing cannot bypass approval
      const safeStatus = body.status === 'published' ? 'review' : body.status;
      db.raw.prepare(`
        INSERT INTO campaigns (
          id, workspace_id, title, channel, content_type, body_draft, scheduled_for, status, created_at, updated_at
        ) VALUES (?, 'caravan', ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(id, body.title, body.channel, body.contentType, body.bodyDraft, body.scheduledFor ?? null, safeStatus, ts, ts);
      return c.json({ campaign: db.raw.prepare('SELECT * FROM campaigns WHERE id = ?').get(id) }, 201);
    } catch (err) {
      return handleApiError(c, err);
    }
  });

  // Memory
  api.get('/memory', (c) => {
    const catParam = c.req.query('category');
    const q = c.req.query('q');
    const parsedCat = catParam ? MemoryCategorySchema.safeParse(catParam) : null;
    const records = memory.list({
      category: parsedCat?.success ? parsedCat.data : undefined,
      query: q,
    });
    const documents = db.raw.prepare('SELECT * FROM knowledge_documents ORDER BY created_at DESC LIMIT 50').all();
    return c.json({ records, documents });
  });

  api.post('/memory', requireRole(['owner', 'adult_authorizer', 'operator']), async (c) => {
    try {
      const body = CreateMemorySchema.parse(await c.req.json());
      const record = memory.create(body, c.get('user').id);
      return c.json({ record }, 201);
    } catch (err) {
      return handleApiError(c, err, 400);
    }
  });

  api.patch('/memory/:id', requireRole(['owner', 'adult_authorizer', 'operator']), async (c) => {
    try {
      const body = UpdateMemorySchema.parse(await c.req.json());
      const record = memory.update(c.req.param('id'), body, c.get('user').id);
      return c.json({ record });
    } catch (err) {
      return handleApiError(c, err, 400);
    }
  });

  api.delete('/memory/:id', (c) => {
    try {
      const user = c.get('user');
      const canDelete = user.role === 'owner' || user.role === 'adult_authorizer' || user.isAdultAuthorizer;
      memory.delete(c.req.param('id'), user.id, canDelete);
      return c.json({ ok: true });
    } catch (err) {
      const msg = (err as Error).message;
      return c.json({ error: msg }, msg.includes('Only owners') ? 403 : 404);
    }
  });

  api.post('/memory/documents', requireRole(['owner', 'adult_authorizer', 'operator']), async (c) => {
    try {
      const body = IngestDocumentSchema.parse(await c.req.json());
      const res = memory.ingestUntrustedDocument({
        title: body.title,
        sourceUrl: body.sourceUrl ?? null,
        content: body.content,
        actorId: c.get('user').id,
      });
      return c.json(res, 201);
    } catch (err) {
      return handleApiError(c, err);
    }
  });

  // Integrations
  api.get('/integrations', (c) => {
    return c.json({ integrations: vault.list() });
  });

  api.post('/integrations/:id/connect', requireRole(['owner', 'adult_authorizer']), async (c) => {
    try {
      const body = ConnectIntegrationSchema.parse(await c.req.json());
      const integration = vault.storeCredentials(
        c.req.param('id'),
        body.credentials,
        body.permissions ?? [],
        c.get('user').id,
      );
      return c.json({ integration });
    } catch (err) {
      return handleApiError(c, err, 400);
    }
  });

  api.post('/integrations/:id/disconnect', requireRole(['owner', 'adult_authorizer']), (c) => {
    try {
      const integration = vault.disconnect(c.req.param('id'), c.get('user').id);
      return c.json({ integration });
    } catch (err) {
      return handleApiError(c, err, 404);
    }
  });

  api.get('/integrations/github/local-inspect', (c) => {
    return c.json({ inspection: vault.inspectLocalRepositoryReadonly() });
  });

  // Finance
  api.get('/finance', (c) => {
    return c.json(finance.getOverview());
  });

  api.post('/finance/expenses', requireRole(['owner', 'adult_authorizer', 'operator']), async (c) => {
    try {
      const body = CreateExpenseSchema.parse(await c.req.json());
      const res = finance.proposeExpense(body, c.get('user').id);
      return c.json(res, res.blocked ? 409 : 201);
    } catch (err) {
      return handleApiError(c, err, 400);
    }
  });

  api.patch('/finance/lines/:id', async (c) => {
    try {
      if (policy.getKillSwitchState().active) {
        return c.json({ error: 'Budget limits cannot be modified while global emergency kill switch is active.' }, 409);
      }
      const user = c.get('user');
      const body = UpdateBudgetLineSchema.parse(await c.req.json());
      const line = finance.updateLineItem(c.req.param('id'), body, user.id, user.isAdultAuthorizer);
      return c.json({ lineItem: line });
    } catch (err) {
      const msg = (err as Error).message;
      return c.json({ error: msg }, msg.includes('authorized adult') ? 403 : 400);
    }
  });

  // Control Center, Approvals, Kill Switch
  api.get('/control', (c) => {
    const user = c.get('user');
    return c.json({
      killSwitch: policy.getKillSwitchState(),
      approvals: engine.listApprovals(),
      agentPermissions: db.raw.prepare('SELECT * FROM agent_permissions ORDER BY agent_id, permission').all(),
      securityEvents: db.raw.prepare(
        "SELECT * FROM audit_events WHERE outcome IN ('denied', 'pending') OR action LIKE 'kill_switch%' ORDER BY created_at DESC LIMIT 60",
      ).all(),
      integrationsHealth: vault.list().map((i) => ({
        id: i.id,
        name: i.name,
        connectionStatus: i.connectionStatus,
        authStatus: i.authStatus,
        capabilityStatus: i.capabilityStatus,
        healthStatus: i.healthStatus,
      })),
      currentUser: user,
      settings: auth.getSettings(user.id),
      masterKeyIsEphemeral: config.masterKeyIsEphemeral,
    });
  });

  api.get('/approvals', (c) => {
    return c.json({ approvals: engine.listApprovals(c.req.query('status') || undefined) });
  });

  api.post('/approvals/:id/decide', async (c) => {
    try {
      const user = c.get('user');
      if (user.role === 'viewer') {
        return c.json({ error: 'Viewer role cannot approve or reject actions.' }, 403);
      }
      const body = ApprovalDecisionSchema.parse(await c.req.json());
      const approval = engine.decideApproval({
        approvalId: c.req.param('id'),
        decision: body.decision,
        reason: body.reason,
        user,
      });
      return c.json({ approval });
    } catch (err) {
      if (err instanceof KillSwitchError || err instanceof PolicyBlockError) {
        return c.json({ error: err.message }, 409);
      }
      const msg = (err as Error).message;
      return c.json({ error: msg }, msg.includes('authorized adult') ? 403 : msg.includes('already been') || msg.includes('conflicted') ? 409 : 400);
    }
  });

  api.post('/control/kill-switch', async (c) => {
    try {
      const user = c.get('user');
      const body = KillSwitchSchema.parse(await c.req.json());
      if (body.active) {
        if (user.role === 'viewer') {
          return c.json({ error: 'Viewer role cannot modify kill switch state.' }, 403);
        }
        const state = policy.activateKillSwitch(user.id, body.reason);
        return c.json({ killSwitch: state });
      }
      const canReactivate = user.role === 'owner' || user.role === 'adult_authorizer' || user.isAdultAuthorizer;
      const state = policy.reactivateFromKillSwitch(user.id, canReactivate, body.reason);
      return c.json({ killSwitch: state });
    } catch (err) {
      const msg = (err as Error).message;
      return c.json({ error: msg }, msg.includes('Only an authorised') ? 403 : 400);
    }
  });

  // Settings
  api.get('/settings', (c) => {
    const user = c.get('user');
    return c.json({
      settings: auth.getSettings(user.id),
      providers: aiRouter.listProviderStatuses(),
      security: {
        masterKeyIsEphemeral: config.masterKeyIsEphemeral,
        cookieSecure: config.cookieSecure,
        postgresConfigured: config.postgresConfigured,
        supabaseConfigured: config.supabaseConfigured,
      },
      user,
    });
  });

  api.patch('/settings', requireRole(['owner', 'adult_authorizer', 'operator']), async (c) => {
    try {
      const body = UpdateSettingsSchema.parse(await c.req.json());
      const settings = auth.updateSettings(c.get('user').id, body);
      return c.json({ settings });
    } catch (err) {
      return handleApiError(c, err);
    }
  });

  app.route('/api/v1', api);

  // Serve built frontend static assets if available
  const clientDist = path.resolve(process.cwd(), 'dist', 'client');
  if (fs.existsSync(clientDist)) {
    app.use('/assets/*', serveStatic({ root: './dist/client' }));
    app.get('*', (c) => {
      if (c.req.path.startsWith('/api/')) {
        return c.json({ error: 'API route not found.' }, 404);
      }
      const htmlPath = path.join(clientDist, 'index.html');
      if (fs.existsSync(htmlPath)) {
        return c.html(fs.readFileSync(htmlPath, 'utf8'));
      }
      return c.text('VANTA client build not found.', 404);
    });
  }

  return { app, ctx };
}

function handleApiError(c: Context<AppEnv>, err: unknown, fallbackStatus: ContentfulStatusCode = 400) {
  if (err instanceof AuthError) {
    return c.json({ error: err.message }, err.statusCode as ContentfulStatusCode);
  }
  if (err && typeof err === 'object' && 'issues' in err && Array.isArray((err as { issues: unknown[] }).issues)) {
    const first = (err as { issues: Array<{ path?: string[]; message?: string }> }).issues[0];
    return c.json({ error: `Validation error: ${first?.path?.join('.') || 'input'} — ${first?.message || 'invalid value'}` }, 400);
  }
  return c.json({ error: (err as Error)?.message || 'Request failed.' }, fallbackStatus);
}
