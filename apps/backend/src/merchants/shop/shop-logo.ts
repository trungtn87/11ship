import { createHash } from 'node:crypto';
import { AppError } from '../../platform/common/app-errors';

export interface ShopLogo {
  readonly content_type: 'image/png' | 'image/jpeg' | 'image/webp';
  readonly data_base64: string;
}

export type ShopBanner = ShopLogo;

export function parseShopLogo(value: unknown): ShopLogo | null | undefined {
  return parseShopImage(value, 'INVALID_SHOP_LOGO', 'SHOP_LOGO_TOO_LARGE');
}

export function parseShopBanner(value: unknown): ShopBanner | null | undefined {
  return parseShopImage(value, 'INVALID_SHOP_BANNER', 'SHOP_BANNER_TOO_LARGE');
}

function parseShopImage(value: unknown, invalid: 'INVALID_SHOP_LOGO' | 'INVALID_SHOP_BANNER', tooLarge: 'SHOP_LOGO_TOO_LARGE' | 'SHOP_BANNER_TOO_LARGE'): ShopLogo | null | undefined {
  if (value === undefined || value === null) return value;
  if (typeof value !== 'object' || Array.isArray(value)) throw new AppError(invalid);
  const input = value as Record<string, unknown>;
  const data = input.data_base64;
  if (typeof data === 'string' && data.length > 1398104) throw new AppError(tooLarge);
  if (Object.keys(input).length !== 2 || typeof data !== 'string' || !/^[A-Za-z0-9+/]+={0,2}$/.test(data)) throw new AppError(invalid);
  const bytes = Buffer.from(data, 'base64');
  if (bytes.length > 1048576) throw new AppError(tooLarge);
  if (bytes.length === 0 || bytes.toString('base64') !== data) throw new AppError(invalid);
  const type = bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])) ? 'image/png'
    : bytes.length >= 3 && bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255 ? 'image/jpeg'
    : bytes.length >= 12 && bytes.toString('ascii', 0, 4) === 'RIFF' && bytes.toString('ascii', 8, 12) === 'WEBP' ? 'image/webp' : null;
  if (type === null || input.content_type !== type) throw new AppError(invalid);
  return { content_type: type, data_base64: data };
}

export function shopLogoFingerprint(logo: ShopLogo | null): { content_type: string; sha256: string } | null {
  return logo === null ? null : { content_type: logo.content_type, sha256: createHash('sha256').update(Buffer.from(logo.data_base64, 'base64')).digest('hex') };
}

export const shopBannerFingerprint = shopLogoFingerprint;
