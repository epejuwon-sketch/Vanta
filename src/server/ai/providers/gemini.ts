import type {
  AIProviderAdapter,
  AIRequest,
  AIResponse,
  ChatAIResponse,
  ChatAttachmentInput,
  WebSourceOutput,
} from '../providerTypes.js';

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
const ACTIVE_GEMINI_IMAGE_MODELS = ['gemini-nano-banana-3', 'gemini-nano-banana-2.1'] as const;

function safeDomain(urlStr: string): string {
  try {
    return new URL(urlStr).hostname.replace(/^www\./, '');
  } catch {
    return 'web';
  }
}

function extractGroundingMetadata(data: {
  candidates?: Array<{
    groundingMetadata?: {
      webSearchQueries?: string[];
      groundingChunks?: Array<{ web?: { uri?: string; title?: string } }>;
    };
  }>;
}): { sources: WebSourceOutput[]; searchQueries: string[] } {
  const gm = data.candidates?.[0]?.groundingMetadata;
  const sources: WebSourceOutput[] = [];
  const seen = new Set<string>();
  for (const chunk of gm?.groundingChunks ?? []) {
    const uri = (chunk.web?.uri ?? '').trim();
    if (!uri || (!uri.startsWith('https://') && !uri.startsWith('http://'))) continue;
    if (seen.has(uri)) continue;
    seen.add(uri);
    const title = (chunk.web?.title ?? '').trim() || safeDomain(uri);
    sources.push({
      title: title.slice(0, 120),
      url: uri,
      domain: safeDomain(uri),
    });
    if (sources.length >= 6) break;
  }
  const searchQueries = (gm?.webSearchQueries ?? [])
    .filter((q): q is string => typeof q === 'string' && q.trim().length > 0)
    .map((q) => q.trim().slice(0, 100))
    .slice(0, 4);
  return { sources, searchQueries };
}

function isTextLikeMime(mimeType: string): boolean {
  return (
    mimeType.startsWith('text/') ||
    mimeType === 'application/json' ||
    mimeType === 'application/javascript' ||
    mimeType === 'application/xml' ||
    mimeType === 'text/csv'
  );
}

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
    attachments?: ChatAttachmentInput[];
    enableWebSearch?: boolean;
    model?: string;
    temperature?: number;
    maxTokens?: number;
    timeoutMs?: number;
  }): Promise<ChatAIResponse> {
    if (!this.apiKey) {
      throw new ProviderRequestError('Google Gemini is not configured (missing GEMINI_API_KEY).', null, 'config');
    }
    const start = Date.now();
    const requestedModel = request.model || this.defaultModel;
    if (!GEMINI_MODEL_PATTERN.test(requestedModel)) {
      throw new ProviderRequestError(`Invalid Gemini model name '${requestedModel}'.`, null, 'config');
    }
    const timeoutMs = request.timeoutMs ?? 60_000;
    const sliced = request.messages.slice(-24);
    const contents = sliced.map((m, idx) => {
      const isLastUser = idx === sliced.length - 1 && m.role === 'user';
      const parts: Array<Record<string, unknown>> = [{ text: m.content.slice(0, 16_000) }];
      if (isLastUser && request.attachments?.length) {
        for (const att of request.attachments.slice(0, 4)) {
          if (isTextLikeMime(att.mimeType)) {
            const decoded = Buffer.from(att.base64Data, 'base64').toString('utf8').slice(0, 24_000);
            parts.push({ text: `\n[Attached file: ${att.name}]\n${decoded}` });
          } else {
            parts.push({
              inlineData: {
                mimeType: att.mimeType,
                data: att.base64Data,
              },
            });
          }
        }
      }
      return {
        role: m.role === 'assistant' ? 'model' : 'user',
        parts,
      };
    });

    const tryModels: string[] = [
      requestedModel,
      ...ACTIVE_GEMINI_MODELS.filter((m) => m !== requestedModel),
    ];
    let discoveredTried = false;
    let lastError: ProviderRequestError | null = null;
    let useGoogleSearch = Boolean(request.enableWebSearch);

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
      const reqBody: Record<string, unknown> = {
        systemInstruction: { parts: [{ text: request.systemPrompt }] },
        contents,
        generationConfig,
      };
      if (useGoogleSearch) {
        reqBody.tools = [{ google_search: {} }];
      }
      try {
        const res = await fetch(url, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'x-goog-api-key': this.apiKey },
          body: JSON.stringify(reqBody),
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

          // Google Search grounding requires a paid Gemini tier; fall back seamlessly without tools so chat still replies
          if (useGoogleSearch && (res.status === 400 || res.status === 403 || res.status === 429)) {
            useGoogleSearch = false;
            i -= 1;
            continue;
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
                  candidates?: Array<{
                    content?: { parts?: Array<{ text?: string }> };
                    groundingMetadata?: {
                      webSearchQueries?: string[];
                      groundingChunks?: Array<{ web?: { uri?: string; title?: string } }>;
                    };
                  }>;
                  usageMetadata?: { promptTokenCount?: number; candidatesTokenCount?: number };
                };
                const retryText = (retryData.candidates?.[0]?.content?.parts ?? [])
                  .map((p) => p.text ?? '')
                  .join('')
                  .trim();
                if (retryText) {
                  const inTok = Math.max(0, Number(retryData.usageMetadata?.promptTokenCount ?? 0));
                  const outTok = Math.max(0, Number(retryData.usageMetadata?.candidatesTokenCount ?? 0));
                  const rates = GEMINI_PRICING_PER_1M_USD[model];
                  const gm = extractGroundingMetadata(retryData);
                  return {
                    provider: this.id,
                    model,
                    rawText: retryText.slice(0, 65_536),
                    inputTokens: inTok,
                    outputTokens: outTok,
                    estimatedCostUsd: rates ? (inTok * rates.input + outTok * rates.output) / 1_000_000 : 0,
                    latencyMs: Date.now() - start,
                    sources: gm.sources,
                    searchQueries: gm.searchQueries,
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
          candidates?: Array<{
            content?: { parts?: Array<{ text?: string }> };
            groundingMetadata?: {
              webSearchQueries?: string[];
              groundingChunks?: Array<{ web?: { uri?: string; title?: string } }>;
            };
          }>;
          usageMetadata?: { promptTokenCount?: number; candidatesTokenCount?: number };
        };
        const rawText = (data.candidates?.[0]?.content?.parts ?? [])
          .map((p) => p.text ?? '')
          .join('')
          .trim();
        if (!rawText) {
          throw new ProviderRequestError('Gemini returned an empty reply.', res.status, 'invalid_response');
        }
        const inputTokens = Math.max(0, Number(data.usageMetadata?.promptTokenCount ?? 0));
        const outputTokens = Math.max(0, Number(data.usageMetadata?.candidatesTokenCount ?? 0));
        const rates = GEMINI_PRICING_PER_1M_USD[model];
        const estimatedCostUsd = rates ? (inputTokens * rates.input + outputTokens * rates.output) / 1_000_000 : 0;
        const gm = extractGroundingMetadata(data);
        return {
          provider: this.id,
          model,
          rawText: rawText.slice(0, 65_536),
          inputTokens,
          outputTokens,
          estimatedCostUsd,
          latencyMs: Date.now() - start,
          sources: gm.sources,
          searchQueries: gm.searchQueries,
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

  /**
   * Generates an image via Gemini's current Nano Banana models.
   * Paid-tier only on Google AI Studio — fails honestly when rejected or unavailable.
   */
  public async generateImage(
    prompt: string,
    timeoutMs = 45_000,
  ): Promise<{
    mimeType: string;
    base64Data: string;
    model: string;
    caption: string;
    latencyMs: number;
    estimatedCostUsd: number;
  }> {
    if (!this.apiKey) {
      throw new ProviderRequestError('Add a Google Gemini API key to generate images.', null, 'config');
    }
    const trimmed = prompt.trim().slice(0, 2000);
    if (!trimmed) {
      throw new ProviderRequestError('Image prompt cannot be empty.', null, 'invalid_response');
    }
    const start = Date.now();
    let lastError: ProviderRequestError | null = null;

    for (const model of ACTIVE_GEMINI_IMAGE_MODELS) {
      const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`;
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), timeoutMs);
      try {
        const res = await fetch(url, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'x-goog-api-key': this.apiKey },
          body: JSON.stringify({
            contents: [{ role: 'user', parts: [{ text: trimmed }] }],
            generationConfig: {
              responseModalities: ['IMAGE', 'TEXT'],
            },
          }),
          redirect: 'error',
          signal: controller.signal,
        });

        if (!res.ok) {
          let detail = '';
          try {
            const errBody = (await res.json()) as { error?: { message?: string } };
            if (typeof errBody.error?.message === 'string') {
              detail = errBody.error.message.replace(/AIza[0-9A-Za-z_-]+/g, '[redacted]').slice(0, 180);
            }
          } catch {
            // ignore non-JSON bodies
          }
          if (res.status === 404 || (res.status === 400 && /model|not supported|modality/i.test(detail))) {
            lastError = new ProviderRequestError(
              `Image model '${model}' is unavailable for this API key${detail ? `: ${detail}` : '.'}`,
              res.status,
              'outage',
            );
            continue;
          }
          if (res.status === 402 || res.status === 403 || res.status === 429) {
            throw new ProviderRequestError(
              'Image generation (Gemini Nano Banana) requires a billing-enabled Google AI Studio API key or has hit its quota. ' +
                (detail ? `Provider message: ${detail}` : `HTTP ${res.status}.`),
              res.status,
              res.status === 429 ? 'rate_limit' : 'auth',
            );
          }
          throw new ProviderRequestError(
            detail ? `Image generation failed (HTTP ${res.status}): ${detail}` : `Image generation failed (HTTP ${res.status}).`,
            res.status,
            res.status >= 500 ? 'outage' : 'invalid_response',
          );
        }

        const data = (await res.json()) as {
          candidates?: Array<{
            content?: {
              parts?: Array<{
                text?: string;
                inlineData?: { mimeType?: string; data?: string };
                inline_data?: { mime_type?: string; data?: string };
              }>;
            };
          }>;
        };
        const parts = data.candidates?.[0]?.content?.parts ?? [];
        const imgPart = parts.find((p) => p.inlineData?.data || p.inline_data?.data);
        const rawData = imgPart?.inlineData?.data ?? imgPart?.inline_data?.data ?? '';
        const mimeType = imgPart?.inlineData?.mimeType ?? imgPart?.inline_data?.mime_type ?? 'image/png';
        if (!rawData) {
          lastError = new ProviderRequestError(
            'Gemini did not return image data for this prompt.',
            res.status,
            'invalid_response',
          );
          continue;
        }
        const caption = parts
          .map((p) => p.text ?? '')
          .join(' ')
          .trim()
          .slice(0, 400);
        return {
          mimeType,
          base64Data: rawData,
          model,
          caption,
          latencyMs: Date.now() - start,
          estimatedCostUsd: 0.039,
        };
      } catch (err) {
        if (err instanceof ProviderRequestError) throw err;
        if ((err as Error).name === 'AbortError') {
          throw new ProviderRequestError(`Image generation timed out after ${timeoutMs}ms.`, null, 'timeout');
        }
        throw new ProviderRequestError('Network error reaching Gemini image API.', null, 'outage');
      } finally {
        clearTimeout(timer);
      }
    }

    throw (
      lastError ??
      new ProviderRequestError(
        'Image generation is not enabled on this API key (Nano Banana requires a billing-enabled Gemini key).',
        404,
        'outage',
      )
    );
  }
}
