import { describe, expect, it } from '@jest/globals';
import { parsePhoneVerificationBody, parseRankingSettingBody, parseRememberPhoneSettingBody, parseZaloOrderingSettingBody } from './system-settings-validation';

describe('công tắc BXH: lý do bắt buộc', () => {
  const body = { expected_version: 0, ranking_enabled: true };

  it.each([
    ['missing', body],
    ['null', { ...body, reason: null }],
    ['blank', { ...body, reason: '   ' }],
  ])('refuses a change whose reason is %s', (_label, input) => {
    expect(() => parseRankingSettingBody(input)).toThrow(expect.objectContaining({ code: 'ADMIN_INPUT_INVALID' }) as unknown as Error);
  });

  it('keeps the trimmed reason', () => {
    expect(parseRankingSettingBody({ ...body, reason: '  Mở BXH  ' })).toEqual({ expectedVersion: 0, rankingEnabled: true, reason: 'Mở BXH' });
  });

  it('leaves the phone verification switch as it was: the reason stays optional there', () => {
    expect(parsePhoneVerificationBody({ expected_version: 0, otp_registration_enabled: true, otp_password_reset_enabled: true }).reason).toBeNull();
  });
});

describe('công tắc ghi nhớ SĐT', () => {
  const body = { expected_version: 2, remember_phone_enabled: true };

  it.each([
    ['missing', body],
    ['null', { ...body, reason: null }],
    ['blank', { ...body, reason: '   ' }],
  ])('refuses a change whose reason is %s', (_label, input) => {
    expect(() => parseRememberPhoneSettingBody(input)).toThrow(expect.objectContaining({ code: 'ADMIN_INPUT_INVALID' }) as unknown as Error);
  });

  it('keeps the trimmed reason and the boolean', () => {
    expect(parseRememberPhoneSettingBody({ ...body, reason: '  Mở  ' })).toEqual({ expectedVersion: 2, rememberPhoneEnabled: true, reason: 'Mở' });
  });

  it.each([{ ...body, remember_phone_enabled: 'true' }, { ...body, remember_phone_enabled: 1 }, { ...body, expected_version: -1 }, { ...body, extra: true }, { expected_version: 0 }])(
    'refuses a body of the wrong shape %#',
    (input) => {
      expect(() => parseRememberPhoneSettingBody({ ...input, reason: 'x' })).toThrow(expect.objectContaining({ code: 'ADMIN_INPUT_INVALID' }) as unknown as Error);
    },
  );
});

describe('công tắc đặt hàng Zalo', () => {
  const body = { expected_version: 2, zalo_ordering_enabled: true };

  it.each([
    ['missing', body],
    ['null', { ...body, reason: null }],
    ['blank', { ...body, reason: '   ' }],
  ])('refuses a change whose reason is %s', (_label, input) => {
    expect(() => parseZaloOrderingSettingBody(input)).toThrow(expect.objectContaining({ code: 'ADMIN_INPUT_INVALID' }) as unknown as Error);
  });

  it('keeps the trimmed reason and the boolean', () => {
    expect(parseZaloOrderingSettingBody({ ...body, reason: '  Mở  ' })).toEqual({ expectedVersion: 2, zaloOrderingEnabled: true, reason: 'Mở' });
  });

  it.each([{ ...body, zalo_ordering_enabled: 'true' }, { ...body, zalo_ordering_enabled: 1 }, { ...body, expected_version: -1 }, { ...body, extra: true }, { expected_version: 0 }])(
    'refuses a body of the wrong shape %#',
    (input) => {
      expect(() => parseZaloOrderingSettingBody({ ...input, reason: 'x' })).toThrow(expect.objectContaining({ code: 'ADMIN_INPUT_INVALID' }) as unknown as Error);
    },
  );
});
