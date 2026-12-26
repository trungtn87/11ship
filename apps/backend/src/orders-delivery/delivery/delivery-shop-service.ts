import { createHash, randomUUID } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import { AuthPrincipal } from '../../accounts/auth/auth-principal';
import { AppError, TechnicalError } from '../../platform/common/app-errors';
import { IdempotencyExecutor, IdempotentOutcome, JsonObject } from '../../platform/idempotency/idempotency-executor';
import { freshClockMs } from '../../platform/idempotency/idempotency-repository';
import { DriverRepository } from '../driver/driver-repository';
import { isCanonicalUuid } from '../../platform/shared/identifiers';
import { requireActiveShop } from '../../merchants/shop/shop-guards';
import { answerIsWaiting, CUSTOMER_PROPOSED_FEE_NOTE, offeredFeeVnd, revisionIsPending } from '../shipping-policy/shipping-fee-agreement';
import { AgreementOutcome, ShippingFeeAgreementService } from '../shipping-policy/shipping-fee-agreement-service';
import { TransactionContext } from '../../platform/transaction/transaction-context';
import { TransactionManager } from '../../platform/transaction/transaction-manager';
import { CommissionHoldService } from '../../finance/wallet/commission-hold-service';
import { DELIVERY_SCOPE_TYPE, OPERATIONS } from './delivery-constants';
import { DeliveryActors, ShopCaller } from './delivery-actors';
import { ORDER_DELIVERY_PORT, OrderDeliveryPort } from './delivery-order-port';
import { AuditWriter } from '../../platform/audit/audit-writer';
import { DELIVERY_RESOURCE } from './delivery-constants';
import { issueShareToken, trackingUrlFor } from './delivery-share-link';
import { DeliveryCancel } from './delivery-cancel';
import { FeeAnswerExpiry } from './fee-answer-expiry';
import { DeliveryHandback, FEE_NOT_AGREED_REASON } from './delivery-handback';
import { DeliveryRecorder } from './delivery-recorder';
import { DeliveryRepository, DeliveryRow, NewDelivery } from './delivery-repository';
import { creatorMayCancelAfterPickup, dropoffAreaOf, mayRecall, newDeliveryCode } from './delivery-rules';
import { CustodyInput, FeeAnswerInput, ReasonInput, ShopListQuery } from './delivery-validation';
import { DeliveryViews, feeDeciderOf } from './delivery-views';
import { M14RouteClient, RouteLeg } from './m14-route-client';

interface Pickup {
  readonly lat: number;
  readonly lng: number;
}

export interface OrderCallSpec {
  readonly orderId: string;
  readonly previousDeliveryId: string | null;
  readonly recipientName: string;
  readonly recipientPhone: string;
  readonly addressText: string;
  readonly lat: number | null;
  readonly lng: number | null;
  readonly goodsDescription: string;
  readonly goodsValueVnd: number;
  readonly paidVnd: number;
  readonly feePayer: 'CUSTOMER' | 'SHOP';
  readonly note: string | null;
  readonly dropoffNote: string | null;
  readonly agreedFee: { reasonCode: import('../shipping-policy/shipping-fee-agreement').AgreementReason; reasonNote: string | null; amountVnd: number; customerProposed?: boolean } | null;
  readonly route: RouteLeg | undefined;
  readonly routeFrom: Pickup | undefined;
  readonly estimatedDistanceM?: number | null;
  readonly routeSnapshotId?: string | null;
  readonly requestId: string;
}

@Injectable()
export class DeliveryShopService {
  constructor(
    private readonly transactions: TransactionManager,
    private readonly executor: IdempotencyExecutor,
    private readonly actors: DeliveryActors,
    private readonly deliveries: DeliveryRepository,
    private readonly drivers: DriverRepository,
    private readonly views: DeliveryViews,
    private readonly recorder: DeliveryRecorder,
    private readonly agreements: ShippingFeeAgreementService,
    private readonly commission: CommissionHoldService,
    private readonly cancelling: DeliveryCancel,
    private readonly handback: DeliveryHandback,
    private readonly feeAnswers: FeeAnswerExpiry,
    private readonly routes: M14RouteClient,
    @Inject(ORDER_DELIVERY_PORT) private readonly orders: OrderDeliveryPort,
    private readonly audit: AuditWriter,
  ) {}

  async list(principal: AuthPrincipal, query: ShopListQuery): Promise<JsonObject> {
    return this.transactions.withTransaction(async (context) => {
      const { shop } = await this.actors.shopReader(context, principal);
      const nowMs = await freshClockMs(context);
      const rows = await this.deliveries.listForShop(context, shop.shopId, query.scope, query.q, query.limit, { filter: query.filter, fromMs: query.fromMs, toMs: query.toMs, offset: query.offset });
      return { deliveries: await Promise.all(rows.map((row) => this.views.forShop(context, row, nowMs, false))) };
    });
  }

  async read(principal: AuthPrincipal, deliveryId: string): Promise<JsonObject> {
    return this.transactions.withTransaction(async (context) => {
      const { shop } = await this.actors.shopReader(context, principal);
      const delivery = await this.deliveries.findOfShop(context, deliveryId, shop.shopId);
      if (delivery === undefined) {
        throw new AppError('DELIVERY_NOT_FOUND');
      }
      return this.views.forShop(context, delivery, await freshClockMs(context), true);
    });
  }

  async feeBands(principal: AuthPrincipal): Promise<JsonObject> {
    return this.transactions.withTransaction(async (context) => {
      await this.actors.shopReader(context, principal);
      const found = await this.agreements.bands(context);
      return { bands: found === null ? [] : found.bands.map((band) => ({ index: band.index, from_m: band.fromM, to_m: band.toM, fee_vnd: band.feeVnd })) };
    });
  }

  createForOrder(context: TransactionContext, caller: ShopCaller, spec: OrderCallSpec): Promise<DeliveryRow> {
    return this.#createDelivery(context, caller, { ...spec, source: 'ORDER', feeBand: null });
  }

  async recall(principal: AuthPrincipal, deliveryId: string, key: string | readonly string[] | undefined, requestId: string): Promise<IdempotentOutcome> {
    const destination = await this.transactions.withTransaction(async (context) => {
      const { shop } = await this.actors.shopReader(context, principal);
      const delivery = await this.deliveries.findOfShop(context, deliveryId, shop.shopId);
      if (delivery === undefined) throw new AppError('DELIVERY_NOT_FOUND');
      if (delivery.orderId === null) throw new AppError('DELIVERY_DIRECT_CREATE_DISABLED');
      return this.orders.findRecallDestination(context, delivery.orderId, shop.shopId);
    });
    const measured = destination?.routeSnapshotId === null
      ? await this.routeFor(principal, destination.addressLat, destination.addressLng)
      : undefined;
    return this.executor.execute(
      { scopeType: DELIVERY_SCOPE_TYPE, scopeId: principal.userId, operationId: OPERATIONS.recall, idempotencyKey: key, logicalRequest: { delivery_id: deliveryId }, replay: this.#replay(principal) },
      async (context) => {
        const caller = await this.actors.shopWriter(context, principal);
        await this.actors.assertNewWorkAllowed(context, caller.actor.userId);
        const previous = await this.deliveries.lockById(context, deliveryId);
        if (previous === undefined || previous.shopId !== caller.shop.shopId) {
          throw new AppError('DELIVERY_NOT_FOUND');
        }
        if (previous.orderId === null) throw new AppError('DELIVERY_DIRECT_CREATE_DISABLED');
        const order = await this.orders.lockForRecall(context, previous.orderId, caller.shop.shopId);
        const route = destination?.addressLat === order.addressLat && destination.addressLng === order.addressLng ? measured : undefined;
        const incident = await this.deliveries.findIncident(context, deliveryId);
        if (!mayRecall(previous.state, incident?.status === 'OPEN')) {
          throw new AppError(incident?.status === 'OPEN' ? 'RECALL_BLOCKED_GOODS_OUT' : 'DELIVERY_STATE_CONFLICT');
        }
        const agreement = await this.agreements.readByDelivery(context, previous.deliveryId);
        const bands = previous.feeMode === 'STANDARD' && order.feeEstimateDistanceM === null && order.feeEstimateVnd !== null
          ? await this.agreements.bands(context) : null;
        const sameBand = bands?.bands.find((band) => band.feeVnd === order.feeEstimateVnd);
        const created = await this.#createDelivery(context, caller, {
          source: 'ORDER',
          orderId: previous.orderId,
          previousDeliveryId: previous.deliveryId,
          recipientName: order.recipientName,
          recipientPhone: order.recipientPhone,
          addressText: order.addressText,
          lat: order.addressLat,
          lng: order.addressLng,
          goodsDescription: previous.goodsDescription,
          goodsValueVnd: order.itemsTotalVnd,
          paidVnd: order.paidVnd,
          feePayer: previous.feePayer === 'SHOP' ? 'SHOP' : 'CUSTOMER',
          note: previous.note,
          dropoffNote: order.deliveryNote,
          agreedFee:
            agreement !== undefined && agreement.feeMode === 'AGREED' && agreement.reasonCode !== null && agreement.proposedFeeVnd !== null
              ? { reasonCode: agreement.reasonCode, reasonNote: agreement.reasonNote, amountVnd: agreement.reasonNote === CUSTOMER_PROPOSED_FEE_NOTE && order.feeEstimateVnd !== null ? order.feeEstimateVnd : agreement.proposedFeeVnd, customerProposed: agreement.reasonNote === CUSTOMER_PROPOSED_FEE_NOTE }
              : null,
          feeBand: sameBand?.index ?? null,
          estimatedDistanceM: order.feeEstimateDistanceM,
          routeSnapshotId: order.routeSnapshotId,
          route: route?.leg,
          routeFrom: route?.from,
          requestId,
        });
        return { status: 201, replayGuard: { user_id: caller.actor.userId }, payload: await this.views.forShop(context, created, await freshClockMs(context), true) };
      },
    );
  }

  async routeFor(principal: AuthPrincipal, lat: number | null, lng: number | null): Promise<{ leg: RouteLeg; from: Pickup } | undefined> {
    const result = await this.routeForQuote(principal, lat, lng);
    return result.route;
  }

  async routeForQuote(principal: AuthPrincipal, lat: number | null, lng: number | null): Promise<{ route?: { leg: RouteLeg; from: Pickup }; reason?: 'PICKUP_PIN_MISSING' | 'DROPOFF_PIN_MISSING' | 'ROUTE_UNAVAILABLE' | 'ROUTE_TIMEOUT' }> {
    if (lat === null || lng === null) {
      return { reason: 'DROPOFF_PIN_MISSING' };
    }
    const shop = await this.transactions.withTransaction((context) => this.actors.shopReader(context, principal));
    if (shop.shop.pickupLat === null || shop.shop.pickupLng === null) {
      return { reason: 'PICKUP_PIN_MISSING' };
    }
    const from = { lat: shop.shop.pickupLat, lng: shop.shop.pickupLng };
    const result = await this.routes.routeResult(from, { lat, lng });
    return result.status === 'ROUTE' ? { route: { leg: result.leg, from } } : { reason: result.reason === 'ROUTE_TIMEOUT' ? 'ROUTE_TIMEOUT' : 'ROUTE_UNAVAILABLE' };
  }

  async #createDelivery(
    context: TransactionContext,
    caller: ShopCaller,
    spec: {
      source: 'DIRECT' | 'ORDER';
      orderId: string | null;
      previousDeliveryId: string | null;
      recipientName: string;
      recipientPhone: string;
      addressText: string;
      lat: number | null;
      lng: number | null;
      goodsDescription: string;
      goodsValueVnd: number;
      paidVnd: number;
      feePayer: 'CUSTOMER' | 'SHOP';
      note: string | null;
      dropoffNote?: string | null;
      agreedFee: { reasonCode: import('../shipping-policy/shipping-fee-agreement').AgreementReason; reasonNote: string | null; amountVnd: number; customerProposed?: boolean } | null;
      feeBand: number | null;
      estimatedDistanceM?: number | null;
      routeSnapshotId?: string | null;
      route: RouteLeg | undefined;
      routeFrom: Pickup | undefined;
      requestId: string;
    },
  ): Promise<DeliveryRow> {
    const shop = caller.shop;
    requireActiveShop(shop);
    if (shop.pickupLat === null || shop.pickupLng === null) {
      throw new AppError('SHOP_PROFILE_INCOMPLETE');
    }
    const snapshotDistanceM = spec.routeSnapshotId ? (spec.estimatedDistanceM ?? null) : null;
    const route = !spec.routeSnapshotId && spec.route !== undefined && spec.routeFrom !== undefined && spec.routeFrom.lat === shop.pickupLat && spec.routeFrom.lng === shop.pickupLng ? spec.route : undefined;
    let distanceM = snapshotDistanceM ?? route?.distanceM ?? null;
    if (distanceM === null && spec.agreedFee === null) {
      if (spec.feeBand !== null) {
        const band = (await this.agreements.bands(context))?.bands[spec.feeBand];
        if (band === undefined) {
          throw new AppError('DELIVERY_INPUT_INVALID');
        }
        distanceM = band.fromM;
      } else {
        distanceM = spec.estimatedDistanceM ?? null;
      }
    }
    if (distanceM === null && spec.agreedFee === null) {
      throw new AppError('FEE_REQUIRED');
    }
    if (spec.agreedFee === null) {
      const quote = await this.agreements.estimate(context, distanceM);
      if (quote.status !== 'PRICED') {
        throw new AppError(quote.reason === 'POLICY_NOT_CONFIGURED' ? 'POLICY_NOT_CONFIGURED' : quote.reason === 'OUT_OF_PRICE_RANGE' ? 'OUT_OF_PRICE_RANGE' : 'ROUTE_UNAVAILABLE');
      }
    }
    const feeMode = spec.agreedFee !== null ? 'AGREED' : 'STANDARD';
    const deliveryId = randomUUID();
    const base: NewDelivery = {
      deliveryId,
      code: newDeliveryCode(),
      source: spec.source,
      orderId: spec.orderId,
      previousDeliveryId: spec.previousDeliveryId,
      shopId: shop.shopId,
      requestedBy: caller.actor.userId,
      shopName: shop.name,
      shopPhone: shop.contactPhoneNormalized,
      pickupAddressText: shop.addressText,
      pickupLat: shop.pickupLat,
      pickupLng: shop.pickupLng,
      recipientName: spec.recipientName,
      recipientPhone: spec.recipientPhone,
      dropoffAddressText: spec.addressText,
      dropoffAreaText: dropoffAreaOf(spec.addressText),
      dropoffLat: spec.lat,
      dropoffLng: spec.lng,
      goodsDescription: spec.goodsDescription,
      goodsValueVnd: spec.goodsValueVnd,
      paidVnd: spec.paidVnd,
      codVnd: 0,
      note: spec.note,
      dropoffNote: spec.dropoffNote ?? null,
      feeMode,
      feePayer: spec.feePayer,
      feeVnd: null,
      routeDistanceM: snapshotDistanceM ?? route?.distanceM ?? (spec.agreedFee === null && spec.feeBand === null ? (spec.estimatedDistanceM ?? null) : null),
      routeSnapshotId: spec.routeSnapshotId ?? null,
    };
    let inserted = false;
    for (let attempt = 0; attempt < 6 && !inserted; attempt += 1) {
      inserted = await this.deliveries.insert(context, attempt === 0 ? base : { ...base, code: newDeliveryCode() });
    }
    if (!inserted) {
      throw new TechnicalError('internal', 'Could not allocate a delivery code');
    }
    let delivery = await this.#reread(context, deliveryId);
    const nowMs = await freshClockMs(context);
    const common = { deliveryId, payer: spec.feePayer, distanceM, createdBy: caller.actor.userId, expiresAtMs: delivery.searchExpiresAtMs, requestId: randomUUID(), nowMs };
    if (spec.agreedFee !== null) {
      const outcome = await this.agreements.createAgreed(context, { ...common, reasonCode: spec.agreedFee.reasonCode, reasonNote: spec.agreedFee.reasonNote, proposedFeeVnd: spec.agreedFee.amountVnd, customerProposed: spec.agreedFee.customerProposed === true });
      if (outcome.kind !== 'ok' && outcome.kind !== 'replayed') {
        throw new AppError('DELIVERY_INPUT_INVALID');
      }
    } else if (feeMode === 'STANDARD') {
      const outcome = await this.agreements.createStandard(context, common);
      const fee = feeOf(outcome);
      if (fee !== undefined) {
        delivery = await this.#update(context, delivery, { feeVnd: fee });
      }
    }
    await this.recorder.record(context, {
      delivery,
      type: spec.previousDeliveryId === null ? 'created' : 'recalled',
      actorType: 'SHOP',
      actorId: caller.actor.userId,
      note: spec.previousDeliveryId === null ? null : `Gọi lại từ ${spec.previousDeliveryId}`,
      operation: spec.previousDeliveryId === null ? OPERATIONS.create : OPERATIONS.recall,
      requestId: spec.requestId,
      metadata: { fee_mode: feeMode, source: spec.source },
    });
    return delivery;
  }

  async cancel(principal: AuthPrincipal, deliveryId: string, input: ReasonInput, key: string | readonly string[] | undefined, requestId: string): Promise<IdempotentOutcome> {
    return this.executor.execute(
      {
        scopeType: DELIVERY_SCOPE_TYPE,
        scopeId: principal.userId,
        operationId: OPERATIONS.cancel,
        idempotencyKey: key,
        logicalRequest: { delivery_id: deliveryId, reason: input.reason, expected_version: input.expectedVersion },
        replay: this.#replay(principal),
      },
      async (context) => {
        const caller = await this.actors.shopWriter(context, principal);
        const delivery = await this.lockForShop(context, caller, deliveryId);
        if (delivery.version !== input.expectedVersion) {
          throw new AppError('VERSION_CONFLICT');
        }
        let after: DeliveryRow;
        if (delivery.state === 'delivering' || delivery.state === 'picked_up') {
          if (!creatorMayCancelAfterPickup(delivery.state, delivery.source, 'SHOP')) {
            throw new AppError('AFTER_PICKUP_NO_CANCEL');
          }
          after = await this.cancelling.cancelAfterPickup(context, { type: 'SHOP', userId: caller.actor.userId }, delivery, input.reason, requestId);
        } else {
          after = await this.cancelling.cancel(context, { type: 'SHOP', userId: caller.actor.userId }, delivery, input.reason, requestId, false);
        }
        return { status: 200, replayGuard: { user_id: caller.actor.userId }, payload: await this.views.forShop(context, after, await freshClockMs(context), true) };
      },
    );
  }

  counterAccept(principal: AuthPrincipal, deliveryId: string, input: FeeAnswerInput, key: string | readonly string[] | undefined, requestId: string): Promise<IdempotentOutcome> {
    return this.#feeCommand(principal, deliveryId, input, key, requestId, OPERATIONS.counterAccept, { type: 'SHOP_ACCEPT_COUNTER' }, 'fee_counter_accepted');
  }

  counterReject(principal: AuthPrincipal, deliveryId: string, input: FeeAnswerInput, key: string | readonly string[] | undefined, requestId: string): Promise<IdempotentOutcome> {
    return this.#feeCommand(principal, deliveryId, input, key, requestId, OPERATIONS.counterReject, { type: 'SHOP_REJECT_COUNTER' }, 'fee_counter_rejected');
  }

  customerConfirm(principal: AuthPrincipal, deliveryId: string, input: FeeAnswerInput, key: string | readonly string[] | undefined, requestId: string): Promise<IdempotentOutcome> {
    return this.#feeCommand(principal, deliveryId, input, key, requestId, OPERATIONS.customerConfirm, { type: 'CUSTOMER_CONFIRM', approve: true }, 'fee_customer_confirmed');
  }

  async #feeCommand(
    principal: AuthPrincipal,
    deliveryId: string,
    input: FeeAnswerInput,
    key: string | readonly string[] | undefined,
    requestId: string,
    operation: string,
    action: import('../shipping-policy/shipping-fee-agreement').AgreementAction,
    change: string,
  ): Promise<IdempotentOutcome> {
    await this.feeAnswers.expireIfDue(deliveryId);
    return this.feeAnswers.saveExpiryIfRefused(() => this.#feeCommandRun(principal, deliveryId, input, key, requestId, operation, action, change), () => this.feeAnswers.expireIfDue(deliveryId));
  }

  async #feeCommandRun(
    principal: AuthPrincipal,
    deliveryId: string,
    input: FeeAnswerInput,
    key: string | readonly string[] | undefined,
    requestId: string,
    operation: string,
    action: import('../shipping-policy/shipping-fee-agreement').AgreementAction,
    change: string,
  ): Promise<IdempotentOutcome> {
    return this.executor.execute(
      { scopeType: DELIVERY_SCOPE_TYPE, scopeId: principal.userId, operationId: operation, idempotencyKey: key, logicalRequest: { delivery_id: deliveryId, expected_version: input.expectedVersion, ...(input.expectedFeeVnd === undefined ? {} : { expected_fee_vnd: input.expectedFeeVnd }) }, replay: this.#replay(principal) },
      async (context) => {
        const caller = await this.actors.shopWriter(context, principal);
        const delivery = await this.lockForShop(context, caller, deliveryId);
        if (delivery.state !== 'waiting_driver' && delivery.state !== 'accepted' && delivery.state !== 'location_confirmed') {
          throw new AppError('DELIVERY_STATE_CONFLICT');
        }
        if (feeDeciderOf(delivery) === 'CUSTOMER') {
          throw new AppError('DELIVERY_STATE_CONFLICT');
        }
        const agreement = await this.agreements.readByDelivery(context, deliveryId);
        if (agreement === undefined) {
          throw new AppError('DELIVERY_STATE_CONFLICT');
        }
        if (!answerIsWaiting(agreement) && (await this.agreements.answerWasDropped(context, agreement.agreementId))) {
          throw new AppError('FEE_ANSWER_EXPIRED');
        }
        if (delivery.version !== input.expectedVersion || (input.expectedFeeVnd !== undefined && offeredFeeVnd(agreement) !== input.expectedFeeVnd)) {
          throw new AppError('VERSION_CONFLICT');
        }
        const onBehalf = 'SHOP_ON_BEHALF_OF_CUSTOMER';
        const revisionOpen = revisionIsPending(agreement);
        const revisionBy = revisionOpen ? agreement.revisionBy : null;
        const forCustomer = action.type === 'CUSTOMER_CONFIRM' || (revisionOpen && delivery.feePayer === 'CUSTOMER' && (action.type === 'SHOP_ACCEPT_COUNTER' || action.type === 'SHOP_REJECT_COUNTER'));
        let confirmedForCustomer = forCustomer;
        const nowMs = await freshClockMs(context);
        let outcome = await this.agreements.act(context, {
          agreementId: agreement.agreementId,
          expectedVersion: agreement.version,
          requestId: randomUUID(),
          nowMs,
          action,
          actorUserId: caller.actor.userId,
          ...(forCustomer ? { eventNote: onBehalf, answeredBy: 'SHOP' as const, onBehalfOf: 'CUSTOMER' as const } : {}),
        });
        if (outcome.kind === 'ok' && action.type === 'SHOP_ACCEPT_COUNTER' && outcome.agreement.status === 'AWAITING_CUSTOMER' && delivery.feePayer === 'CUSTOMER') {
          outcome = await this.agreements.act(context, {
            agreementId: agreement.agreementId,
            expectedVersion: outcome.agreement.version,
            requestId: randomUUID(),
            nowMs: await freshClockMs(context),
            action: { type: 'CUSTOMER_CONFIRM', approve: true },
            actorUserId: caller.actor.userId,
            eventNote: onBehalf,
            answeredBy: 'SHOP',
            onBehalfOf: 'CUSTOMER',
          });
          confirmedForCustomer = true;
        }
        if (outcome.kind === 'conflict') {
          throw new AppError('VERSION_CONFLICT');
        }
        if (outcome.kind === 'answer_expired') {
          throw new AppError('FEE_ANSWER_EXPIRED');
        }
        if (outcome.kind !== 'ok' && outcome.kind !== 'replayed') {
          throw new AppError('DELIVERY_STATE_CONFLICT');
        }
        const finalFee = outcome.agreement.finalFeeVnd;
        let after = await this.#update(context, delivery, finalFee !== null && finalFee !== delivery.feeVnd ? { feeVnd: finalFee } : {});
        let turnEnded = false;
        if (action.type === 'SHOP_REJECT_COUNTER' && revisionBy !== null) {
          const ended = await this.handback.endProposerTurn(context, after, revisionBy, { status: 'CANCELLED_BY_SYSTEM', actor: 'SYSTEM', reason: FEE_NOT_AGREED_REASON, stoppedReason: 'Hết thời gian tìm shipper', nowMs });
          if (ended !== undefined) {
            after = ended.delivery;
            turnEnded = true;
          }
        }
        await this.recorder.record(context, {
          delivery: after,
          type: turnEnded ? `${change}_released` : change,
          actorType: 'SHOP',
          actorId: caller.actor.userId,
          driverId: revisionBy,
          operation,
          requestId,
          metadata: { agreement_status: outcome.agreement.status, fee_payer: delivery.feePayer, turn_ended: turnEnded, ...(confirmedForCustomer ? { on_behalf_of: 'CUSTOMER' } : {}) },
        });
        return { status: 200, replayGuard: { user_id: caller.actor.userId }, payload: await this.views.forShop(context, after, await freshClockMs(context), true) };
      },
    );
  }

  async resolveCustody(principal: AuthPrincipal, deliveryId: string, input: CustodyInput, key: string | readonly string[] | undefined, requestId: string): Promise<IdempotentOutcome> {
    return this.executor.execute(
      {
        scopeType: DELIVERY_SCOPE_TYPE,
        scopeId: principal.userId,
        operationId: OPERATIONS.custody,
        idempotencyKey: key,
        logicalRequest: { delivery_id: deliveryId, resolution: input.resolution, note: input.note },
        replay: this.#replay(principal),
      },
      async (context) => {
        const caller = await this.actors.shopWriter(context, principal);
        const delivery = await this.lockForShop(context, caller, deliveryId);
        const incident = await this.deliveries.lockIncident(context, deliveryId);
        if ((delivery.state !== 'failed' && delivery.state !== 'cancelled_by_merchant') || incident === undefined || incident.status !== 'OPEN') {
          throw new AppError('DELIVERY_STATE_CONFLICT');
        }
        const custody = input.resolution === 'GOODS_RETURNED' ? 'SHOP' : 'HANDLED';
        if (!(await this.deliveries.closeIncident(context, incident.incidentId, incident.version, custody, caller.actor.userId, input.note))) {
          throw new AppError('VERSION_CONFLICT');
        }
        const after = await this.#update(context, delivery, {});
        await this.recorder.record(context, {
          delivery: after,
          type: input.resolution === 'GOODS_RETURNED' ? 'goods_returned' : 'goods_handled',
          actorType: 'SHOP',
          actorId: caller.actor.userId,
          assignmentId: incident.assignmentId,
          driverId: incident.driverId,
          note: input.note,
          operation: OPERATIONS.custody,
          requestId,
          metadata: { custody },
        });
        return { status: 200, replayGuard: { user_id: caller.actor.userId }, payload: await this.views.forShop(context, after, await freshClockMs(context), true) };
      },
    );
  }

  async createTrackingLink(principal: AuthPrincipal, deliveryId: string, key: string | readonly string[] | undefined, baseUrl: string, requestId: string): Promise<IdempotentOutcome> {
    return this.executor.execute(
      {
        scopeType: DELIVERY_SCOPE_TYPE,
        scopeId: principal.userId,
        operationId: OPERATIONS.shopTrackingLink,
        idempotencyKey: key,
        logicalRequest: { delivery_id: deliveryId },
        replay: this.#replay(principal),
      },
      async (context) => {
        const caller = await this.actors.shopWriter(context, principal);
        const delivery = await this.lockForShop(context, caller, deliveryId);
        if (['completed', 'failed', 'cancelled_by_merchant', 'cancelled_by_system', 'search_stopped'].includes(delivery.state)) {
          throw new AppError('DELIVERY_STATE_CONFLICT');
        }
        const existing = await this.deliveries.findTrackingLinkByDeliveryId(context, deliveryId);
        if (existing !== undefined) {
          await this.deliveries.updateTrackingLink(context, existing.trackingId, { revoked: true });
        }
        const token = issueShareToken();
        const trackingId = randomUUID();
        await this.deliveries.insertTrackingLink(context, { trackingId, deliveryId, tokenHash: createHash('sha256').update(token).digest('hex'), shareLocation: false });
        await this.audit.append(context, {
          requestId,
          actorType: 'USER',
          actorId: caller.actor.userId,
          action: 'delivery.shop_tracking_link.create.v1',
          resourceType: DELIVERY_RESOURCE,
          resourceId: deliveryId,
          resourceVersion: delivery.version,
          outcome: 'SUCCESS',
          metadata: { tracking_id: trackingId, replaced_previous: existing !== undefined },
        });
        return { status: 201, replayGuard: { user_id: caller.actor.userId }, payload: { tracking_id: trackingId, token, tracking_url: trackingUrlFor(baseUrl, token), share_location: false } };
      },
    );
  }

  async revokeTrackingLink(principal: AuthPrincipal, deliveryId: string, requestId: string): Promise<JsonObject> {
    return this.transactions.withTransaction(async (context) => {
      const caller = await this.actors.shopWriter(context, principal);
      const delivery = await this.lockForShop(context, caller, deliveryId);
      const link = await this.deliveries.findTrackingLinkByDeliveryId(context, deliveryId);
      if (link !== undefined) {
        await this.deliveries.updateTrackingLink(context, link.trackingId, { revoked: true });
        await this.audit.append(context, {
          requestId,
          actorType: 'USER',
          actorId: caller.actor.userId,
          action: 'delivery.shop_tracking_link.revoke.v1',
          resourceType: DELIVERY_RESOURCE,
          resourceId: deliveryId,
          resourceVersion: delivery.version,
          outcome: 'SUCCESS',
          metadata: { tracking_id: link.trackingId },
        });
      }
      return { revoked: true };
    });
  }

  async lockForShop(context: TransactionContext, caller: ShopCaller, deliveryId: string): Promise<DeliveryRow> {
    const peek = await this.deliveries.findOfShop(context, deliveryId, caller.shop.shopId);
    if (peek === undefined) {
      throw new AppError('DELIVERY_NOT_FOUND');
    }
    const peeked = await this.deliveries.findActiveAssignment(context, deliveryId);
    if (peeked !== undefined) {
      await this.drivers.lockById(context, peeked.driverId);
    }
    const delivery = await this.deliveries.lockById(context, deliveryId);
    if (delivery === undefined || delivery.shopId !== caller.shop.shopId) {
      throw new AppError('DELIVERY_NOT_FOUND');
    }
    const current = await this.deliveries.findActiveAssignment(context, deliveryId);
    if (current?.driverId !== peeked?.driverId) {
      throw new AppError('DELIVERY_STATE_CONFLICT');
    }
    return delivery;
  }

  async #update(context: TransactionContext, delivery: DeliveryRow, patch: Parameters<DeliveryRepository['update']>[3]): Promise<DeliveryRow> {
    const updated = await this.deliveries.update(context, delivery.deliveryId, delivery.version, patch);
    if (updated === undefined) {
      throw new AppError('VERSION_CONFLICT');
    }
    return updated;
  }

  async #reread(context: TransactionContext, deliveryId: string): Promise<DeliveryRow> {
    const row = await this.deliveries.findById(context, deliveryId);
    if (row === undefined) {
      throw new TechnicalError('internal', 'Delivery vanished after insert');
    }
    return row;
  }

  #replay(principal: AuthPrincipal) {
    return {
      kind: 'sensitive' as const,
      authorize: async (context: TransactionContext, guard: JsonObject): Promise<true> => {
        if (!isCanonicalUuid(guard.user_id) || guard.user_id !== principal.userId) {
          throw new TechnicalError('internal', 'Invalid replay guard');
        }
        await this.actors.shopWriter(context, principal);
        return true;
      },
    };
  }
}

function feeOf(outcome: AgreementOutcome): number | undefined {
  return (outcome.kind === 'ok' || outcome.kind === 'replayed') && outcome.agreement.finalFeeVnd !== null ? outcome.agreement.finalFeeVnd : undefined;
}
