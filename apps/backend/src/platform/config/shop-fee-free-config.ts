import { parseIsoInstantWithZone } from './shipper-free-config';

export const SHOP_FEE_FREE_UNTIL_ENV = 'SHOP_FEE_FREE_UNTIL';

export interface ShopFeeFreeConfig {
  readonly untilMs: number;
}

export type ShopFeeFreeResult = { readonly ok: true; readonly config: ShopFeeFreeConfig | undefined } | { readonly ok: false; readonly invalid: readonly string[] };

export function parseShopFeeFree(env: Readonly<Record<string, string | undefined>>): ShopFeeFreeResult {
  const raw = env[SHOP_FEE_FREE_UNTIL_ENV];
  if (raw === undefined || raw.trim() === '') {
    return { ok: true, config: undefined };
  }
  const untilMs = parseIsoInstantWithZone(raw.trim());
  if (untilMs === undefined) {
    return { ok: false, invalid: [SHOP_FEE_FREE_UNTIL_ENV] };
  }
  return { ok: true, config: { untilMs } };
}
