import { describe, expect, it } from '@jest/globals';
import { SLUG_PATTERN, slugCandidates, slugifyShopName } from './shop-short-link-slug';

describe('shop short link slug', () => {
  it('drops accents, maps đ and joins words with single dashes', () => {
    expect(slugifyShopName('Phở Hà Nội – Đường 9')).toBe('pho-ha-noi-duong-9');
    expect(slugifyShopName('  Bún  chả  ')).toBe('bun-cha');
  });

  it('pads names that are too short or empty of letters and keeps the result valid', () => {
    expect(slugifyShopName('Á')).toBe('quan-a');
    expect(slugifyShopName('!!!')).toBe('quan');
    expect(SLUG_PATTERN.test(slugifyShopName('!!!'))).toBe(true);
  });

  it('cuts very long names without a trailing dash', () => {
    const slug = slugifyShopName(`${'a'.repeat(39)} bbbbbbbbbb`);
    expect(slug.length).toBeLessThanOrEqual(40);
    expect(slug.endsWith('-')).toBe(false);
    expect(SLUG_PATTERN.test(slug)).toBe(true);
  });

  it('offers the plain slug first, then numbered and random suffixes, all valid and within 60 characters', () => {
    const list = slugCandidates('Phở Hà Nội', () => 'abc123');
    expect(list[0]).toBe('pho-ha-noi');
    expect(list[1]).toBe('pho-ha-noi-2');
    expect(list.at(-1)).toBe('pho-ha-noi-abc123');
    for (const item of slugCandidates('a'.repeat(80))) {
      expect(item.length).toBeLessThanOrEqual(60);
      expect(SLUG_PATTERN.test(item)).toBe(true);
    }
  });
});
