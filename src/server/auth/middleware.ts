import type { MiddlewareHandler } from 'hono';
import { getCookie } from 'hono/cookie';
import type { PublicUser, UserRole } from '../../shared/types.js';
import type { AuthService } from './authService.js';

export const SESSION_COOKIE_NAME = 'vanta_session';

export type AppEnv = {
  Variables: {
    user: PublicUser;
    sessionToken: string;
  };
};

export function securityHeadersMiddleware(): MiddlewareHandler {
  return async (c, next) => {
    await next();
    c.header('X-Content-Type-Options', 'nosniff');
    c.header('X-Frame-Options', 'DENY');
    c.header('Referrer-Policy', 'strict-origin-when-cross-origin');
    c.header('Permissions-Policy', 'camera=(), geolocation=(), microphone=(self)');
    c.header(
      'Content-Security-Policy',
      "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src 'self' https://fonts.gstatic.com data:; img-src 'self' data:; connect-src 'self'; frame-ancestors 'none'; base-uri 'self'",
    );
  };
}

export function csrfOriginMiddleware(allowedOrigins: string[]): MiddlewareHandler {
  const allowedSet = new Set(allowedOrigins.map((o) => o.replace(/\/$/, '')));
  return async (c, next) => {
    const method = c.req.method.toUpperCase();
    if (method === 'GET' || method === 'HEAD' || method === 'OPTIONS') {
      return next();
    }
    const origin = c.req.header('origin');
    if (origin) {
      const normalized = origin.replace(/\/$/, '');
      const host = c.req.header('host');
      const matchesHost = host ? normalized === `http://${host}` || normalized === `https://${host}` : false;
      if (!allowedSet.has(normalized) && !matchesHost) {
        return c.json({ error: 'Cross-origin state-changing request rejected by CSRF policy.' }, 403);
      }
    }
    return next();
  };
}

export function rateLimitMiddleware(maxPerWindow = 120, windowMs = 60_000): MiddlewareHandler {
  const buckets = new Map<string, { count: number; resetAt: number }>();
  return async (c, next) => {
    const ip =
      c.req.header('x-forwarded-for')?.split(',')[0]?.trim() ||
      c.req.header('x-real-ip') ||
      'local';
    const key = `${ip}:${c.req.path.startsWith('/api/v1/auth') ? 'auth' : 'api'}`;
    const limit = key.endsWith(':auth') ? Math.min(30, maxPerWindow) : maxPerWindow;
    const now = Date.now();
    let bucket = buckets.get(key);
    if (!bucket || bucket.resetAt <= now) {
      bucket = { count: 0, resetAt: now + windowMs };
      buckets.set(key, bucket);
    }
    bucket.count += 1;
    if (bucket.count > limit) {
      return c.json({ error: 'Rate limit exceeded. Please wait before retrying.' }, 429);
    }
    await next();
  };
}

export function extractToken(c: Parameters<MiddlewareHandler>[0]): string | null {
  const authHeader = c.req.header('authorization');
  if (authHeader?.toLowerCase().startsWith('bearer ')) {
    return authHeader.slice(7).trim();
  }
  return getCookie(c, SESSION_COOKIE_NAME) ?? null;
}

export function requireAuth(authService: AuthService): MiddlewareHandler<AppEnv> {
  return async (c, next) => {
    const token = extractToken(c);
    const user = authService.getUserBySessionToken(token);
    if (!user || !token) {
      return c.json({ error: 'Authentication required.' }, 401);
    }
    c.set('user', user);
    c.set('sessionToken', token);
    await next();
  };
}

export function requireRole(allowedRoles: UserRole[]): MiddlewareHandler<AppEnv> {
  const allowed = new Set(allowedRoles);
  return async (c, next) => {
    const user = c.get('user');
    if (!user || !allowed.has(user.role)) {
      return c.json({ error: 'Insufficient role permissions for this operation.' }, 403);
    }
    await next();
  };
}
