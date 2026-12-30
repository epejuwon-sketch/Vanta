import type { AIProviderAdapter, AIRequest, AIResponse } from '../providerTypes.js';

export class ProviderRequestError extends Error {
  constructor(
    message: string,
    public readonly statusCode: number | null,
    public readonly category: 'auth' | 'rate_limit' | 'outage' | 'timeout' | 'invalid_response' | 'config',
    public readonly retryAfterSeconds: number | null = null,
  ) {
    super(message);
    this.name = 'ProviderRequestError';
  }
}

const GEMINI_MODEL_PATTERN = /^[a-z0-9][a-z0-9._-]{1,64}$/i;

/**
 * Published approximate USD per 1M token estimates (read-only informational estimates).
 * Unknown models explicitly report `null` instead of fabricating pricing.
 */
const GEMINI_PRICING_PER_1M_USD: Record<string, { input: number; output: number }> = {
  'gemini-4-hydrogen': { input: 1.5, output: 7.5 },
  'gemini-3.8-flash': { input: 0.75, output: 3.75 },
  'gemini-3.5-flash-lite': { input: 0.3, output: 2.5 },
  // Historical informational rates kept for legacy usage records / tests
  'gemini-2.0-flash': { input: 0.1, output: 0.4 },
  'gemini-2.5-flash': { input: 0.15, output: 0.6 },
  'gemini-2.5-pro': { input: 1.25, output: 10.0 },
};

const ACTIVE_GEMINI_MODELS = ['gemini-3.5-flash-lite', 'gemini-3.8-flash', 'gemini-4-hydrogen'] as const;

function parseRetryAfter(header: string | null): number | null {
  if (!header) return null;
  const seconds = Number.parseInt(header.trim(), 10);
  if (Number.isFinite(seconds) && seconds >= 0 && seconds <= 3600) return seconds;
  return null;
}

export class GeminiProvider implements AIProviderAdapter {
  public readonly id = 'gemini' as const;
  public readonly label = 'Google Gemini';
  public readonly availableModels = [...ACTIVE_GEMINI_MODELS];

  constructor(
    private readonly apiKey: string | null,
    public readonly defaultModel: string,
  ) {
    if (defaultModel && !GEMINI_MODEL_PATTERN.test(defaultModel)) {
      throw new ProviderRequestError(`Invalid Gemini model name '${defaultModel}'.`, null, 'config');
    }
  }

  public isConfigured(): boolean {
    return Boolean(this.apiKey);
  }

  private async discoverAvailableModel(timeoutMs = 5000): Promise<string | null> {
    if (!this.apiKey) return null;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const res = await fetch('https://generativelanguage.googleapis.com/v1beta/models', {
        method: 'GET',
        headers: { 'x-goog-api-key': this.apiKey },
        redirect: 'error',
        signal: controller.signal,
      });
      if (!res.ok) return null;
      const data = (await res.json()) as {
        models?: Array<{ name?: string; supportedGenerationMethods?: string[] }>;
      };
      const candidates = (data.models ?? [])
        .filter((m) => m.name?.startsWith('models/gemini-') && m.supportedGenerationMethods?.includes('generateContent'))
        .map((m) => (m.name ?? '').replace(/^models\//, ''))
        .filter((name) => name && !/tts|audio|live|embed|image|imagen|veo|video|robotics|computer-use|decision|transcribe|translate|lyria/i.test(name));
      for (const preferred of ACTIVE_GEMINI_MODELS) {
        if (candidates.includes(preferred)) return preferred;
      }
      return candidates.find((c) => /flash|hydrogen/i.test(c)) ?? candidates[0] ?? null;
    } catch {
      return null;
    } finally {
      clearTimeout(timer);
    }
  }

  public async healthCheck(timeoutMs = 5000): Promise<{
    healthy: boolean;
    latencyMs: number;
    statusCode: number | null;
    error: string | null;
  }> {
    if (!this.apiKey) {
      return { healthy: false, latencyMs: 0, statusCode: null, error: 'GEMINI_API_KEY is not configured.' };
    }
    const start = Date.now();
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(this.defaultModel)}`;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const res = await fetch(url, {
        method: 'GET',
        headers: { 'x-goog-api-key': this.apiKey },
        redirect: 'error',
        signal: controller.signal,
      });
      const latencyMs = Date.now() - start;
      if (res.ok) {
        return { healthy: true, latencyMs, statusCode: res.status, error: null };
      }
      // If the single default model returned 404 (deprecated/renamed), verify key against active models list
      if (res.status === 404) {
        const discovered = await this.discoverAvailableModel(timeoutMs);
        if (discovered) {
          return { healthy: true, latencyMs: Date.now() - start, statusCode: 200, error: null };
        }
      }
      const msg =
        res.status === 401 || res.status === 403
          ? 'Authentication failed (check GEMINI_API_KEY).'
          : res.status === 429
            ? 'Rate limit exceeded.'
            : `Upstream returned HTTP ${res.status}.`;
      return { healthy: false, latencyMs, statusCode: res.status, error: msg };
    } catch (err) {
      const msg = (err as Error).name === 'AbortError' ? 'Health check timed out.' : 'Network error reaching Gemini API.';
      return { healthy: false, latencyMs: Date.now() - start, statusCode: null, error: msg };
    } finally {
      clearTimeout(timer);
    }
  }

  public async generate(request: AIRequest): Promise<AIResponse> {
    if (!this.apiKey) {
      throw new ProviderRequestError('Google Gemini is not configured (missing GEMINI_API_KEY).', null, 'config');
    }
    const start = Date.now();
    const model = request.model || this.defaultModel;
    if (!GEMINI_MODEL_PATTERN.test(model)) {
      throw new ProviderRequestError(`Invalid Gemini model name '${model}'.`, null, 'config');
    }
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
        const retryAfter = parseRetryAfter(res.headers.get('retry-after'));
        if (res.status === 401 || res.status === 403) {
          throw new ProviderRequestError(`Gemini API authentication error (HTTP ${res.status})`, res.status, 'auth');
        }
        if (res.status === 429) {
          throw new ProviderRequestError(
            `Gemini API rate limit exceeded (HTTP 429)${retryAfter !== null ? ` — retry after ${retryAfter}s` : ''}`,
            429,
            'rate_limit',
            retryAfter,
          );
        }
        throw new ProviderRequestError(
          `Gemini API ${res.status >= 500 ? 'upstream outage' : 'request error'} (HTTP ${res.status})`,
          res.status,
          res.status >= 500 ? 'outage' : 'invalid_response',
        );
      }

      const data = (await res.json()) as {
        candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
        usageMetadata?: { promptTokenCount?: number; candidatesTokenCount?: number };
      };
      const rawText = data.candidates?.[0]?.content?.parts?.[0]?.text ?? '';
      if (!rawText) {
        throw new ProviderRequestError('Gemini returned empty completion content.', res.status, 'invalid_response');
      }
      if (rawText.length > 65_536) {
        throw new ProviderRequestError('Gemini response exceeded maximum safe size (64 KiB).', res.status, 'invalid_response');
      }

      const inputTokens = Math.max(0, Number(data.usageMetadata?.promptTokenCount ?? 0));
      const outputTokens = Math.max(0, Number(data.usageMetadata?.candidatesTokenCount ?? 0));
      const rates = GEMINI_PRICING_PER_1M_USD[model];
      const estimatedCostUsd = rates ? (inputTokens * rates.input + outputTokens * rates.output) / 1_000_000 : 0;

      return {
        provider: this.id,
        model,
        rawText,
        inputTokens,
        outputTokens,
        estimatedCostUsd,
        latencyMs: Date.now() - start,
      };
    } catch (err) {
      if (err instanceof ProviderRequestError) throw err;
      if ((err as Error).name === 'AbortError') {
        throw new ProviderRequestError(`Gemini API request timed out after ${request.timeoutMs}ms.`, null, 'timeout');
      }
      throw new ProviderRequestError('Gemini API network request failed.', null, 'outage');
    } finally {
      clearTimeout(timer);
    }
  }

  public async generateText(request: {
    systemPrompt: string;
    userPrompt: string;
    model?: string;
    temperature?: number;
    maxTokens?: number;
    timeoutMs?: number;
  }): Promise<AIResponse> {
    if (!this.apiKey) {
      throw new ProviderRequestError('Google Gemini is not configured (missing GEMINI_API_KEY).', null, 'config');
    }
    const start = Date.now();
    const model = request.model || this.defaultModel;
    if (!GEMINI_MODEL_PATTERN.test(model)) {
      throw new ProviderRequestError(`Invalid Gemini model name '${model}'.`, null, 'config');
    }
    const timeoutMs = request.timeoutMs ?? 20_000;
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const res = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-goog-api-key': this.apiKey },
        body: JSON.stringify({
          systemInstruction: { parts: [{ text: request.systemPrompt }] },
          contents: [{ role: 'user', parts: [{ text: request.userPrompt }] }],
          generationConfig: {
            temperature: request.temperature ?? 0.3,
            maxOutputTokens: Math.min(4096, request.maxTokens ?? 1500),
          },
        }),
        redirect: 'error',
        signal: controller.signal,
      });
      if (!res.ok) {
        const category = res.status === 401 || res.status === 403 ? 'auth' : res.status === 429 ? 'rate_limit' : 'outage';
        throw new ProviderRequestError(`Gemini API returned HTTP ${res.status}.`, res.status, category);
      }
      const data = (await res.json()) as {
        candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
        usageMetadata?: { promptTokenCount?: number; candidatesTokenCount?: number };
      };
      const rawText = data.candidates?.[0]?.content?.parts?.[0]?.text?.trim() ?? '';
      if (!rawText) {
        throw new ProviderRequestError('Gemini returned empty completion text.', res.status, 'invalid_response');
      }
      const inputTokens = Math.max(0, Number(data.usageMetadata?.promptTokenCount ?? 0));
      const outputTokens = Math.max(0, Number(data.usageMetadata?.candidatesTokenCount ?? 0));
      const rates = GEMINI_PRICING_PER_1M_USD[model];
      const estimatedCostUsd = rates ? (inputTokens * rates.input + outputTokens * rates.output) / 1_000_000 : 0;
      return {
        provider: this.id,
        model,
        rawText: rawText.slice(0, 65_536),
        inputTokens,
        outputTokens,
        estimatedCostUsd,
        latencyMs: Date.now() - start,
      };
    } catch (err) {
      if (err instanceof ProviderRequestError) throw err;
      if ((err as Error).name === 'AbortError') {
        throw new ProviderRequestError(`Gemini API request timed out after ${timeoutMs}ms.`, null, 'timeout');
      }
      throw new ProviderRequestError('Gemini API network request failed.', null, 'outage');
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
      throw new ProviderRequestError('Google Gemini is not configured (missing GEMINI_API_KEY).', null, 'config');
    }
    const start = Date.now();
    const requestedModel = request.model || this.defaultModel;
    if (!GEMINI_MODEL_PATTERN.test(requestedModel)) {
      throw new ProviderRequestError(`Invalid Gemini model name '${requestedModel}'.`, null, 'config');
    }
    const timeoutMs = request.timeoutMs ?? 60_000;
    const contents = request.messages.slice(-24).map((m) => ({
      role: m.role === 'assistant' ? 'model' : 'user',
      parts: [{ text: m.content.slice(0, 16_000) }],
    }));

    const tryModels: string[] = [
      requestedModel,
      ...ACTIVE_GEMINI_MODELS.filter((m) => m !== requestedModel),
    ];
    let discoveredTried = false;
    let lastError: ProviderRequestError | null = null;

    for (let i = 0; i < tryModels.length; i++) {
      const model = tryModels[i] ?? ACTIVE_GEMINI_MODELS[0];
      const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`;
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), timeoutMs);
      const isFlashLite = model.includes('flash-lite');
      const isThinkingV3Plus = /^gemini-(?:3|4|helium)/.test(model);
      const generationConfig: Record<string, unknown> = {
        maxOutputTokens: Math.min(4096, request.maxTokens ?? 2048),
      };
      if (!isFlashLite) {
        generationConfig.temperature = request.temperature ?? 0.5;
      }
      if (isThinkingV3Plus) {
        generationConfig.thinkingConfig = {
          thinkingLevel: isFlashLite ? 'minimal' : 'low',
        };
      }
      try {
        const res = await fetch(url, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'x-goog-api-key': this.apiKey },
          body: JSON.stringify({
            systemInstruction: { parts: [{ text: request.systemPrompt }] },
            contents,
            generationConfig,
          }),
          redirect: 'error',
          signal: controller.signal,
        });

        if (!res.ok) {
          let detail = '';
          try {
            const errBody = (await res.json()) as { error?: { message?: string } };
            if (typeof errBody.error?.message === 'string') {
              detail = errBody.error.message.replace(/AIza[0-9A-Za-z_-]+/g, '[redacted]').slice(0, 160);
            }
          } catch {
            // ignore non-JSON error bodies
          }

          if (res.status === 404) {
            lastError = new ProviderRequestError(
              detail ? `Model '${model}' unavailable: ${detail}` : `Gemini model '${model}' returned HTTP 404.`,
              404,
              'outage',
            );
            if (i === tryModels.length - 1 && !discoveredTried) {
              discoveredTried = true;
              const discovered = await this.discoverAvailableModel(6000);
              if (discovered && !tryModels.includes(discovered)) {
                tryModels.push(discovered);
              }
            }
            continue;
          }

          // If a model rejects thinkingConfig with HTTP 400, retry the same model once without thinkingConfig
          if (res.status === 400 && isThinkingV3Plus && /thinking/i.test(detail)) {
            const retryCtrl = new AbortController();
            const retryTimer = setTimeout(() => retryCtrl.abort(), timeoutMs);
            try {
              const retryRes = await fetch(url, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', 'x-goog-api-key': this.apiKey },
                body: JSON.stringify({
                  systemInstruction: { parts: [{ text: request.systemPrompt }] },
                  contents,
                  generationConfig: { maxOutputTokens: Math.min(4096, request.maxTokens ?? 2048) },
                }),
                redirect: 'error',
                signal: retryCtrl.signal,
              });
              if (retryRes.ok) {
                const retryData = (await retryRes.json()) as {
                  candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
                  usageMetadata?: { promptTokenCount?: number; candidatesTokenCount?: number };
                };
                const retryText = retryData.candidates?.[0]?.content?.parts?.[0]?.text?.trim() ?? '';
                if (retryText) {
                  const inTok = Math.max(0, Number(retryData.usageMetadata?.promptTokenCount ?? 0));
                  const outTok = Math.max(0, Number(retryData.usageMetadata?.candidatesTokenCount ?? 0));
                  const rates = GEMINI_PRICING_PER_1M_USD[model];
                  return {
                    provider: this.id,
                    model,
                    rawText: retryText.slice(0, 65_536),
                    inputTokens: inTok,
                    outputTokens: outTok,
                    estimatedCostUsd: rates ? (inTok * rates.input + outTok * rates.output) / 1_000_000 : 0,
                    latencyMs: Date.now() - start,
                  };
                }
              }
            } finally {
              clearTimeout(retryTimer);
            }
          }

          const category = res.status === 401 || res.status === 403 ? 'auth' : res.status === 429 ? 'rate_limit' : 'outage';
          throw new ProviderRequestError(
            res.status === 401 || res.status === 403
              ? 'Your Gemini API key was rejected. Please double-check the key.'
              : res.status === 429
                ? 'Gemini rate limit reached. Please wait a moment and try again.'
                : detail
                  ? `Gemini API returned HTTP ${res.status}: ${detail}`
                  : `Gemini API returned HTTP ${res.status}.`,
            res.status,
            category,
          );
        }

        const data = (await res.json()) as {
          candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
          usageMetadata?: { promptTokenCount?: number; candidatesTokenCount?: number };
        };
        const rawText = data.candidates?.[0]?.content?.parts?.[0]?.text?.trim() ?? '';
        if (!rawText) {
          throw new ProviderRequestError('Gemini returned an empty reply.', res.status, 'invalid_response');
        }
        const inputTokens = Math.max(0, Number(data.usageMetadata?.promptTokenCount ?? 0));
        const outputTokens = Math.max(0, Number(data.usageMetadata?.candidatesTokenCount ?? 0));
        const rates = GEMINI_PRICING_PER_1M_USD[model];
        const estimatedCostUsd = rates ? (inputTokens * rates.input + outputTokens * rates.output) / 1_000_000 : 0;
        return {
          provider: this.id,
          model,
          rawText: rawText.slice(0, 65_536),
          inputTokens,
          outputTokens,
          estimatedCostUsd,
          latencyMs: Date.now() - start,
        };
      } catch (err) {
        if (err instanceof ProviderRequestError) throw err;
        if ((err as Error).name === 'AbortError') {
          lastError = new ProviderRequestError(`Gemini timed out after ${timeoutMs}ms.`, null, 'timeout');
          // If a slower thinking model timed out and we haven't tried flash-lite yet, jump straight to it
          if (!isFlashLite && i === 0 && tryModels.includes('gemini-3.5-flash-lite')) {
            const flIdx = tryModels.indexOf('gemini-3.5-flash-lite');
            if (flIdx > i) {
              i = flIdx - 1;
              continue;
            }
          }
          throw lastError;
        }
        throw new ProviderRequestError('Gemini network request failed.', null, 'outage');
      } finally {
        clearTimeout(timer);
      }
    }

    throw lastError ?? new ProviderRequestError('No available Gemini model found for this API key.', 404, 'outage');
  }
}
