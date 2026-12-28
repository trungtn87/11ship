import { lockMarketTrip } from '../market/market-cancellation';
import { createHash, randomUUID } from 'node:crypto';
import { SessionAuthorizationParticipant } from '../../accounts/auth/session-authorization-participant';
import { Injectable } from '@nestjs/common';
import { AuthPrincipal } from '../../accounts/auth/auth-principal';
import { AppError, TechnicalError } from '../../platform/common/app-errors';
import { IdempotencyExecutor, IdempotentOutcome, JsonObject } from '../../platform/idempotency/idempotency-executor';
import { freshClockMs } from '../../platform/idempotency/idempotency-repository';
import { DriverRepository } from '../driver/driver-repository';
import { answerIsWaiting, offeredFeeVnd, revisionIsPending } from '../shipping-policy/shipping-fee-agreement';
import { ShippingFeeAgreementService } from '../shipping-policy/shipping-fee-agreement-service';
import { TransactionContext } from '../../platform/transaction/transaction-context';
import { TransactionManager } from '../../platform/transaction/transaction-manager';
import { CommissionHoldService } from '../../finance/wallet/commission-hold-service';
import { BEFORE_PICKUP_STATES, DELIVERY_SCOPE_TYPE, OPERATIONS, RUNNING_STATES } from './delivery-constants';
import { DeliveryActors } from './delivery-actors';
import { DeliveryCancel } from './delivery-cancel';
import { FeeAnswerExpiry } from './fee-answer-expiry';
import { DeliveryHandback, FEE_NOT_AGREED_REASON } from './delivery-handback';
import { DeliveryRecorder } from './delivery-recorder';
import { issueShareToken, trackingUrlFor } from './delivery-share-link';
import { DeliveryRepository, DeliveryRow, NewDelivery } from './delivery-repository';
import { dropoffAreaOf, locationValid, newDeliveryCode } from './delivery-rules';
import { CreateCustomerDeliveryInput, FeeAnswerInput, ReasonInput } from './delivery-validation';
import { DeliveryViews, withoutShipperContact } from './delivery-views';
import { M14RouteClient } from './m14-route-client';
import { ShipperLocationRepository } from './shipper-location';

export interface PublicTrackResult {
  readonly status: 'ACTIVE' | 'EXPIRED';
  readonly message?: string;
  readonly code?: string;
  readonly state?: string;
  readonly ended?: boolean;
  readonly goods_description?: string;
  readonly cod_vnd?: number;
  readonly recipient_pays_vnd?: number | null;
  readonly fee_payer?: string;
  readonly updated_at?: string;
  readonly location?: {
    readonly lat: number;
    readonly lng: number;
    readonly recorded_at: string;
    readonly is_stale: boolean;
  } | null;
}

@Injectable()
export class DeliveryCustomerService {
  constructor(
    private readonly transactions: TransactionManager,
    private readonly executor: IdempotencyExecutor,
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
    private readonly locations: ShipperLocationRepository,
    private readonly sessionAuth: SessionAuthorizationParticipant,
    private readonly actors: DeliveryActors,
  ) {}

  #replay(principal: AuthPrincipal) {
    return {
      kind: 'sensitive' as const,
      authorize: async (context: TransactionContext, guard: JsonObject): Promise<true> => {
        if (guard.user_id !== principal.userId) {
          throw new TechnicalError('internal', 'Invalid replay guard');
        }
        await this.actors.customer(context, principal, 'update');
        return true;
      },
    };
  }

  async list(principal: AuthPrincipal, query: { scope?: 'active' | 'history' | 'all'; limit?: number }): Promise<JsonObject> {
    return this.transactions.withTransaction(async (context) => {
      await this.actors.customer(context, principal, 'share');
      const nowMs = await freshClockMs(context);
      const limit = query.limit ?? 50;
      const activeRows = query.scope === 'history' ? [] : await this.deliveries.listActiveOfCustomer(context, principal.userId);
      const endedRows = query.scope === 'active' ? [] : await this.deliveries.listEndedOfCustomer(context, principal.userId, limit);
      const rows = query.scope === 'history' ? endedRows : query.scope === 'active' ? activeRows : [...activeRows, ...endedRows];
      return { deliveries: await Promise.all(rows.map((row) => this.views.forCustomer(context, row, nowMs, false))) };
    });
  }

  async read(principal: AuthPrincipal, deliveryId: string): Promise<JsonObject> {
    return this.transactions.withTransaction(async (context) => {
      await this.actors.customer(context, principal, 'share');
      const delivery = await this.deliveries.findOfCustomer(context, deliveryId, principal.userId);
      if (delivery === undefined) {
        throw new AppError('DELIVERY_NOT_FOUND');
      }
      return this.views.forCustomer(context, delivery, await freshClockMs(context));
    });
  }

  async create(principal: AuthPrincipal, input: CreateCustomerDeliveryInput, key: string | readonly string[] | undefined, requestId: string): Promise<IdempotentOutcome> {
    const hasBothPins = input.pickupLat !== null && input.pickupLng !== null && input.dropoffLat !== null && input.dropoffLng !== null;
    const route = hasBothPins ? await this.routes.route({ lat: input.pickupLat!, lng: input.pickupLng! }, { lat: input.dropoffLat!, lng: input.dropoffLng! }) : undefined;

    return this.executor.execute(
      {
        scopeType: DELIVERY_SCOPE_TYPE,
        scopeId: principal.userId,
        operationId: OPERATIONS.customerCreate ?? 'delivery.customer_create',
        idempotencyKey: key,
        logicalRequest: {
          sender_name: input.senderName,
          sender_phone: input.senderPhone,
          pickup_address_text: input.pickupAddressText,
          pickup_lat: input.pickupLat,
          pickup_lng: input.pickupLng,
          recipient_name: input.recipientName,
          recipient_phone: input.recipientPhone,
          dropoff_address_text: input.dropoffAddressText,
          dropoff_lat: input.dropoffLat,
          dropoff_lng: input.dropoffLng,
          goods_description: input.goodsDescription,
          goods_value_vnd: input.goodsValueVnd,
          cod_vnd: input.codVnd,
          fee_payer: input.feePayer,
          note: input.note,
          agreed_fee: input.agreedFee?.amountVnd ?? null,
        },
        replay: this.#replay(principal),
      },
      async (context) => {
        await this.actors.customer(context, principal, 'update');
        await this.sessionAuth.assertNewWorkAllowed(context, principal.userId);
        const distanceM = route?.distanceM ?? null;
        let standardFeeVnd: number | null = null;
        let feeMode: 'STANDARD' | 'AGREED' = input.agreedFee !== null ? 'AGREED' : 'STANDARD';

        if (input.agreedFee === null) {
          if (!hasBothPins || distanceM === null) {
            throw new AppError('FEE_REQUIRED');
          }
          const quote = await this.agreements.estimate(context, distanceM);
          if (quote.status === 'PRICED') {
            standardFeeVnd = quote.feeVnd;
          } else {
            throw new AppError(quote.reason === 'POLICY_NOT_CONFIGURED' ? 'POLICY_NOT_CONFIGURED' : quote.reason === 'OUT_OF_PRICE_RANGE' ? 'OUT_OF_PRICE_RANGE' : 'ROUTE_UNAVAILABLE');
          }
        } else {
          if (input.agreedFee.amountVnd <= 0) {
            throw new AppError('DELIVERY_INPUT_INVALID');
          }
          feeMode = 'AGREED';
        }

        const resolvedSenderPhone = input.senderPhone ?? principal.phoneNormalized;
        if (!resolvedSenderPhone) {
          throw new AppError('DELIVERY_INPUT_INVALID');
        }
        const resolvedSenderName = input.senderName?.trim() ? input.senderName : 'Khách gửi hàng';

        const deliveryId = randomUUID();
        const base: NewDelivery = {
          deliveryId,
          code: newDeliveryCode(),
          source: 'CUSTOMER',
          orderId: null,
          previousDeliveryId: null,
          shopId: null,
          requestedBy: principal.userId,
          shopName: resolvedSenderName,
          shopPhone: resolvedSenderPhone,
          pickupAddressText: input.pickupAddressText,
          pickupLat: input.pickupLat,
          pickupLng: input.pickupLng,
          recipientName: input.recipientName,
          recipientPhone: input.recipientPhone,
          dropoffAddressText: input.dropoffAddressText,
          dropoffAreaText: dropoffAreaOf(input.dropoffAddressText),
          dropoffLat: input.dropoffLat,
          dropoffLng: input.dropoffLng,
          goodsDescription: input.goodsDescription,
          goodsValueVnd: input.goodsValueVnd,
          paidVnd: 0,
          codVnd: input.codVnd,
          note: input.note,
          dropoffNote: null,
          feeMode,
          feePayer: input.feePayer,
          feeVnd: standardFeeVnd ?? input.agreedFee?.amountVnd ?? null,
          routeDistanceM: distanceM,
        };

        let inserted = false;
        for (let attempt = 0; attempt < 6 && !inserted; attempt += 1) {
          inserted = await this.deliveries.insert(context, attempt === 0 ? base : { ...base, code: newDeliveryCode() });
        }
        if (!inserted) {
          throw new TechnicalError('internal', 'Could not allocate a delivery code');
        }

        const created = (await this.deliveries.findById(context, deliveryId))!;
        const agreementInput = {
          deliveryId,
          payer: input.feePayer,
          distanceM,
          createdBy: principal.userId,
          expiresAtMs: created.searchExpiresAtMs,
          requestId,
          nowMs: await freshClockMs(context),
        };

        if (feeMode === 'STANDARD' && standardFeeVnd !== null) {
          await this.agreements.createStandard(context, agreementInput);
        } else {
          if (!input.agreedFee || input.agreedFee.amountVnd <= 0) {
            throw new AppError('FEE_REQUIRED');
          }
          const outcome = await this.agreements.createAgreed(context, {
            ...agreementInput,
            reasonCode: input.agreedFee.reasonCode,
            reasonNote: input.agreedFee.reasonNote ?? 'Khách gọi shipper',
            proposedFeeVnd: input.agreedFee.amountVnd,
          });
          if (outcome.kind !== 'ok' && outcome.kind !== 'replayed') {
            throw new AppError('DELIVERY_INPUT_INVALID');
          }
        }

        await this.recorder.record(context, {
          delivery: created,
          type: 'created',
          actorType: 'CUSTOMER',
          actorId: principal.userId,
          operation: OPERATIONS.customerCreate ?? 'delivery.customer_create',
          requestId,
          note: input.note,
        });

        return {
          status: 201,
          replayGuard: { user_id: principal.userId },
          payload: await this.views.forCustomer(context, created, await freshClockMs(context)),
        };
      },
    );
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
        await this.actors.customer(context, principal, 'update');
        const original = await this.deliveries.findOfCustomer(context, deliveryId, principal.userId);
        if (!original) throw new AppError('DELIVERY_NOT_FOUND');
        const currentId = await lockMarketTrip(context, original);
        const delivery = await this.deliveries.lockById(context, currentId);
        if (!delivery) throw new AppError('DELIVERY_NOT_FOUND');
        if ((currentId === deliveryId ? delivery : original).version !== input.expectedVersion) throw new AppError('VERSION_CONFLICT');

        const cancelled = await this.cancelling.cancel(
          context,
          { type: 'CUSTOMER', userId: principal.userId },
          delivery,
          input.reason,
          requestId,
          false,
        );

        return {
          status: 200,
          replayGuard: { user_id: principal.userId },
          payload: await this.views.forCustomer(context, cancelled, await freshClockMs(context)),
        };
      },
    );
  }

  async cancelAfterPickup(principal: AuthPrincipal, deliveryId: string, input: ReasonInput, key: string | readonly string[] | undefined, requestId: string): Promise<IdempotentOutcome> {
    return this.executor.execute(
      {
        scopeType: DELIVERY_SCOPE_TYPE,
        scopeId: principal.userId,
        operationId: OPERATIONS.cancelAfterPickup,
        idempotencyKey: key,
        logicalRequest: { delivery_id: deliveryId, reason: input.reason, expected_version: input.expectedVersion },
        replay: this.#replay(principal),
      },
      async (context) => {
        await this.actors.customer(context, principal, 'update');
        const original = await this.deliveries.findOfCustomer(context, deliveryId, principal.userId);
        if (!original) throw new AppError('DELIVERY_NOT_FOUND');
        if (await lockMarketTrip(context, original) !== deliveryId) throw new AppError('VERSION_CONFLICT');
        const delivery = original.market ? await this.deliveries.lockById(context, deliveryId) : original;
        if (!delivery) throw new AppError('DELIVERY_NOT_FOUND');
        if (delivery.version !== input.expectedVersion) throw new AppError('VERSION_CONFLICT');

        const cancelled = await this.cancelling.cancelAfterPickup(
          context,
          { type: 'CUSTOMER', userId: principal.userId },
          delivery,
          input.reason,
          requestId,
        );

        return {
          status: 200,
          replayGuard: { user_id: principal.userId },
          payload: withoutShipperContact(await this.views.forCustomer(context, cancelled, await freshClockMs(context))),
        };
      },
    );
  }

  async #lockForFeeDecision(context: TransactionContext, userId: string, deliveryId: string): Promise<DeliveryRow> {
    const target = await this.deliveries.findById(context, deliveryId);
    if (!target || target.source !== 'CUSTOMER') throw new AppError('DELIVERY_NOT_FOUND');
    const sellerPays = target.market && target.feePayer === 'SENDER';
    if (sellerPays) {
      const owner = await context.query(
        `SELECT 1 FROM app.market_order_state WHERE delivery_id=$1 AND seller=$2 AND fee_payer='SHOP'`, [deliveryId,userId]);
      if (!owner.rowCount) throw new AppError('DELIVERY_NOT_FOUND');
    } else if (target.requestedBy !== userId) {
      throw new AppError('DELIVERY_NOT_FOUND');
    }
    const holder = await this.deliveries.findActiveAssignment(context, deliveryId);
    if (holder !== undefined) {
      await this.drivers.lockById(context, holder.driverId);
    }
    const delivery = await this.deliveries.lockById(context, deliveryId);
    if (delivery === undefined || delivery.source !== 'CUSTOMER' || delivery.feePayer !== target.feePayer || (!sellerPays && delivery.requestedBy !== userId)) {
      throw new AppError('DELIVERY_NOT_FOUND');
    }
    const currentHolder = await this.deliveries.findActiveAssignment(context, deliveryId);
    if (currentHolder?.assignmentId !== holder?.assignmentId || !BEFORE_PICKUP_STATES.includes(delivery.state)) {
      throw new AppError('DELIVERY_STATE_CONFLICT');
    }
    return delivery;
  }

  async counterAccept(principal: AuthPrincipal, deliveryId: string, input: FeeAnswerInput, key: string | readonly string[] | undefined, requestId: string): Promise<IdempotentOutcome> {
    return this.executor.execute(
      {
        scopeType: DELIVERY_SCOPE_TYPE,
        scopeId: principal.userId,
        operationId: OPERATIONS.counterAccept,
        idempotencyKey: key,
        logicalRequest: { delivery_id: deliveryId, expected_version: input.expectedVersion, ...(input.expectedFeeVnd === undefined ? {} : { expected_fee_vnd: input.expectedFeeVnd }) },
        replay: this.#replay(principal),
      },
      async (context) => {
        await this.actors.customer(context, principal, 'update');
        const delivery = await this.#lockForFeeDecision(context, principal.userId, deliveryId);

        const agreement = await this.agreements.readByDelivery(context, delivery.deliveryId);
        if (agreement === undefined) throw new AppError('DELIVERY_STATE_CONFLICT');

        if (!answerIsWaiting(agreement) && (await this.agreements.answerWasDropped(context, agreement.agreementId))) {
          throw new AppError('FEE_ANSWER_EXPIRED');
        }
        if (delivery.version !== input.expectedVersion || (input.expectedFeeVnd !== undefined && offeredFeeVnd(agreement) !== input.expectedFeeVnd)) {
          throw new AppError('VERSION_CONFLICT');
        }

        const nowMs = await freshClockMs(context);
        let outcome = await this.agreements.act(context, {
          agreementId: agreement.agreementId,
          expectedVersion: agreement.version,
          requestId: randomUUID(),
          nowMs,
          action: { type: 'SHOP_ACCEPT_COUNTER' },
          actorUserId: principal.userId,
          answeredBy: delivery.market && delivery.feePayer === 'SENDER' ? 'SHOP' : 'CUSTOMER',
        });

        if (outcome.kind === 'ok' && outcome.agreement.status === 'AWAITING_CUSTOMER') {
          outcome = await this.agreements.act(context, {
            agreementId: agreement.agreementId,
            expectedVersion: outcome.agreement.version,
            requestId: randomUUID(),
            nowMs: await freshClockMs(context),
            action: { type: 'CUSTOMER_CONFIRM', approve: true },
            actorUserId: principal.userId,
            answeredBy: delivery.market && delivery.feePayer === 'SENDER' ? 'SHOP' : 'CUSTOMER',
          });
        }

        if (outcome.kind !== 'ok' && outcome.kind !== 'replayed') {
          throw new AppError(outcome.kind === 'answer_expired' ? 'FEE_ANSWER_EXPIRED' : 'VERSION_CONFLICT');
        }

        let updated = delivery;
        if (outcome.agreement.finalFeeVnd !== null && outcome.agreement.finalFeeVnd !== delivery.feeVnd) {
          const patched = await this.deliveries.update(context, delivery.deliveryId, delivery.version, { feeVnd: outcome.agreement.finalFeeVnd });
          if (patched === undefined) throw new AppError('VERSION_CONFLICT');
          updated = patched;
        }

        await this.recorder.record(context, {
          delivery: updated,
          type: 'fee_counter_accepted',
          actorType: 'CUSTOMER',
          actorId: principal.userId,
          operation: OPERATIONS.counterAccept,
          requestId,
        });

        return {
          status: 200,
          replayGuard: { user_id: principal.userId },
          payload: delivery.market && delivery.feePayer === 'SENDER' ? { delivery_id: deliveryId } : await this.views.forCustomer(context, updated, await freshClockMs(context)),
        };
      },
    );
  }

  async counterReject(principal: AuthPrincipal, deliveryId: string, input: FeeAnswerInput, key: string | readonly string[] | undefined, requestId: string): Promise<IdempotentOutcome> {
    return this.executor.execute(
      {
        scopeType: DELIVERY_SCOPE_TYPE,
        scopeId: principal.userId,
        operationId: OPERATIONS.counterReject,
        idempotencyKey: key,
        logicalRequest: { delivery_id: deliveryId, expected_version: input.expectedVersion, ...(input.expectedFeeVnd === undefined ? {} : { expected_fee_vnd: input.expectedFeeVnd }) },
        replay: this.#replay(principal),
      },
      async (context) => {
        await this.actors.customer(context, principal, 'update');
        const delivery = await this.#lockForFeeDecision(context, principal.userId, deliveryId);

        const agreement = await this.agreements.readByDelivery(context, delivery.deliveryId);
        if (agreement === undefined) throw new AppError('DELIVERY_STATE_CONFLICT');

        if (!answerIsWaiting(agreement) && (await this.agreements.answerWasDropped(context, agreement.agreementId))) {
          throw new AppError('FEE_ANSWER_EXPIRED');
        }
        if (delivery.version !== input.expectedVersion || (input.expectedFeeVnd !== undefined && offeredFeeVnd(agreement) !== input.expectedFeeVnd)) {
          throw new AppError('VERSION_CONFLICT');
        }

        const nowMs = await freshClockMs(context);
        const outcome = await this.agreements.act(context, {
          agreementId: agreement.agreementId,
          expectedVersion: agreement.version,
          requestId: randomUUID(),
          nowMs,
          action: { type: 'SHOP_REJECT_COUNTER' },
          actorUserId: principal.userId,
          answeredBy: delivery.market && delivery.feePayer === 'SENDER' ? 'SHOP' : 'CUSTOMER',
        });

        if (outcome.kind !== 'ok' && outcome.kind !== 'replayed') {
          throw new AppError(outcome.kind === 'answer_expired' ? 'FEE_ANSWER_EXPIRED' : 'VERSION_CONFLICT');
        }

        const proposer = revisionIsPending(agreement) ? agreement.revisionBy : null;
        const ended = proposer === null ? undefined : await this.handback.endProposerTurn(context, delivery, proposer, {
          status: 'CANCELLED_BY_SYSTEM',
          actor: 'SYSTEM',
          reason: FEE_NOT_AGREED_REASON,
          stoppedReason: 'Hết thời gian tìm shipper',
          nowMs: await freshClockMs(context),
        });
        const after = ended?.delivery ?? delivery;
        await this.recorder.record(context, {
          delivery: after,
          type: ended === undefined ? 'fee_counter_rejected' : 'fee_counter_rejected_released',
          actorType: 'CUSTOMER',
          actorId: principal.userId,
          driverId: proposer,
          operation: OPERATIONS.counterReject,
          requestId,
        });

        return {
          status: 200,
          replayGuard: { user_id: principal.userId },
          payload: delivery.market && delivery.feePayer === 'SENDER' ? { delivery_id: deliveryId } : await this.views.forCustomer(context, after, await freshClockMs(context)),
        };
      },
    );
  }

  async createTrackingLink(
    principal: AuthPrincipal,
    deliveryId: string,
    key: string | readonly string[] | undefined,
    baseUrl?: string,
  ): Promise<IdempotentOutcome> {
    return this.executor.execute(
      {
        scopeType: DELIVERY_SCOPE_TYPE,
        scopeId: principal.userId,
        operationId: OPERATIONS.customerTrackingLink,
        idempotencyKey: key,
        logicalRequest: { delivery_id: deliveryId },
        replay: this.#replay(principal),
      },
      async (context) => {
      await this.actors.customer(context, principal, 'update');
      const delivery = await this.deliveries.findOfCustomer(context, deliveryId, principal.userId);
      if (delivery === undefined) {
        throw new AppError('DELIVERY_NOT_FOUND');
      }

      const locked = await this.deliveries.lockById(context, deliveryId);
      if (locked === undefined) {
        throw new AppError('DELIVERY_NOT_FOUND');
      }
      const ended = ['completed', 'failed', 'cancelled_by_merchant', 'cancelled_by_system', 'search_stopped'].includes(locked.state);
      if (ended) {
        throw new AppError('DELIVERY_STATE_CONFLICT');
      }

      const existing = await this.deliveries.findTrackingLinkByDeliveryId(context, deliveryId);
      if (existing !== undefined) {
        await this.deliveries.updateTrackingLink(context, existing.trackingId, { revoked: true });
      }

      const token = issueShareToken();
      const tokenHash = createHash('sha256').update(token).digest('hex');
      const trackingId = randomUUID();

      await this.deliveries.insertTrackingLink(context, {
        trackingId,
        deliveryId,
        tokenHash,
        shareLocation: false,
      });

      const trackingUrl = trackingUrlFor(baseUrl, token);

      return {
        status: 201,
        replayGuard: { user_id: principal.userId },
        payload: {
          tracking_id: trackingId,
          token,
          tracking_url: trackingUrl,
          share_location: false,
        },
      };
      },
    );
  }

  async getTrackingLinkStatus(principal: AuthPrincipal, deliveryId: string): Promise<JsonObject> {
    return this.transactions.withTransaction(async (context) => {
      await this.actors.customer(context, principal, 'share');
      const delivery = await this.deliveries.findOfCustomer(context, deliveryId, principal.userId);
      if (delivery === undefined) {
        throw new AppError('DELIVERY_NOT_FOUND');
      }

      return this.trackingStatus(context, deliveryId);
    });
  }

  private async trackingStatus(context: TransactionContext, deliveryId: string): Promise<JsonObject> {
    const link = await this.deliveries.findTrackingLinkByDeliveryId(context, deliveryId);
    return { has_active_link: link !== undefined, share_location: link?.shareLocation ?? false };
  }

  async toggleTrackingLocation(principal: AuthPrincipal, deliveryId: string, shareLocation: boolean): Promise<JsonObject> {
    return this.transactions.withTransaction(async (context) => {
      await this.actors.customer(context, principal, 'update');
      const delivery = await this.deliveries.findOfCustomer(context, deliveryId, principal.userId);
      if (delivery === undefined) {
        throw new AppError('DELIVERY_NOT_FOUND');
      }

      if (shareLocation && (delivery.pickupLat === null || delivery.pickupLng === null || delivery.dropoffLat === null || delivery.dropoffLng === null)) {
        throw new AppError('DELIVERY_STATE_CONFLICT');
      }

      const link = await this.deliveries.findTrackingLinkByDeliveryId(context, deliveryId);
      if (link === undefined) {
        throw new AppError('DELIVERY_STATE_CONFLICT');
      }

      await this.deliveries.updateTrackingLink(context, link.trackingId, { shareLocation });
      return this.trackingStatus(context, deliveryId);
    });
  }

  async revokeTrackingLink(principal: AuthPrincipal, deliveryId: string): Promise<JsonObject> {
    return this.transactions.withTransaction(async (context) => {
      await this.actors.customer(context, principal, 'update');
      const delivery = await this.deliveries.findOfCustomer(context, deliveryId, principal.userId);
      if (delivery === undefined) {
        throw new AppError('DELIVERY_NOT_FOUND');
      }

      const link = await this.deliveries.findTrackingLinkByDeliveryId(context, deliveryId);
      if (link !== undefined) {
        await this.deliveries.updateTrackingLink(context, link.trackingId, { revoked: true });
      }

      return { revoked: true };
    });
  }

  async publicTrack(token: string): Promise<PublicTrackResult> {
    return this.transactions.withTransaction(async (context) => {
      const tokenHash = createHash('sha256').update(token).digest('hex');
      const link = await this.deliveries.findTrackingLinkByTokenHash(context, tokenHash);
      if (link === undefined || link.revoked) {
        return { status: 'EXPIRED', message: 'Liên kết theo dõi không tồn tại hoặc đã hết hiệu lực' };
      }

      const delivery = await this.deliveries.findById(context, link.deliveryId);
      if (delivery === undefined) {
        return { status: 'EXPIRED', message: 'Chuyến giao không tồn tại' };
      }

      const ended = ['completed', 'failed', 'cancelled_by_merchant', 'cancelled_by_system', 'search_stopped'].includes(delivery.state);
      if (ended) {
        return {
          status: 'EXPIRED',
          code: delivery.displayCode ?? delivery.code,
          state: delivery.state,
          ended: true,
          message: 'Chuyến giao đã kết thúc',
        };
      }

      let location: PublicTrackResult['location'] = null;
      if (link.shareLocation && (!delivery.market || delivery.pickedUpAtMs !== null) && delivery.pickupLat !== null && delivery.dropoffLat !== null) {
        const assignment = await this.deliveries.findActiveAssignment(context, delivery.deliveryId);
        if (assignment !== undefined && RUNNING_STATES.includes(delivery.state)) {
          const loc = await this.locations.find(context, assignment.driverId);
          if (loc !== undefined && locationValid(loc.lat, loc.lng, loc.accuracyM)) {
            location = {
              lat: loc.lat,
              lng: loc.lng,
              recorded_at: new Date(loc.recordedAtMs).toISOString(),
              is_stale: loc.ageSeconds > 120,
            };
          }
        }
      }

      const recipientPaysVnd = delivery.source === 'CUSTOMER'
        ? (delivery.feePayer === 'RECIPIENT' ? (delivery.feeVnd !== null ? delivery.codVnd + delivery.feeVnd : null) : delivery.codVnd)
        : (delivery.feePayer === 'CUSTOMER' && delivery.feeVnd === null ? null : delivery.goodsValueVnd - delivery.paidVnd + (delivery.feePayer === 'CUSTOMER' && delivery.feeVnd !== null ? delivery.feeVnd : 0));

      return {
        status: 'ACTIVE',
        code: delivery.displayCode ?? delivery.code,
        state: delivery.state,
        goods_description: delivery.goodsDescription,
        cod_vnd: delivery.codVnd,
        recipient_pays_vnd: recipientPaysVnd,
        fee_payer: delivery.feePayer,
        updated_at: new Date(delivery.updatedAtMs).toISOString(),
        location,
      };
    });
  }
}
