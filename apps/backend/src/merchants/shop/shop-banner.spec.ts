import { describe, expect, it } from '@jest/globals';
import { classifyException } from '../../platform/http/error-envelope';
import { parseShopProfileUpdateBody } from '../shop-management/shop-management-validation';
import { parseShopBanner, shopBannerFingerprint } from './shop-logo';

const png = 'iVBORw0KGgoAAAANSUhEUgAAAAQAAAACCAIAAADwyuo0AAAAEklEQVR4nGN8tEOeAQaYGJAAACppAb0V3EgsAAAAAElFTkSuQmCC';
const banner = { content_type: 'image/png', data_base64: png };
const body = {
  expected_version: 1,
  name: 'Ốc 11',
  contact_phone: '0912345678',
  address_text: 'Cao Bằng',
  pickup_lat: 22.6,
  pickup_lng: 106.2,
  service_area_id: '723e4567-e89b-42d3-a456-426614174000',
};

function refusalOf(value: unknown): unknown {
  try {
    parseShopBanner(value);
  } catch (error) {
    return classifyException(error);
  }
  throw new Error('expected refusal');
}

describe('optional shop banner', () => {
  it('preserves omission, accepts removal and a real image', () => {
    expect(parseShopBanner(undefined)).toBeUndefined();
    expect(parseShopBanner(null)).toBeNull();
    expect(parseShopBanner(banner)).toEqual(banner);
  });

  it('refuses a wrong image with its own code', () => {
    for (const bad of [{ ...banner, content_type: 'image/jpeg' }, { ...banner, data_base64: 'not base64' }, { ...banner, extra: 1 }, 'text', []]) {
      expect(refusalOf(bad)).toMatchObject({ status: 400, code: 'INVALID_SHOP_BANNER' });
    }
  });

  it('refuses an image above one MiB with its own code', () => {
    for (const size of [1048577, 1048579]) {
      const bytes = Buffer.alloc(size);
      Buffer.from(png, 'base64').copy(bytes);
      expect(refusalOf({ ...banner, data_base64: bytes.toString('base64') })).toMatchObject({ status: 413, code: 'SHOP_BANNER_TOO_LARGE' });
    }
  });

  it('fingerprints content without carrying the bytes', () => {
    expect(shopBannerFingerprint(parseShopBanner(banner)!)).toEqual({ content_type: 'image/png', sha256: expect.stringMatching(/^[a-f0-9]{64}$/) });
    expect(shopBannerFingerprint(null)).toBeNull();
  });

  it('is an optional field of the profile update, independent of the logo', () => {
    expect(parseShopProfileUpdateBody(body).profile).not.toHaveProperty('banner');
    expect(parseShopProfileUpdateBody({ ...body, banner }).profile.banner).toEqual(banner);
    expect(parseShopProfileUpdateBody({ ...body, banner: null }).profile.banner).toBeNull();
    expect(parseShopProfileUpdateBody({ ...body, banner }).profile).not.toHaveProperty('logo');
  });
});
