import { AppError } from '../../platform/common/app-errors';
import {
  boundedText,
  objectWithKeys,
  positiveVersion,
  reject,
} from '../../accounts/onboarding/shop-onboarding-validation';
import { isCanonicalUuid } from '../../platform/shared/identifiers';
import {
  MENU_IMAGE_CONTENT_TYPES,
  MENU_IMAGE_MAX_BYTES,
  MENU_ITEM_NAME_MAX_LENGTH,
  MENU_PRICE_MAX_VND,
  MenuImageContentType,
} from './menu-constants';

export interface MenuItemFields {
  readonly name: string;
  readonly priceVnd: number;
  readonly categoryId: string;
  readonly imageId: string | null;
  readonly description?: string | null;
}

function uuid(value: unknown): string {
  if (typeof value !== 'string' || !isCanonicalUuid(value)) {
    return reject();
  }
  return value;
}

function price(value: unknown): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 1 || value > MENU_PRICE_MAX_VND) {
    return reject();
  }
  return value;
}

const descriptionSegments = new Intl.Segmenter('vi', { granularity: 'grapheme' });

export function parseDescription(value: unknown): string | null {
  if (value === null) return null;
  if (typeof value !== 'string' || /[\uD800-\uDFFF]/u.test(value) || value.length > 30000 || /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/u.test(value)) return reject();
  const text = value.replace(/\r\n?/g, '\n').normalize('NFC');
  if ([...descriptionSegments.segment(text)].length > 300) return reject();
  return text.trim().length === 0 ? null : text;
}

function fields(parsed: Record<string, unknown>): MenuItemFields {
  return {
    ...(Object.hasOwn(parsed, 'description') ? { description: parseDescription(parsed.description) } : {}),
    name: boundedText(parsed.name, MENU_ITEM_NAME_MAX_LENGTH),
    priceVnd: price(parsed.price_vnd),
    categoryId: uuid(parsed.category_id),
    imageId: parsed.image_id === null ? null : uuid(parsed.image_id),
  };
}

export function parseItemCreateBody(body: unknown): MenuItemFields {
  return fields(objectWithKeys(body, ['name', 'price_vnd', 'category_id', 'image_id'], ['description']));
}

export interface ItemUpdateInput extends MenuItemFields {
  readonly expectedVersion: number;
}

export function parseItemUpdateBody(body: unknown): ItemUpdateInput {
  const parsed = objectWithKeys(body, ['expected_version', 'name', 'price_vnd', 'category_id', 'image_id'], ['description']);
  return { ...fields(parsed), expectedVersion: positiveVersion(parsed.expected_version) };
}

export function parseItemVersionBody(body: unknown): number {
  return positiveVersion(objectWithKeys(body, ['expected_version'], []).expected_version);
}

export function parseItemId(value: unknown): string {
  if (typeof value !== 'string' || !isCanonicalUuid(value)) {
    throw new AppError('MENU_ITEM_NOT_FOUND');
  }
  return value;
}

export interface ImageUploadInput {
  readonly contentType: MenuImageContentType;
  readonly bytes: Buffer;
}

const BASE64 = /^[A-Za-z0-9+/]+={0,2}$/;

export function sniffImageType(bytes: Buffer): MenuImageContentType | null {
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return 'image/jpeg';
  }
  if (bytes.length >= 8 && bytes.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) {
    return 'image/png';
  }
  if (bytes.length >= 12 && bytes.toString('latin1', 0, 4) === 'RIFF' && bytes.toString('latin1', 8, 12) === 'WEBP') {
    return 'image/webp';
  }
  return null;
}

export function parseImageUploadBody(body: unknown): ImageUploadInput {
  const parsed = objectWithKeys(body, ['content_type', 'data_base64'], []);
  const declared = parsed.content_type;
  const data = parsed.data_base64;
  if (typeof declared !== 'string' || typeof data !== 'string') {
    return reject();
  }
  if (data.length === 0 || data.length > Math.ceil((MENU_IMAGE_MAX_BYTES * 4) / 3) + 4 || data.length % 4 !== 0 || !BASE64.test(data)) {
    throw new AppError('INVALID_MENU_IMAGE');
  }
  const bytes = Buffer.from(data, 'base64');
  const sniffed = sniffImageType(bytes);
  if (
    bytes.length === 0 ||
    bytes.length > MENU_IMAGE_MAX_BYTES ||
    sniffed === null ||
    sniffed !== declared ||
    !(MENU_IMAGE_CONTENT_TYPES as readonly string[]).includes(declared)
  ) {
    throw new AppError('INVALID_MENU_IMAGE');
  }
  return { contentType: sniffed, bytes };
}
