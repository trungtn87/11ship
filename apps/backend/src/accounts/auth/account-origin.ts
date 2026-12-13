import { AppEnvironment } from '../../platform/config/app-config';

export type AccountOrigin = 'PHONE_VERIFIED' | 'ADMIN_PROVISIONED' | 'STAGING_FIXTURE' | 'TEST_UNVERIFIED' | 'PHONE_UNVERIFIED';

export type PhoneVerificationStatus = 'VERIFIED' | 'UNVERIFIED_TEST' | 'UNVERIFIED';

export const ACCOUNT_ORIGINS: readonly AccountOrigin[] = Object.freeze([
  'PHONE_VERIFIED',
  'ADMIN_PROVISIONED',
  'STAGING_FIXTURE',
  'TEST_UNVERIFIED',
  'PHONE_UNVERIFIED',
]);

export function isAccountOrigin(value: unknown): value is AccountOrigin {
  return (
    value === 'PHONE_VERIFIED' ||
    value === 'ADMIN_PROVISIONED' ||
    value === 'STAGING_FIXTURE' ||
    value === 'TEST_UNVERIFIED' ||
    value === 'PHONE_UNVERIFIED'
  );
}

export function phoneVerificationStatusOf(origin: AccountOrigin): PhoneVerificationStatus {
  if (origin === 'PHONE_UNVERIFIED') {
    return 'UNVERIFIED';
  }
  return origin === 'STAGING_FIXTURE' || origin === 'TEST_UNVERIFIED' ? 'UNVERIFIED_TEST' : 'VERIFIED';
}

export interface CustomerOriginFacts {
  readonly accountOrigin: string;
  readonly phoneVerified: boolean;
  readonly hasAdminMembership: boolean;
}

export function isOrdinaryClientAccount(facts: CustomerOriginFacts): boolean {
  if (facts.hasAdminMembership) {
    return false;
  }
  if (facts.accountOrigin === 'PHONE_VERIFIED') {
    return facts.phoneVerified;
  }
  if (facts.accountOrigin === 'TEST_UNVERIFIED' || facts.accountOrigin === 'PHONE_UNVERIFIED') {
    return !facts.phoneVerified;
  }
  return false;
}

export function isClientLoginOrigin(origin: AccountOrigin): boolean {
  return origin === 'PHONE_VERIFIED' || origin === 'TEST_UNVERIFIED' || origin === 'PHONE_UNVERIFIED';
}

export interface PolicySubject {
  readonly accountOrigin: AccountOrigin;
  readonly phoneNormalized: string;
}

export interface AccountOriginPolicy {
  readonly unverifiedTestMode: boolean;
  allows(subject: PolicySubject): boolean;
}

export interface AccountOriginPolicyInput {
  readonly appEnv: AppEnvironment | undefined;
  readonly unverifiedTestModeEnabled?: boolean;
}

class Policy implements AccountOriginPolicy {
  constructor(readonly unverifiedTestMode: boolean = false) {}

  allows(subject: PolicySubject): boolean {
    switch (subject.accountOrigin) {
      case 'PHONE_VERIFIED':
      case 'PHONE_UNVERIFIED':
        return true;
      case 'STAGING_FIXTURE':
        return false;
      case 'TEST_UNVERIFIED':
        return this.unverifiedTestMode;
      case 'ADMIN_PROVISIONED':
        return false;
      default:
        return false;
    }
  }
}

export function createAccountOriginPolicy(input: AccountOriginPolicyInput): AccountOriginPolicy {
  const unverifiedTest =
    (input.appEnv === 'development' || input.appEnv === 'test') && input.unverifiedTestModeEnabled === true;
  return new Policy(unverifiedTest);
}

export function standardAccountOriginPolicy(): AccountOriginPolicy {
  return new Policy(false);
}

export const ACCOUNT_ORIGIN_POLICY = Symbol('ACCOUNT_ORIGIN_POLICY');
