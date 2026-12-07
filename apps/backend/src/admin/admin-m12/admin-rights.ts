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

/**
 * What an administrator may do RIGHT NOW (M12). SYSTEM may do everything M12 shows. An ADMIN has only what the CURRENT rows say: the M01 app permissions
 * (view / review / lock per app) and the function grants SYSTEM gave one by one (admin_finance_grants, whose keys are format-only: wallet.read, report.read,
 * audit.read ...). Nothing is derived from another right "because they are in the same group".
 */
export class AdminRights {
  constructor(
    readonly role: AdminRole,
    readonly actorId: string,
    /** The PostgreSQL clock read after the actor's locks. */
    readonly nowMs: number,
    private readonly apps: ReadonlyMap<AdminApp, PermissionRow>,
    private readonly grants: ReadonlySet<string>,
  ) {}

  get isSystem(): boolean {
    return this.role === 'SYSTEM';
  }

  /** VIEW of an app (M01). */
  canViewApp(app: AdminApp): boolean {
    return this.isSystem || (this.apps.get(app)?.canView ?? false);
  }

  /** VIEW and the review right of one app (M01): what handling a complaint needs on the SHOP or the DRIVER app. */
  canReviewApp(app: AdminApp): boolean {
    return this.isSystem || ((this.apps.get(app)?.canView ?? false) && (this.apps.get(app)?.canReviewProfile ?? false));
  }

  /** Disable / enable a shop (the SHOP app's can_manage_shops): the right to manage shop objects, used to close an anomaly case about shops (issue #242). */
  get canManageShops(): boolean {
    return this.isSystem || ((this.apps.get('SHOP')?.canView ?? false) && (this.apps.get('SHOP')?.canManageShops ?? false));
  }

  /** Cancel a running order (the DRIVER app's can_cancel_orders, admin.order.cancel): a separate right, no longer can_lock (OD-12). */
  get canCancelOrders(): boolean {
    return this.isSystem || ((this.apps.get('DRIVER')?.canView ?? false) && (this.apps.get('DRIVER')?.canCancelOrders ?? false));
  }

  /** The delivery list and detail: VIEW on the SHOP or the DRIVER app, exactly as M07.07 decides it. */
  get canViewDeliveries(): boolean {
    return this.canViewApp('SHOP') || this.canViewApp('DRIVER');
  }

  /**
   * The parts of M11 (complaints) this administrator may READ: the SHOP / DRIVER view grant, the same scope the complaint list uses (issue #261). SYSTEM has
   * both. Every count or row of an unhandled complaint is taken through this scope; there is no unscoped total.
   */
  get feedbackViewScope(): { readonly shop: boolean; readonly driver: boolean } {
    return { shop: this.canViewApp('SHOP'), driver: this.canViewApp('DRIVER') };
  }

  /** Reading a recipient's contact and settling goods: VIEW and the review right on DRIVER. */
  get canReviewDeliveries(): boolean {
    return this.isSystem || ((this.apps.get('DRIVER')?.canView ?? false) && (this.apps.get('DRIVER')?.canReviewProfile ?? false));
  }

  get canLockDeliveries(): boolean {
    return this.isSystem || ((this.apps.get('DRIVER')?.canView ?? false) && (this.apps.get('DRIVER')?.canLock ?? false));
  }

  /** Shipper profiles waiting for review: VIEW and the review right on DRIVER. */
  get canReviewShippers(): boolean {
    return this.canReviewDeliveries;
  }

  /** A function grant (dotted key). SYSTEM holds every one. A `wallet.*` grant also needs the DRIVER view scope (OD-27). */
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

  /** The grants this administrator holds, for the caller's own read. */
  heldGrants(): readonly string[] {
    return [...this.grants].filter((key) => this.has(key)).sort();
  }
}

/**
 * Reads the actor's rights INSIDE a transaction, in the module's lock order: user, membership, factor, session (shared), then the database clock, then the
 * permission rows. A revoked right is therefore seen by the very next call of the actor: nothing is cached between calls.
 */
@Injectable()
export class AdminRightsReader {
  constructor(
    private readonly actor: AdminSystemActor,
    private readonly permissions: AdminAccountReadRepository,
    private readonly grants: FinanceAccessRepository,
    private readonly memberships: AdminMembershipRepository,
    private readonly users: UserRepository,
  ) {}

  /**
   * The rights of an administrator who has NO session in this call (a background job running for them), read at this moment: an account that is locked, or whose
   * membership is disabled, has none. The caller passes the database clock it already read. Same rows, same rules as `read`: nothing the job's creator held earlier counts.
   */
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
