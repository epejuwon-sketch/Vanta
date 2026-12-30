import type { AIProviderAdapter, AIRequest, AIResponse } from '../providerTypes.js';

export class OpenAIProvider implements AIProviderAdapter {
  public readonly id = 'openai' as const;
  public readonly label = 'OpenAI';
  public readonly availableModels = ['gpt-4o-mini', 'gpt-4o', 'gpt-4.1-mini'];

  constructor(
    private readonly apiKey: string | null,
    public readonly defaultModel: string,
  ) {}

  public isConfigured(): boolean {
    return Boolean(this.apiKey);
  }

  public async generate(request: AIRequest): Promise<AIResponse> {
    if (!this.apiKey) {
      throw new Error('OpenAI is not configured (missing OPENAI_API_KEY).');
    }
    const start = Date.now();
    const model = request.model || this.defaultModel;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), request.timeoutMs);

    try {
      const res = await fetch('https://api.openai.com/v1/chat/completions', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${this.apiKey}`,
        },
        body: JSON.stringify({
          model,
          temperature: request.temperature,
          max_tokens: request.maxTokens,
          response_format: { type: 'json_object' },
          messages: [
            { role: 'system', content: request.systemPrompt },
            { role: 'user', content: request.userPrompt },
          ],
        }),
        redirect: 'error',
        signal: controller.signal,
      });

      if (!res.ok) {
        const cls =
          res.status === 401 || res.status === 403
            ? 'authentication error'
            : res.status === 429
              ? 'rate limit exceeded'
              : res.status >= 500
                ? 'upstream outage'
                : 'request error';
        throw new Error(`OpenAI API ${cls} (HTTP ${res.status})`);
      }

      const data = (await res.json()) as {
        choices?: Array<{ message?: { content?: string } }>;
        usage?: { prompt_tokens?: number; completion_tokens?: number };
      };
      const rawText = data.choices?.[0]?.message?.content ?? '';
      if (!rawText) throw new Error('OpenAI returned empty completion content.');
      if (rawText.length > 65_536) throw new Error('OpenAI response exceeded maximum safe size (64 KiB).');

      const inputTokens = data.usage?.prompt_tokens ?? 0;
      const outputTokens = data.usage?.completion_tokens ?? 0;
      const estimatedCostUsd = (inputTokens * 0.00015 + outputTokens * 0.0006) / 1000;

      return {
        provider: this.id,
        model,
        rawText,
        inputTokens,
        outputTokens,
        estimatedCostUsd,
        latencyMs: Date.now() - start,
      };
    } finally {
      clearTimeout(timer);
    }
  }

  public async generateChat(request: {
    systemPrompt: string;
    messages: Array<{ role: 'user' | 'assistant'; content: string }>;
    model?: string;
    temperature?: number;
    maxTokens?: number;
    timeoutMs?: number;
  }): Promise<AIResponse> {
    if (!this.apiKey) {
      throw new Error('OpenAI is not configured (missing OPENAI_API_KEY).');
    }
    const start = Date.now();
    const model = request.model || this.defaultModel;
    const timeoutMs = request.timeoutMs ?? 25_000;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const res = await fetch('https://api.openai.com/v1/chat/completions', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${this.apiKey}`,
        },
        body: JSON.stringify({
          model,
          temperature: request.temperature ?? 0.5,
          max_tokens: Math.min(4096, request.maxTokens ?? 2048),
          messages: [
            { role: 'system', content: request.systemPrompt },
            ...request.messages.slice(-24).map((m) => ({
              role: m.role,
              content: m.content.slice(0, 16_000),
            })),
          ],
        }),
        redirect: 'error',
        signal: controller.signal,
      });
      if (!res.ok) {
        throw new Error(
          res.status === 401 || res.status === 403
            ? 'Your OpenAI API key was rejected. Please double-check the key.'
            : res.status === 429
              ? 'OpenAI rate limit reached. Please wait a moment and try again.'
              : `OpenAI API returned HTTP ${res.status}.`,
        );
      }
      const data = (await res.json()) as {
        choices?: Array<{ message?: { content?: string } }>;
        usage?: { prompt_tokens?: number; completion_tokens?: number };
      };
      const rawText = data.choices?.[0]?.message?.content?.trim() ?? '';
      if (!rawText) throw new Error('OpenAI returned an empty reply.');
      const inputTokens = data.usage?.prompt_tokens ?? 0;
      const outputTokens = data.usage?.completion_tokens ?? 0;
      const estimatedCostUsd = (inputTokens * 0.00015 + outputTokens * 0.0006) / 1000;
      return {
        provider: this.id,
        model,
        rawText: rawText.slice(0, 65_536),
        inputTokens,
        outputTokens,
        estimatedCostUsd,
        latencyMs: Date.now() - start,
      };
    } finally {
      clearTimeout(timer);
    }
  }
}
