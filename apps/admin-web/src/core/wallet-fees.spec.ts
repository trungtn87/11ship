import { describe, expect, it } from '@jest/globals';
import { TransportRequest } from './api';
import { canOpenRoute } from './menu';
import { formatRoute, parseRoute } from './routes';
import { parseFees, WalletFeesApi } from './wallet-fees';

const values = { shop_fee_per_order_vnd: 0, shop_monthly_promo_vnd: 1000, shipper_monthly_promo_vnd: 2000,
  shop_topup_min_vnd: 150000, shop_debt_cap_vnd: 50000, shop_debt_reminder_enabled: 1, shop_debt_reminder_level_1_vnd: 10000, shop_debt_reminder_level_2_vnd: 20000, shop_debt_reminder_level_3_vnd: 40000, shipper_promo_refund_min_orders: 80, shipper_promo_refund_percent: 12 };

describe('Phí và khuyến mãi', () => {
  it('cho phép ADMIN và SYSTEM mở route và đọc đủ mười một tham số', () => {
    const route = parseRoute('/system/parameters/wallet-fees');
    expect(formatRoute(route)).toBe('/system/parameters/wallet-fees');
    for (const role of ['ADMIN', 'SYSTEM'] as const) expect(canOpenRoute(role, new Set(), route)).toBe(true);
    expect(parseFees({ version: 6, ...values })).toEqual({ version: 6, values });
    for (const invalid of [{ shop_topup_min_vnd: 0 }, { shop_fee_per_order_vnd: undefined }, { shop_debt_cap_vnd: undefined }, { shop_debt_cap_vnd: -1 }, { shop_debt_cap_vnd: 1_000_000_001 }, { shipper_promo_refund_min_orders: 0 },
      { shipper_promo_refund_percent: 101 }, { shipper_monthly_promo_vnd: -1 }, { version: 2.5 }, { shop_debt_reminder_enabled: undefined }, { shop_debt_reminder_enabled: 2 }, { shop_debt_reminder_level_1_vnd: undefined },
      { shop_debt_reminder_level_2_vnd: -1 }, { shop_debt_reminder_level_1_vnd: 20000 }, { shop_debt_reminder_level_3_vnd: 20000 }]) {
      expect(parseFees({ version: 6, ...values, ...invalid })).toBeUndefined();
    }
  });

  it('gửi đúng phiên bản, khóa yêu cầu và mười một giá trị lên endpoint nhóm', async () => {
    const sent: TransportRequest[] = [];
    const api = new WalletFeesApi(async (request) => {
      sent.push(request);
      return { status: 200, header: () => null, json: async () => ({ data: { version: 7, ...values } }) };
    });
    expect((await api.read()).kind).toBe('ok');
    expect((await api.save('csrf', { version: 6, values }, 'same-intent')).kind).toBe('ok');
    expect(sent).toEqual([{ method: 'GET', path: '/admin/system-settings/wallet-fees' },
      { method: 'POST', path: '/admin/system-settings/wallet-fees', csrf: 'csrf', idempotencyKey: 'same-intent', body: { expected_version: 6, ...values } }]);
  });
});
