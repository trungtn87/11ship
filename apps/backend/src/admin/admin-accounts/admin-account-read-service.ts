import { Inject, Injectable } from '@nestjs/common';
import { AccountActivityRegistry } from '../../accounts/account-lifecycle/account-activity-registry';
import { detailAllowedActions } from '../admin-account-lock/admin-account-lock-policy';
import { AdminCrypto } from '../admin-auth/admin-crypto';
import { AdminRole } from '../admin-auth/admin-auth-constants';
import { AdminSystemActor, LockedActor } from '../admin-provisioning/admin-system-actor';
import { setBusinessLockTimeout } from '../admin-provisioning/admin-provisioning-locks';
import { maskPhone } from '../admin-provisioning/admin-provisioning-views';
import { ACCOUNT_ORIGIN_POLICY, AccountOriginPolicy } from '../../accounts/auth/account-origin';
import { AppError } from '../../platform/common/app-errors';
import { APP_CONFIG, AppConfig } from '../../platform/config/app-config';
import { freshClockMs } from '../../platform/idempotency/idempotency-repository';
import { JsonObject } from '../../platform/idempotency/idempotency-executor';
import { TransactionContext } from '../../platform/transaction/transaction-context';
import { TransactionManager } from '../../platform/transaction/transaction-manager';
import {
  AdminApp,
  AdminAccountReadRepository,
  PermissionRow,
  ReadScope,
  StorageRole,
  UserSummaryRow,
  visibleStorageRoles,
} from './admin-account-read-repository';
import {
  AdministratorListQuery,
  encodeCursor,
  escapeLike,
  foldSearchText,
  phoneSearchDigits,
  PublicRole,
  RawCursor,
  UserListQuery,
} from './admin-account-read-validation';

const CURSOR_ACTION = 'admin-account-read.cursor.v1';
const APP_ORDER: readonly AdminApp[] = ['CUSTOMER', 'SHOP', 'DRIVER'];

const PUBLIC_OF: Readonly<Record<StorageRole, PublicRole>> = { CUSTOMER: 'CUSTOMER', SHOP: 'SHOP_OWNER', DRIVER: 'DRIVER' };
const STORAGE_OF: Readonly<Record<PublicRole, StorageRole>> = { CUSTOMER: 'CUSTOMER', SHOP_OWNER: 'SHOP', DRIVER: 'DRIVER' };

const iso = (ms: number): string => new Date(ms).toISOString();

interface Authorized {
  readonly locked: LockedActor;
  readonly userId: string;
  readonly role: AdminRole;
  readonly membershipVersion: number;
  readonly permissions: readonly PermissionRow[];
  readonly scope: ReadScope;
}

function ordered(rows: readonly PermissionRow[]): PermissionRow[] {
  return [...rows].sort((a, b) => APP_ORDER.indexOf(a.app) - APP_ORDER.indexOf(b.app));
}

function permissionView(row: PermissionRow): JsonObject {
  return { app: row.app, can_view: row.canView, can_review_profile: row.canReviewProfile, can_lock: row.canLock, can_manage_catalog: row.canManageCatalog === true, can_manage_shops: row.canManageShops === true, can_cancel_orders: row.canCancelOrders === true };
}

@Injectable()
export class AdminAccountReadService {
  readonly #lockTimeoutMs: number;
  readonly #lockGateOpen: boolean;
  readonly #currentConsent: { readonly termsVersion: string; readonly privacyVersion: string } | undefined;

  constructor(
    private readonly transactions: TransactionManager,
    private readonly actor: AdminSystemActor,
    private readonly reader: AdminAccountReadRepository,
    private readonly crypto: AdminCrypto,
    @Inject(APP_CONFIG) appConfig: AppConfig,
    @Inject(ACCOUNT_ORIGIN_POLICY) private readonly originPolicy: AccountOriginPolicy,
    private readonly activity: AccountActivityRegistry,
  ) {
    this.#lockTimeoutMs = appConfig.idempotency.businessLockTimeoutMs;
    this.#lockGateOpen = appConfig.adminUserAccountMutations?.enabled === true;
    this.#currentConsent = appConfig.clientAuth;
  }

  async permissions(sessionToken: string | undefined): Promise<JsonObject> {
    return this.#read(sessionToken, async (auth) => ({
      admin_role: auth.role,
      permissions: auth.permissions.map(permissionView),
    }));
  }

  async listUsers(sessionToken: string | undefined, query: UserListQuery): Promise<JsonObject> {
    return this.#read(sessionToken, async (auth, context) => {
      const visible = visibleStorageRoles(auth.scope);
      if (visible.length === 0) {
        throw new AppError('ADMIN_FORBIDDEN');
      }
      const role = query.role === null ? null : STORAGE_OF[query.role];
      if (role !== null && !visible.includes(role)) {
        throw new AppError('ADMIN_FORBIDDEN');
      }
      const filter = { q: query.q, role: query.role, status: query.status };
      const cursor = this.#verifiedCursor(query.cursor, 'users', auth, filter);
      const rows = await this.reader.listUsers(context, {
        scope: auth.scope,
        role,
        status: query.status,
        search: searchOf(query.q),
        cursor,
        fetch: query.limit + 1,
      });
      const page = rows.slice(0, query.limit);
      const last = page[page.length - 1];
      return {
        items: page.map(userSummaryView),
        next_cursor: rows.length > query.limit && last !== undefined ? this.#newCursor('users', auth, filter, last) : null,
        available_role_filters: visible.map((item) => PUBLIC_OF[item]),
      };
    });
  }

  async userDetail(sessionToken: string | undefined, userId: string): Promise<JsonObject> {
    return this.#read(sessionToken, async (auth, context) => {
      if (visibleStorageRoles(auth.scope).length === 0) {
        throw new AppError('ADMIN_FORBIDDEN');
      }
      const row = await this.reader.userDetail(context, auth.scope, userId);
      if (row === undefined) {
        throw new AppError('USER_NOT_AVAILABLE');
      }
      const profiles: JsonObject = {};
      if (row.customer !== undefined) {
        profiles.customer = { full_name: row.customer.fullName };
      }
      if (row.shop !== undefined) {
        profiles.shop = { name: row.shop.name, status: row.shop.status };
      }
      if (row.driver !== undefined) {
        profiles.driver = { status: row.driver.status };
      }
      const relatedData = await this.activity.relatedData(context, userId);
      const activeWork = await this.activity.activeWork(context, userId);
      const lockBlocked = row.status === 'DISABLED' ? 'ALREADY_LOCKED' : activeWork.length > 0 ? 'ACTIVE_WORK' : null;
      const deleteBlocked = row.status === 'DISABLED' ? 'ALREADY_LOCKED' : activeWork.length > 0 ? 'ACTIVE_WORK' : null;
      return {
        ...userSummaryView(row),
        updated_at: iso(row.updatedAtMs),
        version: row.version,
        profiles,
        phone_verified: row.lock.phoneVerified,
        consent: await this.#consentView(context, userId),
        lifecycle: {
          lock_reason: row.lockReason,
          locked_at: row.lockedAtMs === null ? null : iso(row.lockedAtMs),
          delete_requested_at: row.deleteRequestedAtMs === undefined || row.deleteRequestedAtMs === null ? null : iso(row.deleteRequestedAtMs),
          related_data: relatedData,
          active_work: activeWork,
          delete_effect: 'DELETE_PERMANENTLY',
          lock_blocked_reason: lockBlocked,
          delete_blocked_reason: deleteBlocked,
        },
        allowed_actions: detailAllowedActions({ policy: this.originPolicy, actor: auth, row, gateOpen: this.#lockGateOpen }),
      };
    });
  }

  async #consentView(context: TransactionContext, userId: string): Promise<JsonObject> {
    const history = await this.reader.consentHistory(context, userId);
    const current = this.#currentConsent;
    return {
      current: current === undefined ? null : { terms_version: current.termsVersion, privacy_version: current.privacyVersion },
      accepted_current: current === undefined ? null : history.some((row) => row.termsVersion === current.termsVersion && row.privacyVersion === current.privacyVersion),
      history: history.map((row) => ({ terms_version: row.termsVersion, privacy_version: row.privacyVersion, accepted_at: iso(row.acceptedAtMs), client_app: row.clientApp })),
    };
  }

  async listAdministrators(sessionToken: string | undefined, query: AdministratorListQuery): Promise<JsonObject> {
    return this.#read(sessionToken, async (auth, context) => {
      if (auth.role !== 'SYSTEM') {
        throw new AppError('ADMIN_FORBIDDEN');
      }
      const filter = { q: query.q, status: query.status };
      const cursor = this.#verifiedCursor(query.cursor, 'administrators', auth, filter);
      const rows = await this.reader.listAdministrators(context, {
        status: query.status,
        search: searchOf(query.q),
        cursor,
        fetch: query.limit + 1,
      });
      const page = rows.slice(0, query.limit);
      const permissions = await this.reader.permissionsOf(
        context,
        page.map((row) => row.userId),
      );
      const last = page[page.length - 1];
      return {
        items: page.map((row) => ({
          user_id: row.userId,
          full_name: row.fullName,
          phone_masked: maskPhone(row.phoneNormalized),
          admin_role: 'ADMIN',
          status: row.status,
          permissions: ordered(permissions.get(row.userId) ?? []).map(permissionView),
          created_at: iso(row.createdAtMs),
        })),
        next_cursor: rows.length > query.limit && last !== undefined ? this.#newCursor('administrators', auth, filter, last) : null,
      };
    });
  }

  async #read<T>(sessionToken: string | undefined, work: (auth: Authorized, context: TransactionContext) => Promise<T>): Promise<T> {
    const known = await this.actor.precheck(sessionToken, { required: false });
    return this.transactions.withTransaction(async (context): Promise<T> => {
      await setBusinessLockTimeout(context, this.#lockTimeoutMs);
      const locked = await this.actor.lock(context, known, { user: 'read', factor: 'read' });
      const role = locked.checked.membership.adminRole;
      const rows = role === 'ADMIN' ? await this.reader.permissions(context, known.userId) : [];
      const nowMs = await freshClockMs(context);
      this.actor.assertSessionLive(locked, nowMs);
      const permissions =
        role === 'SYSTEM'
          ? APP_ORDER.map((app): PermissionRow => ({ app, canView: true, canReviewProfile: true, canLock: true, canManageCatalog: app === 'SHOP', canManageShops: app === 'SHOP', canCancelOrders: app === 'DRIVER' }))
          : ordered(rows);
      const scope: ReadScope =
        role === 'SYSTEM'
          ? { system: true, customer: true, shop: true, driver: true }
          : {
              system: false,
              customer: permissions.some((row) => row.app === 'CUSTOMER' && row.canView),
              shop: permissions.some((row) => row.app === 'SHOP' && row.canView),
              driver: permissions.some((row) => row.app === 'DRIVER' && row.canView),
            };
      return work(
        { locked, userId: known.userId, role, membershipVersion: locked.checked.membership.version, permissions, scope },
        context,
      );
    });
  }

  #bindingPayload(endpoint: string, auth: Authorized, filter: object): object {
    return {
      endpoint,
      filter,
      actor: auth.userId,
      membership_version: auth.membershipVersion,
      scope: auth.permissions.map((row) => `${row.app}:${row.canView ? 'V' : '-'}${row.canReviewProfile ? 'R' : '-'}${row.canLock ? 'L' : '-'}${row.canManageCatalog === true ? 'C' : ''}${row.canManageShops === true ? 'S' : ''}${row.canCancelOrders === true ? 'O' : ''}`),
    };
  }

  #newCursor(endpoint: string, auth: Authorized, filter: object, last: { createdAtUs: string; userId: string }): string {
    const bound = this.crypto.operationFingerprint(CURSOR_ACTION, this.#bindingPayload(endpoint, auth, filter));
    return encodeCursor({ createdAtUs: last.createdAtUs, userId: last.userId, keyId: bound.keyId, binding: bound.fingerprint });
  }

  #verifiedCursor(
    raw: RawCursor | null,
    endpoint: string,
    auth: Authorized,
    filter: object,
  ): { createdAtUs: string; userId: string } | null {
    if (raw === null) {
      return null;
    }
    let matches = false;
    try {
      matches = this.crypto.operationFingerprintMatches({
        keyId: raw.keyId,
        action: CURSOR_ACTION,
        canonicalPayload: this.#bindingPayload(endpoint, auth, filter),
        stored: raw.binding,
      });
    } catch {
      matches = false;
    }
    if (!matches) {
      throw new AppError('ADMIN_INPUT_INVALID');
    }
    return { createdAtUs: raw.createdAtUs, userId: raw.userId };
  }
}

function searchOf(q: string | null): { pattern: string | null; phoneDigits: string | null } {
  if (q === null) {
    return { pattern: null, phoneDigits: null };
  }
  return { pattern: escapeLike(foldSearchText(q)), phoneDigits: phoneSearchDigits(q) };
}

function userSummaryView(row: UserSummaryRow): JsonObject {
  return {
    user_id: row.userId,
    display_name: row.displayName,
    phone_masked: maskPhone(row.phoneNormalized),
    roles_visible: row.roles.map((item) => PUBLIC_OF[item]),
    account_status: row.status,
    created_at: iso(row.createdAtMs),
  };
}
