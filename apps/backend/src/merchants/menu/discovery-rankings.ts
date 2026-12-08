// The day ranking of M02 ("Top món mua trong ngày"): the dishes bought most today in one area. Pure functions: the caller reads the
// sales counts (Orders) and the visible dishes (Menu) and passes them in; nothing here touches the database or the process clock.

/** Vietnam has no daylight saving time: the day is a fixed UTC+7 offset. */
export const VIETNAM_OFFSET_MS = 7 * 3_600_000;
export const DAY_MS = 86_400_000;

/** The Vietnam day that contains `nowMs`, as [fromMs, toMs): 00:00 included, 24:00 (the next 00:00) excluded. */
export function vietnamDayWindow(nowMs: number): { fromMs: number; toMs: number } {
  const fromMs = Math.floor((nowMs + VIETNAM_OFFSET_MS) / DAY_MS) * DAY_MS - VIETNAM_OFFSET_MS;
  return { fromMs, toMs: fromMs + DAY_MS };
}

export interface RankedCandidate {
  readonly itemId: string;
  readonly folded: string;
  readonly shopId: string;
}

/**
 * Order: the most bought first, then the folded name, then the item id (the same tie-break as the dish search, so the list is stable).
 * Dishes with no sale are dropped; the list is cut to `limit`.
 */
export function rankSoldToday<T extends RankedCandidate>(candidates: readonly T[], soldToday: ReadonlyMap<string, number>, limit: number): (T & { soldToday: number })[] {
  return candidates
    .map((candidate) => ({ ...candidate, soldToday: soldToday.get(candidate.itemId) ?? 0 }))
    .filter((candidate) => candidate.soldToday > 0)
    .sort((a, b) => {
      if (a.soldToday !== b.soldToday) return b.soldToday - a.soldToday;
      if (a.folded !== b.folded) return a.folded < b.folded ? -1 : 1;
      return a.itemId < b.itemId ? -1 : a.itemId > b.itemId ? 1 : 0;
    })
    .slice(0, limit);
}
