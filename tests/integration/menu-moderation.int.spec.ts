import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from '@jest/globals';
import { foldTerm } from '../../apps/backend/src/merchants/menu/menu-moderation-policy';
import { MenuImageJanitor } from '../../apps/backend/src/merchants/menu/menu-image-janitor';
import { AdminApp, adminData, AdminResponse, count, sessionCookies } from './support/admin-fixtures';
import { startAdminApp } from './support/admin-fixtures';
import { AuthApp, createServiceArea, dataOf, startAuthApp } from './support/auth-fixtures';
import { createCategory, createItem, discoveryDishes, itemAction, jpegBase64, publicShop, updateItem, uploadImage } from './support/menu-fixtures';
import { systemSession, SystemSession } from './support/provisioning-fixtures';
import { completeSetup, createShopOwner, ShopOwner } from './support/shop-management-fixtures';

const BASE = '/v1/admin';

describe('kiểm duyệt món trước khi hiển thị', () => {
  let owners: AuthApp;
  let admin: AdminApp;
  let system: SystemSession;
  let category: string;
  let owner: ShopOwner;

  const dish = (name: string, extra: Record<string, unknown> = {}): Record<string, unknown> => ({ name, price_vnd: 50000, category_id: category, image_id: null, ...extra });

  const adminPost = async (path: string, body: unknown, key: string | null = randomUUID()): Promise<AdminResponse> => {
    await admin.clearLimits();
    return admin.call('POST', path, {
      basePath: BASE,
      body,
      cookies: sessionCookies(system.login),
      csrf: system.login.csrf,
      ...(key === null ? {} : { headers: { 'idempotency-key': key } }),
    });
  };

  async function setSwitch(on: boolean): Promise<void> {
    await owners.pool.query(
      `INSERT INTO app.system_settings (setting_key, bool_value, version, updated_by, updated_at)
       VALUES ('menu_moderation_enabled', $1, 1, $2::uuid, clock_timestamp())
       ON CONFLICT (setting_key) DO UPDATE SET bool_value = EXCLUDED.bool_value, version = app.system_settings.version + 1, updated_at = clock_timestamp()`,
      [on, system.account.userId],
    );
  }

  async function publicNames(shopId: string): Promise<string[]> {
    const categories = (dataOf(await publicShop(owners, shopId)).categories ?? []) as { items: { name: string }[] }[];
    return categories.flatMap((entry) => entry.items.map((item) => item.name));
  }

  const created = async (name: string, extra: Record<string, unknown> = {}): Promise<Record<string, unknown>> => {
    const response = await createItem(owners, owner.token, dish(name, extra));
    expect(response.status).toBe(201);
    return dataOf(response).item as Record<string, unknown>;
  };

  const revisions = async (itemId: string): Promise<Record<string, unknown>[]> =>
    (await owners.pool.query('SELECT * FROM app.menu_item_revisions WHERE item_id = $1::uuid ORDER BY revision_no', [itemId])).rows as Record<string, unknown>[];

  const addTerm = async (kind: 'BANNED' | 'WATCH', term: string): Promise<void> => {
    await owners.pool.query(
      `INSERT INTO app.menu_moderation_terms (term_id, kind, term, folded_term, created_by, created_at) VALUES ($1::uuid, $2, $3, $5, $4::uuid, clock_timestamp())`,
      [randomUUID(), kind, term, system.account.userId, foldTerm(term)],
    );
  };

  beforeAll(async () => {
    owners = await startAuthApp();
    admin = await startAdminApp({ activationDisabledTest: true });
    system = await systemSession(admin);
    category = await createCategory(owners.pool, 'Ốc kiểm duyệt', 'ACTIVE', 1);
    owner = await createShopOwner(owners);
    await completeSetup(owners, owner, { categoryId: category });
    await owners.pool.query('DELETE FROM app.menu_moderation_terms');
  }, 300_000);

  afterAll(async () => {
    await owners?.pool.query(`DELETE FROM app.system_setting_changes WHERE setting_key = 'menu_moderation_enabled'`);
    await owners?.pool.query(`DELETE FROM app.system_settings WHERE setting_key = 'menu_moderation_enabled'`);
    await owners?.pool.query('DELETE FROM app.menu_moderation_terms');
    await Promise.all([owners?.close(), admin?.close()]);
  });

  it('công tắc TẮT (mặc định): món hiện ngay, kể cả tên trùng từ cấm, không ghi lịch sử duyệt', async () => {
    await addTerm('BANNED', 'cần sa');
    const item = await created('Cần sa chiên');
    expect(item).toMatchObject({ status: 'VISIBLE', moderation_state: 'APPROVED', moderation_reason: null });
    expect(await publicNames(owner.shopId)).toContain('Cần sa chiên');
    expect(await revisions(String(item.item_id))).toEqual([]);
    await owners.pool.query('DELETE FROM app.menu_moderation_terms');
  });

  it('bật công tắc qua Web Admin có audit; từ cấm và danh sách cần xem rỗng thì món sạch tự duyệt, lịch sử do hệ thống', async () => {
    const response = await adminPost('/system-settings/menu-moderation', { expected_version: 0, menu_moderation_enabled: true, reason: 'Bật kiểm duyệt' });
    expect(response.status).toBe(200);
    expect(adminData(response).menu_moderation_enabled).toBe(true);
    expect(await count(owners.pool, `SELECT 1 FROM app.system_setting_changes WHERE setting_key = 'menu_moderation_enabled'`)).toBe(1);

    const item = await created('Ốc hương hấp');
    expect(item).toMatchObject({ status: 'VISIBLE', moderation_state: 'APPROVED' });
    expect(await publicNames(owner.shopId)).toContain('Ốc hương hấp');
    const history = await revisions(String(item.item_id));
    expect(history).toHaveLength(1);
    expect(history[0]).toMatchObject({ review_state: 'APPROVED', reviewer_type: 'SYSTEM', reviewer_id: null });
    expect(history[0]?.reviewed_at).not.toBeNull();
  });

  it('trùng từ cấm: tự REJECTED kèm lý do, không hiện công khai', async () => {
    await addTerm('BANNED', 'Cần Sa');
    const item = await created('CAN SA nướng');
    expect(item).toMatchObject({ status: 'HIDDEN', moderation_state: 'REJECTED', moderation_reason: 'Chứa từ cấm: Cần Sa' });
    expect(await publicNames(owner.shopId)).not.toContain('CAN SA nướng');
    expect(await revisions(String(item.item_id))).toEqual([expect.objectContaining({ review_state: 'REJECTED', reviewer_type: 'SYSTEM' })]);
  });

  it('quán từng có món bị từ chối thì món sạch mới vào Chờ duyệt, ghi hàng đợi Discord một lần và không hiện', async () => {
    const item = await created('Bún ốc');
    expect(item).toMatchObject({ status: 'HIDDEN', moderation_state: 'PENDING_REVIEW' });
    expect(await publicNames(owner.shopId)).not.toContain('Bún ốc');
    const [revision] = await revisions(String(item.item_id));
    const notices = await owners.pool.query(`SELECT content FROM app.ops_notifications WHERE dedupe_key = $1 AND kind = 'MENU_REVIEW'`, [`menu-review:${String(revision?.revision_id)}`]);
    expect(notices.rowCount).toBe(1);
    const detail = JSON.stringify(notices.rows[0]);
    expect(detail).toContain('Bún ốc');
    expect(detail).toContain('Quán có món từng bị từ chối');
  });

  it('chạy lại cùng yêu cầu (cùng khoá) không tạo thêm lịch sử hay thông báo Discord', async () => {
    const key = randomUUID();
    const body = dish('Ốc len xào');
    const first = await createItem(owners, owner.token, body, key);
    const again = await createItem(owners, owner.token, body, key);
    expect([first.status, again.status]).toEqual([201, 201]);
    const itemId = String((dataOf(first).item as Record<string, unknown>).item_id);
    expect(dataOf(again).item).toEqual(dataOf(first).item);
    expect(await revisions(itemId)).toHaveLength(1);
    const [revision] = await revisions(itemId);
    expect(await count(owners.pool, `SELECT 1 FROM app.ops_notifications WHERE kind = 'MENU_REVIEW' AND dedupe_key = $1`, [`menu-review:${String(revision?.revision_id)}`])).toBe(1);
  });

  it('sửa tên món đang hiện thành tên nghi ngờ: bản cũ vẫn hiện, bản mới chờ; chỉ sửa giá thì không cần duyệt', async () => {
    await addTerm('WATCH', 'rượu');
    const clean = await createShopOwner(owners);
    await completeSetup(owners, clean, { categoryId: category });
    const first = await createItem(owners, clean.token, dish('Ốc luộc'));
    expect(first.status).toBe(201);
    const item = dataOf(first).item as Record<string, unknown>;
    const itemId = String(item.item_id);
    expect(item).toMatchObject({ status: 'VISIBLE' });

    const priced = await updateItem(owners, clean.token, itemId, { ...dish('Ốc luộc'), price_vnd: 77000, expected_version: Number(item.version) });
    expect(priced.status).toBe(200);
    expect(dataOf(priced).item).toMatchObject({ price_vnd: 77000, status: 'VISIBLE', moderation_state: 'APPROVED' });
    expect(await revisions(itemId)).toHaveLength(1);
    const afterPrice = dataOf(priced).item as Record<string, unknown>;

    const renamed = await updateItem(owners, clean.token, itemId, { ...dish('Ốc luộc rượu', { price_vnd: 77000 }), expected_version: Number(afterPrice.version) });
    expect(renamed.status).toBe(200);
    expect(dataOf(renamed).item).toMatchObject({ name: 'Ốc luộc', status: 'VISIBLE', moderation_state: 'PENDING_REVIEW' });
    expect(await publicNames(clean.shopId)).toContain('Ốc luộc');
    expect(await publicNames(clean.shopId)).not.toContain('Ốc luộc rượu');
    expect((await revisions(itemId)).map((row) => row.review_state)).toEqual(['APPROVED', 'PENDING_REVIEW']);
  });

  it('bật lại món bị từ chối khi nội dung vẫn trùng từ cấm: nộp lại, vẫn bị lọc, không hiện', async () => {
    const rejected = await created('Cần sa hấp');
    expect(rejected).toMatchObject({ moderation_state: 'REJECTED' });
    const shown = await itemAction(owners, owner.token, String(rejected.item_id), 'show', Number(rejected.version));
    expect(shown.status).toBe(200);
    expect(dataOf(shown).item).toMatchObject({ status: 'HIDDEN', moderation_state: 'REJECTED' });
    expect(await publicNames(owner.shopId)).not.toContain('Cần sa hấp');
    expect(await revisions(String(rejected.item_id))).toHaveLength(2);
  });

  it('bật rồi tắt công tắc khi còn món Chờ duyệt: món vẫn không hiện; chủ quán bật lại món lúc công tắc TẮT thì coi như đã duyệt', async () => {
    const item = await created('Ốc tỏi');
    expect(item).toMatchObject({ moderation_state: 'PENDING_REVIEW', status: 'HIDDEN' });
    await setSwitch(false);
    expect(await publicNames(owner.shopId)).not.toContain('Ốc tỏi');
    const afterOff = await created('Ốc bơ tỏi');
    expect(afterOff).toMatchObject({ status: 'VISIBLE', moderation_state: 'APPROVED' });
    const shown = await itemAction(owners, owner.token, String(item.item_id), 'show', Number(item.version));
    expect(shown.status).toBe(200);
    expect(dataOf(shown).item).toMatchObject({ status: 'VISIBLE', moderation_state: 'APPROVED' });
    expect(await publicNames(owner.shopId)).toContain('Ốc tỏi');
    expect((await revisions(String(item.item_id))).map((row) => row.review_state)).toEqual(['SUPERSEDED']);
    await setSwitch(true);
  });

  it('khám phá món theo từ khoá chỉ trả món đã duyệt đang hiện, không trả món Chờ duyệt hay Từ chối', async () => {
    const areaId = await createServiceArea(owners.pool);
    const seller = await createShopOwner(owners, { areaId });
    await completeSetup(owners, seller, { categoryId: category });
    const make = async (name: string): Promise<Record<string, unknown>> => {
      const response = await createItem(owners, seller.token, dish(name));
      expect(response.status).toBe(201);
      return dataOf(response).item as Record<string, unknown>;
    };
    const clean = await make('Sò điệp nướng');
    const watched = await make('Sò điệp rượu');
    const banned = await make('Sò điệp cần sa');
    expect([clean.moderation_state, watched.moderation_state, banned.moderation_state]).toEqual(['APPROVED', 'PENDING_REVIEW', 'REJECTED']);
    const found = (dataOf(await discoveryDishes(owners, { area_id: areaId, q: 'so diep' })).dishes as { name: string }[]).map((entry) => entry.name);
    expect(found).toContain('Sò điệp nướng');
    expect(found).not.toContain('Sò điệp rượu');
    expect(found).not.toContain('Sò điệp cần sa');
  });

  it('ảnh của bản đang chờ duyệt không bị dọn khi chưa gắn vào món', async () => {
    const upload = await uploadImage(owners, owner.token, { content_type: 'image/jpeg', data_base64: jpegBase64(31) });
    const imageId = String(dataOf(upload).image_id);
    const item = await created('Ốc rượu vang', { image_id: imageId });
    expect(item).toMatchObject({ moderation_state: 'PENDING_REVIEW' });
    await owners.pool.query("UPDATE app.menu_images SET created_at = now() - interval '25 hours' WHERE image_id = $1::uuid", [imageId]);
    await owners.running.app.get(MenuImageJanitor).runOnce();
    expect((await owners.pool.query('SELECT 1 FROM app.menu_images WHERE image_id = $1::uuid', [imageId])).rowCount).toBe(1);
  });

  it('cơ sở dữ liệu không cho món chưa duyệt nội dung ở trạng thái VISIBLE, nên khám phá, xếp hạng, độ sẵn sàng của quán và đặt hàng không bao giờ thấy món Chờ duyệt hay Từ chối', async () => {
    const item = await created('Ốc rượu cần');
    expect(item).toMatchObject({ moderation_state: 'PENDING_REVIEW', status: 'HIDDEN' });
    await expect(owners.pool.query(`UPDATE app.menu_items SET status = 'VISIBLE' WHERE item_id = $1::uuid`, [String(item.item_id)])).rejects.toThrow(/menu_items_visible_approved_ck/);
    expect(await count(owners.pool, `SELECT 1 FROM app.menu_items WHERE status = 'VISIBLE' AND NOT content_approved`)).toBe(0);
  });
});
