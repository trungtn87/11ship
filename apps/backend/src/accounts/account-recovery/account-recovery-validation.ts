import { BadRequestException } from '@nestjs/common';
import { exactObject, parseNewPassword, parseOtpVerifyBody, parsePassword } from '../auth/auth-validation';
import { requireNormalizedPhone, requireVietnamMobile } from '../auth/phone';

export interface ResetTestInput {
  readonly phoneNormalized: string;
  readonly password: string;
}

export function parseResetTestBody(body: unknown): ResetTestInput {
  const parsed = exactObject(body, ['phone', 'password']);
  const phoneNormalized = requireNormalizedPhone(parsed.phone);
  return { phoneNormalized, password: parseNewPassword(parsed.password, phoneNormalized) };
}

export function assertNoInput(query: unknown, body: unknown): void {
  const empty = (value: unknown): boolean =>
    typeof value === 'object' && value !== null && !Array.isArray(value) && Object.keys(value).length === 0;
  if (!empty(query) || !(body === undefined || empty(body))) {
    throw new BadRequestException();
  }
}

export interface ResetOtpRequestInput {
  readonly phoneNormalized: string;
}

export function parseResetOtpRequestBody(body: unknown): ResetOtpRequestInput {
  const parsed = exactObject(body, ['phone']);
  return { phoneNormalized: requireVietnamMobile(parsed.phone) };
}

export const parseResetOtpVerifyBody = parseOtpVerifyBody;

export interface ResetOtpInput {
  readonly verificationToken: string;
  readonly password: string;
}

export function parseResetOtpBody(body: unknown): ResetOtpInput {
  const parsed = exactObject(body, ['verification_token', 'password']);
  if (typeof parsed.verification_token !== 'string' || parsed.verification_token.length > 64) {
    throw new BadRequestException();
  }
  return { verificationToken: parsed.verification_token, password: parsePassword(parsed.password) };
}
