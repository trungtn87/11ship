import { businessHoursRefreshMs } from '../shop/business-hours-refresh';
import { ShopBanner, shopBannerFingerprint, shopLogoFingerprint } from '../shop/shop-logo';
import { Injectable } from '@nestjs/common';
import { AuditWriter } from '../../platform/audit/audit-writer';
import { SessionActor, SessionAuthorizationParticipant } from '../../accounts/auth/session-authorization-participant';
import { AppError, TechnicalError } from '../../platform/common/app-errors';
import { IdempotencyExecutor, JsonObject } from '../../platform/idempotency/idempotency-executor';
import { OutboxWriter } from '../../platform/outbox/outbox-writer';
import { isCanonicalUuid } from '../../platform/shared/identifiers';
import { canonicalizeBusinessHours, toWire } from '../shop/business-hours';
import { assertPinInArea, ServiceAreaRepository } from '../shop/service-area-repository';
import { AVAILABILITY_TIME_ZONE } from '../shop/shop-availability-sql';
import { ShopAvailabilityReader, ShopSnapshot } from '../shop/shop-availability-reader';
import { ShopBusinessHoursRepository } from '../shop/shop-business-hours-repository';
import { requireActiveShop } from '../shop/shop-guards';
import { ShopRepository, ShopRow } from '../shop/shop-repository';
import { ShopAvailability } from '../shop/shop-types';
import { ShopActivation } from '../shop-setup/shop-activation';
import { ShopSetupGate } from '../shop-setup/shop-setup-gate';
import { TransactionContext } from '../../platform/transaction/transaction-context';
import { TransactionManager } from '../../platform/transaction/transaction-manager';
import {
  SHOP_BUSINESS_HOURS_REPLACE_OPERATION_ID,
  SHOP_BUSINESS_HOURS_UPDATED_EVENT_TYPE,
  SHOP_MANAGEMENT_AUDIT_ACTIONS,
  SHOP_MANAGEMENT_EVENT_SCHEMA_VERSION,
  SHOP_MANAGEMENT_RESOURCE_TYPE,
  SHOP_MANAGEMENT_SCOPE_TYPE,
  SHOP_PROFILE_UPDATE_OPERATION_ID,
  SHOP_PROFILE_UPDATED_EVENT_TYPE,
} from './shop-management-constants';
import { BusinessHoursReplaceInput, ShopProfileUpdateInput } from './shop-management-validation';

export interface ShopManagementOutcome {
  readonly status: number;
  readonly payload: unknown;
  readonly replayed: boolean;
}

@Injectable()
export class ShopManagementService {
  constructor(
    private readonly transactions: TransactionManager,
    private readonly executor: IdempotencyExecutor,
    private readonly sessionAuth: SessionAuthorizationParticipant,
    private readonly shops: ShopRepository,
    private readonly hours: ShopBusinessHoursRepository,
    private readonly serviceAreas: ServiceAreaRepository,
    private readonly reader: ShopAvailabilityReader,
    private readonly audit: AuditWriter,
    private readonly outbox: OutboxWriter,
    private readonly activation: ShopActivation,
    private readonly gate: ShopSetupGate,
  ) {}

  async read(actor: SessionActor): Promise<Record<string, unknown>> {
    const read = await this.transactions.withTransaction(async (context) => {
      await this.sessionAuth.lockAuthorizedShopActorShared(context, actor);
      const found = await this.reader.snapshotOfOwner(context, actor.userId);
      if (found === undefined) return undefined;
      const banner = found.hasBanner ? await this.shops.bannerOf(context, found.shopId) : undefined;
      return { snapshot: found, banner, gate: await this.gate.evaluate(context, found) };
    });
    if (read === undefined) {
      throw new AppError('SHOP_NOT_FOUND');
    }
    return toView(read.snapshot, read.gate.availability, read.banner);
  }

  async updateProfile(
    actor: SessionActor,
    input: ShopProfileUpdateInput,
    idempotencyKey: string | readonly string[] | undefined,
    requestId: string,
  ): Promise<ShopManagementOutcome> {
    const profile = input.profile;
    const outcome = await this.executor.execute(
      {
        scopeType: SHOP_MANAGEMENT_SCOPE_TYPE,
        scopeId: actor.userId,
        operationId: SHOP_PROFILE_UPDATE_OPERATION_ID,
        idempotencyKey,
        logicalRequest: {
          expected_version: input.expectedVersion,
          ...(profile.logo === undefined ? {} : { logo: shopLogoFingerprint(profile.logo) }),
          ...(profile.banner === undefined ? {} : { banner: shopBannerFingerprint(profile.banner) }),
          name: profile.name,
          contact_phone: profile.contactPhoneNormalized,
          zalo: profile.zalo,
          facebook: profile.facebook,
          address_text: profile.addressText,
          pickup_lat: profile.pickupLat,
          pickup_lng: profile.pickupLng,
          service_area_id: profile.serviceAreaId,
        },
        replay: { kind: 'sensitive', authorize: (context, guard) => this.#authorizeReplay(context, guard, actor) },
      },
      (context) => this.#updateProfile(context, actor, input, requestId),
    );
    return { status: outcome.status, payload: outcome.payload, replayed: outcome.replayed };
  }

  async replaceBusinessHours(
    actor: SessionActor,
    input: BusinessHoursReplaceInput,
    idempotencyKey: string | readonly string[] | undefined,
    requestId: string,
  ): Promise<ShopManagementOutcome> {
    const intervals = canonicalizeBusinessHours(input.intervals);
    const outcome = await this.executor.execute(
      {
        scopeType: SHOP_MANAGEMENT_SCOPE_TYPE,
        scopeId: actor.userId,
        operationId: SHOP_BUSINESS_HOURS_REPLACE_OPERATION_ID,
        idempotencyKey,
        logicalRequest: { expected_version: input.expectedVersion, intervals: intervals.map(toWire) },
        replay: { kind: 'sensitive', authorize: (context, guard) => this.#authorizeReplay(context, guard, actor) },
      },
      (context) => this.#replaceBusinessHours(context, actor, { ...input, intervals }, requestId),
    );
    return { status: outcome.status, payload: outcome.payload, replayed: outcome.replayed };
  }

  async #updateProfile(
    context: TransactionContext,
    actor: SessionActor,
    input: ShopProfileUpdateInput,
    requestId: string,
  ) {
    const userId = actor.userId;
    await this.sessionAuth.lockAuthorizedShopActor(context, actor);
    const shop = await this.#lockWritableShop(context, userId, input.expectedVersion);

    const profile = input.profile;
    const area = profile.serviceAreaId === null ? undefined : await this.serviceAreas.lockShared(context, profile.serviceAreaId);
    if (area === undefined || area.status !== 'ACTIVE') {
      throw new AppError('INVALID_SERVICE_AREA');
    }
    assertPinInArea(area, profile.pickupLat, profile.pickupLng);

    const version = await this.shops.updateActiveProfile(context, shop.shopId, shop.version, profile);
    if (profile.logo !== undefined) await this.shops.saveLogo(context, shop.shopId, profile.logo);
    if (profile.banner !== undefined) await this.shops.saveBanner(context, shop.shopId, profile.banner);
    await this.#record(context, requestId, userId, shop.shopId, version, {
      audit: SHOP_MANAGEMENT_AUDIT_ACTIONS.profileUpdate,
      event: SHOP_PROFILE_UPDATED_EVENT_TYPE,
    });
    await this.activation.reconcile(context, shop.shopId, requestId, 'profile_update');

    return {
      status: 200,
      replayGuard: { user_id: userId, shop_id: shop.shopId },
      payload: {
        shop_id: shop.shopId,
        version,
        profile: {
          name: profile.name,
          contact_phone: profile.contactPhoneNormalized,
          zalo: profile.zalo,
          facebook: profile.facebook,
          address_text: profile.addressText,
          pickup_lat: profile.pickupLat,
          pickup_lng: profile.pickupLng,
          service_area_id: profile.serviceAreaId,
        },
      },
    };
  }

  async #replaceBusinessHours(
    context: TransactionContext,
    actor: SessionActor,
    input: BusinessHoursReplaceInput,
    requestId: string,
  ) {
    const userId = actor.userId;
    await this.sessionAuth.lockAuthorizedShopActor(context, actor);
    const shop = await this.#lockWritableShop(context, userId, input.expectedVersion);

    await this.hours.replaceAll(context, shop.shopId, input.intervals);
    const version = await this.shops.advanceVersion(context, shop.shopId, shop.version);
    await this.#record(context, requestId, userId, shop.shopId, version, {
      audit: SHOP_MANAGEMENT_AUDIT_ACTIONS.businessHoursReplace,
      event: SHOP_BUSINESS_HOURS_UPDATED_EVENT_TYPE,
    });
    await this.activation.reconcile(context, shop.shopId, requestId, 'business_hours_update');

    return {
      status: 200,
      replayGuard: { user_id: userId, shop_id: shop.shopId },
      payload: {
        shop_id: shop.shopId,
        version,
        timezone: AVAILABILITY_TIME_ZONE,
        intervals: input.intervals.map(toWire),
      },
    };
  }

  async #lockWritableShop(context: TransactionContext, userId: string, expectedVersion: number): Promise<ShopRow> {
    const shop = await this.shops.lockOwnedShop(context, userId);
    if (shop === undefined) {
      throw new AppError('SHOP_NOT_FOUND');
    }
    requireActiveShop(shop);
    if (shop.version !== expectedVersion) {
      throw new AppError('VERSION_CONFLICT');
    }
    return shop;
  }

  async #record(
    context: TransactionContext,
    requestId: string,
    userId: string,
    shopId: string,
    version: number,
    names: { readonly audit: string; readonly event: string },
  ): Promise<void> {
    await this.audit.append(context, {
      requestId,
      actorType: 'USER',
      actorId: userId,
      action: names.audit,
      resourceType: SHOP_MANAGEMENT_RESOURCE_TYPE,
      resourceId: shopId,
      resourceVersion: version,
      outcome: 'SUCCESS',
      metadata: { operation: names.audit },
    });
    await this.outbox.append(context, {
      eventType: names.event,
      eventSchemaVersion: SHOP_MANAGEMENT_EVENT_SCHEMA_VERSION,
      resourceType: SHOP_MANAGEMENT_RESOURCE_TYPE,
      resourceId: shopId,
      resourceVersion: version,
      payload: { shop_id: shopId, version },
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

function toView(snapshot: ShopSnapshot, availability: ShopAvailability, banner: ShopBanner | undefined): Record<string, unknown> {
  return {
    shop_id: snapshot.shopId,
    ...(snapshot.logo == null ? {} : { logo: snapshot.logo }),
    ...(banner === undefined ? {} : { banner }),
    name: snapshot.name,
    contact_phone: snapshot.contactPhoneNormalized,
    zalo: snapshot.zalo,
    facebook: snapshot.facebook,
    address_text: snapshot.addressText,
    pickup_lat: snapshot.pickupLat,
    pickup_lng: snapshot.pickupLng,
    service_area_id: snapshot.serviceAreaId,
    status: snapshot.status,
    version: snapshot.version,
    timezone: AVAILABILITY_TIME_ZONE,
    hours: snapshot.hours.map(toWire),
    next_refresh_ms: businessHoursRefreshMs(snapshot.hours, availability.evaluatedAt),
    availability: {
      online: availability.online,
      reason: availability.reason,
      evaluated_at: availability.evaluatedAt,
    },
  };
}
