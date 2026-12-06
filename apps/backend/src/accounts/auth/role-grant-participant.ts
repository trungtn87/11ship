import { Injectable } from '@nestjs/common';
import { TechnicalError } from '../../platform/common/app-errors';
import { TransactionContext } from '../../platform/transaction/transaction-context';
import { UserRepository } from './user-repository';

/**
 * The only roles an onboarding coordinator may ask Auth to grant: SHOP (A2S) and DRIVER (A2D). It is a literal
 * type on purpose: Auth stays the sole writer of user_roles, and this participant offers no way to grant ADMIN,
 * SYSTEM or any other privilege. Each slice that needs another role widens the type deliberately.
 */
export type GrantableRole = 'SHOP' | 'DRIVER';

const GRANTABLE_ROLES: readonly string[] = ['SHOP', 'DRIVER'];

/**
 * The narrow M01 participant an onboarding coordinator uses to grant a role (M01-A2S). It is a PARTICIPANT, not a
 * coordinator: it receives the caller's existing TransactionContext and nothing else. It has no pool, no
 * transaction manager and no way to open, commit or roll back a transaction, so a role can only ever be
 * granted together with the business change that earned it, and can only roll back with it.
 *
 * It does not authorize anyone. The caller (and its session) is locked and checked by
 * SessionAuthorizationParticipant BEFORE any grant. (A user-only lock used to live here; it never checked the
 * session, so it was removed.)
 */
@Injectable()
export class RoleGrantParticipant {
  constructor(private readonly users: UserRepository) {}

  /**
   * Grants the role idempotently (no error when the user already holds it). Returns true when this call
   * created the grant. Requires the caller to hold the user and session locks from SessionAuthorizationParticipant.
   */
  async grant(context: TransactionContext, userId: string, role: GrantableRole): Promise<boolean> {
    if (!GRANTABLE_ROLES.includes(role)) {
      // A programming error of the caller (the type forbids it), never client input.
      throw new TechnicalError('internal', 'Role cannot be granted through this participant');
    }
    return this.users.grantRole(context, userId, role);
  }
}
