import { describe, expect, it } from '@jest/globals';
import { Transport, TransportRequest } from './api';
import { CONFIG_FIELDS, describeChange, GROUP_ORDER, validateConfig } from './config';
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
