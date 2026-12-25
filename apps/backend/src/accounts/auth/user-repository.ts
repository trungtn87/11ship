import { Injectable } from '@nestjs/common';
import { TechnicalError } from '../../platform/common/app-errors';
import { TransactionContext } from '../../platform/transaction/transaction-context';
import { AccountOrigin, isAccountOrigin } from './account-origin';
import { SUPPORTED_ROLES } from './auth-constants';
import { CLOCK_CTE } from './auth-db';

export type UserStatus = 'ACTIVE' | 'DISABLED';

export type AccountScope = 'ADMIN_WEB' | 'APP_USER';

export type LockReason = 'DELETE_REQUEST' | 'VIOLATION' | 'SECURITY';

export function isLockReason(value: unknown): value is LockReason {
  return value === 'DELETE_REQUEST' || value === 'VIOLATION' || value === 'SECURITY';
}

export type { AccountOrigin } from './account-origin';

export interface UserRow {
  readonly userId: string;
  readonly phoneNormalized: string;
  readonly passwordHash: string;
  readonly status: UserStatus;
  readonly accountOrigin: AccountOrigin;
  readonly accountScope: AccountScope;
  readonly lockReason?: LockReason;
}

interface RawUser {
  user_id: string;
  phone_normalized: string;
  password_hash: string;
  status: UserStatus;
  account_origin: string;
  account_scope: AccountScope;
  lock_reason: string | null;
}


function toUser(row: RawUser): UserRow {
  if (!isAccountOrigin(row.account_origin)) {
    throw new TechnicalError('internal', 'Database returned an unexpected account origin');
  }
  return {
    userId: row.user_id,
    phoneNormalized: row.phone_normalized,
    passwordHash: row.password_hash,
    status: row.status,
    accountOrigin: row.account_origin,
    accountScope: row.account_scope,
    ...(isLockReason(row.lock_reason) ? { lockReason: row.lock_reason } : {}),
  };
}

export interface AdminLockTargetRow {
  readonly userId: string;
  readonly phoneNormalized: string;
  readonly status: UserStatus;
  readonly version: number;
  readonly accountOrigin: AccountOrigin;
  readonly accountScope: AccountScope;
  readonly phoneVerified: boolean;
  readonly hasAdminMembership: boolean;
  readonly lockReason?: LockReason;
  readonly deleteRequested?: boolean;
  readonly anonymized?: boolean;
}

export type ResetTargetRow = AdminLockTargetRow;

interface RawResetTarget {
  user_id: string;
  phone_normalized: string;
  status: UserStatus;
  version: string;
  account_origin: string;
  account_scope: AccountScope;
  lock_reason: string | null;
  phone_verified: boolean;
  has_membership: boolean;
}

function toResetTarget(row: RawResetTarget | undefined): ResetTargetRow | undefined {
  if (row === undefined) {
    return undefined;
  }
  if (!isAccountOrigin(row.account_origin)) {
    throw new TechnicalError('internal', 'Database returned an unexpected account origin');
  }
  return {
    userId: row.user_id,
    phoneNormalized: row.phone_normalized,
    status: row.status,
    version: Number(row.version),
    accountOrigin: row.account_origin,
    accountScope: row.account_scope,
    phoneVerified: row.phone_verified,
    hasAdminMembership: row.has_membership,
    ...(isLockReason(row.lock_reason) ? { lockReason: row.lock_reason } : {}),
  };
}

@Injectable()
export class UserRepository {
  async isPhoneRegistered(context: TransactionContext, scope: AccountScope, phoneNormalized: string): Promise<boolean> {
    const result = await context.query('SELECT 1 FROM app.users WHERE account_scope = $1 AND phone_normalized = $2', [
      scope,
      phoneNormalized,
    ]);
    return result.rows.length > 0;
  }

  async findByPhone(context: TransactionContext, scope: AccountScope, phoneNormalized: string): Promise<UserRow | undefined> {
    const result = await context.query<RawUser>(
      `SELECT user_id, phone_normalized, password_hash, status, account_origin, account_scope, lock_reason
         FROM app.users WHERE account_scope = $1 AND phone_normalized = $2`,
      [scope, phoneNormalized],
    );
    const row = result.rows[0];
    return row === undefined ? undefined : toUser(row);
  }

  async lockById(context: TransactionContext, userId: string): Promise<UserRow | undefined> {
    const result = await context.query<RawUser>(
      `SELECT user_id, phone_normalized, password_hash, status, account_origin, account_scope, lock_reason
         FROM app.users WHERE user_id = $1::uuid FOR UPDATE`,
      [userId],
    );
    const row = result.rows[0];
    return row === undefined ? undefined : toUser(row);
  }

  async lockByIdForShare(context: TransactionContext, userId: string): Promise<UserRow | undefined> {
    const result = await context.query<RawUser>(
      `SELECT user_id, phone_normalized, password_hash, status, account_origin, account_scope, lock_reason
         FROM app.users WHERE user_id = $1::uuid FOR SHARE`,
      [userId],
    );
    const row = result.rows[0];
    return row === undefined ? undefined : toUser(row);
  }

  async findById(context: TransactionContext, userId: string): Promise<UserRow | undefined> {
    const result = await context.query<RawUser>(
      `SELECT user_id, phone_normalized, password_hash, status, account_origin, account_scope, lock_reason
         FROM app.users WHERE user_id = $1::uuid`,
      [userId],
    );
    const row = result.rows[0];
    return row === undefined ? undefined : toUser(row);
  }

  async insertRegistered(
    context: TransactionContext,
    input: { userId: string; phoneNormalized: string; passwordHash: string; proofId: string },
  ): Promise<boolean> {
    const result = await context.query(
      `INSERT INTO app.users (
         user_id, phone_normalized, password_hash, phone_verified_at, account_origin, status, version,
         created_at, updated_at
       )
       SELECT $1::uuid, $2, $3, v.verified_at, 'PHONE_VERIFIED', 'ACTIVE', 1, clock.t, clock.t
         FROM app.verification_proofs p
         JOIN app.phone_verifications v ON v.verification_id = p.verification_id
        CROSS JOIN (${CLOCK_CTE}) AS clock
        WHERE p.proof_id = $4::uuid AND v.verified_at IS NOT NULL
       ON CONFLICT (account_scope, phone_normalized) DO NOTHING`,
      [input.userId, input.phoneNormalized, input.passwordHash, input.proofId],
    );
    if (result.rowCount === 1) {
      return true;
    }
    const taken = await this.isPhoneRegistered(context, 'APP_USER', input.phoneNormalized);
    if (!taken) {
      throw new TechnicalError('internal', 'User was not written');
    }
    return false;
  }

  async insertZaloRegistered(
    context: TransactionContext,
    input: { userId: string; phoneNormalized: string; passwordHash: string },
  ): Promise<boolean> {
    const result = await context.query(
      `INSERT INTO app.users (
         user_id, phone_normalized, password_hash, phone_verified_at, account_origin, status, version,
         created_at, updated_at
       )
       SELECT $1::uuid, $2, $3, clock.t, 'PHONE_VERIFIED', 'ACTIVE', 1, clock.t, clock.t
         FROM (${CLOCK_CTE}) AS clock
       ON CONFLICT (account_scope, phone_normalized) DO NOTHING`,
      [input.userId, input.phoneNormalized, input.passwordHash],
    );
    return result.rowCount === 1;
  }

  async insertAdminProvisioned(
    context: TransactionContext,
    input: { userId: string; phoneNormalized: string; passwordHash: string },
  ): Promise<boolean> {
    const result = await context.query(
      `INSERT INTO app.users (
         user_id, phone_normalized, password_hash, phone_verified_at, account_origin, status, version,
         created_at, updated_at
       )
       SELECT $1::uuid, $2, $3, NULL, 'ADMIN_PROVISIONED', 'ACTIVE', 1, clock.t, clock.t
         FROM (${CLOCK_CTE}) AS clock
       ON CONFLICT (account_scope, phone_normalized) DO NOTHING`,
      [input.userId, input.phoneNormalized, input.passwordHash],
    );
    return result.rowCount === 1;
  }

  async insertUnverifiedTest(
    context: TransactionContext,
    input: { userId: string; phoneNormalized: string; passwordHash: string },
  ): Promise<boolean> {
    const result = await context.query(
      `INSERT INTO app.users (
         user_id, phone_normalized, password_hash, phone_verified_at, account_origin, status, version,
         created_at, updated_at
       )
       SELECT $1::uuid, $2, $3, NULL, 'TEST_UNVERIFIED', 'ACTIVE', 1, clock.t, clock.t
         FROM (${CLOCK_CTE}) AS clock
       ON CONFLICT (account_scope, phone_normalized) DO NOTHING`,
      [input.userId, input.phoneNormalized, input.passwordHash],
    );
    return result.rowCount === 1;
  }

  async insertPhoneUnverified(
    context: TransactionContext,
    input: { userId: string; phoneNormalized: string; passwordHash: string },
  ): Promise<boolean> {
    const result = await context.query(
      `INSERT INTO app.users (
         user_id, phone_normalized, password_hash, phone_verified_at, account_origin, status, version,
         created_at, updated_at
       )
       SELECT $1::uuid, $2, $3, NULL, 'PHONE_UNVERIFIED', 'ACTIVE', 1, clock.t, clock.t
         FROM (${CLOCK_CTE}) AS clock
       ON CONFLICT (account_scope, phone_normalized) DO NOTHING`,
      [input.userId, input.phoneNormalized, input.passwordHash],
    );
    return result.rowCount === 1;
  }

  async anonymizeAppUser(context: TransactionContext, userId: string, passwordHash: string): Promise<boolean> {
    const result = await context.query<{ done: boolean }>('SELECT app.anonymize_app_user($1::uuid, $2::text) AS done', [userId, passwordHash]);
    return result.rows[0]?.done === true;
  }

  async supportedRoles(context: TransactionContext, userId: string): Promise<string[]> {
    const result = await context.query<{ role: string }>(
      `SELECT role FROM app.user_roles
        WHERE user_id = $1::uuid AND role = ANY($2::text[])
        ORDER BY role`,
      [userId, [...SUPPORTED_ROLES]],
    );
    return result.rows.map((row) => row.role);
  }

  async rolesAmong(context: TransactionContext, userId: string, roles: readonly string[]): Promise<string[]> {
    const result = await context.query<{ role: string }>(
      `SELECT role FROM app.user_roles
        WHERE user_id = $1::uuid AND role = ANY($2::text[])
        ORDER BY role`,
      [userId, [...roles]],
    );
    return result.rows.map((row) => row.role);
  }

  async hasRole(context: TransactionContext, userId: string, role: string): Promise<boolean> {
    const result = await context.query('SELECT 1 FROM app.user_roles WHERE user_id = $1::uuid AND role = $2', [
      userId,
      role,
    ]);
    return result.rows.length > 0;
  }

  async grantRole(context: TransactionContext, userId: string, role: string): Promise<boolean> {
    const result = await context.query(
      `INSERT INTO app.user_roles (user_id, role, created_at)
       SELECT $1::uuid, $2, clock.t
         FROM (${CLOCK_CTE}) AS clock
       ON CONFLICT (user_id, role) DO NOTHING`,
      [userId, role],
    );
    return result.rowCount === 1;
  }

  async lockAdminTarget(context: TransactionContext, userId: string, mode: 'write' | 'read'): Promise<AdminLockTargetRow | undefined> {
    const columns = `SELECT u.user_id, u.phone_normalized, u.status, u.version::text AS version, u.account_origin, u.account_scope, u.lock_reason,
              (u.phone_verified_at IS NOT NULL) AS phone_verified, (u.delete_requested_at IS NOT NULL) AS delete_requested, (u.anonymized_at IS NOT NULL) AS anonymized,
              EXISTS (SELECT 1 FROM app.admin_memberships am WHERE am.user_id = u.user_id) AS has_membership
         FROM app.users u
        WHERE u.user_id = $1::uuid AND u.account_scope = 'APP_USER'`;
    const result = await context.query<{
      user_id: string;
      phone_normalized: string;
      status: UserStatus;
      version: string;
      account_origin: string;
      account_scope: AccountScope;
      lock_reason: string | null;
      phone_verified: boolean;
      delete_requested: boolean;
      anonymized: boolean;
      has_membership: boolean;
    }>(mode === 'write' ? columns + ' FOR UPDATE OF u' : columns + ' FOR SHARE OF u', [userId]);
    const row = result.rows[0];
    if (row === undefined) {
      return undefined;
    }
    if (!isAccountOrigin(row.account_origin)) {
      throw new TechnicalError('internal', 'Database returned an unexpected account origin');
    }
    return {
      userId: row.user_id,
      phoneNormalized: row.phone_normalized,
      status: row.status,
      version: Number(row.version),
      accountOrigin: row.account_origin,
      accountScope: row.account_scope,
      phoneVerified: row.phone_verified,
      hasAdminMembership: row.has_membership,
      deleteRequested: row.delete_requested,
      anonymized: row.anonymized === true,
      ...(isLockReason(row.lock_reason) ? { lockReason: row.lock_reason } : {}),
    };
  }

  async allRoles(context: TransactionContext, userId: string): Promise<string[]> {
    const result = await context.query<{ role: string }>('SELECT role FROM app.user_roles WHERE user_id = $1::uuid ORDER BY role', [userId]);
    return result.rows.map((row) => row.role);
  }

  async setAccountStatus(
    context: TransactionContext,
    input: { userId: string; from: UserStatus; to: UserStatus; expectedVersion: number; lockReason?: LockReason; clearDeleteRequest?: boolean },
  ): Promise<{ version: number; changedAtMs: number } | undefined> {
    if ((input.to === 'DISABLED') !== (input.lockReason !== undefined)) {
      throw new TechnicalError('internal', 'A lock needs a reason and an unlock must not carry one');
    }
    const result = await context.query<{ version: string; changed_ms: string }>(
      `UPDATE app.users
          SET status = $3, version = version + 1, updated_at = date_trunc('milliseconds', clock_timestamp()),
              lock_reason = $5::varchar,
              locked_at = CASE WHEN $5::varchar IS NULL THEN NULL ELSE date_trunc('milliseconds', clock_timestamp()) END,
              delete_requested_at = CASE WHEN $6::boolean THEN NULL ELSE delete_requested_at END
        WHERE user_id = $1::uuid AND status = $2 AND version = $4::bigint
        RETURNING version::text AS version, (extract(epoch FROM updated_at) * 1000)::bigint::text AS changed_ms`,
      [input.userId, input.from, input.to, input.expectedVersion, input.lockReason ?? null, input.clearDeleteRequest === true],
    );
    const row = result.rows[0];
    return row === undefined ? undefined : { version: Number(row.version), changedAtMs: Number(row.changed_ms) };
  }

  async isDeleteRequested(context: TransactionContext, userId: string): Promise<boolean> {
    const result = await context.query<{ pending: boolean }>('SELECT (delete_requested_at IS NOT NULL) AS pending FROM app.users WHERE user_id = $1::uuid FOR SHARE', [userId]);
    return result.rows[0]?.pending === true;
  }

  async hasDeletionWalletException(context: TransactionContext, userId: string): Promise<boolean> {
    const result = await context.query<{ allowed: boolean }>(
      "SELECT ((status = 'ACTIVE' AND delete_requested_at IS NOT NULL) OR (status = 'DISABLED' AND lock_reason = 'DELETE_REQUEST')) AS allowed FROM app.users WHERE user_id = $1::uuid",
      [userId],
    );
    return result.rows[0]?.allowed === true;
  }

  async hasPendingErasure(context: TransactionContext, userId: string): Promise<boolean> {
    const result = await context.query<{ found: boolean }>(
      `SELECT EXISTS (
         SELECT 1 FROM app.account_deletion_requests r
           JOIN app.users u ON u.user_id = r.user_id AND r.created_at >= u.locked_at
          WHERE r.user_id = $1::uuid AND r.consumed_at IS NULL AND r.expires_at > clock_timestamp()
       ) AS found`,
      [userId],
    );
    return result.rows[0]?.found === true;
  }

  async isLockedForDeletion(context: TransactionContext, userId: string): Promise<boolean> {
    const result = await context.query<{ locked: boolean }>("SELECT (status = 'DISABLED' AND lock_reason = 'DELETE_REQUEST') AS locked FROM app.users WHERE user_id = $1::uuid", [userId]);
    return result.rows[0]?.locked === true;
  }

  async deleteRequestState(context: TransactionContext, userId: string): Promise<{ version: number; requested: boolean } | undefined> {
    const result = await context.query<{ version: string; requested: boolean }>(
      'SELECT version::text AS version, (delete_requested_at IS NOT NULL) AS requested FROM app.users WHERE user_id = $1::uuid',
      [userId],
    );
    const row = result.rows[0];
    return row === undefined ? undefined : { version: Number(row.version), requested: row.requested };
  }

  async markDeleteRequested(context: TransactionContext, input: { userId: string; expectedVersion: number }): Promise<{ version: number } | undefined> {
    const result = await context.query<{ version: string }>(
      `UPDATE app.users
          SET delete_requested_at = date_trunc('milliseconds', clock_timestamp()), version = version + 1,
              updated_at = date_trunc('milliseconds', clock_timestamp())
        WHERE user_id = $1::uuid AND status = 'ACTIVE' AND delete_requested_at IS NULL AND version = $2::bigint
        RETURNING version::text AS version`,
      [input.userId, input.expectedVersion],
    );
    const row = result.rows[0];
    return row === undefined ? undefined : { version: Number(row.version) };
  }

  async clearDeleteRequest(context: TransactionContext, userId: string): Promise<{ version: number } | undefined> {
    const result = await context.query<{ version: string }>(
      `UPDATE app.users
          SET delete_requested_at = NULL, version = version + 1, updated_at = date_trunc('milliseconds', clock_timestamp())
        WHERE user_id = $1::uuid AND status = 'DISABLED' AND lock_reason IN ('VIOLATION', 'SECURITY') AND delete_requested_at IS NOT NULL
        RETURNING version::text AS version`,
      [userId],
    );
    const row = result.rows[0];
    return row === undefined ? undefined : { version: Number(row.version) };
  }

  async listDeleteRequested(context: TransactionContext, limit: number): Promise<string[]> {
    const result = await context.query<{ user_id: string }>(
      'SELECT user_id FROM app.users WHERE delete_requested_at IS NOT NULL ORDER BY delete_requested_at, user_id LIMIT $1::int',
      [limit],
    );
    return result.rows.map((row) => row.user_id);
  }

  async lockByIdSkipLocked(context: TransactionContext, userId: string): Promise<UserRow | undefined> {
    const result = await context.query<RawUser>(
      `SELECT user_id, phone_normalized, password_hash, status, account_origin, account_scope, lock_reason
         FROM app.users WHERE user_id = $1::uuid FOR UPDATE SKIP LOCKED`,
      [userId],
    );
    const row = result.rows[0];
    return row === undefined ? undefined : toUser(row);
  }

  async lockResetTarget(context: TransactionContext, userId: string): Promise<ResetTargetRow | undefined> {
    const result = await context.query<RawResetTarget>(
      `SELECT u.user_id, u.phone_normalized, u.status, u.version::text AS version, u.account_origin, u.account_scope, u.lock_reason,
              (u.phone_verified_at IS NOT NULL) AS phone_verified,
              EXISTS (SELECT 1 FROM app.admin_memberships am WHERE am.user_id = u.user_id) AS has_membership
         FROM app.users u
        WHERE u.user_id = $1::uuid
          FOR UPDATE OF u`,
      [userId],
    );
    return toResetTarget(result.rows[0]);
  }

  async readResetTarget(context: TransactionContext, userId: string): Promise<ResetTargetRow | undefined> {
    const result = await context.query<RawResetTarget>(
      `SELECT u.user_id, u.phone_normalized, u.status, u.version::text AS version, u.account_origin, u.account_scope, u.lock_reason,
              (u.phone_verified_at IS NOT NULL) AS phone_verified,
              EXISTS (SELECT 1 FROM app.admin_memberships am WHERE am.user_id = u.user_id) AS has_membership
         FROM app.users u
        WHERE u.user_id = $1::uuid`,
      [userId],
    );
    return toResetTarget(result.rows[0]);
  }

  async setPasswordHash(context: TransactionContext, input: { userId: string; passwordHash: string }): Promise<number | undefined> {
    const result = await context.query<{ version: string }>(
      `UPDATE app.users
          SET password_hash = $2, version = version + 1, updated_at = date_trunc('milliseconds', clock_timestamp())
        WHERE user_id = $1::uuid
        RETURNING version::text AS version`,
      [input.userId, input.passwordHash],
    );
    const row = result.rows[0];
    return row === undefined ? undefined : Number(row.version);
  }
}
