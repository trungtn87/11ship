import { describe, expect, it } from '@jest/globals';
import { TransactionContext } from '../../platform/transaction/transaction-context';
import { dailyActiveDays, DailyActiveReader } from './daily-active-reader';

function context(rows: Array<{ day: string; role: string | null; users: string }>, first: string | null) {
  const calls: unknown[][] = [];
  const c = {
    isActive: true,
    query: async (sql: string, params: unknown[] = []) => {
      calls.push(params);
      return sql.includes('min(day)') ? { rows: [{ first_day: first }] as never[], rowCount: 1 } : { rows: rows as never[], rowCount: rows.length };
    },
  } as unknown as TransactionContext;
  return { c, calls };
}

const NOW = Date.parse('2026-12-31T05:00:00Z');

describe('DailyActiveReader', () => {
  it('returns seven zero days and no start day when nothing was recorded', async () => {
    const { c, calls } = context([], null);
    const out = await new DailyActiveReader().summary(c, NOW);
    expect(out.since_day).toBeNull();
    expect(out.today).toBe('2026-12-31');
    const days = out.days as Array<Record<string, unknown>>;
    expect(days.map((d) => d.day)).toEqual(['2026-12-25', '2026-12-26', '2026-12-27', '2026-12-28', '2026-12-29', '2026-12-30', '2026-12-31']);
    expect(days.every((d) => d.customer === 0 && d.shop === 0 && d.driver === 0 && d.total === 0)).toBe(true);
    expect(calls[0]).toEqual(['2026-12-25', '2026-12-31']);
  });

  it('splits roles per day and takes the total from the distinct user count of the day', async () => {
    const { c } = context(
      [
        { day: '2026-12-31', role: 'CUSTOMER', users: '5' },
        { day: '2026-12-31', role: 'SHOP', users: '2' },
        { day: '2026-12-31', role: 'DRIVER', users: '3' },
        { day: '2026-12-31', role: null, users: '8' },
        { day: '2026-12-30', role: 'CUSTOMER', users: '1' },
        { day: '2026-12-30', role: null, users: '1' },
        { day: '2026-11-01', role: null, users: '99' },
      ],
      '2026-12-30',
    );
    const out = await new DailyActiveReader().summary(c, NOW);
    const days = out.days as Array<Record<string, unknown>>;
    expect(out.since_day).toBe('2026-12-30');
    expect(days[6]).toEqual({ day: '2026-12-31', customer: 5, shop: 2, driver: 3, total: 8 });
    expect(days[5]).toEqual({ day: '2026-12-30', customer: 1, shop: 0, driver: 0, total: 1 });
  });

  it('rolls the window at Vietnam midnight', () => {
    expect(dailyActiveDays(Date.parse('2026-12-31T16:59:59Z')).at(-1)).toBe('2026-12-31');
    expect(dailyActiveDays(Date.parse('2026-12-31T17:00:00Z')).at(-1)).toBe('2027-01-01');
  });
});
