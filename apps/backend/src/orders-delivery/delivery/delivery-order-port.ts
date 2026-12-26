import type { OrderRow } from '../orders/order-repository';
import { TransactionContext } from '../../platform/transaction/transaction-context';

type RecallDestination = Pick<OrderRow, 'recipientName' | 'recipientPhone' | 'addressText' | 'addressLat' | 'addressLng'
  | 'deliveryNote' | 'feeEstimateDistanceM' | 'feeEstimateVnd' | 'feeQuoteVnd' | 'routeSnapshotId' | 'paidVnd' | 'itemsTotalVnd'>;

export interface OrderDeliveryPort {
  findRecallDestination(context: TransactionContext, orderId: string, shopId: string): Promise<RecallDestination | undefined>;
  lockForRecall(context: TransactionContext, orderId: string, shopId: string): Promise<RecallDestination>;
  deliveryCompleted(context: TransactionContext, orderId: string, deliveryId: string): Promise<void>;
}

export const ORDER_DELIVERY_PORT = Symbol('ORDER_DELIVERY_PORT');
