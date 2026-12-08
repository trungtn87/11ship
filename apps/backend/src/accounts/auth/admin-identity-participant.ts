import { Injectable } from '@nestjs/common';
import { isCanonicalUuid } from '../../platform/shared/identifiers';
import { TransactionContext } from '../../platform/transaction/transaction-context';
import { AccountOrigin, UserRepository, UserStatus } from './user-repository';

export interface AdminIdentity {
  readonly userId: string;
  readonly phoneNormalized: string;
  readonly passwordHash: string;
  readonly status: UserStatus;
  readonly accountOrigin: AccountOrigin;
}

@Injectable()
export class AdminIdentityParticipant {
  constructor(private readonly users: UserRepository) {}

  async findByPhone(context: TransactionContext, phoneNormalized: string): Promise<AdminIdentity | undefined> {
    return this.users.findByPhone(context, 'ADMIN_WEB', phoneNormalized);
  }

  async lockById(context: TransactionContext, userId: string): Promise<AdminIdentity | undefined> {
    return isCanonicalUuid(userId) ? this.users.lockById(context, userId) : undefined;
  }

  async lockByIdShared(context: TransactionContext, userId: string): Promise<AdminIdentity | undefined> {
    return isCanonicalUuid(userId) ? this.users.lockByIdForShare(context, userId) : undefined;
  }

  async insertProvisioned(
    context: TransactionContext,
    input: { userId: string; phoneNormalized: string; passwordHash: string },
  ): Promise<boolean> {
    return this.users.insertAdminProvisioned(context, input);
  }
}
