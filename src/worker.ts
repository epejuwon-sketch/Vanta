interface AssetsBinding {
  fetch(input: Request): Promise<Response>;
}

interface WorkerEnv {
  ASSETS: AssetsBinding;
  /**
   * Origin URL (HTTPS only) of the deployed VANTA Node.js backend (`src/server/index.ts`).
   * Configure in Cloudflare Worker -> Settings -> Variables & Secrets.
   */
  BACKEND_ORIGIN?: string;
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

function jsonResponse(body: Record<string, unknown>, status: number): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
      'x-content-type-options': 'nosniff',
    },
  });
}

function parseBackendOrigin(raw: string | undefined): URL | null {
  const trimmed = raw?.trim();
  if (!trimmed) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'https:') return null;
    if (parsed.username || parsed.password) return null;
    return parsed;
  } catch {
    return null;
  }
}

export default {
  async fetch(request: Request, env: WorkerEnv): Promise<Response> {
    const url = new URL(request.url);

    // Handle all /api and /api/* requests before static assets (prevents 405 on POST).
    if (url.pathname === '/api' || url.pathname.startsWith('/api/')) {
      const rawOrigin = env.BACKEND_ORIGIN?.trim();
      if (!rawOrigin) {
        return jsonResponse(
          {
            error:
              'VANTA backend API is not connected yet. Deploy the Node.js server (src/server/index.ts) and set BACKEND_ORIGIN (https://...) in Cloudflare Worker Settings -> Variables & Secrets.',
            code: 'BACKEND_ORIGIN_NOT_CONFIGURED',
          },
          503,
        );
      }

      const backendOrigin = parseBackendOrigin(rawOrigin);
      if (!backendOrigin) {
        return jsonResponse(
          {
            error: 'Invalid BACKEND_ORIGIN configuration. Expected a valid https:// origin without embedded credentials.',
            code: 'INVALID_BACKEND_ORIGIN',
          },
          500,
        );
      }

      const targetUrl = new URL(`${url.pathname}${url.search}`, backendOrigin.origin);
      const headers = new Headers();
      for (const name of FORWARDED_REQUEST_HEADERS) {
        const value = request.headers.get(name);
        if (value !== null) {
          headers.set(name, value);
        }
      }
      // Pass the original public origin so backend CSRF & cookie checks stay truthful.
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

        const responseHeaders = new Headers(upstream.headers);
        responseHeaders.set('cache-control', responseHeaders.get('cache-control') ?? 'no-store');
        responseHeaders.set('x-content-type-options', 'nosniff');

        return new Response(upstream.body, {
          status: upstream.status,
          statusText: upstream.statusText,
          headers: responseHeaders,
        });
      } catch (err) {
        console.error(
          JSON.stringify({
            event: 'worker.api_proxy_error',
            path: url.pathname,
            error: err instanceof Error ? err.message : 'Upstream fetch failed',
          }),
        );
        return jsonResponse(
          {
            error: 'Unable to reach the configured VANTA backend API.',
            code: 'BACKEND_UNREACHABLE',
          },
          502,
        );
      }
    }

    return env.ASSETS.fetch(request);
  },
};
