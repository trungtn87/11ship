import { randomUUID } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import { TechnicalError } from '../../platform/common/app-errors';
import { TransactionContext } from '../../platform/transaction/transaction-context';
import { AccountOrigin, isAccountOrigin } from './account-origin';
import { CLOCK_CTE, epochMs, toSafeInteger } from './auth-db';
import { DeviceInfo } from './auth-validation';
import { generateToken } from './tokens';

export interface CreatedSession {
  readonly sessionId: string;
  readonly accessToken: string;
  readonly expiresAtMs: number;
}

export interface SessionView {
  readonly sessionId: string;
  readonly userId: string;
  readonly activeRole: string | null;
  readonly revoked: boolean;
  readonly expired: boolean;
  readonly userStatus: string;
  readonly phoneNormalized: string;
  readonly platform: string;
  readonly app: string;
  readonly accountOrigin: AccountOrigin;
  readonly authMethod?: string;
}

export interface LockedSession {
  readonly sessionId: string;
  readonly userId: string;
  readonly activeRole: string | null;
  readonly revoked: boolean;
  readonly expiresAtMs: number;
}

export interface ClientSessionView {
  readonly authMethod?: string;
  readonly app: string;
  readonly platform: string;
  readonly activeRole: string | null;
  readonly expiresAtMs: number;
}

export type SharedLockedSession = LockedSession;

@Injectable()
export class SessionRepository {
  async create(
    context: TransactionContext,
    input: { userId: string; device: DeviceInfo; ttlSeconds: number; activeRole?: string; authMethod?: 'PASSWORD' | 'ZALO_MINIAPP' },
  ): Promise<CreatedSession> {
    const sessionId = randomUUID();
    const { token, digest } = generateToken();
    const result = await context.query<{ expires_ms: string }>(
      `INSERT INTO app.sessions (
         session_id, user_id, token_digest, device_id, platform, app, active_role, auth_method,
         expires_at, revoked_at, created_at, updated_at
       )
       SELECT $1::uuid, $2::uuid, $3, $4, $5, $6, $8::varchar, $9,
              clock.t + make_interval(secs => $7::double precision), NULL, clock.t, clock.t
         FROM (${CLOCK_CTE}) AS clock
       RETURNING ${epochMs('expires_at')} AS expires_ms`,
      [
        sessionId,
        input.userId,
        digest,
        input.device.deviceId,
        input.device.platform,
        input.device.app,
        input.ttlSeconds,
        input.activeRole ?? null,
        input.authMethod ?? 'LEGACY_DEVICE_PROOF',
      ],
    );
    const row = result.rows[0];
    if (result.rowCount !== 1 || row === undefined) {
      throw new TechnicalError('internal', 'Session was not written');
    }
    return { sessionId, accessToken: token, expiresAtMs: toSafeInteger(row.expires_ms) };
  }

  async findByDigest(context: TransactionContext, tokenDigest: string): Promise<SessionView | undefined> {
    const result = await context.query<{
      session_id: string;
      user_id: string;
      active_role: string | null;
      revoked: boolean;
      expired: boolean;
      status: string;
      phone_normalized: string;
      account_origin: string;
      auth_method: string;
      platform: string;
      app: string;
    }>(
      `SELECT s.session_id, s.user_id, s.active_role, s.platform, s.app, s.auth_method,
              s.revoked_at IS NOT NULL AS revoked,
              s.expires_at <= clock_timestamp() AS expired,
              u.status, u.phone_normalized, u.account_origin
         FROM app.sessions s
         JOIN app.users u ON u.user_id = s.user_id
        WHERE s.token_digest = $1`,
      [tokenDigest],
    );
    const row = result.rows[0];
    if (row === undefined) {
      return undefined;
    }
    if (!isAccountOrigin(row.account_origin)) {
      throw new TechnicalError('internal', 'Database returned an unexpected account origin');
    }
    return {
      sessionId: row.session_id,
      userId: row.user_id,
      activeRole: row.active_role,
      revoked: row.revoked,
      expired: row.expired,
      userStatus: row.status,
      phoneNormalized: row.phone_normalized,
      platform: row.platform,
      app: row.app,
      accountOrigin: row.account_origin,
      authMethod: row.auth_method,
    };
  }

  async lockById(context: TransactionContext, sessionId: string): Promise<LockedSession | undefined> {
    const result = await context.query<{
      session_id: string;
      user_id: string;
      active_role: string | null;
      revoked: boolean;
      expires_ms: string;
    }>(
      `SELECT session_id, user_id, active_role, revoked_at IS NOT NULL AS revoked,
              ${epochMs('expires_at')} AS expires_ms
         FROM app.sessions WHERE session_id = $1::uuid FOR UPDATE`,
      [sessionId],
    );
    const row = result.rows[0];
    if (row === undefined) {
      return undefined;
    }
    return {
      sessionId: row.session_id,
      userId: row.user_id,
      activeRole: row.active_role,
      revoked: row.revoked,
      expiresAtMs: toSafeInteger(row.expires_ms),
    };
  }

  async lockByIdForShare(context: TransactionContext, sessionId: string): Promise<SharedLockedSession | undefined> {
    const result = await context.query<{
      session_id: string;
      user_id: string;
      active_role: string | null;
      revoked: boolean;
      expires_ms: string;
    }>(
      `SELECT session_id, user_id, active_role, revoked_at IS NOT NULL AS revoked,
              ${epochMs('expires_at')} AS expires_ms
         FROM app.sessions WHERE session_id = $1::uuid FOR SHARE`,
      [sessionId],
    );
    const row = result.rows[0];
    if (row === undefined) {
      return undefined;
    }
    return {
      sessionId: row.session_id,
      userId: row.user_id,
      activeRole: row.active_role,
      revoked: row.revoked,
      expiresAtMs: toSafeInteger(row.expires_ms),
    };
  }

  async revokeOtherShopSessions(
    context: TransactionContext,
    userId: string,
    currentSessionId: string,
  ): Promise<string[]> {
    const result = await context.query<{ session_id: string }>(
      `UPDATE app.sessions
          SET revoked_at = date_trunc('milliseconds', clock_timestamp()),
              updated_at = date_trunc('milliseconds', clock_timestamp())
        WHERE user_id = $1::uuid
          AND session_id <> $2::uuid
          AND active_role = 'SHOP'
          AND revoked_at IS NULL
        RETURNING session_id`,
      [userId, currentSessionId],
    );
    return result.rows.map((row) => row.session_id).sort();
  }

  async readClientView(context: TransactionContext, sessionId: string): Promise<ClientSessionView | undefined> {
    const result = await context.query<{
      auth_method: string;
      app: string;
      platform: string;
      active_role: string | null;
      expires_ms: string;
    }>(
      `SELECT auth_method, app, platform, active_role, ${epochMs('expires_at')} AS expires_ms
         FROM app.sessions WHERE session_id = $1::uuid`,
      [sessionId],
    );
    const row = result.rows[0];
    if (row === undefined) {
      return undefined;
    }
    return {
      authMethod: row.auth_method,
      app: row.app,
      platform: row.platform,
      activeRole: row.active_role,
      expiresAtMs: toSafeInteger(row.expires_ms),
    };
  }

  async revokeById(context: TransactionContext, sessionId: string): Promise<boolean> {
    const result = await context.query(
      `UPDATE app.sessions
          SET revoked_at = date_trunc('milliseconds', clock_timestamp()),
              updated_at = date_trunc('milliseconds', clock_timestamp())
        WHERE session_id = $1::uuid AND revoked_at IS NULL`,
      [sessionId],
    );
    return result.rowCount === 1;
  }

  async setActiveRole(context: TransactionContext, sessionId: string, role: string): Promise<void> {
    const result = await context.query(
      `UPDATE app.sessions
          SET active_role = $2, updated_at = date_trunc('milliseconds', clock_timestamp())
        WHERE session_id = $1::uuid AND revoked_at IS NULL`,
      [sessionId, role],
    );
    if (result.rowCount !== 1) {
      throw new TechnicalError('internal', 'Session role was not set');
    }
  }

  async revokeOthersForUser(context: TransactionContext, userId: string, sessionId: string): Promise<number> {
    const result = await context.query(
      `WITH locked AS (
         SELECT session_id FROM app.sessions
          WHERE user_id = $1::uuid AND session_id <> $2::uuid AND revoked_at IS NULL
          ORDER BY session_id FOR UPDATE
       )
       UPDATE app.sessions s SET revoked_at = date_trunc('milliseconds', clock_timestamp()),
              updated_at = date_trunc('milliseconds', clock_timestamp())
         FROM locked WHERE s.session_id = locked.session_id`,
      [userId, sessionId],
    );
    return result.rowCount ?? 0;
  }

  async revokePasswordSessionsForUser(context: TransactionContext, userId: string, app: string): Promise<void> {
    await context.query(
      `UPDATE app.sessions SET revoked_at = clock_timestamp(), updated_at = clock_timestamp()
        WHERE user_id = $1::uuid AND app = $2 AND auth_method IN ('PASSWORD', 'ZALO_MINIAPP') AND revoked_at IS NULL`, [userId, app],
    );
  }

  async revokeForUserApp(context: TransactionContext, userId: string, app: string): Promise<number> {
    const result = await context.query(
      `WITH locked AS (
         SELECT session_id FROM app.sessions
          WHERE user_id = $1::uuid AND app = $2 AND revoked_at IS NULL ORDER BY session_id FOR UPDATE
       )
       UPDATE app.sessions s
          SET revoked_at = date_trunc('milliseconds', clock_timestamp()),
              updated_at = date_trunc('milliseconds', clock_timestamp())
         FROM locked
        WHERE s.session_id = locked.session_id`,
      [userId, app],
    );
    return result.rowCount ?? 0;
  }

  async revokeAllForUser(context: TransactionContext, userId: string): Promise<number> {
    const result = await context.query(
      `WITH locked AS (
         SELECT session_id FROM app.sessions WHERE user_id = $1::uuid AND revoked_at IS NULL ORDER BY session_id FOR UPDATE
       )
       UPDATE app.sessions s
          SET revoked_at = date_trunc('milliseconds', clock_timestamp()),
              updated_at = date_trunc('milliseconds', clock_timestamp())
         FROM locked
        WHERE s.session_id = locked.session_id`,
      [userId],
    );
    return result.rowCount ?? 0;
  }
}
