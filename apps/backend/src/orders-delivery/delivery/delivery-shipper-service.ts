import { requireMarketStorage } from '../../platform/database/market-storage';
import { randomUUID } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import { AuthPrincipal } from '../../accounts/auth/auth-principal';
import { AppError, TechnicalError } from '../../platform/common/app-errors';
import { IdempotencyExecutor, IdempotentOutcome, IdempotentResult, JsonObject } from '../../platform/idempotency/idempotency-executor';
import { freshClockMs } from '../../platform/idempotency/idempotency-repository';
import { isCanonicalUuid } from '../../platform/shared/identifiers';
import { EligibilityParametersRepository } from '../shipping-policy/eligibility-parameters-repository';
import { Agreement, AgreementAction, feeAllowsAssignment, revisionIsPending } from '../shipping-policy/shipping-fee-agreement';
import { ShippingFeeAgreementService } from '../shipping-policy/shipping-fee-agreement-service';
import { ShippingEligibilityService } from '../shipping-policy/shipping-eligibility-service';
import { TransactionContext } from '../../platform/transaction/transaction-context';
import { TransactionManager } from '../../platform/transaction/transaction-manager';
import { CommissionHoldService } from '../../finance/wallet/commission-hold-service';
import { CommissionPolicyRepository } from '../../finance/wallet/commission-policy-repository';
import { DELIVERY_SCOPE_TYPE, OPERATIONS } from './delivery-constants';
import { DeliveryActors, ShipperCaller } from './delivery-actors';
import { ORDER_DELIVERY_PORT, OrderDeliveryPort } from './delivery-order-port';
import { DeliveryHandback } from './delivery-handback';
import { DeliveryRecorder } from './delivery-recorder';
import { AssignmentRow, DeliveryPatch, DeliveryRepository, DeliveryRow } from './delivery-repository';
import { originalEtaMs, searchExpired, shipperMayRelease } from './delivery-rules';
import { DestinationInput, LocationInput, ReasonInput, VersionInput } from './delivery-validation';
import { DeliveryViews, feeDeciderOf } from './delivery-views';
import { FREE_COMMISSION_POLICY, ShipperFreeWindow } from '../../platform/config/shipper-free-window';
import { M14RouteClient } from './m14-route-client';
import { ShipperSettlementReader } from '../../finance/shipper-settlement/shipper-settlement-reader';
import { ShipperLocationRepository, shouldShareLocation } from './shipper-location';

const LATE_UPLOAD_AFTER_OFF_MS = 20_000;
import { AddressChangeRepository } from '../address-change/address-change-repository';

const OFFER_LIMIT = 30;
const OFFER_SCAN_PAGES = 10;
const HISTORY_LIMIT = 50;
const HIDDEN_REASONS = ['OUT_OF_SEARCH_RADIUS', 'LOCATION_UNAVAILABLE', 'LOCATION_STALE', 'SHOP_LOCATION_MISSING', 'DELIVERY_NOT_AVAILABLE', 'DELIVERY_SEARCH_EXPIRED'];

@Injectable()
export class DeliveryShipperService {
  constructor(
    private readonly transactions: TransactionManager,
    private readonly executor: IdempotencyExecutor,
    private readonly actors: DeliveryActors,
    private readonly deliveries: DeliveryRepository,
    private readonly views: DeliveryViews,
    private readonly recorder: DeliveryRecorder,
    private readonly handback: DeliveryHandback,
    private readonly agreements: ShippingFeeAgreementService,
    private readonly commission: CommissionHoldService,
    private readonly policies: CommissionPolicyRepository,
    private readonly eligibility: ShippingEligibilityService,
    private readonly parameters: EligibilityParametersRepository,
    private readonly routes: M14RouteClient,
    private readonly locations: ShipperLocationRepository,
    private readonly settlement: ShipperSettlementReader,
    @Inject(ORDER_DELIVERY_PORT) private readonly orders: OrderDeliveryPort,
    private readonly addressChanges: AddressChangeRepository,
    private readonly free: ShipperFreeWindow,
  ) {}

  async offers(principal: AuthPrincipal): Promise<JsonObject> {
    const out: JsonObject[] = [];
    const seen = new Set<string>();
    let after: string | undefined;
    for (let page = 0; page < OFFER_SCAN_PAGES && out.length < OFFER_LIMIT; page += 1) {
      const prep = await this.transactions.withTransaction(async (context) => {
        const caller = await this.actors.shipperReader(context, principal);
        const nowMs = await freshClockMs(context);
        const rows: DeliveryRow[] = [];
        try {
          await this.actors.assertNewWorkAllowed(context, caller.actor.userId);
        } catch (error) {
          if (error instanceof AppError && error.code === 'ACCOUNT_DELETE_PENDING') {
            return { driverId: caller.driver.driverId, nowMs, rows, fetched: 0, last: undefined };
          }
          throw error;
        }
        const fetched = await this.deliveries.listOpenOffers(context, OFFER_LIMIT, after);
        for (const row of fetched) {
          if (seen.has(row.deliveryId)) {
            continue;
          }
          const agreement = await this.agreements.readByDelivery(context, row.deliveryId);
          if (agreement !== undefined && !feeOpenTo(agreement, caller.driver.driverId)) {
            continue;
          }
          rows.push(row);
        }
        return { driverId: caller.driver.driverId, nowMs, rows, fetched: fetched.length, last: fetched[fetched.length - 1] };
      });
      if (prep.last !== undefined) {
        after = prep.last.deliveryId;
      }
      for (const row of prep.rows) {
        seen.add(row.deliveryId);
      }
      if (prep.rows.length > 0) {
        const decisions = await this.eligibility.precheck({ driverId: prep.driverId, deliveryIds: prep.rows.map((row) => row.deliveryId) }, prep.nowMs);
        const visible = await this.transactions.withTransaction(async (context) => {
          const picked: JsonObject[] = [];
          for (let index = 0; index < prep.rows.length; index += 1) {
            const decision = decisions[index];
            const row = prep.rows[index];
            if (decision === undefined || row === undefined || !offerVisible(decision.reasons)) {
              continue;
            }
            picked.push(await this.views.offer(context, row, prep.nowMs, decision, prep.driverId));
          }
          return picked;
        });
        out.push(...visible);
      }
      if (prep.fetched < OFFER_LIMIT) {
        break;
      }
    }
    return { offers: out.slice(0, OFFER_LIMIT) };
  }

  async mine(principal: AuthPrincipal, scope: 'active' | 'history'): Promise<JsonObject> {
    return this.transactions.withTransaction(async (context) => {
      const caller = await this.actors.shipperHolderReader(context, principal);
      const nowMs = await freshClockMs(context);
      const assignments = scope === 'active' ? await this.deliveries.listActiveOfDriver(context, caller.driver.driverId) : await this.deliveries.listEndedOfDriver(context, caller.driver.driverId, HISTORY_LIMIT);
      const out: JsonObject[] = [];
      for (const assignment of assignments) {
        const delivery = await this.deliveries.findById(context, assignment.deliveryId);
        if (delivery !== undefined) {
          out.push(await this.views.forShipper(context, delivery, assignment, nowMs, false));
        }
      }
      return { deliveries: out };
    });
  }

  async read(principal: AuthPrincipal, deliveryId: string): Promise<JsonObject> {
    return this.transactions.withTransaction(async (context) => {
      const caller = await this.actors.shipperHolderReader(context, principal);
      const mine = (await this.deliveries.listAssignments(context, deliveryId)).filter((assignment) => assignment.driverId === caller.driver.driverId);
      const latest = mine[mine.length - 1];
      const delivery = latest === undefined ? undefined : await this.deliveries.findById(context, deliveryId);
      if (latest === undefined || delivery === undefined) {
        throw new AppError('DELIVERY_NOT_FOUND');
      }
      return this.views.forShipper(context, delivery, latest, await freshClockMs(context));
    });
  }

  async reportLocation(principal: AuthPrincipal, input: LocationInput): Promise<JsonObject> {
    return this.transactions.withTransaction(async (context) => {
      const caller = await this.actors.shipperReader(context, principal);
      let lateAfterOff = false;
      if (!shouldShareLocation(caller.driver) && (await freshClockMs(context)) - caller.driver.updatedAtMs < LATE_UPLOAD_AFTER_OFF_MS) {
        const last = await this.locations.find(context, caller.driver.driverId);
        lateAfterOff = last !== undefined && last.ageSeconds * 1000 < LATE_UPLOAD_AFTER_OFF_MS * 3;
      }
      if (!lateAfterOff) {
        await this.locations.upsert(context, caller.driver.driverId, input.lat, input.lng, input.accuracyM);
      }
      const activeWork = await this.settlement.hasActiveWork(context, caller.driver.driverId);
      return { ok: true, intent_online: caller.driver.acceptingDeliveries, has_active_work: activeWork, should_share_location: shouldShareLocation(caller.driver) };
    });
  }

  async accept(principal: AuthPrincipal, deliveryId: string, key: string | readonly string[] | undefined, requestId: string, expectedVersion?: number): Promise<IdempotentOutcome> {
    const pre = await this.transactions.withTransaction(async (context) => {
      const caller = await this.actors.shipperReader(context, principal);
      const delivery = await this.deliveries.findById(context, deliveryId);
      const held = delivery === undefined ? undefined : await this.deliveries.findActiveAssignment(context, deliveryId);
      const location = await this.locations.find(context, caller.driver.driverId);
      const params = await this.parameters.read(context);
      return { driverId: caller.driver.driverId, delivery, mine: held?.driverId === caller.driver.driverId, nowMs: await freshClockMs(context), location, params };
    });
    if (pre.delivery === undefined) {
      throw new AppError('DELIVERY_NOT_FOUND');
    }
    let preview: Awaited<ReturnType<ShippingEligibilityService['preview']>> | undefined;
    let etaMs: number | null = null;
    if (!pre.mine) {
      preview = await this.eligibility.preview({ driverId: pre.driverId, deliveryId }, pre.nowMs);
      etaMs = await this.#originalEta(pre.delivery, pre.location, pre.nowMs, pre.params.pickupServiceSeconds, pre.params.handoffServiceSeconds);
    }
    return this.executor.execute(
      { scopeType: DELIVERY_SCOPE_TYPE, scopeId: principal.userId, operationId: OPERATIONS.accept, idempotencyKey: key, logicalRequest: { delivery_id: deliveryId, ...(expectedVersion === undefined ? {} : { expected_version: expectedVersion }) }, replay: this.#replay(principal, false, { deliveryId, kind: 'assignment' }) },
      async (context) => {
        const caller = await this.actors.shipperWriter(context, principal, { acceptNew: true });
        const driverId = caller.driver.driverId;
        const delivery = await this.deliveries.lockById(context, deliveryId);
        if (delivery === undefined) {
          throw new AppError('DELIVERY_NOT_FOUND');
        }
        const held = await this.deliveries.findActiveAssignment(context, deliveryId);
        if (held !== undefined) {
          if (held.driverId === driverId) {
            return { status: 200, replayGuard: { user_id: caller.actor.userId, assignment_id: held.assignmentId }, payload: await this.views.forShipper(context, delivery, held, await freshClockMs(context)) };
          }
          throw new AppError('DELIVERY_ALREADY_TAKEN');
        }
        await this.actors.assertNewWorkAllowed(context, caller.actor.userId);
        const nowMs = await freshClockMs(context);
        if (delivery.state !== 'waiting_driver') {
          throw new AppError(delivery.state === 'search_stopped' ? 'DELIVERY_SEARCH_EXPIRED' : 'DELIVERY_STATE_CONFLICT');
        }
        if (searchExpired(nowMs, delivery.searchExpiresAtMs)) {
          throw new AppError('DELIVERY_SEARCH_EXPIRED');
        }
        if (expectedVersion !== undefined && delivery.version !== expectedVersion) {
          throw new AppError('VERSION_CONFLICT');
        }
        let current = delivery;
        let agreement = await this.agreements.readByDelivery(context, deliveryId);
        if (agreement !== undefined) {
          if (agreement.feeMode === 'AGREED' && agreement.status === 'PROPOSED') {
            const agreeOutcome = await this.agreements.act(context, {
              agreementId: agreement.agreementId,
              expectedVersion: agreement.version,
              requestId: randomUUID(),
              nowMs,
              action: { type: 'DRIVER_ACCEPT', driverId },
            });
            if (agreeOutcome.kind === 'ok' || agreeOutcome.kind === 'replayed') {
              agreement = agreeOutcome.agreement;
            }
          }
          if (!feeAllowsAssignment(agreement, driverId)) {
            throw new AppError('FEE_NOT_CONFIRMED');
          }
          current = await this.#syncFee(context, current, agreement);
        }
        const decision = await this.eligibility.confirm(context, { driverId, deliveryId }, preview?.route, nowMs);
        if (!decision.eligible) {
          throw new AppError('DELIVERY_NOT_ELIGIBLE');
        }
        const openCount = await this.deliveries.countActiveOfDriver(context, driverId);
        const complete = current.dropoffLat !== null && current.feeVnd !== null;
        if (openCount > 0 && !complete) {
          throw new AppError('DELIVERY_NOT_ELIGIBLE');
        }
        const assignmentId = randomUUID();
        const policy = this.free.isFreeAt(nowMs) ? undefined : await this.policies.current(context);
        const commissionVnd = policy?.amountVnd ?? 0n;
        await this.deliveries.insertAssignment(context, {
          assignmentId,
          deliveryId,
          driverId,
          originalEtaAtMs: etaMs,
          commissionVnd,
          commissionPolicy: policy?.label ?? FREE_COMMISSION_POLICY,
          destinationConfirmed: complete,
          acceptedAtMs: nowMs,
        });
        if (commissionVnd > 0n) {
          const reserved = await this.commission.reserveCommission(context, { driverId, assignmentId, amountVnd: commissionVnd });
          if (reserved.kind === 'insufficient') {
            throw new AppError('DELIVERY_NOT_ELIGIBLE');
          }
        }
        const after = await this.#update(context, current, { state: 'accepted' });
        await this.addressChanges.expirePendingForDelivery(context, current.deliveryId, current.orderId, 'Shipper mới nhận đơn');
        await this.recorder.record(context, { delivery: after, type: 'accepted', actorType: 'SHIPPER', actorId: caller.actor.userId, assignmentId, driverId, operation: OPERATIONS.accept, requestId, metadata: { commission_vnd: Number(commissionVnd) } });
        const assignment = await this.#assignment(context, assignmentId);
        return { status: 200, replayGuard: { user_id: caller.actor.userId, assignment_id: assignmentId }, payload: await this.views.forShipper(context, after, assignment, await freshClockMs(context)) };
      },
    );
  }

  async release(principal: AuthPrincipal, deliveryId: string, input: ReasonInput, key: string | readonly string[] | undefined, requestId: string): Promise<IdempotentOutcome> {
    const outcome = await this.executor.execute(
      {
        scopeType: DELIVERY_SCOPE_TYPE,
        scopeId: principal.userId,
        operationId: OPERATIONS.release,
        idempotencyKey: key,
        logicalRequest: { delivery_id: deliveryId, reason: input.reason, expected_version: input.expectedVersion },
        replay: this.#replay(principal, true),
      },
      async (context) => {
        const { caller, delivery, assignment } = await this.#mine(context, principal, deliveryId, input.expectedVersion, true);
        if (delivery.state === 'delivering' || delivery.state === 'picked_up') {
          throw new AppError('AFTER_PICKUP_NO_CANCEL');
        }
        if (!shipperMayRelease(delivery.state)) {
          throw new AppError('DELIVERY_STATE_CONFLICT');
        }
        const nowMs = await freshClockMs(context);
        const { delivery: after, next } = await this.handback.endTurn(context, delivery, assignment, {
          status: 'CANCELLED_BY_SHIPPER',
          actor: 'SHIPPER',
          reason: input.reason,
          stoppedReason: 'Hết thời gian tìm shipper sau khi shipper hủy nhận',
          nowMs,
        });
        await this.addressChanges.expirePendingForDelivery(context, delivery.deliveryId, delivery.orderId, 'Shipper hủy nhận đơn');
        await this.recorder.record(context, {
          delivery: after,
          type: 'released_by_shipper',
          actorType: 'SHIPPER',
          actorId: caller.actor.userId,
          assignmentId: assignment.assignmentId,
          driverId: caller.driver.driverId,
          note: input.reason,
          operation: OPERATIONS.release,
          requestId,
          metadata: { next_state: next },
        });
        const ended = await this.#assignment(context, assignment.assignmentId);
        return { status: 200, replayGuard: { user_id: caller.actor.userId }, payload: await this.views.forShipper(context, after, ended, nowMs) };
      },
    );
    return redactEndedReplay(outcome);
  }

  feeAgree(principal: AuthPrincipal, deliveryId: string, key: string | readonly string[] | undefined, requestId: string): Promise<IdempotentOutcome> {
    return this.#feeAct(principal, deliveryId, key, requestId, OPERATIONS.feeAgree, (driverId) => ({ type: 'DRIVER_ACCEPT', driverId }), 'fee_agreed', {});
  }

  feeSkip(principal: AuthPrincipal, deliveryId: string, key: string | readonly string[] | undefined, requestId: string): Promise<IdempotentOutcome> {
    return this.#feeAct(principal, deliveryId, key, requestId, OPERATIONS.feeSkip, (driverId) => ({ type: 'DRIVER_SKIP', driverId }), 'fee_skipped', {});
  }

  feeCounter(principal: AuthPrincipal, deliveryId: string, amountVnd: number, key: string | readonly string[] | undefined, requestId: string): Promise<IdempotentOutcome> {
    return this.#executeOffer(
      principal, deliveryId, key, OPERATIONS.feeCounter, { amount_vnd: amountVnd },
      async (context) => {
        const caller = await this.actors.shipperWriter(context, principal, { acceptNew: false });
        const driverId = caller.driver.driverId;
        const delivery = await this.deliveries.lockById(context, deliveryId);
        if (delivery === undefined) {
          throw new AppError('DELIVERY_NOT_FOUND');
        }
        const nowMs = await freshClockMs(context);
        if (delivery.state === 'delivering' || delivery.state === 'picked_up') {
          throw new AppError('FEE_LOCKED');
        }
        const holding = delivery.state === 'accepted' || delivery.state === 'location_confirmed';
        let held: AssignmentRow | undefined;
        if (holding) {
          held = await this.deliveries.lockActiveAssignment(context, deliveryId);
          if (held === undefined || held.driverId !== driverId) {
            throw new AppError('DELIVERY_NOT_FOUND');
          }
        } else if (delivery.state !== 'waiting_driver') {
          throw new AppError(searchExpired(nowMs, delivery.searchExpiresAtMs) ? 'DELIVERY_SEARCH_EXPIRED' : 'DELIVERY_STATE_CONFLICT');
        } else if (caller.driver.status !== 'ACTIVE') {
          throw new AppError('ROLE_NOT_AVAILABLE');
        }
        if (searchExpired(nowMs, delivery.searchExpiresAtMs)) {
          throw new AppError('DELIVERY_SEARCH_EXPIRED');
        }
        const agreement = await this.agreements.readByDelivery(context, deliveryId);
        if (agreement === undefined || (agreement.status === 'ACCEPTED' && !holding && !feeAllowsAssignment(agreement, driverId)) || agreement.status === 'LOCKED') {
          throw new AppError('DELIVERY_STATE_CONFLICT');
        }
        if (!holding) {
          await this.actors.assertNewWorkAllowed(context, caller.actor.userId);
          await this.#requireVisibleOffer(context, deliveryId, driverId, agreement, nowMs);
        }
        const outcome = await this.agreements.act(context, { agreementId: agreement.agreementId, expectedVersion: agreement.version, requestId: randomUUID(), nowMs, action: { type: 'COUNTER', driverId, amountVnd } });
        if (outcome.kind === 'conflict') {
          throw new AppError('VERSION_CONFLICT');
        }
        if (outcome.kind === 'expired') {
          throw new AppError('DELIVERY_SEARCH_EXPIRED');
        }
        if (outcome.kind !== 'ok' && outcome.kind !== 'replayed') {
          throw new AppError('DELIVERY_STATE_CONFLICT');
        }
        const synced = await this.#syncFee(context, delivery, outcome.agreement);
        const after = await this.#update(context, synced, {});
        await this.recorder.record(context, { delivery: after, type: 'fee_countered', actorType: 'SHIPPER', actorId: caller.actor.userId, assignmentId: held?.assignmentId ?? null, driverId, operation: OPERATIONS.feeCounter, requestId, metadata: { agreement_status: outcome.agreement.status, amount_vnd: amountVnd, held: holding } });
        return { status: 200, replayGuard: { user_id: caller.actor.userId }, payload: await this.views.offer(context, after, nowMs, { eligible: true, reasons: [], distanceToShopM: null }, driverId, held !== undefined) };
      },
    );
  }

  async #feeAct(
    principal: AuthPrincipal,
    deliveryId: string,
    key: string | readonly string[] | undefined,
    requestId: string,
    operation: string,
    action: (driverId: string) => AgreementAction,
    change: string,
    extra: JsonObject,
  ): Promise<IdempotentOutcome> {
    return this.#executeOffer(
      principal, deliveryId, key, operation, extra,
      async (context) => {
        const caller = await this.actors.shipperWriter(context, principal, { acceptNew: true });
        await this.actors.assertNewWorkAllowed(context, caller.actor.userId);
        const delivery = await this.deliveries.lockById(context, deliveryId);
        if (delivery === undefined) {
          throw new AppError('DELIVERY_NOT_FOUND');
        }
        const nowMs = await freshClockMs(context);
        if (delivery.state !== 'waiting_driver' || searchExpired(nowMs, delivery.searchExpiresAtMs)) {
          throw new AppError(searchExpired(nowMs, delivery.searchExpiresAtMs) ? 'DELIVERY_SEARCH_EXPIRED' : 'DELIVERY_STATE_CONFLICT');
        }
        const agreement = await this.agreements.readByDelivery(context, deliveryId);
        if (agreement === undefined || agreement.feeMode !== 'AGREED') {
          throw new AppError('DELIVERY_STATE_CONFLICT');
        }
        await this.#requireVisibleOffer(context, deliveryId, caller.driver.driverId, agreement, nowMs);
        const outcome = await this.agreements.act(context, { agreementId: agreement.agreementId, expectedVersion: agreement.version, requestId: randomUUID(), nowMs, action: action(caller.driver.driverId) });
        if (outcome.kind === 'conflict') {
          throw new AppError('VERSION_CONFLICT');
        }
        if (outcome.kind === 'expired') {
          throw new AppError('DELIVERY_SEARCH_EXPIRED');
        }
        if (outcome.kind !== 'ok' && outcome.kind !== 'replayed') {
          throw new AppError('DELIVERY_STATE_CONFLICT');
        }
        const synced = await this.#syncFee(context, delivery, outcome.agreement);
        const answerAwaited = operation === OPERATIONS.feeAgree && outcome.agreement.status === 'AWAITING_CUSTOMER';
        const after = answerAwaited ? await this.#update(context, synced, {}) : synced;
        await this.recorder.record(context, { delivery: after, type: change, actorType: 'SHIPPER', actorId: caller.actor.userId, driverId: caller.driver.driverId, operation, requestId, metadata: { agreement_status: outcome.agreement.status, ...extra } });
        return { status: 200, replayGuard: { user_id: caller.actor.userId }, payload: await this.views.offer(context, after, nowMs, { eligible: true, reasons: [], distanceToShopM: null }, caller.driver.driverId) };
      },
    );
  }

  async #executeOffer(
    principal: AuthPrincipal,
    deliveryId: string,
    key: string | readonly string[] | undefined,
    operationId: string,
    extra: JsonObject,
    run: (context: TransactionContext) => Promise<IdempotentResult>,
  ): Promise<IdempotentOutcome> {
    let pickupArea: string | null = null;
    let dropoffArea: string | null = null;
    const replay = this.#replay(principal, false, {
      deliveryId,
      kind: 'offer',
      setPickupArea: (area) => { pickupArea = area; },
      setDropoffArea: (area) => { dropoffArea = area; },
    });
    const outcome = await this.executor.execute({
      scopeType: DELIVERY_SCOPE_TYPE,
      scopeId: principal.userId,
      operationId,
      idempotencyKey: key,
      logicalRequest: { delivery_id: deliveryId, ...extra },
      replay,
    }, run);
    if (!outcome.replayed) return outcome;
    const payload = outcome.payload as JsonObject;
    const savedShop = payload.shop;
    const shop = savedShop !== null && typeof savedShop === 'object' && !Array.isArray(savedShop)
      ? { ...savedShop, area_text: pickupArea }
      : { area_text: pickupArea };
    return { ...outcome, payload: { ...payload, shop, dropoff_area_text: dropoffArea } };
  }

  async confirmDestination(principal: AuthPrincipal, deliveryId: string, input: DestinationInput, key: string | readonly string[] | undefined, requestId: string): Promise<IdempotentOutcome> {
    return this.executor.execute(
      {
        scopeType: DELIVERY_SCOPE_TYPE,
        scopeId: principal.userId,
        operationId: OPERATIONS.destination,
        idempotencyKey: key,
        logicalRequest: { delivery_id: deliveryId, lat: input.lat, lng: input.lng, fee_vnd: input.feeVnd, expected_version: input.expectedVersion },
        replay: this.#replay(principal, false, { deliveryId, kind: 'assignment' }),
      },
      async (context) => {
        const { caller, delivery, assignment } = await this.#mine(context, principal, deliveryId, input.expectedVersion);
        if (delivery.state !== 'accepted' && delivery.state !== 'location_confirmed') {
          throw new AppError(delivery.state === 'delivering' ? 'FEE_LOCKED' : 'DELIVERY_STATE_CONFLICT');
        }
        const patch: { -readonly [K in keyof DeliveryPatch]: DeliveryPatch[K] } = {};
        if (input.lat !== null && input.lng !== null) {
          if (delivery.dropoffLat === null || delivery.dropoffLng === null) {
            patch.dropoffLat = input.lat;
            patch.dropoffLng = input.lng;
            patch.dropoffPinnedBy = caller.driver.driverId;
          } else if (Math.abs(delivery.dropoffLat - input.lat) > 1e-6 || Math.abs(delivery.dropoffLng - input.lng) > 1e-6) {
            throw new AppError('DELIVERY_INPUT_INVALID');
          }
        }
        if (delivery.feeVnd !== null) {
          if (input.feeVnd !== null && input.feeVnd !== delivery.feeVnd) {
            throw new AppError('FEE_LOCKED');
          }
        } else if (delivery.feeMode !== 'AGREED') {
          if (input.feeVnd === null) {
            throw new AppError('FEE_NOT_CONFIRMED');
          }
          if (feeDeciderOf(delivery) === 'CUSTOMER') {
            throw new AppError('FEE_NOT_CONFIRMED');
          }
          patch.feeVnd = input.feeVnd;
          patch.feeConfirmedBy = caller.driver.driverId;
        } else {
          throw new AppError('FEE_NOT_CONFIRMED');
        }
        if (delivery.state === 'accepted') {
          patch.state = 'location_confirmed';
        }
        const after = await this.#update(context, delivery, patch);
        if (assignment.destinationConfirmedAtMs === null) {
          await this.#touch(context, assignment, 'destination');
        }
        await this.recorder.record(context, {
          delivery: after,
          type: 'destination_confirmed',
          actorType: 'SHIPPER',
          actorId: caller.actor.userId,
          assignmentId: assignment.assignmentId,
          driverId: caller.driver.driverId,
          operation: OPERATIONS.destination,
          requestId,
          metadata: { pinned: patch.dropoffLat !== undefined, fee_confirmed: patch.feeVnd !== undefined },
        });
        return { status: 200, replayGuard: { user_id: caller.actor.userId, assignment_id: assignment.assignmentId }, payload: await this.views.forShipper(context, after, await this.#assignment(context, assignment.assignmentId), await freshClockMs(context)) };
      },
    );
  }

  async pickup(principal: AuthPrincipal, deliveryId: string, input: VersionInput, key: string | readonly string[] | undefined, requestId: string): Promise<IdempotentOutcome> {
    return this.executor.execute(
      { scopeType: DELIVERY_SCOPE_TYPE, scopeId: principal.userId, operationId: OPERATIONS.pickup, idempotencyKey: key, logicalRequest: { delivery_id: deliveryId, expected_version: input.expectedVersion }, replay: this.#replay(principal, false, { deliveryId, kind: 'assignment' }) },
      async (context) => {
        const { caller, delivery, assignment } = await this.#mine(context, principal, deliveryId, input.expectedVersion);
        if (delivery.state !== 'accepted' && delivery.state !== 'location_confirmed') {
          throw new AppError('DELIVERY_STATE_CONFLICT');
        }
        if (delivery.market) {
          await requireMarketStorage(context);
          const available = await context.query<{state: string; usable: boolean}>(
            `SELECT l.state,(l.use_by IS NULL OR l.use_by>clock_timestamp()) AS usable FROM app.market_delivery_links x JOIN app.market_orders o ON o.id=x.order_id
             JOIN app.market_listings l ON l.id=o.listing_id WHERE x.delivery_id=$1`, [deliveryId],
          );
          if (available.rows[0]?.state === 'blocked') throw new AppError('MARKET_BLOCKED');
          if (!available.rows[0]?.usable) throw new AppError('MARKET_USE_BY');
        }
        const agreement = await this.agreements.readByDelivery(context, deliveryId);
        let current = delivery;
        if (agreement !== undefined) {
          if ((agreement.status !== 'ACCEPTED' && agreement.status !== 'LOCKED') || revisionIsPending(agreement)) {
            throw new AppError('FEE_NOT_CONFIRMED');
          }
          current = await this.#syncFee(context, current, agreement);
        }
        if (current.feeVnd === null) {
          throw new AppError('FEE_NOT_CONFIRMED');
        }
        if (agreement !== undefined && agreement.status === 'ACCEPTED') {
          const locked = await this.agreements.act(context, { agreementId: agreement.agreementId, expectedVersion: agreement.version, requestId: randomUUID(), nowMs: await freshClockMs(context), action: { type: 'LOCK' } });
          if (locked.kind !== 'ok' && locked.kind !== 'replayed') {
            throw new AppError('FEE_NOT_CONFIRMED');
          }
        }
        await this.#touch(context, assignment, 'pickup');
        const after = await this.#update(context, current, { state: 'delivering', pickedUpNow: true });
        await this.addressChanges.expirePendingForDelivery(context, current.deliveryId, current.orderId);
        await this.recorder.record(context, {
          delivery: after,
          type: 'picked_up',
          actorType: 'SHIPPER',
          actorId: caller.actor.userId,
          assignmentId: assignment.assignmentId,
          driverId: caller.driver.driverId,
          operation: OPERATIONS.pickup,
          requestId,
        });
        return { status: 200, replayGuard: { user_id: caller.actor.userId, assignment_id: assignment.assignmentId }, payload: await this.views.forShipper(context, after, await this.#assignment(context, assignment.assignmentId), await freshClockMs(context)) };
      },
    );
  }

  async complete(principal: AuthPrincipal, deliveryId: string, input: VersionInput, key: string | readonly string[] | undefined, requestId: string): Promise<IdempotentOutcome> {
    const outcome = await this.executor.execute(
      { scopeType: DELIVERY_SCOPE_TYPE, scopeId: principal.userId, operationId: OPERATIONS.complete, idempotencyKey: key, logicalRequest: { delivery_id: deliveryId, expected_version: input.expectedVersion }, replay: this.#replay(principal, true) },
      async (context) => {
        const { caller, delivery, assignment } = await this.#mine(context, principal, deliveryId, input.expectedVersion, true);
        if (delivery.state !== 'delivering') {
          throw new AppError('DELIVERY_STATE_CONFLICT');
        }
        await this.#endAssignment(context, assignment, 'COMPLETED', 'SHIPPER', null);
        const captured = await this.commission.captureCommission(context, assignment.assignmentId, await freshClockMs(context));
        if (captured.kind !== 'done' && captured.kind !== 'free') {
          throw new TechnicalError('internal', 'Commission was not capturable');
        }
        if (delivery.source === 'ORDER' && delivery.orderId !== null) {
          await this.orders.deliveryCompleted(context, delivery.orderId, delivery.deliveryId);
        }
        const after = await this.#update(context, delivery, { state: 'completed', endedNow: true });
        await this.recorder.record(context, {
          delivery: after,
          type: 'completed',
          actorType: 'SHIPPER',
          actorId: caller.actor.userId,
          assignmentId: assignment.assignmentId,
          driverId: caller.driver.driverId,
          operation: OPERATIONS.complete,
          requestId,
          metadata: { commission_vnd: Number(assignment.commissionVnd) },
        });
        return { status: 200, replayGuard: { user_id: caller.actor.userId }, payload: await this.views.forShipper(context, after, await this.#assignment(context, assignment.assignmentId), await freshClockMs(context)) };
      },
    );
    return redactEndedReplay(outcome);
  }

  fail(): never {
    throw new AppError('SHIPPER_FAIL_NOT_ALLOWED');
  }

  async #mine(context: TransactionContext, principal: AuthPrincipal, deliveryId: string, expectedVersion: number, holder = false): Promise<{ caller: ShipperCaller; delivery: DeliveryRow; assignment: AssignmentRow }> {
    const caller = holder ? await this.actors.shipperHolderWriter(context, principal) : await this.actors.shipperWriter(context, principal, { acceptNew: false });
    const delivery = await this.deliveries.lockById(context, deliveryId);
    const assignment = delivery === undefined ? undefined : await this.deliveries.lockActiveAssignment(context, deliveryId);
    if (delivery === undefined || assignment === undefined || assignment.driverId !== caller.driver.driverId) {
      throw new AppError('DELIVERY_NOT_FOUND');
    }
    if (delivery.version !== expectedVersion) {
      throw new AppError('VERSION_CONFLICT');
    }
    return { caller, delivery, assignment };
  }

  async #endAssignment(context: TransactionContext, assignment: AssignmentRow, status: 'COMPLETED' | 'FAILED' | 'CANCELLED_BY_SHIPPER', actor: 'SHIPPER', reason: string | null): Promise<void> {
    if (!(await this.deliveries.endAssignment(context, assignment.assignmentId, assignment.version, status, actor, reason))) {
      throw new TechnicalError('internal', 'Assignment changed under its lock');
    }
  }

  async #touch(context: TransactionContext, assignment: AssignmentRow, what: 'destination' | 'pickup'): Promise<void> {
    if (!(await this.deliveries.touchAssignment(context, assignment.assignmentId, assignment.version, what))) {
      throw new TechnicalError('internal', 'Assignment changed under its lock');
    }
  }

  async #assignment(context: TransactionContext, assignmentId: string): Promise<AssignmentRow> {
    const row = await this.deliveries.findAssignment(context, assignmentId);
    if (row === undefined) {
      throw new TechnicalError('internal', 'Assignment vanished');
    }
    return row;
  }

  async #update(context: TransactionContext, delivery: DeliveryRow, patch: DeliveryPatch): Promise<DeliveryRow> {
    const updated = await this.deliveries.update(context, delivery.deliveryId, delivery.version, patch);
    if (updated === undefined) {
      throw new AppError('VERSION_CONFLICT');
    }
    return updated;
  }

  async #syncFee(context: TransactionContext, delivery: DeliveryRow, agreement: Agreement): Promise<DeliveryRow> {
    if (agreement.finalFeeVnd !== null && delivery.feeVnd !== agreement.finalFeeVnd) {
      return this.#update(context, delivery, { feeVnd: agreement.finalFeeVnd });
    }
    return delivery;
  }

  async #originalEta(delivery: DeliveryRow, location: { lat: number; lng: number } | undefined, nowMs: number, pickupServiceSeconds: number, handoffServiceSeconds: number): Promise<number | null> {
    if (location === undefined || delivery.dropoffLat === null || delivery.dropoffLng === null || delivery.pickupLat === null || delivery.pickupLng === null) {
      return null;
    }
    const shop = { lat: delivery.pickupLat, lng: delivery.pickupLng };
    const toShop = await this.routes.route({ lat: location.lat, lng: location.lng }, shop);
    const toDropoff = await this.routes.route(shop, { lat: delivery.dropoffLat, lng: delivery.dropoffLng });
    return originalEtaMs(nowMs, toShop?.seconds ?? null, toDropoff?.seconds ?? null, pickupServiceSeconds, handoffServiceSeconds);
  }

  async #requireVisibleOffer(context: TransactionContext, deliveryId: string, driverId: string, agreement: Agreement | undefined, nowMs: number): Promise<void> {
    const decision = await this.eligibility.precheckOffer(context, { deliveryId, driverId }, nowMs);
    if ((agreement !== undefined && !feeOpenTo(agreement, driverId)) || !offerVisible(decision.reasons)) {
      throw new AppError('DELIVERY_NOT_FOUND');
    }
  }

  #replay(principal: AuthPrincipal, holder: boolean, resource?:
    | { deliveryId: string; kind: 'assignment' }
    | { deliveryId: string; kind: 'offer'; setPickupArea: (area: string | null) => void; setDropoffArea: (area: string | null) => void }
  ) {
    return {
      kind: 'sensitive' as const,
      authorize: async (context: TransactionContext, guard: JsonObject): Promise<true> => {
        if (!isCanonicalUuid(guard.user_id) || guard.user_id !== principal.userId) {
          throw new TechnicalError('internal', 'Invalid replay guard');
        }
        const { driver } = holder
          ? await this.actors.shipperHolderWriter(context, principal)
          : await this.actors.shipperWriter(context, principal, { acceptNew: false });
        if (resource !== undefined) {
          const { deliveryId } = resource;
          const delivery = await this.deliveries.lockById(context, deliveryId);
          if (delivery === undefined) throw new AppError('DELIVERY_NOT_FOUND');
          if (resource.kind === 'offer') {
            const canViewContact = (await this.deliveries.findActiveAssignment(context, deliveryId))?.driverId === driver.driverId;
            if (!canViewContact) {
              await this.actors.assertNewWorkAllowed(context, principal.userId);
              const agreement = await this.agreements.readByDelivery(context, deliveryId);
              await this.#requireVisibleOffer(context, deliveryId, driver.driverId, agreement, await freshClockMs(context));
            }
            resource.setPickupArea(await this.views.offerPickupArea(context, delivery));
            resource.setDropoffArea(await this.views.offerDropoffArea(context, delivery, canViewContact));
          } else if (!(await this.deliveries.mayReplayAssignment(context, deliveryId, driver.driverId, guard.assignment_id))) {
            throw new AppError('DELIVERY_NOT_FOUND');
          }
        }
        return true;
      },
    };
  }
}

function offerVisible(reasons: readonly string[]): boolean {
  return !reasons.some((reason) => HIDDEN_REASONS.includes(reason));
}

function redactEndedReplay(outcome: IdempotentOutcome): IdempotentOutcome {
  const payload = outcome.payload as JsonObject;
  const change = payload.address_change_request;
  if (!outcome.replayed || change == null || typeof change !== 'object' || Array.isArray(change)) return outcome;
  return { ...outcome, payload: { ...payload, address_change_request: { status: (change as JsonObject).status } } };
}

export function feeOpenTo(agreement: Agreement, driverId: string): boolean {
  if (revisionIsPending(agreement)) {
    return agreement.revisionBy === driverId;
  }
  if (agreement.status === 'ACCEPTED' || agreement.status === 'LOCKED') {
    return feeAllowsAssignment(agreement, driverId);
  }
  return agreement.status === 'PROPOSED' || agreement.status === 'COUNTERED' || agreement.status === 'AWAITING_CUSTOMER';
}
