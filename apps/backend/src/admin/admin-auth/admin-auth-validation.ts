import { BadRequestException } from '@nestjs/common';
import { LoginInput, parseLoginBody } from '../../accounts/auth/auth-validation';
import { ADMIN_APP, ADMIN_PLATFORM } from './admin-auth-constants';
import { isTotpCodeShape } from './totp';

export function parseAdminLoginBody(body: unknown): LoginInput {
  const input = parseLoginBody(body);
  if (input.device.platform !== ADMIN_PLATFORM || input.device.app !== ADMIN_APP) {
    throw new BadRequestException();
  }
  return input;
}

export function parseEmptyBody(body: unknown): void {
  if (typeof body !== 'object' || body === null || Array.isArray(body) || Object.keys(body).length !== 0) {
    throw new BadRequestException();
  }
}

export function parseTotpBody(body: unknown): string {
  if (typeof body !== 'object' || body === null || Array.isArray(body)) {
    throw new BadRequestException();
  }
  const keys = Object.keys(body);
  const { code } = body as { code?: unknown };
  if (keys.length !== 1 || keys[0] !== 'code' || !isTotpCodeShape(code)) {
    throw new BadRequestException();
  }
  return code;
}

const JSON_CONTENT_TYPE = /^application\/json\s*(;.*)?$/i;

export function isJsonContentType(header: string | string[] | undefined): boolean {
  return typeof header === 'string' && JSON_CONTENT_TYPE.test(header);
}
