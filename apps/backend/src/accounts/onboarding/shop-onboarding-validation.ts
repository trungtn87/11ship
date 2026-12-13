import { parseShopLogo } from '../../merchants/shop/shop-logo';
import { BadRequestException } from '@nestjs/common';
import { isWellFormed } from '../auth/auth-validation';
import { requireNormalizedPhone } from '../auth/phone';
import { isCanonicalUuid } from '../../platform/shared/identifiers';
import { ShopProfileFields } from '../../merchants/shop/shop-repository';
import {
  SHOP_ADDRESS_MAX_LENGTH,
  SHOP_FACEBOOK_MAX_LENGTH,
  SHOP_NAME_MAX_LENGTH,
  SHOP_ZALO_MAX_LENGTH,
} from './onboarding-constants';

export const LATITUDE_LIMIT = 90;
export const LONGITUDE_LIMIT = 180;

export function reject(): never {
  throw new BadRequestException();
}

export function objectWithKeys(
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

export function boundedText(value: unknown, max: number): string {
  if (typeof value !== 'string' || !isWellFormed(value) || value.includes('\u0000')) {
    return reject();
  }
  const trimmed = value.trim();
  if (trimmed.length === 0 || trimmed.length > max * 2 || [...trimmed].length > max) {
    return reject();
  }
  return trimmed;
}

export function optionalText(value: unknown, max: number): string | null {
  if (value === undefined || value === null) {
    return null;
  }
  return boundedText(value, max);
}

function optionalCoordinate(value: unknown, limit: number): number | null {
  if (value === undefined || value === null) {
    return null;
  }
  if (typeof value !== 'number' || !Number.isFinite(value) || Math.abs(value) > limit) {
    return reject();
  }
  return value === 0 ? 0 : value;
}

function optionalServiceAreaId(value: unknown): string | null {
  if (value === undefined || value === null) {
    return null;
  }
  if (typeof value !== 'string' || !isCanonicalUuid(value)) {
    return reject();
  }
  return value;
}

function optionalVersion(value: unknown): number | null {
  if (value === undefined || value === null) {
    return null;
  }
  return positiveVersion(value);
}

export function positiveVersion(value: unknown): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 1) {
    return reject();
  }
  return value;
}

export interface ShopProfileInput extends ShopProfileFields {
  readonly expectedVersion: number | null;
}

export function parseShopProfileBody(body: unknown): ShopProfileInput {
  const parsed = objectWithKeys(
    body,
    ['name', 'contact_phone', 'address_text'],
    ['zalo', 'facebook', 'pickup_lat', 'pickup_lng', 'service_area_id', 'expected_version', 'logo'],
  );

  const name = boundedText(parsed.name, SHOP_NAME_MAX_LENGTH);
  const contactPhoneNormalized = requireNormalizedPhone(parsed.contact_phone);
  const addressText = boundedText(parsed.address_text, SHOP_ADDRESS_MAX_LENGTH);
  const zalo = optionalText(parsed.zalo, SHOP_ZALO_MAX_LENGTH);
  const facebook = optionalText(parsed.facebook, SHOP_FACEBOOK_MAX_LENGTH);
  const pickupLat = optionalCoordinate(parsed.pickup_lat, LATITUDE_LIMIT);
  const pickupLng = optionalCoordinate(parsed.pickup_lng, LONGITUDE_LIMIT);
  if ((pickupLat === null) !== (pickupLng === null)) {
    return reject();
  }
  const serviceAreaId = optionalServiceAreaId(parsed.service_area_id);
  const expectedVersion = optionalVersion(parsed.expected_version);

  return {
    name,
    contactPhoneNormalized,
    zalo,
    facebook,
    addressText,
    pickupLat,
    pickupLng,
    serviceAreaId,
    expectedVersion,
    ...(parsed.logo === undefined ? {} : { logo: parseShopLogo(parsed.logo) }),
  };
}

export interface ShopCompleteInput {
  readonly expectedVersion: number;
}

export function parseShopCompleteBody(body: unknown): ShopCompleteInput {
  const parsed = objectWithKeys(body, ['expected_version'], []);
  return { expectedVersion: positiveVersion(parsed.expected_version) };
}

interface HeaderBag {
  readonly headers: Record<string, string | string[] | undefined>;
}

export function rejectQueryAndBody(request: HeaderBag, query: unknown): void {
  if (query !== undefined && (typeof query !== 'object' || query === null || Object.keys(query).length > 0)) {
    reject();
  }
  const length = request.headers['content-length'];
  if (request.headers['transfer-encoding'] !== undefined || (length !== undefined && length !== '0')) {
    reject();
  }
}
