import { BadRequestException } from '@nestjs/common';
import { AppError } from '../../platform/common/app-errors';
import { PASSWORD_MAX_LENGTH, PASSWORD_MIN_LENGTH, REGISTER_PURPOSE } from './auth-constants';
import { ClientPlatform, isClientPlatform } from '../client-auth/client-auth-constants';
import { isOtpShape } from './otp';
import { requireNormalizedPhone, requireVietnamMobile } from './phone';
import { isCommonPassword, isPhoneDerivedPassword } from './weak-passwords';

const DEVICE_ID = /^[A-Za-z0-9._:-]{1,128}$/;
const DEVICE_TOKEN = /^[A-Z0-9_]{1,32}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

const LONE_SURROGATE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;

export function isWellFormed(value: string): boolean {
  return !LONE_SURROGATE.test(value);
}

function reject(): never {
  throw new BadRequestException();
}

export function exactObject(value: unknown, keys: readonly string[]): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return reject();
  }
  const actual = Object.keys(value);
  if (actual.length !== keys.length || !actual.every((key) => keys.includes(key))) {
    return reject();
  }
  return value as Record<string, unknown>;
}

export interface DeviceInfo {
  readonly deviceId: string;
  readonly platform: string;
  readonly app: string;
}

export function parseDevice(value: unknown): DeviceInfo {
  const device = exactObject(value, ['device_id', 'platform', 'app']);
  const { device_id: deviceId, platform, app } = device;
  if (
    typeof deviceId !== 'string' || !DEVICE_ID.test(deviceId) ||
    typeof platform !== 'string' || !DEVICE_TOKEN.test(platform) ||
    typeof app !== 'string' || !DEVICE_TOKEN.test(app)
  ) {
    return reject();
  }
  return { deviceId, platform, app };
}

export function assertLegacyDeviceAllowed(device: DeviceInfo, nativeGateEnabled = false): void {
  if (nativeGateEnabled || ((device.platform === 'ANDROID' || device.platform === 'IOS') && (device.app === 'FOOD' || device.app === 'SHIP'))) {
    throw new AppError('DEVICE_PROOF_REQUIRED');
  }
}

export function parsePassword(value: unknown): string {
  if (typeof value !== 'string' || !isWellFormed(value)) {
    return reject();
  }
  const length = [...value].length;
  if (length < PASSWORD_MIN_LENGTH || length > PASSWORD_MAX_LENGTH || isCommonPassword(value)) {
    return reject();
  }
  return value;
}

export function assertPasswordNotFromPhone(password: string, phoneNormalized: string): void {
  if (isPhoneDerivedPassword(password, phoneNormalized)) {
    reject();
  }
}

export function parseNewPassword(value: unknown, phoneNormalized: string): string {
  const password = parsePassword(value);
  assertPasswordNotFromPhone(password, phoneNormalized);
  return password;
}

export interface OtpRequestInput {
  readonly phoneNormalized: string;
  readonly purpose: string;
  readonly platform?: ClientPlatform;
}

export function parseOtpRequestBody(body: unknown): OtpRequestInput {
  const declared = typeof body === 'object' && body !== null && !Array.isArray(body) && 'platform' in body;
  const parsed = exactObject(body, declared ? ['phone', 'purpose', 'platform'] : ['phone', 'purpose']);
  if (parsed.purpose !== REGISTER_PURPOSE) {
    return reject();
  }
  const phoneNormalized = requireVietnamMobile(parsed.phone);
  if (!declared) {
    return { phoneNormalized, purpose: REGISTER_PURPOSE };
  }
  if (!isClientPlatform(parsed.platform)) {
    return reject();
  }
  return { phoneNormalized, purpose: REGISTER_PURPOSE, platform: parsed.platform };
}

export interface OtpVerifyInput {
  readonly otp: string;
}

export function parseOtpVerifyBody(body: unknown): OtpVerifyInput {
  const parsed = exactObject(body, ['otp']);
  if (!isOtpShape(parsed.otp)) {
    return reject();
  }
  return { otp: parsed.otp };
}

export function parseVerificationId(value: unknown): string {
  if (typeof value !== 'string' || !UUID.test(value)) {
    throw new AppError('OTP_INVALID');
  }
  return value;
}


export interface LoginInput {
  readonly phoneNormalized: string;
  readonly password: string;
  readonly device: DeviceInfo;
}

export function parseLoginBody(body: unknown): LoginInput {
  const parsed = exactObject(body, ['phone', 'password', 'device']);
  if (typeof parsed.password !== 'string' || !isWellFormed(parsed.password) || parsed.password.length > 1024) {
    return reject();
  }
  return {
    phoneNormalized: requireNormalizedPhone(parsed.phone),
    password: parsed.password,
    device: parseDevice(parsed.device),
  };
}
