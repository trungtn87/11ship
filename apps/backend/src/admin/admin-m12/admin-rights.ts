import { Injectable } from '@nestjs/common';
import { AdminAccountReadRepository, AdminApp, PermissionRow } from '../admin-accounts/admin-account-read-repository';
import { AdminRole } from '../admin-auth/admin-auth-constants';
import { AdminMembershipRepository } from '../admin-auth/admin-membership-repository';
import { SessionLookup } from '../admin-auth/admin-session-repository';
import { UserRepository } from '../../accounts/auth/user-repository';
import { AdminSystemActor } from '../admin-provisioning/admin-system-actor';
import { AppError } from '../../platform/common/app-errors';
import { FinanceAccessRepository } from '../../finance/finance-access/finance-access-repository';
import { isWalletPermission, WALLET_SCOPE_APP } from '../../finance/finance-access/wallet-scope';
import { freshClockMs } from '../../platform/idempotency/idempotency-repository';
import { TransactionContext } from '../../platform/transaction/transaction-context';

export class AdminRights {
  constructor(
    readonly role: AdminRole,
    readonly actorId: string,
    readonly nowMs: number,
    private readonly apps: ReadonlyMap<AdminApp, PermissionRow>,
    private readonly grants: ReadonlySet<string>,
  ) {}

  get isSystem(): boolean {
    return this.role === 'SYSTEM';
  }

  canViewApp(app: AdminApp): boolean {
    return this.isSystem || (this.apps.get(app)?.canView ?? false);
  }

  canReviewApp(app: AdminApp): boolean {
    return this.isSystem || ((this.apps.get(app)?.canView ?? false) && (this.apps.get(app)?.canReviewProfile ?? false));
  }

  get canManageShops(): boolean {
    return this.isSystem || ((this.apps.get('SHOP')?.canView ?? false) && (this.apps.get('SHOP')?.canManageShops ?? false));
  }

  get canCancelOrders(): boolean {
    return this.isSystem || ((this.apps.get('DRIVER')?.canView ?? false) && (this.apps.get('DRIVER')?.canCancelOrders ?? false));
  }

  get canViewDeliveries(): boolean {
    return this.canViewApp('SHOP') || this.canViewApp('DRIVER');
  }

  get feedbackViewScope(): { readonly shop: boolean; readonly driver: boolean } {
    return { shop: this.canViewApp('SHOP'), driver: this.canViewApp('DRIVER') };
  }

  get canReviewDeliveries(): boolean {
    return this.isSystem || ((this.apps.get('DRIVER')?.canView ?? false) && (this.apps.get('DRIVER')?.canReviewProfile ?? false));
  }

  get canLockDeliveries(): boolean {
    return this.isSystem || ((this.apps.get('DRIVER')?.canView ?? false) && (this.apps.get('DRIVER')?.canLock ?? false));
  }

  get canReviewShippers(): boolean {
    return this.canReviewDeliveries;
  }

  has(key: string): boolean {
    if (this.isSystem) {
      return true;
    }
    return this.grants.has(key) && (!isWalletPermission(key) || this.canViewApp(WALLET_SCOPE_APP));
  }

  require(key: string): void {
    if (!this.has(key)) {
      throw new AppError('ADMIN_FORBIDDEN');
    }
  }

  heldGrants(): readonly string[] {
    return [...this.grants].filter((key) => this.has(key)).sort();
  }
}

@Injectable()
export class AdminRightsReader {
  constructor(
    private readonly actor: AdminSystemActor,
    private readonly permissions: AdminAccountReadRepository,
    private readonly grants: FinanceAccessRepository,
    private readonly memberships: AdminMembershipRepository,
    private readonly users: UserRepository,
  ) {}

  async readForUser(context: TransactionContext, userId: string, nowMs: number): Promise<AdminRights | undefined> {
    const user = await this.users.lockByIdForShare(context, userId);
    const membership = user === undefined || user.status !== 'ACTIVE' ? undefined : await this.memberships.lockShared(context, userId);
    if (membership === undefined || membership.status !== 'ACTIVE') {
      return undefined;
    }
    if (membership.adminRole === 'SYSTEM') {
      return new AdminRights('SYSTEM', userId, nowMs, new Map(), new Set());
    }
    const rows = await this.permissions.permissions(context, userId);
    const held = (await this.grants.listForUser(context, userId)).filter((row) => row.state === 'GRANTED').map((row) => row.permissionKey);
    return new AdminRights('ADMIN', userId, nowMs, new Map(rows.map((row) => [row.app, row])), new Set(held));
  }

  async read(context: TransactionContext, known: SessionLookup): Promise<AdminRights> {
    const locked = await this.actor.lock(context, known, { user: 'read', factor: 'read' });
    const role = locked.checked.membership.adminRole;
    const nowMs = await freshClockMs(context);
    this.actor.assertSessionLive(locked, nowMs);
    if (role === 'SYSTEM') {
      return new AdminRights(role, known.userId, nowMs, new Map(), new Set());
    }
    const rows = await this.permissions.permissions(context, known.userId);
    const held = (await this.grants.listForUser(context, known.userId)).filter((row) => row.state === 'GRANTED').map((row) => row.permissionKey);
    return new AdminRights(role, known.userId, nowMs, new Map(rows.map((row) => [row.app, row])), new Set(held));
  }
}
