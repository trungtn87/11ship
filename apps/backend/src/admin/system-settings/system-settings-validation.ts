import { isCanonicalUuid } from '../../platform/shared/identifiers';
import { AppError } from '../../platform/common/app-errors';
import { parseReason } from '../admin-access/admin-access-validation';

export interface PhoneVerificationBody {
  readonly expectedVersion: number;
  readonly otpRegistrationEnabled: boolean;
  readonly otpPasswordResetEnabled: boolean;
  readonly reason: string | null;
}

function invalid(): never {
  throw new AppError('ADMIN_INPUT_INVALID');
}

export interface MarketSettingBody {
  readonly expectedVersion: number;
  readonly marketEnabled: boolean;
  readonly marketModerationEnabled?: boolean;
  readonly reason: string;
}

export interface RankingSettingBody {
  readonly expectedVersion: number;
  readonly rankingEnabled: boolean;
  readonly reason: string;
}

export interface MenuModerationSettingBody {
  readonly expectedVersion: number;
  readonly menuModerationEnabled: boolean;
  readonly reason: string;
}

export interface ZaloOrderingSettingBody {
  readonly expectedVersion: number;
  readonly zaloOrderingEnabled: boolean;
  readonly reason: string;
}

export interface EinvoiceSettingBody {
  readonly expectedVersion: number;
  readonly einvoiceEnabled: boolean;
  readonly reason: string;
}

export interface RememberPhoneSettingBody {
  readonly expectedVersion: number;
  readonly rememberPhoneEnabled: boolean;
  readonly reason: string;
}

function settingSource(body: unknown, fields: string): Record<string, unknown> {
  if (typeof body !== 'object' || body === null || Array.isArray(body)) {
    invalid();
  }
  const proto = Object.getPrototypeOf(body) as unknown;
  if (proto !== Object.prototype && proto !== null) {
    invalid();
  }
  const source = body as Record<string, unknown>;
  if (Object.keys(source).sort().filter((key) => key !== 'reason').join(',') !== fields) {
    invalid();
  }
  return source;
}

function versionOf(source: Record<string, unknown>): number {
  const version = source.expected_version;
  if (typeof version !== 'number' || !Number.isSafeInteger(version) || version < 0) {
    invalid();
  }
  return version;
}

const reasonOf = (source: Record<string, unknown>): string | null => (Object.hasOwn(source, 'reason') ? parseReason(source.reason) : null);

export function parsePhoneVerificationBody(body: unknown): PhoneVerificationBody {
  const source = settingSource(body, 'expected_version,otp_password_reset_enabled,otp_registration_enabled');
  const expectedVersion = versionOf(source);
  if (typeof source.otp_registration_enabled !== 'boolean' || typeof source.otp_password_reset_enabled !== 'boolean') {
    invalid();
  }
  return {
    expectedVersion,
    otpRegistrationEnabled: source.otp_registration_enabled,
    otpPasswordResetEnabled: source.otp_password_reset_enabled,
    reason: reasonOf(source),
  };
}

export function parseMarketSettingBody(body: unknown): MarketSettingBody {
  const source = settingSource(body, body && typeof body === 'object' && Object.hasOwn(body, 'market_moderation_enabled')
    ? 'expected_version,market_enabled,market_moderation_enabled' : 'expected_version,market_enabled');
  const expectedVersion = versionOf(source);
  if (typeof source.market_enabled !== 'boolean') {
    invalid();
  }
  if (source.market_moderation_enabled !== undefined && typeof source.market_moderation_enabled !== 'boolean') invalid();
  return { expectedVersion, marketEnabled: source.market_enabled, reason: parseReason(source.reason),
    ...(typeof source.market_moderation_enabled === 'boolean' ? {marketModerationEnabled: source.market_moderation_enabled} : {}) };
}

export function parseRankingSettingBody(body: unknown): RankingSettingBody {
  const source = settingSource(body, 'expected_version,ranking_enabled');
  const expectedVersion = versionOf(source);
  if (typeof source.ranking_enabled !== 'boolean') {
    invalid();
  }
  return { expectedVersion, rankingEnabled: source.ranking_enabled, reason: parseReason(source.reason) };
}

export function parseMenuModerationSettingBody(body: unknown): MenuModerationSettingBody {
  const source = settingSource(body, 'expected_version,menu_moderation_enabled');
  const expectedVersion = versionOf(source);
  if (typeof source.menu_moderation_enabled !== 'boolean') {
    invalid();
  }
  return { expectedVersion, menuModerationEnabled: source.menu_moderation_enabled, reason: parseReason(source.reason) };
}

export function parseZaloOrderingSettingBody(body: unknown): ZaloOrderingSettingBody {
  const source = settingSource(body, 'expected_version,zalo_ordering_enabled');
  const expectedVersion = versionOf(source);
  if (typeof source.zalo_ordering_enabled !== 'boolean') {
    invalid();
  }
  return { expectedVersion, zaloOrderingEnabled: source.zalo_ordering_enabled, reason: parseReason(source.reason) };
}

export function parseEinvoiceSettingBody(body: unknown): EinvoiceSettingBody {
  const source = settingSource(body, 'einvoice_enabled,expected_version');
  const expectedVersion = versionOf(source);
  if (typeof source.einvoice_enabled !== 'boolean') {
    invalid();
  }
  return { expectedVersion, einvoiceEnabled: source.einvoice_enabled, reason: parseReason(source.reason) };
}

export function parseRememberPhoneSettingBody(body: unknown): RememberPhoneSettingBody {
  const source = settingSource(body, 'expected_version,remember_phone_enabled');
  const expectedVersion = versionOf(source);
  if (typeof source.remember_phone_enabled !== 'boolean') {
    invalid();
  }
  return { expectedVersion, rememberPhoneEnabled: source.remember_phone_enabled, reason: parseReason(source.reason) };
}

export function parseMarketReview(body: unknown) {
  const source = settingSource(body, 'block,expected_version,listing_id');
  if (typeof source.block !== 'boolean' || !isCanonicalUuid(source.listing_id)) invalid();
  return { id: source.listing_id, block: source.block, version: versionOf(source), reason: parseReason(source.reason) };
}
