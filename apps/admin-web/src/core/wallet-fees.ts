import { ApiClient } from './api.js';

export const feeLabels = {
  shop_fee_per_order_vnd: 'Phí quán mỗi đơn hoàn tất (VND)',
  shop_monthly_promo_vnd: 'Khuyến mãi hằng tháng của quán (VND)',
  shipper_monthly_promo_vnd: 'Khuyến mãi hằng tháng của shipper (VND)',
  shop_topup_min_vnd: 'Mức nạp tối thiểu của quán (VND)',
  shop_debt_cap_vnd: 'Trần nợ phí chưa có tiền đỡ của quán, 0 là không giới hạn (VND)',
  shop_debt_reminder_enabled: 'Nhắc quán nạp tiền theo mốc nợ (1 là bật, 0 là tắt)',
  shop_debt_reminder_level_1_vnd: 'Mốc nhắc nợ thứ nhất, 0 là không dùng (VND)',
  shop_debt_reminder_level_2_vnd: 'Mốc nhắc nợ thứ hai, lớn hơn mốc thứ nhất, 0 là không dùng (VND)',
  shop_debt_reminder_level_3_vnd: 'Mốc nhắc nợ thứ ba, lớn hơn mốc thứ hai, 0 là không dùng (VND)',
  shipper_promo_refund_min_orders: 'Số đơn hoàn tất tháng trước để được hoàn (đơn)',
  shipper_promo_refund_percent: 'Tỷ lệ hoàn trên phí nền tảng tháng trước đã trả từ phí dịch vụ (%)',
};
type FeeKey = keyof typeof feeLabels;
export const feeKeys = Object.keys(feeLabels) as FeeKey[];
export type FeeValues = Record<FeeKey, number>;
export interface WalletFees {
  version: number;
  values: FeeValues;
}

export function bounds(key: FeeKey): readonly [number, number] {
  const min = key === 'shop_topup_min_vnd' || key === 'shipper_promo_refund_min_orders' ? 1 : 0;
  return [min, key === 'shipper_promo_refund_percent' ? 100 : key === 'shop_debt_reminder_enabled' ? 1 : 1_000_000_000];
}

export function reminderLevelsAscend(values: FeeValues): boolean {
  const levels = [values.shop_debt_reminder_level_1_vnd, values.shop_debt_reminder_level_2_vnd, values.shop_debt_reminder_level_3_vnd].filter((level) => level > 0);
  return levels.every((level, index) => index === 0 || level > (levels[index - 1] ?? 0));
}

export function parseFees(data: Record<string, unknown>): WalletFees | undefined {
  if (typeof data.version !== 'number' || !Number.isSafeInteger(data.version) || data.version < 0) return undefined;
  const values = {} as FeeValues;
  for (const key of feeKeys) {
    const value = data[key];
    const [min, max] = bounds(key);
    if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < min || value > max) return undefined;
    values[key] = value;
  }
  if (!reminderLevelsAscend(values)) return undefined;
  return { version: data.version, values };
}

const path = '/admin/system-settings/wallet-fees';
export class WalletFeesApi extends ApiClient {
  read() {
    return this.call({ method: 'GET', path }, parseFees);
  }

  save(csrf: string, saved: WalletFees, key: string) {
    return this.call({ method: 'POST', path, csrf, idempotencyKey: key, body: { expected_version: saved.version, ...saved.values } }, parseFees);
  }
}
