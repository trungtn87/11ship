import { randomUUID } from 'node:crypto';
import { Inject, Injectable, Optional } from '@nestjs/common';
import { safeErrorClass } from '../../platform/common/safe-error';
import { JsonLogger } from '../../platform/logging/json-logger';
import { APP_LOGGER } from '../../platform/logging/logging.module';
import { TransactionManager } from '../../platform/transaction/transaction-manager';
import { FailedItems } from '../order-timeouts/failed-items';
import { DISPATCH_REMINDER_AFTER_MS, ORDER_OPERATIONS } from './order-constants';
import { OrderRecorder } from './order-recorder';
import { OrderRepository } from './order-repository';

const BATCH = 50;

@Injectable()
export class DispatchReminderSweeper {
  readonly #failed = new FailedItems();

  constructor(
    private readonly transactions: TransactionManager,
    private readonly orders: OrderRepository,
    private readonly recorder: OrderRecorder,
    @Optional() @Inject(APP_LOGGER) private readonly logger?: JsonLogger,
  ) {}

  async sweep(): Promise<void> {
    const candidates = await this.transactions.withTransaction((context) => this.orders.dispatchReminderCandidates(context, DISPATCH_REMINDER_AFTER_MS, this.#failed.ids(), BATCH));
    for (const orderId of candidates) {
      try {
        await this.remind(orderId);
        this.#failed.succeeded(orderId);
      } catch (error) {
        this.#failed.failed(orderId);
        if (this.#failed.shouldLog(orderId)) this.logger?.log('error', 'order_dispatch_reminder_failed', { item_id: orderId, error_class: safeErrorClass(error) });
      }
    }
  }

  private async remind(orderId: string): Promise<void> {
    await this.transactions.withTransaction(async (context) => {
      const order = await this.orders.claimDispatchReminder(context, orderId, DISPATCH_REMINDER_AFTER_MS);
      if (order === undefined) return;
      await this.recorder.record(context, {
        order,
        type: 'dispatch_reminder',
        actorType: 'SYSTEM',
        actorId: null,
        operation: ORDER_OPERATIONS.dispatchReminder,
        requestId: randomUUID(),
        note: 'Nhắc quán gọi shipper',
      });
    });
  }
}
