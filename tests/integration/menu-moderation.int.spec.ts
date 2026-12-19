import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from '@jest/globals';
import { MenuImageJanitor } from '../../apps/backend/src/merchants/menu/menu-image-janitor';
import { AdminApp, adminData, adminErrorCode, AdminResponse, count, sessionCookies } from './support/admin-fixtures';
import { startAdminApp } from './support/admin-fixtures';
import { AuthApp, dataOf, startAuthApp } from './support/auth-fixtures';
import { createCategory, createItem, getMenu, itemAction, jpegBase64, publicShop, updateItem, uploadImage } from './support/menu-fixtures';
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

  const adminGet = (path: string): Promise<AdminResponse> => admin.call('GET', path, { basePath: BASE, cookies: sessionCookies(system.login) });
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
    expect((await adminPost('/menu-moderation/terms', { kind, term })).status).toBe(200);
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

  it('Admin từ chối bắt buộc có lý do; từ chối ghi lý do, giữ món ẩn; rồi duyệt sau đó bị 409', async () => {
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
    expect(adminErrorCode(flipped)).toBe('MENU_REVIEW_NOT_PENDING');
    expect(await count(owners.pool, `SELECT 1 FROM app.audit_logs WHERE resource_id = $1 AND action = 'admin.menu_review.reject.v1'`, [itemId])).toBe(1);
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

  it('sửa tên món đang hiện thành tên nghi ngờ: bản cũ vẫn hiện, bản mới chờ; chỉ sửa giá thì không cần duyệt', async () => {
    await addTerm('WATCH', 'rượu');
    const item = await created('Ốc luộc');
    const itemId = String(item.item_id);
    const first = await adminPost(`/menu-moderation/items/${itemId}/approve`, { expected_version: Number(item.version) });
    const visible = adminData(first);
    expect(visible).toMatchObject({ status: 'VISIBLE' });

    const priced = await updateItem(owners, owner.token, itemId, { ...dish('Ốc luộc'), price_vnd: 77000, expected_version: Number(visible.version) });
    expect(priced.status).toBe(200);
    expect(dataOf(priced).item).toMatchObject({ price_vnd: 77000, status: 'VISIBLE', moderation_state: 'APPROVED' });
    expect(await revisions(itemId)).toHaveLength(1);
    const afterPrice = dataOf(priced).item as Record<string, unknown>;

    const renamed = await updateItem(owners, owner.token, itemId, { ...dish('Ốc luộc rượu', { price_vnd: 77000 }), expected_version: Number(afterPrice.version) });
    expect(renamed.status).toBe(200);
    expect(dataOf(renamed).item).toMatchObject({ name: 'Ốc luộc', status: 'VISIBLE', moderation_state: 'PENDING_REVIEW' });
    expect(await publicNames(owner.shopId)).toContain('Ốc luộc');
    expect(await publicNames(owner.shopId)).not.toContain('Ốc luộc rượu');

    const current = dataOf(renamed).item as Record<string, unknown>;
    const approved = await adminPost(`/menu-moderation/items/${itemId}/approve`, { expected_version: Number(current.version) });
    expect(approved.status).toBe(200);
    expect(await publicNames(owner.shopId)).toContain('Ốc luộc rượu');
    expect(await publicNames(owner.shopId)).not.toContain('Ốc luộc');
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

  it('bật rồi tắt công tắc khi còn món Chờ duyệt: món vẫn không hiện cho đến khi Admin xử lý', async () => {
    const item = await created('Ốc tỏi');
    expect(item).toMatchObject({ moderation_state: 'PENDING_REVIEW' });
    await setSwitch(false);
    expect(await publicNames(owner.shopId)).not.toContain('Ốc tỏi');
    expect((await adminPost(`/menu-moderation/items/${String(item.item_id)}/approve`, { expected_version: Number(item.version) })).status).toBe(200);
    expect(await publicNames(owner.shopId)).toContain('Ốc tỏi');
    const afterOff = await created('Ốc bơ tỏi');
    expect(afterOff).toMatchObject({ status: 'VISIBLE', moderation_state: 'APPROVED' });
    await setSwitch(true);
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
