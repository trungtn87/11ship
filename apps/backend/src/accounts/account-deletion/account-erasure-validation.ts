import { BadRequestException } from '@nestjs/common';
import { exactObject, isWellFormed } from '../auth/auth-validation';
import { isOtpShape } from '../auth/otp';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface ErasureCodeInput {
  readonly acceptForfeit: boolean;
  readonly forfeitVnd: bigint;
}

export interface ErasureConfirmInput extends ErasureCodeInput {
  readonly verificationId: string;
  readonly otp: string;
}

export function parseErasureCodeBody(body: unknown): ErasureCodeInput {
  const parsed = exactObject(body, ['accept_forfeit', 'forfeit_vnd']);
  return parseConsent(parsed);
}

export function parseErasureConfirmBody(body: unknown): ErasureConfirmInput {
  const parsed = exactObject(body, ['verification_id', 'otp', 'accept_forfeit', 'forfeit_vnd']);
  if (typeof parsed.verification_id !== 'string' || !UUID.test(parsed.verification_id) || !isOtpShape(parsed.otp) || !isWellFormed(parsed.otp)) {
    throw new BadRequestException();
  }
  return { verificationId: parsed.verification_id, otp: parsed.otp, ...parseConsent(parsed) };
}

function parseConsent(parsed: Record<string, unknown>): ErasureCodeInput {
  if (typeof parsed.accept_forfeit !== 'boolean' || typeof parsed.forfeit_vnd !== 'string' || !/^(0|[1-9][0-9]{0,15})$/.test(parsed.forfeit_vnd)) {
    throw new BadRequestException();
  }
  return { acceptForfeit: parsed.accept_forfeit, forfeitVnd: BigInt(parsed.forfeit_vnd) };
}
