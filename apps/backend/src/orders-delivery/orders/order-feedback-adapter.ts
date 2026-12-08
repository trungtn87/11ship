import { Injectable } from '@nestjs/common';
import { FeedbackOrderPort, OrderFact } from '../feedback/feedback-order-port';
import { TransactionContext } from '../../platform/transaction/transaction-context';
import { OrderRepository } from './order-repository';

@Injectable()
export class OrderFeedbackAdapter implements FeedbackOrderPort {
  constructor(private readonly orders: OrderRepository) {}

  async orderOfCustomer(context: TransactionContext, orderId: string, customerUserId: string): Promise<OrderFact | undefined> {
    const order = await this.orders.findOfCustomer(context, orderId, customerUserId);
    return order === undefined ? undefined : { orderId: order.orderId, code: order.code, shopId: order.shopId, shopName: order.shopName, completed: order.status === 'COMPLETED' };
  }
}
