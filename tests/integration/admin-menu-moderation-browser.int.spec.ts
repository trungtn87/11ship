import { createHash, randomUUID, X509Certificate } from 'node:crypto';
import { ChildProcess } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from '@jest/globals';
import { foldTerm } from '../../apps/backend/src/merchants/menu/menu-moderation-policy';
import { ADMIN_ORIGIN, ADMIN_PASSWORD, AdminApp, adminData, count, rewindAcceptedStep, startAdminApp, totpNow } from './support/admin-fixtures';
import { begin, ok, post } from './support/activation-fixtures';
import { freePort, repoRoot, runScript, startFront } from './support/admin-web-harness';
import { AuthApp, dataOf, Phone, randomPhone, startAuthApp } from './support/auth-fixtures';
import { Browser, launchChrome, Page } from './support/cdp';
import { createCategory, createItem, updateItem, uploadImage } from './support/menu-fixtures';
import { createInvitation, createPayload, systemSession, SystemSession } from './support/provisioning-fixtures';
import { completeSetup, createShopOwner } from './support/shop-management-fixtures';

describe('admin menu moderation (real browser)', () => {
  let app: AdminApp;
  let owners: AuthApp;
  let system: SystemSession;
  let front: ChildProcess | undefined;
  let browser: Browser | undefined;
  let origin = '';
  let tlsDir = '';
  let admin: { phone: Phone; userId: string; secret: string };
  let editedId = '';
  let freshId = '';
  const shots: { name: string; data: Buffer }[] = [];

  async function activatedAdmin(): Promise<{ phone: Phone; userId: string; secret: string }> {
    const phone = randomPhone();
    app.track(phone.normalized);
    const permissions = [{ app: 'SHOP', can_view: true, can_review_profile: false, can_lock: false, can_manage_catalog: true }];
    const invitation = await createInvitation(app, system, createPayload(phone.local, { full_name: 'Quản trị Duyệt món', permissions }));
    const token = invitation.link.split('#t=')[1] as string;
    const session = await begin(app, { invitationId: invitation.invitationId, token, phone });
    ok(await post(app, '/password', session, { password: ADMIN_PASSWORD }));
    const secret = String(adminData(ok(await post(app, '/totp/enrollment', session))).secret);
    ok(await post(app, '/complete', session, { code: totpNow(secret) }));
    const found = await app.pool.query<{ user_id: string }>('SELECT user_id FROM app.users WHERE phone_normalized = $1', [phone.normalized]);
    return { phone, userId: (found.rows[0] as { user_id: string }).user_id, secret };
  }

  const setSwitch = async (on: boolean): Promise<void> => {
    await app.pool.query(
      `INSERT INTO app.system_settings (setting_key, bool_value, version, updated_by, updated_at)
       VALUES ('menu_moderation_enabled', $1, 1, $2::uuid, clock_timestamp())
       ON CONFLICT (setting_key) DO UPDATE SET bool_value = EXCLUDED.bool_value, version = app.system_settings.version + 1, updated_at = clock_timestamp()`,
      [on, system.account.userId],
    );
  };

  const cleanup = async (): Promise<void> => {
    await app.pool.query('DELETE FROM app.menu_item_revisions');
    await app.pool.query(`DELETE FROM app.system_setting_changes WHERE setting_key = 'menu_moderation_enabled'`);
    await app.pool.query(`DELETE FROM app.system_settings WHERE setting_key = 'menu_moderation_enabled'`);
    await app.pool.query('DELETE FROM app.menu_moderation_terms');
  };

  async function seed(): Promise<void> {
    const category = await createCategory(owners.pool, `Ốc duyệt ${randomUUID().slice(0, 4)}`, 'ACTIVE', 1);
    const owner = await createShopOwner(owners);
    await completeSetup(owners, owner, { categoryId: category });
    await setSwitch(true);
    await app.pool.query(
      `INSERT INTO app.menu_moderation_terms (term_id, kind, term, folded_term, created_by, created_at) VALUES ($1::uuid, 'WATCH', 'rượu', $3, $2::uuid, clock_timestamp())`,
      [randomUUID(), system.account.userId, foldTerm('rượu')],
    );
    const picture = readFileSync(join(repoRoot(), 'tests', 'fixtures', 'shop-logo-256.png')).toString('base64');
    const image = async (): Promise<string> => String(dataOf(await uploadImage(owners, owner.token, { content_type: 'image/png', data_base64: picture })).image_id);
    const dish = (name: string, extra: Record<string, unknown>): Record<string, unknown> => ({ name, price_vnd: 50000, category_id: category, image_id: null, ...extra });
    const make = async (name: string, extra: Record<string, unknown>): Promise<Record<string, unknown>> => dataOf(await createItem(owners, owner.token, dish(name, extra))).item as Record<string, unknown>;
    const selling = await make('Ốc luộc lá chanh', { description: 'Chấm mắm gừng', image_id: await image() });
    editedId = String(selling.item_id);
    await updateItem(owners, owner.token, editedId, { ...dish('Ốc hấp rượu', { price_vnd: 90000, description: 'Hấp rượu nếp', image_id: await image() }), expected_version: Number(selling.version) });
    freshId = String((await make('Sò nướng rượu', { description: 'Món của tuần' })).item_id);
  }

  const shot = async (page: Page, name: string): Promise<void> => {
    shots.push({ name, data: await page.screenshot() });
  };
  const press = (page: Page, text: string, within = 'document'): Promise<boolean> =>
    page.evaluate<boolean>(`(() => { const b = [...${within}.querySelectorAll('button')].find((x) => (x.textContent ?? '').trim() === ${JSON.stringify(text)} && !x.disabled); if (!b) return false; b.click(); return true; })()`);
  const rowOf = (name: string): string => `[...document.querySelectorAll('.table tbody tr')].find((tr) => tr.textContent.includes(${JSON.stringify(name)}))`;
  const shows = (page: Page, text: string): Promise<void> => page.waitFor(`document.body.innerText.includes(${JSON.stringify(text)})`);
  const state = async (itemId: string): Promise<Record<string, unknown>> =>
    (await app.pool.query('SELECT name, moderation_state FROM app.menu_items WHERE item_id = $1::uuid', [itemId])).rows[0] as Record<string, unknown>;

  beforeAll(async () => {
    runScript('admin-web-build.mjs');
    tlsDir = mkdtempSync(join(tmpdir(), 'admin-moderation-tls-'));
    runScript('admin-web-cert.mjs', [tlsDir, '1']);
    const certPath = join(tlsDir, 'cert.pem');
    const spki = new X509Certificate(readFileSync(certPath)).publicKey.export({ type: 'spki', format: 'der' });
    const port = await freePort();
    origin = `https://localhost:${String(port)}`;
    owners = await startAuthApp();
    app = await startAdminApp({ allowedOrigins: [origin, ADMIN_ORIGIN], activationDisabledTest: true });
    front = await startFront({
      ADMIN_WEB_PORT: String(port),
      ADMIN_WEB_HOST: 'localhost',
      ADMIN_WEB_BACKEND: app.running.baseUrl,
      ADMIN_WEB_TLS_CERT: certPath,
      ADMIN_WEB_TLS_KEY: join(tlsDir, 'key.pem'),
    });
    browser = await launchChrome(createHash('sha256').update(spki).digest('base64'));
    system = await systemSession(app);
    admin = await activatedAdmin();
    await cleanup();
    await seed();
  }, 300_000);

  afterAll(async () => {
    const out = join(repoRoot(), '.test-results', 'admin-moderation-shots');
    mkdirSync(out, { recursive: true });
    for (const entry of shots) {
      writeFileSync(join(out, `${entry.name}.webp`), entry.data);
    }
    await browser?.close();
    front?.kill();
    if (app !== undefined) {
      await cleanup();
    }
    await Promise.all([owners?.close(), app?.close()]);
    if (tlsDir !== '') {
      rmSync(tlsDir, { recursive: true, force: true });
    }
  });

  it('compares, rejects, approves, manages terms and warns when the switch is off', async () => {
    const page: Page = await (browser as Browser).newPage();
    await page.viewport(1280, 800, false);
    await app.clearLimits();
    await page.goto(`${origin}/`);
    await page.waitFor(`document.querySelector('#login-title')`);
    await page.fill('#phone', admin.phone.local);
    await page.fill('#password', ADMIN_PASSWORD);
    await page.pressEnter();
    await page.waitFor(`document.querySelector('#verify-title')`);
    await rewindAcceptedStep(app, admin.userId);
    await page.fill('#verify-code', totpNow(admin.secret));
    await page.pressEnter();
    await page.waitFor(`document.querySelector('a[href="/catalog/moderation"]')`);

    await page.goto(`${origin}/catalog/moderation`);
    await page.waitFor(`document.querySelectorAll('.table tbody tr').length === 2`);
    const edited = await page.evaluate<string[]>(`[...${rowOf('Ốc hấp rượu')}.querySelectorAll('td')].map((td) => td.textContent)`);
    expect(edited[1]).toContain('Ốc luộc lá chanh');
    expect(edited[1]).toContain('Chấm mắm gừng');
    expect(edited[2]).toContain('Hấp rượu nếp');
    expect(await page.evaluate<boolean>(`${rowOf('Sò nướng rượu')}.textContent.includes('Món mới')`)).toBe(true);
    await page.waitFor(`[...document.querySelectorAll('img.menu-thumb')].length === 2 && [...document.querySelectorAll('img.menu-thumb')].every((img) => img.complete && img.naturalWidth > 0)`);
    await shot(page, 'pending-desktop');

    expect(await press(page, 'Từ chối', rowOf('Sò nướng rượu'))).toBe(true);
    await page.waitFor(`document.querySelector('#moderation-reason')`);
    expect(await press(page, 'Từ chối', 'document.querySelector(".dialog")')).toBe(true);
    await shows(page, 'Nhập lý do.');
    await page.fill('#moderation-reason', 'Ảnh chưa đúng món');
    await shot(page, 'reject-dialog-desktop');
    expect(await press(page, 'Từ chối', 'document.querySelector(".dialog")')).toBe(true);
    await shows(page, 'Đã từ chối món.');
    expect(await state(freshId)).toMatchObject({ moderation_state: 'REJECTED' });

    await page.waitFor(`document.querySelectorAll('.table tbody tr').length === 1`);
    expect(await press(page, 'Duyệt', rowOf('Ốc hấp rượu'))).toBe(true);
    await page.waitFor(`document.querySelector('.dialog')`);
    expect(await press(page, 'Duyệt', 'document.querySelector(".dialog")')).toBe(true);
    await shows(page, 'Không có món chờ duyệt');
    expect(await state(editedId)).toEqual({ name: 'Ốc hấp rượu', moderation_state: 'APPROVED' });
    await shot(page, 'empty-desktop');

    await page.evaluate(`document.querySelector('#moderation-tab-terms').click()`);
    await page.waitFor(`document.querySelector('#term-BANNED')`);
    const banned = `document.querySelector('[data-kind="BANNED"]')`;
    await page.fill('#term-BANNED', 'thuốc lá');
    expect(await press(page, 'Thêm', banned)).toBe(true);
    await page.waitFor(`${banned}?.textContent.includes('thuốc lá')`);
    await page.fill('#term-BANNED', 'THUỐC LÁ');
    expect(await press(page, 'Thêm', banned)).toBe(true);
    await shows(page, 'Từ này đã có trong danh sách.');
    await shot(page, 'terms-desktop');
    expect(await press(page, 'Xóa', banned)).toBe(true);
    await page.waitFor(`document.querySelector('.dialog')`);
    expect(await press(page, 'Xóa', 'document.querySelector(".dialog")')).toBe(true);
    await shows(page, 'Đã xóa từ khóa.');
    expect(await count(app.pool, `SELECT 1 FROM app.menu_moderation_terms WHERE kind = 'BANNED'`)).toBe(0);

    await setSwitch(false);
    expect(await press(page, 'Làm mới')).toBe(true);
    await shows(page, 'Kiểm duyệt đang tắt');
    await page.viewport(390, 844, true);
    await page.waitFor(`document.querySelector('#term-BANNED')`);
    expect(await page.evaluate<boolean>(`document.documentElement.scrollWidth <= window.innerWidth + 1`)).toBe(true);
    await shot(page, 'terms-switch-off-mobile');
    expect(page.consoleErrors).toEqual([]);
    await page.close();
  }, 300_000);
});
