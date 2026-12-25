import { Inject, Injectable } from '@nestjs/common';
import { isCanonicalUuid } from '../../platform/shared/identifiers';
import { TransactionContext } from '../../platform/transaction/transaction-context';
import { ACCOUNT_ORIGIN_POLICY, AccountOriginPolicy, isOrdinaryClientAccount } from './account-origin';
import { ZaloIdentityRepository } from '../zalo-auth/zalo-identity-repository';
import { SessionRepository } from './session-repository';
import { AdminLockTargetRow, LockReason, UserRepository, UserStatus } from './user-repository';

export interface OrdinaryAccount {
  readonly userId: string;
  readonly status: UserStatus;
  readonly version: number;
  readonly roles: readonly string[];
  readonly lockReason?: LockReason;
  readonly deleteRequested: boolean;
  readonly anonymized: boolean;
}

export function isLockableAccount(policy: AccountOriginPolicy, row: Pick<AdminLockTargetRow, 'accountOrigin' | 'phoneNormalized' | 'phoneVerified' | 'hasAdminMembership'>): boolean {
  return (
    isOrdinaryClientAccount({ accountOrigin: row.accountOrigin, phoneVerified: row.phoneVerified, hasAdminMembership: row.hasAdminMembership }) &&
    policy.allows({ accountOrigin: row.accountOrigin, phoneNormalized: row.phoneNormalized })
  );
}

@Injectable()
export class AdminUserAccountParticipant {
  constructor(
    private readonly users: UserRepository,
    private readonly sessions: SessionRepository,
    private readonly zaloIdentities: ZaloIdentityRepository,
    @Inject(ACCOUNT_ORIGIN_POLICY) private readonly policy: AccountOriginPolicy,
  ) {}

  async lockOrdinary(context: TransactionContext, userId: string, mode: 'write' | 'read'): Promise<OrdinaryAccount | undefined> {
    if (!isCanonicalUuid(userId)) {
      return undefined;
    }
    const row = await this.users.lockAdminTarget(context, userId, mode);
    if (row === undefined || !isLockableAccount(this.policy, row)) {
      return undefined;
    }
    return {
      userId: row.userId,
      status: row.status,
      version: row.version,
      roles: await this.users.allRoles(context, userId),
      deleteRequested: row.deleteRequested === true,
      anonymized: row.anonymized === true,
      ...(row.lockReason === undefined ? {} : { lockReason: row.lockReason }),
    };
  }

  async disable(
    context: TransactionContext,
    account: OrdinaryAccount,
    expectedVersion: number,
    lockReason: LockReason,
    options: { readonly clearDeleteRequest?: boolean } = {},
  ): Promise<{ version: number; changedAtMs: number; revokedSessions: number } | undefined> {
    const changed = await this.users.setAccountStatus(context, {
      userId: account.userId,
      from: 'ACTIVE',
      to: 'DISABLED',
      expectedVersion,
      lockReason,
      ...(options.clearDeleteRequest === true ? { clearDeleteRequest: true } : {}),
    });
    if (changed === undefined) {
      return undefined;
    }
    return { ...changed, revokedSessions: await this.sessions.revokeAllForUser(context, account.userId) };
  }

  async anonymize(context: TransactionContext, account: OrdinaryAccount, passwordHash: string): Promise<boolean> {
    const anonymized = await this.users.anonymizeAppUser(context, account.userId, passwordHash);
    if (anonymized) {
      await this.zaloIdentities.deleteForUser(context, account.userId);
      await this.sessions.revokeAllForUser(context, account.userId);
    }
    return anonymized;
  }

  async settleRequestUnderLock(context: TransactionContext, account: OrdinaryAccount): Promise<{ version: number; revokedSessions: number } | undefined> {
    const cleared = await this.users.clearDeleteRequest(context, account.userId);
    if (cleared === undefined) {
      return undefined;
    }
    return { version: cleared.version, revokedSessions: await this.sessions.revokeAllForUser(context, account.userId) };
  }

  async enable(context: TransactionContext, account: OrdinaryAccount, expectedVersion: number): Promise<{ version: number; changedAtMs: number } | undefined> {
    return this.users.setAccountStatus(context, { userId: account.userId, from: 'DISABLED', to: 'ACTIVE', expectedVersion });
  }
}
