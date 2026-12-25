
export const ORDER_STATUSES = ['PENDING_CONFIRMATION', 'PREPARING', 'COMPLETED', 'CANCELLED_BY_CUSTOMER', 'CANCELLED_BY_SHOP','CANCELLED_BY_SYSTEM', 'REJECTED_BY_SHOP', 'NOT_COMPLETED'] as const;
export type OrderStatus = (typeof ORDER_STATUSES)[number];

export const ENDED_STATUSES: readonly OrderStatus[] = ['COMPLETED', 'CANCELLED_BY_CUSTOMER', 'CANCELLED_BY_SHOP','CANCELLED_BY_SYSTEM', 'REJECTED_BY_SHOP', 'NOT_COMPLETED'];
export const RUNNING_STATUS: OrderStatus = 'PREPARING';

export type OrderActor = 'CUSTOMER' | 'SHOP' | 'ADMIN' | 'SYSTEM';

export const MAX_CART_LINES = 40;
export const MAX_LINE_QUANTITY = 99;
export const MAX_ITEM_NOTE = 200;
export const MAX_ORDER_NOTE = 200;
export const MAX_REASON = 300;

export const SCHEDULE_MIN_LEAD_MS = 30 * 60_000;
export const SCHEDULE_MAX_AHEAD_MS = 7 * 24 * 3_600_000;
export const SCHEDULE_REMINDER_LEAD_MS = 30 * 60_000;
export const SCHEDULE_REMINDER_GRACE_MS = 15 * 60_000;
export const DISPATCH_REMINDER_AFTER_MS = 20 * 60_000;
export const DISPATCH_ESCALATION_AFTER_MS = 40 * 60_000;
export const CUSTOMER_CANCEL_UNSHIPPED_NOTE = 'Quán chưa gọi shipper quá 40 phút';

export const ORDER_PLACEMENT_LIMITS: { maxOpenOrders: number; maxNewOrdersPerWindow: number; windowMs: number } = {
  maxOpenOrders: 3,
  maxNewOrdersPerWindow: 10,
  windowMs: 60 * 60_000,
};

export const ORDER_OPERATIONS = {
  cartReplace: 'order.cart.replace.v1',
  place: 'order.place.v1',
  readyCompat: 'order.ready_compat.v1',
  customerEdit: 'order.customer_edit.v1',
  customerCancel: 'order.cancel_by_customer.v1',
  customerCancelAfterPickup: 'order.cancel_by_customer_after_pickup.v1',
  edit: 'order.edit.v1',
  confirm: 'order.confirm.v1',
  reject: 'order.reject.v1',
  payment: 'order.payment.v1',
  callShipper: 'order.call_shipper.v1',
  shopCancel: 'order.cancel_by_shop.v1',
  closeNotCompleted: 'order.close_not_completed.v1',
  adminAction: 'admin.order.action.v1',
  scheduleReminder: 'order.schedule_reminder.v1',
  dispatchReminder: 'order.dispatch_reminder.v1',
  completed: 'order.completed.v1',
} as const;

export const ORDER_SCOPE_TYPE = 'user';
export const ORDER_RESOURCE = 'order';
export const OUTBOX_ORDER_CHANGED = 'order.changed.v1';
export const ORDER_EVENT_SCHEMA = 1;

export const ISSUE_CODES = ['ITEM_UNAVAILABLE', 'ITEM_PRICE_CHANGED', 'ITEM_NOT_OF_SHOP'] as const;
export type IssueCode = (typeof ISSUE_CODES)[number];
