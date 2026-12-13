import { TransactionContext } from '../../platform/transaction/transaction-context';

export interface OrderFact {
  readonly orderId: string;
  readonly code: string;
  readonly shopId: string;
  readonly shopName: string;
  readonly completed: boolean;
}

export interface FeedbackOrderPort {
  orderOfCustomer(context: TransactionContext, orderId: string, customerUserId: string): Promise<OrderFact | undefined>;
}

export const FEEDBACK_ORDER_PORT = Symbol('FEEDBACK_ORDER_PORT');
