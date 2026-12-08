
export const CANONICAL_UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
export const NIL_UUID = '00000000-0000-0000-0000-000000000000';

export const ACTOR_TYPE_PATTERN = /^[A-Z][A-Z0-9_]{0,31}$/;
export const ACTOR_TYPE_MAX_LENGTH = 32;

export const CODE_PATTERN = /^[A-Z][A-Z0-9_]{0,63}$/;
export const CODE_MAX_LENGTH = 64;

export const DOTTED_NAME_PATTERN = /^[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*){1,7}$/;
export const DOTTED_NAME_MAX_LENGTH = 128;

export const RESOURCE_TYPE_PATTERN = /^[a-z][a-z0-9_]{0,63}$/;
export const RESOURCE_TYPE_MAX_LENGTH = 64;

export const SAFE_ID_PATTERN = /^[A-Za-z0-9._:-]{1,128}$/;
export const SAFE_ID_MAX_LENGTH = 128;

export const MAX_EVENT_SCHEMA_VERSION = 32_767;

export function matches(value: unknown, pattern: RegExp, maxLength: number): value is string {
  return typeof value === 'string' && value.length <= maxLength && pattern.test(value);
}

export function isCanonicalUuid(value: unknown): value is string {
  return typeof value === 'string' && value !== NIL_UUID && CANONICAL_UUID_PATTERN.test(value);
}

export function isResourceVersion(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 1;
}
