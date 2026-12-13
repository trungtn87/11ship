
export const DRIVER_TYPES = ['EXTERNAL', 'PLATFORM'] as const;
export type DriverType = (typeof DRIVER_TYPES)[number];

export const DRIVER_STATUSES = ['PENDING', 'ACTIVE', 'SUSPENDED', 'CLOSING', 'CLOSED'] as const;
export type DriverStatus = (typeof DRIVER_STATUSES)[number];

export const DRIVER_ONBOARDING_STATES = [
  'NOT_STARTED',
  'PENDING_APPROVAL',
  'ACTIVE',
  'SUSPENDED',
  'CLOSING',
  'CLOSED',
] as const;
export type DriverOnboardingState = (typeof DRIVER_ONBOARDING_STATES)[number];

export interface OwnerDriverEligibility {
  readonly onboarding: DriverOnboardingState;
  readonly selectable: boolean;
}

export const DRIVER_REVIEW_STATES = ['DRAFT', 'SUBMITTED', 'REJECTED', 'APPROVED'] as const;
export type DriverReviewState = (typeof DRIVER_REVIEW_STATES)[number];

export const BANK_VERIFICATION_STATES = ['UNVERIFIED', 'VERIFIED', 'REJECTED'] as const;
export type BankVerificationState = (typeof BANK_VERIFICATION_STATES)[number];
