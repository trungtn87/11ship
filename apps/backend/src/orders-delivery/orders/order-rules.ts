import { randomInt } from 'node:crypto';
import { DeliveryState } from '../delivery/delivery-constants';
import { ENDED_STATUSES, MAX_LINE_QUANTITY, OrderStatus, SCHEDULE_MAX_AHEAD_MS, SCHEDULE_MIN_LEAD_MS } from './order-constants';

const CODE_ALPHABET = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ';

export function newOrderCode(): string {
  let code = 'DH-';
  for (let index = 0; index < 6; index += 1) {
    code += CODE_ALPHABET.charAt(randomInt(CODE_ALPHABET.length));
  }
  return code;
}

export interface CartLine {
  readonly itemId: string;
  readonly quantity: number;
  readonly note: string | null;
}

const noteKey = (note: string | null): string => (note === null ? '' : note.normalize('NFC').replace(/\s+/gu, ' ').trim().toLowerCase());

export function mergeCartLines(lines: readonly CartLine[]): CartLine[] {
  const merged: CartLine[] = [];
  const index = new Map<string, number>();
  for (const line of lines) {
    const key = `${line.itemId}|${noteKey(line.note)}`;
    const at = index.get(key);
    if (at === undefined) {
      index.set(key, merged.length);
      merged.push({ itemId: line.itemId, quantity: line.quantity, note: noteKey(line.note) === '' ? null : line.note });
    } else {
      const existing = merged[at] as CartLine;
      merged[at] = { ...existing, quantity: existing.quantity + line.quantity };
    }
  }
  return merged;
}

export function quantityInRange(quantity: number): boolean {
  return Number.isSafeInteger(quantity) && quantity >= 1 && quantity <= MAX_LINE_QUANTITY;
}

export interface PricedLine {
  readonly unitPriceVnd: number;
  readonly quantity: number;
  readonly removed?: boolean;
}

export function totalOf(lines: readonly PricedLine[]): number {
  return lines.reduce((sum, line) => (line.removed === true ? sum : sum + line.unitPriceVnd * line.quantity), 0);
}

export function goodsDescriptionOf(lines: readonly { readonly name: string; readonly quantity: number }[]): string {
  const text = lines.map((line) => `${String(line.quantity)}× ${line.name}`).join(', ');
  const chars = [...text];
  return chars.length <= 120 ? text : `${chars.slice(0, 117).join('').trimEnd()}…`;
}

export function customerMayCancelAfterPickup(status: OrderStatus, latestDelivery: DeliveryState | null): boolean {
  return status === 'PREPARING' && (latestDelivery === 'delivering' || latestDelivery === 'picked_up');
}

export function customerMayCancel(status: OrderStatus): boolean {
  return status === 'PENDING_CONFIRMATION';
}

export function customerMayCancelUnshipped(status: OrderStatus, awaitingDispatchOverdue: boolean): boolean {
  return status === 'PREPARING' && awaitingDispatchOverdue;
}

export function isEnded(status: OrderStatus): boolean {
  return ENDED_STATUSES.includes(status);
}

export function scheduleInWindow(scheduledMs: number, nowMs: number): 'OK' | 'TOO_SOON' | 'TOO_FAR' {
  if (scheduledMs < nowMs + SCHEDULE_MIN_LEAD_MS) {
    return 'TOO_SOON';
  }
  return scheduledMs > nowMs + SCHEDULE_MAX_AHEAD_MS ? 'TOO_FAR' : 'OK';
}

export type DisplayStatus =
  | 'AWAITING_SHOP'
  | 'PREPARING'
  | 'SEARCHING_SHIPPER'
  | 'SHIPPER_COMING'
  | 'DELIVERING'
  | 'COMPLETED'
  | 'SEARCH_STOPPED'
  | 'DELIVERY_FAILED'
  | 'CANCELLED_BY_CUSTOMER'
  | 'CANCELLED_BY_SHOP'
  | 'CANCELLED_BY_SYSTEM'
  | 'REJECTED'
  | 'NOT_COMPLETED';

export function displayStatusOf(status: OrderStatus, latestDelivery: DeliveryState | null): DisplayStatus {
  switch (status) {
    case 'PENDING_CONFIRMATION':
      return 'AWAITING_SHOP';
    case 'COMPLETED':
      return 'COMPLETED';
    case 'CANCELLED_BY_CUSTOMER':
      return 'CANCELLED_BY_CUSTOMER';
    case 'CANCELLED_BY_SYSTEM':
      return 'CANCELLED_BY_SYSTEM';
    case 'CANCELLED_BY_SHOP':
      return 'CANCELLED_BY_SHOP';
    case 'REJECTED_BY_SHOP':
      return 'REJECTED';
    case 'NOT_COMPLETED':
      return 'NOT_COMPLETED';
    case 'PREPARING':
      break;
  }
  switch (latestDelivery) {
    case 'waiting_driver':
      return 'SEARCHING_SHIPPER';
    case 'accepted':
    case 'location_confirmed':
      return 'SHIPPER_COMING';
    case 'picked_up':
    case 'delivering':
      return 'DELIVERING';
    case 'search_stopped':
      return 'SEARCH_STOPPED';
    case 'failed':
      return 'DELIVERY_FAILED';
    default:
      return 'PREPARING';
  }
}

export function needsAttention(status: OrderStatus, latestDelivery: DeliveryState | null): boolean {
  return status === 'PREPARING' && (latestDelivery === 'search_stopped' || latestDelivery === 'failed');
}

export function mayCallShipper(status: OrderStatus, latestDelivery: DeliveryState | null): boolean {
  if (status !== 'PREPARING') {
    return false;
  }
  return latestDelivery === null || latestDelivery === 'search_stopped' || latestDelivery === 'cancelled_by_merchant' || latestDelivery === 'failed';
}
