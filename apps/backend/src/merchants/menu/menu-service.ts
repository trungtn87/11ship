import { ShopEntitlements } from '../shop-entitlements/shop-entitlements';
import { businessHoursRefreshMs } from '../shop/business-hours-refresh';
import { createHash, randomUUID } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import { OrderSalesReader } from '../../orders-delivery/orders/order-sales-reader';
import { AuditWriter } from '../../platform/audit/audit-writer';
import { SessionActor, SessionAuthorizationParticipant } from '../../accounts/auth/session-authorization-participant';
import { AppError, TechnicalError } from '../../platform/common/app-errors';
import { IdempotencyExecutor, JsonObject } from '../../platform/idempotency/idempotency-executor';
import { OutboxWriter } from '../../platform/outbox/outbox-writer';
import { isCanonicalUuid } from '../../platform/shared/identifiers';
import { toWire } from '../shop/business-hours';
import { requireActiveShop } from '../shop/shop-guards';
import { AVAILABILITY_TIME_ZONE } from '../shop/shop-availability-sql';
import { ShopAvailabilityReader } from '../shop/shop-availability-reader';
import { ShopRepository, ShopRow } from '../shop/shop-repository';
import { ShopActivation } from '../shop-setup/shop-activation';
import { publicContactOf } from '../shop-setup/shop-public-contact';
import { ShopSetupGate } from '../shop-setup/shop-setup-gate';
import { TransactionContext } from '../../platform/transaction/transaction-context';
import { TransactionManager } from '../../platform/transaction/transaction-manager';
import {
  MENU_EVENT_SCHEMA_VERSION,
  MENU_IMAGES_MAX_PER_SHOP,
  MENU_ITEM_CHANGED_EVENT_TYPE,
  MENU_IMAGE_UPLOAD_OPERATION_ID,
  MENU_ITEM_CREATE_OPERATION_ID,
  MENU_ITEM_DELETE_OPERATION_ID,
  MENU_ITEM_HIDE_OPERATION_ID,
  MENU_ITEM_SHOW_OPERATION_ID,
  MENU_ITEM_UPDATE_OPERATION_ID,
  MENU_ITEMS_MAX_PER_SHOP,
  MENU_LIMITS,
  MENU_RESOURCE_TYPE,
  MENU_SCOPE_TYPE,
} from './menu-constants';
import { MenuCategoryRow, MenuItemRow, MenuRepository } from './menu-repository';
import { FlowResult, MenuModerationFlow, ReviewNotice } from './menu-moderation-flow';
import { MenuModerationRepository } from './menu-moderation-repository';
import { MenuReviewNotifier } from './menu-review-notifier';
import { ImageUploadInput, ItemUpdateInput, MenuItemFields } from './menu-validation';

export interface MenuOutcome {
  readonly status: number;
  readonly payload: unknown;
}

@Injectable()
export class MenuService {
  constructor(
    private readonly transactions: TransactionManager,
    private readonly executor: IdempotencyExecutor,
    private readonly sessionAuth: SessionAuthorizationParticipant,
    private readonly shops: ShopRepository,
    private readonly menu: MenuRepository,
    private readonly reader: ShopAvailabilityReader,
    private readonly audit: AuditWriter,
    private readonly outbox: OutboxWriter,
    private readonly sales: OrderSalesReader,
    private readonly activation: ShopActivation,
    private readonly gate: ShopSetupGate,
    private readonly entitlements: ShopEntitlements,
    private readonly flow: MenuModerationFlow,
    private readonly moderation: MenuModerationRepository,
    private readonly notifier: MenuReviewNotifier,
  ) {}

  async readOwnMenu(actor: SessionActor): Promise<Record<string, unknown>> {
    return this.transactions.withTransaction(async (context) => {
      await this.sessionAuth.lockAuthorizedShopActorShared(context, actor);
      const shop = await this.shops.findOwnedShop(context, actor.userId);
      if (shop === undefined) {
        throw new AppError('SHOP_NOT_FOUND');
      }
      const [categories, items] = await Promise.all([
        this.menu.listCategories(context),
        this.menu.listItems(context, shop.shopId),
      ]);
      return {
        shop_id: shop.shopId,
        shop_status: shop.status,
        categories: categories.map(toCategoryWire),
        items: items.map(toItemWire),
        limits: MENU_LIMITS,
        visible_quota: {used:await this.menu.countVisibleItems(context,shop.shopId),limit:(await this.entitlements.policy(context)).visible_limit,expanded:await this.entitlements.expanded(context,shop.shopId)},
      };
    });
  }

  async readPublicShop(shopId: string): Promise<Record<string, unknown>> {
    if (!isCanonicalUuid(shopId)) {
      throw new AppError('SHOP_NOT_FOUND');
    }
    return this.transactions.withTransaction(async (context) => {
      const snapshot = await this.reader.snapshotOfShop(context, shopId);
      if (snapshot === undefined) {
        throw new AppError('SHOP_NOT_FOUND');
      }
      const gate = await this.gate.evaluate(context, snapshot);
      if (!gate.publicVisible) {
        throw new AppError('SHOP_UNAVAILABLE');
      }
      const reason = gate.availability.reason;
      const contact = publicContactOf(snapshot);
      const [categories, items] = await Promise.all([
        this.menu.listCategories(context),
        this.menu.listPublicItems(context, shopId),
      ]);
      const sold = await this.sales.quantitiesOfItems(context, items.map((item) => item.itemId));
      return {
        shop_id: snapshot.shopId,
        ...(snapshot.logo == null ? {} : { logo_url: '/v1/shops/' + snapshot.shopId + '/logo?v=' + snapshot.version }),
        ...(snapshot.hasBanner ? { banner_url: '/v1/shops/' + snapshot.shopId + '/banner?v=' + snapshot.version } : {}),
        name: snapshot.name,
        address_text: snapshot.addressText,
        contact: {
          phone: contact.phone,
          zalo_url: contact.zaloUrl,
          messenger_url: contact.messengerUrl,
          facebook_url: contact.facebookUrl,
        },
        timezone: AVAILABILITY_TIME_ZONE,
        availability: {
          online: gate.availability.online,
          reason: reason,
          evaluated_at: gate.availability.evaluatedAt,
        },
        next_refresh_ms: businessHoursRefreshMs(snapshot.hours, gate.availability.evaluatedAt),
        hours: snapshot.hours.map(toWire),
        categories: categories
          .map((category) => ({
            category_id: category.categoryId,
            name: category.name,
            items: items
              .filter((item) => item.categoryId === category.categoryId)
              .map((item) => ({
                item_id: item.itemId,
                name: item.name,
                description: item.description ?? null,
                price_vnd: item.priceVnd,
                sold_count: sold.get(item.itemId) ?? 0,
                image_id: item.imageId,
              })),
          }))
          .filter((category) => category.items.length > 0),
      };
    });
  }

  async readImage(imageId: string): Promise<{ contentType: string; data: Buffer }> {
    if (!isCanonicalUuid(imageId)) {
      throw new AppError('MENU_IMAGE_NOT_FOUND');
    }
    const image = await this.transactions.withTransaction((context) => this.menu.findImage(context, imageId));
    if (image === undefined) {
      throw new AppError('MENU_IMAGE_NOT_FOUND');
    }
    return image;
  }

  async uploadImage(actor: SessionActor, input: ImageUploadInput, idempotencyKey: string | readonly string[] | undefined): Promise<MenuOutcome> {
    return this.executor.execute(
      {
        scopeType: MENU_SCOPE_TYPE,
        scopeId: actor.userId,
        operationId: MENU_IMAGE_UPLOAD_OPERATION_ID,
        idempotencyKey,
        logicalRequest: {
          content_type: input.contentType,
          byte_size: input.bytes.length,
          sha256: createHash('sha256').update(input.bytes).digest('hex'),
        },
        replay: { kind: 'sensitive', authorize: (context, guard) => this.#authorizeReplay(context, guard, actor) },
      },
      async (context) => {
        await this.sessionAuth.lockAuthorizedShopActor(context, actor);
        const shop = await this.#lockWritableShop(context, actor.userId);
        if ((await this.menu.countImages(context, shop.shopId)) >= MENU_IMAGES_MAX_PER_SHOP) {
          throw new AppError('MENU_LIMIT_REACHED');
        }
        const imageId = randomUUID();
        await this.menu.insertImage(context, imageId, shop.shopId, input.contentType, input.bytes);
        return {
          status: 201,
          replayGuard: guardOf(actor.userId, shop.shopId),
          payload: { image_id: imageId, content_type: input.contentType, byte_size: input.bytes.length },
        };
      },
    );
  }

  async createItem(
    actor: SessionActor,
    input: MenuItemFields,
    idempotencyKey: string | readonly string[] | undefined,
    requestId: string,
  ): Promise<MenuOutcome> {
    let review: PendingNotice | undefined;
    const outcome = await this.executor.execute(
      {
        scopeType: MENU_SCOPE_TYPE,
        scopeId: actor.userId,
        operationId: MENU_ITEM_CREATE_OPERATION_ID,
        idempotencyKey,
        logicalRequest: toLogical(input),
        replay: { kind: 'sensitive', authorize: (context, guard) => this.#authorizeReplay(context, guard, actor) },
      },
      async (context) => {
        await this.sessionAuth.lockAuthorizedShopActor(context, actor);
        const shop = await this.#lockWritableShop(context, actor.userId);
        await this.#checkReferences(context, shop.shopId, input, undefined);
        if ((await this.menu.countLiveItems(context, shop.shopId)) >= MENU_ITEMS_MAX_PER_SHOP) {
          throw new AppError('MENU_LIMIT_REACHED');
        }
        review = undefined;
        const created = await this.flow.create(context, shop.shopId, input, await this.flow.enabled(context), () => this.#requireVisibleRoom(context, shop.shopId));
        const item = created.item;
        review = pendingOf(shop, created.notice);
        await this.#record(context, requestId, actor.userId, item, MENU_ITEM_CREATE_OPERATION_ID);
        await this.activation.reconcile(context, shop.shopId, requestId, 'menu_change');
        return { status: 201, replayGuard: guardOf(actor.userId, shop.shopId), payload: { item: toItemWire(item) } };
      },
    );
    await this.#announce(review);
    return { status: outcome.status, payload: outcome.payload };
  }

  async updateItem(
    actor: SessionActor,
    itemId: string,
    input: ItemUpdateInput,
    idempotencyKey: string | readonly string[] | undefined,
    requestId: string,
  ): Promise<MenuOutcome> {
    return this.#mutate(actor, itemId, input.expectedVersion, MENU_ITEM_UPDATE_OPERATION_ID, toLogical(input), idempotencyKey, requestId, async (context, shop, current) => {
      await this.#checkReferences(context, shop.shopId, input, current);
      return this.flow.update(context, shop.shopId, current, input, await this.flow.enabled(context));
    });
  }

  async hideItem(actor: SessionActor, itemId: string, expectedVersion: number, key: string | readonly string[] | undefined, requestId: string): Promise<MenuOutcome> {
    return this.#mutate(actor, itemId, expectedVersion, MENU_ITEM_HIDE_OPERATION_ID, {}, key, requestId, async (context, _shop, current) => ({ item: await this.flow.hide(context, current) }),
    );
  }

  async showItem(actor: SessionActor, itemId: string, expectedVersion: number, key: string | readonly string[] | undefined, requestId: string): Promise<MenuOutcome> {
    return this.#mutate(actor, itemId, expectedVersion, MENU_ITEM_SHOW_OPERATION_ID, {}, key, requestId, async (context, shop, current) =>
      this.flow.show(context, shop.shopId, current, await this.flow.enabled(context), () => this.#requireVisibleRoom(context, shop.shopId)),
    );
  }

  async deleteItem(actor: SessionActor, itemId: string, expectedVersion: number, key: string | readonly string[] | undefined, requestId: string): Promise<MenuOutcome> {
    return this.#mutate(actor, itemId, expectedVersion, MENU_ITEM_DELETE_OPERATION_ID, {}, key, requestId, async (context, _shop, current) => {
      if (current.moderationState === 'PENDING_REVIEW') {
        await this.moderation.supersedePending(context, current.itemId);
      }
      return { item: await this.menu.softDeleteItem(context, current) };
    });
  }

  async #mutate(
    actor: SessionActor,
    itemId: string,
    expectedVersion: number,
    operationId: string,
    extraLogical: Record<string, unknown>,
    idempotencyKey: string | readonly string[] | undefined,
    requestId: string,
    change: (context: TransactionContext, shop: ShopRow, current: MenuItemRow) => Promise<FlowResult>,
  ): Promise<MenuOutcome> {
    let review: PendingNotice | undefined;
    const outcome = await this.executor.execute(
      {
        scopeType: MENU_SCOPE_TYPE,
        scopeId: actor.userId,
        operationId,
        idempotencyKey,
        logicalRequest: { item_id: itemId, expected_version: expectedVersion, ...extraLogical } as JsonObject,
        replay: { kind: 'sensitive', authorize: (context, guard) => this.#authorizeReplay(context, guard, actor) },
      },
      async (context) => {
        await this.sessionAuth.lockAuthorizedShopActor(context, actor);
        const shop = await this.#lockWritableShop(context, actor.userId);
        const current = await this.menu.lockItem(context, shop.shopId, itemId);
        if (current === undefined || current.status === 'DELETED') {
          throw new AppError('MENU_ITEM_NOT_FOUND');
        }
        if (current.version !== expectedVersion) {
          throw new AppError('VERSION_CONFLICT');
        }
        review = undefined;
        const changed = await change(context, shop, current);
        const item = changed.item;
        review = pendingOf(shop, changed.notice);
        await this.#record(context, requestId, actor.userId, item, operationId);
        await this.activation.reconcile(context, shop.shopId, requestId, 'menu_change');
        return { status: 200, replayGuard: guardOf(actor.userId, shop.shopId), payload: { item: toItemWire(item) } };
      },
    );
    await this.#announce(review);
    return { status: outcome.status, payload: outcome.payload };
  }

  async #announce(review: PendingNotice | undefined): Promise<void> {
    if (review !== undefined) {
      await this.notifier.notify(review.shopName, review.notice);
    }
  }

  async #checkReferences(
    context: TransactionContext,
    shopId: string,
    fields: MenuItemFields,
    current: MenuItemRow | undefined,
  ): Promise<void> {
    const category = await this.menu.lockCategoryShared(context, fields.categoryId);
    const keepsLink = current !== undefined && current.categoryId === fields.categoryId;
    if (category === undefined || (category.status !== 'ACTIVE' && !keepsLink)) {
      throw new AppError('MENU_CATEGORY_NOT_AVAILABLE');
    }
    if (fields.imageId !== null && !(await this.menu.lockOwnImageShared(context, fields.imageId, shopId))) {
      throw new AppError('INVALID_MENU_IMAGE');
    }
  }

  async #requireVisibleRoom(context:TransactionContext,shopId:string):Promise<void> {
    const policy=await this.entitlements.policy(context,true);
    if(!await this.entitlements.expanded(context,shopId)&&await this.menu.countVisibleItems(context,shopId)>=policy.visible_limit)throw new AppError('MENU_VISIBLE_LIMIT_REACHED');
  }

  async #lockWritableShop(context: TransactionContext, userId: string): Promise<ShopRow> {
    const shop = await this.shops.lockOwnedShop(context, userId);
    if (shop === undefined) {
      throw new AppError('SHOP_NOT_FOUND');
    }
    requireActiveShop(shop);
    return shop;
  }

  async #record(context: TransactionContext, requestId: string, userId: string, item: MenuItemRow, operation: string): Promise<void> {
    await this.audit.append(context, {
      requestId,
      actorType: 'USER',
      actorId: userId,
      action: operation,
      resourceType: MENU_RESOURCE_TYPE,
      resourceId: item.itemId,
      resourceVersion: item.version,
      outcome: 'SUCCESS',
      metadata: { operation },
    });
    await this.outbox.append(context, {
      eventType: MENU_ITEM_CHANGED_EVENT_TYPE,
      eventSchemaVersion: MENU_EVENT_SCHEMA_VERSION,
      resourceType: MENU_RESOURCE_TYPE,
      resourceId: item.itemId,
      resourceVersion: item.version,
      payload: { shop_id: item.shopId, item_id: item.itemId, version: item.version },
    });
  }

  async #authorizeReplay(context: TransactionContext, guard: JsonObject, actor: SessionActor): Promise<true> {
    const guardedUser = guard.user_id;
    const guardedShop = guard.shop_id;
    if (!isCanonicalUuid(guardedUser) || guardedUser !== actor.userId || !isCanonicalUuid(guardedShop)) {
      throw new TechnicalError('internal', 'Invalid replay guard');
    }
    await this.sessionAuth.lockAuthorizedShopActor(context, actor);
    const shop = await this.shops.lockOwnedShop(context, actor.userId);
    if (shop === undefined || shop.shopId !== guardedShop) {
      throw new AppError('SHOP_NOT_FOUND');
    }
    requireActiveShop(shop);
    return true;
  }
}

interface PendingNotice {
  readonly shopName: string;
  readonly notice: ReviewNotice;
}

function pendingOf(shop: ShopRow, notice: ReviewNotice | undefined): PendingNotice | undefined {
  return notice === undefined ? undefined : { shopName: shop.name, notice };
}

function guardOf(userId: string, shopId: string): JsonObject {
  return { user_id: userId, shop_id: shopId };
}

function toLogical(input: MenuItemFields & { expectedVersion?: number; itemId?: string }): JsonObject {
  return {
    ...(input.expectedVersion === undefined ? {} : { expected_version: input.expectedVersion }),
    ...(input.description === undefined ? {} : { description: input.description }),
    name: input.name,
    price_vnd: input.priceVnd,
    category_id: input.categoryId,
    image_id: input.imageId,
  };
}

function toCategoryWire(category: MenuCategoryRow): Record<string, unknown> {
  return { category_id: category.categoryId, name: category.name, status: category.status };
}

export function toItemWire(item: MenuItemRow): JsonObject {
  return {
    item_id: item.itemId,
    name: item.name,
    description: item.description ?? null,
    price_vnd: item.priceVnd,
    category_id: item.categoryId,
    image_id: item.imageId,
    status: item.status,
    version: item.version,
    moderation_state: item.moderationState,
    moderation_reason: item.moderationReason,
  };
}
