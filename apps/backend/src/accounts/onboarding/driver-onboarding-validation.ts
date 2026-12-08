import { BadRequestException } from '@nestjs/common';
import { isWellFormed } from '../auth/auth-validation';
import { DRIVER_FULL_NAME_MAX_LENGTH, DRIVER_PLATE_NUMBER_MAX_LENGTH } from './onboarding-constants';

function reject(): never {
  throw new BadRequestException();
}

function objectWithKeys(
  value: unknown,
  required: readonly string[],
  optional: readonly string[],
): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return reject();
  }
  const record = value as Record<string, unknown>;
  const allowed = new Set<string>([...required, ...optional]);
  for (const key of Object.keys(record)) {
    if (!allowed.has(key)) {
      return reject();
    }
  }
  for (const key of required) {
    if (!Object.hasOwn(record, key)) {
      return reject();
    }
  }
  return record;
}

function boundedText(value: unknown, max: number): string {
  if (typeof value !== 'string' || !isWellFormed(value) || value.includes('\u0000')) {
    return reject();
  }
  const trimmed = value.trim();
  if (trimmed.length === 0 || trimmed.length > max * 2 || [...trimmed].length > max) {
    return reject();
  }
  return trimmed;
}

function optionalText(value: unknown, max: number): string | null {
  if (value === undefined || value === null) {
    return null;
  }
  return boundedText(value, max);
}

export interface DriverOnboardingInput {
  readonly fullName: string;
  readonly plateNumber: string | null;
}

export function parseDriverOnboardingBody(body: unknown): DriverOnboardingInput {
  const parsed = objectWithKeys(body, ['full_name'], ['plate_number']);
  return {
    fullName: boundedText(parsed.full_name, DRIVER_FULL_NAME_MAX_LENGTH),
    plateNumber: optionalText(parsed.plate_number, DRIVER_PLATE_NUMBER_MAX_LENGTH),
  };
}
