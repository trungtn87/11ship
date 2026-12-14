import { ORDER_PLACEMENT_LIMITS } from '../../../apps/backend/src/orders-delivery/orders/order-constants';

export function liftOrderPlacementLimits(): void {
  Object.assign(ORDER_PLACEMENT_LIMITS, { maxOpenOrders: 1_000, maxNewOrdersPerWindow: 1_000 });
}
