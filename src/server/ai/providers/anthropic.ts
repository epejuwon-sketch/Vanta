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
        throw new Error(`Anthropic API ${cls} (HTTP ${res.status})`);
      }

      const data = (await res.json()) as {
        content?: Array<{ type?: string; text?: string }>;
        usage?: { input_tokens?: number; output_tokens?: number };
      };
      const rawText = data.content?.find((c) => c.type === 'text')?.text ?? '';
      if (!rawText) throw new Error('Anthropic returned empty completion content.');
      if (rawText.length > 65_536) throw new Error('Anthropic response exceeded maximum safe size (64 KiB).');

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

  public async generateChat(request: {
    systemPrompt: string;
    messages: Array<{ role: 'user' | 'assistant'; content: string }>;
    attachments?: Array<{ name: string; mimeType: string; sizeBytes: number; base64Data: string }>;
    model?: string;
    temperature?: number;
    maxTokens?: number;
    timeoutMs?: number;
  }): Promise<AIResponse> {
    if (!this.apiKey) {
      throw new Error('Anthropic is not configured (missing ANTHROPIC_API_KEY).');
    }
    const start = Date.now();
    const model = request.model || this.defaultModel;
    const timeoutMs = request.timeoutMs ?? 25_000;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    const sliced = request.messages.slice(-24);
    const formattedMessages = sliced.map((m, idx) => {
      const isLastUser = idx === sliced.length - 1 && m.role === 'user';
      if (!isLastUser || !request.attachments?.length) {
        return { role: m.role, content: m.content.slice(0, 16_000) };
      }
      const blocks: Array<Record<string, unknown>> = [{ type: 'text', text: m.content.slice(0, 16_000) }];
      for (const att of request.attachments.slice(0, 4)) {
        if (['image/jpeg', 'image/png', 'image/gif', 'image/webp'].includes(att.mimeType)) {
          blocks.push({
            type: 'image',
            source: { type: 'base64', media_type: att.mimeType, data: att.base64Data },
          });
        } else if (att.mimeType.startsWith('text/') || att.mimeType === 'application/json') {
          const decoded = Buffer.from(att.base64Data, 'base64').toString('utf8').slice(0, 20_000);
          blocks.push({ type: 'text', text: `\n[Attached file: ${att.name}]\n${decoded}` });
        } else {
          blocks.push({ type: 'text', text: `\n[Attached file: ${att.name} (${att.mimeType})]` });
        }
      }
      return { role: m.role, content: blocks };
    });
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
          max_tokens: Math.min(4096, request.maxTokens ?? 2048),
          temperature: request.temperature ?? 0.5,
          system: request.systemPrompt,
          messages: formattedMessages,
        }),
        redirect: 'error',
        signal: controller.signal,
      });
      if (!res.ok) {
        throw new Error(
          res.status === 401 || res.status === 403
            ? 'Your Anthropic API key was rejected. Please double-check the key.'
            : res.status === 429
              ? 'Anthropic rate limit reached. Please wait a moment and try again.'
              : `Anthropic API returned HTTP ${res.status}.`,
        );
      }
      const data = (await res.json()) as {
        content?: Array<{ type?: string; text?: string }>;
        usage?: { input_tokens?: number; output_tokens?: number };
      };
      const rawText = data.content?.find((c) => c.type === 'text')?.text?.trim() ?? '';
      if (!rawText) throw new Error('Anthropic returned an empty reply.');
      const inputTokens = data.usage?.input_tokens ?? 0;
      const outputTokens = data.usage?.output_tokens ?? 0;
      const estimatedCostUsd = (inputTokens * 0.003 + outputTokens * 0.015) / 1000;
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
