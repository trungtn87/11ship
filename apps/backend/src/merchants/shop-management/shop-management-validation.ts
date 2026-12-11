import { parseShopBanner, parseShopLogo } from '../shop/shop-logo';
import { requireNormalizedPhone } from '../../accounts/auth/phone';
import {
  boundedText,
  LATITUDE_LIMIT,
  LONGITUDE_LIMIT,
  objectWithKeys,
  optionalText,
  positiveVersion,
  reject,
} from '../../accounts/onboarding/shop-onboarding-validation';
import {
  SHOP_ADDRESS_MAX_LENGTH,
  SHOP_FACEBOOK_MAX_LENGTH,
  SHOP_NAME_MAX_LENGTH,
  SHOP_ZALO_MAX_LENGTH,
} from '../../accounts/onboarding/onboarding-constants';
import { isCanonicalUuid } from '../../platform/shared/identifiers';
import {
  BusinessInterval,
  canonicalizeBusinessHours,
  MAX_INTERVALS_PER_WEEK,
} from '../shop/business-hours';
import { ShopProfileFields } from '../shop/shop-repository';
import { AppError } from '../../platform/common/app-errors';

function requiredCoordinate(value: unknown, limit: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || Math.abs(value) > limit) {
    return reject();
  }
  return value === 0 ? 0 : value;
}

function requiredServiceAreaId(value: unknown): string {
  if (typeof value !== 'string' || !isCanonicalUuid(value)) {
    return reject();
  }
  return value;
}

export interface ShopProfileUpdateInput {
  readonly profile: ShopProfileFields;
  readonly expectedVersion: number;
}

export function parseShopProfileUpdateBody(body: unknown): ShopProfileUpdateInput {
  const parsed = objectWithKeys(
    body,
    ['expected_version', 'name', 'contact_phone', 'address_text', 'pickup_lat', 'pickup_lng', 'service_area_id'],
    ['zalo', 'facebook', 'logo', 'banner'],
  );
  const expectedVersion = positiveVersion(parsed.expected_version);
  const name = boundedText(parsed.name, SHOP_NAME_MAX_LENGTH);
  const contactPhoneNormalized = requireNormalizedPhone(parsed.contact_phone);
  const addressText = boundedText(parsed.address_text, SHOP_ADDRESS_MAX_LENGTH);
  const zalo = optionalText(parsed.zalo, SHOP_ZALO_MAX_LENGTH);
  const facebook = optionalText(parsed.facebook, SHOP_FACEBOOK_MAX_LENGTH);
  const pickupLat = requiredCoordinate(parsed.pickup_lat, LATITUDE_LIMIT);
  const pickupLng = requiredCoordinate(parsed.pickup_lng, LONGITUDE_LIMIT);
  const serviceAreaId = requiredServiceAreaId(parsed.service_area_id);
  return {
    expectedVersion,
    profile: { name, contactPhoneNormalized, zalo, facebook, addressText, pickupLat, pickupLng, serviceAreaId, ...(parsed.logo === undefined ? {} : { logo: parseShopLogo(parsed.logo) }), ...(parsed.banner === undefined ? {} : { banner: parseShopBanner(parsed.banner) }) },
  };
}

export interface BusinessHoursReplaceInput {
  readonly intervals: readonly BusinessInterval[];
  readonly expectedVersion: number;
}

function integerField(value: unknown): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value)) {
    return reject();
  }
  return value === 0 ? 0 : value;
}

function parseInterval(entry: unknown): BusinessInterval {
  const parsed = objectWithKeys(entry, ['weekday', 'start_minute', 'end_minute', 'end_day_offset'], []);
  return {
    weekday: integerField(parsed.weekday),
    startMinute: integerField(parsed.start_minute),
    endMinute: integerField(parsed.end_minute),
    endDayOffset: integerField(parsed.end_day_offset),
  };
}

export function parseBusinessHoursBody(body: unknown): BusinessHoursReplaceInput {
  const parsed = objectWithKeys(body, ['expected_version', 'intervals'], []);
  const expectedVersion = positiveVersion(parsed.expected_version);
  const raw = parsed.intervals;
  if (!Array.isArray(raw)) {
    return reject();
  }
  if (raw.length > MAX_INTERVALS_PER_WEEK) {
    throw new AppError('INVALID_BUSINESS_HOURS');
  }
  const intervals = canonicalizeBusinessHours(raw.map(parseInterval));
  return { intervals, expectedVersion };
}

