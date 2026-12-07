import { randomUUID } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import { AppError, TechnicalError } from '../../platform/common/app-errors';
import { ACTIVE_STATES } from '../delivery/delivery-constants';
import { OrderDeliveryPort } from '../delivery/delivery-order-port';
import { freshClockMs } from '../../platform/idempotency/idempotency-repository';
import { TransactionContext } from '../../platform/transaction/transaction-context';
import { ShopWalletService } from '../../finance/shop-wallet/shop-wallet-service';
import { ORDER_OPERATIONS } from './order-constants';
import { OrderRecorder } from './order-recorder';
import { OrderRepository, OrderRow } from './order-repository';

/**
 * What M07 may ask of the Orders module (the port it owns): a new call is allowed only for a confirmed, running Order of that shop, and a COMPLETED delivery
 * completes the Order exactly once. It sits in the Orders core module (repository + recorder only) so M07 depends on it and not the other way round.
 *
 * Lock order: both methods run while the caller holds the delivery row (or no delivery row) and lock only the ORDER row, the last lock of every path
 * (user, session, shop, Shipper, delivery, order).
 */
@Injectable()
export class OrderDeliveryAdapter implements OrderDeliveryPort {
  constructor(
    private readonly orders: OrderRepository,
    private readonly recorder: OrderRecorder,
    private readonly shopWallet: ShopWalletService,
  ) {}

  findRecallDestination(context: TransactionContext, orderId: string, shopId: string): Promise<OrderRow | undefined> {
    return this.orders.findOfShop(context, orderId, shopId);
  }

  async lockForRecall(context: TransactionContext, orderId: string, shopId: string): Promise<OrderRow> {
    const order = await this.orders.lockById(context, orderId);
    if (order === undefined || order.shopId !== shopId) {
      throw new AppError('ORDER_NOT_FOUND');
    }
    if (order.status !== 'PREPARING') {
      throw new AppError('ORDER_STATE_CONFLICT');
    }
    // At most one delivery is active per Order: a new call while one is running is a conflict, not a database error.
    const latest = await this.orders.latestDeliveryState(context, orderId);
    if (latest !== null && ACTIVE_STATES.includes(latest)) {
      throw new AppError('ORDER_STATE_CONFLICT');
    }
    return order;
  }

  async deliveryCompleted(context: TransactionContext, orderId: string, deliveryId: string): Promise<void> {
    const order = await this.orders.lockById(context, orderId);
    if (order === undefined) {
      throw new TechnicalError('internal', 'The order of a completed delivery vanished');
    }
    if (order.status === 'COMPLETED') {
      // A repeated or late report: the Order was completed by the delivery that finished first. Nothing is done twice.
      return;
    }
    if (order.status !== 'PREPARING') {
      throw new TechnicalError('internal', 'A delivery completed for an order that is not running');
    }
    const after = await this.orders.update(context, orderId, order.version, { status: 'COMPLETED', endedNow: 'SYSTEM', endReason: null });
    if (after === undefined) {
      throw new TechnicalError('internal', 'Order changed under its lock');
    }
    // The platform fee of the shop: a debit of this month, once per order (Owner 2026-12-06). The shop wallet row is locked last, after the order.
    await this.shopWallet.accrueForCompletedOrder(context, { shopId: order.shopId, orderId, // ONE instant: the order's own ended_at (just written above), so the fee and the end of the order are in the same Vietnam month.
      nowMs: after.endedAtMs ?? (await freshClockMs(context)) });
    await this.recorder.record(context, {
      order: after,
      type: 'completed',
      actorType: 'SYSTEM',
      actorId: null,
      note: 'Giao hàng thành công',
      operation: ORDER_OPERATIONS.completed,
      requestId: randomUUID(),
      metadata: { delivery_id: deliveryId },
    });
  }
}
