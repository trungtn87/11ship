
export const VIETNAM_OFFSET_MS = 7 * 3_600_000;
export const DAY_MS = 86_400_000;

export function vietnamDayWindow(nowMs: number): { fromMs: number; toMs: number } {
  const fromMs = Math.floor((nowMs + VIETNAM_OFFSET_MS) / DAY_MS) * DAY_MS - VIETNAM_OFFSET_MS;
  return { fromMs, toMs: fromMs + DAY_MS };
}

export interface RankedCandidate {
  readonly itemId: string;
  readonly folded: string;
  readonly shopId: string;
}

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
