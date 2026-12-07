
const VN_OFFSET_MS = 7 * 3_600_000;

function pad(value: number, width: number): string {
  return String(value).padStart(width, '0');
}

export function monthKeyOf(epochMs: number): string {
  const vn = new Date(epochMs + VN_OFFSET_MS);
  return `${pad(vn.getUTCFullYear(), 4)}-${pad(vn.getUTCMonth() + 1, 2)}-01`;
}

export function nextMonthKey(key: string): string {
  const year = Number(key.slice(0, 4));
  const month = Number(key.slice(5, 7));
  return month === 12 ? `${pad(year + 1, 4)}-01-01` : `${pad(year, 4)}-${pad(month + 1, 2)}-01`;
}

export function monthStartMs(key: string): number {
  const year = Number(key.slice(0, 4));
  const month = Number(key.slice(5, 7));
  return Date.UTC(year, month - 1, 1) - VN_OFFSET_MS;
}

export function previousMonthKey(key: string): string {
  const year = Number(key.slice(0, 4));
  const month = Number(key.slice(5, 7));
  return month === 1 ? `${pad(year - 1, 4)}-12-01` : `${pad(year, 4)}-${pad(month - 1, 2)}-01`;
}
