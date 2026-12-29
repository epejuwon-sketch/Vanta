import type { VantaDatabase } from '../db/database.js';
import { nowIso, uid } from '../db/database.js';
import { generateOpaqueToken, hashPassword, hashToken, verifyPassword } from '../crypto.js';
import { recordAuditEvent } from '../audit.js';
import type { PublicUser, UserRole } from '../../shared/types.js';

const DUMMY_PASSWORD_HASH = hashPassword('vanta-timing-equalization-placeholder-not-a-user');

interface UserRow {
  id: string;
  email: string;
  password_hash: string;
  display_name: string;
  role: UserRole;
  is_adult_authorizer: number;
  failed_login_attempts: number;
  locked_until: string | null;
  created_at: string;
  last_login_at: string | null;
}

export function toPublicUser(row: UserRow): PublicUser {
  return {
    id: row.id,
    email: row.email,
    displayName: row.display_name,
    role: row.role,
    isAdultAuthorizer: row.is_adult_authorizer === 1,
    createdAt: row.created_at,
    lastLoginAt: row.last_login_at,
  };
}

export class AuthService {
  constructor(
    private readonly db: VantaDatabase,
    private readonly sessionTtlHours: number,
  ) {}

  public userCount(): number {
    const row = this.db.raw.prepare('SELECT COUNT(*) AS cnt FROM users').get() as { cnt: number };
    return row.cnt;
  }

  public registerInitialOwner(input: {
    email: string;
    password: string;
    displayName: string;
    isAdultAuthorizer?: boolean;
  }): { user: PublicUser; sessionToken: string } {
    return this.db.transaction(() => {
      const count = this.userCount();
      if (count > 0) {
        throw new AuthError('Initial owner account already exists. Sign in or ask an owner to provision accounts.', 409);
      }
      return this.createUserAndSession({
        ...input,
        role: input.isAdultAuthorizer ? 'adult_authorizer' : 'owner',
        isAdultAuthorizer: Boolean(input.isAdultAuthorizer),
      });
    });
  }

  public createUser(input: {
    email: string;
    password: string;
    displayName: string;
    role: UserRole;
    isAdultAuthorizer: boolean;
    actorId: string;
  }): PublicUser {
    const email = input.email.trim().toLowerCase();
    const existing = this.db.raw.prepare('SELECT id FROM users WHERE email = ?').get(email);
    if (existing) {
      throw new AuthError('An account with that email already exists.', 409);
    }
    const id = uid();
    const ts = nowIso();
    const passwordHash = hashPassword(input.password);
    this.db.raw.prepare(`
      INSERT INTO users (id, email, password_hash, display_name, role, is_adult_authorizer, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `).run(id, email, passwordHash, input.displayName.trim(), input.role, input.isAdultAuthorizer ? 1 : 0, ts);

    this.db.raw.prepare(`
      INSERT INTO user_settings (user_id, updated_at) VALUES (?, ?)
    `).run(id, ts);

    recordAuditEvent(this.db, {
      actorId: input.actorId,
      actorType: 'user',
      action: 'user.create',
      resourceType: 'user',
      resourceId: id,
      outcome: 'success',
      metadata: { role: input.role, isAdultAuthorizer: input.isAdultAuthorizer },
    });

    const row = this.db.raw.prepare('SELECT * FROM users WHERE id = ?').get(id) as unknown as UserRow;
    return toPublicUser(row);
  }

  private createUserAndSession(input: {
    email: string;
    password: string;
    displayName: string;
    role: UserRole;
    isAdultAuthorizer: boolean;
  }): { user: PublicUser; sessionToken: string } {
    const user = this.createUser({ ...input, actorId: 'bootstrap' });
    const sessionToken = this.createSession(user.id, null, null);
    return { user, sessionToken };
  }

  public login(input: {
    email: string;
    password: string;
    userAgent?: string | null;
    ipAddress?: string | null;
  }): { user: PublicUser; sessionToken: string } {
    const email = input.email.trim().toLowerCase();
    const row = this.db.raw.prepare('SELECT * FROM users WHERE email = ?').get(email) as unknown as UserRow | undefined;

    if (!row) {
      // Equalize timing to avoid revealing whether an email exists
      verifyPassword(input.password, DUMMY_PASSWORD_HASH);
      recordAuditEvent(this.db, {
        actorId: email || 'unknown',
        actorType: 'user',
        action: 'auth.login',
        resourceType: 'session',
        outcome: 'denied',
        metadata: { reason: 'user_not_found' },
      });
      throw new AuthError('Invalid email or password.', 401);
    }

    if (row.locked_until && new Date(row.locked_until).getTime() > Date.now()) {
      recordAuditEvent(this.db, {
        actorId: row.id,
        actorType: 'user',
        action: 'auth.login',
        resourceType: 'session',
        outcome: 'denied',
        metadata: { reason: 'account_locked' },
      });
      throw new AuthError('Account temporarily locked due to repeated failed attempts. Try again later.', 429);
    }

    const valid = verifyPassword(input.password, row.password_hash);
    if (!valid) {
      const attempts = row.failed_login_attempts + 1;
      const lockedUntil = attempts >= 5 ? new Date(Date.now() + 15 * 60 * 1000).toISOString() : null;
      this.db.raw.prepare('UPDATE users SET failed_login_attempts = ?, locked_until = ? WHERE id = ?').run(
        attempts,
        lockedUntil,
        row.id,
      );
      recordAuditEvent(this.db, {
        actorId: row.id,
        actorType: 'user',
        action: 'auth.login',
        resourceType: 'session',
        outcome: 'denied',
        metadata: { reason: 'invalid_password', attempts },
      });
      throw new AuthError('Invalid email or password.', 401);
    }

    const ts = nowIso();
    this.db.raw.prepare(
      'UPDATE users SET failed_login_attempts = 0, locked_until = NULL, last_login_at = ? WHERE id = ?',
    ).run(ts, row.id);

    const sessionToken = this.createSession(row.id, input.userAgent ?? null, input.ipAddress ?? null);
    recordAuditEvent(this.db, {
      actorId: row.id,
      actorType: 'user',
      action: 'auth.login',
      resourceType: 'session',
      outcome: 'success',
    });

    const refreshed = this.db.raw.prepare('SELECT * FROM users WHERE id = ?').get(row.id) as unknown as UserRow;
    return { user: toPublicUser(refreshed), sessionToken };
  }

  public createSession(userId: string, userAgent: string | null, ipAddress: string | null): string {
    const token = generateOpaqueToken(32);
    const tokenHash = hashToken(token);
    const expiresAt = new Date(Date.now() + this.sessionTtlHours * 3600 * 1000).toISOString();
    this.db.raw.prepare(`
      INSERT INTO sessions (id, user_id, token_hash, expires_at, created_at, user_agent, ip_address)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `).run(uid(), userId, tokenHash, expiresAt, nowIso(), userAgent, ipAddress);
    return token;
  }

  public getUserBySessionToken(token: string | null | undefined): PublicUser | null {
    if (!token || token.length < 20) return null;
    const tokenHash = hashToken(token);
    const row = this.db.raw.prepare(`
      SELECT u.*, s.expires_at, s.id AS session_id
      FROM sessions s
      JOIN users u ON u.id = s.user_id
      WHERE s.token_hash = ?
    `).get(tokenHash) as unknown as (UserRow & { expires_at: string; session_id: string }) | undefined;

    if (!row) return null;
    if (new Date(row.expires_at).getTime() <= Date.now()) {
      this.db.raw.prepare('DELETE FROM sessions WHERE id = ?').run(row.session_id);
      return null;
    }
    return toPublicUser(row);
  }

  public logout(token: string | null | undefined): void {
    if (!token) return;
    const tokenHash = hashToken(token);
    this.db.raw.prepare('DELETE FROM sessions WHERE token_hash = ?').run(tokenHash);
  }

  public getSettings(userId: string): Record<string, unknown> {
    let row = this.db.raw.prepare('SELECT * FROM user_settings WHERE user_id = ?').get(userId) as
      | Record<string, unknown>
      | undefined;
    if (!row) {
      this.db.raw.prepare('INSERT INTO user_settings (user_id, updated_at) VALUES (?, ?)').run(userId, nowIso());
      row = this.db.raw.prepare('SELECT * FROM user_settings WHERE user_id = ?').get(userId) as Record<string, unknown>;
    }
    return {
      preferredProvider: row.preferred_provider,
      preferredModel: row.preferred_model,
      temperature: row.temperature,
      maxTokens: row.max_tokens,
      globalAutonomyLevel: row.global_autonomy_level,
      voiceEnabled: row.voice_enabled === 1,
      notificationsEnabled: row.notifications_enabled === 1,
      dailyAiCostCapUsd: row.daily_ai_cost_cap_usd,
      reduceMotion: row.reduce_motion === 1,
      updatedAt: row.updated_at,
    };
  }

  public updateSettings(userId: string, patch: Record<string, unknown>): Record<string, unknown> {
    const current = this.getSettings(userId);
    const next = {
      preferred_provider: patch.preferredProvider ?? current.preferredProvider,
      preferred_model: patch.preferredModel ?? current.preferredModel,
      temperature: patch.temperature ?? current.temperature,
      max_tokens: patch.maxTokens ?? current.maxTokens,
      global_autonomy_level: patch.globalAutonomyLevel ?? current.globalAutonomyLevel,
      voice_enabled: (patch.voiceEnabled ?? current.voiceEnabled) ? 1 : 0,
      notifications_enabled: (patch.notificationsEnabled ?? current.notificationsEnabled) ? 1 : 0,
      daily_ai_cost_cap_usd: patch.dailyAiCostCapUsd ?? current.dailyAiCostCapUsd,
      reduce_motion: (patch.reduceMotion ?? current.reduceMotion) ? 1 : 0,
      updated_at: nowIso(),
    };

    this.db.raw.prepare(`
      UPDATE user_settings
      SET preferred_provider = ?, preferred_model = ?, temperature = ?, max_tokens = ?,
          global_autonomy_level = ?, voice_enabled = ?, notifications_enabled = ?,
          daily_ai_cost_cap_usd = ?, reduce_motion = ?, updated_at = ?
      WHERE user_id = ?
    `).run(
      next.preferred_provider as string,
      next.preferred_model as string,
      next.temperature as number,
      next.max_tokens as number,
      next.global_autonomy_level as string,
      next.voice_enabled as number,
      next.notifications_enabled as number,
      next.daily_ai_cost_cap_usd as number,
      next.reduce_motion as number,
      next.updated_at,
      userId,
    );

    recordAuditEvent(this.db, {
      actorId: userId,
      actorType: 'user',
      action: 'settings.update',
      resourceType: 'user_settings',
      resourceId: userId,
      outcome: 'success',
    });

    return this.getSettings(userId);
  }
}

export class AuthError extends Error {
  constructor(
    message: string,
    public readonly statusCode: number,
  ) {
    super(message);
    this.name = 'AuthError';
  }
}
