import { Injectable } from '@nestjs/common';
import { AdminIdentity, AdminIdentityParticipant } from '../../accounts/auth/admin-identity-participant';
import { TransactionContext } from '../../platform/transaction/transaction-context';
import { AdminCrypto } from './admin-crypto';
import { AdminMembershipRepository, MembershipRow } from './admin-membership-repository';

export interface CredentialSnapshot {
  readonly userId: string;
  readonly passwordBinding: string;
  readonly passwordKeyId: string;
  readonly membershipVersion: number;
}

export interface CheckedAdmin {
  readonly identity: AdminIdentity;
  readonly membership: MembershipRow;
}

@Injectable()
export class AdminCredentialChecks {
  constructor(
    private readonly identities: AdminIdentityParticipant,
    private readonly memberships: AdminMembershipRepository,
    private readonly crypto: AdminCrypto,
  ) {}

  async lockAndCheck(
    context: TransactionContext,
    snapshot: CredentialSnapshot,
    mode: 'write' | 'read',
  ): Promise<CheckedAdmin | undefined> {
    const identity =
      mode === 'write'
        ? await this.identities.lockById(context, snapshot.userId)
        : await this.identities.lockByIdShared(context, snapshot.userId);
    if (identity === undefined || identity.status !== 'ACTIVE') {
      return undefined;
    }
    const bindingOk = this.crypto.passwordBindingMatches({
      keyId: snapshot.passwordKeyId,
      userId: identity.userId,
      passwordHash: identity.passwordHash,
      stored: snapshot.passwordBinding,
    });
    if (!bindingOk) {
      return undefined;
    }
    const membership =
      mode === 'write'
        ? await this.memberships.lock(context, snapshot.userId)
        : await this.memberships.lockShared(context, snapshot.userId);
    if (
      membership === undefined ||
      membership.status !== 'ACTIVE' ||
      membership.version !== snapshot.membershipVersion
    ) {
      return undefined;
    }
    return { identity, membership };
  }
}
