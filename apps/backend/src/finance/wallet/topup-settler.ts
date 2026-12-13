export type TopupSettler = { readonly kind: 'ADMIN'; readonly userId: string } | { readonly kind: 'SEPAY_WEBHOOK' };

export const SEPAY_WEBHOOK_SETTLER_TOKEN = 'SEPAY_WEBHOOK';

export function settlerColumns(settler: TopupSettler): { readonly userId: string | null; readonly system: string | null } {
  return settler.kind === 'ADMIN' ? { userId: settler.userId, system: null } : { userId: null, system: SEPAY_WEBHOOK_SETTLER_TOKEN };
}
