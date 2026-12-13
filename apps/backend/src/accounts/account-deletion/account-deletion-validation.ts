import { BadRequestException } from '@nestjs/common';
import { exactObject, isWellFormed } from '../auth/auth-validation';
import { requireNormalizedPhone } from '../auth/phone';

export interface AccountDeletionInput {
  readonly phoneNormalized: string;
  readonly password: string;
}

export function parseAccountDeletionBody(body: unknown): AccountDeletionInput {
  const parsed = exactObject(body, ['phone', 'password']);
  if (typeof parsed.password !== 'string' || parsed.password === '' || !isWellFormed(parsed.password) || parsed.password.length > 1024) {
    throw new BadRequestException();
  }
  return { phoneNormalized: requireNormalizedPhone(parsed.phone), password: parsed.password };
}
