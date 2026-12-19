import { describe, expect, it, jest } from '@jest/globals';
import { Logger } from '@nestjs/common';
import { loadConfig } from './app-config';
import { parseFeeSwitch, SHIPPER_FEE_ENABLED_ENV, SHOP_FEE_ENABLED_ENV } from './fee-switch-config';
import { ShipperFreeWindow } from './shipper-free-window';
import { ShopFeeFreeWindow } from './shop-fee-free-window';

const BASE = { APP_ENV: 'test', DATABASE_URL: 'postgres://ship11_test:x@127.0.0.1:5433/ship11_test' };
const UNTIL = Date.UTC(2026, 11, 28, 16, 59, 59);

describe('fee switches parsing', () => {
  it('only the string true (trimmed, any case) is ON', () => {
    for (const raw of ['true', 'TRUE', ' True ', '\ttrue\n']) {
      expect(parseFeeSwitch({ X: raw }, 'X')).toBe(true);
    }
    for (const raw of [undefined, '', '   ', 'false', 'FALSE', '1', 'yes', 'on', 'truee', 'tru']) {
      expect(parseFeeSwitch({ X: raw }, 'X')).toBe(false);
    }
  });

  it('an unknown value does not throw and the warning names only the variable', () => {
    const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    expect(parseFeeSwitch({ SHIPPER_FEE_ENABLED: 'secret-looking-value' }, SHIPPER_FEE_ENABLED_ENV)).toBe(false);
    expect(warn).toHaveBeenCalledTimes(1);
    const message = String(warn.mock.calls[0]?.[0]);
    expect(message).toContain(SHIPPER_FEE_ENABLED_ENV);
    expect(message).not.toContain('secret-looking-value');
    warn.mockRestore();
  });

  it('empty, false and unset values stay silent', () => {
    const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    parseFeeSwitch({ A: '' }, 'A');
    parseFeeSwitch({ A: 'false' }, 'A');
    parseFeeSwitch({}, 'A');
    expect(warn).not.toHaveBeenCalled();
    warn.mockRestore();
  });

  it('loadConfig defaults both switches to OFF, reads them independently and never rejects the configuration', () => {
    const off = loadConfig(BASE);
    expect(off.ok && off.config.shipperFeeEnabled).toBe(false);
    expect(off.ok && off.config.shopFeeEnabled).toBe(false);
    const shipperOnly = loadConfig({ ...BASE, [SHIPPER_FEE_ENABLED_ENV]: 'true' });
    expect(shipperOnly.ok && [shipperOnly.config.shipperFeeEnabled, shipperOnly.config.shopFeeEnabled]).toEqual([true, false]);
    const shopOnly = loadConfig({ ...BASE, [SHOP_FEE_ENABLED_ENV]: ' TRUE ' });
    expect(shopOnly.ok && [shopOnly.config.shipperFeeEnabled, shopOnly.config.shopFeeEnabled]).toEqual([false, true]);
    const weird = loadConfig({ ...BASE, [SHIPPER_FEE_ENABLED_ENV]: 'maybe', [SHOP_FEE_ENABLED_ENV]: 'maybe' });
    expect(weird.ok).toBe(true);
  });
});

describe('ShipperFreeWindow with the switch', () => {
  const window = (enabled: boolean | undefined, untilMs?: number) => new ShipperFreeWindow({ shipperFeeEnabled: enabled, shipperFree: untilMs === undefined ? undefined : { untilMs } } as never);

  it('OFF: always free and never ended, with or without an expired window', () => {
    for (const w of [window(false), window(undefined), window(false, UNTIL), window(false, 1)]) {
      expect(w.isFreeAt(0)).toBe(true);
      expect(w.isFreeAt(UNTIL + 1)).toBe(true);
      expect(w.hasEndedAt(UNTIL + 1)).toBe(false);
      expect(w.hasEndedAt(Number.MAX_SAFE_INTEGER)).toBe(false);
    }
  });

  it('ON: keeps the SHIPPER_FREE_UNTIL behaviour exactly', () => {
    expect(window(true).isFreeAt(0)).toBe(false);
    expect(window(true).hasEndedAt(0)).toBe(false);
    expect(window(true, UNTIL).isFreeAt(UNTIL - 1)).toBe(true);
    expect(window(true, UNTIL).isFreeAt(UNTIL)).toBe(false);
    expect(window(true, UNTIL).hasEndedAt(UNTIL - 1)).toBe(false);
    expect(window(true, UNTIL).hasEndedAt(UNTIL)).toBe(true);
  });
});

describe('ShopFeeFreeWindow with the switch', () => {
  const window = (enabled: boolean | undefined, untilMs?: number) => new ShopFeeFreeWindow({ shopFeeEnabled: enabled, shopFeeFree: untilMs === undefined ? undefined : { untilMs } } as never);

  it('OFF: always free, even after SHOP_FEE_FREE_UNTIL', () => {
    for (const w of [window(false), window(undefined), window(false, UNTIL)]) {
      expect(w.isFreeAt(0)).toBe(true);
      expect(w.isFreeAt(UNTIL + 1)).toBe(true);
    }
  });

  it('ON: keeps the SHOP_FEE_FREE_UNTIL behaviour exactly', () => {
    expect(window(true).isFreeAt(0)).toBe(false);
    expect(window(true, UNTIL).isFreeAt(UNTIL - 1)).toBe(true);
    expect(window(true, UNTIL).isFreeAt(UNTIL)).toBe(false);
  });
});
