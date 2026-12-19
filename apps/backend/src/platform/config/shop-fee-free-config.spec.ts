import { describe, expect, it } from '@jest/globals';
import { formatInvalidConfigMessage, loadConfig } from './app-config';
import { parseShopFeeFree } from './shop-fee-free-config';
import { ShopFeeFreeWindow } from './shop-fee-free-window';

const env = (value: string | undefined) => ({ SHOP_FEE_FREE_UNTIL: value });

describe('SHOP_FEE_FREE_UNTIL parsing (same format as SHIPPER_FREE_UNTIL)', () => {
  it('unset or blank means no free window', () => {
    expect(parseShopFeeFree({})).toEqual({ ok: true, config: undefined });
    expect(parseShopFeeFree(env(''))).toEqual({ ok: true, config: undefined });
    expect(parseShopFeeFree(env('   '))).toEqual({ ok: true, config: undefined });
  });

  it('accepts an ISO-8601 instant with a timezone and reads it exactly', () => {
    expect(parseShopFeeFree(env('2026-12-28T23:59:59+07:00'))).toEqual({ ok: true, config: { untilMs: Date.UTC(2026, 11, 28, 16, 59, 59) } });
    expect(parseShopFeeFree(env('2026-12-28T16:59:59Z'))).toEqual({ ok: true, config: { untilMs: Date.UTC(2026, 11, 28, 16, 59, 59) } });
  });

  it.each(['2026-12-28', '2026-12-28T23:59:59', '28/12/2026', 'tomorrow', '2026-02-30T00:00:00+07:00', '2026-12-28T25:00:00+07:00', '1798000000000'])('rejects %s and names only the variable', (value) => {
    expect(parseShopFeeFree(env(value))).toEqual({ ok: false, invalid: ['SHOP_FEE_FREE_UNTIL'] });
  });

  it('startup stops on an invalid value, naming the variable and never its value', () => {
    const result = loadConfig({ ...baseEnv(), SHOP_FEE_FREE_UNTIL: 'not-a-date' });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.invalid).toContain('SHOP_FEE_FREE_UNTIL');
      const message = formatInvalidConfigMessage(result.invalid);
      expect(message).toContain('SHOP_FEE_FREE_UNTIL');
      expect(message).not.toContain('not-a-date');
      expect(message).not.toContain('SECRET_MARKER');
    }
  });

  it('a valid value reaches the configuration and is independent of the Shipper window', () => {
    const result = loadConfig({ ...baseEnv(), SHOP_FEE_FREE_UNTIL: '2026-12-28T23:59:59+07:00' });
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.config.shopFeeFree).toEqual({ untilMs: Date.UTC(2026, 11, 28, 16, 59, 59) });
      expect(result.config.shipperFree).toBeUndefined();
    }
  });
});

describe('ShopFeeFreeWindow', () => {
  const until = Date.UTC(2026, 11, 28, 16, 59, 59);
  const window = new ShopFeeFreeWindow({ shopFeeEnabled: true, shopFeeFree: { untilMs: until } } as never);

  it('is open strictly before the end instant and closed at it', () => {
    expect(window.isFreeAt(until - 1)).toBe(true);
    expect(window.isFreeAt(until)).toBe(false);
    expect(window.isFreeAt(until + 1)).toBe(false);
  });

  it('is never open without the variable', () => {
    expect(new ShopFeeFreeWindow({ shopFeeEnabled: true } as never).isFreeAt(0)).toBe(false);
  });
});

function baseEnv(): Record<string, string> {
  return { APP_ENV: 'test', DATABASE_URL: 'postgres://ship11_test:SECRET_MARKER@127.0.0.1:5433/ship11_test' };
}
