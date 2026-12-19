import { describe, expect, it } from '@jest/globals';
import { AppError } from '../../platform/common/app-errors';
import { parseExportBody } from './admin-report-validation';

const SHOP = '3f0c1b52-8a4e-4c1d-9b7a-2d5e6f708192';
const DRIVER = '7a1d2c33-5b6e-4f70-8a91-b2c3d4e5f607';
const base = { format: 'csv', range: 'today' };

const refused = (body: unknown): string | undefined => {
  try {
    parseExportBody(body);
    return undefined;
  } catch (error) {
    return error instanceof AppError ? error.code : 'OTHER';
  }
};

describe('export body: optional single-account filter', () => {
  it('keeps the aggregate request exactly as before when no id is sent', () => {
    for (const kind of ['deliveries', 'shops', 'shippers', 'quality', 'money']) {
      const parsed = parseExportBody({ ...base, kind });
      expect(parsed.account).toBeUndefined();
      expect(parsed.kind).toBe(kind);
    }
  });

  it('accepts shop_id only for shops and driver_id only for shippers', () => {
    expect(parseExportBody({ ...base, kind: 'shops', shop_id: SHOP }).account).toEqual({ type: 'shop', id: SHOP });
    expect(parseExportBody({ ...base, kind: 'shippers', driver_id: DRIVER }).account).toEqual({ type: 'driver', id: DRIVER });
  });

  it('refuses empty, malformed, nil, non-string and both ids, and an id on the wrong kind', () => {
    const nil = '00000000-0000-0000-0000-000000000000';
    const bad: unknown[] = [
      { ...base, kind: 'shops', shop_id: '' },
      { ...base, kind: 'shops', shop_id: ' ' },
      { ...base, kind: 'shops', shop_id: 'abc' },
      { ...base, kind: 'shops', shop_id: `${SHOP} ` },
      { ...base, kind: 'shops', shop_id: nil },
      { ...base, kind: 'shops', shop_id: null },
      { ...base, kind: 'shops', shop_id: undefined },
      { ...base, kind: 'shops', shop_id: 5 },
      { ...base, kind: 'shops', shop_id: [SHOP] },
      { ...base, kind: 'shippers', driver_id: '' },
      { ...base, kind: 'shops', shop_id: SHOP, driver_id: DRIVER },
      { ...base, kind: 'shippers', shop_id: SHOP },
      { ...base, kind: 'shops', driver_id: DRIVER },
      { ...base, kind: 'deliveries', shop_id: SHOP },
      { ...base, kind: 'quality', driver_id: DRIVER },
      { ...base, kind: 'money', shop_id: SHOP },
      { ...base, kind: 'shops', shop_id: SHOP, account_id: SHOP },
    ];
    for (const body of bad) {
      expect([JSON.stringify(body), refused(body)]).toEqual([JSON.stringify(body), 'ADMIN_INPUT_INVALID']);
    }
  });
});
