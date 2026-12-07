
export const SHOP_STATUSES = ['INCOMPLETE', 'ACTIVE', 'DISABLED'] as const;
export type ShopStatus = (typeof SHOP_STATUSES)[number];

export const SERVICE_AREA_STATUSES = ['ACTIVE', 'INACTIVE'] as const;
export type ServiceAreaStatus = (typeof SERVICE_AREA_STATUSES)[number];

export const OWNER_MEMBER_ROLE = 'OWNER';

export type ShopOnboardingState = 'NOT_STARTED' | 'INCOMPLETE' | 'COMPLETED';

export interface OwnerShopEligibility {
  readonly onboarding: ShopOnboardingState;
  readonly selectable: boolean;
}

export const AVAILABILITY_REASONS = [
  'SHOP_DISABLED',
  'SHOP_INCOMPLETE',
  'SERVICE_AREA_INACTIVE',
  'NO_BUSINESS_HOURS',
  'NO_PICKUP_POINT',
  'NO_SELLABLE_ITEM',
  'OUTSIDE_BUSINESS_HOURS',
  'ONLINE',
] as const;
export type AvailabilityReason = (typeof AVAILABILITY_REASONS)[number];

export interface ShopAvailability {
  readonly online: boolean;
  readonly reason: AvailabilityReason;
  readonly evaluatedAt: string;
}
