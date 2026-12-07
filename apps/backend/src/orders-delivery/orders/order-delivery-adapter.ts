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
      return;
    }
    if (order.status !== 'PREPARING') {
      throw new TechnicalError('internal', 'A delivery completed for an order that is not running');
    }
    const after = await this.orders.update(context, orderId, order.version, { status: 'COMPLETED', endedNow: 'SYSTEM', endReason: null });
    if (after === undefined) {
      throw new TechnicalError('internal', 'Order changed under its lock');
    }
    await this.shopWallet.accrueForCompletedOrder(context, { shopId: order.shopId, orderId,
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
