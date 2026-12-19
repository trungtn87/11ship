import { describe, expect, it } from '@jest/globals';
import { AppError } from '../../platform/common/app-errors';
import {
  parseClassifyBody,
  parseDriverId,
  parseReasonBody,
  parseShipperListQuery,
  parseVersionBody,
  parseWalletFeeParametersBody,
  parseWalletParametersBody,
  REASON_MAX_CODEPOINTS,
} from './admin-shipper-validation';

const ID = '623e4567-e89b-42d3-a456-426614174000';

function code(fn: () => unknown): string | undefined {
  try {
    fn();
    return undefined;
  } catch (error) {
    return error instanceof AppError ? error.code : 'OTHER';
  }
}

describe('Shipper administration parsers (M03)', () => {
  it('takes the target from a canonical uuid only', () => {
    expect(parseDriverId(ID)).toBe(ID);
    expect(code(() => parseDriverId('nope'))).toBe('ADMIN_INPUT_INVALID');
    expect(code(() => parseDriverId(undefined))).toBe('ADMIN_INPUT_INVALID');
  });

  it('a version-only body is exactly {expected_version}', () => {
    expect(parseVersionBody({ expected_version: 3 })).toEqual({ expectedVersion: 3 });
    for (const bad of [{}, { expected_version: 0 }, { expected_version: '3' }, { expected_version: 3, reason: 'x' }, { expected_version: 3, status: 'ACTIVE' }, [], null, 'x']) {
      expect(code(() => parseVersionBody(bad))).toBe('ADMIN_INPUT_INVALID');
    }
  });

  it('a reason is required, trimmed, at most 500 characters, and nothing else may be sent', () => {
    expect(parseReasonBody({ expected_version: 1, reason: '  Sai   thông tin  ' })).toEqual({ expectedVersion: 1, reason: 'Sai thông tin' });
    for (const bad of [{ expected_version: 1 }, { expected_version: 1, reason: '' }, { expected_version: 1, reason: '   ' }, { expected_version: 1, reason: 5 }, { expected_version: 1, reason: 'x'.repeat(REASON_MAX_CODEPOINTS + 1) }, { expected_version: 1, reason: 'x', extra: 1 }, { expected_version: 1, reason: 'a\u0000b' }]) {
      expect(code(() => parseReasonBody(bad))).toBe('ADMIN_INPUT_INVALID');
    }
    expect(parseReasonBody({ expected_version: 1, reason: 'x'.repeat(REASON_MAX_CODEPOINTS) }).reason).toHaveLength(REASON_MAX_CODEPOINTS);
  });

  it('the classification is EXTERNAL or PLATFORM, nothing else', () => {
    expect(parseClassifyBody({ expected_version: 2, driver_type: 'PLATFORM' })).toEqual({ expectedVersion: 2, driverType: 'PLATFORM' });
    for (const bad of [{ expected_version: 2, driver_type: 'SYSTEM' }, { expected_version: 2, driver_type: 'platform' }, { expected_version: 2 }, { expected_version: 2, driver_type: 'EXTERNAL', role: 'ADMIN' }]) {
      expect(code(() => parseClassifyBody(bad))).toBe('ADMIN_INPUT_INVALID');
    }
  });

  it('the list query: bounded paging, a known status, a trimmed search that never becomes a pattern of its own', () => {
    expect(parseShipperListQuery({})).toMatchObject({ q: null, limit: 20, offset: 0, filter: { pattern: null, status: null } });
    const parsed = parseShipperListQuery({ q: '  Nguyễn_100%  ', status: 'SUBMITTED', limit: '5', offset: '10' });
    expect(parsed.q).toBe('Nguyễn_100%');
    expect(parsed.filter.status).toBe('SUBMITTED');
    expect(parsed.filter.pattern?.name).toBe('%nguyen\\_100\\%%');
    expect(parsed.limit).toBe(5);
    expect(parsed.offset).toBe(10);
    expect(parseShipperListQuery({ status: 'ALL' }).filter.status).toBeNull();
    expect(parseShipperListQuery({ q: '0912 345 678' }).filter.pattern?.phone).toBe('%912345678%');
    expect(parseShipperListQuery({ q: 'SH000012' }).filter.pattern?.phone).toBeNull();
    for (const bad of [{ status: 'NOPE' }, { limit: '0' }, { limit: '51' }, { offset: '-1' }, { q: ['a', 'b'] }, { extra: '1' }, { q: 'x'.repeat(81) }]) {
      expect(code(() => parseShipperListQuery(bad))).toBe('ADMIN_INPUT_INVALID');
    }
  });

  it('wallet parameters are whole positive VND at most one billion, both present, nothing else', () => {
    const max = 1_000_000_000;
    expect(parseWalletParametersBody({ expected_version: 2, topup_min_vnd: 100000, withdraw_min_vnd: 10000 }, max)).toEqual({ expectedVersion: 2, topupMinVnd: 100000, withdrawMinVnd: 10000, reason: null });
    for (const bad of [
      { expected_version: 2, topup_min_vnd: 0, withdraw_min_vnd: 10000 },
      { expected_version: 2, topup_min_vnd: -1, withdraw_min_vnd: 10000 },
      { expected_version: 2, topup_min_vnd: 1.5, withdraw_min_vnd: 10000 },
      { expected_version: 2, topup_min_vnd: '100000', withdraw_min_vnd: 10000 },
      { expected_version: 2, topup_min_vnd: max + 1, withdraw_min_vnd: 10000 },
      { expected_version: 2, topup_min_vnd: 100000 },
      { expected_version: 2, topup_min_vnd: 100000, withdraw_min_vnd: 10000, note: 'x' },
      { topup_min_vnd: 100000, withdraw_min_vnd: 10000 },
    ]) {
      expect(code(() => parseWalletParametersBody(bad, max))).toBe('ADMIN_INPUT_INVALID');
    }
  });
});

describe('wallet-fees POST contracts (the six keys of the screen before the shop withdrawal minimum, and the seven keys)', () => {
  const six = { expected_version: 7, shipper_monthly_promo_vnd: 0, shop_monthly_promo_vnd: 0, shop_fee_per_order_vnd: 10_000, shop_topup_min_vnd: 100_000, shop_debt_cap_vnd: 50_000, shop_debt_reminder_enabled: 0, shop_debt_reminder_level_1_vnd: 0, shop_debt_reminder_level_2_vnd: 0, shop_debt_reminder_level_3_vnd: 0, shipper_promo_refund_min_orders: 100, shipper_promo_refund_percent: 10 };

  it('accepts the six-key payload and leaves the seventh out of the values (the service keeps its current value)', () => {
    const parsed = parseWalletFeeParametersBody(six);
    expect(parsed.expectedVersion).toBe(7);
    expect(parsed.values.shop_fee_per_order_vnd).toBe(10_000);
    expect(Object.hasOwn(parsed.values, 'shop_withdrawal_min_vnd')).toBe(false);
  });

  it('accepts the seven-key payload and carries the new minimum', () => {
    expect(parseWalletFeeParametersBody({ ...six, shop_withdrawal_min_vnd: 60_000 }).values.shop_withdrawal_min_vnd).toBe(60_000);
  });

  it('still refuses a missing old key, an extra key, and an invalid seventh (zero, text, above the cap)', () => {
    const missing: Record<string, number> = { ...six };
    delete missing.shop_topup_min_vnd;
    expect(code(() => parseWalletFeeParametersBody(missing))).toBe('ADMIN_INPUT_INVALID');
    expect(code(() => parseWalletFeeParametersBody({ ...six, other: 1 }))).toBe('ADMIN_INPUT_INVALID');
    const noCap: Record<string, number> = { ...six };
    delete noCap.shop_debt_cap_vnd;
    expect(code(() => parseWalletFeeParametersBody(noCap))).toBe('ADMIN_INPUT_INVALID');
    for (const bad of [-1, 1.5, 1_000_000_001, '0']) {
      expect(code(() => parseWalletFeeParametersBody({ ...six, shop_debt_cap_vnd: bad }))).toBe('ADMIN_INPUT_INVALID');
    }
    expect(parseWalletFeeParametersBody({ ...six, shop_debt_cap_vnd: 0 }).values.shop_debt_cap_vnd).toBe(0);
    for (const bad of [0, '60000', 1_000_000_001, -1, 1.5]) {
      expect(code(() => parseWalletFeeParametersBody({ ...six, shop_withdrawal_min_vnd: bad }))).toBe('ADMIN_INPUT_INVALID');
    }
  });
});

describe('wallet-fees POST contracts for the debt reminder keys', () => {
  const base = { expected_version: 7, shipper_monthly_promo_vnd: 0, shop_monthly_promo_vnd: 0, shop_fee_per_order_vnd: 10_000, shop_topup_min_vnd: 100_000, shop_debt_cap_vnd: 50_000, shop_debt_reminder_enabled: 1, shop_debt_reminder_level_1_vnd: 10_000, shop_debt_reminder_level_2_vnd: 20_000, shop_debt_reminder_level_3_vnd: 40_000, shipper_promo_refund_min_orders: 100, shipper_promo_refund_percent: 10 };

  it('requires all four keys and carries them into the values', () => {
    expect(parseWalletFeeParametersBody(base).values).toMatchObject({ shop_debt_reminder_enabled: 1, shop_debt_reminder_level_1_vnd: 10_000, shop_debt_reminder_level_3_vnd: 40_000 });
    for (const key of ['shop_debt_reminder_enabled', 'shop_debt_reminder_level_1_vnd', 'shop_debt_reminder_level_2_vnd', 'shop_debt_reminder_level_3_vnd']) {
      const missing: Record<string, number> = { ...base };
      delete missing[key];
      expect(code(() => parseWalletFeeParametersBody(missing))).toBe('ADMIN_INPUT_INVALID');
    }
  });

  it('refuses a switch other than 0 or 1 and a level outside 0 to 1.000.000.000', () => {
    for (const bad of [2, -1, 0.5, '1', true]) {
      expect(code(() => parseWalletFeeParametersBody({ ...base, shop_debt_reminder_enabled: bad }))).toBe('ADMIN_INPUT_INVALID');
    }
    for (const bad of [-1, 1_000_000_001, 1.5, '5']) {
      expect(code(() => parseWalletFeeParametersBody({ ...base, shop_debt_reminder_level_2_vnd: bad }))).toBe('ADMIN_INPUT_INVALID');
    }
  });

  it('keeps unused levels free but demands strictly rising levels among the used ones', () => {
    expect(parseWalletFeeParametersBody({ ...base, shop_debt_reminder_level_1_vnd: 0, shop_debt_reminder_level_2_vnd: 5_000 }).values.shop_debt_reminder_level_2_vnd).toBe(5_000);
    expect(parseWalletFeeParametersBody({ ...base, shop_debt_reminder_level_2_vnd: 0, shop_debt_reminder_level_3_vnd: 10_001 }).values.shop_debt_reminder_level_3_vnd).toBe(10_001);
    expect(parseWalletFeeParametersBody({ ...base, shop_debt_reminder_level_1_vnd: 0, shop_debt_reminder_level_2_vnd: 0, shop_debt_reminder_level_3_vnd: 0 }).values.shop_debt_reminder_level_3_vnd).toBe(0);
    for (const levels of [[20_000, 10_000, 40_000], [10_000, 10_000, 40_000], [10_000, 20_000, 20_000], [30_000, 0, 20_000], [0, 5_000, 5_000]]) {
      const [one, two, three] = levels;
      expect(code(() => parseWalletFeeParametersBody({ ...base, shop_debt_reminder_level_1_vnd: one, shop_debt_reminder_level_2_vnd: two, shop_debt_reminder_level_3_vnd: three }))).toBe('ADMIN_INPUT_INVALID');
    }
  });
});
