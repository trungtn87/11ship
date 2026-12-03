// Shipper commission-free window (Owner decision, 2026-12-03). One environment variable, shared by every Shipper:
//
//   SHIPPER_FREE_UNTIL   unset or empty: no free window, behaviour exactly as before.
//                        An ISO-8601 instant WITH a timezone, e.g. 2026-12-28T23:59:59+07:00 (Z is accepted too).
//                        Any other value is INVALID: startup stops and names the variable (it is never silently ignored).
//
// Pure validation: nothing here reads the environment by itself. Only the NAME of the variable is ever reported, never its value.

export const SHIPPER_FREE_UNTIL_ENV = 'SHIPPER_FREE_UNTIL';

export interface ShipperFreeConfig {
  /** The instant (epoch milliseconds) at which the free window ends. The window is open while `now < untilMs`. */
  readonly untilMs: number;
}

export type ShipperFreeResult = { readonly ok: true; readonly config: ShipperFreeConfig | undefined } | { readonly ok: false; readonly invalid: readonly string[] };

const ISO_WITH_ZONE = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,3}))?)?(Z|[+-](\d{2}):(\d{2}))$/;

/** Parses the instant; undefined when the text is not a real calendar moment with a timezone. */
export function parseIsoInstantWithZone(raw: string): number | undefined {
  const match = ISO_WITH_ZONE.exec(raw);
  if (match === null) {
    return undefined;
  }
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const hour = Number(match[4]);
  const minute = Number(match[5]);
  const second = match[6] === undefined ? 0 : Number(match[6]);
  // Fractions are kept: ".9" is 900 ms, ".999" is 999 ms. Dropping them would end the window early by up to 999 ms.
  const millisecond = match[7] === undefined ? 0 : Number(match[7].padEnd(3, '0'));
  const zone = match[8] ?? '';
  const offsetHour = match[9] === undefined ? 0 : Number(match[9]);
  const offsetMinute = match[10] === undefined ? 0 : Number(match[10]);
  // Reject impossible calendar values (e.g. 2026-02-30) instead of letting Date roll them over.
  const probe = new Date(Date.UTC(year, month - 1, day));
  if (probe.getUTCFullYear() !== year || probe.getUTCMonth() !== month - 1 || probe.getUTCDate() !== day) {
    return undefined;
  }
  if (hour > 23 || minute > 59 || second > 59 || offsetHour > 23 || offsetMinute > 59) {
    return undefined;
  }
  let sign = 1;
  if (zone !== 'Z') {
    sign = zone.startsWith('-') ? -1 : 1;
  }
  const localAsUtc = Date.UTC(year, month - 1, day, hour, minute, second, millisecond);
  const offsetMs = zone === 'Z' ? 0 : sign * (offsetHour * 60 + offsetMinute) * 60_000;
  const instant = localAsUtc - offsetMs;
  return Number.isFinite(instant) ? instant : undefined;
}

export function parseShipperFree(env: Readonly<Record<string, string | undefined>>): ShipperFreeResult {
  const raw = env[SHIPPER_FREE_UNTIL_ENV];
  if (raw === undefined || raw.trim() === '') {
    return { ok: true, config: undefined };
  }
  const untilMs = parseIsoInstantWithZone(raw.trim());
  if (untilMs === undefined) {
    return { ok: false, invalid: [SHIPPER_FREE_UNTIL_ENV] };
  }
  return { ok: true, config: { untilMs } };
}
