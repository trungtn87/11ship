import { readFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from '@jest/globals';
import { AuthApp, dataOf, startAuthApp } from './support/auth-fixtures';
import { publicShop } from './support/menu-fixtures';
import { createShopOwner, getShop, profileBody, putProfile, completeSetup } from './support/shop-management-fixtures';

const png = readFileSync('tests/fixtures/shop-logo-256.png').toString('base64');
const banner = { content_type: 'image/png', data_base64: png };

function largestImage() {
  const bytes = Buffer.alloc(1048576);
  Buffer.from(png, 'base64').copy(bytes);
  return { content_type: 'image/png', data_base64: bytes.toString('base64') };
}

describe('shop banner saved with the versioned profile', () => {
  let app: AuthApp;
  beforeAll(async () => { app = await startAuthApp(); });
  afterAll(async () => { await app.close(); });

  it('saves and reads back, survives an old client, rejects stale/invalid writes, removes and hides disabled shops', async () => {
    const owner = await createShopOwner(app);
    await completeSetup(app, owner);
    const key = randomUUID();
    const body = profileBody(owner, { banner });
    const first = await putProfile(app, owner.token, body, key);
    expect(first.status).toBe(200);
    expect((await putProfile(app, owner.token, body, key)).body).toEqual(first.body);
    expect((await putProfile(app, owner.token, { ...body, banner: null }, key)).status).toBe(409);
    const tooLarge = Buffer.alloc(1048577); Buffer.from(png, 'base64').copy(tooLarge);
    const oversized = await putProfile(app, owner.token, { ...body, banner: { ...banner, data_base64: tooLarge.toString('base64') } });
    expect(oversized.status).toBe(413);
    expect(oversized.body).toMatchObject({ error: { code: 'SHOP_BANNER_TOO_LARGE' } });
    expect(dataOf(await getShop(app, owner.token)).banner).toEqual(banner);
    const detail = dataOf(await publicShop(app, owner.shopId));
    expect(detail.banner_url).toBe(`/v1/shops/${owner.shopId}/banner?v=3`);
    expect(detail).not.toHaveProperty('banner');
    expect(detail).not.toHaveProperty('logo_url');
    const url = `${app.running.baseUrl}/v1/shops/${owner.shopId}/banner`;
    const image = await fetch(url);
    expect(image.status).toBe(200);
    expect(image.headers.get('content-type')).toContain('image/png');
    expect(image.headers.get('cache-control')).toBe('no-store');
    expect(image.headers.get('x-content-type-options')).toBe('nosniff');
    expect(Buffer.from(await image.arrayBuffer())).toEqual(Buffer.from(png, 'base64'));
    expect((await putProfile(app, owner.token, profileBody(owner, { expected_version: 3 }))).status).toBe(200);
    expect(dataOf(await getShop(app, owner.token)).banner).toEqual(banner);
    expect((await putProfile(app, owner.token, profileBody(owner, { expected_version: 3, banner: null }))).status).toBe(409);
    expect((await putProfile(app, owner.token, profileBody(owner, { expected_version: 4, banner: { ...banner, content_type: 'image/jpeg' } }))).status).toBe(400);
    expect(dataOf(await getShop(app, owner.token)).banner).toEqual(banner);
    await app.pool.query("UPDATE app.shops SET status = 'DISABLED' WHERE shop_id = $1", [owner.shopId]);
    expect((await fetch(url)).status).toBe(404);
    await app.pool.query("UPDATE app.shops SET status = 'ACTIVE' WHERE shop_id = $1", [owner.shopId]);
    expect((await putProfile(app, owner.token, profileBody(owner, { expected_version: 4, banner: null }))).status).toBe(200);
    expect(dataOf(await getShop(app, owner.token)).banner).toBeUndefined();
    expect(dataOf(await publicShop(app, owner.shopId)).banner_url).toBeUndefined();
    expect((await fetch(url)).status).toBe(404);
  });

  it('accepts a largest logo and a largest banner in one request', async () => {
    const owner = await createShopOwner(app);
    await completeSetup(app, owner);
    const image = largestImage();
    expect((await putProfile(app, owner.token, profileBody(owner, { logo: image, banner: image }))).status).toBe(200);
    expect(dataOf(await getShop(app, owner.token)).banner).toEqual(image);
  });

  it('the column refuses an unsupported shape', async () => {
    const owner = await createShopOwner(app);
    await expect(app.pool.query(`UPDATE app.shops SET banner = '{"content_type":"image/svg+xml","data_base64":"AA=="}'::jsonb WHERE shop_id = $1`, [owner.shopId])).rejects.toMatchObject({ constraint: 'shops_banner_shape' });
  });
});
