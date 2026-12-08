import { CUSTOMER_ROLE } from '../auth/auth-constants';
import { ClientApp, PUBLIC_CUSTOMER, PUBLIC_DRIVER, PUBLIC_SHOP_OWNER } from './client-auth-constants';

export const PUBLIC_CONTEXTS = [PUBLIC_CUSTOMER, PUBLIC_SHOP_OWNER, PUBLIC_DRIVER] as const;
export type PublicContext = (typeof PUBLIC_CONTEXTS)[number];

export function isPublicContext(value: unknown): value is PublicContext {
  return typeof value === 'string' && (PUBLIC_CONTEXTS as readonly string[]).includes(value);
}

export function publicContextOf(storageRole: string): PublicContext | undefined {
  switch (storageRole) {
    case CUSTOMER_ROLE:
      return PUBLIC_CUSTOMER;
    case 'SHOP':
      return PUBLIC_SHOP_OWNER;
    case 'DRIVER':
      return PUBLIC_DRIVER;
    default:
      return undefined;
  }
}

export function storageRoleOf(context: PublicContext): string {
  switch (context) {
    case PUBLIC_CUSTOMER:
      return CUSTOMER_ROLE;
    case PUBLIC_SHOP_OWNER:
      return 'SHOP';
    case PUBLIC_DRIVER:
      return 'DRIVER';
  }
}

export function contextAllowedForApp(app: ClientApp, context: PublicContext): boolean {
  if (app === 'FOOD') {
    return context !== PUBLIC_DRIVER;
  }
  return context !== PUBLIC_SHOP_OWNER;
}

export function defaultContextFor(app: ClientApp, selectable: readonly string[]): PublicContext | null {
  const preference: readonly PublicContext[] = app === 'FOOD' ? [PUBLIC_CUSTOMER] : [PUBLIC_DRIVER, PUBLIC_CUSTOMER];
  return preference.find((context) => selectable.includes(context)) ?? null;
}
