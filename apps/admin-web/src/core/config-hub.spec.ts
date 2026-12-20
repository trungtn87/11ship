import { describe, expect, it } from '@jest/globals';
import { ConfigGroup, ConfigGroupKey, searchText, tabOf } from './config';

const group = (key: string, value?: boolean | number): ConfigGroup => ({
  key: key as ConfigGroupKey,
  title: key,
  owner: 'M02',
  version: 1,
  updatedAt: null,
  values: value === undefined ? [] : [{ key: `${key}_enabled`, label: key, value }],
  fixedRules: [],
  edit: null,
});

describe('Cấu hình tập trung: chia tab và tìm kiếm', () => {
  it('matches without accents and without regard to case', () => {
    expect(searchText('  Đơn hàng: PHÍ Đề xuất ')).toBe('don hang: phi de xuat');
    expect(searchText('Bật'.normalize('NFD'))).toBe('bat');
  });

  it('puts the three switches in the feature tab only when they carry a boolean value', () => {
    for (const key of ['ranking', 'remember_phone', 'menu_moderation']) {
      expect(tabOf(group(key, false))).toBe('features');
      expect(tabOf(group(key))).toBe('operations');
    }
  });

  it('puts fixed policies apart and keeps any other or unknown group in operations', () => {
    expect(tabOf(group('map_gps'))).toBe('policy');
    expect(tabOf(group('storage_backup'))).toBe('policy');
    for (const key of ['security', 'shipper_wallet', 'delivery_policy', 'orders', 'notifications', 'brand_new']) {
      expect(tabOf(group(key, true))).toBe('operations');
    }
  });
});
