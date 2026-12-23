import { randomUUID } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import { CUSTOMER_ROLE } from '../../accounts/auth/auth-constants';
import { AuthPrincipal } from '../../accounts/auth/auth-principal';
import { UserRepository } from '../../accounts/auth/user-repository';
import { ClientActor, ClientSessionAuthority } from '../../accounts/client-auth/client-session-authority';
import { AppError, TechnicalError } from '../../platform/common/app-errors';
import { ACTIVE_STATES, OPERATIONS } from '../delivery/delivery-constants';
import { DeliveryCancel } from '../delivery/delivery-cancel';
import { DeliveryHandback, FEE_NOT_AGREED_REASON } from '../delivery/delivery-handback';
import { DeliveryRecorder } from '../delivery/delivery-recorder';
import { FeeAnswerExpiry } from '../delivery/fee-answer-expiry';
import { DeliveryRepository, DeliveryRow } from '../delivery/delivery-repository';
import { creatorMayCancelAfterPickup } from '../delivery/delivery-rules';
import { feeDeciderOf } from '../delivery/delivery-views';
import { DriverRepository } from '../driver/driver-repository';
import { IdempotencyExecutor, IdempotentOutcome, JsonObject } from '../../platform/idempotency/idempotency-executor';
import { freshClockMs } from '../../platform/idempotency/idempotency-repository';
import { AgreementAction, answerIsWaiting, offeredFeeVnd, revisionIsPending } from '../shipping-policy/shipping-fee-agreement';
import { ShippingFeeAgreementService } from '../shipping-policy/shipping-fee-agreement-service';
import { isCanonicalUuid } from '../../platform/shared/identifiers';
import { TransactionContext } from '../../platform/transaction/transaction-context';
import { ORDER_OPERATIONS, ORDER_SCOPE_TYPE } from './order-constants';
import { OrderRecorder } from './order-recorder';
import { OrderRepository, OrderRow } from './order-repository';
import { FeeDecisionInput, ReasonInput } from './order-validation';
import { OrderViews } from './order-views';

@Injectable()
export class OrderCustomerDeliveryService {
  constructor(
    private readonly executor: IdempotencyExecutor,
    private readonly authority: ClientSessionAuthority,
    private readonly users: UserRepository,
    private readonly orders: OrderRepository,
    private readonly orderRecorder: OrderRecorder,
    private readonly views: OrderViews,
    private readonly deliveries: DeliveryRepository,
    private readonly drivers: DriverRepository,
    private readonly agreements: ShippingFeeAgreementService,
    private readonly cancelling: DeliveryCancel,
    private readonly handback: DeliveryHandback,
    private readonly deliveryRecorder: DeliveryRecorder,
    private readonly feeAnswers: FeeAnswerExpiry,
  ) {}

  async #customer(context: TransactionContext, principal: AuthPrincipal): Promise<ClientActor> {
    const actor = await this.authority.lock(context, principal, 'update');
    if (actor.app !== 'FOOD' || !(await this.users.hasRole(context, actor.userId, CUSTOMER_ROLE))) {
      throw new AppError('ROLE_NOT_AVAILABLE');
    }
    return actor;
  }

  #replay(principal: AuthPrincipal) {
    return {
      kind: 'sensitive' as const,
      authorize: async (context: TransactionContext, guard: JsonObject): Promise<true> => {
        if (!isCanonicalUuid(guard.user_id) || guard.user_id !== principal.userId) {
          throw new TechnicalError('internal', 'Invalid replay guard');
        }
        await this.#customer(context, principal);
        return true;
      },
    };
  }

  async #lockRunning(context: TransactionContext, actor: ClientActor, orderId: string): Promise<DeliveryRow> {
    const peek = await this.orders.findOfCustomer(context, orderId, actor.userId);
    if (peek === undefined) {
      throw new AppError('ORDER_NOT_FOUND');
    }
    const running = (await this.deliveries.listOfOrder(context, orderId)).find((d) => ACTIVE_STATES.includes(d.state));
    if (running === undefined) {
      throw new AppError('ORDER_STATE_CONFLICT');
    }
    const peeked = await this.deliveries.findActiveAssignment(context, running.deliveryId);
    if (peeked !== undefined) {
      await this.drivers.lockById(context, peeked.driverId);
    }
    const delivery = await this.deliveries.lockById(context, running.deliveryId);
    if (delivery === undefined || delivery.orderId !== orderId) {
      throw new AppError('ORDER_NOT_FOUND');
    }
    if ((await this.deliveries.findActiveAssignment(context, delivery.deliveryId))?.driverId !== peeked?.driverId) {
      throw new AppError('DELIVERY_STATE_CONFLICT');
    }
    return delivery;
  }

  async decideFee(principal: AuthPrincipal, orderId: string, input: FeeDecisionInput, key: string | readonly string[] | undefined, requestId: string): Promise<IdempotentOutcome> {
    await this.feeAnswers.expireIfDueForOrder(orderId);
    return this.feeAnswers.saveExpiryIfRefused(() => this.#decideFeeRun(principal, orderId, input, key, requestId), () => this.feeAnswers.expireIfDueForOrder(orderId));
  }

  async #decideFeeRun(principal: AuthPrincipal, orderId: string, input: FeeDecisionInput, key: string | readonly string[] | undefined, requestId: string): Promise<IdempotentOutcome> {
    return this.executor.execute(
      {
        scopeType: ORDER_SCOPE_TYPE,
        scopeId: principal.userId,
        operationId: OPERATIONS.customerFee,
        idempotencyKey: key,
        logicalRequest: { order_id: orderId, accept: input.accept, expected_version: input.expectedVersion, ...(input.expectedFeeVnd === undefined ? {} : { expected_fee_vnd: input.expectedFeeVnd }), ...(input.expectedDeliveryId === undefined ? {} : { expected_delivery_id: input.expectedDeliveryId }) },
        replay: this.#replay(principal),
      },
      async (context) => {
        const actor = await this.#customer(context, principal);
        const delivery = await this.#lockRunning(context, actor, orderId);
        if (delivery.state !== 'waiting_driver' && delivery.state !== 'accepted' && delivery.state !== 'location_confirmed') {
          throw new AppError('DELIVERY_STATE_CONFLICT');
        }
        if (feeDeciderOf(delivery) !== 'CUSTOMER') {
          throw new AppError('DELIVERY_STATE_CONFLICT');
        }
        const agreement = await this.agreements.readByDelivery(context, delivery.deliveryId);
        if (agreement !== undefined && !answerIsWaiting(agreement) && (await this.agreements.answerWasDropped(context, agreement.agreementId))) {
          throw new AppError('FEE_ANSWER_EXPIRED');
        }
        if (delivery.version !== input.expectedVersion || (input.expectedDeliveryId !== undefined && delivery.deliveryId !== input.expectedDeliveryId)) {
          throw new AppError('VERSION_CONFLICT');
        }
        const revisionOpen = agreement !== undefined && revisionIsPending(agreement);
        if (agreement === undefined || (agreement.status !== 'COUNTERED' && agreement.status !== 'AWAITING_CUSTOMER' && !revisionOpen)) {
          throw new AppError('DELIVERY_STATE_CONFLICT');
        }
        if (input.expectedFeeVnd !== undefined && offeredFeeVnd(agreement) !== input.expectedFeeVnd) {
          throw new AppError('VERSION_CONFLICT');
        }
        const revisionBy = revisionOpen ? agreement.revisionBy : null;
        const refusable = agreement.status === 'COUNTERED' || agreement.pendingSource === 'COUNTER' || revisionOpen;
        if (!input.accept && !refusable) {
          throw new AppError('DELIVERY_STATE_CONFLICT');
        }
        const steps: AgreementAction[] =
          agreement.status === 'COUNTERED' || revisionOpen
            ? input.accept
              ? revisionOpen
                ? [{ type: 'SHOP_ACCEPT_COUNTER' }]
                : [{ type: 'SHOP_ACCEPT_COUNTER' }, { type: 'CUSTOMER_CONFIRM', approve: true }]
              : [{ type: 'SHOP_REJECT_COUNTER' }]
            : [{ type: 'CUSTOMER_CONFIRM', approve: input.accept }];
        let current = agreement;
        let last: Awaited<ReturnType<ShippingFeeAgreementService['act']>> | undefined;
        for (const action of steps) {
          if (action.type === 'CUSTOMER_CONFIRM' && current.status !== 'AWAITING_CUSTOMER') {
            break;
          }
          last = await this.agreements.act(context, {
            agreementId: current.agreementId,
            expectedVersion: current.version,
            requestId: randomUUID(),
            nowMs: await freshClockMs(context),
            action,
            actorUserId: actor.userId,
            ...(action.type === 'CUSTOMER_CONFIRM' ? {} : { answeredBy: 'CUSTOMER' as const }),
          });
          if (last.kind === 'conflict') {
            throw new AppError('VERSION_CONFLICT');
          }
          if (last.kind === 'answer_expired') {
            throw new AppError('FEE_ANSWER_EXPIRED');
          }
          if (last.kind !== 'ok' && last.kind !== 'replayed') {
            throw new AppError(last.kind === 'expired' ? 'DELIVERY_SEARCH_EXPIRED' : 'DELIVERY_STATE_CONFLICT');
          }
          current = last.agreement;
        }
        if (last === undefined) {
          throw new AppError('DELIVERY_STATE_CONFLICT');
        }
        let after = await this.#touch(context, delivery, current.finalFeeVnd !== null && current.finalFeeVnd !== delivery.feeVnd ? { feeVnd: current.finalFeeVnd } : {});
        let turnEnded = false;
        if (!input.accept && revisionBy !== null) {
          const ended = await this.handback.endProposerTurn(context, after, revisionBy, { status: 'CANCELLED_BY_SYSTEM', actor: 'SYSTEM', reason: FEE_NOT_AGREED_REASON, stoppedReason: 'Hết thời gian tìm shipper', nowMs: await freshClockMs(context) });
          if (ended !== undefined) {
            after = ended.delivery;
            turnEnded = true;
          }
        }
        const change = input.accept ? 'fee_counter_accepted' : 'fee_counter_rejected';
        await this.deliveryRecorder.record(context, {
          delivery: after,
          type: turnEnded ? `${change}_released` : change,
          actorType: 'CUSTOMER',
          actorId: actor.userId,
          driverId: revisionBy,
          operation: OPERATIONS.customerFee,
          requestId,
          metadata: { agreement_status: current.status, decided_by: 'CUSTOMER', turn_ended: turnEnded },
        });
        const order = await this.orders.findOfCustomer(context, orderId, actor.userId);
        return { status: 200, replayGuard: { user_id: actor.userId }, payload: await this.views.forCustomer(context, order as OrderRow, true) };
      },
    );
  }

  async #touch(context: TransactionContext, delivery: DeliveryRow, patch: Parameters<DeliveryRepository['update']>[3]): Promise<DeliveryRow> {
    const updated = await this.deliveries.update(context, delivery.deliveryId, delivery.version, patch);
    if (updated === undefined) {
      throw new AppError('VERSION_CONFLICT');
    }
    return updated;
  }

  async cancelAfterPickup(principal: AuthPrincipal, orderId: string, input: ReasonInput, key: string | readonly string[] | undefined, requestId: string): Promise<IdempotentOutcome> {
    return this.executor.execute(
      {
        scopeType: ORDER_SCOPE_TYPE,
        scopeId: principal.userId,
        operationId: ORDER_OPERATIONS.customerCancelAfterPickup,
        idempotencyKey: key,
        logicalRequest: { order_id: orderId, expected_version: input.expectedVersion, reason: input.reason },
        replay: this.#replay(principal),
      },
      async (context) => {
        const actor = await this.#customer(context, principal);
        const delivery = await this.#lockRunning(context, actor, orderId);
        const order = await this.orders.lockById(context, orderId);
        if (order === undefined || order.customerUserId !== actor.userId) {
          throw new AppError('ORDER_NOT_FOUND');
        }
        if (order.version !== input.expectedVersion) {
          throw new AppError('VERSION_CONFLICT');
        }
        if (order.status !== 'PREPARING') {
          throw new AppError('ORDER_STATE_CONFLICT');
        }
        if (!creatorMayCancelAfterPickup(delivery.state, delivery.source, 'CUSTOMER')) {
          throw new AppError('ORDER_STATE_CONFLICT');
        }
        const reason = input.reason.slice(0, 200);
        await this.cancelling.cancelAfterPickup(context, { type: 'CUSTOMER', userId: actor.userId }, delivery, reason, requestId);
        const after = await this.orders.update(context, order.orderId, order.version, { status: 'CANCELLED_BY_CUSTOMER', endedNow: 'CUSTOMER', endReason: reason });
        if (after === undefined) {
          throw new AppError('VERSION_CONFLICT');
        }
        await this.orderRecorder.record(context, {
          order: after,
          type: 'cancelled_by_customer_after_pickup',
          actorType: 'CUSTOMER',
          actorId: actor.userId,
          note: reason,
          operation: ORDER_OPERATIONS.customerCancelAfterPickup,
          requestId,
          metadata: { delivery_id: delivery.deliveryId, before_state: delivery.state },
        });
        return { status: 200, replayGuard: { user_id: actor.userId }, payload: await this.views.forCustomer(context, after, true) };
      },
    );
  }
}
