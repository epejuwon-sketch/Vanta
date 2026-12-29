import type { DatabaseAdapter, QueryExecutor } from '../db/types.js';
import { nowIso, uid } from '../db/types.js';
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
  is_adult_authorizer: unknown;
  failed_login_attempts: unknown;
  locked_until: unknown;
  created_at: unknown;
  last_login_at: unknown;
}

export class AuthService {
  constructor(
    private readonly db: DatabaseAdapter,
    private readonly sessionTtlHours: number,
  ) {}

  private mapUser(row: UserRow): PublicUser {
    return {
      id: row.id,
      email: row.email,
      displayName: row.display_name,
      role: row.role,
      isAdultAuthorizer: this.db.fromBool(row.is_adult_authorizer),
      createdAt: this.db.toIso(row.created_at) ?? nowIso(),
      lastLoginAt: this.db.toIso(row.last_login_at),
    };
  }

  public async userCount(exec: QueryExecutor = this.db): Promise<number> {
    const row = await exec.queryOne<{ cnt: number | string }>('SELECT COUNT(*) AS cnt FROM users');
    return exec.toNum(row?.cnt);
  }

  public async registerInitialOwner(input: {
    email: string;
    password: string;
    displayName: string;
    isAdultAuthorizer?: boolean;
  }): Promise<{ user: PublicUser; sessionToken: string }> {
    return this.db.transaction(async (tx) => {
      const count = await this.userCount(tx);
      if (count > 0) {
        throw new AuthError('Initial owner account already exists. Sign in or ask an owner to provision accounts.', 409);
      }
      const user = await this.createUserWithExecutor(tx, {
        ...input,
        role: input.isAdultAuthorizer ? 'adult_authorizer' : 'owner',
        isAdultAuthorizer: Boolean(input.isAdultAuthorizer),
        actorId: 'bootstrap',
      });
      const sessionToken = await this.createSessionWithExecutor(tx, user.id, null, null);
      return { user, sessionToken };
    });
  }

  public async createUser(input: {
    email: string;
    password: string;
    displayName: string;
    role: UserRole;
    isAdultAuthorizer: boolean;
    actorId: string;
  }): Promise<PublicUser> {
    return this.db.transaction(async (tx) => this.createUserWithExecutor(tx, input));
  }

  private async createUserWithExecutor(
    exec: QueryExecutor,
    input: {
      email: string;
      password: string;
      displayName: string;
      role: UserRole;
      isAdultAuthorizer: boolean;
      actorId: string;
    },
  ): Promise<PublicUser> {
    const email = input.email.trim().toLowerCase();
    const existing = await exec.queryOne<{ id: string }>('SELECT id FROM users WHERE email = ?', [email]);
    if (existing) {
      throw new AuthError('An account with that email already exists.', 409);
    }
    const id = uid();
    const ts = nowIso();
    const passwordHash = hashPassword(input.password);
    await exec.execute(
      `INSERT INTO users (id, email, password_hash, display_name, role, is_adult_authorizer, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
      [id, email, passwordHash, input.displayName.trim(), input.role, exec.toBool(input.isAdultAuthorizer), ts],
    );

    await exec.execute('INSERT INTO user_settings (user_id, updated_at) VALUES (?, ?)', [id, ts]);

    await recordAuditEvent(exec, {
      actorId: input.actorId,
      actorType: 'user',
      action: 'user.create',
      resourceType: 'user',
      resourceId: id,
      outcome: 'success',
      metadata: { role: input.role, isAdultAuthorizer: input.isAdultAuthorizer },
    });

    const row = await exec.queryOne<UserRow>('SELECT * FROM users WHERE id = ?', [id]);
    return this.mapUser(row!);
  }

  public async login(input: {
    email: string;
    password: string;
    userAgent?: string | null;
    ipAddress?: string | null;
  }): Promise<{ user: PublicUser; sessionToken: string }> {
    const email = input.email.trim().toLowerCase();
    const row = await this.db.queryOne<UserRow>('SELECT * FROM users WHERE email = ?', [email]);

    if (!row) {
      verifyPassword(input.password, DUMMY_PASSWORD_HASH);
      await recordAuditEvent(this.db, {
        actorId: email || 'unknown',
        actorType: 'user',
        action: 'auth.login',
        resourceType: 'session',
        outcome: 'denied',
        metadata: { reason: 'user_not_found' },
      });
      throw new AuthError('Invalid email or password.', 401);
    }

    const lockedUntil = this.db.toIso(row.locked_until);
    if (lockedUntil && new Date(lockedUntil).getTime() > Date.now()) {
      await recordAuditEvent(this.db, {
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
      const attempts = this.db.toNum(row.failed_login_attempts) + 1;
      const lockAt = attempts >= 5 ? new Date(Date.now() + 15 * 60 * 1000).toISOString() : null;
      await this.db.execute('UPDATE users SET failed_login_attempts = ?, locked_until = ? WHERE id = ?', [
        attempts,
        lockAt,
        row.id,
      ]);
      await recordAuditEvent(this.db, {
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
    await this.db.execute(
      'UPDATE users SET failed_login_attempts = 0, locked_until = NULL, last_login_at = ? WHERE id = ?',
      [ts, row.id],
    );

    const sessionToken = await this.createSession(row.id, input.userAgent ?? null, input.ipAddress ?? null);
    await recordAuditEvent(this.db, {
      actorId: row.id,
      actorType: 'user',
      action: 'auth.login',
      resourceType: 'session',
      outcome: 'success',
    });

    const refreshed = await this.db.queryOne<UserRow>('SELECT * FROM users WHERE id = ?', [row.id]);
    return { user: this.mapUser(refreshed!), sessionToken };
  }

  public async createSession(userId: string, userAgent: string | null, ipAddress: string | null): Promise<string> {
    return this.createSessionWithExecutor(this.db, userId, userAgent, ipAddress);
  }

  private async createSessionWithExecutor(
    exec: QueryExecutor,
    userId: string,
    userAgent: string | null,
    ipAddress: string | null,
  ): Promise<string> {
    const token = generateOpaqueToken(32);
    const tokenHash = hashToken(token);
    const expiresAt = new Date(Date.now() + this.sessionTtlHours * 3600 * 1000).toISOString();
    await exec.execute(
      `INSERT INTO sessions (id, user_id, token_hash, expires_at, created_at, user_agent, ip_address)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
      [uid(), userId, tokenHash, expiresAt, nowIso(), userAgent, ipAddress],
    );
    return token;
  }

  public async getUserBySessionToken(token: string | null | undefined): Promise<PublicUser | null> {
    if (!token || token.length < 20) return null;
    const tokenHash = hashToken(token);
    const row = await this.db.queryOne<UserRow & { expires_at: unknown; session_id: string }>(
      `SELECT u.*, s.expires_at, s.id AS session_id
       FROM sessions s
       JOIN users u ON u.id = s.user_id
       WHERE s.token_hash = ?`,
      [tokenHash],
    );

    if (!row) return null;
    const exp = this.db.toIso(row.expires_at);
    if (!exp || new Date(exp).getTime() <= Date.now()) {
      await this.db.execute('DELETE FROM sessions WHERE id = ?', [row.session_id]);
      return null;
    }
    return this.mapUser(row);
  }

  public async logout(token: string | null | undefined): Promise<void> {
    if (!token) return;
    const tokenHash = hashToken(token);
    await this.db.execute('DELETE FROM sessions WHERE token_hash = ?', [tokenHash]);
  }

  public async revokeAllSessions(userId: string): Promise<number> {
    const res = await this.db.execute('DELETE FROM sessions WHERE user_id = ?', [userId]);
    return res.changes;
  }

  public async getSettings(userId: string): Promise<Record<string, unknown>> {
    let row = await this.db.queryOne<Record<string, unknown>>('SELECT * FROM user_settings WHERE user_id = ?', [
      userId,
    ]);
    if (!row) {
      await this.db.execute(
        'INSERT INTO user_settings (user_id, updated_at) VALUES (?, ?) ON CONFLICT (user_id) DO NOTHING',
        [userId, nowIso()],
      );
      row = await this.db.queryOne<Record<string, unknown>>('SELECT * FROM user_settings WHERE user_id = ?', [userId]);
    }
    return {
      preferredProvider: row!.preferred_provider,
      preferredModel: row!.preferred_model,
      temperature: this.db.toNum(row!.temperature),
      maxTokens: this.db.toNum(row!.max_tokens),
      globalAutonomyLevel: row!.global_autonomy_level,
      voiceEnabled: this.db.fromBool(row!.voice_enabled),
      notificationsEnabled: this.db.fromBool(row!.notifications_enabled),
      dailyAiCostCapUsd: this.db.toNum(row!.daily_ai_cost_cap_usd),
      reduceMotion: this.db.fromBool(row!.reduce_motion),
      updatedAt: this.db.toIso(row!.updated_at),
    };
  }

  public async updateSettings(userId: string, patch: Record<string, unknown>): Promise<Record<string, unknown>> {
    const current = await this.getSettings(userId);
    const next = {
      preferred_provider: (patch.preferredProvider ?? current.preferredProvider) as string,
      preferred_model: (patch.preferredModel ?? current.preferredModel) as string,
      temperature: Number(patch.temperature ?? current.temperature),
      max_tokens: Number(patch.maxTokens ?? current.maxTokens),
      global_autonomy_level: (patch.globalAutonomyLevel ?? current.globalAutonomyLevel) as string,
      voice_enabled: this.db.toBool(Boolean(patch.voiceEnabled ?? current.voiceEnabled)),
      notifications_enabled: this.db.toBool(Boolean(patch.notificationsEnabled ?? current.notificationsEnabled)),
      daily_ai_cost_cap_usd: Number(patch.dailyAiCostCapUsd ?? current.dailyAiCostCapUsd),
      reduce_motion: this.db.toBool(Boolean(patch.reduceMotion ?? current.reduceMotion)),
      updated_at: nowIso(),
    };

    await this.db.execute(
      `UPDATE user_settings
       SET preferred_provider = ?, preferred_model = ?, temperature = ?, max_tokens = ?,
           global_autonomy_level = ?, voice_enabled = ?, notifications_enabled = ?,
           daily_ai_cost_cap_usd = ?, reduce_motion = ?, updated_at = ?
       WHERE user_id = ?`,
      [
        next.preferred_provider,
        next.preferred_model,
        next.temperature,
        next.max_tokens,
        next.global_autonomy_level,
        next.voice_enabled,
        next.notifications_enabled,
        next.daily_ai_cost_cap_usd,
        next.reduce_motion,
        next.updated_at,
        userId,
      ],
    );

    await recordAuditEvent(this.db, {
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
