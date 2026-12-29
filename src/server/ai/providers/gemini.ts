import type { AIProviderAdapter, AIRequest, AIResponse } from '../providerTypes.js';

export class GeminiProvider implements AIProviderAdapter {
  public readonly id = 'gemini' as const;
  public readonly label = 'Google Gemini';
  public readonly availableModels = ['gemini-2.0-flash', 'gemini-1.5-pro', 'gemini-1.5-flash'];

  constructor(
    private readonly apiKey: string | null,
    public readonly defaultModel: string,
  ) {}

  public isConfigured(): boolean {
    return Boolean(this.apiKey);
  }

  public async generate(request: AIRequest): Promise<AIResponse> {
    if (!this.apiKey) {
      throw new Error('Google Gemini is not configured (missing GEMINI_API_KEY).');
    }
    const start = Date.now();
    const model = request.model || this.defaultModel;
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`;

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), request.timeoutMs);

    try {
      const res = await fetch(url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-goog-api-key': this.apiKey,
        },
        body: JSON.stringify({
          systemInstruction: { parts: [{ text: request.systemPrompt }] },
          contents: [{ role: 'user', parts: [{ text: request.userPrompt }] }],
          generationConfig: {
            temperature: request.temperature,
            maxOutputTokens: request.maxTokens,
            responseMimeType: 'application/json',
          },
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
        throw new Error(`Gemini API ${cls} (HTTP ${res.status})`);
      }

      const data = (await res.json()) as {
        candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
        usageMetadata?: { promptTokenCount?: number; candidatesTokenCount?: number };
      };
      const rawText = data.candidates?.[0]?.content?.parts?.[0]?.text ?? '';
      if (!rawText) throw new Error('Gemini returned empty completion content.');
      if (rawText.length > 65_536) throw new Error('Gemini response exceeded maximum safe size (64 KiB).');

      const inputTokens = data.usageMetadata?.promptTokenCount ?? 0;
      const outputTokens = data.usageMetadata?.candidatesTokenCount ?? 0;
      const estimatedCostUsd = (inputTokens * 0.0001 + outputTokens * 0.0004) / 1000;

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
