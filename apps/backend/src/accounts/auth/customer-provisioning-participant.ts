import { randomUUID } from 'node:crypto';
import { Inject, Injectable, Optional } from '@nestjs/common';
import { TechnicalError } from '../../platform/common/app-errors';
import {
  ACCOUNT_ORIGIN_POLICY,
  AccountOriginPolicy,
  isOrdinaryClientAccount,
  standardAccountOriginPolicy,
} from './account-origin';
import { isCanonicalUuid } from '../../platform/shared/identifiers';
import { TransactionContext } from '../../platform/transaction/transaction-context';
import {
  CONSENT_CLIENT_APPS,
  CONSENT_VERSION_PATTERN,
  ConsentClientApp,
  CUSTOMER_ROLE,
} from './auth-constants';
import { CustomerProfileRepository } from './customer-profile-repository';
import { UserRepository } from './user-repository';

export interface CustomerConsentInput {
  readonly termsVersion: string;
  readonly privacyVersion: string;
  readonly clientApp: ConsentClientApp;
}

export interface CustomerProvisioningOptions {
  readonly initialFullName?: string;
}

export interface CustomerProvisioningResult {
  readonly roleGranted: boolean;
  readonly profileCreated: boolean;
  readonly consentRecorded: boolean;
}

@Injectable()
export class CustomerProvisioningParticipant {
  constructor(
    private readonly users: UserRepository,
    private readonly customers: CustomerProfileRepository,
    @Optional() @Inject(ACCOUNT_ORIGIN_POLICY) private readonly policy: AccountOriginPolicy = standardAccountOriginPolicy(),
  ) {}

  async provision(
    context: TransactionContext,
    userId: string,
    consent?: CustomerConsentInput,
    options: CustomerProvisioningOptions = {},
  ): Promise<CustomerProvisioningResult> {
    if (!isCanonicalUuid(userId)) {
      throw new TechnicalError('internal', 'Customer provisioning needs a canonical user id');
    }
    if (consent !== undefined && !isValidConsent(consent)) {
      throw new TechnicalError('internal', 'Customer provisioning got an invalid consent input');
    }
    if (options.initialFullName !== undefined && !isValidInitialName(options.initialFullName)) {
      throw new TechnicalError('internal', 'Customer provisioning got an invalid initial name');
    }

    const eligibility = await this.customers.lockEligibility(context, userId);
    if (
      eligibility === undefined ||
      !isOrdinaryClientAccount(eligibility) ||
      (eligibility.accountOrigin === 'TEST_UNVERIFIED' && !this.policy.unverifiedTestMode)
    ) {
      throw new TechnicalError('internal', 'Account is not eligible for the customer role');
    }

    const roleGranted = await this.users.grantRole(context, userId, CUSTOMER_ROLE);
    const profileCreated =
      options.initialFullName === undefined
        ? await this.customers.insertProfileIfAbsent(context, userId)
        : await this.customers.insertProfileIfAbsent(context, userId, options.initialFullName);
    const consentRecorded =
      consent === undefined
        ? false
        : await this.customers.insertConsentIfAbsent(context, {
            consentId: randomUUID(),
            userId,
            termsVersion: consent.termsVersion,
            privacyVersion: consent.privacyVersion,
            clientApp: consent.clientApp,
          });

    return { roleGranted, profileCreated, consentRecorded };
  }
}

function isValidInitialName(name: string): boolean {
  if (typeof name !== 'string') {
    return false;
  }
  const length = [...name].length;
  return length >= 1 && length <= 120;
}

function isValidConsent(consent: CustomerConsentInput): boolean {
  return (
    typeof consent.termsVersion === 'string' &&
    CONSENT_VERSION_PATTERN.test(consent.termsVersion) &&
    typeof consent.privacyVersion === 'string' &&
    CONSENT_VERSION_PATTERN.test(consent.privacyVersion) &&
    (CONSENT_CLIENT_APPS as readonly string[]).includes(consent.clientApp)
  );
}
