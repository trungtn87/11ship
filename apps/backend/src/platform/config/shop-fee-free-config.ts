import { parseIsoInstantWithZone } from './shipper-free-config';

// Shop platform-fee free window (Owner decision 2026-12-06). One environment variable, shared by every shop; same rules as SHIPPER_FREE_UNTIL:
//
//   SHOP_FEE_FREE_UNTIL  unset or empty: no free window, behaviour exactly as before.
//                        An ISO-8601 instant WITH a timezone, e.g. 2026-12-28T23:59:59+07:00 (Z is accepted too).
//                        Any other value is INVALID: startup stops and names the variable (it is never silently ignored).
//
// Only the NAME of the variable is ever reported, never its value.

export const SHOP_FEE_FREE_UNTIL_ENV = 'SHOP_FEE_FREE_UNTIL';

export interface ShopFeeFreeConfig {
  /** The instant (epoch milliseconds) at which the free window ends. The window is open while `now < untilMs`. */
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
