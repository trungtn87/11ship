import { randomUUID } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import { AdminAccountReadRepository } from '../admin-accounts/admin-account-read-repository';
import { AdminRole } from '../admin-auth/admin-auth-constants';
import { SessionLookup } from '../admin-auth/admin-session-repository';
import { PROVISIONING_SCOPE_TYPE } from '../admin-provisioning/admin-provisioning-constants';
import { setBusinessLockTimeout } from '../admin-provisioning/admin-provisioning-locks';
import { AdminSystemActor } from '../admin-provisioning/admin-system-actor';
import { MENU_ITEM_CHANGED_EVENT_TYPE, MENU_EVENT_SCHEMA_VERSION, MENU_RESOURCE_TYPE } from '../../merchants/menu/menu-constants';
import { MenuModerationFlow } from '../../merchants/menu/menu-moderation-flow';
import { MenuModerationRepository, PendingListRow, TermRow } from '../../merchants/menu/menu-moderation-repository';
import { ShopRepository } from '../../merchants/shop/shop-repository';
import { ShopActivation } from '../../merchants/shop-setup/shop-activation';
import { MenuItemRow, MenuRepository } from '../../merchants/menu/menu-repository';
import { AuditWriter } from '../../platform/audit/audit-writer';
import { AppError, TechnicalError } from '../../platform/common/app-errors';
import { APP_CONFIG, AppConfig } from '../../platform/config/app-config';
import { IdempotencyExecutor, IdempotentOutcome, JsonObject } from '../../platform/idempotency/idempotency-executor';
import { freshClockMs } from '../../platform/idempotency/idempotency-repository';
import { OutboxWriter } from '../../platform/outbox/outbox-writer';
import { TransactionContext } from '../../platform/transaction/transaction-context';
import { TransactionManager } from '../../platform/transaction/transaction-manager';
import { DecisionBody, PendingListQuery, TermBody } from './admin-menu-moderation-validation';

export const MENU_REVIEW_APPROVE_OPERATION = 'admin.menu_review.approve.v1';
export const MENU_REVIEW_REJECT_OPERATION = 'admin.menu_review.reject.v1';
export const MENU_TERM_ADD_OPERATION = 'admin.menu_term.add.v1';
export const MENU_TERM_REMOVE_OPERATION = 'admin.menu_term.remove.v1';
const TERM_RESOURCE = 'menu_moderation_term';

const iso = (ms: number): string => new Date(ms).toISOString();

function pendingView(row: PendingListRow, shopName: string): JsonObject {
  return {
    revision_id: row.revisionId,
    item_id: row.itemId,
    shop_id: row.shopId,
    shop_name: shopName,
    name: row.name,
    description: row.description,
    image_id: row.imageId,
    price_vnd: row.priceVnd,
    category_id: row.appliedCategoryId,
    category_name: row.appliedCategoryName,
    proposed_category_id: row.categoryId,
    proposed_category_name: row.proposedCategoryName,
    suspect_reason: row.suspectReason,
    item_version: row.itemVersion,
    created_at: iso(row.createdAtMs),
    live:
      row.live === null
        ? null
        : { name: row.live.name, description: row.live.description, image_id: row.live.imageId, price_vnd: row.live.priceVnd, category_id: row.live.categoryId, category_name: row.live.categoryName },
  };
}

function itemView(item: MenuItemRow, changed: boolean): JsonObject {
  return { item_id: item.itemId, status: item.status, moderation_state: item.moderationState, moderation_reason: item.moderationReason, version: item.version, changed };
}

function termView(row: TermRow): JsonObject {
  return { term_id: row.termId, kind: row.kind, term: row.term, created_at: iso(row.createdAtMs) };
}

@Injectable()
export class AdminMenuModerationService {
  readonly #lockTimeoutMs: number;

  constructor(
    private readonly transactions: TransactionManager,
    private readonly executor: IdempotencyExecutor,
    private readonly actor: AdminSystemActor,
    private readonly permissions: AdminAccountReadRepository,
    private readonly menu: MenuRepository,
    private readonly moderation: MenuModerationRepository,
    private readonly shops: ShopRepository,
    private readonly flow: MenuModerationFlow,
    private readonly activation: ShopActivation,
    private readonly audit: AuditWriter,
    private readonly outbox: OutboxWriter,
    @Inject(APP_CONFIG) appConfig: AppConfig,
  ) {
    this.#lockTimeoutMs = appConfig.idempotency.businessLockTimeoutMs;
  }

  async listPending(sessionToken: string | undefined, query: PendingListQuery): Promise<JsonObject> {
    const known = await this.actor.precheck(sessionToken, { required: false });
    return this.transactions.withTransaction(async (context): Promise<JsonObject> => {
      await setBusinessLockTimeout(context, this.#lockTimeoutMs);
      await this.#authorize(context, known);
      const rows = await this.moderation.listPending(context, query.limit, query.offset);
      const total = await this.moderation.countPending(context);
      const names = await this.shops.namesOf(context, [...new Set(rows.map((row) => row.shopId))]);
      return { items: rows.map((row) => pendingView(row, names.get(row.shopId) ?? '')), total, limit: query.limit, offset: query.offset };
    });
  }

  async listTerms(sessionToken: string | undefined): Promise<JsonObject> {
    const known = await this.actor.precheck(sessionToken, { required: false });
    return this.transactions.withTransaction(async (context): Promise<JsonObject> => {
      await setBusinessLockTimeout(context, this.#lockTimeoutMs);
      await this.#authorize(context, known);
      return { terms: (await this.moderation.listTerms(context)).map(termView) };
    });
  }

  decide(
    sessionToken: string | undefined,
    csrfHeader: unknown,
    action: 'approve' | 'reject',
    itemId: string,
    body: DecisionBody,
    idempotencyKey: string | readonly string[] | undefined,
    meta: { requestId: string },
  ): Promise<IdempotentOutcome> {
    const operation = action === 'approve' ? MENU_REVIEW_APPROVE_OPERATION : MENU_REVIEW_REJECT_OPERATION;
    return this.#run(sessionToken, csrfHeader, operation, { item_id: itemId, expected_version: body.expectedVersion, reason: body.reason }, idempotencyKey, async (context, known, auth) => {
      const shopId = await this.menu.shopIdOfItem(context, itemId);
      if (shopId === undefined || (await this.shops.lockShopForUpdate(context, shopId)) === undefined) {
        throw new AppError('MENU_ITEM_NOT_FOUND');
      }
      const item = await this.menu.lockItemById(context, itemId);
      if (item === undefined || item.status === 'DELETED') {
        throw new AppError('MENU_ITEM_NOT_FOUND');
      }
      const pending = await this.moderation.pendingRevision(context, itemId);
      if (pending === undefined) {
        const latest = await this.moderation.latestRevision(context, itemId);
        if (latest !== undefined && latest.reviewerType === 'ADMIN' && (latest.reviewState === 'APPROVED' || latest.reviewState === 'REJECTED')) {
          const decidedOperation = latest.reviewState === 'APPROVED' ? MENU_REVIEW_APPROVE_OPERATION : MENU_REVIEW_REJECT_OPERATION;
          const decidedVersion = await this.moderation.decisionVersion(context, decidedOperation, itemId, latest.revisionId);
          if (decidedOperation === operation) {
            if (decidedVersion !== body.expectedVersion + 1 || item.version !== decidedVersion) {
              throw new AppError('VERSION_CONFLICT');
            }
            return { status: 200, replayGuard: guardOf(known.userId), payload: itemView(item, false) };
          }
          if (decidedVersion !== undefined) {
            throw new AppError('VERSION_CONFLICT');
          }
        }
        throw new AppError('MENU_REVIEW_NOT_PENDING');
      }
      if (item.version !== body.expectedVersion) {
        throw new AppError('VERSION_CONFLICT');
      }
      const decided =
        action === 'approve'
          ? await this.flow.approve(context, item, pending, known.userId)
          : await this.flow.reject(context, item, pending, known.userId, body.reason ?? '');
      await this.audit.append(context, {
        requestId: meta.requestId,
        actorType: auth.role,
        actorId: known.userId,
        action: operation,
        resourceType: MENU_RESOURCE_TYPE,
        resourceId: itemId,
        resourceVersion: decided.version,
        outcome: 'SUCCESS',
        metadata: { item_id: itemId, revision_id: pending.revisionId, shop_id: item.shopId, to_state: decided.moderationState, ...(body.reason === null ? {} : { reason: body.reason }) },
      });
      await this.outbox.append(context, {
        eventType: MENU_ITEM_CHANGED_EVENT_TYPE,
        eventSchemaVersion: MENU_EVENT_SCHEMA_VERSION,
        resourceType: MENU_RESOURCE_TYPE,
        resourceId: itemId,
        resourceVersion: decided.version,
        payload: { shop_id: decided.shopId, item_id: itemId, version: decided.version },
      });
      if (action === 'approve') {
        await this.activation.reconcile(context, decided.shopId, meta.requestId, 'menu_change');
      }
      return { status: 200, replayGuard: guardOf(known.userId), payload: itemView(decided, true) };
    });
  }

  addTerm(sessionToken: string | undefined, csrfHeader: unknown, body: TermBody, idempotencyKey: string | readonly string[] | undefined, meta: { requestId: string }): Promise<IdempotentOutcome> {
    return this.#run(sessionToken, csrfHeader, MENU_TERM_ADD_OPERATION, { kind: body.kind, term: body.folded }, idempotencyKey, async (context, known, auth) => {
      const termId = randomUUID();
      const created = await this.moderation.insertTerm(context, { termId, kind: body.kind, term: body.term, folded: body.folded, createdBy: known.userId });
      if (created) {
        await this.#auditTerm(context, meta.requestId, auth, known, MENU_TERM_ADD_OPERATION, termId, { kind: body.kind, term: body.term });
      }
      return { status: 200, replayGuard: guardOf(known.userId), payload: { kind: body.kind, term: body.term, created } };
    });
  }

  removeTerm(sessionToken: string | undefined, csrfHeader: unknown, termId: string, idempotencyKey: string | readonly string[] | undefined, meta: { requestId: string }): Promise<IdempotentOutcome> {
    return this.#run(sessionToken, csrfHeader, MENU_TERM_REMOVE_OPERATION, { term_id: termId }, idempotencyKey, async (context, known, auth) => {
      if (!(await this.moderation.deleteTerm(context, termId))) {
        throw new AppError('MENU_TERM_NOT_FOUND');
      }
      await this.#auditTerm(context, meta.requestId, auth, known, MENU_TERM_REMOVE_OPERATION, termId, {});
      return { status: 200, replayGuard: guardOf(known.userId), payload: { term_id: termId, removed: true } };
    });
  }

  async #auditTerm(context: TransactionContext, requestId: string, auth: { role: AdminRole }, known: SessionLookup, action: string, termId: string, metadata: JsonObject): Promise<void> {
    await this.audit.append(context, {
      requestId,
      actorType: auth.role,
      actorId: known.userId,
      action,
      resourceType: TERM_RESOURCE,
      resourceId: termId,
      resourceVersion: 1,
      outcome: 'SUCCESS',
      metadata,
    });
  }

  async #run(
    sessionToken: string | undefined,
    csrfHeader: unknown,
    operationId: string,
    logicalRequest: JsonObject,
    idempotencyKey: string | readonly string[] | undefined,
    work: (context: TransactionContext, known: SessionLookup, auth: { role: AdminRole }) => Promise<{ status: number; replayGuard: JsonObject; payload: JsonObject }>,
  ): Promise<IdempotentOutcome> {
    const known = await this.actor.precheck(sessionToken, { required: true, header: csrfHeader });
    return this.executor.execute(
      {
        scopeType: PROVISIONING_SCOPE_TYPE,
        scopeId: known.userId,
        operationId,
        idempotencyKey,
        logicalRequest,
        replay: { kind: 'sensitive', authorize: (context, guard) => this.#authorizeReplay(context, guard, known) },
      },
      async (context) => work(context, known, await this.#authorize(context, known)),
    );
  }

  async #authorize(context: TransactionContext, known: SessionLookup): Promise<{ role: AdminRole }> {
    const locked = await this.actor.lock(context, known, { user: 'read', factor: 'read' });
    const role = locked.checked.membership.adminRole;
    const rows = role === 'ADMIN' ? await this.permissions.permissions(context, known.userId) : [];
    this.actor.assertSessionLive(locked, await freshClockMs(context));
    if (role === 'ADMIN' && !rows.some((row) => row.app === 'SHOP' && row.canView && row.canManageCatalog === true)) {
      throw new AppError('ADMIN_FORBIDDEN');
    }
    return { role };
  }

  async #authorizeReplay(context: TransactionContext, guard: JsonObject, known: SessionLookup): Promise<true> {
    if (guard.actor_user_id !== known.userId) {
      throw new TechnicalError('internal', 'Invalid replay guard');
    }
    await this.#authorize(context, known);
    return true;
  }
}

function guardOf(userId: string): JsonObject {
  return { actor_user_id: userId };
}
