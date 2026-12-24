import { describe, expect, it } from '@jest/globals';
import { BadRequestException } from '@nestjs/common';
import { parseZaloLoginBody } from './zalo-auth-validation';

const GOOD = { access_token: 'a', phone_token: 'b', device_id: 'dev-1' };

describe('parseZaloLoginBody', () => {
  it('accepts the minimal body and the full body', () => {
    expect(parseZaloLoginBody(GOOD)).toMatchObject({ accessToken: 'a', phoneToken: 'b', deviceId: 'dev-1', linkPassword: undefined, consent: undefined });
    const full = parseZaloLoginBody({ ...GOOD, link_password: 'x', full_name: '  An  ', consent: { terms_version: 'terms-20261114-v3', privacy_version: 'privacy-20261114-v3' } });
    expect(full.linkPassword).toBe('x');
    expect(full.fullName).toBe('An');
    expect(full.consent).toEqual({ termsVersion: 'terms-20261114-v3', privacyVersion: 'privacy-20261114-v3' });
  });

  it.each([
    ['not an object', 'x'],
    ['an array', []],
    ['null', null],
    ['an unknown key', { ...GOOD, extra: 1 }],
    ['an empty token', { ...GOOD, access_token: '' }],
    ['a token over the limit', { ...GOOD, phone_token: 'a'.repeat(2049) }],
    ['a non-string token', { ...GOOD, access_token: 1 }],
    ['a bad device id', { ...GOOD, device_id: 'a b' }],
    ['an empty password', { ...GOOD, link_password: '' }],
    ['a password over 1024', { ...GOOD, link_password: 'p'.repeat(1025) }],
    ['a consent with an extra key', { ...GOOD, consent: { terms_version: 'terms-20261114-v3', privacy_version: 'privacy-20261114-v3', x: 1 } }],
    ['a consent with a bad version', { ...GOOD, consent: { terms_version: 'bad version', privacy_version: 'also bad' } }],
    ['a blank name', { ...GOOD, full_name: '   ' }],
  ])('rejects %s', (_label, body) => {
    expect(() => parseZaloLoginBody(body)).toThrow(BadRequestException);
  });
});
