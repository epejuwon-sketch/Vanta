import { Hono, type Context } from 'hono';
import type { ContentfulStatusCode } from 'hono/utils/http-status';
import { setCookie, deleteCookie } from 'hono/cookie';
import { serveStatic } from '@hono/node-server/serve-static';
import fs from 'node:fs';
import path from 'node:path';
import type { AppConfig } from './config.js';
import { type DatabaseAdapter, nowIso, parseJsonField, uid } from './db/types.js';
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
import {
  searchWebSourcesAndPhotos,
  type RelatedImageItem,
  type WebSourceItem,
} from './ai/webLookup.js';
import {
  JARVIS_SYSTEM_PROMPT,
  isMorningBriefingIntent,
  runJarvisAgentLoop,
  type JarvisToolStep,
} from './ai/jarvisTools.js';
import { IntegrationsVault } from './integrations/vault.js';
import { OAuthLifecycleService } from './integrations/oauthService.js';
import { IntegrationHealthProbeRunner } from './integrations/healthProbe.js';
import { CaravanReadOnlyConnector } from './integrations/caravanConnector.js';
import { CaravanIntelligenceService, type CaravanIntelCategory } from './integrations/caravanIntelligence.js';
import { collectDatabaseDiagnostics } from './db/diagnostics.js';
import { FirestoreCredentialStore, type CredentialPersistence } from './db/firestorePersistence.js';
import { AgentRunner } from './agents/runner.js';
import { AutonomyEngine, KillSwitchError, PolicyBlockError } from './engine/autonomyEngine.js';
import { loadSchedulerConfig, type SchedulerRuntimeConfig } from './engine/schedulerConfig.js';
import { RuntimeMetrics } from './engine/metrics.js';
import { DurableScheduler } from './engine/scheduler.js';
import { WorkerRuntime } from './engine/workerRuntime.js';
import { MemoryService } from './memory/memoryService.js';
import { FinanceService } from './finance/financeService.js';
import { recordAuditEvent } from './audit.js';
import { z } from 'zod';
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

const CreateScheduledJobSchema = z.object({
  workspaceId: z.string().min(1).max(64).optional(),
  name: z.string().min(2).max(140),
  command: z.string().min(3).max(2000),
  mode: z.enum(['observe', 'plan', 'execute', 'optimise', 'escalate']).default('plan'),
  priority: z.enum(['low', 'medium', 'high', 'critical']).default('medium'),
  scheduleType: z.enum(['once', 'interval', 'recurring']),
  runAt: z.string().optional().nullable(),
  intervalSeconds: z.number().int().min(10).max(604_800).optional().nullable(),
  cronExpr: z.string().min(5).max(80).optional().nullable(),
  timezone: z.string().min(1).max(64).default('UTC'),
  misfirePolicy: z.enum(['skip_to_next', 'run_once_latest', 'pause_and_alert']).optional(),
  maxRuns: z.number().int().min(1).max(10_000).optional().nullable(),
  maxRetries: z.number().int().min(0).max(10).optional(),
  retryBackoffSeconds: z.number().int().min(5).max(3600).optional(),
  idempotencyKey: z.string().min(3).max(200).optional(),
});

export interface VantaContext {
  config: AppConfig;
  db: DatabaseAdapter;
  auth: AuthService;
  policy: PolicyEngine;
  aiRouter: AIRouter;
  vault: IntegrationsVault;
  oauth: OAuthLifecycleService;
  healthProbes: IntegrationHealthProbeRunner;
  caravanConnector: CaravanReadOnlyConnector;
  caravanIntelligence: CaravanIntelligenceService;
  agentRunner: AgentRunner;
  engine: AutonomyEngine;
  schedulerConfig: SchedulerRuntimeConfig;
  metrics: RuntimeMetrics;
  scheduler: DurableScheduler;
  workerRuntime: WorkerRuntime;
  memory: MemoryService;
  finance: FinanceService;
  firestoreStore?: CredentialPersistence | null;
  ensureOpenPreviewUser?: () => Promise<import('../shared/types.js').PublicUser>;
}

export function createVantaApp(
  config: AppConfig,
  db: DatabaseAdapter,
  options?: {
    customProviders?: AIProviderAdapter[];
    startWorker?: boolean;
    schedulerConfig?: SchedulerRuntimeConfig;
    firestoreStore?: CredentialPersistence | null;
  },
): { app: Hono<AppEnv>; ctx: VantaContext } {
  const auth = new AuthService(db, config.sessionTtlHours);
  const policy = new PolicyEngine(db);
  const aiRouter = new AIRouter(db, config, options?.customProviders);
  const vault = new IntegrationsVault(db, config.keyring);
  const firestoreStore: CredentialPersistence | null =
    options?.firestoreStore !== undefined
      ? options.firestoreStore
      : config.firestore
        ? new FirestoreCredentialStore(db, {
            projectId: config.firestore.projectId,
            databaseId: config.firestore.databaseId,
          })
        : null;
  if (firestoreStore?.isEnabled()) {
    vault.setPersistence(firestoreStore);
    aiRouter.setVerificationObserver((entry) => firestoreStore.saveProviderVerification(entry));
  }
  const oauth = new OAuthLifecycleService(db, vault, config.oauthClients);
  const healthProbes = new IntegrationHealthProbeRunner(db, vault);
  const caravanConnector = new CaravanReadOnlyConnector({
    baseUrl: config.caravanApi.baseUrl,
    token: config.caravanApi.token,
    requireHttps: config.isProd,
  });
  let caravanOrigin: string | null = null;
  if (config.caravanApi.baseUrl) {
    try {
      caravanOrigin = new URL(config.caravanApi.baseUrl).origin;
    } catch {
      caravanOrigin = null;
    }
  }
  const caravanIntelligence = new CaravanIntelligenceService(
    db,
    caravanConnector,
    {
      healthPath: config.caravanApi.healthPath ?? null,
      opportunitiesPath: config.caravanApi.opportunitiesPath ?? null,
      metricsPath: config.caravanApi.metricsPath ?? null,
    },
    caravanOrigin,
  );
  const agentRunner = new AgentRunner(db, vault, aiRouter);
  const schedulerConfig = options?.schedulerConfig ?? loadSchedulerConfig();
  const metrics = new RuntimeMetrics();
  const engine = new AutonomyEngine(db, policy, aiRouter, agentRunner, {
    workerId: config.workerId,
    leaseDurationMs: schedulerConfig.leaseDurationMs,
    heartbeatIntervalMs: schedulerConfig.heartbeatIntervalMs,
  });
  const scheduler = new DurableScheduler(db, policy, engine, schedulerConfig, metrics);
  const workerRuntime = new WorkerRuntime(
    db,
    policy,
    engine,
    scheduler,
    schedulerConfig,
    metrics,
    config.workerId,
  );
  const memory = new MemoryService(db);
  const finance = new FinanceService(db, policy);

  if (options?.startWorker !== false) {
    void workerRuntime.start();
  }

  const ctx: VantaContext = {
    config,
    db,
    auth,
    policy,
    aiRouter,
    vault,
    oauth,
    healthProbes,
    caravanConnector,
    caravanIntelligence,
    agentRunner,
    engine,
    schedulerConfig,
    metrics,
    scheduler,
    workerRuntime,
    memory,
    finance,
    firestoreStore,
  };
  const app = new Hono<AppEnv>();

  app.use('*', securityHeadersMiddleware());
  app.use('/api/*', rateLimitMiddleware(180, 60_000, config.trustProxy));
  app.use('/api/*', csrfOriginMiddleware(config.allowedOrigins));

  // Public minimal health probe (with query latency, never exposing secrets)
  app.get('/api/v1/health', async (c) => {
    const start = Date.now();
    const dbOk = await db.isHealthy();
    const dbLatencyMs = dbOk ? Date.now() - start : null;
    let killSwitchActive: boolean | null = null;
    if (dbOk) {
      try {
        killSwitchActive = (await policy.getKillSwitchState()).active;
      } catch {
        killSwitchActive = null;
      }
    }
    return c.json(
      {
        status: dbOk ? 'ok' : 'degraded',
        service: 'VANTA OS',
        database: {
          dialect: db.dialect,
          engine: db.dialect === 'postgres' ? 'postgresql (pg pool)' : 'sqlite (node:sqlite)',
          healthy: dbOk,
          latencyMs: dbLatencyMs,
          pool: db.getPoolStats(),
          postgresConfigured: config.postgresConfigured,
        },
        autonomyWorker: {
          workerId: engine.workerId,
          running: workerRuntime.isRunning(),
          draining: workerRuntime.isDraining(),
          activeJobs: workerRuntime.getActiveJobCount(),
          maxConcurrency: schedulerConfig.maxConcurrency,
          workerEnabled: schedulerConfig.workerEnabled,
          schedulerEnabled: schedulerConfig.schedulerEnabled,
          lastTickAt: engine.lastTickAt,
          leaseDurationMs: engine.leaseDurationMs,
        },
        killSwitchActive,
        timestamp: nowIso(),
      },
      dbOk ? 200 : 503,
    );
  });

  const openPreviewActive = Boolean(config.openPreview) && config.vantaEnv !== 'production';
  let previewUserEnsured = false;
  const ensureOpenPreviewUser = async (): Promise<import('../shared/types.js').PublicUser> => {
    const existing = await db.queryOne<{ id: string; email: string; display_name: string; role: import('../shared/types.js').UserRole; is_adult_authorizer: unknown; created_at: unknown }>('SELECT * FROM users WHERE id = ?', ['open-preview-owner']);
    if (!existing && !previewUserEnsured) {
      const ts = nowIso();
      try {
        await db.execute(
          `INSERT INTO users (id, email, password_hash, display_name, role, is_adult_authorizer, created_at)
           VALUES ('open-preview-owner', 'preview@vanta.local', 'disabled-open-preview', 'VANTA User', 'owner', ?, ?)`,
          [db.toBool(false), ts],
        );
        await db.execute(
          `INSERT INTO user_settings (user_id, preferred_provider, preferred_model, updated_at)
           VALUES ('open-preview-owner', 'gemini', 'gemini-3.5-flash-lite', ?)`,
          [ts],
        );
      } catch {
        // Ignore concurrent duplicate insert
      }
      previewUserEnsured = true;
    }
    return {
      id: 'open-preview-owner',
      email: 'preview@vanta.local',
      displayName: 'VANTA User',
      role: 'owner',
      isAdultAuthorizer: false,
      createdAt: existing ? db.toIso(existing.created_at) ?? nowIso() : nowIso(),
      lastLoginAt: null,
    };
  };
  ctx.ensureOpenPreviewUser = ensureOpenPreviewUser;

  // Auth status (public)
  app.get('/api/v1/auth/status', async (c) => {
    const token = extractToken(c);
    const user = await auth.getUserBySessionToken(token);
    if (!user && openPreviewActive) {
      const previewUser = await ensureOpenPreviewUser();
      return c.json({
        needsInitialSetup: false,
        authenticated: true,
        authBypassed: true,
        user: previewUser,
      });
    }
    return c.json({
      needsInitialSetup: (await auth.userCount()) === 0,
      authenticated: Boolean(user),
      authBypassed: false,
      user,
    });
  });

  app.post('/api/v1/auth/setup', async (c) => {
    try {
      const body = RegisterSchema.parse(await c.req.json());
      const { user, sessionToken } = await auth.registerInitialOwner(body);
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
      const { user, sessionToken } = await auth.login({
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

  app.post('/api/v1/auth/logout', async (c) => {
    const token = extractToken(c);
    await auth.logout(token);
    deleteCookie(c, SESSION_COOKIE_NAME, { path: '/' });
    return c.json({ ok: true });
  });

  // Protected API routes (in non-production open-preview mode, binds benign non-adult preview owner)
  const api = new Hono<AppEnv>();
  if (openPreviewActive) {
    api.use('*', async (c, next) => {
      const token = extractToken(c);
      const user = await auth.getUserBySessionToken(token);
      if (user && token) {
        c.set('user', user);
        c.set('sessionToken', token);
      } else {
        c.set('user', await ensureOpenPreviewUser());
        c.set('sessionToken', 'open-preview');
      }
      await next();
    });
  } else {
    api.use('*', requireAuth(auth));
  }

  api.get('/overview', async (c) => {
    const killSwitch = await policy.getKillSwitchState();
    const taskCounts = await db.query<{ status: string; cnt: unknown }>(
      'SELECT status, COUNT(*) AS cnt FROM tasks GROUP BY status',
    );
    const countMap = Object.fromEntries(taskCounts.map((r) => [r.status, db.toNum(r.cnt)]));
    const pendingApprovals = db.toNum(
      (await db.queryOne<{ cnt: unknown }>("SELECT COUNT(*) AS cnt FROM approvals WHERE status = 'pending'"))?.cnt,
    );
    const activeAgents = db.toNum(
      (await db.queryOne<{ cnt: unknown }>("SELECT COUNT(*) AS cnt FROM agents WHERE status = 'active'"))?.cnt,
    );
    const totalAgents = db.toNum((await db.queryOne<{ cnt: unknown }>('SELECT COUNT(*) AS cnt FROM agents'))?.cnt);
    const memoryCount = db.toNum((await db.queryOne<{ cnt: unknown }>('SELECT COUNT(*) AS cnt FROM memory_records'))?.cnt);
    const fundingCount = db.toNum(
      (await db.queryOne<{ cnt: unknown }>('SELECT COUNT(*) AS cnt FROM funding_opportunities'))?.cnt,
    );
    const prospectCount = db.toNum((await db.queryOne<{ cnt: unknown }>('SELECT COUNT(*) AS cnt FROM prospects'))?.cnt);
    const notifications = await db.query('SELECT * FROM notifications ORDER BY created_at DESC LIMIT 6');
    const providers = aiRouter.listProviderStatuses();
    const liveLlmConfigured = providers.some((p) => p.id !== 'local_rule_planner' && p.configured);
    const fin = await finance.getOverview();
    const dbOk = await db.isHealthy();

    return c.json({
      systemStatus: killSwitch.active ? 'stopped' : dbOk ? 'operational' : 'degraded',
      killSwitch,
      runtimeHonesty: {
        continuousExecution: engine.isRunning()
          ? `In-process worker (${engine.workerId}) active with durable task leasing while this server stays running. 24/7 operation requires persistent host/scheduler infrastructure.`
          : 'Background worker stopped.',
        liveLlmConfigured,
        databaseMode:
          db.dialect === 'postgres'
            ? 'PostgreSQL runtime adapter active (pooled, advisory locks, FOR UPDATE SKIP LOCKED).'
            : 'Local persistent SQLite (WAL mode). Set DATABASE_URL to activate PostgreSQL runtime adapter.',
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

  api.post('/command', async (c) => {
    try {
      const user = c.get('user');
      if (user.role === 'viewer') {
        return c.json({ error: 'Viewer role cannot issue executive commands.' }, 403);
      }
      const body = CommandInputSchema.parse(await c.req.json());
      const settings = await auth.getSettings(user.id);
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

  api.get('/tasks', async (c) => {
    return c.json({ tasks: await engine.listTasks(100) });
  });

  api.get('/tasks/:id', async (c) => {
    const task = await engine.getTaskWithSteps(c.req.param('id'));
    if (!task) return c.json({ error: 'Task not found.' }, 404);
    return c.json({ task });
  });

  api.post('/tasks/:id/cancel', requireRole(['owner', 'adult_authorizer', 'operator']), async (c) => {
    try {
      const task = await engine.cancelTask(c.req.param('id'), c.get('user').id);
      return c.json({ task });
    } catch (err) {
      return handleApiError(c, err);
    }
  });

  api.get('/agents', async (c) => {
    const rows = await db.query<{
      id: AgentSummary['id'];
      name: string;
      role_title: string;
      description: string;
      status: AgentSummary['status'];
      instructions: string;
      allowed_tools_json: unknown;
      denied_actions_json: unknown;
      max_concurrent_tasks: unknown;
      daily_cost_limit_ngn: unknown;
    }>('SELECT * FROM agents ORDER BY name ASC');

    const agents: AgentSummary[] = [];
    for (const r of rows) {
      const counts = await db.query<{ status: string; c: unknown }>(
        'SELECT status, COUNT(*) AS c FROM tasks WHERE assigned_agent_id = ? GROUP BY status',
        [r.id],
      );
      const cm = Object.fromEntries(counts.map((x) => [x.status, db.toNum(x.c)]));
      const activeTask = await db.queryOne<{ objective: string }>(
        `SELECT objective FROM tasks
         WHERE assigned_agent_id = ? AND status IN ('running', 'queued', 'awaiting_approval')
         ORDER BY updated_at DESC LIMIT 1`,
        [r.id],
      );
      const usage = await db.queryOne<{ tokens: unknown; cost: unknown }>(
        `SELECT COALESCE(SUM(input_tokens + output_tokens), 0) AS tokens, COALESCE(SUM(estimated_cost_usd), 0) AS cost
         FROM usage_records WHERE agent_id = ?`,
        [r.id],
      );

      agents.push({
        id: r.id,
        name: r.name,
        roleTitle: r.role_title,
        description: r.description,
        status: r.status,
        allowedTools: parseJsonField<string[]>(r.allowed_tools_json, []),
        deniedActions: parseJsonField<string[]>(r.denied_actions_json, []),
        maxConcurrentTasks: db.toNum(r.max_concurrent_tasks),
        dailyCostLimitNgn: db.toNum(r.daily_cost_limit_ngn),
        instructions: r.instructions,
        metrics: {
          completedTasks: cm.completed ?? 0,
          failedTasks: cm.failed ?? 0,
          awaitingApproval: cm.awaiting_approval ?? 0,
          totalTokensUsed: db.toNum(usage?.tokens),
          estimatedCostUsd: Number(db.toNum(usage?.cost).toFixed(6)),
        },
        currentAssignment: activeTask?.objective ?? null,
      });
    }

    const perms = await db.query('SELECT * FROM agent_permissions ORDER BY agent_id, permission');
    return c.json({ agents, permissions: perms });
  });

  api.get('/agents/messages', async (c) => {
    const messages = await db.query('SELECT * FROM agent_messages ORDER BY created_at DESC LIMIT 100');
    return c.json({ messages });
  });

  api.get('/activity', async (c) => {
    const executionLogs = await db.query('SELECT * FROM execution_logs ORDER BY created_at DESC LIMIT 120');
    const auditEvents = await db.query('SELECT * FROM audit_events ORDER BY created_at DESC LIMIT 120');
    const notifications = await db.query('SELECT * FROM notifications ORDER BY created_at DESC LIMIT 50');
    return c.json({ executionLogs, auditEvents, notifications });
  });

  api.get('/caravan/overview', async (c) => {
    const ws = await db.queryOne<{
      id: string;
      name: string;
      lifecycle_stage: string;
      billing_enabled: unknown;
      summary: string;
      target_audiences_json: unknown;
      funding_categories_json: unknown;
      objectives_json: unknown;
      revenue_model_proposal: string;
      launch_readiness_json: unknown;
      updated_at: unknown;
    }>('SELECT * FROM business_workspaces WHERE id = ?', ['caravan']);

    const prospects = await db.query<Record<string, unknown>>('SELECT * FROM prospects ORDER BY updated_at DESC');
    const funding = await db.query<Record<string, unknown>>('SELECT * FROM funding_opportunities ORDER BY updated_at DESC');
    const campaigns = await db.query<Record<string, unknown>>('SELECT * FROM campaigns ORDER BY updated_at DESC');
    const integrations = (await vault.list()).filter((i) =>
      ['caravan_backend', 'supabase', 'cloudflare', 'vercel', 'github'].includes(i.id),
    );

    return c.json({
      workspace: ws
        ? {
            id: ws.id,
            name: ws.name,
            lifecycleStage: ws.lifecycle_stage,
            billingEnabled: db.fromBool(ws.billing_enabled),
            summary: ws.summary,
            targetAudiences: parseJsonField(ws.target_audiences_json, []),
            fundingCategories: parseJsonField(ws.funding_categories_json, []),
            objectives: parseJsonField(ws.objectives_json, []),
            revenueModelProposal: ws.revenue_model_proposal,
            launchReadiness: parseJsonField(ws.launch_readiness_json, []),
            updatedAt: db.toIso(ws.updated_at),
          }
        : null,
      analytics: {
        visitors: null,
        registrations: null,
        activeUsers: null,
        conversionRate: null,
        paidCustomers: null,
        revenueNgn: null,
        partnerships: prospects.filter((p) => p.status === 'partnered').length,
        status: 'unavailable',
        note: 'CARAVAN is in pre-launch development with billing disabled. Live analytics appear only after connecting the CARAVAN backend.',
      },
      prospects,
      fundingOpportunities: funding.map((f) => ({
        ...f,
        applicantCategories: parseJsonField(f.applicant_categories_json, []),
      })),
      campaigns,
      technicalStatus: integrations,
      financeSummary: (await finance.getOverview()).totals,
    });
  });

  api.post('/caravan/prospects', requireRole(['owner', 'adult_authorizer', 'operator']), async (c) => {
    try {
      const body = CreateProspectSchema.parse(await c.req.json());
      const id = uid();
      const ts = nowIso();
      await db.execute(
        `INSERT INTO prospects (
           id, workspace_id, organisation, contact_name, contact_email, category,
           status, notes, source_url, follow_up_date, opted_out, created_at, updated_at
         ) VALUES (?, 'caravan', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          id,
          body.organisation,
          body.contactName,
          body.contactEmail,
          body.category,
          body.optedOut ? 'opted_out' : body.status,
          body.notes,
          body.sourceUrl,
          body.followUpDate ?? null,
          db.toBool(body.optedOut),
          ts,
          ts,
        ],
      );
      await recordAuditEvent(db, {
        actorId: c.get('user').id,
        actorType: 'user',
        action: 'prospect.create',
        resourceType: 'prospect',
        resourceId: id,
        outcome: 'success',
      });
      return c.json({ prospect: await db.queryOne('SELECT * FROM prospects WHERE id = ?', [id]) }, 201);
    } catch (err) {
      return handleApiError(c, err);
    }
  });

  api.patch('/caravan/prospects/:id/opt-out', requireRole(['owner', 'adult_authorizer', 'operator']), async (c) => {
    const id = c.req.param('id');
    const result = await db.execute(
      "UPDATE prospects SET opted_out = ?, status = 'opted_out', updated_at = ? WHERE id = ?",
      [db.toBool(true), nowIso(), id],
    );
    if (result.changes === 0) {
      return c.json({ error: 'Prospect not found.' }, 404);
    }
    await recordAuditEvent(db, {
      actorId: c.get('user').id,
      actorType: 'user',
      action: 'prospect.opt_out',
      resourceType: 'prospect',
      resourceId: id,
      outcome: 'success',
    });
    return c.json({ prospect: await db.queryOne('SELECT * FROM prospects WHERE id = ?', [id]) });
  });

  api.post('/caravan/funding', requireRole(['owner', 'adult_authorizer', 'operator']), async (c) => {
    try {
      const body = CreateFundingOpportunitySchema.parse(await c.req.json());
      const id = uid();
      const ts = nowIso();
      await db.execute(
        `INSERT INTO funding_opportunities (
           id, workspace_id, title, provider, category, source_url, eligibility,
           applicant_categories_json, deadline, funding_amount, verification_status,
           evidence_notes, created_at, updated_at
         ) VALUES (?, 'caravan', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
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
        ],
      );
      return c.json({ opportunity: await db.queryOne('SELECT * FROM funding_opportunities WHERE id = ?', [id]) }, 201);
    } catch (err) {
      return handleApiError(c, err);
    }
  });

  api.post('/caravan/campaigns', requireRole(['owner', 'adult_authorizer', 'operator']), async (c) => {
    try {
      const body = CreateCampaignItemSchema.parse(await c.req.json());
      const id = uid();
      const ts = nowIso();
      const safeStatus = body.status === 'published' ? 'review' : body.status;
      await db.execute(
        `INSERT INTO campaigns (
           id, workspace_id, title, channel, content_type, body_draft, scheduled_for, status, created_at, updated_at
         ) VALUES (?, 'caravan', ?, ?, ?, ?, ?, ?, ?, ?)`,
        [id, body.title, body.channel, body.contentType, body.bodyDraft, body.scheduledFor ?? null, safeStatus, ts, ts],
      );
      return c.json({ campaign: await db.queryOne('SELECT * FROM campaigns WHERE id = ?', [id]) }, 201);
    } catch (err) {
      return handleApiError(c, err);
    }
  });

  api.get('/memory', async (c) => {
    const catParam = c.req.query('category');
    const q = c.req.query('q');
    const parsedCat = catParam ? MemoryCategorySchema.safeParse(catParam) : null;
    const records = await memory.list({
      category: parsedCat?.success ? parsedCat.data : undefined,
      query: q,
    });
    const documents = await db.query('SELECT * FROM knowledge_documents ORDER BY created_at DESC LIMIT 50');
    return c.json({ records, memories: records, documents });
  });

  api.post('/memory', requireRole(['owner', 'adult_authorizer', 'operator']), async (c) => {
    try {
      const body = CreateMemorySchema.parse(await c.req.json());
      const record = await memory.create(body, c.get('user').id);
      return c.json({ record }, 201);
    } catch (err) {
      return handleApiError(c, err, 400);
    }
  });

  api.patch('/memory/:id', requireRole(['owner', 'adult_authorizer', 'operator']), async (c) => {
    try {
      const body = UpdateMemorySchema.parse(await c.req.json());
      const record = await memory.update(c.req.param('id'), body, c.get('user').id);
      return c.json({ record });
    } catch (err) {
      return handleApiError(c, err, 400);
    }
  });

  api.delete('/memory/:id', async (c) => {
    try {
      const user = c.get('user');
      const canDelete = user.role === 'owner' || user.role === 'adult_authorizer' || user.isAdultAuthorizer;
      await memory.delete(c.req.param('id'), user.id, canDelete);
      return c.json({ ok: true });
    } catch (err) {
      const msg = (err as Error).message;
      return c.json({ error: msg }, msg.includes('Only owners') ? 403 : 404);
    }
  });

  api.post('/memory/documents', requireRole(['owner', 'adult_authorizer', 'operator']), async (c) => {
    try {
      const body = IngestDocumentSchema.parse(await c.req.json());
      const res = await memory.ingestUntrustedDocument({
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

  api.get('/integrations', async (c) => {
    return c.json({ integrations: await vault.list() });
  });

  api.post('/integrations/:id/connect', requireRole(['owner', 'adult_authorizer']), async (c) => {
    try {
      const body = ConnectIntegrationSchema.parse(await c.req.json());
      const integration = await vault.storeCredentials(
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

  api.post('/integrations/:id/disconnect', requireRole(['owner', 'adult_authorizer']), async (c) => {
    try {
      const integration = await vault.disconnect(c.req.param('id'), c.get('user').id);
      return c.json({ integration });
    } catch (err) {
      return handleApiError(c, err, 404);
    }
  });

  api.get('/integrations/github/local-inspect', async (c) => {
    return c.json({ inspection: await vault.inspectLocalRepositoryReadonly() });
  });

  // Keyring metadata & safe key rotation (NEVER exposes raw key material)
  api.get('/integrations/keyring', requireRole(['owner', 'adult_authorizer']), (c) => {
    return c.json({
      keyring: vault.getKeyringSummary(),
      ephemeral: config.masterKeyIsEphemeral,
    });
  });

  api.post('/integrations/keyring/rotate', requireRole(['owner', 'adult_authorizer']), async (c) => {
    if ((await policy.getKillSwitchState()).active) {
      return c.json({ error: 'Key rotation cannot run while global emergency kill switch is active.' }, 409);
    }
    const report = await vault.rotateEncryptionKeys(c.get('user').id);
    return c.json({ report }, report.failed === 0 ? 200 : 409);
  });

  api.get('/integrations/keyring/can-retire/:keyId', requireRole(['owner', 'adult_authorizer']), async (c) => {
    return c.json(await vault.canRetireKey(c.req.param('keyId')));
  });

  // Integration health probes (read-only)
  api.get('/integrations/probes/history', async (c) => {
    const history = await db.query('SELECT * FROM health_probe_history ORDER BY checked_at DESC LIMIT 100');
    return c.json({ history });
  });

  api.post('/integrations/probes/run', requireRole(['owner', 'adult_authorizer', 'operator']), async (c) => {
    if ((await policy.getKillSwitchState()).active) {
      return c.json({ error: 'Scheduled probes are paused while global emergency kill switch is active.' }, 409);
    }
    const res = await healthProbes.runDueProbes();
    return c.json(res);
  });

  // Quick Connect: 1-click Google bundle (Gmail + Calendar + Ads) & smart auto-detect token paste
  api.get('/integrations/quick-connect/status', (c) => {
    return c.json({
      ...oauth.getQuickConnectStatus(),
      persistence: firestoreStore?.getStatus() ?? {
        enabled: false,
        backend: 'none' as const,
        projectId: null,
        databaseId: null,
        lastHydratedAt: null,
        lastHydratedCount: 0,
        lastSyncAt: null,
        lastError: null,
      },
    });
  });

  api.post('/integrations/oauth/google-bundle/begin', requireRole(['owner', 'adult_authorizer']), async (c) => {
    try {
      const body = (await c.req.json()) as { redirectUri?: string };
      if (!body.redirectUri) return c.json({ error: 'redirectUri is required.' }, 400);
      return c.json(await oauth.beginGoogleBundle({ userId: c.get('user').id, redirectUri: body.redirectUri }));
    } catch (err) {
      return handleApiError(c, err, 400);
    }
  });

  api.post('/integrations/oauth/google-bundle/callback', requireRole(['owner', 'adult_authorizer']), async (c) => {
    try {
      const body = (await c.req.json()) as { code?: string; state?: string };
      if (!body.code || !body.state) return c.json({ error: 'code and state are required.' }, 400);
      return c.json(await oauth.handleGoogleBundleCallback({ code: body.code, state: body.state, userId: c.get('user').id }));
    } catch (err) {
      return handleApiError(c, err, 400);
    }
  });

  api.post('/integrations/quick-connect', requireRole(['owner', 'adult_authorizer']), async (c) => {
    try {
      const body = (await c.req.json()) as { secret?: string; targetId?: string };
      const raw = (body.secret ?? '').trim();
      if (raw.length < 8) {
        return c.json({ error: 'Paste a valid API key, access token, or HTTPS endpoint.' }, 400);
      }

      // Auto-detect service strictly by known official key/token prefixes
      let detectedTarget = (body.targetId ?? '').trim().toLowerCase();
      let detectedKind: 'ai' | 'integration' = 'integration';
      let detectedLabel = '';

      if (!detectedTarget || detectedTarget === 'auto') {
        if (/^AIza[0-9A-Za-z_-]{20,}$/.test(raw)) {
          detectedTarget = 'gemini';
          detectedKind = 'ai';
          detectedLabel = 'Google Gemini';
        } else if (/^sk-ant-[0-9A-Za-z_-]{20,}$/.test(raw)) {
          detectedTarget = 'anthropic';
          detectedKind = 'ai';
          detectedLabel = 'Anthropic Claude';
        } else if (/^sk-(?:proj-)?[0-9A-Za-z_-]{20,}$/.test(raw)) {
          detectedTarget = 'openai';
          detectedKind = 'ai';
          detectedLabel = 'OpenAI';
        } else if (/^(?:ghp_|github_pat_|gho_)[0-9A-Za-z_]{16,}$/.test(raw)) {
          detectedTarget = 'github';
          detectedKind = 'integration';
          detectedLabel = 'GitHub';
        } else if (/^sbp_[0-9A-Za-z]{16,}$/.test(raw)) {
          detectedTarget = 'supabase';
          detectedKind = 'integration';
          detectedLabel = 'Supabase';
        } else if (/^EAA[0-9A-Za-z]{20,}$/.test(raw)) {
          detectedTarget = 'meta_ads';
          detectedKind = 'integration';
          detectedLabel = 'Meta Ads';
        } else {
          return c.json(
            {
              error:
                'Could not auto-detect this key format. Pick the service from the dropdown beside the paste box and try again.',
              needsSelection: true,
            },
            400,
          );
        }
      } else if (detectedTarget === 'gemini' || detectedTarget === 'openai' || detectedTarget === 'anthropic') {
        detectedKind = 'ai';
        detectedLabel =
          detectedTarget === 'gemini' ? 'Google Gemini' : detectedTarget === 'openai' ? 'OpenAI' : 'Anthropic Claude';
      } else {
        detectedLabel = detectedTarget;
      }

      if (detectedKind === 'ai' && (detectedTarget === 'gemini' || detectedTarget === 'openai' || detectedTarget === 'anthropic')) {
        await vault.storeAiProviderKey(detectedTarget, raw, c.get('user').id);
        aiRouter.setProviderApiKey(detectedTarget, raw);
        let verification = null;
        if (detectedTarget === 'gemini' && !(await policy.getKillSwitchState()).active) {
          verification = await aiRouter.verifyProviderLive('gemini', c.get('user').id, {
            mode: 'metadata_health_check',
          });
        }
        return c.json({
          ok: true,
          kind: 'ai',
          targetId: detectedTarget,
          label: detectedLabel,
          verification,
          message: `${detectedLabel} connected and encrypted in your vault.`,
        });
      }

      await vault.storeCredentials(detectedTarget, { token: raw }, ['read'], c.get('user').id);
      return c.json({
        ok: true,
        kind: 'integration',
        targetId: detectedTarget,
        label: detectedLabel,
        message: `${detectedLabel} token encrypted in your vault (read-only). Run a Health Probe to verify live access.`,
      });
    } catch (err) {
      return handleApiError(c, err, 400);
    }
  });

  // OAuth 2.0 lifecycle (read-only scopes only in v0.3)
  api.post('/integrations/:id/oauth/begin', requireRole(['owner', 'adult_authorizer']), async (c) => {
    try {
      const body = (await c.req.json()) as { redirectUri?: string };
      if (!body.redirectUri) return c.json({ error: 'redirectUri is required.' }, 400);
      const res = await oauth.beginAuthorization({
        integrationId: c.req.param('id'),
        userId: c.get('user').id,
        redirectUri: body.redirectUri,
      });
      return c.json(res);
    } catch (err) {
      return handleApiError(c, err, 400);
    }
  });

  api.post('/integrations/:id/oauth/callback', requireRole(['owner', 'adult_authorizer']), async (c) => {
    try {
      const body = (await c.req.json()) as { code?: string; state?: string };
      if (!body.code || !body.state) return c.json({ error: 'code and state are required.' }, 400);
      const res = await oauth.handleCallback({
        integrationId: c.req.param('id'),
        code: body.code,
        state: body.state,
        userId: c.get('user').id,
      });
      return c.json(res);
    } catch (err) {
      return handleApiError(c, err, 400);
    }
  });

  api.post('/integrations/:id/oauth/refresh', requireRole(['owner', 'adult_authorizer']), async (c) => {
    try {
      return c.json(await oauth.refreshToken(c.req.param('id'), c.get('user').id));
    } catch (err) {
      return handleApiError(c, err, 400);
    }
  });

  api.post('/integrations/:id/revoke', requireRole(['owner', 'adult_authorizer']), async (c) => {
    try {
      return c.json(await oauth.revokeAndDisconnect(c.req.param('id'), c.get('user').id));
    } catch (err) {
      return handleApiError(c, err, 400);
    }
  });

  api.get('/caravan/connector-status', (c) => {
    return c.json({
      configured: caravanConnector.isConfigured(),
      mode: 'read_only',
      capabilityStatus: caravanConnector.isConfigured() ? 'partially_operational' : 'awaiting_configuration',
      note: caravanConnector.isConfigured()
        ? 'Read-only CARAVAN connector configured. No write endpoints exist in v0.4.'
        : 'CARAVAN_API_BASE_URL and CARAVAN_API_TOKEN are not configured. No live data fabricated.',
    });
  });

  // v0.4 Integration observability: toggle disabled state & detailed secret-free diagnostics
  api.post('/integrations/:id/toggle', requireRole(['owner', 'adult_authorizer']), async (c) => {
    try {
      const body = (await c.req.json()) as { disabled?: boolean };
      if (typeof body.disabled !== 'boolean') {
        return c.json({ error: 'disabled (boolean) is required.' }, 400);
      }
      const integration = await vault.setDisabled(c.req.param('id'), body.disabled, c.get('user').id);
      return c.json({ integration });
    } catch (err) {
      return handleApiError(c, err, 404);
    }
  });

  api.get('/integrations/:id/diagnostics', async (c) => {
    const diag = await vault.getDiagnostics(c.req.param('id'));
    if (!diag) return c.json({ error: 'Integration not found.' }, 404);
    return c.json(diag);
  });

  const CHAT_ASSISTANTS: Array<{ id: string; name: string; badge: string; systemPrompt: string }> = [
    {
      id: 'vanta',
      name: 'VANTA',
      badge: 'General AI',
      systemPrompt:
        'You are VANTA, a calm, clear, deeply helpful AI assistant (similar to ChatGPT) built inside the CARAVAN workspace. Answer any question naturally and directly — writing, coding, brainstorming, research, planning, learning, or CARAVAN strategy. Use clean Markdown (headings, short lists, fenced code blocks when helpful). Never fabricate analytics or claim CARAVAN is publicly launched or generating revenue unless verified facts are provided.',
    },
    {
      id: 'growth',
      name: 'Growth',
      badge: 'Growth Intelligence',
      systemPrompt:
        'You are VANTA Growth Intelligence Agent. Help with market research, customer acquisition, growth experiments, funnel diagnosis, KPIs, and CARAVAN growth planning. Stay practical, crisp, and honest about unavailable metrics.',
    },
    {
      id: 'sales',
      name: 'Sales & Partners',
      badge: 'Outreach',
      systemPrompt:
        'You are VANTA Sales & Partnerships Agent. Draft sharp partner outreach, identify institutional partner types, build follow-up sequences, and respect opt-outs and truthful claims.',
    },
    {
      id: 'marketing',
      name: 'Marketing',
      badge: 'Content & Copy',
      systemPrompt:
        'You are VANTA Marketing & Content Agent. Write crisp social posts, educational guides, landing-page copy, content calendars, and campaign briefs tailored to CARAVAN and general audiences.',
    },
    {
      id: 'research',
      name: 'Research',
      badge: 'Funding & Intel',
      systemPrompt:
        'You are VANTA Research Agent. Synthesise research clearly, distinguish verified facts from assumptions, highlight deadlines/eligibility for grants, scholarships, loans, fellowships, and competitions.',
    },
    {
      id: 'engineering',
      name: 'Engineering',
      badge: 'Code & Systems',
      systemPrompt:
        'You are VANTA Engineering Agent. Help write, debug, review, and architect clean code with concise explanations and runnable examples in fenced Markdown code blocks.',
    },
    {
      id: 'finance',
      name: 'Finance',
      badge: 'Budget & Costs',
      systemPrompt:
        'You are VANTA Finance & Operations Agent. Help plan budgets (such as CARAVAN’s ₦100,000 marketing proposal), forecast costs, and compare unit economics. Never claim to execute payments or transfers.',
    },
    {
      id: 'customer_ops',
      name: 'Support',
      badge: 'Customer Ops',
      systemPrompt:
        'You are VANTA Customer Operations Agent. Draft clear, warm, accurate support replies, FAQs, onboarding messages, and issue summaries.',
    },
    {
      id: 'governance',
      name: 'Security',
      badge: 'Governance',
      systemPrompt:
        'You are VANTA Governance & Security Agent. Review security posture, privacy, permissions, prompt-injection risks, and compliance clearly and pragmatically.',
    },
  ];
  const CHAT_ASSISTANT_MAP = new Map(CHAT_ASSISTANTS.map((a) => [a.id, a]));

  api.get('/chat/meta', async (c) => {
    const [providerKeyMeta, killSwitch, memRow, taskRow, apprRow, schedRow] = await Promise.all([
      vault.listAiProviderKeyMeta(),
      policy.getKillSwitchState(),
      db.queryOne<{ cnt: unknown }>('SELECT COUNT(*) AS cnt FROM memory_records'),
      db.queryOne<{ cnt: unknown }>('SELECT COUNT(*) AS cnt FROM tasks'),
      db.queryOne<{ cnt: unknown }>("SELECT COUNT(*) AS cnt FROM approvals WHERE status = 'pending'"),
      db.queryOne<{ cnt: unknown }>("SELECT COUNT(*) AS cnt FROM scheduled_jobs WHERE status = 'active'").catch(() => ({ cnt: 0 })),
    ]);
    return c.json({
      providers: aiRouter.listProviderStatuses(),
      providerKeyMeta,
      assistants: CHAT_ASSISTANTS.map(({ id, name, badge }) => ({ id, name, badge })),
      killSwitchActive: killSwitch.active,
      masterKeyIsEphemeral: config.masterKeyIsEphemeral,
      postgresConfigured: config.postgresConfigured,
      memoryCount: db.toNum(memRow?.cnt),
      hud: {
        tasksCount: db.toNum(taskRow?.cnt),
        pendingApprovalsCount: db.toNum(apprRow?.cnt),
        activeSchedulesCount: db.toNum(schedRow?.cnt),
        specialistAgentsCount: 8,
      },
    });
  });

  // Restore non-secret browser-mirrored memories after a free-tier container cold restart.
  // Secret & prompt-injection guards in MemoryService.create() remain strictly enforced.
  api.post('/chat/memory/sync', async (c) => {
    const body = (await c.req.json().catch(() => ({}))) as {
      memories?: Array<{ category?: string; title?: string; content?: string }>;
    };
    const items = Array.isArray(body.memories) ? body.memories.slice(0, 100) : [];
    const existing = await memory.list({ limit: 200 });
    const existingKeys = new Set(existing.map((m) => m.content.trim().toLowerCase()));
    let restored = 0;

    for (const item of items) {
      const content = (item.content ?? '').trim();
      if (content.length < 3 || content.length > 1200) continue;
      if (existingKeys.has(content.toLowerCase())) continue;
      const category =
        item.category === 'personal' ||
        item.category === 'business' ||
        item.category === 'operational' ||
        item.category === 'knowledge'
          ? item.category
          : 'personal';
      const title = (item.title ?? '').trim().slice(0, 100) || content.slice(0, 60);
      try {
        await memory.create(
          {
            category,
            title,
            content,
            statementType: 'user_instruction',
            source: 'chat_persistent_memory_sync',
            confidence: 0.9,
            verificationStatus: 'unverified',
            permissions: 'owner',
            tags: ['chat-memory'],
          },
          c.get('user').id,
        );
        existingKeys.add(content.toLowerCase());
        restored += 1;
      } catch {
        // Silently skip entries rejected by secret or injection guards
      }
    }

    const updated = await memory.list({ limit: 200 });
    return c.json({ restored, memories: updated });
  });

  api.get('/chat/conversations', async (c) => {
    const rows = await db.query<{
      id: string;
      title: string;
      assistant_id: string;
      provider_id: string | null;
      model: string | null;
      created_at: unknown;
      updated_at: unknown;
    }>(
      'SELECT id, title, assistant_id, provider_id, model, created_at, updated_at FROM chat_conversations ORDER BY updated_at DESC LIMIT 100',
    );
    return c.json({
      conversations: rows.map((r) => ({
        id: r.id,
        title: r.title,
        assistantId: r.assistant_id,
        providerId: r.provider_id,
        model: r.model,
        createdAt: db.toIso(r.created_at),
        updatedAt: db.toIso(r.updated_at),
      })),
    });
  });

  api.post('/chat/conversations', async (c) => {
    const body = (await c.req.json().catch(() => ({}))) as {
      title?: string;
      assistantId?: string;
      providerId?: string | null;
      model?: string | null;
    };
    const id = uid();
    const ts = nowIso();
    const assistantId = CHAT_ASSISTANT_MAP.has(body.assistantId ?? '') ? (body.assistantId as string) : 'vanta';
    const title = (body.title ?? '').trim().slice(0, 80) || 'New chat';
    await db.execute(
      `INSERT INTO chat_conversations (id, title, assistant_id, provider_id, model, created_by, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      [id, title, assistantId, body.providerId ?? null, body.model ?? null, c.get('user').id, ts, ts],
    );
    return c.json(
      {
        conversation: {
          id,
          title,
          assistantId,
          providerId: body.providerId ?? null,
          model: body.model ?? null,
          createdAt: ts,
          updatedAt: ts,
        },
        messages: [],
      },
      201,
    );
  });

  const ALLOWED_CHAT_MIME_PREFIXES = ['image/', 'audio/', 'video/', 'text/'];
  const ALLOWED_CHAT_MIME_EXACT = new Set([
    'application/pdf',
    'application/json',
    'application/javascript',
    'application/xml',
  ]);
  const MAX_CHAT_ATTACHMENTS = 4;
  const MAX_CHAT_ATTACHMENT_B64_CHARS = 7_000_000; // ~5 MB binary

  function sanitizeAttachments(raw: unknown): Array<{
    name: string;
    mimeType: string;
    sizeBytes: number;
    base64Data: string;
  }> {
    if (!Array.isArray(raw)) return [];
    const out: Array<{ name: string; mimeType: string; sizeBytes: number; base64Data: string }> = [];
    for (const item of raw.slice(0, MAX_CHAT_ATTACHMENTS)) {
      if (!item || typeof item !== 'object') continue;
      const obj = item as Record<string, unknown>;
      const name = String(obj.name ?? 'attachment').trim().slice(0, 120).replace(/[\r\n]/g, '') || 'attachment';
      const mimeType = String(obj.mimeType ?? '').trim().toLowerCase().slice(0, 100);
      const allowed =
        ALLOWED_CHAT_MIME_PREFIXES.some((p) => mimeType.startsWith(p)) || ALLOWED_CHAT_MIME_EXACT.has(mimeType);
      if (!allowed) continue;
      let base64Data = String(obj.base64Data ?? '').trim();
      const commaIdx = base64Data.indexOf(',');
      if (base64Data.startsWith('data:') && commaIdx !== -1) {
        base64Data = base64Data.slice(commaIdx + 1);
      }
      if (!base64Data || base64Data.length > MAX_CHAT_ATTACHMENT_B64_CHARS) continue;
      const sizeBytes = Math.max(0, Math.floor(Number(obj.sizeBytes) || (base64Data.length * 3) / 4));
      out.push({ name, mimeType, sizeBytes, base64Data });
    }
    return out;
  }

  function toStoredAttachments(
    items: Array<{ name: string; mimeType: string; sizeBytes: number; base64Data: string }>,
  ) {
    return items.map((a) => ({
      name: a.name,
      mimeType: a.mimeType,
      sizeBytes: a.sizeBytes,
      kind: a.mimeType.startsWith('image/')
        ? 'image'
        : a.mimeType.startsWith('audio/')
          ? 'audio'
          : a.mimeType.startsWith('video/')
            ? 'video'
            : 'file',
      // Keep stored previews bounded so SQLite stays fast
      previewDataUrl:
        a.mimeType.startsWith('image/') && a.base64Data.length <= 450_000
          ? `data:${a.mimeType};base64,${a.base64Data}`
          : null,
    }));
  }

  function shouldAutoSearchWeb(prompt: string): boolean {
    const clean = prompt.trim().toLowerCase();
    if (clean.length < 6) return false;
    if (/^(hi|hello|hey|yo|thanks|thank you|ok|okay|cool|great|good morning|good evening)\b/.test(clean)) {
      return false;
    }
    if (/^(please\s+|hey vanta[,\s]+|vanta[,\s]+)?(remember|don't forget|save to memory)\b/.test(clean)) {
      return false;
    }
    return /\b(search|website|websites|source|sources|link|links|picture|pictures|photo|photos|image|images|news|latest|today|2025|2026|who is|what is|where is|tell me about|show me|find|look up|history of|explain|guide|grant|grants|scholarship|fellowship|funding|accelerator|nigeria|africa|company|startup|city|country)\b/.test(
      clean,
    );
  }

  function parseImageGenPrompt(prompt: string): string | null {
    const m = prompt
      .trim()
      .match(
        /^(?:please\s+|can you\s+|hey vanta[,\s]+|vanta[,\s]+)?(?:generate|create|draw|make|design|paint|render|illustrate)\s+(?:me\s+)?(?:an?\s+)?(?:image|picture|photo|illustration|artwork|logo|poster|banner|diagram|graphic|wallpaper|icon)\s+(?:of|for|showing|with|depicting)\s+(.{3,500})$/i,
      );
    return m?.[1]?.trim() ?? null;
  }

  function parseSafeJson<T>(raw: unknown, fallback: T): T {
    if (!raw || typeof raw !== 'string') return fallback;
    try {
      return JSON.parse(raw) as T;
    } catch {
      return fallback;
    }
  }

  const FILE_GENERATION_INSTRUCTION =
    '\n\n=== FILE GENERATION & GROUNDING ===\n' +
    'Whenever the user asks you to create, generate, write, build, export, or give them a downloadable file (e.g. HTML, CSS, JS, TS, Python, JSON, CSV, Markdown, TXT, SVG, pitch deck outline, report, checklist), put the COMPLETE file contents inside a fenced code block formatted EXACTLY like:\n' +
    '```file:descriptive-name.ext\n' +
    '<complete file contents here>\n' +
    '```\n' +
    'Use a clean filename with the right extension. VANTA automatically turns ```file:...``` blocks into 1-click downloadable & previewable file cards.\n' +
    'Never invent fake URLs, fake citations, or fake generated images.';

  api.get('/chat/conversations/:id', async (c) => {
    const id = c.req.param('id');
    const conv = await db.queryOne<{
      id: string;
      title: string;
      assistant_id: string;
      provider_id: string | null;
      model: string | null;
      created_at: unknown;
      updated_at: unknown;
    }>('SELECT id, title, assistant_id, provider_id, model, created_at, updated_at FROM chat_conversations WHERE id = ?', [id]);
    if (!conv) return c.json({ error: 'Conversation not found.' }, 404);
    const msgs = await db.query<{
      id: string;
      conversation_id: string;
      role: 'user' | 'assistant';
      content: string;
      assistant_id: string | null;
      provider_id: string | null;
      model: string | null;
      latency_ms: unknown;
      needs_api_key: unknown;
      attachments_json?: string | null;
      sources_json?: string | null;
      media_json?: string | null;
      tool_steps_json?: string | null;
      created_at: unknown;
    }>(
      'SELECT id, conversation_id, role, content, assistant_id, provider_id, model, latency_ms, needs_api_key, attachments_json, sources_json, media_json, tool_steps_json, created_at FROM chat_messages WHERE conversation_id = ? ORDER BY created_at ASC',
      [id],
    );
    return c.json({
      conversation: {
        id: conv.id,
        title: conv.title,
        assistantId: conv.assistant_id,
        providerId: conv.provider_id,
        model: conv.model,
        createdAt: db.toIso(conv.created_at),
        updatedAt: db.toIso(conv.updated_at),
      },
      messages: msgs.map((m) => ({
        id: m.id,
        conversationId: m.conversation_id,
        role: m.role,
        content: m.content,
        assistantId: m.assistant_id,
        providerId: m.provider_id,
        model: m.model,
        latencyMs: m.latency_ms === null || m.latency_ms === undefined ? null : db.toNum(m.latency_ms),
        needsApiKey: db.fromBool(m.needs_api_key),
        attachments: parseSafeJson(m.attachments_json, []),
        sources: parseSafeJson(m.sources_json, null),
        media: parseSafeJson(m.media_json, []),
        toolSteps: parseSafeJson<JarvisToolStep[]>(m.tool_steps_json, []),
        createdAt: db.toIso(m.created_at),
      })),
    });
  });

  api.patch('/chat/conversations/:id', async (c) => {
    const id = c.req.param('id');
    const existing = await db.queryOne<{ id: string }>('SELECT id FROM chat_conversations WHERE id = ?', [id]);
    if (!existing) return c.json({ error: 'Conversation not found.' }, 404);
    const body = (await c.req.json().catch(() => ({}))) as {
      title?: string;
      assistantId?: string;
      providerId?: string | null;
      model?: string | null;
    };
    const updates: string[] = [];
    const params: unknown[] = [];
    if (typeof body.title === 'string' && body.title.trim()) {
      updates.push('title = ?');
      params.push(body.title.trim().slice(0, 80));
    }
    if (body.assistantId && CHAT_ASSISTANT_MAP.has(body.assistantId)) {
      updates.push('assistant_id = ?');
      params.push(body.assistantId);
    }
    if (body.providerId !== undefined) {
      updates.push('provider_id = ?');
      params.push(body.providerId);
    }
    if (body.model !== undefined) {
      updates.push('model = ?');
      params.push(body.model);
    }
    updates.push('updated_at = ?');
    params.push(nowIso(), id);
    await db.execute(`UPDATE chat_conversations SET ${updates.join(', ')} WHERE id = ?`, params);
    return c.json({ ok: true });
  });

  api.delete('/chat/conversations/:id', async (c) => {
    const id = c.req.param('id');
    await db.execute('DELETE FROM chat_conversations WHERE id = ?', [id]);
    return c.json({ ok: true });
  });

  api.post('/chat/media/generate', async (c) => {
    if ((await policy.getKillSwitchState()).active) {
      return c.json({ error: 'Image generation is paused while the emergency stop is active.' }, 409);
    }
    const body = (await c.req.json().catch(() => ({}))) as {
      prompt?: string;
      conversationId?: string;
    };
    const prompt = (body.prompt ?? '').trim();
    if (!prompt) return c.json({ error: 'Please describe the image you want to create.' }, 400);
    if (prompt.length > 2000) return c.json({ error: 'Image prompt is too long (max 2,000 characters).' }, 400);

    try {
      const generated = await aiRouter.generateImage(prompt);
      const mediaItem = {
        kind: 'image' as const,
        mimeType: generated.mimeType,
        dataUrl: generated.dataUrl,
        prompt,
        model: generated.model,
        caption: generated.caption || undefined,
      };
      if (body.conversationId) {
        const conv = await db.queryOne<{ id: string; title: string }>(
          'SELECT id, title FROM chat_conversations WHERE id = ?',
          [body.conversationId],
        );
        if (conv) {
          const userMsgId = uid();
          const assistantMsgId = uid();
          const ts = nowIso();
          const userText = `Generate an image: ${prompt}`;
          const assistantText = generated.caption || `Generated image for **${prompt.slice(0, 120)}**.`;
          await db.execute(
            `INSERT INTO chat_messages (id, conversation_id, role, content, assistant_id, needs_api_key, created_at)
             VALUES (?, ?, 'user', ?, 'vanta', ?, ?)`,
            [userMsgId, conv.id, userText, db.toBool(false), ts],
          );
          await db.execute(
            `INSERT INTO chat_messages (id, conversation_id, role, content, assistant_id, provider_id, model, latency_ms, needs_api_key, media_json, created_at)
             VALUES (?, ?, 'assistant', ?, 'vanta', 'gemini', ?, ?, ?, ?, ?)`,
            [
              assistantMsgId,
              conv.id,
              assistantText,
              generated.model,
              generated.latencyMs,
              db.toBool(false),
              JSON.stringify([mediaItem]),
              ts,
            ],
          );
          const nextTitle = conv.title === 'New chat' ? `Image: ${prompt.slice(0, 44)}` : conv.title;
          await db.execute('UPDATE chat_conversations SET title = ?, updated_at = ? WHERE id = ?', [
            nextTitle,
            ts,
            conv.id,
          ]);
          return c.json({
            media: mediaItem,
            conversationTitle: nextTitle,
            userMessage: {
              id: userMsgId,
              conversationId: conv.id,
              role: 'user',
              content: userText,
              assistantId: 'vanta',
              providerId: null,
              model: null,
              latencyMs: null,
              needsApiKey: false,
              attachments: [],
              sources: null,
              media: [],
              createdAt: ts,
            },
            assistantMessage: {
              id: assistantMsgId,
              conversationId: conv.id,
              role: 'assistant',
              content: assistantText,
              assistantId: 'vanta',
              providerId: 'gemini',
              model: generated.model,
              latencyMs: generated.latencyMs,
              needsApiKey: false,
              attachments: [],
              sources: null,
              media: [mediaItem],
              createdAt: ts,
            },
          });
        }
      }
      return c.json({ media: mediaItem });
    } catch (err) {
      return c.json({ error: (err as Error).message || 'Could not generate image.' }, 502);
    }
  });

  api.post('/chat/conversations/:id/messages', async (c) => {
    const convId = c.req.param('id');
    const conv = await db.queryOne<{ id: string; title: string; assistant_id: string; provider_id: string | null; model: string | null }>(
      'SELECT id, title, assistant_id, provider_id, model FROM chat_conversations WHERE id = ?',
      [convId],
    );
    if (!conv) return c.json({ error: 'Conversation not found.' }, 404);
    if ((await policy.getKillSwitchState()).active) {
      return c.json({ error: 'AI chat is paused while the emergency stop is active.' }, 409);
    }
    const body = (await c.req.json().catch(() => ({}))) as {
      content?: string;
      assistantId?: string;
      providerId?: AIProviderId;
      model?: string;
      attachments?: unknown;
      webSearch?: boolean | 'auto';
    };
    const attachments = sanitizeAttachments(body.attachments);
    const rawContent = (body.content ?? '').trim();
    const content =
      rawContent || (attachments.length > 0 ? `Please analyze the attached file${attachments.length > 1 ? 's' : ''}.` : '');
    if (!content) return c.json({ error: 'Message cannot be empty.' }, 400);
    if (content.length > 16_000) return c.json({ error: 'Message is too long (max 16,000 characters).' }, 400);

    const storedAttachments = toStoredAttachments(attachments);

    const assistantId = CHAT_ASSISTANT_MAP.has(body.assistantId ?? '')
      ? (body.assistantId as string)
      : CHAT_ASSISTANT_MAP.has(conv.assistant_id)
        ? conv.assistant_id
        : 'vanta';
    const assistant = CHAT_ASSISTANT_MAP.get(assistantId) ?? {
      id: 'vanta',
      name: 'VANTA',
      badge: 'General AI',
      systemPrompt: 'You are VANTA, a calm, clear, deeply helpful AI assistant.',
    };

    const userMsgId = uid();
    const userTs = nowIso();
    await db.execute(
      `INSERT INTO chat_messages (id, conversation_id, role, content, assistant_id, needs_api_key, attachments_json, created_at)
       VALUES (?, ?, 'user', ?, ?, ?, ?, ?)`,
      [
        userMsgId,
        convId,
        content,
        assistantId,
        db.toBool(false),
        storedAttachments.length > 0 ? JSON.stringify(storedAttachments) : null,
        userTs,
      ],
    );

    const historyRows = await db.query<{ role: 'user' | 'assistant'; content: string }>(
      'SELECT role, content FROM chat_messages WHERE conversation_id = ? ORDER BY created_at ASC',
      [convId],
    );
    const history = historyRows.slice(-24);

    // Auto-detect explicit "Remember ..." instructions and persist safely via MemoryService
    let savedMemory: { id: string; title: string; content: string; category: string } | null = null;
    const rememberMatch = content.match(
      /^(?:(?:please|hey\s+vanta|vanta)[,\s]+)?(?:always\s+)?(?:remember(?:\s+that)?|don'?t\s+forget(?:\s+that)?|keep\s+in\s+mind(?:\s+that)?|save\s+to\s+memory:?)\s+(.{6,600})$/i,
    );
    const rememberFact = rememberMatch?.[1]?.trim().replace(/[.]+$/, '') ?? '';
    const looksLikeQuestion =
      rememberFact.endsWith('?') || /^(?:when|what|why|how|who|where|did|do|does|if)\b/i.test(rememberFact);

    if (rememberFact && !looksLikeQuestion) {
      try {
        const isBusiness = /\b(caravan|grant|funding|launch|budget|customer|partner|marketing|revenue|platform)\b/i.test(rememberFact);
        const created = await memory.create(
          {
            category: isBusiness ? 'business' : 'personal',
            title: rememberFact.slice(0, 64) + (rememberFact.length > 64 ? '…' : ''),
            content: rememberFact,
            statementType: 'user_instruction',
            source: 'chat_remember_command',
            confidence: 0.95,
            verificationStatus: 'unverified',
            permissions: 'owner',
            tags: ['chat-memory'],
          },
          c.get('user').id,
        );
        savedMemory = {
          id: created.id,
          title: created.title,
          content: created.content,
          category: created.category,
        };
      } catch {
        // Blocked by secret detector or prompt guard — continue normally without storing secrets
      }
    }

    // Load persistent memories (personal + business + query-relevant) to inject into system prompt
    const [coreMemories, queryMemories] = await Promise.all([
      memory.list({ limit: 25 }),
      content.length >= 4 ? memory.list({ query: content.slice(0, 100), limit: 8 }) : Promise.resolve([]),
    ]);
    const memoryMap = new Map<string, { category: string; title: string; content: string }>();
    for (const m of [...queryMemories, ...coreMemories]) {
      if (memoryMap.size >= 25) break;
      if (!memoryMap.has(m.id)) {
        memoryMap.set(m.id, { category: m.category, title: m.title, content: m.content });
      }
    }
    const injectedMemories = Array.from(memoryMap.values());
    let memoryBlock = '';
    if (injectedMemories.length > 0) {
      let totalChars = 0;
      const lines: string[] = [];
      for (const m of injectedMemories) {
        const line = `- [${m.category}] ${m.title}: ${m.content.replace(/\s+/g, ' ').slice(0, 260)}`;
        if (totalChars + line.length > 3500) break;
        lines.push(line);
        totalChars += line.length;
      }
      if (lines.length > 0) {
        memoryBlock =
          '\n\n=== PERSISTENT MEMORY (use naturally when relevant; never invent memories not listed here) ===\n' +
          lines.join('\n') +
          '\n=== END PERSISTENT MEMORY ===';
      }
    }

    // Auto-title conversation on first user message
    const isDefaultTitle = conv.title === 'New chat';
    const nextTitle = isDefaultTitle ? content.replace(/\s+/g, ' ').slice(0, 52) + (content.length > 52 ? '…' : '') : conv.title;

    // Check explicit image-generation intent first
    const imagePrompt = attachments.length === 0 ? parseImageGenPrompt(content) : null;
    const generatedMedia: Array<{
      kind: 'image';
      mimeType: string;
      dataUrl: string;
      prompt: string;
      model: string;
      caption?: string;
    }> = [];
    let imageGenNotice: string | null = null;
    if (imagePrompt) {
      try {
        const gen = await aiRouter.generateImage(imagePrompt);
        generatedMedia.push({
          kind: 'image',
          mimeType: gen.mimeType,
          dataUrl: gen.dataUrl,
          prompt: imagePrompt,
          model: gen.model,
          caption: gen.caption || undefined,
        });
      } catch (err) {
        imageGenNotice = (err as Error).message || 'Image generation is unavailable on the current API key.';
      }
    }

    const doWebSearch =
      body.webSearch === true || (body.webSearch !== false && shouldAutoSearchWeb(content));

    let replyObj: {
      reply: string;
      provider: AIProviderId;
      model: string;
      latencyMs: number;
      needsApiKey: boolean;
      sources: WebSourceItem[];
      searchQueries: string[];
    };
    let toolSteps: JarvisToolStep[] = [];
    let webLookupResult: {
      sources: WebSourceItem[];
      images: RelatedImageItem[];
      searchQueries: string[];
    } = { sources: [], images: [], searchQueries: [] };

    if (generatedMedia.length > 0) {
      replyObj = {
        reply:
          generatedMedia[0]?.caption ||
          `Here's the image I generated for **${imagePrompt?.slice(0, 120)}**.`,
        provider: 'gemini',
        model: generatedMedia[0]?.model ?? 'gemini-nano-banana-3',
        latencyMs: 0,
        needsApiKey: false,
        sources: [],
        searchQueries: [],
      };
      toolSteps.push({
        id: uid(),
        name: 'generate_image',
        label: 'Generated image',
        status: 'completed',
        summary: `Created with ${generatedMedia[0]?.model ?? 'gemini-nano-banana-3'}`,
        latencyMs: 0,
      });
    } else {
      const lookupPromise = doWebSearch
        ? searchWebSourcesAndPhotos(imagePrompt ?? content, 4500)
        : Promise.resolve({ sources: [], images: [], searchQueries: [] });
      const baseSystemPrompt =
        assistantId === 'vanta'
          ? JARVIS_SYSTEM_PROMPT
          : `${assistant.systemPrompt}\n\n${JARVIS_SYSTEM_PROMPT}`;
      const preloadBriefing = isMorningBriefingIntent(content);
      const chatPromise = runJarvisAgentLoop({
        ctx: {
          db,
          policy,
          memory,
          finance,
          agentRunner,
          scheduler,
          aiRouter,
          actorId: c.get('user').id,
          preferredProvider: body.providerId ?? (conv.provider_id as AIProviderId | null) ?? undefined,
          preferredModel: body.model ?? conv.model ?? undefined,
        },
        systemPrompt: baseSystemPrompt + FILE_GENERATION_INSTRUCTION + memoryBlock,
        history,
        attachments,
        enableWebSearch: doWebSearch,
        preloadBriefing,
        maxSteps: 4,
      });

      const [lookupSettled, chatSettled] = await Promise.allSettled([lookupPromise, chatPromise]);
      if (lookupSettled.status === 'fulfilled') {
        webLookupResult = lookupSettled.value;
      }
      if (chatSettled.status === 'rejected') {
        return c.json({ error: (chatSettled.reason as Error).message || 'Could not reach AI provider.' }, 502);
      }
      const jarvisRes = chatSettled.value;
      replyObj = {
        reply: jarvisRes.reply,
        provider: jarvisRes.provider,
        model: jarvisRes.model,
        latencyMs: jarvisRes.latencyMs,
        needsApiKey: jarvisRes.needsApiKey,
        sources: jarvisRes.sources,
        searchQueries: jarvisRes.searchQueries,
      };
      toolSteps = jarvisRes.toolSteps;
      if (jarvisRes.images.length > 0) {
        webLookupResult = {
          ...webLookupResult,
          images: [...jarvisRes.images, ...webLookupResult.images].slice(0, 6),
        };
      }
      if (jarvisRes.generatedMedia.length > 0) {
        generatedMedia.push(...jarvisRes.generatedMedia);
      }
      if (jarvisRes.savedMemory && !savedMemory) {
        savedMemory = jarvisRes.savedMemory;
      }
    }

    if (imageGenNotice && !replyObj.needsApiKey) {
      replyObj = {
        ...replyObj,
        reply: `> **Image generation note:** ${imageGenNotice}\n\n${replyObj.reply}`,
      };
    }

    // If no live AI key is connected yet, still confirm saved memory warmly!
    if (replyObj.needsApiKey && savedMemory) {
      replyObj = {
        ...replyObj,
        reply:
          `Got it — I saved this to your **persistent memory**:\n\n> ${savedMemory.content}\n\n` +
          'I will remember it across all future chats once you connect your AI key via **Add AI Key**.',
      };
    }

    // Merge real grounded web sources (Gemini Search grounding + tool searches + Wikipedia) and real Wikimedia photos
    const mergedWebsites: WebSourceItem[] = [];
    const seenUrls = new Set<string>();
    for (const s of [...replyObj.sources, ...webLookupResult.sources]) {
      if (!s.url || seenUrls.has(s.url)) continue;
      seenUrls.add(s.url);
      mergedWebsites.push(s);
      if (mergedWebsites.length >= 6) break;
    }
    const mergedQueries = Array.from(new Set([...replyObj.searchQueries, ...webLookupResult.searchQueries])).slice(0, 4);
    const sourcesPayload =
      mergedWebsites.length > 0 || webLookupResult.images.length > 0 || mergedQueries.length > 0
        ? {
            websites: mergedWebsites,
            images: webLookupResult.images,
            searchQueries: mergedQueries,
          }
        : null;

    const assistantMsgId = uid();
    const assistantTs = nowIso();
    await db.execute(
      `INSERT INTO chat_messages (
         id, conversation_id, role, content, assistant_id, provider_id, model, latency_ms,
         needs_api_key, sources_json, media_json, tool_steps_json, created_at
       ) VALUES (?, ?, 'assistant', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        assistantMsgId,
        convId,
        replyObj.reply,
        assistantId,
        replyObj.provider,
        replyObj.model,
        replyObj.latencyMs,
        db.toBool(replyObj.needsApiKey),
        sourcesPayload ? JSON.stringify(sourcesPayload) : null,
        generatedMedia.length > 0 ? JSON.stringify(generatedMedia) : null,
        toolSteps.length > 0 ? JSON.stringify(toolSteps) : null,
        assistantTs,
      ],
    );
    await db.execute(
      'UPDATE chat_conversations SET title = ?, assistant_id = ?, updated_at = ? WHERE id = ?',
      [nextTitle, assistantId, assistantTs, convId],
    );

    return c.json({
      conversationTitle: nextTitle,
      userMessage: {
        id: userMsgId,
        conversationId: convId,
        role: 'user',
        content,
        assistantId,
        providerId: null,
        model: null,
        latencyMs: null,
        needsApiKey: false,
        attachments: storedAttachments,
        sources: null,
        media: [],
        toolSteps: [],
        createdAt: userTs,
      },
      assistantMessage: {
        id: assistantMsgId,
        conversationId: convId,
        role: 'assistant',
        content: replyObj.reply,
        assistantId,
        providerId: replyObj.provider,
        model: replyObj.model,
        latencyMs: replyObj.latencyMs,
        needsApiKey: replyObj.needsApiKey,
        attachments: [],
        sources: sourcesPayload,
        media: generatedMedia,
        toolSteps,
        createdAt: assistantTs,
      },
      needsApiKey: replyObj.needsApiKey,
      savedMemory,
      toolSteps,
      usedMemoryCount: injectedMemories.length,
    });
  });

  // v0.4 AI Provider live-verification workflow & verification history
  api.get('/ai/verifications', async (c) => {
    try {
      const rows = await db.query(
        'SELECT * FROM provider_verifications ORDER BY checked_at DESC LIMIT 50',
      );
      return c.json({ verifications: rows });
    } catch {
      return c.json({ verifications: [] });
    }
  });

  api.post('/ai/providers/:id/verify', requireRole(['owner', 'adult_authorizer']), async (c) => {
    if ((await policy.getKillSwitchState()).active) {
      return c.json({ error: 'Live provider verification is paused while global emergency kill switch is active.' }, 409);
    }
    const providerId = c.req.param('id') as AIProviderId;
    if (!['gemini', 'openai', 'anthropic', 'local_rule_planner'].includes(providerId)) {
      return c.json({ error: `Unknown AI provider '${providerId}'.` }, 400);
    }
    let body: { model?: string; mode?: 'metadata_health_check' | 'minimal_prompt_probe' } = {};
    try {
      body = (await c.req.json()) as typeof body;
    } catch {
      body = {};
    }
    const settings = await auth.getSettings(c.get('user').id);
    const result = await aiRouter.verifyProviderLive(providerId, c.get('user').id, {
      model: body.model,
      mode: body.mode ?? 'metadata_health_check',
      dailyAiCostCapUsd:
        typeof settings.dailyAiCostCapUsd === 'number' ? settings.dailyAiCostCapUsd : undefined,
    });
    return c.json({ verification: result }, result.status === 'failed' ? 502 : 200);
  });

  // Save an encrypted AI provider API key (e.g., Google Gemini) into the AES-256-GCM vault and hot-reload AIRouter.
  api.put('/ai/providers/:id/key', requireRole(['owner', 'adult_authorizer']), async (c) => {
    const providerId = c.req.param('id');
    if (providerId !== 'gemini' && providerId !== 'openai' && providerId !== 'anthropic') {
      return c.json({ error: `Unsupported AI provider '${providerId}'. Expected gemini, openai, or anthropic.` }, 400);
    }
    try {
      const body = (await c.req.json()) as { apiKey?: string; verifyNow?: boolean };
      const apiKey = body.apiKey?.trim() ?? '';
      const stored = await vault.storeAiProviderKey(providerId, apiKey, c.get('user').id);
      aiRouter.setProviderApiKey(providerId, apiKey);

      let verification = null;
      if (body.verifyNow !== false && providerId === 'gemini' && !(await policy.getKillSwitchState()).active) {
        verification = await aiRouter.verifyProviderLive(providerId, c.get('user').id, {
          mode: 'metadata_health_check',
        });
      }

      return c.json({
        ok: true,
        providerId,
        keyVersion: stored.keyVersion,
        updatedAt: stored.updatedAt,
        providers: aiRouter.listProviderStatuses(),
        providerKeyMeta: await vault.listAiProviderKeyMeta(),
        verification,
      });
    } catch (err) {
      return c.json({ error: (err as Error).message }, 400);
    }
  });

  api.delete('/ai/providers/:id/key', requireRole(['owner', 'adult_authorizer']), async (c) => {
    const providerId = c.req.param('id');
    if (providerId !== 'gemini' && providerId !== 'openai' && providerId !== 'anthropic') {
      return c.json({ error: `Unsupported AI provider '${providerId}'.` }, 400);
    }
    await vault.removeAiProviderKey(providerId, c.get('user').id);
    aiRouter.setProviderApiKey(providerId, null);
    return c.json({
      ok: true,
      providerId,
      providers: aiRouter.listProviderStatuses(),
      providerKeyMeta: await vault.listAiProviderKeyMeta(),
    });
  });

  // Run any specialist agent directly through PolicyEngine, KillSwitch, and AgentRunner.
  api.post('/agents/:id/run', requireRole(['owner', 'adult_authorizer', 'operator']), async (c) => {
    const agentId = c.req.param('id') as AgentSummary['id'];
    const validAgents = ['growth', 'sales', 'marketing', 'research', 'engineering', 'finance', 'customer_ops', 'governance'];
    if (!validAgents.includes(agentId)) {
      return c.json({ error: `Unknown agent '${agentId}'.` }, 400);
    }
    if ((await policy.getKillSwitchState()).active) {
      return c.json({ error: 'Global emergency kill switch is active. Agent execution is paused.' }, 409);
    }
    try {
      const body = (await c.req.json().catch(() => ({}))) as { prompt?: string };
      const prompt = (body.prompt ?? '').trim() || `Run ${agentId} operational check and CARAVAN briefing`;
      const { inspectUntrustedText } = await import('./policy/promptGuard.js');
      const guard = inspectUntrustedText(prompt);
      if (guard.flagged) {
        await recordAuditEvent(db, {
          actorId: c.get('user').id,
          actorType: 'user',
          action: 'agent.direct_run_blocked_injection',
          resourceType: 'agent',
          resourceId: agentId,
          outcome: 'denied',
          metadata: { reasons: guard.reasons },
        });
        return c.json({ error: `Prompt blocked by injection guard: ${guard.reasons.join('; ')}` }, 400);
      }
      if (/\b(transfer money|send payment|wire funds|purchase|deploy to production|delete database|override policy)\b/i.test(prompt)) {
        await recordAuditEvent(db, {
          actorId: c.get('user').id,
          actorType: 'user',
          action: 'agent.direct_run_blocked_policy',
          resourceType: 'agent',
          resourceId: agentId,
          outcome: 'denied',
        });
        return c.json({ error: 'Restricted action blocked. Use Command Centre so the Policy Engine can route it for approval.' }, 403);
      }
      const taskId = uid();
      const ts = nowIso();
      await db.execute(
        `INSERT INTO tasks (
           id, workspace_id, objective, description, priority, mode, assigned_agent_id,
           status, required_permissions_json, dependencies_json, action_type, risk_tier,
           idempotency_key, planner_provider, classification, verification_status,
           created_by, created_at, updated_at
         ) VALUES (?, 'caravan', ?, ?, 'medium', 'execute', ?, 'running', '[]', '[]', ?, 'low', ?, ?, 'verified_result', 'pending', ?, ?, ?)`,
        [
          taskId,
          prompt.slice(0, 140),
          prompt,
          agentId,
          `${agentId}.direct_run`,
          `direct-${taskId}`,
          aiRouter.listProviderStatuses().find((p) => p.id === 'gemini' && p.configured) ? 'gemini' : 'local_rule_planner',
          c.get('user').id,
          ts,
          ts,
        ],
      );
      const stepResult = await agentRunner.executeStep({
        taskId,
        agentId,
        actionType: `${agentId}.direct_run`,
        title: prompt.slice(0, 140),
        description: prompt,
      });
      await db.execute(
        `UPDATE tasks
         SET status = ?, verification_status = ?, evidence_summary = ?, final_outcome = ?,
             planner_provider = ?, updated_at = ?
         WHERE id = ?`,
        [
          stepResult.success ? 'completed' : 'failed',
          stepResult.success ? 'verified' : 'failed',
          stepResult.evidenceSummary,
          String(stepResult.output.deliverable ?? stepResult.evidenceSummary).slice(0, 4000),
          String(stepResult.output.generatedBy ?? 'local_deterministic').split(':')[0],
          nowIso(),
          taskId,
        ],
      );
      await recordAuditEvent(db, {
        actorId: c.get('user').id,
        actorType: 'user',
        action: 'agent.direct_run',
        resourceType: 'agent',
        resourceId: agentId,
        outcome: stepResult.success ? 'success' : 'failure',
        metadata: { taskId, generatedBy: stepResult.output.generatedBy ?? 'local_deterministic' },
      });
      return c.json({ agentId, taskId, result: stepResult });
    } catch (err) {
      return c.json({ error: (err as Error).message }, 400);
    }
  });

  // v0.4 Hosted database diagnostics (never exposes DATABASE_URL or credentials)
  api.get('/diagnostics/database', requireRole(['owner', 'adult_authorizer', 'operator']), async (c) => {
    const diagnostics = await collectDatabaseDiagnostics(db, config, policy, {
      workerId: engine.workerId,
      leaseDurationMs: engine.leaseDurationMs,
      heartbeatIntervalMs: engine.heartbeatIntervalMs,
    });
    return c.json({ diagnostics });
  });

  // v0.5 Truthful GitHub Actions CI status (AWAITING_CONFIGURATION if unconfigured)
  api.get('/diagnostics/ci', requireRole(['owner', 'adult_authorizer', 'operator']), async (c) => {
    const { fetchCiStatus } = await import('./integrations/ciStatus.js');
    const ci = await fetchCiStatus({
      githubRepo: config.ciConfig?.githubRepo ?? null,
      githubToken: config.ciConfig?.githubToken ?? null,
    });
    return c.json({ ci });
  });

  // v0.5 Full staging verification readiness report (zero secrets ever returned)
  api.get('/diagnostics/readiness', requireRole(['owner', 'adult_authorizer', 'operator']), async (c) => {
    const { fetchCiStatus } = await import('./integrations/ciStatus.js');
    const { buildStartupReadinessReport } = await import('./staging.js');
    const dbDiagnostics = await collectDatabaseDiagnostics(db, config, policy, {
      workerId: engine.workerId,
      leaseDurationMs: engine.leaseDurationMs,
      heartbeatIntervalMs: engine.heartbeatIntervalMs,
    });
    const ciStatus = await fetchCiStatus({
      githubRepo: config.ciConfig?.githubRepo ?? null,
      githubToken: config.ciConfig?.githubToken ?? null,
    });
    const report = buildStartupReadinessReport({
      environment: config.vantaEnv ?? (config.isProd ? 'production' : 'development'),
      config,
      dbDiagnostics,
      aiProviders: aiRouter.listProviderStatuses(),
      integrations: await vault.list(),
      ciStatus,
    });
    return c.json({ report, ciStatus, dbDiagnostics });
  });

  // v0.4 CARAVAN read-only intelligence layer (strictly GET-only, zero invented endpoints)
  api.get('/caravan/intelligence', async (c) => {
    return c.json({
      status: caravanIntelligence.getStatus(),
      snapshots: await caravanIntelligence.listRecentSnapshots(20),
    });
  });

  api.post('/caravan/intelligence/fetch', requireRole(['owner', 'adult_authorizer', 'operator']), async (c) => {
    if ((await policy.getKillSwitchState()).active) {
      return c.json({ error: 'CARAVAN intelligence reads are paused while global emergency kill switch is active.' }, 409);
    }
    const body = (await c.req.json()) as { category?: string };
    const category = body.category as CaravanIntelCategory;
    if (!['health', 'opportunities', 'metrics'].includes(category)) {
      return c.json({ error: "category must be one of 'health', 'opportunities', or 'metrics'." }, 400);
    }
    const result = await caravanIntelligence.fetchCategory(category);
    return c.json({ result }, result.status === 'error' || result.status === 'schema_error' ? 502 : 200);
  });

  api.get('/finance', async (c) => {
    return c.json(await finance.getOverview());
  });

  api.post('/finance/expenses', requireRole(['owner', 'adult_authorizer', 'operator']), async (c) => {
    try {
      const body = CreateExpenseSchema.parse(await c.req.json());
      const res = await finance.proposeExpense(body, c.get('user').id);
      return c.json(res, res.blocked ? 409 : 201);
    } catch (err) {
      return handleApiError(c, err, 400);
    }
  });

  api.patch('/finance/lines/:id', async (c) => {
    try {
      if ((await policy.getKillSwitchState()).active) {
        return c.json({ error: 'Budget limits cannot be modified while global emergency kill switch is active.' }, 409);
      }
      const user = c.get('user');
      const body = UpdateBudgetLineSchema.parse(await c.req.json());
      const line = await finance.updateLineItem(c.req.param('id'), body, user.id, user.isAdultAuthorizer);
      return c.json({ lineItem: line });
    } catch (err) {
      const msg = (err as Error).message;
      return c.json({ error: msg }, msg.includes('authorized adult') ? 403 : 400);
    }
  });

  api.get('/control', async (c) => {
    const user = c.get('user');
    return c.json({
      killSwitch: await policy.getKillSwitchState(),
      approvals: await engine.listApprovals(),
      agentPermissions: await db.query('SELECT * FROM agent_permissions ORDER BY agent_id, permission'),
      securityEvents: await db.query(
        "SELECT * FROM audit_events WHERE outcome IN ('denied', 'pending') OR action LIKE 'kill_switch%' ORDER BY created_at DESC LIMIT 60",
      ),
      integrationsHealth: (await vault.list()).map((i) => ({
        id: i.id,
        name: i.name,
        connectionStatus: i.connectionStatus,
        authStatus: i.authStatus,
        capabilityStatus: i.capabilityStatus,
        healthStatus: i.healthStatus,
      })),
      currentUser: user,
      settings: await auth.getSettings(user.id),
      masterKeyIsEphemeral: config.masterKeyIsEphemeral,
    });
  });

  api.get('/approvals', async (c) => {
    return c.json({ approvals: await engine.listApprovals(c.req.query('status') || undefined) });
  });

  api.post('/approvals/:id/decide', async (c) => {
    try {
      const user = c.get('user');
      if (user.role === 'viewer') {
        return c.json({ error: 'Viewer role cannot approve or reject actions.' }, 403);
      }
      const body = ApprovalDecisionSchema.parse(await c.req.json());
      const approval = await engine.decideApproval({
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
      return c.json(
        { error: msg },
        msg.includes('authorized adult') ? 403 : msg.includes('already been') || msg.includes('conflicted') ? 409 : 400,
      );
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
        const state = await policy.activateKillSwitch(user.id, body.reason);
        return c.json({ killSwitch: state });
      }
      const canReactivate = user.role === 'owner' || user.role === 'adult_authorizer' || user.isAdultAuthorizer;
      const state = await policy.reactivateFromKillSwitch(user.id, canReactivate, body.reason);
      return c.json({ killSwitch: state });
    } catch (err) {
      const msg = (err as Error).message;
      return c.json({ error: msg }, msg.includes('Only an authorised') ? 403 : 400);
    }
  });

  api.get('/settings', async (c) => {
    const user = c.get('user');
    return c.json({
      settings: await auth.getSettings(user.id),
      providers: aiRouter.listProviderStatuses(),
      providerKeyMeta: await vault.listAiProviderKeyMeta(),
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
      const settings = await auth.updateSettings(c.get('user').id, body);
      await firestoreStore?.saveUserSettings(c.get('user').id);
      return c.json({ settings });
    } catch (err) {
      return handleApiError(c, err);
    }
  });

  // v0.7 Persistent scheduler & autonomous worker runtime API
  api.get('/scheduler/overview', async (c) => {
    const [jobs, runs, workers, killSwitch, dbOk, taskRows] = await Promise.all([
      scheduler.listJobs(),
      scheduler.listRuns(undefined, 50),
      workerRuntime.listWorkerHeartbeats(),
      policy.getKillSwitchState(),
      db.isHealthy(),
      db.query<{ status: string; cnt: unknown }>('SELECT status, COUNT(*) AS cnt FROM tasks GROUP BY status'),
    ]);
    const jobCounts = { active: 0, paused: 0, completed: 0, cancelled: 0, dead_letter: 0 };
    for (const j of jobs) {
      jobCounts[j.status] = (jobCounts[j.status] ?? 0) + 1;
    }
    const taskCounts = Object.fromEntries(taskRows.map((r) => [r.status, db.toNum(r.cnt)]));
    return c.json({
      scheduler: {
        enabled: schedulerConfig.schedulerEnabled,
        running: workerRuntime.isRunning(),
        draining: workerRuntime.isDraining(),
        pollIntervalMs: schedulerConfig.pollIntervalMs,
        defaultMisfirePolicy: schedulerConfig.defaultMisfirePolicy,
        misfireGraceMs: schedulerConfig.misfireGraceMs,
        defaultMaxRetries: schedulerConfig.defaultMaxRetries,
        maxExecutionMs: schedulerConfig.maxExecutionMs,
      },
      worker: {
        workerId: workerRuntime.workerId,
        enabled: schedulerConfig.workerEnabled,
        running: workerRuntime.isRunning(),
        draining: workerRuntime.isDraining(),
        activeJobs: workerRuntime.getActiveJobCount(),
        maxConcurrency: schedulerConfig.maxConcurrency,
        leaseDurationMs: schedulerConfig.leaseDurationMs,
        heartbeatIntervalMs: schedulerConfig.heartbeatIntervalMs,
        shutdownTimeoutMs: schedulerConfig.shutdownTimeoutMs,
        lastDbStatus: workerRuntime.getLastDbStatus(),
      },
      database: {
        dialect: db.dialect,
        healthy: dbOk,
      },
      killSwitch,
      jobCounts,
      taskCounts,
      metrics: metrics.snapshot(),
      workers,
      jobs,
      recentRuns: runs,
      hostedContinuousOperation: false,
      statusNote: 'Local runtime only — continuous 24/7 execution requires an authorised, deployed, and monitored hosted worker.',
    });
  });

  api.get('/scheduler/jobs', async (c) => {
    return c.json({ jobs: await scheduler.listJobs() });
  });

  api.post('/scheduler/jobs', requireRole(['owner', 'adult_authorizer', 'operator']), async (c) => {
    try {
      if ((await policy.getKillSwitchState()).active) {
        return c.json({ error: 'Cannot create scheduled jobs while global emergency kill switch is active.' }, 409);
      }
      const body = CreateScheduledJobSchema.parse(await c.req.json());
      const res = await scheduler.createJob({
        ...body,
        createdBy: c.get('user').id,
      });
      return c.json(res, res.duplicate ? 200 : 201);
    } catch (err) {
      return handleApiError(c, err, 400);
    }
  });

  api.post('/scheduler/jobs/:id/pause', requireRole(['owner', 'adult_authorizer', 'operator']), async (c) => {
    try {
      const job = await scheduler.pauseJob(c.req.param('id'), c.get('user').id);
      return c.json({ job });
    } catch (err) {
      const msg = (err as Error).message;
      return c.json({ error: msg }, msg.includes('not found') ? 404 : 400);
    }
  });

  api.post('/scheduler/jobs/:id/resume', requireRole(['owner', 'adult_authorizer', 'operator']), async (c) => {
    try {
      if ((await policy.getKillSwitchState()).active) {
        return c.json({ error: 'Cannot resume scheduled jobs while global emergency kill switch is active.' }, 409);
      }
      const job = await scheduler.resumeJob(c.req.param('id'), c.get('user').id);
      return c.json({ job });
    } catch (err) {
      const msg = (err as Error).message;
      return c.json({ error: msg }, msg.includes('not found') ? 404 : 400);
    }
  });

  api.post('/scheduler/jobs/:id/cancel', requireRole(['owner', 'adult_authorizer', 'operator']), async (c) => {
    try {
      const job = await scheduler.cancelJob(c.req.param('id'), c.get('user').id);
      return c.json({ job });
    } catch (err) {
      const msg = (err as Error).message;
      return c.json({ error: msg }, msg.includes('not found') ? 404 : 400);
    }
  });

  api.post('/scheduler/jobs/:id/requeue', requireRole(['owner', 'adult_authorizer', 'operator']), async (c) => {
    try {
      if ((await policy.getKillSwitchState()).active) {
        return c.json({ error: 'Cannot requeue dead-letter jobs while global emergency kill switch is active.' }, 409);
      }
      const job = await scheduler.requeueDeadLetterJob(c.req.param('id'), c.get('user').id);
      return c.json({ job });
    } catch (err) {
      const msg = (err as Error).message;
      return c.json(
        { error: msg },
        msg.includes('kill switch') ? 409 : msg.includes('not found') ? 404 : 400,
      );
    }
  });

  api.post('/scheduler/tick', requireRole(['owner', 'adult_authorizer', 'operator']), async (c) => {
    if ((await policy.getKillSwitchState()).active) {
      return c.json({ error: 'Scheduler tick blocked while global emergency kill switch is active.' }, 409);
    }
    const result = await workerRuntime.tick();
    return c.json({ result });
  });

  api.get('/scheduler/runs', async (c) => {
    const jobId = c.req.query('jobId') || undefined;
    return c.json({ runs: await scheduler.listRuns(jobId, 100) });
  });

  app.route('/api/v1', api);

  const clientDist = path.resolve(process.cwd(), 'dist', 'client');
  if (fs.existsSync(clientDist)) {
    app.use('/assets/*', serveStatic({ root: './dist/client' }));
    app.get('/vanta-logo.png', serveStatic({ path: './dist/client/vanta-logo.png' }));
    app.get('/favicon.png', serveStatic({ path: './dist/client/favicon.png' }));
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
    return c.json(
      { error: `Validation error: ${first?.path?.join('.') || 'input'} — ${first?.message || 'invalid value'}` },
      400,
    );
  }
  return c.json({ error: (err as Error)?.message || 'Request failed.' }, fallbackStatus);
}
