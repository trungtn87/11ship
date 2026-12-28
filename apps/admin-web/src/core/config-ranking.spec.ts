import { describe, expect, it } from '@jest/globals';
import { Transport, TransportRequest } from './api';
import { CONFIG_FIELDS, CONFIG_REFUSAL, describeChange, GROUP_ORDER, validateConfig } from './config';
import { AdminConfigApi, parseGroup } from './config-api';

const group = {
  key: 'ranking',
  title: 'Bảng xếp hạng (BXH) 11Food',
  owner: 'M02',
  version: 0,
  updated_at: null,
  values: [{ key: 'ranking_enabled', label: 'Bảng xếp hạng (BXH) 11Food', value: false }],
  fixed_rules: [],
  edit: { kind: 'RANKING', system_only: true, path: '/v1/admin/system-settings/ranking', note: 'x' },
};

describe('Cấu hình tập trung: công tắc BXH 11Food', () => {
  it('reads the group from the server with its value off and editable as a switch', () => {
    expect(GROUP_ORDER).toContain('ranking');
    expect(parseGroup(group)).toMatchObject({ key: 'ranking', values: [{ key: 'ranking_enabled', value: false }], edit: { kind: 'RANKING' } });
    expect(CONFIG_FIELDS.RANKING).toEqual([{ key: 'ranking_enabled', label: 'Bảng xếp hạng (BXH) 11Food', type: 'boolean' }]);
    expect(validateConfig('RANKING', { ranking_enabled: true })).toBeUndefined();
    expect(validateConfig('RANKING', {})).toContain('chọn bật hoặc tắt');
  });

  it('saves to the ranking setting with the version and the reason', async () => {
    const sent: TransportRequest[] = [];
    const transport: Transport = (request) => {
      sent.push(request);
      return Promise.resolve({ status: 200, header: () => null, json: () => Promise.resolve({ data: {} }) });
    };
    const api = new AdminConfigApi(transport);
    await api.save('csrf', { kind: 'RANKING', version: 3, values: { ranking_enabled: true }, reason: 'Mở BXH', key: 'k1' });
    expect(sent).toEqual([{ method: 'POST', path: '/admin/system-settings/ranking', body: { expected_version: 3, ranking_enabled: true, reason: 'Mở BXH' }, csrf: 'csrf', idempotencyKey: 'k1' }]);
  });

  it('describes a change in words and keeps the OTP wording', () => {
    const change = (setting_key: string) => describeChange({ at: '2026-12-14T01:00:00.000Z', group: 'ranking', action: 'a', actorName: 'S', metadata: { setting_key, old_value: false, new_value: true } });
    expect(change('ranking_enabled')).toBe('Bảng xếp hạng (BXH) 11Food: tắt → bật');
    expect(change('otp_registration_enabled')).toBe('OTP khi đăng ký: tắt → bật');
    expect(change('otp_password_reset_enabled')).toBe('OTP khi quên mật khẩu: tắt → bật');
  });
});

describe('Cấu hình tập trung: công tắc ghi nhớ SĐT', () => {
  it('lists the group after ranking and validates the switch', () => {
    expect(GROUP_ORDER.indexOf('remember_phone')).toBe(GROUP_ORDER.indexOf('ranking') + 1);
    expect(CONFIG_FIELDS.REMEMBER_PHONE).toEqual([{ key: 'remember_phone_enabled', label: 'Ghi nhớ số điện thoại đăng nhập', type: 'boolean' }]);
    expect(validateConfig('REMEMBER_PHONE', { remember_phone_enabled: false })).toBeUndefined();
    expect(validateConfig('REMEMBER_PHONE', {})).toContain('chọn bật hoặc tắt');
  });

  it('saves to the remember-phone setting with the version and the reason', async () => {
    const sent: TransportRequest[] = [];
    const transport: Transport = (request) => {
      sent.push(request);
      return Promise.resolve({ status: 200, header: () => null, json: () => Promise.resolve({ data: {} }) });
    };
    await new AdminConfigApi(transport).save('csrf', { kind: 'REMEMBER_PHONE', version: 1, values: { remember_phone_enabled: true }, reason: 'Mở', key: 'k2' });
    expect(sent).toEqual([{ method: 'POST', path: '/admin/system-settings/remember-phone', body: { expected_version: 1, remember_phone_enabled: true, reason: 'Mở' }, csrf: 'csrf', idempotencyKey: 'k2' }]);
  });

  it('describes a change in words', () => {
    expect(describeChange({ at: '2026-12-17T01:00:00.000Z', group: 'remember_phone', action: 'a', actorName: 'S', metadata: { setting_key: 'remember_phone_enabled', old_value: false, new_value: true } })).toBe('Ghi nhớ số điện thoại đăng nhập: tắt → bật');
  });
});

describe('Cấu hình tập trung: công tắc đặt hàng Zalo', () => {
  it('lists the group after menu moderation and validates the switch', () => {
    expect(GROUP_ORDER.indexOf('zalo_ordering')).toBe(GROUP_ORDER.indexOf('menu_moderation') + 1);
    expect(CONFIG_FIELDS.ZALO_ORDERING).toEqual([{ key: 'zalo_ordering_enabled', label: 'Đặt hàng qua Zalo Mini App', type: 'boolean' }]);
    expect(validateConfig('ZALO_ORDERING', { zalo_ordering_enabled: false })).toBeUndefined();
    expect(validateConfig('ZALO_ORDERING', {})).toContain('chọn bật hoặc tắt');
  });

  it('saves to the zalo-ordering setting with the version and the reason', async () => {
    const sent: TransportRequest[] = [];
    const transport: Transport = (request) => {
      sent.push(request);
      return Promise.resolve({ status: 200, header: () => null, json: () => Promise.resolve({ data: {} }) });
    };
    await new AdminConfigApi(transport).save('csrf', { kind: 'ZALO_ORDERING', version: 1, values: { zalo_ordering_enabled: true }, reason: 'Mở', key: 'k3' });
    expect(sent).toEqual([{ method: 'POST', path: '/admin/system-settings/zalo-ordering', body: { expected_version: 1, zalo_ordering_enabled: true, reason: 'Mở' }, csrf: 'csrf', idempotencyKey: 'k3' }]);
  });

  it('describes a change in words', () => {
    expect(describeChange({ at: '2026-12-23T01:00:00.000Z', group: 'zalo_ordering', action: 'a', actorName: 'S', metadata: { setting_key: 'zalo_ordering_enabled', old_value: false, new_value: true } })).toBe('Đặt hàng qua Zalo Mini App: tắt → bật');
  });
});

describe('Cấu hình tập trung: công tắc tự xuất hóa đơn', () => {
  it('sits after the Zalo switch with one boolean field and tells why it cannot be turned on', () => {
    expect(GROUP_ORDER.indexOf('einvoice')).toBe(GROUP_ORDER.indexOf('zalo_ordering') + 1);
    expect(CONFIG_FIELDS.EINVOICE).toEqual([{ key: 'einvoice_enabled', label: 'Tự xuất hóa đơn khi nạp tiền', type: 'boolean' }]);
    expect(validateConfig('EINVOICE', { einvoice_enabled: false })).toBeUndefined();
    expect(validateConfig('EINVOICE', {})).toContain('chọn bật hoặc tắt');
    expect(CONFIG_REFUSAL.EINVOICE_NOT_READY).toContain('Công tắc vẫn tắt');
  });

  it('saves to the einvoice setting with the version and the reason', async () => {
    const sent: TransportRequest[] = [];
    const transport: Transport = (request) => {
      sent.push(request);
      return Promise.resolve({ status: 200, header: () => null, json: () => Promise.resolve({ data: {} }) });
    };
    await new AdminConfigApi(transport).save('csrf', { kind: 'EINVOICE', version: 2, values: { einvoice_enabled: true }, reason: 'Bật thử', key: 'k4' });
    expect(sent).toEqual([{ method: 'POST', path: '/admin/system-settings/einvoice', body: { expected_version: 2, einvoice_enabled: true, reason: 'Bật thử' }, csrf: 'csrf', idempotencyKey: 'k4' }]);
  });

  it('describes a change in words', () => {
    expect(describeChange({ at: '2026-12-27T01:00:00.000Z', group: 'einvoice', action: 'a', actorName: 'S', metadata: { setting_key: 'einvoice_enabled', old_value: true, new_value: false } })).toBe('Tự xuất hóa đơn khi nạp tiền: bật → tắt');
  });
});

describe('Công tắc Chợ cá nhân 11Food', () => {
  it('shows a separate system switch and only posts its value', async () => {
    const sent: TransportRequest[] = [];
    const transport: Transport = (request) => {
      sent.push(request);
      return Promise.resolve({ status: 200, header: () => null, json: () => Promise.resolve({ data: {} }) });
    };
    const market = { ...group, key: 'market', title: 'Chợ cá nhân 11Food', values: [{ key: 'market_enabled', label: 'Chợ cá nhân 11Food', value: false }, {key: 'market_moderation_enabled', label: 'Duyệt tin trước khi đăng', value: false }],
      edit: { kind: 'MARKET', system_only: true, path: '/v1/admin/system-settings/market', note: 'x' } };
    expect(GROUP_ORDER).toContain('market');
    expect(parseGroup(market)).toMatchObject({ key: 'market', edit: { kind: 'MARKET' } });
    expect(validateConfig('MARKET', {})).toContain('chọn bật hoặc tắt');
    await new AdminConfigApi(transport).save('csrf', { kind: 'MARKET', version: 0, values: { market_enabled: true, market_moderation_enabled: true }, reason: 'Mở Chợ', key: 'km' });
    expect(sent).toEqual([{ method: 'POST', path: '/admin/system-settings/market', body: { expected_version: 0, market_enabled: true, market_moderation_enabled: true, reason: 'Mở Chợ' }, csrf: 'csrf', idempotencyKey: 'km' }]);
  });
});
