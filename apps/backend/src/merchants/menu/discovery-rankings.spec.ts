import { describe, expect, it } from '@jest/globals';
import { vietnamDayWindow } from './discovery-rankings';

const at = (iso: string) => Date.parse(iso);

describe('Top món mua trong ngày: Vietnam day window (UTC+7, 00:00 to 24:00)', () => {
  it('starts at 00:00 Vietnam time and ends at the next 00:00 (exclusive)', () => {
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
