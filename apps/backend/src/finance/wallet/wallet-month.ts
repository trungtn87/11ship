// Calendar month in Asia/Ho_Chi_Minh (UTC+7, no daylight saving) for the monthly promotion buckets and the shop fee settlement (Owner decision 2026-12-06).
// A month key is the first day of the month as `YYYY-MM-01`. The month rolls over at 00:00 on day 1 Vietnam time: 23:59:59.999 on the last day is still the
// old month, 00:00:00.000 on day 1 is the new one.

const VN_OFFSET_MS = 7 * 3_600_000;

function pad(value: number, width: number): string {
  return String(value).padStart(width, '0');
}

/** `YYYY-MM-01` of the Vietnam month that contains the instant. */
export function monthKeyOf(epochMs: number): string {
  const vn = new Date(epochMs + VN_OFFSET_MS);
  return `${pad(vn.getUTCFullYear(), 4)}-${pad(vn.getUTCMonth() + 1, 2)}-01`;
}

/** The month key after `key` (`2026-12-01` -> `2027-01-01`). */
export function nextMonthKey(key: string): string {
  const year = Number(key.slice(0, 4));
  const month = Number(key.slice(5, 7));
  return month === 12 ? `${pad(year + 1, 4)}-01-01` : `${pad(year, 4)}-${pad(month + 1, 2)}-01`;
}

/** The instant (epoch ms) of 00:00 Vietnam time on day 1 of the month `key` (`2026-12-01` -> 2026-11-30T17:00:00Z for the start of Dec). */
export function monthStartMs(key: string): number {
  const year = Number(key.slice(0, 4));
  const month = Number(key.slice(5, 7));
  return Date.UTC(year, month - 1, 1) - VN_OFFSET_MS;
}

/** The month key before `key` (`2027-01-01` -> `2026-12-01`). */
export function previousMonthKey(key: string): string {
  const year = Number(key.slice(0, 4));
  const month = Number(key.slice(5, 7));
  return month === 1 ? `${pad(year - 1, 4)}-12-01` : `${pad(year, 4)}-${pad(month - 1, 2)}-01`;
}
