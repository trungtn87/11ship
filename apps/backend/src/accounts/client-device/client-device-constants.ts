import { createHash } from 'node:crypto';

export const CHALLENGE_TTL_SECONDS = 120;
export const REGISTRATION_GRANT_TTL_SECONDS = 120;
export const AUTH_CHALLENGES_PER_MINUTE = 10;
export const KEYLESS_CHALLENGES_PER_MINUTE = 120;

export const DEVICE_REPLACED_EVENT_TYPE = 'client.auth.device_replaced.v1';
export const DEVICE_REPLACED_EVENT_SCHEMA_VERSION = 1;

export function isNativeSession(platform: string | undefined, app: string | undefined): boolean {
  return platform === 'ANDROID' && (app === 'FOOD' || app === 'SHIP');
}

export function digestBytes(value: Buffer): Buffer {
  return createHash('sha256').update(value).digest();
}
