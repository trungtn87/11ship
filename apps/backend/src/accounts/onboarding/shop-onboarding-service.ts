import { shopLogoFingerprint } from '../../merchants/shop/shop-logo';
import { randomUUID } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import { AuditWriter } from '../../platform/audit/audit-writer';
import { RoleGrantParticipant } from '../auth/role-grant-participant';
import { SessionActor, SessionAuthorizationParticipant } from '../auth/session-authorization-participant';
import { AppError, TechnicalError } from '../../platform/common/app-errors';
import { IdempotencyExecutor, JsonObject } from '../../platform/idempotency/idempotency-executor';
import { OutboxWriter } from '../../platform/outbox/outbox-writer';
import { isCanonicalUuid } from '../../platform/shared/identifiers';
import { assertPinInArea, ServiceAreaRepository } from '../../merchants/shop/service-area-repository';
import { ShopRepository } from '../../merchants/shop/shop-repository';
import { ShopActivation } from '../../merchants/shop-setup/shop-activation';
import { TransactionContext } from '../../platform/transaction/transaction-context';
import {
  ONBOARDING_AUDIT_ACTIONS,
  ONBOARDING_SCOPE_TYPE,
  SHOP_COMPLETE_OPERATION_ID,
  SHOP_ONBOARDED_EVENT_SCHEMA_VERSION,
  SHOP_ONBOARDED_EVENT_TYPE,
  SHOP_PROFILE_SAVE_OPERATION_ID,
  SHOP_RESOURCE_TYPE,
} from './onboarding-constants';
import { ShopCompleteInput, ShopProfileInput } from './shop-onboarding-validation';

export interface OnboardingOutcome {
  readonly status: number;
  readonly payload: unknown;
  readonly replayed: boolean;
}

@Injectable()
export class ShopOnboardingService {
  constructor(
    private readonly executor: IdempotencyExecutor,
    private readonly sessionAuth: SessionAuthorizationParticipant,
    private readonly roleGrants: RoleGrantParticipant,
    private readonly shops: ShopRepository,
    private readonly serviceAreas: ServiceAreaRepository,
    private readonly audit: AuditWriter,
    private readonly outbox: OutboxWriter,
    private readonly activation: ShopActivation,
  ) {}

  async saveProfile(
    actor: SessionActor,
    input: ShopProfileInput,
    idempotencyKey: string | readonly string[] | undefined,
    requestId: string,
  ): Promise<OnboardingOutcome> {
    const userId = actor.userId;
    const outcome = await this.executor.execute(
      {
        scopeType: ONBOARDING_SCOPE_TYPE,
        scopeId: userId,
        operationId: SHOP_PROFILE_SAVE_OPERATION_ID,
        idempotencyKey,
        logicalRequest: {
          name: input.name,
          contact_phone: input.contactPhoneNormalized,
          zalo: input.zalo,
          facebook: input.facebook,
          address_text: input.addressText,
          pickup_lat: input.pickupLat,
          pickup_lng: input.pickupLng,
          service_area_id: input.serviceAreaId,
          expected_version: input.expectedVersion,
          ...(input.logo === undefined ? {} : { logo: shopLogoFingerprint(input.logo) }),
        },
        replay: { kind: 'sensitive', authorize: (context, guard) => this.#authorizeReplay(context, guard, actor) },
      },
      (context) => this.#save(context, actor, input, requestId),
    );
    return { status: outcome.status, payload: outcome.payload, replayed: outcome.replayed };
  }

  async complete(
    actor: SessionActor,
    input: ShopCompleteInput,
    idempotencyKey: string | readonly string[] | undefined,
    requestId: string,
  ): Promise<OnboardingOutcome> {
    const userId = actor.userId;
    const outcome = await this.executor.execute(
      {
        scopeType: ONBOARDING_SCOPE_TYPE,
        scopeId: userId,
        operationId: SHOP_COMPLETE_OPERATION_ID,
        idempotencyKey,
        logicalRequest: { expected_version: input.expectedVersion },
        replay: { kind: 'sensitive', authorize: (context, guard) => this.#authorizeReplay(context, guard, actor) },
      },
      (context) => this.#complete(context, actor, input, requestId),
    );
    return { status: outcome.status, payload: outcome.payload, replayed: outcome.replayed };
  }

  async #save(context: TransactionContext, actor: SessionActor, input: ShopProfileInput, requestId: string) {
    const userId = actor.userId;
    await this.sessionAuth.lockAuthorizedActor(context, actor);
    const existing = await this.shops.lockOwnedShop(context, userId);
    if (existing === undefined) {
      await this.sessionAuth.assertNewWorkAllowed(context, userId);
    }

    if (input.expectedVersion === null && existing !== undefined) {
      throw new AppError('SHOP_ONBOARDING_EXISTS');
    }
    if (input.expectedVersion !== null) {
      if (existing === undefined) {
        throw new AppError('VERSION_CONFLICT');
      }
      if (existing.status !== 'INCOMPLETE') {
        throw new AppError('SHOP_ONBOARDING_EXISTS');
      }
      if (existing.version !== input.expectedVersion) {
        throw new AppError('VERSION_CONFLICT');
      }
    }

    if (input.serviceAreaId !== null) {
      const area = await this.serviceAreas.lockShared(context, input.serviceAreaId);
      if (area === undefined || area.status !== 'ACTIVE') {
        throw new AppError('INVALID_SERVICE_AREA');
      }
      assertPinInArea(area, input.pickupLat, input.pickupLng);
    }

    let shopId: string;
    let version: number;
    let created: boolean;
    if (existing === undefined) {
      shopId = randomUUID();
      version = 1;
      created = true;
      await this.shops.insertDraft(context, shopId, input);
      if (!(await this.shops.insertOwnerMembership(context, shopId, userId))) {
        throw new AppError('SHOP_ONBOARDING_EXISTS');
      }
    } else {
      shopId = existing.shopId;
      created = false;
      version = await this.shops.updateDraft(context, shopId, existing.version, input);
    }

    if (input.logo !== undefined) await this.shops.saveLogo(context, shopId, input.logo);

    await this.audit.append(context, {
      requestId,
      actorType: 'USER',
      actorId: userId,
      action: ONBOARDING_AUDIT_ACTIONS.shopProfileSave,
      resourceType: SHOP_RESOURCE_TYPE,
      resourceId: shopId,
      resourceVersion: version,
      outcome: 'SUCCESS',
      metadata: { created },
    });

    return {
      status: created ? 201 : 200,
      replayGuard: { user_id: userId },
      payload: { shop_id: shopId, status: 'INCOMPLETE', version, role_granted: false },
    };
  }

  async #complete(context: TransactionContext, actor: SessionActor, input: ShopCompleteInput, requestId: string) {
    const userId = actor.userId;
    await this.sessionAuth.lockAuthorizedActor(context, actor);
    const shop = await this.shops.lockOwnedShop(context, userId);
    if (shop === undefined) {
      throw new AppError('SHOP_PROFILE_INCOMPLETE');
    }
    if (shop.status !== 'INCOMPLETE') {
      throw new AppError('SHOP_ONBOARDING_EXISTS');
    }
    if (shop.version !== input.expectedVersion) {
      throw new AppError('VERSION_CONFLICT');
    }
    if (shop.pickupLat === null || shop.pickupLng === null || shop.serviceAreaId === null) {
      throw new AppError('SHOP_PROFILE_INCOMPLETE');
    }
    const version = await this.#finishProfile(context, userId, { shopId: shop.shopId, version: shop.version, serviceAreaId: shop.serviceAreaId, pickupLat: shop.pickupLat, pickupLng: shop.pickupLng }, requestId);

    return {
      status: 200,
      replayGuard: { user_id: userId },
      payload: {
        shop_id: shop.shopId,
        status: 'ACTIVE',
        accepting_orders: false,
        role_granted: true,
        version,
      },
    };
  }

  async #finishProfile(context: TransactionContext, userId: string, shop: { readonly shopId: string; readonly version: number; readonly serviceAreaId: string; readonly pickupLat: number | null; readonly pickupLng: number | null }, requestId: string): Promise<number> {
    const area = await this.serviceAreas.lockShared(context, shop.serviceAreaId);
    if (area === undefined || area.status !== 'ACTIVE') {
      throw new AppError('INVALID_SERVICE_AREA');
    }
    assertPinInArea(area, shop.pickupLat, shop.pickupLng);
    const version = await this.shops.activate(context, shop.shopId, shop.version);
    await this.roleGrants.grant(context, userId, 'SHOP');
    await this.audit.append(context, {
      requestId,
      actorType: 'USER',
      actorId: userId,
      action: ONBOARDING_AUDIT_ACTIONS.shopComplete,
      resourceType: SHOP_RESOURCE_TYPE,
      resourceId: shop.shopId,
      resourceVersion: version,
      outcome: 'SUCCESS',
      metadata: { role: 'SHOP' },
    });
    await this.outbox.append(context, {
      eventType: SHOP_ONBOARDED_EVENT_TYPE,
      eventSchemaVersion: SHOP_ONBOARDED_EVENT_SCHEMA_VERSION,
      resourceType: SHOP_RESOURCE_TYPE,
      resourceId: shop.shopId,
      resourceVersion: version,
      payload: { shop_id: shop.shopId, user_id: userId },
    });

    await this.activation.reconcile(context, shop.shopId, requestId, 'profile_completed');
    return version;
  }

  async #authorizeReplay(context: TransactionContext, guard: JsonObject, actor: SessionActor): Promise<true> {
    const guarded = guard.user_id;
    if (!isCanonicalUuid(guarded) || guarded !== actor.userId) {
      throw new TechnicalError('internal', 'Invalid replay guard');
    }
    await this.sessionAuth.lockAuthorizedActor(context, actor);
    return true;
  }
}
