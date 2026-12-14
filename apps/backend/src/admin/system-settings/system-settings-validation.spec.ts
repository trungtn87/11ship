import { describe, expect, it } from '@jest/globals';
import { parsePhoneVerificationBody, parseRankingSettingBody } from './system-settings-validation';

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
