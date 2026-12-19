import { describe, expect, it } from '@jest/globals';
import { loadConfig, formatInvalidConfigMessage } from './app-config';
import { parseShipperFree, parseIsoInstantWithZone } from './shipper-free-config';
import { ShipperFreeWindow } from './shipper-free-window';

const env = (value: string | undefined) => ({ SHIPPER_FREE_UNTIL: value });

describe('SHIPPER_FREE_UNTIL parsing', () => {
  it('unset or blank means no free window (behaviour unchanged)', () => {
    expect(parseShipperFree({})).toEqual({ ok: true, config: undefined });
    expect(parseShipperFree(env(''))).toEqual({ ok: true, config: undefined });
    expect(parseShipperFree(env('   '))).toEqual({ ok: true, config: undefined });
  });

  it('accepts an ISO-8601 instant with a timezone, and reads the instant exactly', () => {
    expect(parseShipperFree(env('2026-12-28T23:59:59+07:00'))).toEqual({ ok: true, config: { untilMs: Date.UTC(2026, 11, 28, 16, 59, 59) } });
    expect(parseShipperFree(env('2026-12-28T16:59:59Z'))).toEqual({ ok: true, config: { untilMs: Date.UTC(2026, 11, 28, 16, 59, 59) } });
    expect(parseShipperFree(env('2026-12-28T23:59+07:00'))).toEqual({ ok: true, config: { untilMs: Date.UTC(2026, 11, 28, 16, 59, 0) } });
  });

  it('keeps milliseconds: 23:59:59.999 ends at .999, not at the whole second', () => {
    const at = (text: string) => parseShipperFree(env(text));
    expect(at('2026-12-28T23:59:59.999+07:00')).toEqual({ ok: true, config: { untilMs: Date.UTC(2026, 11, 28, 16, 59, 59, 999) } });
    expect(at('2026-12-28T23:59:59.9+07:00')).toEqual({ ok: true, config: { untilMs: Date.UTC(2026, 11, 28, 16, 59, 59, 900) } });
    expect(at('2026-12-28T23:59:59.05Z')).toEqual({ ok: true, config: { untilMs: Date.UTC(2026, 11, 28, 23, 59, 59, 50) } });
  });

  it('applies different offsets to the same instant correctly, including sub-second values', () => {
    const utcMs = Date.UTC(2026, 11, 28, 23, 59, 59, 999);
    expect(parseIsoInstantWithZone('2026-12-28T23:59:59.999+00:00')).toBe(utcMs);
    expect(parseIsoInstantWithZone('2026-12-28T23:59:59.999Z')).toBe(utcMs);
    expect(parseIsoInstantWithZone('2026-12-28T18:59:59.999-05:00')).toBe(utcMs);
    expect(parseIsoInstantWithZone('2026-12-29T05:44:59.999+05:45')).toBe(utcMs);
    expect(parseIsoInstantWithZone('2026-12-28T23:59:59.999+07:00')).toBe(utcMs - 7 * 3_600_000);
  });

  it('rejects malformed values, a missing timezone and impossible dates, naming only the variable', () => {
    for (const bad of ['2026-12-28', '2026-12-28T23:59:59', '28/12/2026 23:59', 'tomorrow', '2026-02-30T00:00:00Z', '2026-13-01T00:00:00Z', '2026-12-28T25:00:00Z', '2026-12-28T10:00:00+7']) {
      expect(parseShipperFree(env(bad))).toEqual({ ok: false, invalid: ['SHIPPER_FREE_UNTIL'] });
    }
    expect(parseIsoInstantWithZone('2026-12-28T23:59:59+07:00')).toBeDefined();
  });

  it('a bad value stops the configuration check (loadConfig fails and names SHIPPER_FREE_UNTIL, not its value)', () => {
    const result = loadConfig({
      APP_ENV: 'test',
      DATABASE_URL: 'postgres://ship11_test:SECRET_MARKER@127.0.0.1:5433/ship11_test',
      SHIPPER_FREE_UNTIL: 'not-a-date',
    });
    expect(result.ok).toBe(false);
    if (result.ok) throw new Error('expected rejection');
    expect(result.invalid).toContain('SHIPPER_FREE_UNTIL');
    expect(formatInvalidConfigMessage(result.invalid)).not.toContain('not-a-date');
  });

  it('a valid value is carried into the configuration; an empty one leaves it absent', () => {
    const base = { APP_ENV: 'test', DATABASE_URL: 'postgres://ship11_test:x@127.0.0.1:5433/ship11_test' };
    const valid = loadConfig({ ...base, SHIPPER_FREE_UNTIL: '2026-12-28T23:59:59+07:00' });
    expect(valid.ok && valid.config.shipperFree?.untilMs).toBe(Date.UTC(2026, 11, 28, 16, 59, 59));
    const empty = loadConfig({ ...base, SHIPPER_FREE_UNTIL: '' });
    expect(empty.ok && empty.config.shipperFree).toBeUndefined();
  });
});

describe('ShipperFreeWindow', () => {
  const window = (untilMs?: number) => new ShipperFreeWindow({ shipperFeeEnabled: true, shipperFree: untilMs === undefined ? undefined : { untilMs } } as never);
  it('is open strictly before the end instant and closed at and after it; never open without a value', () => {
    const until = Date.UTC(2026, 11, 28, 16, 59, 59);
    expect(window(until).isFreeAt(until - 1)).toBe(true);
    expect(window(until).isFreeAt(until)).toBe(false);
    expect(window(until).isFreeAt(until + 1)).toBe(false);
    expect(window(undefined).isFreeAt(0)).toBe(false);
  });
});
