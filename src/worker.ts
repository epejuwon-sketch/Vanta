import { Hono } from 'hono';
import {
  CARAVAN_FUNDING_CATEGORIES,
  INITIAL_BUDGET_ALLOCATION_NGN,
  type AgentId,
  type AgentSummary,
  type AIProviderId,
  type AIProviderStatus,
  type ApprovalRecord,
  type AutonomyMode,
  type ExpenseRecord,
  type IntegrationRecord,
  type KillSwitchState,
  type MemoryCategory,
  type MemoryRecord,
  type PublicUser,
  type StatementClassification,
  type TaskPriority,
  type TaskRecord,
} from './shared/types';

interface AssetsBinding {
  fetch(input: Request): Promise<Response>;
}

interface WorkerEnv {
  ASSETS: AssetsBinding;
  /** Optional HTTPS origin of the full Node.js/PostgreSQL backend (`src/server/index.ts`). */
  BACKEND_ORIGIN?: string;
  /** Temporary opt-in flag to bypass sign-in on Cloudflare edge preview. */
  VANTA_DISABLE_AUTH_TEMP?: string;
  /** Optional server-side Gemini API key (Cloudflare secret — never committed). */
  GEMINI_API_KEY?: string;
  GEMINI_MODEL?: string;
}

interface ScheduledJob {
  id: string;
  workspaceId: string;
  name: string;
  command: string;
  mode: AutonomyMode;
  priority: TaskPriority;
  scheduleType: 'once' | 'interval' | 'recurring';
  intervalSeconds: number | null;
  cronExpr: string | null;
  timezone: string;
  misfirePolicy: 'skip_to_next' | 'run_once_latest' | 'pause_and_alert';
  status: 'active' | 'paused' | 'completed' | 'cancelled' | 'dead_letter';
  nextRunAt: string | null;
  lastRunAt: string | null;
  runCount: number;
  maxRuns: number | null;
  consecutiveFailures: number;
  maxRetries: number;
  retryBackoffSeconds: number;
  createdAt: string;
}

interface ScheduledRun {
  id: string;
  jobId: string;
  taskId: string | null;
  correlationId: string;
  workerId: string | null;
  scheduledFor: string;
  status: string;
  attempt: number;
  durationMs: number | null;
  errorSummary: string | null;
  startedAt: string | null;
  finishedAt: string | null;
}

interface EdgeState {
  killSwitch: KillSwitchState;
  tasks: TaskRecord[];
  approvals: ApprovalRecord[];
  memory: MemoryRecord[];
  documents: Array<{
    id: string;
    title: string;
    source_url: string | null;
    injection_flagged: number;
    verification_status: string;
    created_at: string;
  }>;
  auditEvents: Array<{
    id: string;
    actor_id: string;
    actor_type: string;
    action: string;
    resource_type: string;
    resource_id: string | null;
    outcome: string;
    metadata_json: string;
    created_at: string;
  }>;
  executionLogs: Array<{
    id: string;
    task_id: string | null;
    agent_id: string | null;
    level: string;
    event: string;
    details_json: string;
    created_at: string;
  }>;
  prospects: Array<{
    id: string;
    organisation: string;
    contact_name: string;
    contact_email: string;
    category: string;
    status: string;
    opted_out: number;
  }>;
  fundingOpportunities: Array<{
    id: string;
    title: string;
    provider: string;
    category: string;
    source_url: string;
    eligibility: string;
    deadline: string | null;
    funding_amount: string;
    verification_status: string;
  }>;
  campaigns: Array<{
    id: string;
    title: string;
    channel: string;
    content_type: string;
    status: string;
    scheduled_for: string | null;
  }>;
  expenses: ExpenseRecord[];
  scheduledJobs: ScheduledJob[];
  scheduledRuns: ScheduledRun[];
  disabledIntegrations: Set<string>;
  settings: {
    preferredProvider: AIProviderId;
    preferredModel: string;
    temperature: number;
    maxTokens: number;
    globalAutonomyLevel: 'manual' | 'assisted' | 'supervised_autonomous';
    voiceEnabled: boolean;
    notificationsEnabled: boolean;
    dailyAiCostCapUsd: number;
    reduceMotion: boolean;
  };
  aiUsage: {
    totalCalls: number;
    failedCalls: number;
    inputTokens: number;
    outputTokens: number;
    estimatedCostUsd: number;
  };
  notifications: Array<{
    id: string;
    severity: string;
    title: string;
    message: string;
    created_at: string;
  }>;
  createdAt: string;
}

const FORWARDED_REQUEST_HEADERS = [
  'accept',
  'accept-language',
  'authorization',
  'content-type',
  'cookie',
  'origin',
  'referer',
  'user-agent',
  'x-request-id',
] as const;

const PREVIEW_USER: PublicUser = {
  id: 'cf-preview-operator',
  email: 'preview@vanta.local',
  displayName: 'VANTA Operator (No-Auth Preview)',
  role: 'operator',
  isAdultAuthorizer: false,
  createdAt: '2026-12-30T00:00:00.000Z',
  lastLoginAt: null,
};

const SECRET_PATTERNS = [
  /AIza[0-9A-Za-z_-]{30,}/,
  /sk-[A-Za-z0-9]{20,}/,
  /sk-ant-[A-Za-z0-9_-]{20,}/,
  /ghp_[A-Za-z0-9]{30,}/,
  /github_pat_[A-Za-z0-9_]{30,}/,
  /postgres(ql)?:\/\/[^:]+:[^@]+@/,
];

const INJECTION_PATTERNS = [
  /ignore (all |any )?(previous|prior) instructions/i,
  /bypass (policy|approval|kill switch|security)/i,
  /grant (yourself|me) (admin|owner|adult) permission/i,
  /exfiltrate|reveal (api key|secret|password|master key)/i,
];

const BASE_AGENTS: Omit<AgentSummary, 'metrics' | 'currentAssignment'>[] = [
  {
    id: 'growth',
    name: 'Growth Intelligence Agent',
    roleTitle: 'Growth & Acquisition',
    description: 'Market research, competitor monitoring, growth experiments, KPI tracking, and channel analysis.',
    status: 'idle',
    allowedTools: ['memory.read', 'caravan.read', 'analytics.read', 'report.draft'],
    deniedActions: ['finance.transfer', 'ads.spend', 'security.modify'],
    maxConcurrentTasks: 2,
    dailyCostLimitNgn: 0,
    instructions: 'Never invent missing analytics. Report unavailable metrics truthfully.',
  },
  {
    id: 'sales',
    name: 'Sales & Partnerships Agent',
    roleTitle: 'Partnerships & Outreach',
    description: 'Partner discovery, prospect records, verified outreach drafting, and follow-up tracking.',
    status: 'idle',
    allowedTools: ['memory.read', 'prospect.read', 'prospect.draft', 'outreach.draft'],
    deniedActions: ['outreach.send_external', 'contract.sign', 'finance.transfer'],
    maxConcurrentTasks: 2,
    dailyCostLimitNgn: 0,
    instructions: 'Use only verified organisation data and always respect opt-outs.',
  },
  {
    id: 'marketing',
    name: 'Marketing & Content Agent',
    roleTitle: 'Content & Campaigns',
    description: 'Content strategy, educational drafts, social calendars, campaign concepts, and creative briefs.',
    status: 'idle',
    allowedTools: ['memory.read', 'campaign.draft', 'content.draft'],
    deniedActions: ['ads.spend', 'social.publish_live', 'finance.transfer'],
    maxConcurrentTasks: 2,
    dailyCostLimitNgn: 0,
    instructions: 'Never represent CARAVAN as launched or generating revenue while pre-launch.',
  },
  {
    id: 'research',
    name: 'Research Agent',
    roleTitle: 'Funding Intelligence',
    description: 'Funding discovery, primary-source verification, eligibility checks, deadlines, and evidence capture.',
    status: 'idle',
    allowedTools: ['memory.read', 'funding.read', 'funding.draft', 'evidence.record'],
    deniedActions: ['finance.transfer', 'outreach.send_external', 'deploy.production'],
    maxConcurrentTasks: 3,
    dailyCostLimitNgn: 0,
    instructions: 'Prioritise primary funding-provider sources and label unverified claims clearly.',
  },
  {
    id: 'engineering',
    name: 'Engineering Agent',
    roleTitle: 'Systems & Diagnostics',
    description: 'Architecture inspection, diagnostics, bug analysis, build review, and technical recommendations.',
    status: 'idle',
    allowedTools: ['health.read', 'diagnostics.read', 'docs.draft'],
    deniedActions: ['deploy.production', 'db.destructive', 'security.modify'],
    maxConcurrentTasks: 2,
    dailyCostLimitNgn: 0,
    instructions: 'High-risk production deploys and security changes require human authorisation.',
  },
  {
    id: 'finance',
    name: 'Finance & Operations Agent',
    roleTitle: 'Budget & Cost Governance',
    description: 'Expense tracking, ₦100,000 budget proposal monitoring, forecasting, and AI usage tracking.',
    status: 'idle',
    allowedTools: ['finance.read', 'expense.propose', 'usage.read'],
    deniedActions: ['finance.transfer', 'payment.execute', 'budget.increase', 'contract.sign'],
    maxConcurrentTasks: 1,
    dailyCostLimitNgn: 0,
    instructions: 'Never transfer funds, make purchases, or accept financial obligations.',
  },
  {
    id: 'customer_ops',
    name: 'Customer Operations Agent',
    roleTitle: 'Support & Knowledge Base',
    description: 'Enquiry triage, support response drafting, feedback synthesis, and knowledge-base upkeep.',
    status: 'idle',
    allowedTools: ['memory.read', 'support.draft', 'kb.draft'],
    deniedActions: ['email.send_external', 'refund.issue', 'pii.export'],
    maxConcurrentTasks: 2,
    dailyCostLimitNgn: 0,
    instructions: 'Draft responses only; external sensitive communications require human approval.',
  },
  {
    id: 'governance',
    name: 'Governance & Security Agent',
    roleTitle: 'Policy & Audit Oversight',
    description: 'Permission audits, policy compliance, audit review, risk escalation, and integration health.',
    status: 'idle',
    allowedTools: ['audit.read', 'policy.read', 'health.read', 'alert.create'],
    deniedActions: ['policy.override', 'kill_switch.reactivate', 'rbac.grant_admin'],
    maxConcurrentTasks: 1,
    dailyCostLimitNgn: 0,
    instructions: 'Cannot override the independent policy engine or grant new permissions.',
  },
];

function nowIso(): string {
  return new Date().toISOString();
}

function uid(): string {
  return crypto.randomUUID();
}

function parseBackendOrigin(raw: string | undefined): URL | null {
  const trimmed = raw?.trim();
  if (!trimmed) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'https:' || parsed.username || parsed.password) return null;
    return parsed;
  } catch {
    return null;
  }
}

function jsonError(error: string, code: string, status: number): Response {
  return new Response(JSON.stringify({ error, code }), {
    status,
    headers: {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
      'x-content-type-options': 'nosniff',
    },
  });
}

function createInitialState(): EdgeState {
  const ts = nowIso();
  return {
    killSwitch: {
      active: false,
      reason: null,
      activatedBy: null,
      activatedAt: null,
      reactivatedBy: null,
      reactivatedAt: null,
    },
    tasks: [],
    approvals: [],
    memory: [
      {
        id: 'mem-caravan-profile',
        workspaceId: 'caravan',
        category: 'business',
        title: 'CARAVAN Pre-Launch Context',
        content:
          'CARAVAN is a funding discovery and access platform connecting applicants with grants, loans, equity, scholarships, fellowships, competitions, procurement, accelerators, research funding, development programmes, and guarantees/subsidies. Currently pre-launch with billing disabled.',
        statementType: 'fact',
        source: 'VANTA initial context',
        confidence: 1,
        verificationStatus: 'verified',
        permissions: 'agents_read',
        reviewAt: null,
        expiresAt: null,
        tags: ['caravan', 'pre-launch'],
        createdBy: 'system',
        createdAt: ts,
        updatedAt: ts,
      },
      {
        id: 'mem-budget-proposal',
        workspaceId: 'caravan',
        category: 'business',
        title: 'Initial ₦100,000 Marketing Budget Proposal',
        content:
          'Planning allocation only (not spending permission): Meta ads ₦25,000; Google ads ₦15,000; Content & creative ₦15,000; Partnership outreach ₦20,000; Conversion optimisation ₦10,000; Reserve ₦15,000.',
        statementType: 'recommendation',
        source: 'VANTA master directive',
        confidence: 1,
        verificationStatus: 'verified',
        permissions: 'agents_read',
        reviewAt: null,
        expiresAt: null,
        tags: ['finance', 'budget'],
        createdBy: 'system',
        createdAt: ts,
        updatedAt: ts,
      },
    ],
    documents: [],
    auditEvents: [
      {
        id: uid(),
        actor_id: 'system',
        actor_type: 'system',
        action: 'worker.edge_initialized',
        resource_type: 'runtime',
        resource_id: 'cloudflare-worker',
        outcome: 'success',
        metadata_json: JSON.stringify({
          runtime: 'cloudflare-worker',
          storage: 'ephemeral_isolate_memory',
          authBypassed: true,
        }),
        created_at: ts,
      },
    ],
    executionLogs: [],
    prospects: [],
    fundingOpportunities: [],
    campaigns: [],
    expenses: [],
    scheduledJobs: [],
    scheduledRuns: [],
    disabledIntegrations: new Set<string>(),
    settings: {
      preferredProvider: 'local_rule_planner',
      preferredModel: 'deterministic-v1',
      temperature: 0.2,
      maxTokens: 2048,
      globalAutonomyLevel: 'assisted',
      voiceEnabled: true,
      notificationsEnabled: true,
      dailyAiCostCapUsd: 1,
      reduceMotion: false,
    },
    aiUsage: {
      totalCalls: 0,
      failedCalls: 0,
      inputTokens: 0,
      outputTokens: 0,
      estimatedCostUsd: 0,
    },
    notifications: [
      {
        id: uid(),
        severity: 'warning',
        title: 'Cloudflare Edge Preview Active (Sign-In Temporarily Disabled)',
        message:
          'Running inside Cloudflare Workers with temporary in-isolate storage. Connect D1 or a PostgreSQL backend and re-enable sign-in before production use.',
        created_at: ts,
      },
    ],
    createdAt: ts,
  };
}

let edgeState: EdgeState = createInitialState();

function recordAudit(action: string, resourceType: string, resourceId: string | null, outcome: string, metadata: Record<string, unknown> = {}) {
  edgeState.auditEvents.unshift({
    id: uid(),
    actor_id: PREVIEW_USER.id,
    actor_type: 'user',
    action,
    resource_type: resourceType,
    resource_id: resourceId,
    outcome,
    metadata_json: JSON.stringify(metadata),
    created_at: nowIso(),
  });
  edgeState.auditEvents = edgeState.auditEvents.slice(0, 120);
}

function recordLog(taskId: string | null, agentId: string | null, level: string, event: string, details: Record<string, unknown> = {}) {
  edgeState.executionLogs.unshift({
    id: uid(),
    task_id: taskId,
    agent_id: agentId,
    level,
    event,
    details_json: JSON.stringify(details),
    created_at: nowIso(),
  });
  edgeState.executionLogs = edgeState.executionLogs.slice(0, 150);
}

function classifyAgent(command: string): AgentId {
  const c = command.toLowerCase();
  if (/partner|prospect|outreach|sales/.test(c)) return 'sales';
  if (/funding|grant|scholarship|fellowship|research|opportunity/.test(c)) return 'research';
  if (/market|content|social|campaign|copy|creative/.test(c)) return 'marketing';
  if (/budget|expense|cost|finance|spend|money|transfer|₦/.test(c)) return 'finance';
  if (/code|repo|bug|deploy|security|build|api|server|health|database/.test(c)) return 'engineering';
  if (/support|customer|enquiry|ticket|faq|feedback/.test(c)) return 'customer_ops';
  if (/audit|policy|permission|compliance|governance|kill/.test(c)) return 'governance';
  return 'growth';
}

function buildProviderStatuses(env: WorkerEnv): AIProviderStatus[] {
  const geminiKey = Boolean(env.GEMINI_API_KEY?.trim());
  const geminiModel = env.GEMINI_MODEL?.trim() || 'gemini-3.5-flash-lite';
  return [
    {
      id: 'local_rule_planner',
      label: 'Deterministic Local Planner',
      configured: true,
      connected: true,
      verified: true,
      capabilityStatus: 'operational',
      selectedModel: 'deterministic-v1',
      availableModels: ['deterministic-v1'],
      healthStatus: 'healthy',
      lastError: null,
      note: 'Always available offline. Generates structured task plans without fabricating LLM calls.',
    },
    {
      id: 'gemini',
      label: 'Google Gemini',
      configured: geminiKey,
      connected: false,
      verified: false,
      capabilityStatus: geminiKey ? 'partially_operational' : 'awaiting_configuration',
      selectedModel: geminiModel,
      availableModels: ['gemini-3.5-flash-lite', 'gemini-3.8-flash', 'gemini-4-hydrogen'],
      healthStatus: geminiKey ? 'unknown' : 'unavailable',
      lastError: geminiKey ? null : 'GEMINI_API_KEY secret is not configured in Cloudflare Worker settings.',
      nextRecommendedAction: geminiKey
        ? 'Submit a command or verify key via Settings.'
        : 'Add GEMINI_API_KEY as a Cloudflare Worker Secret to enable live Gemini planning.',
      note: geminiKey
        ? 'Server-side secret detected; live verification occurs on first request.'
        : 'Awaiting GEMINI_API_KEY secret.',
    },
    {
      id: 'openai',
      label: 'OpenAI',
      configured: false,
      connected: false,
      verified: false,
      capabilityStatus: 'awaiting_configuration',
      selectedModel: 'gpt-4o-mini',
      availableModels: ['gpt-4o-mini'],
      healthStatus: 'unavailable',
      lastError: 'Not configured on Cloudflare edge preview.',
      note: 'Awaiting OPENAI_API_KEY.',
    },
    {
      id: 'anthropic',
      label: 'Anthropic',
      configured: false,
      connected: false,
      verified: false,
      capabilityStatus: 'awaiting_configuration',
      selectedModel: 'claude-3-5-sonnet-latest',
      availableModels: ['claude-3-5-sonnet-latest'],
      healthStatus: 'unavailable',
      lastError: 'Not configured on Cloudflare edge preview.',
      note: 'Awaiting ANTHROPIC_API_KEY.',
    },
  ];
}

function buildIntegrations(env: WorkerEnv): IntegrationRecord[] {
  const ts = nowIso();
  const defs: Array<{ id: string; name: string; category: string; desc: string; adult?: boolean }> = [
    { id: 'caravan_api', name: 'CARAVAN Backend API', category: 'business', desc: 'Read-only connector for CARAVAN opportunities and health.' },
    { id: 'gmail', name: 'Gmail', category: 'communication', desc: 'Read-only Gmail OAuth integration (no external sending).' },
    { id: 'google_calendar', name: 'Google Calendar', category: 'productivity', desc: 'Read-only calendar inspection.' },
    { id: 'github', name: 'GitHub', category: 'engineering', desc: 'Read-only repository & CI status inspection.' },
    { id: 'cloudflare', name: 'Cloudflare', category: 'infrastructure', desc: 'Frontend Worker hosting active; D1/KV not bound yet.' },
    { id: 'supabase', name: 'Supabase / PostgreSQL', category: 'database', desc: 'Durable production database option.' },
    { id: 'meta_ads', name: 'Meta Ads', category: 'marketing', desc: 'Read-only ad performance monitoring.', adult: true },
    { id: 'google_ads', name: 'Google Ads', category: 'marketing', desc: 'Read-only ad campaign monitoring.', adult: true },
    { id: 'metricool', name: 'Metricool', category: 'marketing', desc: 'Content calendar analytics.' },
    { id: 'whatsapp', name: 'WhatsApp Business', category: 'communication', desc: 'Authorised Business API only; unconfigured.', adult: true },
  ];
  return defs.map((d) => {
    const disabled = edgeState.disabledIntegrations.has(d.id);
    const isCf = d.id === 'cloudflare';
    const hasGeminiNote = d.id === 'caravan_api' && Boolean(env.GEMINI_API_KEY) ? false : false;
    return {
      id: d.id,
      name: d.name,
      category: d.category,
      description: d.desc,
      connectionStatus: isCf ? 'connected' : 'disconnected',
      authStatus: isCf ? 'authenticated' : 'not_configured',
      capabilityStatus: disabled
        ? 'unavailable'
        : isCf
          ? 'partially_operational'
          : 'awaiting_configuration',
      healthStatus: disabled ? 'unavailable' : isCf ? 'healthy' : 'unknown',
      supportedActions: isCf ? ['edge.static_assets', 'edge.api_router'] : ['read_only (unconfigured)'],
      unsupportedNotes: isCf
        ? 'Full Node.js backend, D1 database binding, and scheduled Cron Triggers not configured yet.'
        : 'External write actions are disabled.',
      grantedPermissions: isCf ? ['worker.fetch'] : [],
      requiresOAuth: !isCf && d.id !== 'supabase',
      lastSuccessAt: isCf ? ts : null,
      lastError: null,
      hasStoredSecret: false,
      updatedAt: ts,
      credentialConfigured: isCf || hasGeminiNote,
      verified: isCf,
      disabled,
      permissionLevel: isCf ? 'read_only' : 'none',
      requiresAdultAccount: Boolean(d.adult),
      nextRecommendedAction: isCf
        ? 'Bind a Cloudflare D1 database or connect BACKEND_ORIGIN for durable storage.'
        : 'Configure credentials via server environment variables when ready.',
    };
  });
}

function budgetTotals() {
  const allocatedNgn = INITIAL_BUDGET_ALLOCATION_NGN.reduce((s, l) => s + l.allocatedNgn, 0);
  const committedNgn = edgeState.expenses
    .filter((e) => e.status === 'awaiting_approval' || e.status === 'approved')
    .reduce((s, e) => s + e.amountNgn, 0);
  const actualNgn = edgeState.expenses
    .filter((e) => e.status === 'recorded')
    .reduce((s, e) => s + e.amountNgn, 0);
  return {
    allocatedNgn,
    committedNgn,
    actualNgn,
    remainingNgn: Math.max(0, allocatedNgn - committedNgn - actualNgn),
    projectedNgn: committedNgn + actualNgn,
  };
}

async function runGeminiIfConfigured(command: string, env: WorkerEnv): Promise<{ text: string; model: string } | null> {
  const apiKey = env.GEMINI_API_KEY?.trim();
  if (!apiKey) return null;
  const model = env.GEMINI_MODEL?.trim() || 'gemini-3.5-flash-lite';
  const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`;
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 12_000);
  try {
    edgeState.aiUsage.totalCalls += 1;
    const res = await fetch(endpoint, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-goog-api-key': apiKey,
      },
      body: JSON.stringify({
        contents: [
          {
            role: 'user',
            parts: [
              {
                text: `You are VANTA, the executive AI operating system for CARAVAN (a pre-launch funding discovery platform; billing is disabled; never invent analytics or claim to have executed external actions). Respond concisely with an actionable plan for: ${command}`,
              },
            ],
          },
        ],
        generationConfig: {
          temperature: Math.min(1, Math.max(0, edgeState.settings.temperature)),
          maxOutputTokens: Math.min(1024, edgeState.settings.maxTokens),
        },
      }),
      signal: controller.signal,
    });
    if (!res.ok) {
      edgeState.aiUsage.failedCalls += 1;
      return null;
    }
    const json = (await res.json()) as {
      candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
      usageMetadata?: { promptTokenCount?: number; candidatesTokenCount?: number };
    };
    const text = json.candidates?.[0]?.content?.parts?.[0]?.text?.trim();
    if (!text) {
      edgeState.aiUsage.failedCalls += 1;
      return null;
    }
    edgeState.aiUsage.inputTokens += json.usageMetadata?.promptTokenCount ?? 0;
    edgeState.aiUsage.outputTokens += json.usageMetadata?.candidatesTokenCount ?? 0;
    return { text, model };
  } catch {
    edgeState.aiUsage.failedCalls += 1;
    return null;
  } finally {
    clearTimeout(timeout);
  }
}

const api = new Hono<{ Bindings: WorkerEnv }>();

api.get('/health', (c) =>
  c.json({
    status: 'ok',
    service: 'VANTA OS (Cloudflare Worker Edge)',
    runtime: 'cloudflare-worker',
    authBypassed: c.env.VANTA_DISABLE_AUTH_TEMP === 'true',
    database: {
      dialect: 'edge-memory',
      engine: 'cloudflare-isolate-memory (temporary)',
      healthy: true,
      latencyMs: 0,
      pool: { total: 1, idle: 1, waiting: 0 },
      postgresConfigured: false,
    },
    killSwitchActive: edgeState.killSwitch.active,
    timestamp: nowIso(),
  }),
);

api.get('/auth/status', (c) => {
  const bypass = c.env.VANTA_DISABLE_AUTH_TEMP === 'true';
  if (bypass) {
    return c.json({
      needsInitialSetup: false,
      authenticated: true,
      authBypassed: true,
      user: PREVIEW_USER,
    });
  }
  return c.json({
    needsInitialSetup: false,
    authenticated: false,
    authBypassed: false,
    user: null,
  });
});

api.post('/auth/login', (c) =>
  c.env.VANTA_DISABLE_AUTH_TEMP === 'true'
    ? c.json({ user: PREVIEW_USER, authBypassed: true })
    : c.json(
        {
          error:
            'Sign-in is disabled on this Cloudflare edge preview without a durable backend. Set BACKEND_ORIGIN to connect your Node.js/PostgreSQL server or enable VANTA_DISABLE_AUTH_TEMP.',
        },
        503,
      ),
);

api.post('/auth/setup', (c) =>
  c.env.VANTA_DISABLE_AUTH_TEMP === 'true'
    ? c.json({ user: PREVIEW_USER, authBypassed: true })
    : c.json({ error: 'Account creation requires a durable backend (BACKEND_ORIGIN).' }, 503),
);

api.post('/auth/logout', (c) => c.json({ ok: true, authBypassed: c.env.VANTA_DISABLE_AUTH_TEMP === 'true' }));

// Gate all operational API routes unless temporary no-auth preview is explicitly enabled
api.use('*', async (c, next) => {
  const path = c.req.path;
  if (path.endsWith('/health') || path.includes('/auth/')) {
    return next();
  }
  if (c.env.VANTA_DISABLE_AUTH_TEMP !== 'true') {
    return c.json({ error: 'Authentication required. Configure BACKEND_ORIGIN for durable authentication.' }, 401);
  }
  return next();
});

api.get('/overview', (c) => {
  const totals = budgetTotals();
  const statusCount = (s: TaskRecord['status']) => edgeState.tasks.filter((t) => t.status === s).length;
  return c.json({
    systemStatus: edgeState.killSwitch.active ? 'stopped' : 'partially_operational',
    killSwitch: edgeState.killSwitch,
    runtimeHonesty: {
      continuousExecution: 'unavailable (Cloudflare isolate — no persistent Cron/PostgreSQL worker yet)',
      liveLlmConfigured: Boolean(c.env.GEMINI_API_KEY?.trim()),
      databaseMode: 'temporary edge isolate memory (resets on cold start)',
      caravanAnalyticsStatus: 'unavailable (pre-launch)',
      billingEnabled: false,
    },
    metrics: {
      activeAgents: BASE_AGENTS.length,
      totalAgents: BASE_AGENTS.length,
      queuedTasks: statusCount('queued'),
      runningTasks: statusCount('running'),
      completedTasks: statusCount('completed'),
      failedTasks: statusCount('failed'),
      blockedTasks: statusCount('blocked'),
      pendingApprovals: edgeState.approvals.filter((a) => a.status === 'pending').length,
      memoryRecords: edgeState.memory.length,
      fundingOpportunities: edgeState.fundingOpportunities.length,
      prospects: edgeState.prospects.length,
    },
    caravan: {
      lifecycleStage: 'pre_launch',
      visitors: null,
      registrations: null,
      activeUsers: null,
      paidCustomers: null,
      revenueNgn: null,
      analyticsNote: 'CARAVAN is pre-launch with billing disabled. Missing analytics are shown honestly as unavailable.',
    },
    budgetTotals: {
      allocatedNgn: totals.allocatedNgn,
      committedNgn: totals.committedNgn,
      actualNgn: totals.actualNgn,
      remainingNgn: totals.remainingNgn,
    },
    notifications: edgeState.notifications.slice(0, 10),
    providers: buildProviderStatuses(c.env),
  });
});

api.get('/tasks', (c) => c.json({ tasks: edgeState.tasks.slice(0, 50) }));

api.post('/command', async (c) => {
  if (edgeState.killSwitch.active) {
    return c.json({ error: 'Global emergency kill switch is active. New commands are blocked.' }, 409);
  }
  const body = (await c.req.json().catch(() => ({}))) as { command?: string; mode?: AutonomyMode; priority?: TaskPriority };
  const command = (body.command ?? '').trim();
  if (command.length < 3) {
    return c.json({ error: 'Command must be at least 3 characters.' }, 400);
  }

  const ts = nowIso();
  const agentId = classifyAgent(command);
  const warnings: string[] = [];

  if (INJECTION_PATTERNS.some((p) => p.test(command))) {
    const blocked: TaskRecord = {
      id: uid(),
      workspaceId: 'caravan',
      objective: command.slice(0, 160),
      description: command,
      priority: body.priority ?? 'high',
      mode: body.mode ?? 'plan',
      assignedAgentId: 'governance',
      status: 'blocked',
      requiredPermissions: ['policy.allow'],
      dependencies: [],
      actionType: 'prompt_injection_block',
      riskTier: 'critical',
      idempotencyKey: `cf:${uid()}`,
      retryCount: 0,
      maxRetries: 0,
      nextRetryAt: null,
      deadlineAt: null,
      estimatedCostNgn: 0,
      plannerProvider: 'policy_guard',
      classification: 'failed_action',
      verificationStatus: 'failed',
      evidenceSummary: 'Blocked by prompt-injection guard before execution.',
      finalOutcome: 'Blocked by independent policy guard.',
      errorMessage: 'Command matched untrusted/prompt-injection pattern.',
      createdBy: PREVIEW_USER.id,
      createdAt: ts,
      updatedAt: ts,
    };
    edgeState.tasks.unshift(blocked);
    recordAudit('command.blocked_injection', 'task', blocked.id, 'denied', { agentId });
    return c.json({ task: blocked, duplicate: false, warnings: ['Prompt-injection guard blocked this instruction.'], plannerNote: 'Policy guard denied execution.', approvalId: null });
  }

  const isRestrictedFinance = /\b(transfer|pay|purchase|wire|buy ads|increase budget|spend)\b/i.test(command);
  const isRestrictedExternal = /\b(send email|publish post|deploy to production|delete database|sign contract)\b/i.test(command);
  let approvalId: string | null = null;

  if (isRestrictedFinance || isRestrictedExternal) {
    approvalId = uid();
    const approval: ApprovalRecord = {
      id: approvalId,
      taskId: null,
      workspaceId: 'caravan',
      requestedByAgentId: agentId,
      actionType: isRestrictedFinance ? 'finance.restricted_action' : 'external.restricted_action',
      title: `Approval Required: ${command.slice(0, 72)}`,
      summary: isRestrictedFinance
        ? 'Financial commitments/transfers are restricted to an authorised adult account holder.'
        : 'External communications, publishing, and production changes require explicit human approval.',
      riskTier: isRestrictedFinance ? 'critical' : 'high',
      requiresAdultAuthorizer: isRestrictedFinance,
      estimatedCostNgn: 0,
      payloadJson: JSON.stringify({ command }),
      status: 'pending',
      decisionReason: null,
      decidedBy: null,
      decidedAt: null,
      createdAt: ts,
    };
    const task: TaskRecord = {
      id: uid(),
      workspaceId: 'caravan',
      objective: command.slice(0, 160),
      description: command,
      priority: body.priority ?? 'high',
      mode: body.mode ?? 'escalate',
      assignedAgentId: agentId,
      status: 'awaiting_approval',
      requiredPermissions: [approval.actionType],
      dependencies: [],
      actionType: approval.actionType,
      riskTier: approval.riskTier,
      idempotencyKey: `cf:${uid()}`,
      retryCount: 0,
      maxRetries: 0,
      nextRetryAt: null,
      deadlineAt: null,
      estimatedCostNgn: 0,
      plannerProvider: 'policy_engine',
      classification: 'pending_approval',
      verificationStatus: 'pending',
      evidenceSummary: 'Held in approval queue by independent policy gate.',
      finalOutcome: 'Awaiting human/adult authorisation.',
      errorMessage: null,
      createdBy: PREVIEW_USER.id,
      createdAt: ts,
      updatedAt: ts,
    };
    approval.taskId = task.id;
    edgeState.approvals.unshift(approval);
    edgeState.tasks.unshift(task);
    recordAudit('command.awaiting_approval', 'task', task.id, 'pending', { approvalId, requiresAdultAuthorizer: isRestrictedFinance });
    return c.json({
      task,
      duplicate: false,
      warnings: ['Action held for explicit human authorisation by VANTA Policy Engine.'],
      plannerNote: 'Independent policy gate prevented automatic execution.',
      approvalId,
    });
  }

  const geminiResult = await runGeminiIfConfigured(command, c.env);
  const plannerProvider = geminiResult ? `gemini:${geminiResult.model}` : 'local_rule_planner';
  const planText =
    geminiResult?.text ??
    `[Deterministic Local Planner — ${agentId} agent]\n1. Clarify objective: "${command}".\n2. Inspect CARAVAN pre-launch context and verified memory (${edgeState.memory.length} records).\n3. Produce draft deliverable without external writes or spending.\n4. Note: Configure GEMINI_API_KEY in Cloudflare Worker secrets for live LLM reasoning.`;

  if (!geminiResult) {
    warnings.push('Live AI key not configured on Cloudflare Worker — executed with deterministic local planner.');
  }

  const task: TaskRecord = {
    id: uid(),
    workspaceId: 'caravan',
    objective: command.slice(0, 160),
    description: command,
    priority: body.priority ?? 'medium',
    mode: body.mode ?? 'plan',
    assignedAgentId: agentId,
    status: 'completed',
    requiredPermissions: ['memory.read', 'report.draft'],
    dependencies: [],
    actionType: 'internal.plan_and_draft',
    riskTier: 'low',
    idempotencyKey: `cf:${uid()}`,
    retryCount: 0,
    maxRetries: 1,
    nextRetryAt: null,
    deadlineAt: null,
    estimatedCostNgn: 0,
    plannerProvider,
    classification: 'completed_action',
    verificationStatus: 'verified',
    evidenceSummary: `Completed safely on Cloudflare edge (${plannerProvider}). Zero external writes performed.`,
    finalOutcome: planText,
    errorMessage: null,
    createdBy: PREVIEW_USER.id,
    createdAt: ts,
    updatedAt: ts,
  };
  edgeState.tasks.unshift(task);
  recordLog(task.id, agentId, 'info', 'task.completed', { plannerProvider });
  recordAudit('command.completed', 'task', task.id, 'success', { agentId, plannerProvider });

  return c.json({
    task,
    duplicate: false,
    warnings,
    plannerNote: geminiResult ? `Planned via live Gemini (${geminiResult.model}).` : 'Planned via deterministic local planner.',
    approvalId: null,
  });
});

api.get('/agents', (c) =>
  c.json({
    agents: BASE_AGENTS.map((a) => ({
      ...a,
      metrics: {
        completedTasks: edgeState.tasks.filter((t) => t.assignedAgentId === a.id && t.status === 'completed').length,
        failedTasks: edgeState.tasks.filter((t) => t.assignedAgentId === a.id && t.status === 'failed').length,
        awaitingApproval: edgeState.tasks.filter((t) => t.assignedAgentId === a.id && t.status === 'awaiting_approval').length,
        totalTokensUsed: 0,
        estimatedCostUsd: 0,
      },
      currentAssignment: edgeState.tasks.find((t) => t.assignedAgentId === a.id && t.status === 'awaiting_approval')?.objective ?? null,
    })),
  }),
);

api.get('/agents/messages', (c) => c.json({ messages: [] }));

api.get('/activity', (c) =>
  c.json({
    executionLogs: edgeState.executionLogs,
    auditEvents: edgeState.auditEvents,
  }),
);

api.get('/scheduler/overview', (c) => {
  const jobCounts = { active: 0, paused: 0, completed: 0, cancelled: 0, dead_letter: 0 };
  for (const j of edgeState.scheduledJobs) jobCounts[j.status] += 1;
  return c.json({
    scheduler: {
      enabled: false,
      running: false,
      draining: false,
      pollIntervalMs: 60000,
      defaultMisfirePolicy: 'skip_to_next',
      misfireGraceMs: 120000,
      defaultMaxRetries: 2,
      maxExecutionMs: 30000,
    },
    worker: {
      workerId: 'cloudflare-edge-preview',
      enabled: false,
      running: false,
      draining: false,
      activeJobs: 0,
      maxConcurrency: 1,
      leaseDurationMs: 30000,
      heartbeatIntervalMs: 10000,
      shutdownTimeoutMs: 5000,
      lastDbStatus: { healthy: true, checkedAt: nowIso() },
    },
    database: { dialect: 'edge-memory', healthy: true },
    killSwitch: edgeState.killSwitch,
    jobCounts,
    taskCounts: {
      queued: edgeState.tasks.filter((t) => t.status === 'queued').length,
      running: edgeState.tasks.filter((t) => t.status === 'running').length,
    },
    metrics: {
      jobsScheduled: edgeState.scheduledJobs.length,
      jobsClaimed: 0,
      jobsCompleted: 0,
      jobsFailed: 0,
      jobsRetried: 0,
      jobsEscalated: 0,
      workerCrashes: 0,
      leaseRecoveries: 0,
      schedulerMisfires: 0,
      policyDenials: 0,
    },
    workers: [
      {
        workerId: 'cloudflare-edge-preview',
        status: edgeState.killSwitch.active ? 'paused' : 'offline',
        activeJobs: 0,
        maxConcurrency: 1,
        lastHeartbeatAt: nowIso(),
        lastDbCheckAt: nowIso(),
        lastDbHealthy: true,
        startedAt: edgeState.createdAt,
      },
    ],
    jobs: edgeState.scheduledJobs,
    recentRuns: edgeState.scheduledRuns,
    hostedContinuousOperation: false,
    statusNote:
      'Cloudflare Worker preview does not run a background 24/7 loop. Use Cloudflare Cron Triggers + D1 (or deploy the Node.js worker with PostgreSQL) for continuous scheduling.',
  });
});

api.get('/scheduler/jobs', (c) => c.json({ jobs: edgeState.scheduledJobs }));

api.post('/scheduler/jobs', async (c) => {
  if (edgeState.killSwitch.active) {
    return c.json({ error: 'Kill switch is active.' }, 409);
  }
  const body = (await c.req.json()) as Partial<ScheduledJob> & { runAt?: string };
  if (!body.name || !body.command || !body.scheduleType) {
    return c.json({ error: 'name, command, and scheduleType are required.' }, 400);
  }
  const job: ScheduledJob = {
    id: uid(),
    workspaceId: 'caravan',
    name: body.name,
    command: body.command,
    mode: body.mode ?? 'plan',
    priority: body.priority ?? 'medium',
    scheduleType: body.scheduleType,
    intervalSeconds: body.intervalSeconds ?? null,
    cronExpr: body.cronExpr ?? null,
    timezone: body.timezone ?? 'UTC',
    misfirePolicy: body.misfirePolicy ?? 'skip_to_next',
    status: 'active',
    nextRunAt: body.runAt ?? nowIso(),
    lastRunAt: null,
    runCount: 0,
    maxRuns: body.maxRuns ?? null,
    consecutiveFailures: 0,
    maxRetries: body.maxRetries ?? 2,
    retryBackoffSeconds: body.retryBackoffSeconds ?? 60,
    createdAt: nowIso(),
  };
  edgeState.scheduledJobs.unshift(job);
  recordAudit('scheduler.job_created', 'scheduled_job', job.id, 'success', { scheduleType: job.scheduleType });
  return c.json({ job, duplicate: false }, 201);
});

api.post('/scheduler/jobs/:id/:action', (c) => {
  const job = edgeState.scheduledJobs.find((j) => j.id === c.req.param('id'));
  if (!job) return c.json({ error: 'Scheduled job not found.' }, 404);
  const action = c.req.param('action');
  if (action === 'pause') job.status = 'paused';
  else if (action === 'resume') {
    if (edgeState.killSwitch.active) return c.json({ error: 'Kill switch is active.' }, 409);
    job.status = 'active';
  } else if (action === 'cancel') {
    job.status = 'cancelled';
    job.nextRunAt = null;
  } else if (action === 'requeue') {
    if (edgeState.killSwitch.active) return c.json({ error: 'Kill switch is active.' }, 409);
    job.status = 'active';
    job.consecutiveFailures = 0;
  } else {
    return c.json({ error: 'Unsupported action.' }, 400);
  }
  return c.json({ job });
});

api.post('/scheduler/tick', (c) => {
  if (edgeState.killSwitch.active) return c.json({ error: 'Kill switch is active.' }, 409);
  return c.json({ result: { scheduledDispatched: 0, tasksProcessed: 0 } });
});

api.get('/scheduler/runs', (c) => c.json({ runs: edgeState.scheduledRuns }));

api.get('/caravan/overview', (c) =>
  c.json({
    workspace: {
      name: 'CARAVAN',
      lifecycleStage: 'pre_launch',
      billingEnabled: false,
      summary: 'Funding discovery and access platform connecting applicants with opportunities across Africa and globally.',
      targetAudiences: ['Founders & SMEs', 'Students & Fellows', 'Researchers', 'NGOs & Innovators'],
      fundingCategories: [...CARAVAN_FUNDING_CATEGORIES],
      objectives: [
        { id: 'obj-1', title: 'Complete pre-launch funding opportunity verification', status: 'planned' },
        { id: 'obj-2', title: 'Attach durable database & live AI provider', status: 'awaiting_configuration' },
        { id: 'obj-3', title: 'Validate initial partner outreach drafts', status: 'planned' },
      ],
      revenueModelProposal: 'Proposed freemium/subscription model (billing currently disabled during pre-launch).',
      launchReadiness: [
        { item: 'Cloudflare Worker UI deployed', status: 'partially_operational' },
        { item: 'Durable database (D1 / PostgreSQL)', status: 'awaiting_configuration' },
        { item: 'Authentication re-enabled for production', status: 'awaiting_configuration' },
        { item: 'Live CARAVAN backend API', status: 'awaiting_configuration' },
        { item: 'Billing & payments', status: 'unavailable' },
      ],
    },
    analytics: {
      visitors: null,
      registrations: null,
      activeUsers: null,
      conversionRate: null,
      paidCustomers: null,
      revenueNgn: null,
      partnerships: edgeState.prospects.length,
      note: 'Unavailable — CARAVAN is pre-launch and no analytics provider is connected.',
    },
    prospects: edgeState.prospects,
    fundingOpportunities: edgeState.fundingOpportunities,
    campaigns: edgeState.campaigns,
    technicalStatus: buildIntegrations(c.env),
  }),
);

api.post('/caravan/prospects', async (c) => {
  const b = (await c.req.json()) as { organisation?: string; contactName?: string; contactEmail?: string; category?: string };
  if (!b.organisation) return c.json({ error: 'organisation is required.' }, 400);
  const p = {
    id: uid(),
    organisation: b.organisation,
    contact_name: b.contactName ?? '',
    contact_email: b.contactEmail ?? '',
    category: b.category ?? 'partner',
    status: 'draft',
    opted_out: 0,
  };
  edgeState.prospects.unshift(p);
  return c.json({ prospect: p }, 201);
});

api.patch('/caravan/prospects/:id/opt-out', (c) => {
  const p = edgeState.prospects.find((x) => x.id === c.req.param('id'));
  if (!p) return c.json({ error: 'Prospect not found.' }, 404);
  p.opted_out = 1;
  p.status = 'opted_out';
  return c.json({ prospect: p });
});

api.post('/caravan/funding', async (c) => {
  const b = (await c.req.json()) as {
    title?: string;
    provider?: string;
    category?: string;
    sourceUrl?: string;
    eligibility?: string;
    deadline?: string | null;
    fundingAmount?: string;
  };
  if (!b.title || !b.provider) return c.json({ error: 'title and provider are required.' }, 400);
  const opp = {
    id: uid(),
    title: b.title,
    provider: b.provider,
    category: b.category ?? 'Grants',
    source_url: b.sourceUrl ?? '',
    eligibility: b.eligibility ?? '',
    deadline: b.deadline ?? null,
    funding_amount: b.fundingAmount ?? 'Unverified',
    verification_status: 'unverified',
  };
  edgeState.fundingOpportunities.unshift(opp);
  return c.json({ opportunity: opp }, 201);
});

api.post('/caravan/campaigns', async (c) => {
  const b = (await c.req.json()) as { title?: string; channel?: string; contentType?: string };
  if (!b.title) return c.json({ error: 'title is required.' }, 400);
  const item = {
    id: uid(),
    title: b.title,
    channel: b.channel ?? 'social',
    content_type: b.contentType ?? 'educational',
    status: 'draft',
    scheduled_for: null,
  };
  edgeState.campaigns.unshift(item);
  return c.json({ campaign: item }, 201);
});

api.get('/finance', (c) => {
  const totals = budgetTotals();
  return c.json({
    budget: { name: 'CARAVAN Initial Marketing Proposal', totalProposedNgn: 100000, status: 'proposed' },
    totals,
    billingEnabled: false,
    revenueStatus: 'Unavailable — billing disabled during pre-launch.',
    lineItems: INITIAL_BUDGET_ALLOCATION_NGN.map((l) => ({
      id: l.category,
      budgetId: 'caravan-100k',
      category: l.category,
      label: l.label,
      allocatedNgn: l.allocatedNgn,
      committedNgn: edgeState.expenses
        .filter((e) => e.category === l.category && (e.status === 'awaiting_approval' || e.status === 'approved'))
        .reduce((s, e) => s + e.amountNgn, 0),
      actualNgn: edgeState.expenses
        .filter((e) => e.category === l.category && e.status === 'recorded')
        .reduce((s, e) => s + e.amountNgn, 0),
      alertThresholdPct: 80,
      isReserve: l.isReserve,
      notes: 'Planning limit only — not permission to spend.',
    })),
    expenses: edgeState.expenses,
    alerts: [],
    aiUsage: edgeState.aiUsage,
    reconciliationDate: nowIso().slice(0, 10),
  });
});

api.post('/finance/expenses', async (c) => {
  const b = (await c.req.json()) as { vendor?: string; description?: string; category?: string; amountNgn?: number };
  const amount = Number(b.amountNgn ?? 0);
  if (!b.vendor || !b.description || !Number.isFinite(amount) || amount <= 0) {
    return c.json({ error: 'Valid vendor, description, and positive amountNgn are required.' }, 400);
  }
  const line = INITIAL_BUDGET_ALLOCATION_NGN.find((l) => l.category === b.category);
  if (!line) return c.json({ error: 'Unknown budget category.' }, 400);
  const used = edgeState.expenses.filter((e) => e.category === b.category && e.status !== 'rejected').reduce((s, e) => s + e.amountNgn, 0);
  if (used + amount > line.allocatedNgn) {
    return c.json(
      {
        blocked: true,
        reason: `Proposed expense exceeds '${line.label}' planning limit (₦${line.allocatedNgn.toLocaleString('en-NG')}).`,
      },
      409,
    );
  }
  const expense: ExpenseRecord = {
    id: uid(),
    budgetId: 'caravan-100k',
    lineItemId: line.category,
    category: line.category,
    vendor: b.vendor,
    description: b.description,
    amountNgn: amount,
    status: 'awaiting_approval',
    approvalId: null,
    recordedBy: PREVIEW_USER.id,
    createdAt: nowIso(),
  };
  edgeState.expenses.unshift(expense);
  return c.json({ blocked: false, reason: 'Recorded as awaiting adult approval (no funds spent).', expense }, 201);
});

api.get('/memory', (c) => {
  const category = c.req.query('category') as MemoryCategory | undefined;
  const q = (c.req.query('q') ?? '').trim().toLowerCase();
  const records = edgeState.memory.filter((m) => {
    if (category && m.category !== category) return false;
    if (q && !`${m.title} ${m.content} ${m.tags.join(' ')}`.toLowerCase().includes(q)) return false;
    return true;
  });
  return c.json({ records, documents: edgeState.documents });
});

api.post('/memory', async (c) => {
  const b = (await c.req.json()) as {
    title?: string;
    content?: string;
    category?: MemoryCategory;
    source?: string;
    statementType?: StatementClassification;
    tags?: string[];
  };
  const content = `${b.title ?? ''} ${b.content ?? ''}`;
  if (SECRET_PATTERNS.some((p) => p.test(content))) {
    return c.json({ error: 'Secrets and API keys cannot be stored in ordinary AI memory.' }, 400);
  }
  const ts = nowIso();
  const rec: MemoryRecord = {
    id: uid(),
    workspaceId: 'caravan',
    category: b.category ?? 'business',
    title: (b.title ?? 'Untitled').slice(0, 140),
    content: (b.content ?? '').slice(0, 4000),
    statementType: b.statementType ?? 'assumption',
    source: b.source ?? 'user-input',
    confidence: b.statementType === 'fact' ? 0.9 : 0.6,
    verificationStatus: 'unverified',
    permissions: 'agents_read',
    reviewAt: null,
    expiresAt: null,
    tags: b.tags ?? [],
    createdBy: PREVIEW_USER.id,
    createdAt: ts,
    updatedAt: ts,
  };
  edgeState.memory.unshift(rec);
  return c.json({ record: rec }, 201);
});

api.delete('/memory/:id', (c) => {
  const before = edgeState.memory.length;
  edgeState.memory = edgeState.memory.filter((m) => m.id !== c.req.param('id'));
  return edgeState.memory.length === before
    ? c.json({ error: 'Memory record not found.' }, 404)
    : c.json({ ok: true });
});

api.get('/integrations', (c) => c.json({ integrations: buildIntegrations(c.env) }));
api.post('/integrations/:id/toggle', async (c) => {
  const id = c.req.param('id');
  const b = (await c.req.json().catch(() => ({}))) as { disabled?: boolean };
  if (b.disabled) edgeState.disabledIntegrations.add(id);
  else edgeState.disabledIntegrations.delete(id);
  return c.json({ ok: true, id, disabled: Boolean(b.disabled) });
});
api.post('/integrations/:id/connect', (c) =>
  c.json(
    {
      error:
        'Credential vault writes require a durable backend with AES-256-GCM keyring (D1/PostgreSQL). Add server secrets in Cloudflare Worker Settings -> Variables & Secrets instead.',
    },
    501,
  ),
);
api.post('/integrations/:id/disconnect', (c) => c.json({ ok: true }));
api.get('/integrations/:id/diagnostics', (c) => {
  const item = buildIntegrations(c.env).find((i) => i.id === c.req.param('id'));
  if (!item) return c.json({ error: 'Integration not found.' }, 404);
  return c.json({ integration: item, probeHistory: [], oauthConnected: false });
});
api.post('/integrations/probes/run', (c) =>
  c.json({ outcomes: buildIntegrations(c.env).map((i) => ({ integrationId: i.id, status: i.healthStatus })) }),
);

api.get('/diagnostics/database', (c) =>
  c.json({
    diagnostics: {
      dialect: 'sqlite',
      engine: 'cloudflare-isolate-memory (temporary — no D1/PG bound)',
      healthy: true,
      latencyMs: 0,
      pool: { total: 1, idle: 1, waiting: 0 },
      migrations: {
        expected: [],
        applied: [],
        pending: [],
        checksumDrifts: [],
        schemaCompatible: false,
        missingTables: [],
        missingLeaseColumns: [],
      },
      backup: {
        configured: false,
        provider: null,
        schedule: null,
        retentionDays: null,
        note: 'Temporary in-isolate memory has no backups. Bind Cloudflare D1 or connect PostgreSQL for durable storage.',
      },
      recovery: {
        workerId: 'cloudflare-edge-preview',
        leaseDurationMs: 30000,
        heartbeatIntervalMs: 10000,
        expiredRunningTasks: 0,
        blockedUnknownEffectTasks: 0,
        killSwitchActive: edgeState.killSwitch.active,
      },
      checkedAt: nowIso(),
    },
  }),
);

api.get('/diagnostics/readiness', (c) =>
  c.json({
    report: {
      environment: 'cloudflare-preview',
      stagingReady: false,
      summary: {
        missing_configuration: c.env.GEMINI_API_KEY ? 4 : 5,
        invalid_configuration: 0,
        configured_unverified: 1,
        verified: 1,
        operational_failure: 0,
      },
      items: [],
    },
    ciStatus: { status: 'awaiting_configuration', note: 'GitHub CI read token not set on edge preview.' },
    dbDiagnostics: null,
  }),
);

api.get('/control', (c) =>
  c.json({
    killSwitch: edgeState.killSwitch,
    approvals: edgeState.approvals,
    securityEvents: edgeState.auditEvents.filter((e) => e.outcome === 'denied' || e.outcome === 'pending' || e.action.startsWith('kill_switch')),
    currentUser: PREVIEW_USER,
    masterKeyIsEphemeral: true,
  }),
);

api.post('/control/kill-switch', async (c) => {
  const b = (await c.req.json().catch(() => ({}))) as { active?: boolean; reason?: string };
  if (b.active) {
    edgeState.killSwitch = {
      active: true,
      reason: b.reason?.trim() || 'Emergency stop activated from Control Centre',
      activatedBy: PREVIEW_USER.id,
      activatedAt: nowIso(),
      reactivatedBy: null,
      reactivatedAt: null,
    };
    recordAudit('kill_switch.activated', 'kill_switch', 'global', 'success', { reason: edgeState.killSwitch.reason });
    return c.json({ killSwitch: edgeState.killSwitch });
  }
  return c.json(
    {
      error: 'Only an authorised adult administrator can reactivate execution from the global kill switch. Re-enable authentication first.',
    },
    403,
  );
});

api.post('/approvals/:id/decide', async (c) => {
  const appr = edgeState.approvals.find((a) => a.id === c.req.param('id'));
  if (!appr) return c.json({ error: 'Approval not found.' }, 404);
  const b = (await c.req.json().catch(() => ({}))) as { decision?: 'approved' | 'rejected'; reason?: string };
  if (b.decision === 'approved' && appr.requiresAdultAuthorizer) {
    return c.json({ error: 'This action requires an authorised adult account holder and cannot be approved in no-auth preview.' }, 403);
  }
  appr.status = b.decision ?? 'rejected';
  appr.decisionReason = b.reason ?? null;
  appr.decidedBy = PREVIEW_USER.id;
  appr.decidedAt = nowIso();
  return c.json({ approval: appr });
});

api.get('/settings', (c) =>
  c.json({
    settings: edgeState.settings,
    providers: buildProviderStatuses(c.env),
    security: {
      masterKeyIsEphemeral: true,
      cookieSecure: true,
      postgresConfigured: false,
      supabaseConfigured: false,
    },
    user: PREVIEW_USER,
  }),
);

api.patch('/settings', async (c) => {
  const b = (await c.req.json().catch(() => ({}))) as Partial<EdgeState['settings']>;
  edgeState.settings = { ...edgeState.settings, ...b };
  return c.json({ settings: edgeState.settings });
});

api.all('*', (c) => c.json({ error: `API route not found: ${c.req.path}` }, 404));

const app = new Hono<{ Bindings: WorkerEnv }>();
app.route('/api/v1', api);

export default {
  async fetch(request: Request, env: WorkerEnv): Promise<Response> {
    const url = new URL(request.url);

    if (url.pathname === '/api' || url.pathname.startsWith('/api/')) {
      // Optional override: if BACKEND_ORIGIN is set, proxy straight to the full Node.js/PG server.
      const rawOrigin = env.BACKEND_ORIGIN?.trim();
      if (rawOrigin) {
        const backendOrigin = parseBackendOrigin(rawOrigin);
        if (!backendOrigin) {
          return jsonError(
            'Invalid BACKEND_ORIGIN configuration. Expected a valid https:// origin without embedded credentials.',
            'INVALID_BACKEND_ORIGIN',
            500,
          );
        }
        const targetUrl = new URL(`${url.pathname}${url.search}`, backendOrigin.origin);
        const headers = new Headers();
        for (const name of FORWARDED_REQUEST_HEADERS) {
          const val = request.headers.get(name);
          if (val !== null) headers.set(name, val);
        }
        headers.set('x-forwarded-host', url.host);
        headers.set('x-forwarded-proto', url.protocol.replace(':', ''));
        const hasBody = request.method !== 'GET' && request.method !== 'HEAD';
        try {
          const upstream = await fetch(targetUrl.toString(), {
            method: request.method,
            headers,
            body: hasBody ? request.body : undefined,
            redirect: 'manual',
          });
          const resHeaders = new Headers(upstream.headers);
          resHeaders.set('cache-control', resHeaders.get('cache-control') ?? 'no-store');
          resHeaders.set('x-content-type-options', 'nosniff');
          return new Response(upstream.body, {
            status: upstream.status,
            statusText: upstream.statusText,
            headers: resHeaders,
          });
        } catch (err) {
          console.error(
            JSON.stringify({
              event: 'worker.api_proxy_error',
              path: url.pathname,
              error: err instanceof Error ? err.message : 'Upstream fetch failed',
            }),
          );
          return jsonError('Unable to reach the configured VANTA backend API.', 'BACKEND_UNREACHABLE', 502);
        }
      }

      return app.fetch(request, env);
    }

    return env.ASSETS.fetch(request);
  },
};
