import { Injectable } from '@nestjs/common';
import { TechnicalError } from '../../platform/common/app-errors';
import { TransactionContext } from '../../platform/transaction/transaction-context';
import { UserRepository } from './user-repository';

export type GrantableRole = 'SHOP' | 'DRIVER';

const GRANTABLE_ROLES: readonly string[] = ['SHOP', 'DRIVER'];

@Injectable()
export class RoleGrantParticipant {
  constructor(private readonly users: UserRepository) {}

  async grant(context: TransactionContext, userId: string, role: GrantableRole): Promise<boolean> {
    if (!GRANTABLE_ROLES.includes(role)) {
      throw new TechnicalError('internal', 'Role cannot be granted through this participant');
    }
    return this.users.grantRole(context, userId, role);
  }
}
