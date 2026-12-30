import type { DatabaseAdapter } from '../db/types.js';
import { nowIso, uid } from '../db/types.js';
import type { AIProviderId, AIProviderStatus } from '../../shared/types.js';
import type { AIProviderAdapter, StructuredPlanResult } from './providerTypes.js';
import { ExecutionPlanSchema } from './providerTypes.js';
import { GeminiProvider, ProviderRequestError } from './providers/gemini.js';
import { OpenAIProvider } from './providers/openai.js';
import { AnthropicProvider } from './providers/anthropic.js';
import { LocalRulePlannerProvider } from './providers/localPlanner.js';
import type { AppConfig } from '../config.js';
import { redactSecrets } from '../crypto.js';

const PLANNER_SYSTEM_PROMPT = `You are VANTA Core, the executive planning engine for CARAVAN (a pre-launch funding discovery and access platform).
Rules:
1. Never claim CARAVAN is launched, generating revenue, or has active billing.
2. Never grant yourself permissions or bypass the policy layer.
3. Return ONLY valid JSON matching the ExecutionPlan schema:
{
  "objective": "string",
  "summary": "string",
  "classification": "recommendation",
  "primaryAgentId": "growth|sales|marketing|research|engineering|finance|customer_ops|governance",
  "primaryActionType": "string",
  "requiredPermissions": ["string"],
  "estimatedCostNgn": 0,
  "steps": [{"title":"string","agentId":"...","actionType":"string","requiredPermissions":["string"],"description":"string","estimatedCostNgn":0}],
  "warnings": ["string"]
}`;

import { recordAuditEvent } from '../audit.js';

export interface ProviderVerificationResult {
  provider: AIProviderId;
  model: string;
  verificationMode: 'metadata_health_check' | 'minimal_prompt_probe';
  status: 'verified' | 'awaiting_configuration' | 'failed';
  configured: boolean;
  connected: boolean;
  healthy: boolean;
  verified: boolean;
  httpStatus: number | null;
  latencyMs: number;
  failureCategory: string | null;
  error: string | null;
  estimatedCostUsd: number;
  checkedAt: string;
}

export class AIRouter {
  private readonly providers: Map<AIProviderId, AIProviderAdapter>;
  private readonly healthState = new Map<
    AIProviderId,
    {
      status: 'healthy' | 'unavailable' | 'unknown';
      connected: boolean;
      verified: boolean;
      lastVerifiedAt: string | null;
      lastHealthCheckAt: string | null;
      lastFailureCategory: string | null;
      lastError: string | null;
    }
  >();

  private readonly appConfig: AppConfig;
  private readonly usingCustomProviders: boolean;
  private verificationObserver:
    | ((entry: {
        id: string;
        provider: string;
        model: string;
        verificationMode: string;
        status: string;
        httpStatus: number | null;
        latencyMs: number;
        failureCategory: string | null;
        errorSummary: string | null;
        estimatedCostUsd: number;
        verifiedBy: string;
        checkedAt: string;
      }) => Promise<void>)
    | null = null;

  public setVerificationObserver(observer: typeof this.verificationObserver): void {
    this.verificationObserver = observer;
  }

  constructor(
    private readonly db: DatabaseAdapter,
    config: AppConfig,
    customProviders?: AIProviderAdapter[],
  ) {
    this.appConfig = config;
    this.usingCustomProviders = Boolean(customProviders);
    const list: AIProviderAdapter[] = customProviders ?? [
      new GeminiProvider(config.aiKeys.gemini, config.defaultModels.gemini),
      new OpenAIProvider(config.aiKeys.openai, config.defaultModels.openai),
      new AnthropicProvider(config.aiKeys.anthropic, config.defaultModels.anthropic),
      new LocalRulePlannerProvider(),
    ];
    this.providers = new Map(list.map((p) => [p.id, p]));
    for (const p of list) {
      const isLocal = p.id === 'local_rule_planner';
      const configured = p.isConfigured();
      this.healthState.set(p.id, {
        status: isLocal ? 'healthy' : configured ? 'unknown' : 'unavailable',
        connected: isLocal,
        verified: isLocal,
        lastVerifiedAt: null,
        lastHealthCheckAt: null,
        lastFailureCategory: configured ? null : 'missing_credentials',
        lastError: configured ? null : 'API key not configured in server environment or vault.',
      });
    }
  }

  public setProviderApiKey(providerId: 'gemini' | 'openai' | 'anthropic', apiKey: string | null): void {
    if (this.usingCustomProviders) return;
    const effective = apiKey?.trim() || this.appConfig.aiKeys[providerId] || null;
    const model = this.appConfig.defaultModels[providerId];
    const next: AIProviderAdapter =
      providerId === 'gemini'
        ? new GeminiProvider(effective, model)
        : providerId === 'openai'
          ? new OpenAIProvider(effective, model)
          : new AnthropicProvider(effective, model);
    this.providers.set(providerId, next);
    const configured = next.isConfigured();
    this.healthState.set(providerId, {
      status: configured ? 'unknown' : 'unavailable',
      connected: false,
      verified: false,
      lastVerifiedAt: null,
      lastHealthCheckAt: null,
      lastFailureCategory: configured ? null : 'missing_credentials',
      lastError: configured ? null : 'API key not configured in server environment or vault.',
    });
  }

  public async hydrateVaultKeys(vault: {
    getAiProviderKey(id: 'gemini' | 'openai' | 'anthropic'): Promise<string | null>;
  }): Promise<void> {
    if (this.usingCustomProviders) return;
    for (const id of ['gemini', 'openai', 'anthropic'] as const) {
      try {
        const stored = await vault.getAiProviderKey(id);
        if (stored) {
          this.setProviderApiKey(id, stored);
        }
      } catch {
        // Non-fatal: continue with environment variable key if present
      }
    }
  }

  public async generateAgentDeliverable(options: {
    agentId: string;
    systemPrompt: string;
    userPrompt: string;
    taskId?: string | null;
    temperature?: number;
    maxTokens?: number;
    timeoutMs?: number;
  }): Promise<{ provider: AIProviderId; model: string; text: string } | null> {
    const gemini = this.providers.get('gemini');
    if (gemini instanceof GeminiProvider && gemini.isConfigured()) {
      try {
        const res = await gemini.generateText({
          systemPrompt: options.systemPrompt,
          userPrompt: options.userPrompt,
          model: gemini.defaultModel,
          temperature: options.temperature ?? 0.3,
          maxTokens: options.maxTokens ?? 1200,
          timeoutMs: options.timeoutMs ?? 20_000,
        });
        await this.recordUsage({
          provider: res.provider,
          model: res.model,
          inputTokens: res.inputTokens,
          outputTokens: res.outputTokens,
          estimatedCostUsd: res.estimatedCostUsd,
          latencyMs: res.latencyMs,
          success: true,
          errorMessage: null,
        });
        const ts = nowIso();
        this.healthState.set('gemini', {
          status: 'healthy',
          connected: true,
          verified: true,
          lastVerifiedAt: ts,
          lastHealthCheckAt: ts,
          lastFailureCategory: null,
          lastError: null,
        });
        return { provider: res.provider, model: res.model, text: res.rawText };
      } catch (err) {
        const message = redactSecrets((err as Error).message || 'Gemini generation error');
        await this.recordUsage({
          provider: 'gemini',
          model: gemini.defaultModel,
          inputTokens: 0,
          outputTokens: 0,
          estimatedCostUsd: 0,
          latencyMs: 0,
          success: false,
          errorMessage: message,
        });
        return null;
      }
    }
    return null;
  }

  public async hydrateVerificationState(): Promise<void> {
    try {
      const rows = await this.db.query<{
        provider: AIProviderId;
        status: string;
        failure_category: string | null;
        error_summary: string | null;
        checked_at: unknown;
      }>(
        `SELECT provider, status, failure_category, error_summary, checked_at
         FROM provider_verifications
         ORDER BY checked_at DESC
         LIMIT 40`,
      );
      const seen = new Set<string>();
      for (const row of rows) {
        if (seen.has(row.provider)) continue;
        seen.add(row.provider);
        const provider = this.providers.get(row.provider);
        if (!provider || !provider.isConfigured()) continue;
        const checkedAt = this.db.toIso(row.checked_at);
        const ok = row.status === 'verified';
        this.healthState.set(row.provider, {
          status: ok ? 'healthy' : 'unavailable',
          connected: ok,
          verified: ok,
          lastVerifiedAt: ok ? checkedAt : null,
          lastHealthCheckAt: checkedAt,
          lastFailureCategory: ok ? null : row.failure_category,
          lastError: ok ? null : row.error_summary,
        });
      }
    } catch {
      // Ignore if migration not yet applied in standalone unit test
    }
  }

  public listProviderStatuses(): AIProviderStatus[] {
    return Array.from(this.providers.values()).map((p) => {
      const isLocal = p.id === 'local_rule_planner';
      const configured = p.isConfigured();
      const health = this.healthState.get(p.id) ?? {
        status: isLocal ? 'healthy' : 'unknown',
        connected: isLocal,
        verified: isLocal,
        lastVerifiedAt: null,
        lastHealthCheckAt: null,
        lastFailureCategory: configured ? null : 'missing_credentials',
        lastError: null,
      };
      // Truthful readiness: a configured API key is NOT 'operational' until verified by a live check!
      const capabilityStatus = isLocal
        ? 'operational'
        : !configured
          ? 'awaiting_configuration'
          : health.verified && health.status === 'healthy'
            ? 'operational'
            : health.status === 'unavailable'
              ? 'unavailable'
              : 'partially_operational';

      const nextRecommendedAction = isLocal
        ? 'Built-in deterministic fallback ready.'
        : !configured
          ? `Set ${p.id.toUpperCase()}_API_KEY in server environment variables.`
          : !health.verified
            ? p.id === 'gemini'
              ? 'Run live Gemini verification check to confirm credentials and model access.'
              : 'Send a controlled test request once credentials are configured.'
            : health.status === 'healthy'
              ? 'Verified and healthy.'
              : `Check provider status or rotate ${p.id.toUpperCase()}_API_KEY (${health.lastFailureCategory ?? 'error'}).`;

      return {
        id: p.id,
        label: p.label,
        configured,
        connected: configured ? health.connected : false,
        verified: isLocal ? true : configured ? health.verified : false,
        capabilityStatus,
        selectedModel: p.defaultModel,
        availableModels: p.availableModels,
        healthStatus: configured ? health.status : 'unavailable',
        lastVerifiedAt: health.lastVerifiedAt,
        lastHealthCheckAt: health.lastHealthCheckAt,
        lastFailureCategory: configured ? health.lastFailureCategory : 'missing_credentials',
        lastError: health.lastError,
        requiresAdultAccount: p.id !== 'local_rule_planner',
        nextRecommendedAction,
        note: isLocal
          ? 'Built-in deterministic planner used when no external LLM key is configured. Does not make network calls or fabricate LLM reasoning.'
          : !configured
            ? 'No server API key configured. Provider stays awaiting_configuration.'
            : health.verified
              ? 'Server-side key detected and verified by an authenticated check. Keys are never exposed to the browser.'
              : 'Server-side key detected, but NOT yet live-verified. Do not treat as connected until verification succeeds.',
      };
    });
  }

  /**
   * Safe live-verification workflow (currently implemented for Gemini metadata check
   * with optional bounded minimal prompt probe). NEVER exposes API keys.
   */
  public async verifyProviderLive(
    providerId: AIProviderId,
    actorId: string,
    options?: {
      model?: string;
      mode?: 'metadata_health_check' | 'minimal_prompt_probe';
      timeoutMs?: number;
      dailyAiCostCapUsd?: number;
    },
  ): Promise<ProviderVerificationResult> {
    const provider = this.providers.get(providerId);
    const checkedAt = nowIso();
    const mode = options?.mode ?? 'metadata_health_check';

    if (!provider || providerId === 'local_rule_planner') {
      return {
        provider: providerId,
        model: provider?.defaultModel ?? 'local-rule-v1',
        verificationMode: mode,
        status: providerId === 'local_rule_planner' ? 'verified' : 'failed',
        configured: providerId === 'local_rule_planner',
        connected: providerId === 'local_rule_planner',
        healthy: providerId === 'local_rule_planner',
        verified: providerId === 'local_rule_planner',
        httpStatus: null,
        latencyMs: 0,
        failureCategory: providerId === 'local_rule_planner' ? null : 'unsupported_provider',
        error: providerId === 'local_rule_planner' ? null : `Unsupported provider '${providerId}'.`,
        estimatedCostUsd: 0,
        checkedAt,
      };
    }

    const model = options?.model?.trim() || provider.defaultModel;
    if (!provider.isConfigured()) {
      return {
        provider: providerId,
        model,
        verificationMode: mode,
        status: 'awaiting_configuration',
        configured: false,
        connected: false,
        healthy: false,
        verified: false,
        httpStatus: null,
        latencyMs: 0,
        failureCategory: 'missing_credentials',
        error: `${provider.label} API key is not configured in server environment.`,
        estimatedCostUsd: 0,
        checkedAt,
      };
    }

    if (!provider.availableModels.includes(model)) {
      const error = `Model '${model}' is not in the approved allowlist for ${provider.label}.`;
      await this.persistVerification({
        provider: providerId,
        model,
        verificationMode: mode,
        status: 'failed',
        httpStatus: null,
        latencyMs: 0,
        failureCategory: 'model_not_allowed',
        errorSummary: error,
        estimatedCostUsd: 0,
        verifiedBy: actorId,
        checkedAt,
      });
      return {
        provider: providerId,
        model,
        verificationMode: mode,
        status: 'failed',
        configured: true,
        connected: false,
        healthy: false,
        verified: false,
        httpStatus: null,
        latencyMs: 0,
        failureCategory: 'model_not_allowed',
        error,
        estimatedCostUsd: 0,
        checkedAt,
      };
    }

    const timeoutMs = Math.min(10_000, Math.max(500, options?.timeoutMs ?? 5_000));
    let healthy = false;
    let httpStatus: number | null = null;
    let latencyMs = 0;
    let failureCategory: string | null = null;
    let error: string | null = null;
    let estimatedCostUsd = 0;

    if (mode === 'metadata_health_check' && provider instanceof GeminiProvider) {
      let hc = await provider.healthCheck(timeoutMs);
      // Bounded single retry ONLY on transient 5xx / timeout / network outage (never auth 401/403 or 429)
      const isTransient = !hc.healthy && (hc.statusCode === null || hc.statusCode >= 500);
      if (isTransient) {
        hc = await provider.healthCheck(timeoutMs);
      }
      healthy = hc.healthy;
      httpStatus = hc.statusCode;
      latencyMs = hc.latencyMs;
      if (!hc.healthy) {
        failureCategory =
          hc.statusCode === 401 || hc.statusCode === 403
            ? 'auth'
            : hc.statusCode === 429
              ? 'rate_limit'
              : hc.error?.toLowerCase().includes('timed out')
                ? 'timeout'
                : 'outage';
        error = redactSecrets(hc.error ?? 'Health check failed.');
      }
    } else if (mode === 'minimal_prompt_probe') {
      // Check daily AI cost cap before executing even a tiny prompt probe
      if (typeof options?.dailyAiCostCapUsd === 'number' && options.dailyAiCostCapUsd >= 0) {
        const dayStart = `${nowIso().slice(0, 10)}T00:00:00.000Z`;
        const spendRow = await this.db.queryOne<{ spend: unknown }>(
          'SELECT COALESCE(SUM(estimated_cost_usd), 0) AS spend FROM usage_records WHERE created_at >= ?',
          [dayStart],
        );
        if (this.db.toNum(spendRow?.spend) >= options.dailyAiCostCapUsd) {
          failureCategory = 'cost_cap_exceeded';
          error = `Daily AI cost cap ($${options.dailyAiCostCapUsd.toFixed(2)}) reached; verification probe skipped.`;
        }
      }
      if (!failureCategory) {
        try {
          const res = await provider.generate({
            systemPrompt: 'Return strictly {"ok":true}',
            userPrompt: 'ping',
            model,
            temperature: 0,
            maxTokens: 32,
            timeoutMs,
          });
          healthy = true;
          httpStatus = 200;
          latencyMs = res.latencyMs;
          estimatedCostUsd = res.estimatedCostUsd;
        } catch (err) {
          if (err instanceof ProviderRequestError) {
            failureCategory = err.category;
            httpStatus = err.statusCode;
            error = redactSecrets(err.message);
          } else {
            failureCategory = 'provider_error';
            error = redactSecrets((err as Error).message || 'Verification probe failed.');
          }
        }
      }
    } else {
      failureCategory = 'metadata_check_unsupported';
      error = `${provider.label} does not have a zero-cost metadata health endpoint configured. Use minimal_prompt_probe after authorising usage.`;
    }

    const status: ProviderVerificationResult['status'] = healthy ? 'verified' : 'failed';
    this.healthState.set(providerId, {
      status: healthy ? 'healthy' : 'unavailable',
      connected: healthy,
      verified: healthy,
      lastVerifiedAt: healthy ? checkedAt : this.healthState.get(providerId)?.lastVerifiedAt ?? null,
      lastHealthCheckAt: checkedAt,
      lastFailureCategory: failureCategory,
      lastError: error,
    });

    await this.persistVerification({
      provider: providerId,
      model,
      verificationMode: mode,
      status,
      httpStatus,
      latencyMs,
      failureCategory,
      errorSummary: error,
      estimatedCostUsd,
      verifiedBy: actorId,
      checkedAt,
    });

    await recordAuditEvent(this.db, {
      actorId,
      actorType: 'user',
      action: `ai_provider.verify:${providerId}`,
      resourceType: 'ai_provider',
      resourceId: providerId,
      outcome: healthy ? 'success' : 'failure',
      metadata: { model, mode, httpStatus, latencyMs, failureCategory, estimatedCostUsd },
    });

    return {
      provider: providerId,
      model,
      verificationMode: mode,
      status,
      configured: true,
      connected: healthy,
      healthy,
      verified: healthy,
      httpStatus,
      latencyMs,
      failureCategory,
      error,
      estimatedCostUsd,
      checkedAt,
    };
  }

  private async persistVerification(entry: {
    provider: string;
    model: string;
    verificationMode: string;
    status: string;
    httpStatus: number | null;
    latencyMs: number;
    failureCategory: string | null;
    errorSummary: string | null;
    estimatedCostUsd: number;
    verifiedBy: string;
    checkedAt: string;
  }): Promise<void> {
    try {
      const id = uid();
      await this.db.execute(
        `INSERT INTO provider_verifications (
           id, provider, model, verification_mode, status, http_status, latency_ms,
           failure_category, error_summary, estimated_cost_usd, verified_by, checked_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          id,
          entry.provider,
          entry.model,
          entry.verificationMode,
          entry.status,
          entry.httpStatus,
          entry.latencyMs,
          entry.failureCategory,
          entry.errorSummary,
          entry.estimatedCostUsd,
          entry.verifiedBy,
          entry.checkedAt,
        ],
      );
      if (this.verificationObserver) {
        await this.verificationObserver({ id, ...entry });
      }
    } catch {
      // Ignore if test schema lacks v0.4 table
    }
  }

  public async planCommand(options: {
    command: string;
    preferredProvider?: AIProviderId;
    preferredModel?: string;
    temperature?: number;
    maxTokens?: number;
    workspaceId: string;
    mode: 'observe' | 'plan' | 'execute' | 'optimise' | 'escalate';
    timeoutMs?: number;
    dailyAiCostCapUsd?: number;
  }): Promise<StructuredPlanResult> {
    const preferred = options.preferredProvider ?? 'local_rule_planner';
    const order: AIProviderId[] = [preferred];
    for (const candidate of ['gemini', 'openai', 'anthropic', 'local_rule_planner'] as AIProviderId[]) {
      if (!order.includes(candidate)) order.push(candidate);
    }

    const cap = options.dailyAiCostCapUsd;
    const dayStart = `${nowIso().slice(0, 10)}T00:00:00.000Z`;
    const dailySpendRow = await this.db.queryOne<{ spend: unknown }>(
      `SELECT COALESCE(SUM(estimated_cost_usd), 0) AS spend
       FROM usage_records
       WHERE created_at >= ?`,
      [dayStart],
    );
    const overCostCap = typeof cap === 'number' && cap >= 0 && this.db.toNum(dailySpendRow?.spend) >= cap;

    const errors: string[] = [];
    for (let i = 0; i < order.length; i++) {
      const providerId = order[i]!;
      const provider = this.providers.get(providerId);
      if (!provider || !provider.isConfigured()) {
        if (i === 0 && providerId !== 'local_rule_planner') {
          errors.push(`${providerId}: not configured`);
        }
        continue;
      }
      if (overCostCap && providerId !== 'local_rule_planner') {
        errors.push(`${providerId}: skipped because daily AI cost cap ($${cap?.toFixed(2)}) reached`);
        continue;
      }

      const model =
        providerId === preferred && options.preferredModel && provider.availableModels.includes(options.preferredModel)
          ? options.preferredModel
          : provider.defaultModel;

      try {
        const res = await provider.generate({
          systemPrompt: PLANNER_SYSTEM_PROMPT,
          userPrompt: options.command,
          model,
          temperature: options.temperature ?? 0.2,
          maxTokens: options.maxTokens ?? 1500,
          timeoutMs: options.timeoutMs ?? 12_000,
          context: {
            mode: options.mode,
            workspaceId: options.workspaceId,
            availableAgents: ['growth', 'sales', 'marketing', 'research', 'engineering', 'finance', 'customer_ops', 'governance'],
          },
        });

        const parsedJson = extractJsonObject(res.rawText);
        const validated = ExecutionPlanSchema.safeParse(parsedJson);
        if (!validated.success) {
          throw new Error(`Invalid structured model output: ${validated.error.issues[0]?.message ?? 'schema mismatch'}`);
        }

        await this.recordUsage({
          provider: res.provider,
          model: res.model,
          inputTokens: res.inputTokens,
          outputTokens: res.outputTokens,
          estimatedCostUsd: res.estimatedCostUsd,
          latencyMs: res.latencyMs,
          success: true,
          errorMessage: null,
        });
        const prevHealth = this.healthState.get(providerId);
        const ts = nowIso();
        this.healthState.set(providerId, {
          status: 'healthy',
          connected: true,
          verified: true,
          lastVerifiedAt: ts,
          lastHealthCheckAt: ts,
          lastFailureCategory: null,
          lastError: null,
        });
        void prevHealth;

        const usedFallback = providerId !== preferred;
        return {
          plan: validated.data,
          provider: res.provider,
          model: res.model,
          inputTokens: res.inputTokens,
          outputTokens: res.outputTokens,
          estimatedCostUsd: res.estimatedCostUsd,
          latencyMs: res.latencyMs,
          usedFallback,
          classification: validated.data.classification,
          note: usedFallback
            ? `Fallback used (${provider.label}) because: ${errors.join('; ') || 'preferred provider unavailable'}.`
            : `Planned via ${provider.label} (${res.model}).`,
        };
      } catch (err) {
        const message = redactSecrets((err as Error).message || 'Provider error');
        const failureCategory =
          err instanceof ProviderRequestError ? err.category : message.toLowerCase().includes('invalid structured') ? 'invalid_response' : 'provider_error';
        errors.push(`${providerId}: ${message}`);
        this.healthState.set(providerId, {
          status: 'unavailable',
          connected: false,
          verified: false,
          lastVerifiedAt: this.healthState.get(providerId)?.lastVerifiedAt ?? null,
          lastHealthCheckAt: nowIso(),
          lastFailureCategory: failureCategory,
          lastError: message,
        });
        await this.recordUsage({
          provider: providerId,
          model,
          inputTokens: 0,
          outputTokens: 0,
          estimatedCostUsd: 0,
          latencyMs: 0,
          success: false,
          errorMessage: message,
        });
      }
    }

    throw new Error(`All AI providers failed: ${errors.join(' | ')}`);
  }

  public async chat(params: {
    systemPrompt: string;
    messages: Array<{ role: 'user' | 'assistant'; content: string }>;
    attachments?: Array<{ name: string; mimeType: string; sizeBytes: number; base64Data: string }>;
    enableWebSearch?: boolean;
    preferredProvider?: AIProviderId;
    preferredModel?: string;
    temperature?: number;
    maxTokens?: number;
  }): Promise<{
    reply: string;
    provider: AIProviderId;
    model: string;
    latencyMs: number;
    needsApiKey: boolean;
    sources: Array<{ title: string; url: string; domain: string; snippet?: string }>;
    searchQueries: string[];
  }> {
    const order: Array<'gemini' | 'openai' | 'anthropic'> = ['gemini', 'openai', 'anthropic'];
    const preferred =
      params.preferredProvider && params.preferredProvider !== 'local_rule_planner'
        ? params.preferredProvider
        : null;
    const candidates: Array<'gemini' | 'openai' | 'anthropic'> = preferred
      ? [preferred, ...order.filter((id) => id !== preferred)]
      : order;

    const configuredCandidates = candidates.filter((id) => this.providers.get(id)?.isConfigured());
    if (configuredCandidates.length === 0) {
      return {
        reply:
          "I'm ready to chat! I don't have an AI key connected yet.\n\n" +
          'Click **Add AI Key** at the top and paste a **Google Gemini** (recommended — free tier available), **OpenAI**, or **Anthropic** key. Once you save it, every message will be answered live right here.',
        provider: 'local_rule_planner',
        model: 'setup-ready',
        latencyMs: 0,
        needsApiKey: true,
        sources: [],
        searchQueries: [],
      };
    }

    const errors: string[] = [];
    for (const providerId of configuredCandidates) {
      const adapter = this.providers.get(providerId);
      if (!adapter) continue;
      const model =
        providerId === preferred && params.preferredModel && adapter.availableModels.includes(params.preferredModel)
          ? params.preferredModel
          : adapter.defaultModel;

      try {
        let res: {
          rawText: string;
          provider: AIProviderId;
          model: string;
          inputTokens: number;
          outputTokens: number;
          estimatedCostUsd: number;
          latencyMs: number;
          sources?: Array<{ title: string; url: string; domain: string; snippet?: string }>;
          searchQueries?: string[];
        };
        if (adapter instanceof GeminiProvider) {
          res = await adapter.generateChat({
            systemPrompt: params.systemPrompt,
            messages: params.messages,
            attachments: params.attachments,
            enableWebSearch: params.enableWebSearch,
            model,
            temperature: params.temperature,
            maxTokens: params.maxTokens,
          });
        } else if (adapter instanceof OpenAIProvider) {
          res = await adapter.generateChat({
            systemPrompt: params.systemPrompt,
            messages: params.messages,
            attachments: params.attachments,
            model,
            temperature: params.temperature,
            maxTokens: params.maxTokens,
          });
        } else if (adapter instanceof AnthropicProvider) {
          res = await adapter.generateChat({
            systemPrompt: params.systemPrompt,
            messages: params.messages,
            attachments: params.attachments,
            model,
            temperature: params.temperature,
            maxTokens: params.maxTokens,
          });
        } else {
          continue;
        }

        const ts = nowIso();
        this.healthState.set(providerId, {
          status: 'healthy',
          connected: true,
          verified: true,
          lastVerifiedAt: ts,
          lastHealthCheckAt: ts,
          lastFailureCategory: null,
          lastError: null,
        });
        await this.recordUsage({
          provider: res.provider,
          model: res.model,
          inputTokens: res.inputTokens,
          outputTokens: res.outputTokens,
          estimatedCostUsd: res.estimatedCostUsd,
          latencyMs: res.latencyMs,
          success: true,
          errorMessage: null,
        });
        return {
          reply: res.rawText,
          provider: res.provider,
          model: res.model,
          latencyMs: res.latencyMs,
          needsApiKey: false,
          sources: res.sources ?? [],
          searchQueries: res.searchQueries ?? [],
        };
      } catch (err) {
        const message = redactSecrets((err as Error).message || 'AI provider error');
        errors.push(`${adapter.label}: ${message}`);
        this.healthState.set(providerId, {
          status: 'unavailable',
          connected: false,
          verified: false,
          lastVerifiedAt: this.healthState.get(providerId)?.lastVerifiedAt ?? null,
          lastHealthCheckAt: nowIso(),
          lastFailureCategory: err instanceof ProviderRequestError ? err.category : 'provider_error',
          lastError: message,
        });
        await this.recordUsage({
          provider: providerId,
          model,
          inputTokens: 0,
          outputTokens: 0,
          estimatedCostUsd: 0,
          latencyMs: 0,
          success: false,
          errorMessage: message,
        });
      }
    }

    throw new Error(errors.join(' | ') || 'All configured AI providers failed.');
  }

  public async generateImage(prompt: string): Promise<{
    mimeType: string;
    dataUrl: string;
    model: string;
    caption: string;
    latencyMs: number;
  }> {
    const gemini = this.providers.get('gemini');
    if (!(gemini instanceof GeminiProvider) || !gemini.isConfigured()) {
      throw new Error('Add a Google Gemini API key (via Add AI Key) to generate images.');
    }
    const res = await gemini.generateImage(prompt);
    await this.recordUsage({
      provider: 'gemini',
      model: res.model,
      inputTokens: 0,
      outputTokens: 0,
      estimatedCostUsd: res.estimatedCostUsd,
      latencyMs: res.latencyMs,
      success: true,
      errorMessage: null,
    });
    return {
      mimeType: res.mimeType,
      dataUrl: `data:${res.mimeType};base64,${res.base64Data}`,
      model: res.model,
      caption: res.caption,
      latencyMs: res.latencyMs,
    };
  }

  private async recordUsage(entry: {
    provider: string;
    model: string;
    inputTokens: number;
    outputTokens: number;
    estimatedCostUsd: number;
    latencyMs: number;
    success: boolean;
    errorMessage: string | null;
  }): Promise<void> {
    await this.db.execute(
      `INSERT INTO usage_records (
         id, provider, model, agent_id, task_id, input_tokens, output_tokens,
         estimated_cost_usd, latency_ms, success, error_message, created_at
       ) VALUES (?, ?, ?, 'core', NULL, ?, ?, ?, ?, ?, ?, ?)`,
      [
        uid(),
        entry.provider,
        entry.model,
        entry.inputTokens,
        entry.outputTokens,
        entry.estimatedCostUsd,
        entry.latencyMs,
        this.db.toBool(entry.success),
        entry.errorMessage,
        nowIso(),
      ],
    );
  }
}

function extractJsonObject(raw: string): unknown {
  const trimmed = raw.trim();
  if (trimmed.startsWith('{') && trimmed.endsWith('}')) {
    return JSON.parse(trimmed);
  }
  const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fenced?.[1]) {
    return JSON.parse(fenced[1].trim());
  }
  const start = trimmed.indexOf('{');
  const end = trimmed.lastIndexOf('}');
  if (start !== -1 && end > start) {
    return JSON.parse(trimmed.slice(start, end + 1));
  }
  throw new Error('Model response did not contain a valid JSON object.');
}
