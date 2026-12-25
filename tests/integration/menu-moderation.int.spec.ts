import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, jest } from '@jest/globals';
import { foldTerm } from '../../apps/backend/src/merchants/menu/menu-moderation-policy';
import { MenuImageJanitor } from '../../apps/backend/src/merchants/menu/menu-image-janitor';
import { ShopActivation } from '../../apps/backend/src/merchants/shop-setup/shop-activation';
import { SHOP_ACTIVATED_EVENT_TYPE, SHOP_SETUP_AUDIT_ACTIONS } from '../../apps/backend/src/merchants/shop-setup/shop-setup-constants';
import { AdminApp, adminData, adminErrorCode, AdminResponse, count, createAdminMember, enrollAndLogin, sessionCookies, SessionLogin, startAdminApp, SystemAccount } from './support/admin-fixtures';
import { holdRowLock, waitForBlockedBackends } from './support/lock-fixtures';
import { AuthApp, createServiceArea, dataOf, startAuthApp } from './support/auth-fixtures';
import { createCategory, createItem, createItemWithPicture, discoveryDishes, getMenu, itemAction, jpegBase64, publicShop, updateItem, uploadImage } from './support/menu-fixtures';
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

  const adminGet = (path: string): Promise<AdminResponse> => admin.call('GET', path, { basePath: BASE, cookies: sessionCookies(system.login) });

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

  async function ownerItem(itemId: string): Promise<Record<string, unknown>> {
    const items = dataOf(await getMenu(owners, owner.token)).items as Record<string, unknown>[];
    return items.find((item) => item.item_id === itemId) as Record<string, unknown>;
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
      `INSERT INTO app.menu_moderation_terms (term_id, kind, term, folded_term, created_by, created_at) VALUES ($1::uuid, $2, $3, $5, $4::uuid, clock_timestamp()) ON CONFLICT (kind, folded_term) DO NOTHING`,
      [randomUUID(), kind, term, system.account.userId, foldTerm(term)],
    );
  };

  const pendingIds = async (): Promise<string[]> =>
    ((adminData(await adminGet('/menu-moderation/pending?limit=50')).items as { item_id: string }[]) ?? []).map((entry) => entry.item_id);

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
    await owners?.pool.query('DELETE FROM app.menu_item_revisions WHERE reviewer_id IS NOT NULL');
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
    expect(await pendingIds()).toContain(String(item.item_id));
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

  const freshOwner = async (): Promise<ShopOwner> => {
    const fresh = await createShopOwner(owners);
    await completeSetup(owners, fresh, { categoryId: category });
    return fresh;
  };

  const createFor = async (who: ShopOwner, name: string, extra: Record<string, unknown> = {}): Promise<Record<string, unknown>> => {
    const response = await createItem(owners, who.token, dish(name, extra));
    expect(response.status).toBe(201);
    return dataOf(response).item as Record<string, unknown>;
  };

  const menuOf = async (who: ShopOwner): Promise<Record<string, unknown>[]> => dataOf(await getMenu(owners, who.token)).items as Record<string, unknown>[];

  const reviewNotices = async (): Promise<number> => count(owners.pool, `SELECT 1 FROM app.ops_notifications WHERE kind = 'MENU_REVIEW'`);

  it('lấy dữ liệu từ API rồi chỉ đổi giá khi đang có bản chờ: bản chờ được giữ, không thêm lịch sử hay thông báo', async () => {
    await addTerm('WATCH', 'rượu');
    const who = await freshOwner();
    const first = await createFor(who, 'Ốc nướng muối ớt');
    const itemId = String(first.item_id);
    const renamed = await updateItem(owners, who.token, itemId, { ...dish('Ốc nướng rượu'), expected_version: Number(first.version) });
    expect(dataOf(renamed).item).toMatchObject({ name: 'Ốc nướng muối ớt', moderation_state: 'PENDING_REVIEW' });
    const noticesBefore = await reviewNotices();
    const historyBefore = await revisions(itemId);
    expect(historyBefore.map((row) => row.review_state)).toEqual(['APPROVED', 'PENDING_REVIEW']);

    const shown = (await menuOf(who)).find((entry) => entry.item_id === itemId) as Record<string, unknown>;
    const repriced = await updateItem(owners, who.token, itemId, {
      name: shown.name,
      price_vnd: 77000,
      category_id: shown.category_id,
      image_id: shown.image_id,
      expected_version: Number(shown.version),
    });
    expect(repriced.status).toBe(200);
    expect(dataOf(repriced).item).toMatchObject({ name: 'Ốc nướng muối ớt', price_vnd: 77000, moderation_state: 'PENDING_REVIEW', status: 'VISIBLE' });
    const historyAfter = await revisions(itemId);
    expect(historyAfter.map((row) => [row.revision_id, row.review_state])).toEqual(historyBefore.map((row) => [row.revision_id, row.review_state]));
    expect(await reviewNotices()).toBe(noticesBefore);
  });

  it('đổi đồng thời tên và giá bị chờ hoặc từ chối: menu công khai vẫn thấy bản đang bán với giá cũ, revision giữ đề xuất', async () => {
    await addTerm('WATCH', 'rượu');
    await addTerm('BANNED', 'cần sa');
    for (const [label, proposed] of [['WATCH', 'Ốc rượu'], ['BANNED', 'Ốc cần sa']] as const) {
      const who = await freshOwner();
      const live = await createFor(who, `Ốc ${label} thường`, { price_vnd: 50000 });
      const itemId = String(live.item_id);
      const response = await updateItem(owners, who.token, itemId, { ...dish(proposed, { price_vnd: 90000 }), expected_version: Number(live.version) });
      expect(response.status).toBe(200);
      expect(dataOf(response).item).toMatchObject({ name: `Ốc ${label} thường`, price_vnd: 50000, status: 'VISIBLE' });
      const publicItems = ((dataOf(await publicShop(owners, who.shopId)).categories ?? []) as { items: { name: string; price_vnd: number }[] }[]).flatMap((entry) => entry.items);
      expect(publicItems).toContainEqual(expect.objectContaining({ name: `Ốc ${label} thường`, price_vnd: 50000 }));
      expect(publicItems.map((entry) => entry.name)).not.toContain(proposed);
      const latest = (await revisions(itemId)).at(-1);
      expect(latest).toMatchObject({ name: proposed, price_vnd: 90000, category_id: category, review_state: label === 'WATCH' ? 'PENDING_REVIEW' : 'REJECTED' });
    }
  });

  it('ý định hiển thị của bản chờ theo trạng thái thực tế dù sửa rồi ẩn hay ẩn rồi sửa, và đồng bộ khi ẩn hoặc bật lại', async () => {
    await addTerm('WATCH', 'rượu');
    const who = await freshOwner();
    const a = await createFor(who, 'Ốc xào bơ');
    const renamed = await updateItem(owners, who.token, String(a.item_id), { ...dish('Ốc rượu bơ'), expected_version: Number(a.version) });
    const afterRename = dataOf(renamed).item as Record<string, unknown>;
    const pendingOf = async (itemId: string): Promise<Record<string, unknown>> => (await revisions(itemId)).find((row) => row.review_state === 'PENDING_REVIEW') as Record<string, unknown>;
    expect((await pendingOf(String(a.item_id))).intended_visible).toBe(true);
    const hidden = await itemAction(owners, who.token, String(a.item_id), 'hide', Number(afterRename.version));
    expect(hidden.status).toBe(200);
    expect((await pendingOf(String(a.item_id))).intended_visible).toBe(false);
    const hiddenItem = dataOf(hidden).item as Record<string, unknown>;
    const shown = await itemAction(owners, who.token, String(a.item_id), 'show', Number(hiddenItem.version));
    expect(shown.status).toBe(200);
    expect((await pendingOf(String(a.item_id))).intended_visible).toBe(true);

    const b = await createFor(who, 'Ốc hấp sả');
    const hiddenFirst = dataOf(await itemAction(owners, who.token, String(b.item_id), 'hide', Number(b.version))).item as Record<string, unknown>;
    const editedWhileHidden = await updateItem(owners, who.token, String(b.item_id), { ...dish('Ốc rượu sả'), expected_version: Number(hiddenFirst.version) });
    expect(editedWhileHidden.status).toBe(200);
    expect((await pendingOf(String(b.item_id))).intended_visible).toBe(false);
  });

  it('bật lại món đang chờ duyệt tăng phiên bản: yêu cầu cũ cùng phiên bản bị từ chối, chạy lại cùng khóa không thêm sự kiện hay thông báo', async () => {
    await addTerm('BANNED', 'cần sa');
    const who = await freshOwner();
    await createFor(who, 'Ốc cần sa luộc');
    const pending = await createFor(who, 'Ốc luộc sạch');
    const itemId = String(pending.item_id);
    expect(pending).toMatchObject({ moderation_state: 'PENDING_REVIEW', status: 'HIDDEN' });
    const hidden = dataOf(await itemAction(owners, who.token, itemId, 'hide', Number(pending.version))).item as Record<string, unknown>;
    const version = Number(hidden.version);
    const eventsOf = (): Promise<number> => count(owners.pool, `SELECT 1 FROM app.audit_logs WHERE resource_id = $1`, [itemId]);

    const key = randomUUID();
    const first = await itemAction(owners, who.token, itemId, 'show', version, key);
    expect(first.status).toBe(200);
    expect(dataOf(first).item).toMatchObject({ status: 'HIDDEN', moderation_state: 'PENDING_REVIEW', version: version + 1 });
    const eventsAfter = await eventsOf();
    const noticesAfter = await reviewNotices();

    const second = await itemAction(owners, who.token, itemId, 'show', version, randomUUID());
    expect(second.status).toBe(409);

    const replay = await itemAction(owners, who.token, itemId, 'show', version, key);
    expect(replay.status).toBe(200);
    expect(dataOf(replay).item).toEqual(dataOf(first).item);
    expect(await eventsOf()).toBe(eventsAfter);
    expect(await reviewNotices()).toBe(noticesAfter);
  });

  it('ảnh mới trong bản chờ không bị dọn và là ảnh duy nhất trong bản chờ, ảnh đang bán vẫn giữ nguyên', async () => {
    await addTerm('WATCH', 'rượu');
    const who = await freshOwner();
    const oldImage = String(dataOf(await uploadImage(owners, who.token, { content_type: 'image/jpeg', data_base64: jpegBase64(31) })).image_id);
    const newImage = String(dataOf(await uploadImage(owners, who.token, { content_type: 'image/jpeg', data_base64: jpegBase64(32) })).image_id);
    const orphan = String(dataOf(await uploadImage(owners, who.token, { content_type: 'image/jpeg', data_base64: jpegBase64(33) })).image_id);
    const live = await createFor(who, 'Ốc sốt trứng muối', { image_id: oldImage });
    const itemId = String(live.item_id);
    const edited = await updateItem(owners, who.token, itemId, { ...dish('Ốc sốt rượu', { image_id: newImage }), expected_version: Number(live.version) });
    expect(dataOf(edited).item).toMatchObject({ image_id: oldImage, moderation_state: 'PENDING_REVIEW' });
    const held = await owners.pool.query(`SELECT image_id FROM app.menu_item_revisions WHERE review_state = 'PENDING_REVIEW' AND item_id = $1::uuid`, [itemId]);
    expect(held.rows).toEqual([{ image_id: newImage }]);
    expect((await owners.pool.query('SELECT 1 FROM app.menu_items WHERE image_id = $1::uuid', [newImage])).rowCount).toBe(0);

    await owners.pool.query("UPDATE app.menu_images SET created_at = now() - interval '25 hours' WHERE image_id = ANY($1::uuid[])", [[oldImage, newImage, orphan]]);
    await owners.running.app.get(MenuImageJanitor).runOnce();
    const left = await owners.pool.query<{ image_id: string }>('SELECT image_id FROM app.menu_images WHERE image_id = ANY($1::uuid[])', [[oldImage, newImage, orphan]]);
    expect(left.rows.map((row) => row.image_id).sort()).toEqual([oldImage, newImage].sort());
  });

  it('cơ sở dữ liệu không cho món chưa duyệt nội dung ở trạng thái VISIBLE, nên khám phá, xếp hạng, độ sẵn sàng của quán và đặt hàng không bao giờ thấy món Chờ duyệt hay Từ chối', async () => {
    const item = await created('Ốc rượu cần');
    expect(item).toMatchObject({ moderation_state: 'PENDING_REVIEW', status: 'HIDDEN' });
    await expect(owners.pool.query(`UPDATE app.menu_items SET status = 'VISIBLE' WHERE item_id = $1::uuid`, [String(item.item_id)])).rejects.toThrow(/menu_items_visible_approved_ck/);
    expect(await count(owners.pool, `SELECT 1 FROM app.menu_items WHERE status = 'VISIBLE' AND NOT content_approved`)).toBe(0);
  });

  it('Admin duyệt: món hiện công khai; duyệt lần hai (khoá khác) không ghi trùng audit hay lịch sử', async () => {
    const item = await created('Ốc nhồi');
    const itemId = String(item.item_id);
    const version = Number(item.version);
    const first = await adminPost(`/menu-moderation/items/${itemId}/approve`, { expected_version: version });
    expect(first.status).toBe(200);
    expect(adminData(first)).toMatchObject({ status: 'VISIBLE', moderation_state: 'APPROVED', changed: true });
    expect(await publicNames(owner.shopId)).toContain('Ốc nhồi');

    const second = await adminPost(`/menu-moderation/items/${itemId}/approve`, { expected_version: version });
    expect(second.status).toBe(200);
    expect(adminData(second)).toMatchObject({ moderation_state: 'APPROVED', changed: false });
    expect(await count(owners.pool, `SELECT 1 FROM app.audit_logs WHERE resource_id = $1 AND action = 'admin.menu_review.approve.v1'`, [itemId])).toBe(1);
    const history = await revisions(itemId);
    expect(history.filter((row) => row.review_state === 'APPROVED')).toHaveLength(1);
    expect(history[0]).toMatchObject({ reviewer_type: 'ADMIN' });
    expect(history[0]?.reviewer_id).not.toBeNull();
  });

  it('Admin từ chối bắt buộc có lý do; từ chối ghi lý do, giữ món ẩn; rồi duyệt sau đó bị 409 VERSION_CONFLICT', async () => {
    const item = await created('Ốc đá');
    const itemId = String(item.item_id);
    const version = Number(item.version);
    const bad = await adminPost(`/menu-moderation/items/${itemId}/reject`, { expected_version: version });
    expect(adminErrorCode(bad)).toBe('ADMIN_INPUT_INVALID');
    const rejected = await adminPost(`/menu-moderation/items/${itemId}/reject`, { expected_version: version, reason: 'Ảnh không phù hợp' });
    expect(rejected.status).toBe(200);
    expect(await ownerItem(itemId)).toMatchObject({ status: 'HIDDEN', moderation_state: 'REJECTED', moderation_reason: 'Ảnh không phù hợp' });
    const repeat = await adminPost(`/menu-moderation/items/${itemId}/reject`, { expected_version: version, reason: 'Ảnh không phù hợp' });
    expect(adminData(repeat)).toMatchObject({ changed: false });
    const flipped = await adminPost(`/menu-moderation/items/${itemId}/approve`, { expected_version: version });
    expect(flipped.status).toBe(409);
    expect(adminErrorCode(flipped)).toBe('VERSION_CONFLICT');
    expect(await count(owners.pool, `SELECT 1 FROM app.audit_logs WHERE resource_id = $1 AND action = 'admin.menu_review.reject.v1'`, [itemId])).toBe(1);
    expect(await count(owners.pool, `SELECT 1 FROM app.audit_logs WHERE resource_id = $1 AND action = 'admin.menu_review.approve.v1'`, [itemId])).toBe(0);
  });

  it('Admin duyệt rồi từ chối cùng phiên bản bị 409 VERSION_CONFLICT, không ghi thêm quyết định', async () => {
    const item = await created('Ốc len xào dừa');
    const itemId = String(item.item_id);
    const version = Number(item.version);
    const approved = await adminPost(`/menu-moderation/items/${itemId}/approve`, { expected_version: version });
    expect(approved.status).toBe(200);
    const flipped = await adminPost(`/menu-moderation/items/${itemId}/reject`, { expected_version: version, reason: 'Đổi ý' });
    expect(flipped.status).toBe(409);
    expect(adminErrorCode(flipped)).toBe('VERSION_CONFLICT');
    expect(await ownerItem(itemId)).toMatchObject({ moderation_state: 'APPROVED' });
    expect(await count(owners.pool, `SELECT 1 FROM app.audit_logs WHERE resource_id = $1 AND action LIKE 'admin.menu_review.%'`, [itemId])).toBe(1);
  });

  const decidedWithoutAudit = async (name: string): Promise<{ itemId: string; version: number }> => {
    const item = await created(name);
    const itemId = String(item.item_id);
    await owners.pool.query(
      `UPDATE app.menu_item_revisions SET review_state = 'APPROVED', reviewer_type = 'ADMIN', reviewer_id = $2::uuid, reviewed_at = clock_timestamp() WHERE item_id = $1::uuid AND review_state = 'PENDING_REVIEW'`,
      [itemId, system.account.userId],
    );
    return { itemId, version: Number(item.version) };
  };

  it('quyết định Admin không có dòng audit: gửi lại cùng hành động trả 409 VERSION_CONFLICT, hành động khác trả 409 MENU_REVIEW_NOT_PENDING', async () => {
    const { itemId, version } = await decidedWithoutAudit('Ốc hương rang muối');
    const same = await adminPost(`/menu-moderation/items/${itemId}/approve`, { expected_version: version });
    expect(same.status).toBe(409);
    expect(adminErrorCode(same)).toBe('VERSION_CONFLICT');
    const other = await adminPost(`/menu-moderation/items/${itemId}/reject`, { expected_version: version, reason: 'Trùng món' });
    expect(other.status).toBe(409);
    expect(adminErrorCode(other)).toBe('MENU_REVIEW_NOT_PENDING');
  });

  it('dòng audit quyết định có resource_version NULL được xử lý như thiếu audit, không trả lỗi nội bộ', async () => {
    const { itemId, version } = await decidedWithoutAudit('Ốc bươu nhồi thịt');
    const revisionId = String((await revisions(itemId))[0]?.revision_id);
    await owners.pool.query(
      `INSERT INTO app.audit_logs (audit_id, occurred_at, request_id, actor_type, actor_id, action, resource_type, resource_id, resource_version, outcome, metadata)
       VALUES ($1::uuid, clock_timestamp(), $2::uuid, 'ADMIN', $3, 'admin.menu_review.approve.v1', 'menu_item', $4, NULL, 'SUCCESS', $5::jsonb)`,
      [randomUUID(), randomUUID(), system.account.userId, itemId, JSON.stringify({ item_id: itemId, revision_id: revisionId })],
    );
    const same = await adminPost(`/menu-moderation/items/${itemId}/approve`, { expected_version: version });
    expect(same.status).toBe(409);
    expect(adminErrorCode(same)).toBe('VERSION_CONFLICT');
    const other = await adminPost(`/menu-moderation/items/${itemId}/reject`, { expected_version: version, reason: 'Trùng món' });
    expect(other.status).toBe(409);
    expect(adminErrorCode(other)).toBe('MENU_REVIEW_NOT_PENDING');
  });

  it('hai Admin duyệt và từ chối cùng lúc: đúng một bên thắng, bên kia nhận 409, lịch sử có đúng một quyết định', async () => {
    const item = await created('Ốc xào me');
    const itemId = String(item.item_id);
    const version = Number(item.version);
    const [approve, reject] = await Promise.all([
      adminPost(`/menu-moderation/items/${itemId}/approve`, { expected_version: version }),
      adminPost(`/menu-moderation/items/${itemId}/reject`, { expected_version: version, reason: 'Trùng món' }),
    ]);
    expect([approve.status, reject.status].sort()).toEqual([200, 409]);
    const loser = approve.status === 409 ? approve : reject;
    expect(adminErrorCode(loser)).toBe('VERSION_CONFLICT');
    const decided = (await revisions(itemId)).filter((row) => row.review_state === 'APPROVED' || row.review_state === 'REJECTED');
    expect(decided).toHaveLength(1);
    expect(await count(owners.pool, `SELECT 1 FROM app.audit_logs WHERE resource_id = $1 AND action LIKE 'admin.menu_review.%'`, [itemId])).toBe(1);
  });

  it('phiên bản cũ bị chặn: expected_version sai khi còn chờ duyệt trả 409 VERSION_CONFLICT', async () => {
    const item = await created('Ốc mỡ');
    const stale = await adminPost(`/menu-moderation/items/${String(item.item_id)}/approve`, { expected_version: Number(item.version) + 5 });
    expect(stale.status).toBe(409);
    expect(adminErrorCode(stale)).toBe('VERSION_CONFLICT');
    expect(await ownerItem(String(item.item_id))).toMatchObject({ moderation_state: 'PENDING_REVIEW' });
  });

  it('duyệt bản sửa đồng thời tên và giá: áp dụng cả tên, giá và danh mục đề xuất lên món đang bán', async () => {
    await addTerm('WATCH', 'rượu');
    const who = await freshOwner();
    const live = await createFor(who, 'Ốc luộc lá chanh', { price_vnd: 50000 });
    const itemId = String(live.item_id);
    const edited = await updateItem(owners, who.token, itemId, { ...dish('Ốc rượu chanh', { price_vnd: 90000 }), expected_version: Number(live.version) });
    const current = dataOf(edited).item as Record<string, unknown>;
    expect(current).toMatchObject({ name: 'Ốc luộc lá chanh', price_vnd: 50000, moderation_state: 'PENDING_REVIEW' });
    const approved = await adminPost(`/menu-moderation/items/${itemId}/approve`, { expected_version: Number(current.version) });
    expect(approved.status).toBe(200);
    expect(adminData(approved)).toMatchObject({ status: 'VISIBLE', moderation_state: 'APPROVED' });
    const live2 = (await menuOf(who)).find((entry) => entry.item_id === itemId);
    expect(live2).toMatchObject({ name: 'Ốc rượu chanh', price_vnd: 90000, category_id: category, status: 'VISIBLE' });
  });

  it('tắt công tắc khi còn món Chờ duyệt: Admin vẫn duyệt được và món hiện sau đó', async () => {
    const item = await created('Ốc tỏi nướng');
    expect(item).toMatchObject({ moderation_state: 'PENDING_REVIEW' });
    await setSwitch(false);
    expect(await publicNames(owner.shopId)).not.toContain('Ốc tỏi nướng');
    expect((await adminPost(`/menu-moderation/items/${String(item.item_id)}/approve`, { expected_version: Number(item.version) })).status).toBe(200);
    expect(await publicNames(owner.shopId)).toContain('Ốc tỏi nướng');
    const afterOff = await created('Ốc bơ tỏi nướng');
    expect(afterOff).toMatchObject({ status: 'VISIBLE', moderation_state: 'APPROVED' });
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

  const limitTo = async (limit: number): Promise<void> => {
    await owners.pool.query('UPDATE app.shop_finance_policy SET visible_limit = $1 WHERE singleton', [limit]);
  };
  const visibleCount = (shopId: string): Promise<number> => count(owners.pool, `SELECT 1 FROM app.menu_items WHERE shop_id = $1::uuid AND status = 'VISIBLE'`, [shopId]);
  const auditCount = (itemId: string): Promise<number> => count(owners.pool, `SELECT 1 FROM app.audit_logs WHERE resource_id = $1 AND action LIKE 'admin.menu_review.%'`, [itemId]);
  const eventCount = (itemId: string): Promise<number> => count(owners.pool, `SELECT 1 FROM app.outbox_events WHERE resource_id = $1`, [itemId]);
  const itemRow = async (itemId: string): Promise<Record<string, unknown>> =>
    (await owners.pool.query('SELECT status, moderation_state, content_approved, version::int AS version, price_vnd, category_id FROM app.menu_items WHERE item_id = $1::uuid', [itemId])).rows[0] as Record<string, unknown>;
  const pendingEntry = async (itemId: string): Promise<Record<string, unknown>> =>
    (adminData(await adminGet('/menu-moderation/pending?limit=50')).items as Record<string, unknown>[]).find((entry) => entry.item_id === itemId) as Record<string, unknown>;
  const approveItem = (entry: Record<string, unknown>, key: string | null = randomUUID()): Promise<AdminResponse> =>
    adminPost(`/menu-moderation/items/${String(entry.item_id)}/approve`, { expected_version: Number(entry.version) }, key);

  async function raceBehindShop(shopId: string, first: () => Promise<{ status: number }>, second: () => Promise<{ status: number }>): Promise<number[]> {
    const held = await holdRowLock(owners.pool, 'SELECT 1 FROM app.shops WHERE shop_id = $1::uuid FOR UPDATE', [shopId]);
    const running = Promise.all([first(), second()]);
    try {
      await waitForBlockedBackends(owners.pool, 2);
    } finally {
      await held.release();
    }
    return (await running).map((response) => response.status);
  }

  it('hai Admin cùng duyệt hai món của một quán, cả hai món đều hiện dù vượt giới hạn cũ', async () => {
    await addTerm('WATCH', 'rượu');
    const who = await freshOwner();
    const a = await createFor(who, 'Ốc rượu một');
    const b = await createFor(who, 'Ốc rượu hai');
    const first = await catalogAdmin(true);
    const second = await catalogAdmin(true);
    const before = await visibleCount(who.shopId);
    await limitTo(before + 1);
    try {
      const statuses = await raceBehindShop(who.shopId, () => approveAs(first, a, randomUUID()), () => approveAs(second, b, randomUUID()));
      expect(statuses).toEqual([200, 200]);
      expect(await visibleCount(who.shopId)).toBe(before + 2);
      expect(await auditCount(String(a.item_id))).toBe(1);
      expect(await auditCount(String(b.item_id))).toBe(1);
    } finally {
      await limitTo(20);
    }
  });

  it('Admin duyệt đồng thời với quán bật món khác, cả hai món đều hiện', async () => {
    await addTerm('WATCH', 'rượu');
    const who = await freshOwner();
    const clean = await createFor(who, 'Ốc bật lại');
    const hidden = dataOf(await itemAction(owners, who.token, String(clean.item_id), 'hide', Number(clean.version))).item as Record<string, unknown>;
    const pending = await createFor(who, 'Ốc rượu chờ duyệt');
    const before = await visibleCount(who.shopId);
    await limitTo(before);
    try {
      const statuses = await raceBehindShop(
        who.shopId,
        () => approveItem(pending),
        () => itemAction(owners, who.token, String(clean.item_id), 'show', Number(hidden.version)),
      );
      expect(statuses).toEqual([200, 200]);
      expect(await visibleCount(who.shopId)).toBe(before + 2);
      expect(await publicNames(who.shopId)).toEqual(expect.arrayContaining([clean.name, pending.name]));
    } finally {
      await limitTo(20);
    }
  });

  it('quán đã vượt giới hạn cũ vẫn được tự duyệt và duyệt thủ công theo lựa chọn hiện hoặc ẩn', async () => {
    await addTerm('WATCH', 'rượu');
    const who = await freshOwner();
    const wanted = await createFor(who, 'Ốc rượu chờ hiện');
    const unwantedCreated = await createFor(who, 'Ốc rượu để ẩn');
    const unwanted = dataOf(await itemAction(owners, who.token, String(unwantedCreated.item_id), 'hide', Number(unwantedCreated.version))).item as Record<string, unknown>;
    const itemId = String(wanted.item_id);
    const limit = await visibleCount(who.shopId);
    await limitTo(limit);
    try {
      expect(await createFor(who, 'Ốc xào')).toMatchObject({ status: 'VISIBLE', moderation_state: 'APPROVED' });
      expect(await visibleCount(who.shopId)).toBeGreaterThan(limit);
      const edit = await createFor(who, 'Ốc rượu cần sửa');
      const edited = await updateItem(owners, who.token, String(edit.item_id), { ...dish('Ốc xào tỏi'), expected_version: edit.version });
      expect(dataOf(edited).item).toMatchObject({ status: 'VISIBLE', moderation_state: 'APPROVED' });

      const events = await eventCount(itemId);
      const approved = await approveItem(wanted);
      expect(approved.status).toBe(200);
      expect(adminData(approved)).toMatchObject({ status: 'VISIBLE', moderation_state: 'APPROVED', changed: true });
      expect(await itemRow(itemId)).toMatchObject({ status: 'VISIBLE', content_approved: true });
      expect((await revisions(itemId)).map((row) => row.review_state)).toEqual(['APPROVED']);
      expect(await auditCount(itemId)).toBe(1);
      expect(await eventCount(itemId)).toBe(events + 1);

      const hidden = await approveItem(unwanted);
      expect(hidden.status).toBe(200);
      expect(adminData(hidden)).toMatchObject({ status: 'HIDDEN', moderation_state: 'APPROVED' });
      const names = await publicNames(who.shopId);
      expect(names).toEqual(expect.arrayContaining([wanted.name, 'Ốc xào tỏi']));
      expect(names).not.toContain(unwanted.name);
    } finally {
      await limitTo(20);
    }
  });

  it('bản chờ bị thay thế sau khi tắt kiểm duyệt: duyệt tiếp trả 409, không phát thêm sự kiện; lặp quyết định sai phiên bản cũng bị chặn', async () => {
    await addTerm('WATCH', 'rượu');
    const who = await freshOwner();
    const first = await createFor(who, 'Ốc rượu R1');
    const itemId = String(first.item_id);
    const approved = adminData(await approveItem(first));
    const second = await updateItem(owners, who.token, itemId, { ...dish('Ốc rượu R2'), expected_version: Number(approved.version) });
    const pending = dataOf(second).item as Record<string, unknown>;
    await setSwitch(false);
    try {
      const third = await updateItem(owners, who.token, itemId, { ...dish('Ốc R3'), expected_version: Number(pending.version) });
      expect(third.status).toBe(200);
      expect((await revisions(itemId)).map((row) => row.review_state)).toEqual(['APPROVED', 'SUPERSEDED']);
      const events = await eventCount(itemId);
      const late = await approveItem(pending);
      expect(late.status).toBe(409);
      expect(['MENU_REVIEW_NOT_PENDING', 'VERSION_CONFLICT']).toContain(adminErrorCode(late));
      expect(await eventCount(itemId)).toBe(events);
      expect(await auditCount(itemId)).toBe(1);
    } finally {
      await setSwitch(true);
    }

    const other = await createFor(who, 'Ốc rượu khác');
    const decided = adminData(await approveItem(other));
    await updateItem(owners, who.token, String(other.item_id), { ...dish('Ốc rượu khác', { price_vnd: 61000 }), expected_version: Number(decided.version) });
    const repeated = await approveItem(other);
    expect(repeated.status).toBe(409);
    expect(adminErrorCode(repeated)).toBe('VERSION_CONFLICT');
  });

  it('món mới đang chờ rồi quán đổi giá: Admin tải lại thấy giá mới và duyệt xong giữ giá mới', async () => {
    await addTerm('WATCH', 'rượu');
    const who = await freshOwner();
    const created50 = await createFor(who, 'Ốc rượu giá mới');
    const itemId = String(created50.item_id);
    await updateItem(owners, who.token, itemId, { ...dish('Ốc rượu giá mới', { price_vnd: 70000 }), expected_version: Number(created50.version) });
    const entry = await pendingEntry(itemId);
    expect(entry).toMatchObject({ price_vnd: 70000, category_id: category, category_name: 'Ốc kiểm duyệt', proposed_category_id: category });
    expect((await adminPost(`/menu-moderation/items/${itemId}/approve`, { expected_version: Number(entry.item_version) })).status).toBe(200);
    expect(await itemRow(itemId)).toMatchObject({ price_vnd: 70000, status: 'VISIBLE' });
  });

  it('món đang bán có bản chờ rồi quán đổi giá: giá mới giữ nguyên sau khi duyệt bản chờ', async () => {
    await addTerm('WATCH', 'rượu');
    const who = await freshOwner();
    const live = await createFor(who, 'Ốc bản A');
    const itemId = String(live.item_id);
    const edited = dataOf(await updateItem(owners, who.token, itemId, { ...dish('Ốc rượu bản B', { price_vnd: 90000 }), expected_version: Number(live.version) })).item as Record<string, unknown>;
    await updateItem(owners, who.token, itemId, { ...dish('Ốc bản A', { price_vnd: 70000 }), expected_version: Number(edited.version) });
    const entry = await pendingEntry(itemId);
    expect(entry).toMatchObject({ name: 'Ốc rượu bản B', price_vnd: 70000 });
    expect((await adminPost(`/menu-moderation/items/${itemId}/approve`, { expected_version: Number(entry.item_version) })).status).toBe(200);
    expect(await itemRow(itemId)).toMatchObject({ price_vnd: 70000 });
    expect((await menuOf(who)).find((row) => row.item_id === itemId)).toMatchObject({ name: 'Ốc rượu bản B', price_vnd: 70000 });
  });

  it.each(['ACTIVE', 'INACTIVE'] as const)('duyệt bản sửa đổi danh mục A sang B khi B %s: danh sách hiện đúng danh mục sẽ áp dụng', async (statusB) => {
    await addTerm('WATCH', 'rượu');
    const other = await createCategory(owners.pool, `Nhóm B ${statusB}`, 'ACTIVE', 2);
    const who = await freshOwner();
    const live = await createFor(who, `Ốc đổi nhóm ${statusB}`);
    const itemId = String(live.item_id);
    await updateItem(owners, who.token, itemId, { ...dish(`Ốc rượu nhóm ${statusB}`, { category_id: other }), expected_version: Number(live.version) });
    await owners.pool.query('UPDATE app.menu_categories SET status = $2 WHERE category_id = $1::uuid', [other, statusB]);
    const applied = statusB === 'ACTIVE' ? other : category;
    const entry = await pendingEntry(itemId);
    expect(entry).toMatchObject({ category_id: applied, proposed_category_id: other, proposed_category_name: `Nhóm B ${statusB}` });
    const events = await eventCount(itemId);
    expect((await adminPost(`/menu-moderation/items/${itemId}/approve`, { expected_version: Number(entry.item_version) })).status).toBe(200);
    expect(await itemRow(itemId)).toMatchObject({ category_id: applied });
    expect(await auditCount(itemId)).toBe(1);
    expect(await eventCount(itemId)).toBe(events + 1);
  });

  it('pending trả live = null cho món mới chưa từng được duyệt', async () => {
    await addTerm('WATCH', 'rượu');
    const who = await freshOwner();
    const fresh = await createFor(who, 'Ốc rượu món mới');
    expect((await pendingEntry(String(fresh.item_id))).live).toBeNull();
  });

  it('pending trả live đúng bản đang bán của món có bản sửa chờ, không bị bản chờ đè', async () => {
    await addTerm('WATCH', 'rượu');
    const other = await createCategory(owners.pool, 'Nhóm bản chờ', 'ACTIVE', 3);
    const who = await freshOwner();
    const oldImage = String(dataOf(await uploadImage(owners, who.token, { content_type: 'image/jpeg', data_base64: jpegBase64(41) })).image_id);
    const newImage = String(dataOf(await uploadImage(owners, who.token, { content_type: 'image/jpeg', data_base64: jpegBase64(42) })).image_id);
    const selling = await createFor(who, 'Ốc đang bán', { image_id: oldImage, description: 'Mô tả đang bán', price_vnd: 50000 });
    const itemId = String(selling.item_id);
    await updateItem(owners, who.token, itemId, { ...dish('Ốc rượu đề xuất', { image_id: newImage, description: 'Mô tả đề xuất', price_vnd: 90000, category_id: other }), expected_version: Number(selling.version) });
    const entry = await pendingEntry(itemId);
    expect(entry).toMatchObject({ name: 'Ốc rượu đề xuất', description: 'Mô tả đề xuất', image_id: newImage, price_vnd: 90000, category_id: other });
    expect(entry.live).toEqual({ name: 'Ốc đang bán', description: 'Mô tả đang bán', image_id: oldImage, price_vnd: 50000, category_id: category, category_name: 'Ốc kiểm duyệt' });
  });

  it('pending từ chối Admin không có quyền quản lý thực đơn', async () => {
    const viewer = await catalogAdmin(false);
    await admin.clearLimits();
    const denied = await admin.call('GET', '/menu-moderation/pending', { basePath: BASE, cookies: sessionCookies(viewer.login) });
    expect(denied.status).toBe(403);
    expect(adminErrorCode(denied)).toBe('ADMIN_FORBIDDEN');
  });

  async function catalogAdmin(canManage: boolean): Promise<{ account: SystemAccount; login: SessionLogin }> {
    const account = await createAdminMember(admin);
    await admin.pool.query(
      `INSERT INTO app.admin_app_permissions (user_id, app, can_view, can_review_profile, can_lock, can_manage_catalog) VALUES ($1::uuid, 'SHOP', true, false, false, $2)`,
      [account.userId, canManage],
    );
    await admin.clearLimits();
    return { account, login: await enrollAndLogin(admin, account) };
  }

  const approveAs = async (who: { login: SessionLogin }, item: Record<string, unknown>, key: string): Promise<AdminResponse> => {
    await admin.clearLimits();
    return admin.call('POST', `/menu-moderation/items/${String(item.item_id)}/approve`, {
      basePath: BASE,
      body: { expected_version: Number(item.version) },
      cookies: sessionCookies(who.login),
      csrf: who.login.csrf,
      headers: { 'idempotency-key': key },
    });
  };

  it('hai tài khoản Admin độc lập: thiếu quyền bị chặn, người sau nhận changed:false, chạy lại cùng khoá sau khi thu hồi quyền bị chặn', async () => {
    await addTerm('WATCH', 'rượu');
    const who = await freshOwner();
    const pending = await createFor(who, 'Ốc rượu hai phiên');
    const itemId = String(pending.item_id);
    const first = await catalogAdmin(true);
    const second = await catalogAdmin(true);
    const viewer = await catalogAdmin(false);

    const denied = await approveAs(viewer, pending, randomUUID());
    expect(denied.status).toBe(403);
    expect(adminErrorCode(denied)).toBe('ADMIN_FORBIDDEN');
    expect(await auditCount(itemId)).toBe(0);

    const events = await eventCount(itemId);
    const key = randomUUID();
    expect(adminData(await approveAs(first, pending, key))).toMatchObject({ changed: true });
    expect(adminData(await approveAs(second, pending, randomUUID()))).toMatchObject({ changed: false });
    expect(adminData(await approveAs(first, pending, key))).toMatchObject({ changed: true });
    expect(await auditCount(itemId)).toBe(1);
    expect(await eventCount(itemId)).toBe(events + 1);
    expect((await revisions(itemId))[0]?.reviewer_id).toBe(first.account.userId);

    await admin.pool.query(`UPDATE app.admin_app_permissions SET can_manage_catalog = false WHERE user_id = $1::uuid`, [first.account.userId]);
    const replay = await approveAs(first, pending, key);
    expect(replay.status).toBe(403);
    expect(adminErrorCode(replay)).toBe('ADMIN_FORBIDDEN');
  });

  const activationState = async (shopId: string): Promise<{ activated: boolean; audits: number; events: number }> => ({
    activated: (await count(owners.pool, 'SELECT 1 FROM app.shops WHERE shop_id = $1::uuid AND activated_at IS NOT NULL', [shopId])) === 1,
    audits: await count(owners.pool, `SELECT 1 FROM app.audit_logs WHERE resource_id = $1 AND action = $2`, [shopId, SHOP_SETUP_AUDIT_ACTIONS.autoActivated]),
    events: await count(owners.pool, `SELECT 1 FROM app.outbox_events WHERE resource_id = $1 AND event_type = $2`, [shopId, SHOP_ACTIVATED_EVENT_TYPE]),
  });

  it.each(['approve', 'reject'] as const)('quán mới chỉ có một món chờ duyệt, Admin %s: chỉ duyệt mới kích hoạt quán, chạy lại cùng khoá không kích hoạt lần nữa', async (action) => {
    await setSwitch(true);
    await addTerm('WATCH', 'rượu');
    const who = await createShopOwner(owners);
    await completeSetup(owners, who, { dish: false });
    const created = await createItemWithPicture(owners, who.token, dish(`Ốc rượu kích hoạt ${action}`));
    expect(created.status).toBe(201);
    const item = dataOf(created).item as Record<string, unknown>;
    expect(item).toMatchObject({ status: 'HIDDEN', moderation_state: 'PENDING_REVIEW' });
    expect(await activationState(who.shopId)).toEqual({ activated: false, audits: 0, events: 0 });

    const key = randomUUID();
    const body = { expected_version: Number(item.version), ...(action === 'reject' ? { reason: 'Không phù hợp' } : {}) };
    const expected = action === 'approve' ? { activated: true, audits: 1, events: 1 } : { activated: false, audits: 0, events: 0 };
    for (let attempt = 0; attempt < 2; attempt += 1) {
      expect((await adminPost(`/menu-moderation/items/${String(item.item_id)}/${action}`, body, key)).status).toBe(200);
      expect(await activationState(who.shopId)).toEqual(expected);
    }
  });

  it.each(['approve', 'reject'] as const)('Admin %s: lặp đúng phiên bản trước quyết định nhận changed:false, món đã đổi tiếp thì mọi phiên bản đều 409 và không ghi gì thêm', async (action) => {
    await setSwitch(true);
    await addTerm('WATCH', 'rượu');
    const who = await freshOwner();
    const pending = await createFor(who, `Ốc rượu lặp ${action}`);
    const itemId = String(pending.item_id);
    const version = Number(pending.version);
    const send = (expectedVersion: number, key: string = randomUUID()): Promise<AdminResponse> =>
      adminPost(`/menu-moderation/items/${itemId}/${action}`, { expected_version: expectedVersion, ...(action === 'reject' ? { reason: 'Không phù hợp' } : {}) }, key);

    expect(adminData(await send(version))).toMatchObject({ changed: true, version: version + 1 });
    const repeated = await send(version);
    expect(repeated.status).toBe(200);
    expect(adminData(repeated)).toMatchObject({ changed: false, version: version + 1 });
    const ahead = await send(version + 1);
    expect([ahead.status, adminErrorCode(ahead)]).toEqual([409, 'VERSION_CONFLICT']);

    const repriced = await updateItem(owners, who.token, itemId, { ...dish(`Ốc rượu lặp ${action}`, { price_vnd: 66000 }), expected_version: version + 1 });
    expect(dataOf(repriced).item).toMatchObject({ version: version + 2, price_vnd: 66000 });
    const audits = await auditCount(itemId);
    const events = await eventCount(itemId);
    const reconcile = jest.spyOn(admin.running.app.get(ShopActivation, { strict: false }), 'reconcile');
    try {
      for (const stale of [version, version + 1, version + 2]) {
        const late = await send(stale);
        expect([stale, late.status, adminErrorCode(late)]).toEqual([stale, 409, 'VERSION_CONFLICT']);
      }
      expect(reconcile).not.toHaveBeenCalled();
    } finally {
      reconcile.mockRestore();
    }
    expect(await auditCount(itemId)).toBe(audits);
    expect(await eventCount(itemId)).toBe(events);
  });

  it('chỉ lượt duyệt có thay đổi mới gọi đánh giá kích hoạt quán đúng một lần; từ chối, changed:false và chạy lại cùng khoá không gọi', async () => {
    await setSwitch(true);
    await addTerm('WATCH', 'rượu');
    const who = await freshOwner();
    const shown = await createFor(who, 'Ốc rượu gọi hiện');
    const hiddenCreated = await createFor(who, 'Ốc rượu gọi ẩn');
    const hidden = dataOf(await itemAction(owners, who.token, String(hiddenCreated.item_id), 'hide', Number(hiddenCreated.version))).item as Record<string, unknown>;
    const refused = await createFor(who, 'Ốc rượu gọi từ chối');
    const reconcile = jest.spyOn(admin.running.app.get(ShopActivation, { strict: false }), 'reconcile');
    const calls = async (send: () => Promise<AdminResponse>): Promise<unknown[][]> => {
      reconcile.mockClear();
      expect((await send()).status).toBe(200);
      return reconcile.mock.calls.map((call) => [call[1], call[3]]);
    };
    try {
      const key = randomUUID();
      expect(await calls(() => approveItem(shown, key))).toEqual([[who.shopId, 'menu_change']]);
      expect(await calls(() => approveItem(shown, key))).toEqual([]);
      expect(await calls(() => approveItem(shown))).toEqual([]);
      expect(await calls(() => approveItem(hidden))).toEqual([[who.shopId, 'menu_change']]);
      expect(await calls(() => adminPost(`/menu-moderation/items/${String(refused.item_id)}/reject`, { expected_version: Number(refused.version), reason: 'Không phù hợp' }))).toEqual([]);
    } finally {
      reconcile.mockRestore();
    }
    expect((await itemRow(String(hidden.item_id))).status).toBe('HIDDEN');
    expect((await itemRow(String(shown.item_id))).status).toBe('VISIBLE');
  });

  it('quản lý từ khoá: thêm trùng không tạo thêm, xoá có audit, chưa đăng nhập bị chặn', async () => {
    const first = await adminPost('/menu-moderation/terms', { kind: 'WATCH', term: 'Thuốc lá' });
    const dup = await adminPost('/menu-moderation/terms', { kind: 'WATCH', term: 'THUOC LA' });
    expect(adminData(first)).toMatchObject({ created: true });
    expect(adminData(dup)).toMatchObject({ created: false });
    const terms = adminData(await adminGet('/menu-moderation/terms')).terms as { term_id: string; term: string }[];
    const target = terms.find((entry) => entry.term === 'Thuốc lá') as { term_id: string };
    expect((await adminPost(`/menu-moderation/terms/${target.term_id}/remove`, {})).status).toBe(200);
    expect((await adminPost(`/menu-moderation/terms/${target.term_id}/remove`, {})).status).toBe(404);
    expect(await count(owners.pool, `SELECT 1 FROM app.audit_logs WHERE resource_id = $1 AND action = 'admin.menu_term.remove.v1' AND outcome = 'SUCCESS'`, [target.term_id])).toBe(1);
    const anonymous = await admin.call('GET', '/menu-moderation/pending', { basePath: BASE });
    expect(anonymous.status).toBe(401);
  });
});
