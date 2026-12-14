
export const VIETNAM_OFFSET_MS = 7 * 3_600_000;
export const DAY_MS = 86_400_000;

export function vietnamDayWindow(nowMs: number): { fromMs: number; toMs: number } {
  const fromMs = Math.floor((nowMs + VIETNAM_OFFSET_MS) / DAY_MS) * DAY_MS - VIETNAM_OFFSET_MS;
  return { fromMs, toMs: fromMs + DAY_MS };
}
