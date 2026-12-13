import { OwnerDriverEligibility } from '../../orders-delivery/driver/driver-types';
import { OwnerShopEligibility } from '../../merchants/shop/shop-types';

export function availableRoles(
  held: readonly string[],
  shop: OwnerShopEligibility,
  driver: OwnerDriverEligibility,
): string[] {
  return held.filter((role) => (role !== 'SHOP' || shop.selectable) && (role !== 'DRIVER' || driver.selectable));
}

export function effectiveActiveRole(available: readonly string[], stored: string | null): string | null {
  return stored !== null && available.includes(stored) ? stored : null;
}

export interface RoleContext {
  readonly available_roles: string[];
  readonly onboarding_required: boolean;
  readonly role_selection_required: boolean;
}

export function roleContext(
  held: readonly string[],
  shop: OwnerShopEligibility,
  driver: OwnerDriverEligibility,
  activeRole: string | null,
): RoleContext {
  const roles = availableRoles(held, shop, driver);
  return {
    available_roles: roles,
    onboarding_required:
      roles.length === 0 && shop.onboarding !== 'COMPLETED' && driver.onboarding === 'NOT_STARTED',
    role_selection_required: roles.length > 0 && effectiveActiveRole(roles, activeRole) === null,
  };
}
