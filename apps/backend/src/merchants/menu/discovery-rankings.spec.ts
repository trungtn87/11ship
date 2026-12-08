import { describe, expect, it } from '@jest/globals';
import { rankSoldToday, vietnamDayWindow } from './discovery-rankings';

const at = (iso: string) => Date.parse(iso);

describe('Top món mua trong ngày: Vietnam day window (UTC+7, 00:00 to 24:00)', () => {
  it('starts at 00:00 Vietnam time and ends at the next 00:00 (exclusive)', () => {
    // 2026-12-08 00:00 Asia/Ho_Chi_Minh is 2026-12-07T17:00:00Z.
    const window = vietnamDayWindow(at('2026-12-08T09:30:00Z'));
    expect(window.fromMs).toBe(at('2026-12-07T17:00:00Z'));
    expect(window.toMs).toBe(at('2026-12-08T17:00:00Z'));
  });

  it('puts 23:59:59 Vietnam time in the day that ends there, and 00:00 Vietnam time in the new day', () => {
    expect(vietnamDayWindow(at('2026-12-07T16:59:59.999Z')).fromMs).toBe(at('2026-12-06T17:00:00Z'));
    expect(vietnamDayWindow(at('2026-12-07T17:00:00Z')).fromMs).toBe(at('2026-12-07T17:00:00Z'));
  });

  it('is the same day for the whole of 23:59 Vietnam time', () => {
    const window = vietnamDayWindow(at('2026-12-08T16:59:00Z'));
    expect(window.fromMs).toBe(at('2026-12-07T17:00:00Z'));
  });
});

describe('Top món mua trong ngày: ordering and cut', () => {
  const candidate = (itemId: string, folded: string) => ({ itemId, folded, shopId: 'shop' });

  it('orders by quantity bought today, then folded name, then item id', () => {
    const candidates = [candidate('c', 'bun'), candidate('b', 'banh xeo'), candidate('a', 'banh xeo'), candidate('d', 'com')];
    const sold = new Map([
      ['a', 5],
      ['b', 5],
      ['c', 9],
      ['d', 5],
    ]);
    expect(rankSoldToday(candidates, sold, 10).map((row) => row.itemId)).toEqual(['c', 'a', 'b', 'd']);
  });

  it('drops a dish with no sale today and never returns more than the limit', () => {
    const candidates = [candidate('x', 'x'), candidate('y', 'y'), candidate('z', 'z')];
    const sold = new Map([
      ['x', 0],
      ['y', 2],
      ['z', 1],
    ]);
    expect(rankSoldToday(candidates, sold, 1).map((row) => row.itemId)).toEqual(['y']);
    expect(rankSoldToday(candidates, sold, 30).map((row) => row.itemId)).toEqual(['y', 'z']);
  });

  it('returns an empty list when nothing was sold today (a normal answer)', () => {
    expect(rankSoldToday([candidate('x', 'x')], new Map(), 5)).toEqual([]);
  });

  it('carries the sales count as soldToday on each row', () => {
    const [row] = rankSoldToday([candidate('x', 'x')], new Map([['x', 4]]), 5);
    expect(row?.soldToday).toBe(4);
  });
});
