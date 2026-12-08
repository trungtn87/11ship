import { PermissionRow, UserDetailRow } from '../admin-accounts/admin-account-read-repository';
import { AccountOriginPolicy } from '../../accounts/auth/account-origin';
import { isLockableAccount } from '../../accounts/auth/admin-user-account-participant';

export type LockEligibility = 'OK' | 'NOT_AVAILABLE' | 'FORBIDDEN';

const DOMAINS: readonly string[] = ['CUSTOMER', 'SHOP', 'DRIVER'];

export function lockEligibility(
  actor: { readonly role: 'SYSTEM' | 'ADMIN'; readonly permissions: readonly PermissionRow[] },
  roles: readonly string[],
): LockEligibility {
  if (actor.role === 'SYSTEM') {
    return 'OK';
  }
  const viewable = new Set(actor.permissions.filter((row) => row.canView).map((row) => row.app as string));
  if (!roles.some((role) => viewable.has(role))) {
    return 'NOT_AVAILABLE';
  }
  const covered = roles.every((role) => DOMAINS.includes(role) && actor.permissions.some((row) => row.app === role && row.canView && row.canLock));
  return covered ? 'OK' : 'FORBIDDEN';
}

export type LifecycleAction = 'LOCK' | 'UNLOCK' | 'DELETE';

export function allowedLockActions(input: {
  readonly eligible: boolean;
  readonly gateOpen: boolean;
  readonly status: 'ACTIVE' | 'DISABLED';
}): LifecycleAction[] {
  if (!input.eligible || !input.gateOpen) {
    return [];
  }
  return input.status === 'ACTIVE' ? ['LOCK', 'DELETE'] : ['UNLOCK', 'DELETE'];
}

export function detailAllowedActions(input: {
  readonly policy: AccountOriginPolicy;
  readonly actor: { readonly role: 'SYSTEM' | 'ADMIN'; readonly permissions: readonly PermissionRow[] };
  readonly row: UserDetailRow;
  readonly gateOpen: boolean;
}): LifecycleAction[] {
  const { row } = input;
  const ordinary = isLockableAccount(input.policy, {
    accountOrigin: row.lock.accountOrigin,
    phoneNormalized: row.phoneNormalized,
    phoneVerified: row.lock.phoneVerified,
    hasAdminMembership: false,
  });
  const actions = allowedLockActions({
    eligible: ordinary && lockEligibility(input.actor, row.lock.allRoles) === 'OK',
    gateOpen: input.gateOpen,
    status: row.status,
  });
  return row.lock.anonymized ? actions.filter((action) => action !== 'UNLOCK') : actions;
}
