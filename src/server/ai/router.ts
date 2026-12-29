import type { DatabaseAdapter } from '../db/types.js';
import { nowIso, uid } from '../db/types.js';
import type { AIProviderId, AIProviderStatus } from '../../shared/types.js';
import type { AIProviderAdapter, StructuredPlanResult } from './providerTypes.js';
import { ExecutionPlanSchema } from './providerTypes.js';
import { GeminiProvider } from './providers/gemini.js';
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

export class AIRouter {
  private readonly providers: Map<AIProviderId, AIProviderAdapter>;
  private readonly healthState = new Map<AIProviderId, { status: 'healthy' | 'unavailable' | 'unknown'; lastError: string | null }>();

  constructor(
    private readonly db: DatabaseAdapter,
    config: AppConfig,
    customProviders?: AIProviderAdapter[],
  ) {
    const list: AIProviderAdapter[] = customProviders ?? [
      new GeminiProvider(config.aiKeys.gemini, config.defaultModels.gemini),
      new OpenAIProvider(config.aiKeys.openai, config.defaultModels.openai),
      new AnthropicProvider(config.aiKeys.anthropic, config.defaultModels.anthropic),
      new LocalRulePlannerProvider(),
    ];
    this.providers = new Map(list.map((p) => [p.id, p]));
    for (const p of list) {
      this.healthState.set(p.id, {
        status: p.isConfigured() ? (p.id === 'local_rule_planner' ? 'healthy' : 'unknown') : 'unavailable',
        lastError: p.isConfigured() ? null : 'API key not configured in server environment.',
      });
    }
  }

  public listProviderStatuses(): AIProviderStatus[] {
    return Array.from(this.providers.values()).map((p) => {
      const health = this.healthState.get(p.id) ?? { status: 'unknown', lastError: null };
      const configured = p.isConfigured();
      return {
        id: p.id,
        label: p.label,
        configured,
        capabilityStatus:
          p.id === 'local_rule_planner'
            ? 'operational'
            : configured
              ? health.status === 'unavailable'
                ? 'unavailable'
                : 'operational'
              : 'awaiting_configuration',
        selectedModel: p.defaultModel,
        availableModels: p.availableModels,
        healthStatus: configured ? health.status : 'unavailable',
        lastError: health.lastError,
        note:
          p.id === 'local_rule_planner'
            ? 'Built-in deterministic planner used when no external LLM key is configured. Does not make network calls or fabricate LLM reasoning.'
            : configured
              ? 'Server-side API key detected. Keys are never exposed to the browser.'
              : 'No server API key configured. Select provider after adding the key to your environment.',
      };
    });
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
        this.healthState.set(providerId, { status: 'healthy', lastError: null });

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
        errors.push(`${providerId}: ${message}`);
        this.healthState.set(providerId, { status: 'unavailable', lastError: message });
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
