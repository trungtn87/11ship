import { createHash, randomBytes } from 'node:crypto';
import { TOKEN_BYTES, TOKEN_LENGTH } from './auth-constants';

export type RandomBytesFn = (size: number) => Buffer;

export interface NewToken {
  readonly token: string;
  readonly digest: string;
}

const TOKEN_SHAPE = /^[A-Za-z0-9_-]{43}$/;

export function generateToken(random: RandomBytesFn = randomBytes): NewToken {
  const bytes = random(TOKEN_BYTES);
  if (!Buffer.isBuffer(bytes) || bytes.length !== TOKEN_BYTES) {
    throw new RangeError('random source returned an unexpected size');
  }
  const token = bytes.toString('base64url');
  return { token, digest: digestToken(token) };
}

export function digestToken(token: string): string {
  return createHash('sha256').update(token, 'utf8').digest('hex');
}

export function parseCanonicalToken(value: unknown): string | undefined {
  if (typeof value !== 'string' || value.length !== TOKEN_LENGTH || !TOKEN_SHAPE.test(value)) {
    return undefined;
  }
  const decoded = Buffer.from(value, 'base64url');
  if (decoded.length !== TOKEN_BYTES || decoded.toString('base64url') !== value) {
    return undefined;
  }
  return value;
}
