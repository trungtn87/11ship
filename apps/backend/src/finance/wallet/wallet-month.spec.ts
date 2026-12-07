import { describe, expect, it } from '@jest/globals';
import { monthKeyOf, monthStartMs, nextMonthKey, previousMonthKey } from './wallet-month';

// Owner 2026-12-06: the month rolls over at 00:00 on day 1 in Asia/Ho_Chi_Minh (UTC+7). 23:59 on the last day is the old month, 00:00 on day 1 the new one.
const vn = (year: number, month: number, day: number, hour: number, minute = 0, second = 0, ms = 0): number => Date.UTC(year, month - 1, day, hour - 7, minute, second, ms);

describe('Vietnam calendar month', () => {
  it('23:59:59.999 on the last day is still the old month, 00:00:00.000 on day 1 is the new one', () => {
    expect(monthKeyOf(vn(2026, 12, 31, 23, 59, 59, 999))).toBe('2026-12-01');
    expect(monthKeyOf(vn(2027, 1, 1, 0, 0, 0, 0))).toBe('2027-01-01');
    expect(monthKeyOf(vn(2026, 11, 30, 23, 59, 59, 999))).toBe('2026-11-01');
    expect(monthKeyOf(vn(2026, 12, 1, 0, 0, 0, 0))).toBe('2026-12-01');
  });

  it('is decided by the Vietnam clock, not UTC: 17:00 UTC on the last day is already the next month', () => {
    expect(monthKeyOf(Date.UTC(2026, 11, 31, 16, 59, 59, 999))).toBe('2026-12-01');
    expect(monthKeyOf(Date.UTC(2026, 11, 31, 17, 0, 0, 0))).toBe('2027-01-01');
  });

  it('the start of a month is 00:00 Vietnam time on day 1, and the month of that instant is that month', () => {
    expect(monthStartMs('2027-01-01')).toBe(vn(2027, 1, 1, 0));
    expect(monthStartMs('2026-12-01')).toBe(vn(2026, 12, 1, 0));
    expect(monthKeyOf(monthStartMs('2026-12-01'))).toBe('2026-12-01');
    expect(monthKeyOf(monthStartMs('2026-12-01') - 1)).toBe('2026-11-01');
  });

  it('handles February, leap years and the year boundary', () => {
    expect(monthKeyOf(vn(2028, 2, 29, 23, 59))).toBe('2028-02-01');
    expect(monthKeyOf(vn(2028, 3, 1, 0, 0))).toBe('2028-03-01');
    expect(nextMonthKey('2026-12-01')).toBe('2027-01-01');
    expect(nextMonthKey('2026-01-01')).toBe('2026-02-01');
    expect(previousMonthKey('2027-01-01')).toBe('2026-12-01');
    expect(previousMonthKey('2026-03-01')).toBe('2026-02-01');
  });
});
