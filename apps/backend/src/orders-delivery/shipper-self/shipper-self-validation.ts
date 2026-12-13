import { BadRequestException } from '@nestjs/common';
import { exactObject, isWellFormed } from '../../accounts/auth/auth-validation';
import { isOtpShape } from '../../accounts/auth/otp';
import { parseCanonicalToken } from '../../accounts/auth/tokens';
import { normalizeFullName } from '../../accounts/client-auth/client-auth-validation';
import { DRIVER_PLATE_NUMBER_MAX_LENGTH } from '../../accounts/onboarding/onboarding-constants';
import { findBank, ShipperBank } from '../driver/shipper-banks';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function reject(): never {
  throw new BadRequestException();
}

function version(value: unknown): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 1) {
    return reject();
  }
  return value;
}

export interface ProfileUpdateInput {
  readonly expectedVersion: number;
  readonly fullName: string;
  readonly plateNumber: string | null;
}

export function parseProfileUpdate(body: unknown): ProfileUpdateInput {
  const parsed = exactObject(body, ['expected_version', 'full_name', 'plate_number']);
  const plate = parsed.plate_number;
  let plateNumber: string | null = null;
  if (plate !== null) {
    if (typeof plate !== 'string') {
      return reject();
    }
    const trimmed = plate.normalize('NFC').replace(/\s+/gu, ' ').trim();
    if (trimmed !== '' && ([...trimmed].length > DRIVER_PLATE_NUMBER_MAX_LENGTH || /[\p{Cc}\p{Cf}]/u.test(trimmed))) {
      return reject();
    }
    plateNumber = trimmed === '' ? null : trimmed;
  }
  return { expectedVersion: version(parsed.expected_version), fullName: normalizeFullName(parsed.full_name), plateNumber };
}

export interface BankFields {
  readonly bank: ShipperBank;
  readonly accountNumber: string;
  readonly accountHolder: string;
}

export function parseBankFields(parsed: { readonly [key: string]: unknown }): BankFields {
  const code = parsed.bank_code;
  const bank = typeof code === 'string' ? findBank(code) : undefined;
  const number = parsed.account_number;
  if (bank === undefined || typeof number !== 'string') {
    return reject();
  }
  const digits = number.replace(/[\s-]/gu, '');
  if (!/^[0-9]{6,20}$/u.test(digits)) {
    return reject();
  }
  return { bank, accountNumber: digits, accountHolder: normalizeFullName(parsed.account_holder) };
}

export function parseBankOtpRequest(body: unknown): BankFields {
  return parseBankFields(exactObject(body, ['bank_code', 'account_number', 'account_holder']));
}

export interface BankUpdateInput extends BankFields {
  readonly expectedVersion: number;
  readonly verificationToken: string;
}

export function parseBankUpdate(body: unknown): BankUpdateInput {
  const parsed = exactObject(body, ['expected_version', 'bank_code', 'account_number', 'account_holder', 'verification_token']);
  const token = parseCanonicalToken(parsed.verification_token);
  if (token === undefined) {
    return reject();
  }
  return { expectedVersion: version(parsed.expected_version), verificationToken: token, ...parseBankFields(parsed) };
}

export interface BankOtpVerifyInput {
  readonly verificationId: string;
  readonly otp: string;
}

export function parseBankOtpVerify(body: unknown): BankOtpVerifyInput {
  const parsed = exactObject(body, ['verification_id', 'otp']);
  if (typeof parsed.verification_id !== 'string' || !UUID.test(parsed.verification_id) || !isOtpShape(parsed.otp) || !isWellFormed(parsed.otp)) {
    return reject();
  }
  return { verificationId: parsed.verification_id, otp: parsed.otp };
}

export interface VersionOnlyInput {
  readonly expectedVersion: number;
}

export function parseVersionOnly(body: unknown): VersionOnlyInput {
  return { expectedVersion: version(exactObject(body, ['expected_version']).expected_version) };
}

export interface AcceptingInput {
  readonly expectedVersion: number;
  readonly accepting: boolean;
}

export function parseAccepting(body: unknown): AcceptingInput {
  const parsed = exactObject(body, ['expected_version', 'accepting']);
  if (typeof parsed.accepting !== 'boolean') {
    return reject();
  }
  return { expectedVersion: version(parsed.expected_version), accepting: parsed.accepting };
}

export interface ClosureRequestInput {
  readonly expectedVersion: number;
  readonly note: string | null;
}

export function parseClosureRequest(body: unknown): ClosureRequestInput {
  const parsed = exactObject(body, ['expected_version', 'note']);
  const note = parsed.note;
  let value: string | null = null;
  if (note !== null) {
    if (typeof note !== 'string') {
      return reject();
    }
    const trimmed = note.normalize('NFC').replace(/\s+/gu, ' ').trim();
    if ([...trimmed].length > 500 || /[\p{Cc}\p{Cf}]/u.test(trimmed)) {
      return reject();
    }
    value = trimmed === '' ? null : trimmed;
  }
  return { expectedVersion: version(parsed.expected_version), note: value };
}
