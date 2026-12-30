import crypto from 'node:crypto';
import type { DatabaseAdapter } from '../db/types.js';
import { nowIso, parseJsonField } from '../db/types.js';
import { hashToken } from '../crypto.js';
import { recordAuditEvent } from '../audit.js';
import type { IntegrationsVault } from './vault.js';
import type { AppConfig } from '../config.js';

export interface OAuthProviderSpec {
  integrationId: string;
  authUrl: string;
  tokenUrl: string;
  revokeUrl: string | null;
  readonlyScopes: string[];
  supportsPkce: boolean;
  supportsRefresh: boolean;
  notes: string;
}

/**
 * Official, verified OAuth 2.0 endpoints & least-privilege READ-ONLY scopes.
 * Write permissions are explicitly excluded during v0.3.
 */
export const OAUTH_PROVIDER_SPECS: Record<string, OAuthProviderSpec> = {
  gmail: {
    integrationId: 'gmail',
    authUrl: 'https://accounts.google.com/o/oauth2/v2/auth',
    tokenUrl: 'https://oauth2.googleapis.com/token',
    revokeUrl: 'https://oauth2.googleapis.com/revoke',
    readonlyScopes: ['https://www.googleapis.com/auth/gmail.readonly'],
    supportsPkce: true,
    supportsRefresh: true,
    notes: 'Official Google OAuth 2.0 read-only Gmail scope.',
  },
  google_calendar: {
    integrationId: 'google_calendar',
    authUrl: 'https://accounts.google.com/o/oauth2/v2/auth',
    tokenUrl: 'https://oauth2.googleapis.com/token',
    revokeUrl: 'https://oauth2.googleapis.com/revoke',
    readonlyScopes: ['https://www.googleapis.com/auth/calendar.readonly'],
    supportsPkce: true,
    supportsRefresh: true,
    notes: 'Official Google OAuth 2.0 read-only Calendar scope.',
  },
  google_ads: {
    integrationId: 'google_ads',
    authUrl: 'https://accounts.google.com/o/oauth2/v2/auth',
    tokenUrl: 'https://oauth2.googleapis.com/token',
    revokeUrl: 'https://oauth2.googleapis.com/revoke',
    readonlyScopes: ['https://www.googleapis.com/auth/adwords'],
    supportsPkce: true,
    supportsRefresh: true,
    notes: 'Google Ads uses a single OAuth scope; VANTA enforces read-only operations strictly in application code.',
  },
  meta_ads: {
    integrationId: 'meta_ads',
    authUrl: 'https://www.facebook.com/v21.0/dialog/oauth',
    tokenUrl: 'https://graph.facebook.com/v21.0/oauth/access_token',
    revokeUrl: null,
    readonlyScopes: ['ads_read'],
    supportsPkce: false,
    supportsRefresh: false,
    notes: 'Official Meta Marketing API read-only scope (ads_read).',
  },
  github: {
    integrationId: 'github',
    authUrl: 'https://github.com/login/oauth/authorize',
    tokenUrl: 'https://github.com/login/oauth/access_token',
    revokeUrl: null,
    readonlyScopes: ['read:user'],
    supportsPkce: false,
    supportsRefresh: false,
    notes: 'Official GitHub OAuth read-only user scope (fine-grained read-only token preferred for repos).',
  },
};

function generatePkcePair(): { verifier: string; challenge: string } {
  const verifier = crypto.randomBytes(32).toString('base64url');
  const challenge = crypto.createHash('sha256').update(verifier, 'utf8').digest('base64url');
  return { verifier, challenge };
}

export class OAuthLifecycleService {
  constructor(
    private readonly db: DatabaseAdapter,
    private readonly vault: IntegrationsVault,
    private readonly oauthClients: AppConfig['oauthClients'],
  ) {}

  private getClientCredentials(integrationId: string): { clientId: string; clientSecret: string } | null {
    if (['gmail', 'google_calendar', 'google_ads'].includes(integrationId)) {
      if (this.oauthClients.googleClientId && this.oauthClients.googleClientSecret) {
        return { clientId: this.oauthClients.googleClientId, clientSecret: this.oauthClients.googleClientSecret };
      }
      return null;
    }
    if (integrationId === 'meta_ads') {
      if (this.oauthClients.metaAppId && this.oauthClients.metaAppSecret) {
        return { clientId: this.oauthClients.metaAppId, clientSecret: this.oauthClients.metaAppSecret };
      }
      return null;
    }
    if (integrationId === 'github') {
      if (this.oauthClients.githubClientId && this.oauthClients.githubClientSecret) {
        return { clientId: this.oauthClients.githubClientId, clientSecret: this.oauthClients.githubClientSecret };
      }
      return null;
    }
    return null;
  }

  public getQuickConnectStatus(): {
    googleBundleConfigured: boolean;
    googleServices: string[];
    githubConfigured: boolean;
    metaConfigured: boolean;
    missingEnv: { google: string[]; github: string[]; meta: string[] };
  } {
    const googleConfigured = Boolean(this.oauthClients.googleClientId && this.oauthClients.googleClientSecret);
    const githubConfigured = Boolean(this.oauthClients.githubClientId && this.oauthClients.githubClientSecret);
    const metaConfigured = Boolean(this.oauthClients.metaAppId && this.oauthClients.metaAppSecret);
    return {
      googleBundleConfigured: googleConfigured,
      googleServices: ['gmail', 'google_calendar', 'google_ads'],
      githubConfigured,
      metaConfigured,
      missingEnv: {
        google: googleConfigured ? [] : ['GOOGLE_CLIENT_ID', 'GOOGLE_CLIENT_SECRET'],
        github: githubConfigured ? [] : ['GITHUB_CLIENT_ID', 'GITHUB_CLIENT_SECRET'],
        meta: metaConfigured ? [] : ['META_APP_ID', 'META_APP_SECRET'],
      },
    };
  }

  public async beginGoogleBundle(params: {
    userId: string;
    redirectUri: string;
  }): Promise<{ authorizationUrl: string; state: string; scopes: string[]; services: string[]; expiresAt: string }> {
    const client = this.getClientCredentials('gmail');
    if (!client) {
      throw new Error(
        'One-click Google Sign-In needs GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET set once on the server.',
      );
    }
    const parsedRedirect = new URL(params.redirectUri);
    if (parsedRedirect.protocol !== 'https:' && parsedRedirect.hostname !== 'localhost' && parsedRedirect.hostname !== '127.0.0.1') {
      throw new Error('OAuth redirect_uri must use HTTPS (or localhost for local development).');
    }

    const services = ['gmail', 'google_calendar', 'google_ads'];
    const scopes = Array.from(
      new Set(services.flatMap((id) => OAUTH_PROVIDER_SPECS[id]?.readonlyScopes ?? [])),
    );
    const state = crypto.randomBytes(32).toString('base64url');
    const stateHash = hashToken(state);
    const { verifier, challenge } = generatePkcePair();
    const expiresAt = new Date(Date.now() + 10 * 60 * 1000).toISOString();

    await this.db.execute(
      `INSERT INTO oauth_states (
         state_hash, integration_id, user_id, code_verifier, redirect_uri, requested_scopes, expires_at, created_at
       ) VALUES (?, 'gmail', ?, ?, ?, ?, ?, ?)`,
      [stateHash, params.userId, verifier, params.redirectUri, JSON.stringify(scopes), expiresAt, nowIso()],
    );

    const url = new URL('https://accounts.google.com/o/oauth2/v2/auth');
    url.searchParams.set('client_id', client.clientId);
    url.searchParams.set('redirect_uri', params.redirectUri);
    url.searchParams.set('response_type', 'code');
    url.searchParams.set('scope', scopes.join(' '));
    url.searchParams.set('state', state);
    url.searchParams.set('code_challenge', challenge);
    url.searchParams.set('code_challenge_method', 'S256');
    url.searchParams.set('access_type', 'offline');
    url.searchParams.set('prompt', 'consent');

    await recordAuditEvent(this.db, {
      actorId: params.userId,
      actorType: 'user',
      action: 'oauth.bundle_begin',
      resourceType: 'integration',
      resourceId: 'gmail',
      outcome: 'pending',
      metadata: { services, scopes, pkce: true },
    });

    return { authorizationUrl: url.toString(), state, scopes, services, expiresAt };
  }

  public async handleGoogleBundleCallback(params: {
    code: string;
    state: string;
    userId: string;
  }): Promise<{ services: string[]; authenticated: boolean; expiresAt: string | null }> {
    const client = this.getClientCredentials('gmail');
    if (!client) throw new Error('GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET are not configured on the server.');

    const stateHash = hashToken(params.state);
    const now = nowIso();
    const stateRow = await this.db.transaction(async (tx) => {
      const row = await tx.queryOne<{
        state_hash: string;
        integration_id: string;
        user_id: string;
        code_verifier: string;
        redirect_uri: string;
        requested_scopes: unknown;
        used_at: unknown;
        expires_at: unknown;
      }>('SELECT * FROM oauth_states WHERE state_hash = ?', [stateHash]);
      if (!row) throw new Error('Invalid OAuth state.');
      if (row.integration_id !== 'gmail') throw new Error('OAuth state mismatch.');
      if (row.user_id !== params.userId) throw new Error('OAuth state belongs to a different user.');
      if (row.used_at) throw new Error('OAuth state already used.');
      if (String(row.expires_at) <= now) throw new Error('OAuth state expired.');
      const requestedScopesRaw =
        typeof row.requested_scopes === 'string'
          ? (JSON.parse(row.requested_scopes) as unknown)
          : row.requested_scopes;
      const requestedScopes = Array.isArray(requestedScopesRaw)
        ? requestedScopesRaw.map((s) => String(s))
        : [];
      const requiredScopes = ['gmail', 'google_calendar', 'google_ads'].flatMap(
        (id) => OAUTH_PROVIDER_SPECS[id]?.readonlyScopes ?? [],
      );
      if (!requiredScopes.every((s) => requestedScopes.includes(s))) {
        throw new Error('OAuth state was not issued for the Google account bundle.');
      }
      await tx.execute('UPDATE oauth_states SET used_at = ? WHERE state_hash = ?', [now, stateHash]);
      return row;
    });

    const form = new URLSearchParams({
      grant_type: 'authorization_code',
      code: params.code,
      redirect_uri: stateRow.redirect_uri,
      client_id: client.clientId,
      client_secret: client.clientSecret,
      code_verifier: stateRow.code_verifier,
    });
    const res = await fetch('https://oauth2.googleapis.com/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
      body: form.toString(),
      redirect: 'error',
    });
    if (!res.ok) throw new Error(`Google OAuth token exchange failed (HTTP ${res.status}).`);
    const data = (await res.json()) as { access_token?: string; refresh_token?: string; expires_in?: number };
    if (!data.access_token) throw new Error('Google OAuth returned no access_token.');

    const tokenExpiresAt =
      typeof data.expires_in === 'number' && data.expires_in > 0
        ? new Date(Date.now() + data.expires_in * 1000).toISOString()
        : null;
    const creds: Record<string, string> = { access_token: data.access_token };
    if (data.refresh_token) creds.refresh_token = data.refresh_token;

    const services = ['gmail', 'google_calendar', 'google_ads'];
    for (const id of services) {
      const scopes = OAUTH_PROVIDER_SPECS[id]?.readonlyScopes ?? [];
      await this.vault.storeCredentials(id, creds, scopes, params.userId, {
        tokenExpiresAt,
        verifiedAuthenticated: true,
      });
    }

    await recordAuditEvent(this.db, {
      actorId: params.userId,
      actorType: 'user',
      action: 'oauth.bundle_connected',
      resourceType: 'integration',
      resourceId: 'google_bundle',
      outcome: 'success',
      metadata: { services, hasRefreshToken: Boolean(data.refresh_token), expiresAt: tokenExpiresAt },
    });

    return { services, authenticated: true, expiresAt: tokenExpiresAt };
  }

  public async beginAuthorization(params: {
    integrationId: string;
    userId: string;
    redirectUri: string;
  }): Promise<{ authorizationUrl: string; state: string; scopes: string[]; expiresAt: string }> {
    const spec = OAUTH_PROVIDER_SPECS[params.integrationId];
    if (!spec) {
      throw new Error(`Integration '${params.integrationId}' does not use OAuth 2.0 authorization.`);
    }
    const client = this.getClientCredentials(params.integrationId);
    if (!client) {
      throw new Error(`OAuth client credentials are not configured for '${params.integrationId}'.`);
    }
    const parsedRedirect = new URL(params.redirectUri);
    if (parsedRedirect.protocol !== 'https:' && parsedRedirect.hostname !== 'localhost' && parsedRedirect.hostname !== '127.0.0.1') {
      throw new Error('OAuth redirect_uri must use HTTPS (or localhost for local development).');
    }

    const state = crypto.randomBytes(32).toString('base64url');
    const stateHash = hashToken(state);
    const { verifier, challenge } = generatePkcePair();
    const expiresAt = new Date(Date.now() + 10 * 60 * 1000).toISOString();

    await this.db.execute(
      `INSERT INTO oauth_states (
         state_hash, integration_id, user_id, code_verifier, redirect_uri, requested_scopes, expires_at, created_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      [stateHash, spec.integrationId, params.userId, verifier, params.redirectUri, JSON.stringify(spec.readonlyScopes), expiresAt, nowIso()],
    );

    const url = new URL(spec.authUrl);
    url.searchParams.set('client_id', client.clientId);
    url.searchParams.set('redirect_uri', params.redirectUri);
    url.searchParams.set('response_type', 'code');
    url.searchParams.set('scope', spec.readonlyScopes.join(' '));
    url.searchParams.set('state', state);
    if (spec.supportsPkce) {
      url.searchParams.set('code_challenge', challenge);
      url.searchParams.set('code_challenge_method', 'S256');
      url.searchParams.set('access_type', 'offline');
      url.searchParams.set('prompt', 'consent');
    }

    await recordAuditEvent(this.db, {
      actorId: params.userId,
      actorType: 'user',
      action: 'oauth.begin',
      resourceType: 'integration',
      resourceId: spec.integrationId,
      outcome: 'pending',
      metadata: { scopes: spec.readonlyScopes, pkce: spec.supportsPkce },
    });

    return { authorizationUrl: url.toString(), state, scopes: spec.readonlyScopes, expiresAt };
  }

  public async handleCallback(params: {
    integrationId: string;
    code: string;
    state: string;
    userId: string;
  }): Promise<{ integrationId: string; authenticated: boolean; expiresAt: string | null }> {
    const spec = OAUTH_PROVIDER_SPECS[params.integrationId];
    if (!spec) throw new Error(`Unsupported OAuth integration '${params.integrationId}'.`);
    const client = this.getClientCredentials(params.integrationId);
    if (!client) throw new Error(`OAuth client credentials are not configured for '${params.integrationId}'.`);

    const stateHash = hashToken(params.state);
    const now = nowIso();

    // Atomic single-use state claim prevents replay, cross-user, cross-integration, and expired callbacks!
    const stateRow = await this.db.transaction(async (tx) => {
      const row = await tx.queryOne<{
        state_hash: string;
        integration_id: string;
        user_id: string;
        code_verifier: string;
        redirect_uri: string;
        requested_scopes: unknown;
        expires_at: unknown;
        used_at: unknown;
      }>('SELECT * FROM oauth_states WHERE state_hash = ?', [stateHash]);

      if (!row) {
        throw new Error('OAuth state mismatch or unknown state token.');
      }
      if (row.used_at !== null && row.used_at !== undefined) {
        throw new Error('OAuth callback replay rejected: state token has already been used.');
      }
      if (row.integration_id !== params.integrationId || row.user_id !== params.userId) {
        throw new Error('OAuth state binding mismatch (integration or user mismatch).');
      }
      const exp = tx.toIso(row.expires_at);
      if (!exp || new Date(exp).getTime() <= Date.now()) {
        throw new Error('OAuth state token has expired.');
      }

      const upd = await tx.execute(
        'UPDATE oauth_states SET used_at = ? WHERE state_hash = ? AND used_at IS NULL',
        [now, stateHash],
      );
      if (upd.changes !== 1) {
        throw new Error('OAuth callback replay rejected.');
      }
      return row;
    });

    const form = new URLSearchParams({
      client_id: client.clientId,
      client_secret: client.clientSecret,
      code: params.code,
      redirect_uri: stateRow.redirect_uri,
      grant_type: 'authorization_code',
    });
    if (spec.supportsPkce) {
      form.set('code_verifier', stateRow.code_verifier);
    }

    const res = await fetch(spec.tokenUrl, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
        Accept: 'application/json',
      },
      body: form.toString(),
      redirect: 'error',
    });

    if (!res.ok) {
      await recordAuditEvent(this.db, {
        actorId: params.userId,
        actorType: 'user',
        action: 'oauth.callback',
        resourceType: 'integration',
        resourceId: params.integrationId,
        outcome: 'failure',
        metadata: { httpStatus: res.status },
      });
      throw new Error(`OAuth token exchange failed (HTTP ${res.status}).`);
    }

    const data = (await res.json()) as {
      access_token?: string;
      refresh_token?: string;
      expires_in?: number;
      scope?: string;
    };
    if (!data.access_token) {
      throw new Error('OAuth token endpoint returned no access_token.');
    }

    const tokenExpiresAt =
      typeof data.expires_in === 'number' && data.expires_in > 0
        ? new Date(Date.now() + data.expires_in * 1000).toISOString()
        : null;

    const grantedScopes = parseJsonField<string[]>(stateRow.requested_scopes, spec.readonlyScopes);
    const creds: Record<string, string> = { access_token: data.access_token };
    if (data.refresh_token) creds.refresh_token = data.refresh_token;

    await this.vault.storeCredentials(params.integrationId, creds, grantedScopes, params.userId, {
      tokenExpiresAt,
      verifiedAuthenticated: true,
    });

    await recordAuditEvent(this.db, {
      actorId: params.userId,
      actorType: 'user',
      action: 'oauth.connected',
      resourceType: 'integration',
      resourceId: params.integrationId,
      outcome: 'success',
      metadata: { scopes: grantedScopes, hasRefreshToken: Boolean(data.refresh_token), expiresAt: tokenExpiresAt },
    });

    return { integrationId: params.integrationId, authenticated: true, expiresAt: tokenExpiresAt };
  }

  public async refreshToken(integrationId: string, actorId = 'system'): Promise<{ refreshed: boolean; expiresAt: string | null }> {
    const spec = OAUTH_PROVIDER_SPECS[integrationId];
    if (!spec || !spec.supportsRefresh) {
      return { refreshed: false, expiresAt: null };
    }
    const client = this.getClientCredentials(integrationId);
    if (!client) {
      throw new Error(`OAuth client credentials are not configured for '${integrationId}'.`);
    }
    const stored = await this.vault.decryptForSystemLifecycle(integrationId);
    if (!stored?.credentials.refresh_token) {
      await this.vault.markExpired(integrationId, 'No refresh token stored. Re-authentication required.');
      return { refreshed: false, expiresAt: null };
    }

    const form = new URLSearchParams({
      client_id: client.clientId,
      client_secret: client.clientSecret,
      refresh_token: stored.credentials.refresh_token,
      grant_type: 'refresh_token',
    });

    const res = await fetch(spec.tokenUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
      body: form.toString(),
      redirect: 'error',
    });

    if (!res.ok) {
      if (res.status === 400 || res.status === 401) {
        await this.vault.markExpired(integrationId, `Token refresh rejected (HTTP ${res.status}). Re-authentication required.`);
      }
      await recordAuditEvent(this.db, {
        actorId,
        actorType: 'system',
        action: 'oauth.refresh',
        resourceType: 'integration',
        resourceId: integrationId,
        outcome: 'failure',
        metadata: { httpStatus: res.status },
      });
      return { refreshed: false, expiresAt: null };
    }

    const data = (await res.json()) as { access_token?: string; refresh_token?: string; expires_in?: number };
    if (!data.access_token) {
      return { refreshed: false, expiresAt: null };
    }

    const tokenExpiresAt =
      typeof data.expires_in === 'number' && data.expires_in > 0
        ? new Date(Date.now() + data.expires_in * 1000).toISOString()
        : null;

    const updatedCreds: Record<string, string> = {
      access_token: data.access_token,
      refresh_token: data.refresh_token ?? stored.credentials.refresh_token,
    };

    await this.vault.storeCredentials(integrationId, updatedCreds, spec.readonlyScopes, actorId, {
      tokenExpiresAt,
      verifiedAuthenticated: true,
    });

    await recordAuditEvent(this.db, {
      actorId,
      actorType: 'system',
      action: 'oauth.refresh',
      resourceType: 'integration',
      resourceId: integrationId,
      outcome: 'success',
      metadata: { expiresAt: tokenExpiresAt },
    });

    return { refreshed: true, expiresAt: tokenExpiresAt };
  }

  public async revokeAndDisconnect(integrationId: string, actorId: string): Promise<{ remoteRevoked: boolean }> {
    const spec = OAUTH_PROVIDER_SPECS[integrationId];
    let remoteRevoked = false;

    if (spec?.revokeUrl) {
      try {
        const stored = await this.vault.decryptForSystemLifecycle(integrationId);
        const tokenToRevoke = stored?.credentials.refresh_token || stored?.credentials.access_token;
        if (tokenToRevoke) {
          const res = await fetch(spec.revokeUrl, {
            method: 'POST',
            headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
            body: new URLSearchParams({ token: tokenToRevoke }).toString(),
            redirect: 'error',
          });
          remoteRevoked = res.ok;
        }
      } catch {
        remoteRevoked = false;
      }
    }

    await this.vault.disconnect(integrationId, actorId);
    await recordAuditEvent(this.db, {
      actorId,
      actorType: 'user',
      action: 'oauth.revoke_disconnect',
      resourceType: 'integration',
      resourceId: integrationId,
      outcome: 'success',
      metadata: { remoteRevoked },
    });

    return { remoteRevoked };
  }
}
