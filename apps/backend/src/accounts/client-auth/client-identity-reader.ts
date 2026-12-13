import { Injectable } from '@nestjs/common';
import { CustomerProfileRepository } from '../auth/customer-profile-repository';
import { PhoneVerificationStatus, phoneVerificationStatusOf } from '../auth/account-origin';
import { CUSTOMER_ROLE } from '../auth/auth-constants';
import { UserRepository } from '../auth/user-repository';
import { DriverEligibilityReader } from '../../orders-delivery/driver/driver-eligibility-reader';
import { DriverOnboardingState } from '../../orders-delivery/driver/driver-types';
import { ShopEligibilityReader } from '../../merchants/shop/shop-eligibility-reader';
import { ShopOnboardingState } from '../../merchants/shop/shop-types';
import { TransactionContext } from '../../platform/transaction/transaction-context';
import { ClientApp, PUBLIC_CUSTOMER, PUBLIC_DRIVER, PUBLIC_SHOP_OWNER } from './client-auth-constants';
import { publicContextOf } from './client-context';

export interface ClientIdentity {
  readonly user_id: string;
  readonly phone_normalized: string;
  readonly available_roles: string[];
  readonly active_role: string | null;
  readonly profile: { readonly full_name: string | null; readonly version: number | null };
  readonly phone_verification_status: PhoneVerificationStatus;
  readonly capabilities: {
    readonly customer_access: boolean;
    readonly shop_profile_read: boolean;
    readonly shop_manage: boolean;
    readonly driver_profile_read: boolean;
  };
  readonly onboarding: { readonly shop: ShopOnboardingState; readonly driver: DriverOnboardingState };
  readonly onboarding_required: boolean;
  readonly role_selection_required: boolean;
  readonly account_status?: 'LOCKED';
  readonly limited_access?: 'WALLET_ONLY';
  readonly deletion_locked?: true;
}

export interface ClientIdentityInput {
  readonly userId: string;
  readonly phoneNormalized: string;
  readonly app: ClientApp;
  readonly enabled: boolean;
  readonly storedActiveRole: string | null;
  readonly limited?: boolean;
}

@Injectable()
export class ClientIdentityReader {
  constructor(
    private readonly users: UserRepository,
    private readonly customers: CustomerProfileRepository,
    private readonly shops: ShopEligibilityReader,
    private readonly drivers: DriverEligibilityReader,
  ) {}

  async selectableContexts(context: TransactionContext, userId: string): Promise<string[]> {
    const held = new Set(await this.users.rolesAmong(context, userId, [CUSTOMER_ROLE, 'SHOP', 'DRIVER']));
    const shop = await this.shops.ownerShopEligibility(context, userId);
    const driver = await this.drivers.ownerDriverEligibility(context, userId);
    return selectableOf(held, shop.selectable, driver.selectable);
  }

  async read(context: TransactionContext, input: ClientIdentityInput): Promise<ClientIdentity> {
    if (input.limited === true) {
      const profile = await this.customers.findProfile(context, input.userId);
      const deletionLocked = await this.users.isLockedForDeletion(context, input.userId);
      return {
        user_id: input.userId,
        phone_normalized: input.phoneNormalized,
        available_roles: [],
        active_role: null,
        profile: { full_name: profile?.fullName ?? null, version: profile?.version ?? null },
        phone_verification_status: await this.#verificationOf(context, input.userId),
        capabilities: { customer_access: false, shop_profile_read: false, shop_manage: false, driver_profile_read: false },
        onboarding: { shop: 'NOT_STARTED', driver: 'NOT_STARTED' },
        onboarding_required: false,
        role_selection_required: false,
        account_status: 'LOCKED',
        limited_access: 'WALLET_ONLY',
        ...(deletionLocked ? { deletion_locked: true as const } : {}),
      };
    }
    const held = new Set(await this.users.rolesAmong(context, input.userId, [CUSTOMER_ROLE, 'SHOP', 'DRIVER']));
    const profile = await this.customers.findProfile(context, input.userId);
    const shop = await this.shops.ownerShopEligibility(context, input.userId);
    const driver = await this.drivers.ownerDriverEligibility(context, input.userId);

    const available = selectableOf(held, shop.selectable, driver.selectable);

    const storedPublic = input.storedActiveRole === null ? undefined : publicContextOf(input.storedActiveRole);
    const activeRole = storedPublic !== undefined && available.includes(storedPublic) ? storedPublic : null;

    const onboardingRequired =
      input.app === 'FOOD' ? !(held.has(CUSTOMER_ROLE) && profile !== undefined) : driver.onboarding === 'NOT_STARTED';

    return {
      user_id: input.userId,
      phone_normalized: input.phoneNormalized,
      available_roles: available,
      active_role: activeRole,
      profile: { full_name: profile?.fullName ?? null, version: profile?.version ?? null },
      phone_verification_status: await this.#verificationOf(context, input.userId),
      capabilities: {
        customer_access: input.enabled && held.has(CUSTOMER_ROLE),
        shop_profile_read: input.enabled && shop.onboarding !== 'NOT_STARTED',
        shop_manage: input.enabled && held.has('SHOP') && shop.selectable,
        driver_profile_read: input.enabled && driver.onboarding !== 'NOT_STARTED',
      },
      onboarding: { shop: shop.onboarding, driver: driver.onboarding },
      onboarding_required: onboardingRequired,
      role_selection_required: available.length > 0 && activeRole === null,
    };
  }

  async #verificationOf(context: TransactionContext, userId: string): Promise<PhoneVerificationStatus> {
    const user = await this.users.findById(context, userId);
    return user === undefined ? 'UNVERIFIED' : phoneVerificationStatusOf(user.accountOrigin);
  }
}

function selectableOf(held: ReadonlySet<string>, shopSelectable: boolean, driverSelectable: boolean): string[] {
  const available: string[] = [];
  if (held.has(CUSTOMER_ROLE)) {
    available.push(PUBLIC_CUSTOMER);
  }
  if (held.has('SHOP') && shopSelectable) {
    available.push(PUBLIC_SHOP_OWNER);
  }
  if (held.has('DRIVER') && driverSelectable) {
    available.push(PUBLIC_DRIVER);
  }
  return available;
}
