import type { AIProviderAdapter, AIRequest, AIResponse } from '../providerTypes.js';

export class AnthropicProvider implements AIProviderAdapter {
  public readonly id = 'anthropic' as const;
  public readonly label = 'Anthropic Claude';
  public readonly availableModels = ['claude-3-5-sonnet-latest', 'claude-3-5-haiku-latest'];

  constructor(
    private readonly apiKey: string | null,
    public readonly defaultModel: string,
  ) {}

  public isConfigured(): boolean {
    return Boolean(this.apiKey);
  }

  public async generate(request: AIRequest): Promise<AIResponse> {
    if (!this.apiKey) {
      throw new Error('Anthropic is not configured (missing ANTHROPIC_API_KEY).');
    }
    const start = Date.now();
    const model = request.model || this.defaultModel;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), request.timeoutMs);

    try {
      const res = await fetch('https://api.anthropic.com/v1/messages', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-api-key': this.apiKey,
          'anthropic-version': '2023-06-01',
        },
        body: JSON.stringify({
          model,
          max_tokens: request.maxTokens,
          temperature: request.temperature,
          system: request.systemPrompt,
          messages: [{ role: 'user', content: request.userPrompt }],
        }),
        signal: controller.signal,
      });

      if (!res.ok) {
        throw new Error(`Anthropic API returned HTTP ${res.status}`);
      }

      const data = (await res.json()) as {
        content?: Array<{ type?: string; text?: string }>;
        usage?: { input_tokens?: number; output_tokens?: number };
      };
      const rawText = data.content?.find((c) => c.type === 'text')?.text ?? '';
      if (!rawText) throw new Error('Anthropic returned empty completion content.');

      const inputTokens = data.usage?.input_tokens ?? 0;
      const outputTokens = data.usage?.output_tokens ?? 0;
      const estimatedCostUsd = (inputTokens * 0.003 + outputTokens * 0.015) / 1000;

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
}
