import { randomUUID } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import { AuthPrincipal } from '../../accounts/auth/auth-principal';
import { AppError, TechnicalError } from '../../platform/common/app-errors';
import { ACTIVE_STATES } from '../delivery/delivery-constants';
import { DeliveryActors } from '../delivery/delivery-actors';
import { DeliveryRecorder } from '../delivery/delivery-recorder';
import { DeliveryRepository, DeliveryRow } from '../delivery/delivery-repository';
import { DeliveryViews } from '../delivery/delivery-views';
import { dropoffAreaOf } from '../delivery/delivery-rules';
import { M14RouteClient } from '../delivery/m14-route-client';
import { DriverRepository } from '../driver/driver-repository';
import { IdempotencyExecutor, IdempotentOutcome, JsonObject } from '../../platform/idempotency/idempotency-executor';
import { freshClockMs } from '../../platform/idempotency/idempotency-repository';
import { OrderRecorder } from '../orders/order-recorder';
import { OrderRepository, OrderRow } from '../orders/order-repository';
import { OrderViews } from '../orders/order-views';
import { isEnded } from '../orders/order-rules';
import { RouteSnapshotRepository } from '../orders/route-snapshot-repository';
import { ShippingFeeAgreementService } from '../shipping-policy/shipping-fee-agreement-service';
import { MAX_FEE_VND } from '../shipping-policy/shipping-fee-policy';
import { ShopAvailabilityReader } from '../../merchants/shop/shop-availability-reader';
import { TransactionContext } from '../../platform/transaction/transaction-context';
import { TransactionManager } from '../../platform/transaction/transaction-manager';
import { ADDRESS_CHANGE_EXPIRY_MS, ADDRESS_CHANGE_OPERATIONS, AddressChangeTargetActor } from './address-change-constants';
import { AddressChangeRepository, AddressChangeRequestRow, NewAddressChangeRequest } from './address-change-repository';
import { CancelAddressChangeInput, CreateAddressChangeInput, DecideAddressChangeInput } from './address-change-validation';
import { coordsEqual, requesterPaysFee, seenFeeToApply } from './address-change-fee';
import { addressChangeView } from './address-change-views';

export function previewView(q: { originalFeeVnd: number | null; newFeeVnd: number | null; feeDifferenceVnd: number | null; newLat: number | null; newLng: number | null }, feePayer: string | undefined): JsonObject {
  return {
    original_fee_vnd: q.originalFeeVnd,
    new_fee_vnd: q.newFeeVnd,
    fee_difference_vnd: q.feeDifferenceVnd,
    fee_recalculated: q.newLat !== null && q.newLng !== null && q.newFeeVnd !== null,
    fee_applicable: feePayer === undefined || requesterPaysFee(feePayer),
  };
}


@Injectable()
export class AddressChangeService {
  constructor(
    private readonly transactions: TransactionManager,
    private readonly executor: IdempotencyExecutor,
    private readonly addressChangeRepo: AddressChangeRepository,
    private readonly orders: OrderRepository,
    private readonly orderRecorder: OrderRecorder,
    private readonly deliveries: DeliveryRepository,
    private readonly deliveryRecorder: DeliveryRecorder,
    private readonly actors: DeliveryActors,
    private readonly drivers: DriverRepository,
    private readonly shops: ShopAvailabilityReader,
    private readonly routes: M14RouteClient,
    private readonly snapshots: RouteSnapshotRepository,
    private readonly agreements: ShippingFeeAgreementService,
    private readonly orderViews: OrderViews,
    private readonly deliveryViews: DeliveryViews,
  ) {}

  private async updateStandardAddressFee(context: TransactionContext, deliveryId: string, feeVnd: number): Promise<void> {
    await context.query(
      `UPDATE app.shipping_fee_agreements
          SET address_fee_vnd = $2, final_fee_vnd = $2, revision_fee_vnd = NULL, revision_by = NULL, answer_expires_at = NULL, version = version + 1, updated_at = clock_timestamp()
        WHERE delivery_id = $1::uuid AND fee_mode = 'STANDARD' AND status = 'ACCEPTED'`,
      [deliveryId, feeVnd],
    );
  }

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

  async #shopDecider(context: TransactionContext, principal: AuthPrincipal) {
    if (principal.app === 'SHIP') {
      throw new AppError('ROLE_NOT_AVAILABLE');
    }
    return this.actors.shopWriter(context, principal);
  }

  async #isCustomerOfDelivery(context: TransactionContext, delivery: DeliveryRow, userId: string): Promise<boolean> {
    if (delivery.requestedBy === userId) {
      return true;
    }
    return delivery.orderId !== null && (await this.orders.findById(context, delivery.orderId))?.customerUserId === userId;
  }

  async #tipOf(context: TransactionContext, order: OrderRow): Promise<number> {
    if (order.placementTipVnd !== null && order.placementTipVnd !== undefined) {
      return order.placementTipVnd;
    }
    if (order.placementQuoteVnd === null || order.placementQuoteVnd === undefined) {
      return 0;
    }
    const accepted = await this.addressChangeRepo.firstAcceptedOfOrder(context, order.orderId);
    const placed = accepted === undefined ? order.feeEstimateVnd : accepted.originalFeeVnd;
    return placed === null ? 0 : Math.max(0, placed - order.placementQuoteVnd);
  }

  async #priceRoute(context: TransactionContext, pickup: { lat: number; lng: number }, dest: { lat: number; lng: number }, tipVnd: number, persist: boolean) {
    const route = await this.routes.route(pickup, dest);
    if (!route || route.distanceM === null || route.distanceM === undefined) {
      throw new AppError('ROUTE_UNAVAILABLE');
    }
    const snapshotId = persist ? await this.snapshots.create(context, route) : null;
    const quote = await this.agreements.estimate(context, route.distanceM);
    if (quote.status === 'UNPRICED') {
      throw new AppError(
        quote.reason === 'POLICY_NOT_CONFIGURED'
          ? 'POLICY_NOT_CONFIGURED'
          : quote.reason === 'OUT_OF_PRICE_RANGE'
            ? 'OUT_OF_PRICE_RANGE'
            : 'ROUTE_UNAVAILABLE',
      );
    }
    const feeVnd = quote.feeVnd === null ? null : quote.feeVnd + tipVnd;
    if (feeVnd !== null && feeVnd > MAX_FEE_VND) {
      throw new AppError('OUT_OF_PRICE_RANGE');
    }
    return { distanceM: route.distanceM, snapshotId, feeVnd };
  }

  async #quoteOrderChange(context: TransactionContext, order: OrderRow, running: DeliveryRow | undefined, input: CreateAddressChangeInput, persist: boolean) {
    const originalFeeVnd = running?.feeVnd ?? order.feeEstimateVnd;
    const originalDistanceM = running?.routeDistanceM ?? order.feeEstimateDistanceM;
    const newLat = input.lat;
    const newLng = input.lng;
    let newDistanceM: number | null = null;
    let newFeeVnd: number | null = null;
    let feeDifferenceVnd: number | null = null;
    let newRouteSnapshotId: string | null = null;
    if (newLat === null || newLng === null) {
      newDistanceM = null;
    } else if (coordsEqual(newLat, newLng, order.addressLat, order.addressLng)) {
      newDistanceM = originalDistanceM;
      newFeeVnd = originalFeeVnd;
      newRouteSnapshotId = order.routeSnapshotId;
      feeDifferenceVnd = 0;
    } else {
      const shop = running?.pickupLat === undefined || running.pickupLat === null || running.pickupLng === null ? await this.shops.snapshotOfShop(context, order.shopId) : undefined;
      const pickupLat = running?.pickupLat ?? shop?.pickupLat ?? null;
      const pickupLng = running?.pickupLng ?? shop?.pickupLng ?? null;
      if (pickupLat === null || pickupLng === null) {
        throw new AppError('ROUTE_UNAVAILABLE');
      }
      const priced = await this.#priceRoute(context, { lat: pickupLat, lng: pickupLng }, { lat: newLat, lng: newLng }, await this.#tipOf(context, order), persist);
      newDistanceM = priced.distanceM;
      newRouteSnapshotId = priced.snapshotId;
      newFeeVnd = priced.feeVnd;
      feeDifferenceVnd = newFeeVnd !== null && originalFeeVnd !== null ? newFeeVnd - originalFeeVnd : null;
    }
    return { originalFeeVnd, originalDistanceM, newLat, newLng, newDistanceM, newFeeVnd, feeDifferenceVnd, newRouteSnapshotId };
  }

  async #quoteDeliveryChange(context: TransactionContext, delivery: DeliveryRow, input: CreateAddressChangeInput, persist: boolean) {
    const originalFeeVnd = delivery.feeVnd;
    const originalDistanceM = delivery.routeDistanceM;
    const newLat = input.lat;
    const newLng = input.lng;
    let newDistanceM: number | null = null;
    let newFeeVnd: number | null = null;
    let feeDifferenceVnd: number | null = null;
    let newRouteSnapshotId: string | null = null;
    if (newLat === null || newLng === null) {
      newDistanceM = null;
    } else if (coordsEqual(newLat, newLng, delivery.dropoffLat, delivery.dropoffLng)) {
      newDistanceM = originalDistanceM;
      newFeeVnd = originalFeeVnd;
      newRouteSnapshotId = delivery.routeSnapshotId;
      feeDifferenceVnd = 0;
    } else {
      if (delivery.pickupLat === null || delivery.pickupLng === null) {
        throw new AppError('ROUTE_UNAVAILABLE');
      }
      const priced = await this.#priceRoute(context, { lat: delivery.pickupLat, lng: delivery.pickupLng }, { lat: newLat, lng: newLng }, 0, persist);
      newDistanceM = priced.distanceM;
      newRouteSnapshotId = priced.snapshotId;
      newFeeVnd = priced.feeVnd;
      feeDifferenceVnd = newFeeVnd !== null && originalFeeVnd !== null ? newFeeVnd - originalFeeVnd : null;
    }
    return { originalFeeVnd, originalDistanceM, newLat, newLng, newDistanceM, newFeeVnd, feeDifferenceVnd, newRouteSnapshotId };
  }

  async applySeenFee(context: TransactionContext, delivery: DeliveryRow, req: AddressChangeRequestRow, driverSeenFeeVnd: number | null, driverId: string, nowMs: number): Promise<number | null> {
    const newFeeVnd = seenFeeToApply(req, delivery.feeVnd, driverSeenFeeVnd);
    if (newFeeVnd === null || delivery.feeVnd === null) {
      return null;
    }
    const agreement = await this.agreements.readByDelivery(context, delivery.deliveryId);
    if (agreement === undefined || !requesterPaysFee(agreement.payer)) {
      return null;
    }
    if (agreement.feeMode === 'AGREED') {
      const revised = await this.agreements.reviseAddressFee(context, delivery.deliveryId, delivery.feeVnd, newFeeVnd, driverId, nowMs, 'Phí giao theo địa chỉ mới, khách và shipper đã thấy phí trước khi đồng ý');
      return revised ? newFeeVnd : null;
    }
    if (agreement.feeMode === 'STANDARD' && agreement.status === 'ACCEPTED') {
      await this.updateStandardAddressFee(context, delivery.deliveryId, newFeeVnd);
      return newFeeVnd;
    }
    return null;
  }

  async #lockActiveDelivery(context: TransactionContext, orderId: string): Promise<void> {
    const peeked = (await this.deliveries.listOfOrder(context, orderId)).find((d) => ACTIVE_STATES.includes(d.state));
    if (peeked !== undefined) {
      await this.#lockInPickupOrder(context, peeked.deliveryId);
    }
  }

  async #lockInPickupOrder(context: TransactionContext, deliveryId: string): Promise<DeliveryRow | undefined> {
    const seen = await this.deliveries.findActiveAssignment(context, deliveryId);
    if (seen !== undefined) {
      await this.drivers.shareById(context, seen.driverId);
    }
    const delivery = await this.deliveries.lockById(context, deliveryId);
    if (delivery !== undefined && (await this.deliveries.findActiveAssignment(context, deliveryId))?.driverId !== seen?.driverId) {
      throw new AppError('DELIVERY_STATE_CONFLICT');
    }
    return delivery;
  }

  async requestOrderChange(
    principal: AuthPrincipal,
    orderId: string,
    input: CreateAddressChangeInput,
    key: string | readonly string[] | undefined,
    requestId: string,
  ): Promise<IdempotentOutcome> {
    return this.executor.execute(
      {
        scopeType: 'user',
        scopeId: principal.userId,
        operationId: ADDRESS_CHANGE_OPERATIONS.orderRequest,
        idempotencyKey: key,
        logicalRequest: { orderId, ...input },
        replay: this.#replay(principal),
      },
      async (context) => {
        await this.actors.customer(context, principal, 'update');
        if ((await this.orders.findById(context, orderId))?.customerUserId !== principal.userId) {
          throw new AppError('ORDER_NOT_FOUND');
        }
        await this.#lockActiveDelivery(context, orderId);
        const order = await this.orders.lockById(context, orderId);
        if (order === undefined || order.customerUserId !== principal.userId) {
          throw new AppError('ORDER_NOT_FOUND');
        }
        if (isEnded(order.status)) {
          throw new AppError('ORDER_STATE_CONFLICT');
        }
        if (order.status !== 'PREPARING') {
          throw new AppError('ORDER_NOT_CONFIRMED');
        }
        if (order.version !== input.expectedVersion) {
          throw new AppError('VERSION_CONFLICT');
        }

        const nowMs = await freshClockMs(context);
        const allDeliveries = await this.deliveries.listOfOrder(context, orderId);
        const running = allDeliveries.find((d) => ACTIVE_STATES.includes(d.state));

        if (running !== undefined && (running.pickedUpAtMs !== null || ['picked_up', 'delivering', 'completed', 'failed'].includes(running.state))) {
          throw new AppError('CANNOT_CHANGE_AFTER_PICKUP');
        }

        const existingPending = await this.addressChangeRepo.lockActiveByOrderId(context, orderId);
        if (existingPending !== undefined) {
          if (nowMs >= existingPending.expiresAtMs) {
            await this.addressChangeRepo.resolve(context, existingPending.changeRequestId, 'EXPIRED', null, 'Hết hạn phản hồi', existingPending.version);
          } else {
            throw new AppError('ADDRESS_CHANGE_ALREADY_PENDING');
          }
        }

        const { originalFeeVnd, originalDistanceM, newLat, newLng, newDistanceM, newFeeVnd, feeDifferenceVnd, newRouteSnapshotId } = await this.#quoteOrderChange(context, order, running, input, true);

        let targetActor: AddressChangeTargetActor = 'SHOP';
        let targetDriverId: string | null = null;
        if (running !== undefined && ['accepted', 'location_confirmed'].includes(running.state)) {
          const activeAssignment = await this.deliveries.findActiveAssignment(context, running.deliveryId);
          if (activeAssignment !== undefined) {
            targetActor = 'SHIPPER';
            targetDriverId = activeAssignment.driverId;
          }
        }

        const changeRequestId = randomUUID();
        const expiresAtMs = nowMs + ADDRESS_CHANGE_EXPIRY_MS;

        const newReq: NewAddressChangeRequest = {
          changeRequestId,
          orderId,
          deliveryId: running?.deliveryId ?? null,
          source: 'ORDER',
          requestedBy: principal.userId,
          status: 'PENDING',
          targetActor,
          targetDriverId,
          originalRecipientName: order.recipientName,
          originalRecipientPhone: order.recipientPhone,
          originalAddressText: order.addressText,
          originalLat: order.addressLat,
          originalLng: order.addressLng,
          originalFeeVnd,
          originalDistanceM,
          newRecipientName: input.recipientName,
          newRecipientPhone: input.recipientPhone,
          newAddressText: input.addressText,
          newLat,
          newLng,
          newFeeVnd,
          newDistanceM,
          newRouteSnapshotId,
          feeDifferenceVnd,
          note: input.note,
          expiresAtMs,
          orderVersion: order.version,
          deliveryVersion: running?.version ?? null,
          customerSeenFeeVnd: requesterPaysFee(running?.feePayer) ? (input.seenFeeVnd ?? null) : null,
        };

        await this.addressChangeRepo.insert(context, newReq);

        await this.orderRecorder.record(context, {
          order,
          type: 'address_change_requested',
          actorType: 'CUSTOMER',
          actorId: principal.userId,
          note: input.note,
          details: {
            change_request_id: changeRequestId,
            new_address: input.addressText,
            target_actor: targetActor,
            ...(newLat === null || newLng === null ? { fee_unpriced: true } : {}),
          },
          operation: ADDRESS_CHANGE_OPERATIONS.orderRequest,
          requestId,
        });

        const created = await this.addressChangeRepo.findById(context, changeRequestId);
        const freshOrder = (await this.orders.findById(context, orderId))!;
        const orderView = await this.orderViews.forCustomer(context, freshOrder, true);
        return {
          status: 200,
          replayGuard: { user_id: principal.userId },
          payload: {
            ...orderView,
            address_change_request: addressChangeView(created, nowMs),
          },
        };
      },
    );
  }

  async previewOrderChange(principal: AuthPrincipal, orderId: string, input: CreateAddressChangeInput): Promise<JsonObject> {
    return this.transactions.withTransaction(async (context) => {
      await this.actors.customer(context, principal, 'update');
      const order = await this.orders.findById(context, orderId);
      if (order === undefined || order.customerUserId !== principal.userId) {
        throw new AppError('ORDER_NOT_FOUND');
      }
      if (isEnded(order.status)) {
        throw new AppError('ORDER_STATE_CONFLICT');
      }
      if (order.status !== 'PREPARING') {
        throw new AppError('ORDER_NOT_CONFIRMED');
      }
      const running = (await this.deliveries.listOfOrder(context, orderId)).find((d) => ACTIVE_STATES.includes(d.state));
      if (running !== undefined && (running.pickedUpAtMs !== null || ['picked_up', 'delivering', 'completed', 'failed'].includes(running.state))) {
        throw new AppError('CANNOT_CHANGE_AFTER_PICKUP');
      }
      return previewView(await this.#quoteOrderChange(context, order, running, input, false), running?.feePayer);
    });
  }

  async previewDeliveryChange(principal: AuthPrincipal, deliveryId: string, input: CreateAddressChangeInput): Promise<JsonObject> {
    return this.transactions.withTransaction(async (context) => {
      await this.actors.customer(context, principal, 'update');
      const delivery = await this.deliveries.findById(context, deliveryId);
      if (delivery === undefined || delivery.requestedBy !== principal.userId || delivery.source !== 'CUSTOMER') {
        throw new AppError('DELIVERY_NOT_FOUND');
      }
      if (['completed', 'failed', 'cancelled_by_merchant', 'cancelled_by_system', 'search_stopped'].includes(delivery.state)) {
        throw new AppError('DELIVERY_STATE_CONFLICT');
      }
      if (delivery.pickedUpAtMs !== null || ['picked_up', 'delivering'].includes(delivery.state)) {
        throw new AppError('CANNOT_CHANGE_AFTER_PICKUP');
      }
      return previewView(await this.#quoteDeliveryChange(context, delivery, input, false), delivery.feePayer);
    });
  }

  async decideOrderChange(
    principal: AuthPrincipal,
    orderId: string,
    input: DecideAddressChangeInput,
    key: string | readonly string[] | undefined,
    requestId: string,
  ): Promise<IdempotentOutcome> {
    return this.executor.execute(
      {
        scopeType: 'user',
        scopeId: principal.userId,
        operationId: ADDRESS_CHANGE_OPERATIONS.orderDecide,
        idempotencyKey: key,
        logicalRequest: { orderId, ...input },
        replay: {
          kind: 'sensitive',
          authorize: async (context, guard) => {
            if (guard.user_id !== principal.userId || typeof guard.delivery_id === 'string') {
              throw new AppError('ADDRESS_CHANGE_NOT_PERMITTED');
            }
            const { shop } = await this.#shopDecider(context, principal);
            if (!(await this.orders.findOfShop(context, orderId, shop.shopId))) throw new AppError('ORDER_NOT_FOUND');
            return true;
          },
        },
      },
      async (context) => {
        const { shop } = await this.#shopDecider(context, principal);
        if ((await this.orders.findById(context, orderId))?.shopId !== shop.shopId) {
          throw new AppError('ORDER_NOT_FOUND');
        }
        await this.#lockActiveDelivery(context, orderId);
        const order = await this.orders.lockById(context, orderId);
        if (order === undefined || order.shopId !== shop.shopId) {
          throw new AppError('ORDER_NOT_FOUND');
        }
        if (isEnded(order.status)) {
          throw new AppError('ORDER_STATE_CONFLICT');
        }
        if (order.status !== 'PREPARING') {
          throw new AppError('ORDER_NOT_CONFIRMED');
        }

        const allDeliveries = await this.deliveries.listOfOrder(context, orderId);
        const running = allDeliveries.find((d) => ACTIVE_STATES.includes(d.state));
        const activeAssignment = running ? await this.deliveries.findActiveAssignment(context, running.deliveryId) : undefined;
        if (activeAssignment !== undefined && ['accepted', 'location_confirmed'].includes(running!.state)) {
          throw new AppError('ROLE_NOT_AVAILABLE');
        }

        const replayGuard: JsonObject = { user_id: principal.userId };

        let req = await this.addressChangeRepo.lockActiveByOrderId(context, orderId);
        if (req === undefined && running !== undefined) {
          req = await this.addressChangeRepo.lockActiveByDeliveryId(context, running.deliveryId);
        }
        if (req === undefined) {
          throw new AppError('ADDRESS_CHANGE_NOT_FOUND');
        }
        if (req.version !== input.expectedVersion || (input.changeRequestId !== undefined && req.changeRequestId !== input.changeRequestId)) {
          throw new AppError('VERSION_CONFLICT');
        }

        const nowMs = await freshClockMs(context);
        if (nowMs >= req.expiresAtMs) {
          const resolved = await this.addressChangeRepo.resolve(context, req.changeRequestId, 'EXPIRED', null, 'Hết hạn phản hồi', req.version);
          if (!resolved) {
            throw new AppError('VERSION_CONFLICT');
          }
          const updated = await this.addressChangeRepo.findById(context, req.changeRequestId);
          const freshOrder = (await this.orders.findById(context, orderId))!;
          const orderView = await this.orderViews.forShop(context, freshOrder, true);
          return {
            status: 200,
            replayGuard,
            payload: {
              ...orderView,
              address_change_request: addressChangeView(updated, nowMs),
            },
          };
        }

        if (running !== undefined && (running.pickedUpAtMs !== null || ['picked_up', 'delivering', 'completed', 'failed'].includes(running.state))) {
          const resolved = await this.addressChangeRepo.resolve(context, req.changeRequestId, 'EXPIRED', null, 'Hàng đã được lấy', req.version);
          if (!resolved) {
            throw new AppError('VERSION_CONFLICT');
          }
          const updated = await this.addressChangeRepo.findById(context, req.changeRequestId);
          const freshOrder = (await this.orders.findById(context, orderId))!;
          const orderView = await this.orderViews.forShop(context, freshOrder, true);
          return {
            status: 200,
            replayGuard,
            payload: {
              ...orderView,
              address_change_request: addressChangeView(updated, nowMs),
            },
          };
        }

        if (!input.accept) {
          const resolved = await this.addressChangeRepo.resolve(context, req.changeRequestId, 'REJECTED', principal.userId, input.reason, req.version);
          if (!resolved) {
            throw new AppError('VERSION_CONFLICT');
          }

          await this.orderRecorder.record(context, {
            order,
            type: 'address_change_rejected',
            actorType: req.targetActor === 'SHOP' ? 'SHOP' : 'SYSTEM',
            actorId: principal.userId,
            note: input.reason,
            details: {
              change_request_id: req.changeRequestId,
              rejected_by: req.targetActor,
              reason: input.reason,
            },
            operation: ADDRESS_CHANGE_OPERATIONS.orderDecide,
            requestId,
          });

          const updated = await this.addressChangeRepo.findById(context, req.changeRequestId);
          const freshOrder = (await this.orders.findById(context, orderId))!;
          const orderView = await this.orderViews.forShop(context, freshOrder, true);
          return {
            status: 200,
            replayGuard,
            payload: {
              ...orderView,
              address_change_request: addressChangeView(updated, nowMs),
            },
          };
        }

        const resolved = await this.addressChangeRepo.resolve(context, req.changeRequestId, 'ACCEPTED', principal.userId, null, req.version);
        if (!resolved) {
          throw new AppError('VERSION_CONFLICT');
        }

        await context.query("SELECT set_config('app.address_change_in_progress', 'on', true)");

        const agreement = running ? await this.agreements.readByDelivery(context, running.deliveryId) : undefined;
        const moved = !coordsEqual(req.newLat, req.newLng, req.originalLat, req.originalLng);
        const feeKnown = moved && req.newFeeVnd !== null && req.newDistanceM !== null;
        const agreedReprice =
          feeKnown &&
          running !== undefined &&
          agreement?.feeMode === 'AGREED' &&
          req.newFeeVnd !== running.feeVnd &&
          (await this.deliveries.findActiveAssignment(context, running.deliveryId)) === undefined;
        const agreedApplied = agreedReprice && (await this.agreements.applyAddressFee(context, running.deliveryId, req.newFeeVnd as number, nowMs, 'Phí giao theo địa chỉ mới đã được duyệt'));
        const feeToApply = feeKnown && (agreement?.feeMode !== 'AGREED' || agreedApplied) ? req.newFeeVnd : null;
        const quoteToApply = feeToApply === null ? null : Math.max(0, feeToApply - await this.#tipOf(context, order));

        await context.query(
          `UPDATE app.orders
           SET recipient_name = $1, recipient_phone = $2, address_text = $3, address_lat = $4, address_lng = $5,
               fee_estimate_distance_m = $6,
               fee_estimate_vnd = COALESCE($7, fee_estimate_vnd),
               route_snapshot_id = $9::uuid,
               version = version + 1, updated_at = clock_timestamp()
           WHERE order_id = $8`,
          [
            req.newRecipientName,
            req.newRecipientPhone,
            req.newAddressText,
            req.newLat,
            req.newLng,
            req.newDistanceM,
            feeToApply,
            orderId,
            req.newRouteSnapshotId,
          ],
        );

        if (running !== undefined) {
          await context.query(
            `UPDATE app.deliveries
             SET recipient_name = $1, recipient_phone = $2, dropoff_address_text = $3,
                 dropoff_area_text = $4, dropoff_lat = $5, dropoff_lng = $6,
                 route_distance_m = $7,
                 fee_vnd = COALESCE($8, fee_vnd),
                 route_snapshot_id = $10::uuid,
                 version = version + 1, updated_at = clock_timestamp()
             WHERE delivery_id = $9`,
            [
              req.newRecipientName,
              req.newRecipientPhone,
              req.newAddressText,
              dropoffAreaOf(req.newAddressText),
              req.newLat,
              req.newLng,
              req.newDistanceM,
              feeToApply,
              running.deliveryId,
              req.newRouteSnapshotId,
            ],
          );
          if (feeToApply !== null && !agreedApplied) {
            await this.updateStandardAddressFee(context, running.deliveryId, feeToApply);
          }
        }

        const freshOrder = (await this.orders.findById(context, orderId))!;
        await this.orderRecorder.record(context, {
          order: freshOrder,
          type: 'address_change_accepted',
          actorType: req.targetActor === 'SHOP' ? 'SHOP' : 'SYSTEM',
          actorId: principal.userId,
          note: 'Địa chỉ giao hàng đã được cập nhật',
          details: {
            change_request_id: req.changeRequestId,
            accepted_by: req.targetActor,
            new_address: req.newAddressText,
            ...(quoteToApply === null ? {} : { quote_fee_vnd: quoteToApply }),
          },
          operation: ADDRESS_CHANGE_OPERATIONS.orderDecide,
          requestId,
        });

        const updated = await this.addressChangeRepo.findById(context, req.changeRequestId);
        const recorded = (await this.orders.findById(context, orderId))!;
        const orderView = await this.orderViews.forShop(context, recorded, true);
        return {
          status: 200,
          replayGuard,
          payload: {
            ...orderView,
            address_change_request: addressChangeView(updated, nowMs),
          },
        };
      },
    );
  }

  async cancelOrderChange(
    principal: AuthPrincipal,
    orderId: string,
    input: CancelAddressChangeInput,
    key: string | readonly string[] | undefined,
    requestId: string,
  ): Promise<IdempotentOutcome> {
    return this.executor.execute(
      {
        scopeType: 'user',
        scopeId: principal.userId,
        operationId: ADDRESS_CHANGE_OPERATIONS.orderCancel,
        idempotencyKey: key,
        logicalRequest: { orderId, ...input },
        replay: this.#replay(principal),
      },
      async (context) => {
        await this.actors.customer(context, principal, 'update');
        const order = await this.orders.lockById(context, orderId);
        if (order === undefined || order.customerUserId !== principal.userId) {
          throw new AppError('ORDER_NOT_FOUND');
        }

        let req = await this.addressChangeRepo.lockActiveByOrderId(context, orderId);
        if (req === undefined) {
          const allDeliveries = await this.deliveries.listOfOrder(context, orderId);
          const running = allDeliveries.find((d) => ACTIVE_STATES.includes(d.state));
          if (running !== undefined) {
            req = await this.addressChangeRepo.lockActiveByDeliveryId(context, running.deliveryId);
          }
        }
        if (req === undefined) {
          throw new AppError('ADDRESS_CHANGE_NOT_FOUND');
        }
        if (req.requestedBy !== principal.userId) {
          throw new AppError('ADDRESS_CHANGE_NOT_PERMITTED');
        }
        if (req.version !== input.expectedVersion || (input.changeRequestId !== undefined && req.changeRequestId !== input.changeRequestId)) {
          throw new AppError('VERSION_CONFLICT');
        }

        const nowMs = await freshClockMs(context);
        if (nowMs >= req.expiresAtMs) {
          const resolved = await this.addressChangeRepo.resolve(context, req.changeRequestId, 'EXPIRED', null, 'Hết hạn phản hồi', req.version);
          if (!resolved) {
            throw new AppError('VERSION_CONFLICT');
          }
          const updated = await this.addressChangeRepo.findById(context, req.changeRequestId);
          const freshOrder = (await this.orders.findById(context, orderId))!;
          const orderView = await this.orderViews.forCustomer(context, freshOrder, true);
          return {
            status: 200,
            replayGuard: { user_id: principal.userId },
            payload: {
              ...orderView,
              address_change_request: addressChangeView(updated, nowMs),
            },
          };
        }

        const resolved = await this.addressChangeRepo.resolve(context, req.changeRequestId, 'CANCELLED', principal.userId, 'Khách hủy yêu cầu đổi địa chỉ', req.version);
        if (!resolved) {
          throw new AppError('VERSION_CONFLICT');
        }

        await this.orderRecorder.record(context, {
          order,
          type: 'address_change_cancelled',
          actorType: 'CUSTOMER',
          actorId: principal.userId,
          note: 'Khách đã hủy yêu cầu đổi địa chỉ',
          details: { change_request_id: req.changeRequestId },
          operation: ADDRESS_CHANGE_OPERATIONS.orderCancel,
          requestId,
        });

        const updated = await this.addressChangeRepo.findById(context, req.changeRequestId);
        const freshOrder = (await this.orders.findById(context, orderId))!;
        const orderView = await this.orderViews.forCustomer(context, freshOrder, true);
        return {
          status: 200,
          replayGuard: { user_id: principal.userId },
          payload: {
            ...orderView,
            address_change_request: addressChangeView(updated, nowMs),
          },
        };
      },
    );
  }

  async requestDeliveryChange(
    principal: AuthPrincipal,
    deliveryId: string,
    input: CreateAddressChangeInput,
    key: string | readonly string[] | undefined,
    requestId: string,
  ): Promise<IdempotentOutcome> {
    return this.executor.execute(
      {
        scopeType: 'user',
        scopeId: principal.userId,
        operationId: ADDRESS_CHANGE_OPERATIONS.deliveryRequest,
        idempotencyKey: key,
        logicalRequest: { deliveryId, ...input },
        replay: this.#replay(principal),
      },
      async (context) => {
        await this.actors.customer(context, principal, 'update');
        const delivery = await this.#lockInPickupOrder(context, deliveryId);
        if (delivery === undefined || delivery.requestedBy !== principal.userId) {
          throw new AppError('DELIVERY_NOT_FOUND');
        }
        if (delivery.source !== 'CUSTOMER') {
          throw new AppError('DELIVERY_STATE_CONFLICT');
        }
        if (['completed', 'failed', 'cancelled_by_merchant', 'cancelled_by_system', 'search_stopped'].includes(delivery.state)) {
          throw new AppError('DELIVERY_STATE_CONFLICT');
        }
        if (delivery.pickedUpAtMs !== null || ['picked_up', 'delivering'].includes(delivery.state)) {
          throw new AppError('CANNOT_CHANGE_AFTER_PICKUP');
        }
        if (delivery.version !== input.expectedVersion) {
          throw new AppError('VERSION_CONFLICT');
        }

        const nowMs = await freshClockMs(context);
        const existingPending = await this.addressChangeRepo.lockActiveByDeliveryId(context, deliveryId);
        if (existingPending !== undefined) {
          if (nowMs >= existingPending.expiresAtMs) {
            await this.addressChangeRepo.resolve(context, existingPending.changeRequestId, 'EXPIRED', null, 'Hết hạn phản hồi', existingPending.version);
          } else {
            throw new AppError('ADDRESS_CHANGE_ALREADY_PENDING');
          }
        }

        const { newLat, newLng, newDistanceM, newFeeVnd, feeDifferenceVnd, newRouteSnapshotId } = await this.#quoteDeliveryChange(context, delivery, input, true);

        const activeAssignment = await this.deliveries.findActiveAssignment(context, deliveryId);
        const hasShipper = activeAssignment !== undefined && ['accepted', 'location_confirmed'].includes(delivery.state);

        const changeRequestId = randomUUID();
        const expiresAtMs = nowMs + ADDRESS_CHANGE_EXPIRY_MS;

        if (!hasShipper) {
          const agreement = await this.agreements.readByDelivery(context, deliveryId);
          const isAgreed = agreement?.feeMode === 'AGREED';
          const feeToApply = !isAgreed && newFeeVnd !== null && newDistanceM !== null ? newFeeVnd : null;

          await context.query("SELECT set_config('app.address_change_in_progress', 'on', true)");
          await context.query(
            `UPDATE app.deliveries
             SET recipient_name = $1, recipient_phone = $2, dropoff_address_text = $3,
                 dropoff_area_text = $4, dropoff_lat = $5, dropoff_lng = $6,
                 route_distance_m = $7,
                 fee_vnd = COALESCE($8, fee_vnd),
                 route_snapshot_id = $10::uuid,
                 version = version + 1, updated_at = clock_timestamp()
             WHERE delivery_id = $9`,
            [
              input.recipientName,
              input.recipientPhone,
              input.addressText,
              dropoffAreaOf(input.addressText),
              newLat,
              newLng,
              newDistanceM,
              feeToApply,
              deliveryId,
              newRouteSnapshotId,
            ],
          );

          if (feeToApply !== null && !coordsEqual(newLat, newLng, delivery.dropoffLat, delivery.dropoffLng)) {
            await this.updateStandardAddressFee(context, deliveryId, feeToApply);
          }

          const updatedDelivery = (await this.deliveries.findById(context, deliveryId))!;
          await this.deliveryRecorder.record(context, {
            delivery: updatedDelivery,
            type: 'address_changed',
            actorType: 'CUSTOMER',
            actorId: principal.userId,
            note: input.note ?? 'Khách cập nhật địa chỉ giao hàng',
            operation: ADDRESS_CHANGE_OPERATIONS.deliveryRequest,
            requestId,
          });

          const newReq: NewAddressChangeRequest = {
            changeRequestId,
            orderId: null,
            deliveryId,
            source: 'CUSTOMER',
            requestedBy: principal.userId,
            status: 'ACCEPTED',
            targetActor: 'SHOP',
            targetDriverId: null,
            originalRecipientName: delivery.recipientName,
            originalRecipientPhone: delivery.recipientPhone,
            originalAddressText: delivery.dropoffAddressText,
            originalLat: delivery.dropoffLat,
            originalLng: delivery.dropoffLng,
            originalFeeVnd: delivery.feeVnd,
            originalDistanceM: delivery.routeDistanceM,
            newRecipientName: input.recipientName,
            newRecipientPhone: input.recipientPhone,
            newAddressText: input.addressText,
            newLat,
            newLng,
            newFeeVnd,
            newDistanceM,
            newRouteSnapshotId,
            feeDifferenceVnd,
            note: input.note,
            expiresAtMs,
            orderVersion: null,
            deliveryVersion: delivery.version,
          };
          await this.addressChangeRepo.insert(context, newReq);
          await this.addressChangeRepo.resolve(context, changeRequestId, 'ACCEPTED', principal.userId, null, 1);

          const finalReq = await this.addressChangeRepo.findById(context, changeRequestId);
          const freshDelivery = (await this.deliveries.findById(context, deliveryId))!;
          const deliveryView = await this.deliveryViews.forCustomer(context, freshDelivery, nowMs);
          return {
            status: 200,
            replayGuard: { user_id: principal.userId },
            payload: {
              ...deliveryView,
              delivery: deliveryView,
              address_change_request: addressChangeView(finalReq, nowMs),
            },
          };
        }

        const newReq: NewAddressChangeRequest = {
          changeRequestId,
          orderId: null,
          deliveryId,
          source: 'CUSTOMER',
          requestedBy: principal.userId,
          status: 'PENDING',
          targetActor: 'SHIPPER',
          targetDriverId: activeAssignment.driverId,
          originalRecipientName: delivery.recipientName,
          originalRecipientPhone: delivery.recipientPhone,
          originalAddressText: delivery.dropoffAddressText,
          originalLat: delivery.dropoffLat,
          originalLng: delivery.dropoffLng,
          originalFeeVnd: delivery.feeVnd,
          originalDistanceM: delivery.routeDistanceM,
          newRecipientName: input.recipientName,
          newRecipientPhone: input.recipientPhone,
          newAddressText: input.addressText,
          newLat,
          newLng,
          newFeeVnd,
          newDistanceM,
          newRouteSnapshotId,
          feeDifferenceVnd,
          note: input.note,
          expiresAtMs,
          orderVersion: null,
          deliveryVersion: delivery.version,
          customerSeenFeeVnd: requesterPaysFee(delivery.feePayer) ? (input.seenFeeVnd ?? null) : null,
        };
        await this.addressChangeRepo.insert(context, newReq);

        await this.deliveryRecorder.record(context, {
          delivery,
          type: 'address_change_requested',
          actorType: 'CUSTOMER',
          actorId: principal.userId,
          driverId: activeAssignment.driverId,
          assignmentId: activeAssignment.assignmentId,
          note: input.note,
          operation: ADDRESS_CHANGE_OPERATIONS.deliveryRequest,
          requestId,
        });

        const created = await this.addressChangeRepo.findById(context, changeRequestId);
        const freshDelivery = (await this.deliveries.findById(context, deliveryId))!;
        const deliveryView = await this.deliveryViews.forCustomer(context, freshDelivery, nowMs);
        return {
          status: 200,
          replayGuard: { user_id: principal.userId },
          payload: {
            ...deliveryView,
            delivery: deliveryView,
            address_change_request: addressChangeView(created, nowMs),
          },
        };
      },
    );
  }

  async decideDeliveryChange(
    principal: AuthPrincipal,
    deliveryId: string,
    input: DecideAddressChangeInput,
    key: string | readonly string[] | undefined,
    requestId: string,
  ): Promise<IdempotentOutcome> {
    return this.executor.execute(
      {
        scopeType: 'user',
        scopeId: principal.userId,
        operationId: ADDRESS_CHANGE_OPERATIONS.deliveryDecide,
        idempotencyKey: key,
        logicalRequest: { deliveryId, ...input },
        replay: {
          kind: 'sensitive',
          authorize: async (context, guard) => {
            const { driver } = await this.actors.shipperWriter(context, principal, { acceptNew: false });
            if (guard.user_id !== principal.userId ||
                !(await this.deliveries.lockById(context, deliveryId)) ||
                !(await this.deliveries.mayReplayAssignment(context, deliveryId, driver.driverId, guard.assignment_id))) {
              throw new AppError('ADDRESS_CHANGE_NOT_PERMITTED');
            }
            return true;
          },
        },
      },
      async (context) => {
        const { driver } = await this.actors.shipperWriter(context, principal, { acceptNew: false });
        const delivery = await this.deliveries.lockById(context, deliveryId);
        if (delivery === undefined) {
          throw new AppError('DELIVERY_NOT_FOUND');
        }
        if (delivery.orderId !== null) {
          await this.orders.lockById(context, delivery.orderId);
        }
        if (['completed', 'failed', 'cancelled_by_merchant', 'cancelled_by_system', 'search_stopped'].includes(delivery.state)) {
          throw new AppError('DELIVERY_STATE_CONFLICT');
        }

        const activeAssignment = await this.deliveries.findActiveAssignment(context, deliveryId);
        const currentDriverId = activeAssignment !== undefined && ['accepted', 'location_confirmed'].includes(delivery.state)
          ? activeAssignment.driverId
          : null;

        if (activeAssignment === undefined || currentDriverId === null || driver.driverId !== currentDriverId) {
          throw new AppError('ADDRESS_CHANGE_NOT_PERMITTED');
        }

        let req = await this.addressChangeRepo.lockActiveByDeliveryId(context, deliveryId);
        if (req === undefined && delivery.orderId !== null) {
          req = await this.addressChangeRepo.lockActiveByOrderId(context, delivery.orderId);
        }
        if (req === undefined) {
          throw new AppError('ADDRESS_CHANGE_NOT_FOUND');
        }
        if (req.version !== input.expectedVersion || (input.changeRequestId !== undefined && req.changeRequestId !== input.changeRequestId)) {
          throw new AppError('VERSION_CONFLICT');
        }

        const nowMs = await freshClockMs(context);
        if (nowMs >= req.expiresAtMs) {
          const resolved = await this.addressChangeRepo.resolve(context, req.changeRequestId, 'EXPIRED', null, 'Hết hạn phản hồi', req.version);
          if (!resolved) {
            throw new AppError('VERSION_CONFLICT');
          }
          const updated = await this.addressChangeRepo.findById(context, req.changeRequestId);
          const deliveryView = await this.deliveryViews.forShipper(context, delivery, activeAssignment, nowMs);
          return {
            status: 200,
            replayGuard: { user_id: principal.userId, assignment_id: activeAssignment.assignmentId },
            payload: {
              ...deliveryView,
              delivery: deliveryView,
              address_change_request: addressChangeView(updated, nowMs),
            },
          };
        }

        if (delivery.pickedUpAtMs !== null || ['picked_up', 'delivering'].includes(delivery.state)) {
          const resolved = await this.addressChangeRepo.resolve(context, req.changeRequestId, 'EXPIRED', null, 'Hàng đã được lấy', req.version);
          if (!resolved) {
            throw new AppError('VERSION_CONFLICT');
          }
          const updated = await this.addressChangeRepo.findById(context, req.changeRequestId);
          const deliveryView = await this.deliveryViews.forShipper(context, delivery, activeAssignment, nowMs);
          return {
            status: 200,
            replayGuard: { user_id: principal.userId, assignment_id: activeAssignment.assignmentId },
            payload: {
              ...deliveryView,
              delivery: deliveryView,
              address_change_request: addressChangeView(updated, nowMs),
            },
          };
        }

        const linkedOrderId = req.orderId ?? delivery.orderId;

        if (!input.accept) {
          const resolved = await this.addressChangeRepo.resolve(context, req.changeRequestId, 'REJECTED', principal.userId, input.reason, req.version);
          if (!resolved) {
            throw new AppError('VERSION_CONFLICT');
          }

          await this.deliveryRecorder.record(context, {
            delivery,
            type: 'address_change_rejected',
            actorType: 'SHIPPER',
            actorId: principal.userId,
            driverId: driver.driverId,
            note: input.reason,
            operation: ADDRESS_CHANGE_OPERATIONS.deliveryDecide,
            requestId,
          });

          if (linkedOrderId !== null) {
            const currentOrder = await this.orders.findById(context, linkedOrderId);
            if (currentOrder !== undefined) {
              await this.orderRecorder.record(context, {
                order: currentOrder,
                type: 'address_change_rejected',
                actorType: 'SYSTEM',
                actorId: principal.userId,
                note: input.reason,
                details: {
                  change_request_id: req.changeRequestId,
                  rejected_by: 'SHIPPER',
                  driver_id: driver.driverId,
                  reason: input.reason,
                },
                operation: ADDRESS_CHANGE_OPERATIONS.deliveryDecide,
                requestId,
              });
            }
          }

          const updated = await this.addressChangeRepo.findById(context, req.changeRequestId);
          const deliveryView = await this.deliveryViews.forShipper(context, delivery, activeAssignment, nowMs);
          return {
            status: 200,
            replayGuard: { user_id: principal.userId, assignment_id: activeAssignment.assignmentId },
            payload: {
              ...deliveryView,
              delivery: deliveryView,
              address_change_request: addressChangeView(updated, nowMs),
            },
          };
        }

        const resolved = await this.addressChangeRepo.resolve(context, req.changeRequestId, 'ACCEPTED', principal.userId, null, req.version, input.seenFeeVnd ?? null);
        if (!resolved) {
          throw new AppError('VERSION_CONFLICT');
        }

        await context.query("SELECT set_config('app.address_change_in_progress', 'on', true)");
        const newFeeApplied = await this.applySeenFee(context, delivery, req, input.seenFeeVnd ?? null, driver.driverId, nowMs);
        await context.query(
          `UPDATE app.deliveries
           SET recipient_name = $1, recipient_phone = $2, dropoff_address_text = $3,
               dropoff_area_text = $4, dropoff_lat = $5, dropoff_lng = $6,
               route_distance_m = $7,
               fee_vnd = COALESCE($10, fee_vnd),
               route_snapshot_id = $9::uuid,
               version = version + 1, updated_at = clock_timestamp()
           WHERE delivery_id = $8`,
          [
            req.newRecipientName,
            req.newRecipientPhone,
            req.newAddressText,
            dropoffAreaOf(req.newAddressText),
            req.newLat,
            req.newLng,
            req.newDistanceM,
            deliveryId,
            req.newRouteSnapshotId,
            newFeeApplied,
          ],
        );

        if (linkedOrderId !== null) {
          await context.query(
            `UPDATE app.orders
             SET recipient_name = $1, recipient_phone = $2, address_text = $3, address_lat = $4, address_lng = $5,
                 fee_estimate_distance_m = $6,
                 fee_estimate_vnd = COALESCE($9, fee_estimate_vnd),
                 route_snapshot_id = $8::uuid,
                 version = version + 1, updated_at = clock_timestamp()
             WHERE order_id = $7`,
            [
              req.newRecipientName,
              req.newRecipientPhone,
              req.newAddressText,
              req.newLat,
              req.newLng,
              req.newDistanceM,
              linkedOrderId,
              req.newRouteSnapshotId,
              newFeeApplied,
            ],
          );

          const freshOrder = (await this.orders.findById(context, linkedOrderId))!;
          const quoteToApply = newFeeApplied === null ? null : Math.max(0, newFeeApplied - (await this.#tipOf(context, freshOrder)));
          await this.orderRecorder.record(context, {
            order: freshOrder,
            type: 'address_change_accepted',
            actorType: 'SYSTEM',
            actorId: principal.userId,
            note: 'Shipper đã đồng ý đổi địa chỉ giao hàng',
            details: {
              change_request_id: req.changeRequestId,
              accepted_by: 'SHIPPER',
              driver_id: driver.driverId,
              new_address: req.newAddressText,
              ...(quoteToApply === null ? {} : { quote_fee_vnd: quoteToApply, new_fee_vnd: newFeeApplied }),
            },
            operation: ADDRESS_CHANGE_OPERATIONS.deliveryDecide,
            requestId,
          });
        }

        const updatedDelivery = (await this.deliveries.findById(context, deliveryId))!;
        await this.deliveryRecorder.record(context, {
          delivery: updatedDelivery,
          type: 'address_change_accepted',
          actorType: 'SHIPPER',
          actorId: principal.userId,
          driverId: driver.driverId,
          note: 'Shipper đã đồng ý đổi địa chỉ giao hàng',
          operation: ADDRESS_CHANGE_OPERATIONS.deliveryDecide,
          requestId,
        });

        const updated = await this.addressChangeRepo.findById(context, req.changeRequestId);
        const deliveryView = await this.deliveryViews.forShipper(context, updatedDelivery, activeAssignment, nowMs);
        return {
          status: 200,
          replayGuard: { user_id: principal.userId, assignment_id: activeAssignment.assignmentId },
          payload: {
            ...deliveryView,
            delivery: deliveryView,
            address_change_request: addressChangeView(updated, nowMs),
          },
        };
      },
    );
  }

  async cancelDeliveryChange(
    principal: AuthPrincipal,
    deliveryId: string,
    input: CancelAddressChangeInput,
    key: string | readonly string[] | undefined,
    requestId: string,
  ): Promise<IdempotentOutcome> {
    return this.executor.execute(
      {
        scopeType: 'user',
        scopeId: principal.userId,
        operationId: ADDRESS_CHANGE_OPERATIONS.deliveryCancel,
        idempotencyKey: key,
        logicalRequest: { deliveryId, ...input },
        replay: this.#replay(principal),
      },
      async (context) => {
        await this.actors.customer(context, principal, 'update');
        const delivery = await this.deliveries.lockById(context, deliveryId);
        if (delivery === undefined || !(await this.#isCustomerOfDelivery(context, delivery, principal.userId))) {
          throw new AppError('DELIVERY_NOT_FOUND');
        }

        let req = await this.addressChangeRepo.lockActiveByDeliveryId(context, deliveryId);
        if (req === undefined && delivery.orderId !== null) {
          req = await this.addressChangeRepo.lockActiveByOrderId(context, delivery.orderId);
        }
        if (req === undefined) {
          throw new AppError('ADDRESS_CHANGE_NOT_FOUND');
        }
        if (req.requestedBy !== principal.userId) {
          throw new AppError('ADDRESS_CHANGE_NOT_PERMITTED');
        }
        if (req.version !== input.expectedVersion || (input.changeRequestId !== undefined && req.changeRequestId !== input.changeRequestId)) {
          throw new AppError('VERSION_CONFLICT');
        }

        const nowMs = await freshClockMs(context);
        if (nowMs >= req.expiresAtMs) {
          const resolved = await this.addressChangeRepo.resolve(context, req.changeRequestId, 'EXPIRED', null, 'Hết hạn phản hồi', req.version);
          if (!resolved) {
            throw new AppError('VERSION_CONFLICT');
          }
          const updated = await this.addressChangeRepo.findById(context, req.changeRequestId);
          const freshDelivery = (await this.deliveries.findById(context, deliveryId))!;
          const deliveryView = await this.deliveryViews.forCustomer(context, freshDelivery, nowMs);
          return {
            status: 200,
            replayGuard: { user_id: principal.userId },
            payload: {
              ...deliveryView,
              delivery: deliveryView,
              address_change_request: addressChangeView(updated, nowMs),
            },
          };
        }

        const resolved = await this.addressChangeRepo.resolve(context, req.changeRequestId, 'CANCELLED', principal.userId, 'Khách hủy yêu cầu đổi địa chỉ', req.version);
        if (!resolved) {
          throw new AppError('VERSION_CONFLICT');
        }

        await this.deliveryRecorder.record(context, {
          delivery,
          type: 'address_change_cancelled',
          actorType: 'CUSTOMER',
          actorId: principal.userId,
          note: 'Khách đã hủy yêu cầu đổi địa chỉ',
          operation: ADDRESS_CHANGE_OPERATIONS.deliveryCancel,
          requestId,
        });

        const updated = await this.addressChangeRepo.findById(context, req.changeRequestId);
        const freshDelivery = (await this.deliveries.findById(context, deliveryId))!;
        const deliveryView = await this.deliveryViews.forCustomer(context, freshDelivery, nowMs);
        return {
          status: 200,
          replayGuard: { user_id: principal.userId },
          payload: {
            ...deliveryView,
            delivery: deliveryView,
            address_change_request: addressChangeView(updated, nowMs),
          },
        };
      },
    );
  }

  async getLatestForOrder(context: TransactionContext, orderId: string): Promise<AddressChangeRequestRow | undefined> {
    const list = await this.addressChangeRepo.listByOrderId(context, orderId, 1);
    return list[0];
  }

  async getLatestForDelivery(context: TransactionContext, deliveryId: string): Promise<AddressChangeRequestRow | undefined> {
    const list = await this.addressChangeRepo.listByDeliveryId(context, deliveryId, 1);
    return list[0];
  }
}
