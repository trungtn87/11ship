import { ShopSnapshot } from '../shop/shop-availability-reader';
import { AvailabilityReason, ShopAvailability } from '../shop/shop-types';

export const SETUP_STEP_KEYS = ['ACCOUNT', 'SHOP_INFO', 'LOCATION', 'FIRST_ITEM'] as const;
export type SetupStepKey = (typeof SETUP_STEP_KEYS)[number];

export const SETUP_MISSING_CODES = ['NAME', 'ADDRESS', 'CONTACT_PHONE', 'SERVICE_AREA', 'BUSINESS_HOURS', 'PICKUP_POINT', 'PICKUP_OUTSIDE_AREA', 'SELLABLE_ITEM'] as const;
export type SetupMissingCode = (typeof SETUP_MISSING_CODES)[number];

export const SETUP_STATES = ['INCOMPLETE', 'ACTIVATED', 'LOCKED', 'NEEDS_REVIEW'] as const;
export type SetupState = (typeof SETUP_STATES)[number];

export interface SetupFacts {
  readonly status: string;
  readonly ownerLocked: boolean;
  readonly name: string;
  readonly addressText: string;
  readonly contactPhone: string;
  readonly serviceAreaId: string | null;
  readonly areaStatus: string | null;
  readonly hasHours: boolean;
  readonly hasPickupPoint: boolean;
  readonly pickupInArea?: boolean;
  readonly hasSellableItem: boolean;
  readonly activatedAt: string | null;
  readonly requestPending: boolean;
}

export interface SetupStep {
  readonly key: SetupStepKey;
  readonly done: boolean;
  readonly missing: readonly SetupMissingCode[];
}

export interface SetupEvaluation {
  readonly steps: readonly SetupStep[];
  readonly missing: readonly SetupMissingCode[];
  readonly completedSteps: number;
  readonly complete: boolean;
  readonly state: SetupState;
  readonly publicVisible: boolean;
}

export function evaluateSetup(facts: SetupFacts): SetupEvaluation {
  const info: SetupMissingCode[] = [];
  if (facts.name.trim() === '') info.push('NAME');
  if (facts.addressText.trim() === '') info.push('ADDRESS');
  if (facts.contactPhone.trim() === '') info.push('CONTACT_PHONE');
  if (facts.serviceAreaId === null || facts.areaStatus !== 'ACTIVE') info.push('SERVICE_AREA');
  if (!facts.hasHours) info.push('BUSINESS_HOURS');
  const locationDone = facts.hasPickupPoint && facts.pickupInArea !== false;
  const locationMissing: SetupMissingCode[] = !facts.hasPickupPoint ? ['PICKUP_POINT'] : locationDone ? [] : ['PICKUP_OUTSIDE_AREA'];
  const steps: SetupStep[] = [
    { key: 'ACCOUNT', done: true, missing: [] },
    { key: 'SHOP_INFO', done: info.length === 0, missing: info },
    { key: 'LOCATION', done: locationDone, missing: locationMissing },
    { key: 'FIRST_ITEM', done: facts.hasSellableItem, missing: facts.hasSellableItem ? [] : ['SELLABLE_ITEM'] },
  ];
  const complete = steps.every((step) => step.done);
  const locked = facts.status === 'DISABLED' || facts.ownerLocked;
  const publicVisible = complete && facts.status === 'ACTIVE' && !facts.ownerLocked;
  let state: SetupState;
  if (locked) {
    state = 'LOCKED';
  } else if (facts.requestPending) {
    state = 'NEEDS_REVIEW';
  } else if (!complete) {
    state = facts.activatedAt === null ? 'INCOMPLETE' : 'NEEDS_REVIEW';
  } else {
    state = facts.status === 'ACTIVE' ? 'ACTIVATED' : 'INCOMPLETE';
  }
  return { steps, missing: steps.flatMap((step) => step.missing), completedSteps: steps.filter((step) => step.done).length, complete, state, publicVisible };
}

export function factsOf(snapshot: ShopSnapshot, hasSellableItem: boolean): SetupFacts {
  return {
    status: snapshot.status,
    ownerLocked: snapshot.ownerLocked,
    name: snapshot.name,
    addressText: snapshot.addressText,
    contactPhone: snapshot.contactPhoneNormalized,
    serviceAreaId: snapshot.serviceAreaId,
    areaStatus: snapshot.areaStatus,
    hasHours: snapshot.hours.length > 0,
    hasPickupPoint: snapshot.hasPickupPoint,
    pickupInArea: snapshot.pickupInArea,
    hasSellableItem,
    activatedAt: snapshot.activatedAt,
    requestPending: snapshot.setupRequest !== null,
  };
}

export function effectiveAvailability(availability: ShopAvailability, hasSellableItem: boolean): ShopAvailability {
  const reason: AvailabilityReason = availability.reason;
  if (!hasSellableItem && (reason === 'ONLINE' || reason === 'OUTSIDE_BUSINESS_HOURS')) {
    return { online: false, reason: 'NO_SELLABLE_ITEM', evaluatedAt: availability.evaluatedAt };
  }
  return availability;
}

export function isPublicReason(reason: AvailabilityReason): boolean {
  return reason === 'ONLINE' || reason === 'OUTSIDE_BUSINESS_HOURS';
}
