import { BadRequestException } from '@nestjs/common';
import { describe, expect, it } from '@jest/globals';
import { generateToken } from '../../accounts/auth/tokens';
import { parseAccepting, parseBankOtpRequest, parseBankOtpVerify, parseBankUpdate, parseClosureRequest, parseProfileUpdate, parseVersionOnly } from './shipper-self-validation';

const TOKEN = generateToken().token;
const OTP_ID = '123e4567-e89b-42d3-a456-426614174000';

function refused(fn: () => unknown): boolean {
  try {
    fn();
    return false;
  } catch (error) {
    return error instanceof BadRequestException;
  }
}

describe('Shipper own-command parsers (M03)', () => {
  it('the profile is exactly {expected_version, full_name, plate_number}; the plate may be null or empty', () => {
    expect(parseProfileUpdate({ expected_version: 1, full_name: '  Nguyễn  Văn A ', plate_number: ' 59X1-123.45 ' })).toEqual({ expectedVersion: 1, fullName: 'Nguyễn Văn A', plateNumber: '59X1-123.45' });
    expect(parseProfileUpdate({ expected_version: 1, full_name: 'A', plate_number: null }).plateNumber).toBeNull();
    expect(parseProfileUpdate({ expected_version: 1, full_name: 'A', plate_number: '  ' }).plateNumber).toBeNull();
    for (const bad of [
      { expected_version: 1, full_name: 'A' },
      { expected_version: 1, full_name: '', plate_number: null },
      { expected_version: 0, full_name: 'A', plate_number: null },
      { expected_version: 1, full_name: 'A', plate_number: 5 },
      { expected_version: 1, full_name: 'A', plate_number: 'x'.repeat(33) },
      { expected_version: 1, full_name: 'A', plate_number: null, driver_type: 'PLATFORM' },
      { expected_version: 1, full_name: 'A', plate_number: null, status: 'ACTIVE' },
    ]) {
      expect(refused(() => parseProfileUpdate(bad))).toBe(true);
    }
  });

  it('the bank account needs a listed bank, a 6-20 digit number (spaces and dashes are dropped), a holder and the proof of its code', () => {
    const ok = parseBankUpdate({ expected_version: 2, bank_code: 'VCB', account_number: '0123 4567-89', account_holder: ' NGUYEN VAN A ', verification_token: TOKEN });
    expect(ok).toMatchObject({ expectedVersion: 2, accountNumber: '0123456789', accountHolder: 'NGUYEN VAN A', verificationToken: TOKEN });
    expect(ok.bank.name).toBe('Vietcombank');
    const complete = { expected_version: 2, bank_code: 'VCB', account_number: '0123456789', account_holder: 'A', verification_token: TOKEN };
    for (const bad of [
      { ...complete, bank_code: 'XXX' },
      { ...complete, account_number: '12345' },
      { ...complete, account_number: '1'.repeat(21) },
      { ...complete, account_number: '12345a6789' },
      { ...complete, account_holder: '' },
      { ...complete, verification_state: 'VERIFIED' },
      { ...complete, verification_token: undefined },
      { ...complete, verification_token: 'not-a-token' },
      { expected_version: 2, bank_code: 'VCB', account_number: '0123456789', account_holder: 'A' },
    ]) {
      expect(refused(() => parseBankUpdate(bad))).toBe(true);
    }
  });

  it('the code request is exactly the bank content (no version, no phone: the code always goes to the signed-in account)', () => {
    expect(parseBankOtpRequest({ bank_code: 'VCB', account_number: '0123 4567-89', account_holder: ' NGUYEN VAN A ' })).toMatchObject({
      accountNumber: '0123456789',
      accountHolder: 'NGUYEN VAN A',
    });
    for (const bad of [
      { bank_code: 'VCB', account_number: '0123456789', account_holder: 'A', phone: '+84900000000' },
      { bank_code: 'VCB', account_number: '0123456789', account_holder: 'A', expected_version: 1 },
      { bank_code: 'XXX', account_number: '0123456789', account_holder: 'A' },
      { bank_code: 'VCB', account_number: '0123456789' },
    ]) {
      expect(refused(() => parseBankOtpRequest(bad))).toBe(true);
    }
  });

  it('the code check is exactly {verification_id (a UUID), otp (six digits)}', () => {
    expect(parseBankOtpVerify({ verification_id: OTP_ID, otp: '123456' })).toEqual({ verificationId: OTP_ID, otp: '123456' });
    for (const bad of [
      { verification_id: 'not-a-uuid', otp: '123456' },
      { verification_id: OTP_ID, otp: '12345' },
      { verification_id: OTP_ID, otp: '12345a' },
      { verification_id: OTP_ID, otp: '123456', phone: '+84900000000' },
    ]) {
      expect(refused(() => parseBankOtpVerify(bad))).toBe(true);
    }
  });

  it('submit / closure-cancel carry the version only; accepting carries a boolean; closure-request an optional short note', () => {
    expect(parseVersionOnly({ expected_version: 4 })).toEqual({ expectedVersion: 4 });
    expect(refused(() => parseVersionOnly({ expected_version: 4, status: 'ACTIVE' }))).toBe(true);
    expect(parseAccepting({ expected_version: 4, accepting: true })).toEqual({ expectedVersion: 4, accepting: true });
    expect(refused(() => parseAccepting({ expected_version: 4, accepting: 'true' }))).toBe(true);
    expect(parseClosureRequest({ expected_version: 4, note: ' Nghỉ ' })).toEqual({ expectedVersion: 4, note: 'Nghỉ' });
    expect(parseClosureRequest({ expected_version: 4, note: null }).note).toBeNull();
    expect(refused(() => parseClosureRequest({ expected_version: 4, note: 'x'.repeat(501) }))).toBe(true);
    expect(refused(() => parseClosureRequest({ expected_version: 4 }))).toBe(true);
  });
});
