import { randomUUID } from 'node:crypto';
import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from '@jest/globals';
import { MenuImageJanitor, orphanRetentionSeconds } from '../../apps/backend/src/merchants/menu/menu-image-janitor';
import { AuthApp, createServiceArea, dataOf, errorCode, startAuthApp } from './support/auth-fixtures';
import {
  createCategory,
  createItem,
  getMenu,
  itemAction,
  jpegBase64,
  pngBase64,
  publicShop,
  purgeCategories,
  updateItem,
  uploadImage,
} from './support/menu-fixtures';
import { loadIntegrationConfig } from './support/test-helpers';
import { completeSetup, createShopOwner, insertHours, ShopOwner } from './support/shop-management-fixtures';

describe('M02 — menu and public shop view', () => {
  let app: AuthApp;
  let active: string;
  let second: string;
  let inactive: string;

  beforeAll(async () => {
    app = await startAuthApp();
    active = await createCategory(app.pool, 'Ốc', 'ACTIVE', 1);
    second = await createCategory(app.pool, 'Hải sản', 'ACTIVE', 2);
    inactive = await createCategory(app.pool, 'Đồ uống', 'INACTIVE', 3);
  });

  afterAll(async () => {
    await app.close();
    const pool = new Pool({ connectionString: process.env.DATABASE_URL });
    try {
      await purgeCategories(pool);
    } finally {
      await pool.end();
    }
  });

  const dish = (categoryId: string, overrides: Record<string, unknown> = {}): Record<string, unknown> => ({
    name: 'Ốc hương hấp',
    price_vnd: 120000,
    category_id: categoryId,
    image_id: null,
    ...overrides,
  });

  const itemsOf = (response: Awaited<ReturnType<typeof getMenu>>): Record<string, unknown>[] => dataOf(response).items as Record<string, unknown>[];
  const itemOf = (response: Awaited<ReturnType<typeof getMenu>>): Record<string, unknown> => dataOf(response).item as Record<string, unknown>;

  async function owner(): Promise<ShopOwner> {
    return createShopOwner(app);
  }

  describe('the owner reads and writes dishes', () => {
    it('an empty menu lists the groups (inactive ones with their name) and the limits', async () => {
      const o = await owner();
      const response = await getMenu(app, o.token);
      expect(response.status).toBe(200);
      const data = dataOf(response);
      expect(data.items).toEqual([]);
      expect(data.visible_quota).toEqual({ used: 0, limit: null, expanded: false });
      expect(data.shop_id).toBe(o.shopId);
      const names = (data.categories as { name: string; status: string }[]).map((c) => `${c.name}:${c.status}`);
      expect(names).toEqual(expect.arrayContaining(['Ốc:ACTIVE', 'Hải sản:ACTIVE', 'Đồ uống:INACTIVE']));
      expect(data.limits).toEqual({ name_max_length: 120, price_max_vnd: 99999999, items_max: 300, image_max_bytes: 2097152 });
    });

    it('creates and shows dishes past the former limit with or without a MENU_EXPANDED grant', async () => {
      const o = await owner();
      for (let i = 0; i < 19; i++) {
        expect((await createItem(app, o.token, dish(active, { name: 'Ốc ' + i }))).status).toBe(201);
      }
      const [a, b] = await Promise.all([
        createItem(app, o.token, dish(active, { name: 'Ốc A' })),
        createItem(app, o.token, dish(active, { name: 'Ốc B' })),
      ]);
      expect([a.status, b.status]).toEqual([201, 201]);
      const id = String(itemOf(a).item_id);
      expect(itemOf(await itemAction(app, o.token, id, 'hide', 1))).toMatchObject({ status: 'HIDDEN', version: 2 });
      expect((await createItem(app, o.token, dish(active, { name: 'Ốc C' }))).status).toBe(201);
      const shown = await itemAction(app, o.token, id, 'show', 2);
      expect(shown.status).toBe(200);
      expect(itemOf(shown)).toMatchObject({ status: 'VISIBLE', version: 3 });
      expect(dataOf(await getMenu(app, o.token)).visible_quota).toEqual({ used: 22, limit: null, expanded: false });

      await app.pool.query(`INSERT INTO app.shop_entitlement_grants(grant_id,shop_id,entitlement,action,reason,actor_user_id,created_at) VALUES($1,$2,'MENU_EXPANDED','GRANT','Fixture grant',$3,clock_timestamp())`, [randomUUID(), o.shopId, o.userId]);
      expect(itemOf(await createItem(app, o.token, dish(active, { name: 'Ốc D' }))).status).toBe('VISIBLE');
      expect(dataOf(await getMenu(app, o.token)).visible_quota).toEqual({ used: 23, limit: null, expanded: false });

      await app.pool.query(`INSERT INTO app.shop_entitlement_grants(grant_id,shop_id,entitlement,action,reason,actor_user_id,created_at) VALUES($1,$2,'MENU_EXPANDED','REVOKE','Fixture revoke',$3,clock_timestamp())`, [randomUUID(), o.shopId, o.userId]);
      expect((await updateItem(app, o.token, id, { ...dish(active, { name: 'Chỉnh sửa vẫn được' }), expected_version: 3 })).status).toBe(200);
      expect((await createItem(app, o.token, dish(active))).status).toBe(201);
      const current = await getMenu(app, o.token);
      expect(itemsOf(current).filter((item) => item.status === 'VISIBLE')).toHaveLength(24);
      expect(dataOf(current).visible_quota).toEqual({ used: 24, limit: null, expanded: false });
    });

    it('still caps the total at 300 live dishes including hidden ones', async () => {
      const o = await owner();
      await app.pool.query(
        `INSERT INTO app.menu_items (item_id, shop_id, category_id, name, price_vnd, status, version, created_at, updated_at)
         SELECT gen_random_uuid(), $1, $2, 'Ốc ' || i, 50000, 'VISIBLE', 1, now(), now() FROM generate_series(1, 299) i`,
        [o.shopId, active],
      );
      const last = await createItem(app, o.token, dish(active));
      expect(last.status).toBe(201);
      expect((await itemAction(app, o.token, String(itemOf(last).item_id), 'hide', 1)).status).toBe(200);
      expect(errorCode(await createItem(app, o.token, dish(active)))).toBe('MENU_LIMIT_REACHED');
      expect(dataOf(await getMenu(app, o.token)).visible_quota).toEqual({ used: 299, limit: null, expanded: false });
    });

    it('creates a dish that is visible at version 1, and the same key replays the very same dish', async () => {
      const o = await owner();
      const key = randomUUID();
      const first = await createItem(app, o.token, dish(active), key);
      expect(first.status).toBe(201);
      const created = itemOf(first);
      expect(created).toMatchObject({ name: 'Ốc hương hấp', price_vnd: 120000, category_id: active, image_id: null, status: 'VISIBLE', version: 1 });
      const replay = await createItem(app, o.token, dish(active), key);
      expect(replay.status).toBe(201);
      expect(itemOf(replay).item_id).toBe(created.item_id);
      expect(itemsOf(await getMenu(app, o.token))).toHaveLength(1);
      const reused = await createItem(app, o.token, dish(active, { price_vnd: 130000 }), key);
      expect([reused.status, errorCode(reused)]).toEqual([409, 'IDEMPOTENCY_KEY_REUSED']);
      expect(itemsOf(await getMenu(app, o.token))).toHaveLength(1);
    });

    it('#207: round-trips 300 graphemes, preserves on legacy edit, clears explicitly and keeps shop isolation', async () => {
      const o = await owner();
      await completeSetup(app, o, { categoryId: active });
      const description = '👨‍👩‍👦'.repeat(298) + 'ắ\n';
      const created = itemOf(await createItem(app, o.token, dish(active, { description })));
      expect(created.description).toBe(description);
      const id = String(created.item_id);
      const edit = async (version: unknown, extra: Record<string, unknown>) => updateItem(app, o.token, id, { expected_version: version, ...dish(active, extra) });
      const legacy = itemOf(await edit(created.version, { name: 'Tên mới' }));
      expect(legacy.description).toBe(description);
      expect(itemsOf(await getMenu(app, o.token)).find((i) => i.item_id === id)?.description).toBe(description);
      const pub = dataOf(await publicShop(app, o.shopId));
      const publicItems = (pub.categories as { items: Record<string, unknown>[] }[]).flatMap((c) => c.items);
      expect(publicItems.find((i) => i.item_id === id)?.description).toBe(description);
      expect((await edit(legacy.version, { description: description + 'x' })).status).toBe(400);
      const other = await owner();
      expect((await updateItem(app, other.token, id, { expected_version: legacy.version, ...dish(active, { description: 'Không được sửa' }) })).status).toBe(404);
      const cleared = itemOf(await edit(legacy.version, { description: '' }));
      expect(cleared.description).toBeNull();
      expect(itemsOf(await getMenu(app, o.token)).find((i) => i.item_id === id)?.description).toBeNull();
    });

    it('trims the name, refuses a bad shape and any privileged extra field', async () => {
      const o = await owner();
      expect(itemOf(await createItem(app, o.token, dish(active, { name: '  Ngao hấp  ' }))).name).toBe('Ngao hấp');
      const bad: Record<string, unknown>[] = [
        dish(active, { name: '   ' }),
        dish(active, { name: 'x'.repeat(121) }),
        dish(active, { price_vnd: 0 }),
        dish(active, { price_vnd: 120000.5 }),
        dish(active, { price_vnd: 100000000 }),
        dish(active, { price_vnd: '120000' }),
        dish('not-a-uuid'),
        { ...dish(active), shop_id: o.shopId },
        { ...dish(active), status: 'HIDDEN' },
      ];
      for (const body of bad) {
        const response = await createItem(app, o.token, body);
        expect(response.status).toBe(400);
      }
      const missing = await createItem(app, o.token, { name: 'A', price_vnd: 1, category_id: active });
      expect(missing.status).toBe(400);
      expect(itemsOf(await getMenu(app, o.token))).toHaveLength(1);
    });

    it('needs the SHOP context, and a key', async () => {
      const o = await owner();
      expect((await createItem(app, undefined, dish(active))).status).toBe(401);
      const noKey = await createItem(app, o.token, dish(active), null);
      expect([noKey.status, errorCode(noKey)]).toEqual([400, 'IDEMPOTENCY_KEY_REQUIRED']);
    });

    it('an unknown or inactive group cannot be chosen for a new dish', async () => {
      const o = await owner();
      for (const categoryId of [inactive, randomUUID()]) {
        const response = await createItem(app, o.token, dish(categoryId));
        expect([response.status, errorCode(response)]).toEqual([400, 'MENU_CATEGORY_NOT_AVAILABLE']);
      }
      expect(itemsOf(await getMenu(app, o.token))).toHaveLength(0);
    });

    it('edits at the exact version; a stale version changes nothing; the group may stay inactive but cannot be switched to one', async () => {
      const o = await owner();
      const created = itemOf(await createItem(app, o.token, dish(active)));
      const id = String(created.item_id);
      const ok = await updateItem(app, o.token, id, { ...dish(second, { name: 'Ngao hấp', price_vnd: 60000 }), expected_version: 1 });
      expect(ok.status).toBe(200);
      expect(itemOf(ok)).toMatchObject({ name: 'Ngao hấp', price_vnd: 60000, category_id: second, version: 2 });

      const stale = await updateItem(app, o.token, id, { ...dish(second, { name: 'Muộn' }), expected_version: 1 });
      expect([stale.status, errorCode(stale)]).toEqual([409, 'VERSION_CONFLICT']);
      expect(itemsOf(await getMenu(app, o.token))[0]).toMatchObject({ name: 'Ngao hấp', version: 2 });

      const toInactive = await updateItem(app, o.token, id, { ...dish(inactive), expected_version: 2 });
      expect([toInactive.status, errorCode(toInactive)]).toEqual([400, 'MENU_CATEGORY_NOT_AVAILABLE']);

      await app.pool.query(`UPDATE app.menu_categories SET status = 'INACTIVE', updated_at = clock_timestamp() WHERE category_id = $1::uuid`, [second]);
      try {
        const keep = await updateItem(app, o.token, id, { ...dish(second, { price_vnd: 65000 }), expected_version: 2 });
        expect(keep.status).toBe(200);
        expect(itemOf(keep)).toMatchObject({ category_id: second, price_vnd: 65000, version: 3 });
      } finally {
        await app.pool.query(`UPDATE app.menu_categories SET status = 'ACTIVE', updated_at = clock_timestamp() WHERE category_id = $1::uuid`, [second]);
      }
    });

    it('hide, show and delete move the dish through its states; delete is soft and final', async () => {
      const o = await owner();
      const id = String(itemOf(await createItem(app, o.token, dish(active))).item_id);
      const hidden = await itemAction(app, o.token, id, 'hide', 1);
      expect(itemOf(hidden)).toMatchObject({ status: 'HIDDEN', version: 2 });
      expect(itemsOf(await getMenu(app, o.token))[0]).toMatchObject({ status: 'HIDDEN' });
      const shown = await itemAction(app, o.token, id, 'show', 2);
      expect(itemOf(shown)).toMatchObject({ status: 'VISIBLE', version: 3 });
      const stale = await itemAction(app, o.token, id, 'hide', 2);
      expect([stale.status, errorCode(stale)]).toEqual([409, 'VERSION_CONFLICT']);
      const gone = await itemAction(app, o.token, id, 'delete', 3);
      expect(gone.status).toBe(200);
      expect(itemsOf(await getMenu(app, o.token))).toHaveLength(0);
      const row = await app.pool.query(`SELECT status, deleted_at FROM app.menu_items WHERE item_id = $1::uuid`, [id]);
      expect(row.rows[0]).toMatchObject({ status: 'DELETED' });
      expect(row.rows[0].deleted_at).not.toBeNull();
      for (const response of [
        await itemAction(app, o.token, id, 'show', 4),
        await itemAction(app, o.token, id, 'delete', 4),
        await updateItem(app, o.token, id, { ...dish(active), expected_version: 4 }),
      ]) {
        expect([response.status, errorCode(response)]).toEqual([404, 'MENU_ITEM_NOT_FOUND']);
      }
    });

    it('a replayed hide returns the stored answer and does not advance the version twice', async () => {
      const o = await owner();
      const id = String(itemOf(await createItem(app, o.token, dish(active))).item_id);
      const key = randomUUID();
      const a = await itemAction(app, o.token, id, 'hide', 1, key);
      const b = await itemAction(app, o.token, id, 'hide', 1, key);
      expect([a.status, b.status]).toEqual([200, 200]);
      expect(itemOf(b)).toEqual(itemOf(a));
      expect(itemsOf(await getMenu(app, o.token))[0]).toMatchObject({ version: 2 });
    });

    it('a dish of another shop is never reachable, and a malformed id names nothing', async () => {
      const a = await owner();
      const b = await owner();
      const id = String(itemOf(await createItem(app, a.token, dish(active))).item_id);
      for (const response of [
        await itemAction(app, b.token, id, 'hide', 1),
        await itemAction(app, b.token, id, 'delete', 1),
        await updateItem(app, b.token, id, { ...dish(active), expected_version: 1 }),
        await itemAction(app, b.token, 'not-a-uuid', 'hide', 1),
      ]) {
        expect([response.status, errorCode(response)]).toEqual([404, 'MENU_ITEM_NOT_FOUND']);
      }
      expect(itemsOf(await getMenu(app, b.token))).toEqual([]);
      expect(itemsOf(await getMenu(app, a.token))[0]).toMatchObject({ status: 'VISIBLE', version: 1 });
    });

    it('a DISABLED shop can read its menu but nothing can be written; an INCOMPLETE one cannot write either', async () => {
      const o = await owner();
      const id = String(itemOf(await createItem(app, o.token, dish(active))).item_id);
      await app.pool.query(`UPDATE app.shops SET status = 'DISABLED', updated_at = clock_timestamp() WHERE shop_id = $1::uuid`, [o.shopId]);
      expect(itemsOf(await getMenu(app, o.token))).toHaveLength(1);
      for (const response of [
        await createItem(app, o.token, dish(active)),
        await updateItem(app, o.token, id, { ...dish(active), expected_version: 1 }),
        await itemAction(app, o.token, id, 'hide', 1),
        await uploadImage(app, o.token, { content_type: 'image/jpeg', data_base64: jpegBase64() }),
      ]) {
        expect([response.status, errorCode(response)]).toEqual([403, 'SHOP_DISABLED']);
      }
      await app.pool.query(`UPDATE app.shops SET status = 'INCOMPLETE', updated_at = clock_timestamp() WHERE shop_id = $1::uuid`, [o.shopId]);
      const incomplete = await createItem(app, o.token, dish(active));
      expect([incomplete.status, errorCode(incomplete)]).toEqual([409, 'SHOP_PROFILE_INCOMPLETE']);
    });

    it('writes one audit row and one outbox event per committed change and none for a replay', async () => {
      const o = await owner();
      const key = randomUUID();
      const created = await createItem(app, o.token, dish(active), key);
      const id = String(itemOf(created).item_id);
      await createItem(app, o.token, dish(active), key);
      const audits = await app.pool.query(`SELECT count(*)::int AS n FROM app.audit_logs WHERE resource_type = 'menu_item' AND resource_id = $1`, [id]);
      const events = await app.pool.query(`SELECT count(*)::int AS n FROM app.outbox_events WHERE resource_type = 'menu_item' AND resource_id = $1`, [id]);
      expect([audits.rows[0].n, events.rows[0].n]).toEqual([1, 1]);
    });
  });

  describe('OD-2 — picture upload idempotency and the orphan janitor', () => {
    const count = async (shopId: string): Promise<number> =>
      Number((await app.pool.query<{ n: string }>('SELECT count(*)::text AS n FROM app.menu_images WHERE shop_id = $1::uuid', [shopId])).rows[0]?.n);
    const body = (extra = 8) => ({ content_type: 'image/jpeg', data_base64: jpegBase64(extra) });

    it('a retry with the same key and bytes returns the first picture and stores nothing more; other bytes under the key are refused; a new key stores a new picture; no key is 400', async () => {
      const o = await owner();
      const key = randomUUID();
      const first = await uploadImage(app, o.token, body(), key);
      expect(first.status).toBe(201);
      const retry = await uploadImage(app, o.token, body(), key);
      expect([retry.status, dataOf(retry)]).toEqual([201, dataOf(first)]);
      expect(await count(o.shopId)).toBe(1);

      const other = await uploadImage(app, o.token, body(16), key);
      expect([other.status, errorCode(other)]).toEqual([409, 'IDEMPOTENCY_KEY_REUSED']);
      expect(await count(o.shopId)).toBe(1);

      const fresh = await uploadImage(app, o.token, body(), randomUUID());
      expect(fresh.status).toBe(201);
      expect(dataOf(fresh).image_id).not.toBe(dataOf(first).image_id);
      expect(await count(o.shopId)).toBe(2);

      const missing = await uploadImage(app, o.token, body(), null);
      expect([missing.status, errorCode(missing)]).toEqual([400, 'IDEMPOTENCY_KEY_REQUIRED']);
      expect(await count(o.shopId)).toBe(2);
    });

    it('two concurrent uploads with one key store one picture', async () => {
      const o = await owner();
      const key = randomUUID();
      const [a, b] = await Promise.all([uploadImage(app, o.token, body(), key), uploadImage(app, o.token, body(), key)]);
      expect([a.status, b.status]).toEqual([201, 201]);
      expect(dataOf(a)).toEqual(dataOf(b));
      expect(await count(o.shopId)).toBe(1);
    });

    it('the janitor removes an unattached picture older than 24 h and keeps a fresh one and every picture a dish uses', async () => {
      const o = await owner();
      const stale = String(dataOf(await uploadImage(app, o.token, body(20))).image_id);
      const fresh = String(dataOf(await uploadImage(app, o.token, body(21))).image_id);
      const used = String(dataOf(await uploadImage(app, o.token, body(22))).image_id);
      expect((await createItem(app, o.token, dish(active, { image_id: used }))).status).toBe(201);
      await app.pool.query("UPDATE app.menu_images SET created_at = now() - interval '25 hours' WHERE image_id = ANY($1::uuid[])", [[stale, used]]);
      const alive = async (id: string): Promise<boolean> => (await app.pool.query('SELECT 1 FROM app.menu_images WHERE image_id = $1::uuid', [id])).rowCount === 1;

      const janitor = app.running.app.get(MenuImageJanitor);
      expect((await janitor.runOnce()).count).toBeGreaterThanOrEqual(1);
      expect([await alive(stale), await alive(fresh), await alive(used)]).toEqual([false, true, true]);
      expect((await janitor.runOnce()).count).toBe(0);
      expect(await count(o.shopId)).toBe(2);
    });
  });

  describe('OD-2 review — the janitor keeps a picture while its upload can still be replayed', () => {
    it('orphanRetentionSeconds is never below 24 h nor below the replay TTL', () => {
      expect(orphanRetentionSeconds(900)).toBe(24 * 3600);
      expect(orphanRetentionSeconds(7 * 24 * 3600)).toBeGreaterThanOrEqual(7 * 24 * 3600);
      for (const ttl of [1, 900, 86_400, 300_000, 604_800]) {
        expect(orphanRetentionSeconds(ttl)).toBeGreaterThanOrEqual(Math.max(24 * 3600, ttl));
      }
    });

    it('with a 7-day replay TTL, a 3-day-old unattached picture is kept and its retry still returns it; past the window it goes', async () => {
      const long = await startAuthApp({}, { configOverride: { idempotency: { ...loadIntegrationConfig().idempotency, replayTtlSeconds: 604_800, dedupeTtlSeconds: 604_800 } } });
      try {
        const o = await createShopOwner(long);
        const key = randomUUID();
        const first = await uploadImage(long, o.token, { content_type: 'image/jpeg', data_base64: jpegBase64(30) }, key);
        expect(first.status).toBe(201);
        const imageId = String(dataOf(first).image_id);
        await long.pool.query("UPDATE app.menu_images SET created_at = now() - interval '3 days' WHERE image_id = $1::uuid", [imageId]);
        const janitor = long.running.app.get(MenuImageJanitor);
        await janitor.runOnce();
        expect((await long.pool.query('SELECT 1 FROM app.menu_images WHERE image_id = $1::uuid', [imageId])).rowCount).toBe(1);
        const retry = await uploadImage(long, o.token, { content_type: 'image/jpeg', data_base64: jpegBase64(30) }, key);
        expect([retry.status, dataOf(retry)]).toEqual([201, dataOf(first)]);
        await long.pool.query("UPDATE app.menu_images SET created_at = now() - interval '8 days' WHERE image_id = $1::uuid", [imageId]);
        await janitor.runOnce();
        expect((await long.pool.query('SELECT 1 FROM app.menu_images WHERE image_id = $1::uuid', [imageId])).rowCount).toBe(0);
      } finally {
        await long.close();
      }
    });
  });

  describe('pictures', () => {
    it('stores a valid picture, serves it publicly by its id with its own type, and a dish may point at it', async () => {
      const o = await owner();
      const upload = await uploadImage(app, o.token, { content_type: 'image/jpeg', data_base64: jpegBase64() });
      expect(upload.status).toBe(201);
      const imageId = String(dataOf(upload).image_id);
      const response = await fetch(`${app.running.baseUrl}/v1/menu-images/${imageId}`);
      expect(response.status).toBe(200);
      expect(response.headers.get('content-type')).toBe('image/jpeg');
      expect(response.headers.get('cache-control')).toContain('immutable');
      expect(Buffer.from(await response.arrayBuffer()).subarray(0, 3)).toEqual(Buffer.from([0xff, 0xd8, 0xff]));
      const created = await createItem(app, o.token, dish(active, { image_id: imageId }));
      expect(itemOf(created).image_id).toBe(imageId);
      const dropped = await updateItem(app, o.token, String(itemOf(created).item_id), { ...dish(active), expected_version: 1 });
      expect(itemOf(dropped).image_id).toBeNull();
      expect((await fetch(`${app.running.baseUrl}/v1/menu-images/${imageId}`)).status).toBe(200);
    });

    it('refuses a picture whose bytes are not the declared format, a wrong type, bad base64 and an oversized one', async () => {
      const o = await owner();
      const cases: Record<string, unknown>[] = [
        { content_type: 'image/png', data_base64: jpegBase64() },
        { content_type: 'image/gif', data_base64: jpegBase64() },
        { content_type: 'image/jpeg', data_base64: Buffer.from('<svg/>').toString('base64') },
        { content_type: 'image/jpeg', data_base64: 'not base64!' },
        { content_type: 'image/jpeg', data_base64: '' },
        { content_type: 'image/jpeg', data_base64: jpegBase64(2_097_152) },
      ];
      for (const body of cases) {
        const response = await uploadImage(app, o.token, body);
        expect([response.status, errorCode(response)]).toEqual([400, 'INVALID_MENU_IMAGE']);
      }
      const extra = await uploadImage(app, o.token, { content_type: 'image/png', data_base64: pngBase64(), shop_id: o.shopId });
      expect(extra.status).toBe(400);
      const count = await app.pool.query(`SELECT count(*)::int AS n FROM app.menu_images WHERE shop_id = $1::uuid`, [o.shopId]);
      expect(count.rows[0].n).toBe(0);
    });

    it('accepts a picture up to the limit (a body larger than the default JSON limit)', async () => {
      const o = await owner();
      const response = await uploadImage(app, o.token, { content_type: 'image/jpeg', data_base64: jpegBase64(2_097_152 - 4) });
      expect(response.status).toBe(201);
      expect(dataOf(response).byte_size).toBe(2_097_152);
    });

    it("a dish cannot point at another shop's picture or a picture that does not exist", async () => {
      const a = await owner();
      const b = await owner();
      const foreign = String(dataOf(await uploadImage(app, a.token, { content_type: 'image/png', data_base64: pngBase64() })).image_id);
      for (const imageId of [foreign, randomUUID()]) {
        const response = await createItem(app, b.token, dish(active, { image_id: imageId }));
        expect([response.status, errorCode(response)]).toEqual([400, 'INVALID_MENU_IMAGE']);
      }
    });

    it('answers 404 for an unknown or malformed picture id', async () => {
      for (const id of [randomUUID(), 'nope']) {
        const response = await fetch(`${app.running.baseUrl}/v1/menu-images/${id}`);
        expect(response.status).toBe(404);
      }
    });
  });

  describe('the public view of a shop (customers, no session)', () => {
    async function setUpOwner(dishName = 'Món nền', group = active): Promise<ShopOwner> {
      const o = await owner();
      await completeSetup(app, o, { categoryId: group, dishName });
      return o;
    }

    it('shows a set-up shop with its menu and its public contact, and no private field leaks', async () => {
      const o = await setUpOwner('Ốc hương hấp');
      await createItem(app, o.token, dish(second, { name: 'Mực nướng', price_vnd: 150000 }));
      await app.pool.query(`UPDATE app.shops SET zalo = '0912345678', facebook = 'https://www.facebook.com/quan.oc.11' WHERE shop_id = $1::uuid`, [o.shopId]);
      const response = await publicShop(app, o.shopId);
      expect(response.status).toBe(200);
      const data = dataOf(response);
      expect(Object.keys(data).sort()).toEqual(['address_text', 'availability', 'categories', 'contact', 'hours', 'name', 'next_refresh_ms', 'shop_id', 'timezone'].sort());
      expect(data).toMatchObject({ shop_id: o.shopId, name: 'Fixture shop', address_text: 'Fixture address', timezone: 'Asia/Ho_Chi_Minh' });
      expect((data.availability as Record<string, unknown>).reason).toBe('ONLINE');
      expect(data.contact).toEqual({ phone: '+84900000001', zalo_url: 'https://zalo.me/0912345678', messenger_url: 'https://m.me/quan.oc.11', facebook_url: 'https://www.facebook.com/quan.oc.11' });
      const categories = data.categories as { name: string; items: { name: string; price_vnd: number }[] }[];
      expect(categories.map((c) => c.name)).toEqual(['Ốc', 'Hải sản']);
      expect(categories[1]?.items).toEqual([expect.objectContaining({ name: 'Mực nướng', price_vnd: 150000 })]);
      expect(response.text).not.toMatch(/user_id|accepting|pickup_|owner|password|token/i);
      expect(response.headers.get('cache-control')).toBe('no-store');
    });

    it('hides a malformed, hostile or foreign Zalo / Facebook value instead of passing it on', async () => {
      const o = await setUpOwner();
      const cases: [string | null, string | null][] = [
        ['javascript:alert(1)', 'intent://scan/#Intent;scheme=zxing;end'],
        ['https://evil.example/zalo.me/0912345678', 'https://evil.example/facebook.com/quan.oc.11'],
        ['12345', 'Quán ốc 11'],
        [null, null],
      ];
      for (const [zalo, facebook] of cases) {
        await app.pool.query('UPDATE app.shops SET zalo = $2, facebook = $3 WHERE shop_id = $1::uuid', [o.shopId, zalo, facebook]);
        const contact = dataOf(await publicShop(app, o.shopId)).contact as Record<string, unknown>;
        expect([zalo, facebook, contact.zalo_url, contact.messenger_url, contact.facebook_url]).toEqual([zalo, facebook, null, null, null]);
        expect(contact.phone).toBe('+84900000001');
      }
    });

    it('issue #190: an ACTIVE shop that has no schedule is NOT public: no menu, no contact, the same UNAVAILABLE as a locked shop', async () => {
      const o = await setUpOwner();
      await app.pool.query('DELETE FROM app.shop_business_hours WHERE shop_id = $1::uuid', [o.shopId]);
      const response = await publicShop(app, o.shopId);
      expect([response.status, errorCode(response)]).toEqual([403, 'SHOP_UNAVAILABLE']);
      expect(response.text).not.toMatch(/NO_BUSINESS_HOURS|Fixture|contact|categories/);
    });

    it.each([
      ['a (0, 0) pickup placeholder', `UPDATE app.shops SET pickup_lat = 0, pickup_lng = 0 WHERE shop_id = $1::uuid`],
      ['no dish on sale (hidden)', `UPDATE app.menu_items SET status = 'HIDDEN', version = version + 1 WHERE shop_id = $1::uuid`],
      ['the owner account locked', `UPDATE app.users SET status = 'DISABLED' WHERE user_id = (SELECT user_id FROM app.shop_members WHERE shop_id = $1::uuid AND member_role = 'OWNER')`],
    ])('issue #190: a shop with %s is not public', async (label, sql) => {
      const o = await setUpOwner();
      expect((await publicShop(app, o.shopId)).status).toBe(200);
      await app.pool.query(sql, [o.shopId]);
      const response = await publicShop(app, o.shopId);
      expect([label, response.status, errorCode(response)]).toEqual([label, 403, 'SHOP_UNAVAILABLE']);
    });

    it('keeps an ACTIVE shop public when its only sellable dish has no picture', async () => {
      const o = await setUpOwner();
      await app.pool.query('UPDATE app.menu_items SET image_id = NULL WHERE shop_id = $1::uuid', [o.shopId]);
      expect((await publicShop(app, o.shopId)).status).toBe(200);
      const progress = dataOf(await app.call('GET', '/onboarding/shop/setup', { bearer: o.token }));
      expect(progress).toMatchObject({ state: 'ACTIVATED', completed_steps: 4, missing: [], public: true });
    });

    it('a closed shop that IS set up stays visible with its menu and contact (only a new order is refused)', async () => {
      const o = await setUpOwner();
      await app.pool.query('DELETE FROM app.shop_business_hours WHERE shop_id = $1::uuid', [o.shopId]);
      const now = new Date();
      const vnMinute = (now.getUTCHours() * 60 + now.getUTCMinutes() + 7 * 60) % 1440;
      const start = vnMinute >= 230 && vnMinute <= 250 ? 960 : 240;
      await insertHours(app.pool, o.shopId, [1, 2, 3, 4, 5, 6, 7].map((weekday) => ({ weekday, start_minute: start, end_minute: start + 1, end_day_offset: 0 })));
      const closed = dataOf(await publicShop(app, o.shopId));
      expect((closed.availability as Record<string, unknown>).reason).toBe('OUTSIDE_BUSINESS_HOURS');
      expect((closed.availability as Record<string, unknown>).online).toBe(false);
      expect(closed.contact).toMatchObject({ phone: '+84900000001' });
      expect((closed.categories as unknown[]).length).toBe(1);
    });

    it('a hidden or deleted dish is gone for customers and a hidden-only group disappears; showing it brings it back', async () => {
      const o = await setUpOwner();
      const id = String(itemOf(await createItem(app, o.token, dish(second))).item_id);
      expect((dataOf(await publicShop(app, o.shopId)).categories as unknown[]).length).toBe(2);
      await itemAction(app, o.token, id, 'hide', 1);
      expect((dataOf(await publicShop(app, o.shopId)).categories as unknown[]).length).toBe(1);
      await itemAction(app, o.token, id, 'show', 2);
      expect((dataOf(await publicShop(app, o.shopId)).categories as unknown[]).length).toBe(2);
      await itemAction(app, o.token, id, 'delete', 3);
      expect((dataOf(await publicShop(app, o.shopId)).categories as unknown[]).length).toBe(1);
    });

    it('a dish whose group was switched off stays visible (the link is kept, it is not a reason to hide it)', async () => {
      const o = await setUpOwner();
      const gone = await createCategory(app.pool, 'Tạm ngưng', 'ACTIVE', 9);
      await createItem(app, o.token, dish(gone, { name: 'Món nhóm cũ' }));
      await app.pool.query(`UPDATE app.menu_categories SET status = 'INACTIVE', updated_at = clock_timestamp() WHERE category_id = $1::uuid`, [gone]);
      const categories = dataOf(await publicShop(app, o.shopId)).categories as { name: string; items: unknown[] }[];
      expect(categories.map((c) => c.name)).toEqual(['Ốc', 'Tạm ngưng']);
      const menu = dataOf(await getMenu(app, o.token)).categories as { name: string; status: string }[];
      expect(menu).toEqual(expect.arrayContaining([expect.objectContaining({ name: 'Tạm ngưng', status: 'INACTIVE' })]));
    });

    it('reports the schedule: ONLINE inside an interval, OUTSIDE outside it, the hours as saved', async () => {
      const o = await setUpOwner();
      const open = dataOf(await publicShop(app, o.shopId));
      expect((open.availability as Record<string, unknown>).reason).toBe('ONLINE');
      expect(open.hours as unknown[]).toHaveLength(7);
      await app.pool.query('DELETE FROM app.shop_business_hours WHERE shop_id = $1::uuid', [o.shopId]);
      const now = new Date();
      const vnMinute = (now.getUTCHours() * 60 + now.getUTCMinutes() + 7 * 60) % 1440;
      const start = vnMinute >= 230 && vnMinute <= 250 ? 960 : 240;
      await insertHours(app.pool, o.shopId, [1, 2, 3, 4, 5, 6, 7].map((weekday) => ({ weekday, start_minute: start, end_minute: start + 1, end_day_offset: 0 })));
      const closed = dataOf(await publicShop(app, o.shopId));
      expect((closed.availability as Record<string, unknown>).reason).toBe('OUTSIDE_BUSINESS_HOURS');
      expect((closed.categories as unknown[]).length).toBe(1);
    });

    it('answers NOT_FOUND for an unknown or malformed id and UNAVAILABLE (never the reason) for a shop that is not shown', async () => {
      for (const id of [randomUUID(), 'nope']) {
        const response = await publicShop(app, id);
        expect([response.status, errorCode(response)]).toEqual([404, 'SHOP_NOT_FOUND']);
      }
      const o = await setUpOwner();
      const closedArea = await createServiceArea(app.pool, 'INACTIVE');
      const cases: [string, string, unknown[]][] = [
        ['DISABLED', `UPDATE app.shops SET status = 'DISABLED', updated_at = clock_timestamp() WHERE shop_id = $1::uuid`, [o.shopId]],
        ['INCOMPLETE', `UPDATE app.shops SET status = 'INCOMPLETE', updated_at = clock_timestamp() WHERE shop_id = $1::uuid`, [o.shopId]],
        ['AREA', `UPDATE app.shops SET status = 'ACTIVE', service_area_id = $2::uuid, updated_at = clock_timestamp() WHERE shop_id = $1::uuid`, [o.shopId, closedArea]],
      ];
      for (const [, sql, values] of cases) {
        await app.pool.query(sql, values);
        const response = await publicShop(app, o.shopId);
        expect([response.status, errorCode(response)]).toEqual([403, 'SHOP_UNAVAILABLE']);
        expect(response.text).not.toMatch(/DISABLED|INCOMPLETE|INACTIVE|SERVICE_AREA/);
      }
    });
  });
});
