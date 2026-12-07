import { randomInt } from 'node:crypto';
import {
  AREA_TEXT_MAX,
  BEFORE_PICKUP_STATES,
  DeliveryState,
  LOCATION_LIVE_SECONDS,
  LOCATION_MAX_ACCURACY_M,
  LOCATION_STALE_SECONDS,
  MAX_PICKUP_REMINDERS,
  PICKUP_REMINDER_MS,
  REMINDER_MINUTES,
  RUNNING_STATES,
  SEARCH_MS,
} from './delivery-constants';

export type Freshness = 'LIVE' | 'STALE' | 'LOST';

export function freshnessOf(ageSeconds: number, valid: boolean): Freshness {
  if (!valid || !Number.isFinite(ageSeconds) || ageSeconds < 0) {
    return 'LOST';
  }
  if (ageSeconds <= LOCATION_LIVE_SECONDS) {
    return 'LIVE';
  }
  return ageSeconds <= LOCATION_STALE_SECONDS ? 'STALE' : 'LOST';
}

export function locationValid(lat: number, lng: number, accuracyM: number | null): boolean {
  return Number.isFinite(lat) && Number.isFinite(lng) && lat >= -90 && lat <= 90 && lng >= -180 && lng <= 180 && (accuracyM === null || (accuracyM >= 0 && accuracyM <= LOCATION_MAX_ACCURACY_M));
}

export function shopMayCancel(state: DeliveryState): boolean {
  return BEFORE_PICKUP_STATES.includes(state) || state === 'search_stopped';
}

export function creatorMayCancelAfterPickup(state: DeliveryState, source: 'ORDER' | 'DIRECT' | 'CUSTOMER', actor: 'SHOP' | 'CUSTOMER'): boolean {
  if (state !== 'delivering' && state !== 'picked_up') {
    return false;
  }
  if (source === 'CUSTOMER') {
    return actor === 'CUSTOMER';
  }
  return source === 'ORDER' ? actor === 'CUSTOMER' : actor === 'SHOP';
}

export function shipperMayRelease(state: DeliveryState): boolean {
  return state === 'accepted' || state === 'location_confirmed';
}

export function stateAfterRelease(nowMs: number, searchExpiresAtMs: number): 'waiting_driver' | 'search_stopped' {
  return nowMs < searchExpiresAtMs ? 'waiting_driver' : 'search_stopped';
}

export function searchExpired(nowMs: number, searchExpiresAtMs: number): boolean {
  return nowMs >= searchExpiresAtMs;
}

export function dueSearchReminders(nowMs: number, searchStartedAtMs: number, sent: { readonly m5: boolean; readonly m15: boolean }, searchExpiresAtMs = searchStartedAtMs + SEARCH_MS): readonly number[] {
  const elapsed = nowMs - searchStartedAtMs;
  return REMINDER_MINUTES.filter((minute) => elapsed >= minute * 60_000 && nowMs < searchExpiresAtMs && !(minute === 5 ? sent.m5 : sent.m15));
}

export function pickupReminderDue(nowMs: number, acceptedAtMs: number, lastReminderAtMs: number | null, remindersSent = 0): boolean {
  return remindersSent < MAX_PICKUP_REMINDERS && nowMs - (lastReminderAtMs ?? acceptedAtMs) >= PICKUP_REMINDER_MS;
}

export function mayRecall(state: DeliveryState, incidentOpen: boolean): boolean {
  if (state === 'search_stopped') {
    return true;
  }
  return (state === 'failed' || state === 'cancelled_by_merchant') && !incidentOpen;
}

export function dropoffAreaOf(addressText: string): string | null {
  const parts = addressText
    .split(',')
    .map((part) => part.replace(/\s+/gu, ' ').trim())
    .filter((part) => part !== '');
  if (parts.length < 2) {
    return null;
  }
  const area = parts
    .slice(1)
    .filter((part) => !/\d{4,}/u.test(part))
    .join(', ');
  if (area === '') {
    return null;
  }
  return [...area].slice(0, AREA_TEXT_MAX).join('');
}

const CODE_ALPHABET = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ';

export function newDeliveryCode(): string {
  let code = 'G-';
  for (let index = 0; index < 6; index += 1) {
    code += CODE_ALPHABET.charAt(randomInt(CODE_ALPHABET.length));
  }
  return code;
}

export function originalEtaMs(nowMs: number, secondsToShop: number | null, secondsShopToDropoff: number | null, pickupServiceSeconds: number, handoffServiceSeconds: number): number | null {
  if (secondsToShop === null || secondsShopToDropoff === null) {
    return null;
  }
  return nowMs + Math.round((secondsToShop + pickupServiceSeconds + secondsShopToDropoff + handoffServiceSeconds) * 1000);
}

export function isRunning(state: DeliveryState): boolean {
  return RUNNING_STATES.includes(state);
}

export function feeStatusOf(input: { readonly feeVnd: number | null; readonly agreementStatus: string | null }): 'FINAL' | 'PENDING_AGREEMENT' | 'AWAITING_CUSTOMER' | 'UNKNOWN' {
  if (input.feeVnd !== null) {
    return 'FINAL';
  }
  switch (input.agreementStatus) {
    case 'PROPOSED':
    case 'COUNTERED':
      return 'PENDING_AGREEMENT';
    case 'AWAITING_CUSTOMER':
      return 'AWAITING_CUSTOMER';
    default:
      return 'UNKNOWN';
  }
}
