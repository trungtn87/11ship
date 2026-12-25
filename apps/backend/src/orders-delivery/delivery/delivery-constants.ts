
export const DELIVERY_STATES = ['waiting_driver', 'accepted', 'location_confirmed', 'picked_up', 'delivering', 'completed', 'failed', 'cancelled_by_merchant','cancelled_by_system', 'search_stopped'] as const;
export type DeliveryState = (typeof DELIVERY_STATES)[number];

export const RUNNING_STATES: readonly DeliveryState[] = ['accepted', 'location_confirmed', 'picked_up', 'delivering'];
export const ACTIVE_STATES: readonly DeliveryState[] = ['waiting_driver', ...RUNNING_STATES];
export const TERMINAL_STATES: readonly DeliveryState[] = ['completed', 'failed', 'cancelled_by_merchant','cancelled_by_system', 'search_stopped'];
export const BEFORE_PICKUP_STATES: readonly DeliveryState[] = ['waiting_driver', 'accepted', 'location_confirmed'];

export type FeeMode = 'STANDARD' | 'AGREED' | 'PICKUP_AGREEMENT';
export type FeePayer = 'CUSTOMER' | 'SHOP' | 'SENDER' | 'RECIPIENT';
export type AssignmentStatus = 'ACTIVE' | 'COMPLETED' | 'FAILED' | 'CANCELLED_BY_SHIPPER' | 'CANCELLED_BY_SHOP' | 'CANCELLED_BY_CUSTOMER' | 'CANCELLED_BY_SYSTEM' | 'RELEASED_BY_ADMIN';
export type ActorType = 'SHOP' | 'SHIPPER' | 'ADMIN' | 'SYSTEM' | 'CUSTOMER';

export const SEARCH_MINUTES = 30;
export const SEARCH_MS = SEARCH_MINUTES * 60_000;
export const REMINDER_MINUTES: readonly number[] = [5, 15];
export const PICKUP_REMINDER_MS = 5 * 60_000;
export const MAX_PICKUP_REMINDERS = 3;

export const LOCATION_LIVE_SECONDS = 120;
export const LOCATION_STALE_SECONDS = 600;
export const LOCATION_MAX_ACCURACY_M = 500;
export const LOCATION_FRESH_MS = LOCATION_LIVE_SECONDS * 1000;

export const AREA_TEXT_MAX = 160;

export const FAIL_REASON_CODES = ['RECIPIENT_UNREACHABLE', 'RECIPIENT_REFUSED', 'ADDRESS_NOT_FOUND', 'GOODS_PROBLEM', 'VEHICLE_PROBLEM', 'OTHER'] as const;
export type FailReasonCode = (typeof FAIL_REASON_CODES)[number];
export const GOODS_CONDITIONS = ['WITH_SHIPPER', 'RETURNED_TO_SHOP', 'HANDED_TO_RECIPIENT', 'LOST_OR_DAMAGED'] as const;
export type GoodsCondition = (typeof GOODS_CONDITIONS)[number];

export type Custody = 'SHIPPER' | 'SHOP' | 'HANDLED';

export const OPERATIONS = {
  create: 'delivery.create.v1',
  cancel: 'delivery.cancel.v1',
  recall: 'delivery.recall.v1',
  reprice: 'delivery.reprice.v1',
  counterAccept: 'delivery.fee.counter_accept.v1',
  counterReject: 'delivery.fee.counter_reject.v1',
  customerConfirm: 'delivery.fee.customer_confirm.v1',
  custody: 'delivery.custody.resolve.v1',
  accept: 'delivery.accept.v1',
  release: 'delivery.release.v1',
  feeAgree: 'delivery.fee.agree.v1',
  feeSkip: 'delivery.fee.skip.v1',
  feeCounter: 'delivery.fee.counter.v1',
  destination: 'delivery.destination.confirm.v1',
  pickup: 'delivery.pickup.v1',
  complete: 'delivery.complete.v1',
  fail: 'delivery.fail.v1',
  cancelAfterPickup: 'delivery.cancel_after_pickup.v1',
  customerFee: 'delivery.fee.customer_decide.v1',
  customerCreate: 'delivery.customer_create.v1',
  customerTrackingLink: 'delivery.customer_tracking_link.v1',
  shopTrackingLink: 'delivery.shop_tracking_link.v1',
  customerCancel: 'delivery.customer_cancel.v1',
  customerCancelAfterPickup: 'delivery.customer_cancel_after_pickup.v1',
  trackingLink: 'delivery.tracking_link.v1',
  trackingLocation: 'delivery.tracking_location.v1',
  trackingRevoke: 'delivery.tracking_revoke.v1',
  feeAnswerExpired: 'delivery.fee_answer_expired.v1',
  adminAction: 'admin.delivery.action.v1',
  sweep: 'delivery.sweep.v1',
} as const;

export const DELIVERY_SCOPE_TYPE = 'user';
export const DELIVERY_RESOURCE = 'delivery';
export const DELIVERY_EVENT_SCHEMA = 1;
