import { withoutMarketLinks } from './support/market-isolation';
import { randomBytes, randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from '@jest/globals';
import { AdminApp, adminData, adminErrorCode, AdminResponse, sessionCookies, startAdminApp } from './support/admin-fixtures';
import { api, AuthApp, countRows, createServiceArea, dataOf, startAuthApp } from './support/auth-fixtures';
import { ActivatedAdmin, activatedAdmin, getAs, permission, postAs, systemLoginOf } from './support/m12-fixtures';
import { systemSession, SystemSession } from './support/provisioning-fixtures';
import { SystemSettingsRepository } from '../../apps/backend/src/admin/system-settings/system-settings-repository';
import { AccountResult, EINVOICE_CLIENT, EinvoiceClient, UsageResult } from '../../apps/backend/src/integrations/einvoice/einvoice-client';
import { vietnamShortYear } from '../../apps/backend/src/integrations/einvoice/einvoice-series';

const tag = randomBytes(3).toString('hex').toUpperCase();
type Json = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

class GatedSystemSettingsRepository extends SystemSettingsRepository {
  #gate: { reached: () => void; open: Promise<void> } | undefined;
  #readGate: { reached: () => void; open: Promise<void> } | undefined;

  holdNextReader(): { reached: Promise<void>; release: () => void } {
    let reached!: () => void;
    let release!: () => void;
    const reachedP = new Promise<void>((resolve) => (reached = resolve));
    const open = new Promise<void>((resolve) => (release = resolve));
    this.#readGate = { reached, open };
    return { reached: reachedP, release };
  }

  override async readAll(...args: Parameters<SystemSettingsRepository['readAll']>): ReturnType<SystemSettingsRepository['readAll']> {
    const states = await super.readAll(...args);
    const gate = this.#readGate;
    this.#readGate = undefined;
    if (gate !== undefined) {
      gate.reached();
      await gate.open;
    }
    return states;
  }

  holdNextWriter(): { reached: Promise<void>; release: () => void } {
    let reached!: () => void;
    let release!: () => void;
    const reachedP = new Promise<void>((resolve) => (reached = resolve));
    const open = new Promise<void>((resolve) => (release = resolve));
    this.#gate = { reached, open };
    return { reached: reachedP, release };
  }

  override async lockAll(...args: Parameters<SystemSettingsRepository['lockAll']>): ReturnType<SystemSettingsRepository['lockAll']> {
    const states = await super.lockAll(...args);
    const gate = this.#gate;
    this.#gate = undefined;
    if (gate !== undefined) {
      gate.reached();
      await gate.open;
    }
    return states;
  }
}
const gatedSettings = new GatedSystemSettingsRepository();
const okAccount = async (): Promise<AccountResult> => ({ kind: 'OK', account: { active: true, taxApprovedDate: '2026-04-20', templates: [{ templateCode: '1', invoiceSeries: `C${vietnamShortYear(Date.now())}TSE` }] } });
const okUsage = async (): Promise<UsageResult> => ({ kind: 'OK', quotaRemaining: 534 });
const sepay: { account: () => Promise<AccountResult>; usage: () => Promise<UsageResult> } = {
  account: okAccount,
  usage: okUsage,
};
const sepayCalls = { count: 0 };
const sepayClient = {
  authorize: async () => null,
  create: async () => ({ kind: 'NOT_SENT' }),
  checkCreation: async () => ({ kind: 'UNKNOWN', code: 'HTTP_404' }),
  lookup: async () => ({ kind: 'UNKNOWN', code: 'HTTP_503' }),
  account: () => ((sepayCalls.count += 1), sepay.account()),
  usage: () => ((sepayCalls.count += 1), sepay.usage()),
} as EinvoiceClient;
const pause = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

describe('M12-D — central configuration', () => {
  let admin: AdminApp;
  let system: SystemSession;
  let viewer: ActivatedAdmin;
  const startedAt = Date.now() - 1000;
  const code = (response: AdminResponse): { status: number; code: string | undefined } => ({ status: response.status, code: adminErrorCode(response) });

  beforeAll(async () => {
    admin = await startAdminApp({ activationDisabledTest: true, overrides: [{ provide: SystemSettingsRepository, useValue: gatedSettings }, { provide: EINVOICE_CLIENT, useValue: sepayClient }] });
    system = await systemSession(admin);
    viewer = await activatedAdmin(admin, system, [permission('DRIVER')], `Xem cấu hình ${tag}`);
  });

  afterAll(async () => {
    try {
      await admin.pool.query(`DELETE FROM app.system_setting_changes`);
      await admin.pool.query(`DELETE FROM app.system_settings`);
      await admin.pool.query(`DELETE FROM app.shipper_wallet_parameter_changes`);
      await admin.pool.query(`UPDATE app.shipper_wallet_parameters SET updated_by = NULL`);
      await admin.pool.query(`ALTER TABLE app.order_parameter_changes DISABLE TRIGGER USER`);
      await admin.pool.query(`DELETE FROM app.order_parameter_changes`);
      await admin.pool.query(`ALTER TABLE app.order_parameter_changes ENABLE TRIGGER USER`);
      await admin.pool.query(`UPDATE app.order_parameters SET int_value = 5, version = 1, updated_by = NULL`);
    } finally {
      await admin.close();
    }
  });

  const groups = async (who = systemLoginOf(system)): Promise<Json> => adminData(await getAs(admin, who, '/config/groups')) as Json;
  const groupOf = async (key: string, who = systemLoginOf(system)): Promise<Json> => ((await groups(who)).groups as Json[]).find((g) => g.key === key) as Json;
  const valueOf = (group: Json, key: string): number | boolean => (group.values as Json[]).find((v) => v.key === key)?.value;
  const history = async (group: string): Promise<Json[]> => ((adminData(await getAs(admin, systemLoginOf(system), `/config/history?group=${group}&limit=100`)) as Json).items as Json[]).filter((i) => i.metadata && Date.parse(i.at) >= startedAt);

  const waitForSecondWriter = async (secondDone: () => boolean, boundMs = 20000): Promise<'waiting' | 'finished' | 'timeout'> => {
    const deadline = Date.now() + boundMs;
    while (Date.now() < deadline) {
      if (secondDone()) return 'finished';
      const blocked = await countRows(
        admin.pool,
        `SELECT 1 FROM pg_stat_activity WHERE datname = current_database() AND pid <> pg_backend_pid() AND wait_event_type = 'Lock' AND wait_event = 'advisory' AND query LIKE '%pg_advisory_xact_lock%'`,
      );
      if (blocked > 0) return 'waiting';
      await pause(20);
    }
    return 'timeout';
  };

  it('every administrator reads the ten groups from the owners; fixed rules are listed apart and have no edit; only SYSTEM is marked editable', async () => {
    const asAdmin = await groups(viewer.login);
    const asSystem = await groups();
    expect(asAdmin.editable).toBe(false);
    expect(asSystem.editable).toBe(true);
    expect((asSystem.groups as Json[]).map((g) => g.key)).toEqual(['security', 'shipper_wallet', 'delivery_policy', 'orders', 'notifications', 'market', 'ranking', 'remember_phone', 'menu_moderation', 'zalo_ordering', 'einvoice', 'map_gps', 'storage_backup']);
    const security = await groupOf('security');
    expect(security.values.map((v: Json) => v.key)).toEqual(['otp_registration_enabled', 'otp_password_reset_enabled', 'cooldown_seconds', 'max_wrong_attempts', 'phone_per_hour', 'phone_per_day', 'ip_per_hour', 'global_per_day']);
    expect(security.values.slice(2).map((v: Json) => [v.key, v.value])).toEqual([['cooldown_seconds', 60], ['max_wrong_attempts', 3], ['phone_per_hour', 20], ['phone_per_day', 100], ['ip_per_hour', 1000], ['global_per_day', 10000]]);
    expect(security.fixed_rules).toEqual([]);
    const policy = await groupOf('delivery_policy');
    expect(policy.fixed_rules.map((r: Json) => [r.key, r.value])).toEqual([['search_radius_m', 3000], ['search_window_minutes', 30]]);
    const map = await groupOf('map_gps');
    expect(map.values).toEqual([]);
    expect(map.edit).toBeNull();
    expect((await groupOf('shipper_wallet')).fixed_rules[0]).toMatchObject({ key: 'commission_vnd', value: 1000 });
    expect((await getAs(admin, undefined, '/config/groups')).status).toBe(401);
    expect(code(await getAs(admin, systemLoginOf(system), '/config/groups?x=1')).status).toBe(400);
    expect(code(await getAs(admin, systemLoginOf(system), '/config/history?group=nope')).status).toBe(400);
  });

  it('a change carries its reason into the audit row; ADMIN is refused; a stale version and a lost race are refused; the old screen (no reason) still works', async () => {
    const before = await groupOf('security');
    const body = { expected_version: before.version, otp_registration_enabled: !valueOf(before, 'otp_registration_enabled'), otp_password_reset_enabled: valueOf(before, 'otp_password_reset_enabled'), reason: 'Kiểm thử cấu hình' };
    expect(code(await postAs(admin, viewer.login, '/system-settings/phone-verification', body))).toEqual({ status: 403, code: 'ADMIN_FORBIDDEN' });
    expect(valueOf(await groupOf('security'), 'otp_registration_enabled')).toBe(valueOf(before, 'otp_registration_enabled'));
    for (const bad of [{ ...body, reason: '' }, { ...body, reason: 'x'.repeat(501) }, { ...body, extra: 1 }]) {
      expect(code(await postAs(admin, systemLoginOf(system), '/system-settings/phone-verification', bad)).code).toBe('ADMIN_INPUT_INVALID');
    }
    expect(before.version).toBe(0);
    const racers = await Promise.all(Array.from({ length: 8 }, (_, i) => postAs(admin, systemLoginOf(system), '/system-settings/phone-verification', { ...body, reason: `Người ghi ${i}` })));
    expect(racers.map((r) => r.status).sort()).toEqual([200, ...Array(7).fill(409)]);
    expect(racers.filter((r) => r.status === 409).map((r) => adminErrorCode(r))).toEqual(Array(7).fill('SYSTEM_SETTING_VERSION_CONFLICT'));
    const after = await groupOf('security');
    expect(after.version).toBeGreaterThan(before.version);
    expect(valueOf(after, 'otp_registration_enabled')).toBe(!valueOf(before, 'otp_registration_enabled'));
    expect(code(await postAs(admin, systemLoginOf(system), '/system-settings/phone-verification', body)).code).toBe('SYSTEM_SETTING_VERSION_CONFLICT');
    const entries = (await history('security')).filter((e) => e.metadata.setting_key === 'otp_registration_enabled');
    expect(entries[0]).toMatchObject({ group: 'security', actor_name: 'SYSTEM', metadata: { setting_key: 'otp_registration_enabled', old_value: valueOf(before, 'otp_registration_enabled'), new_value: !valueOf(before, 'otp_registration_enabled') } });
    expect(entries[0]?.metadata.reason).toMatch(/^(Kiểm thử cấu hình|Người ghi \d)$/);
    const revert = { expected_version: after.version, otp_registration_enabled: valueOf(before, 'otp_registration_enabled'), otp_password_reset_enabled: valueOf(after, 'otp_password_reset_enabled'), reason: 'Hoàn nguyên về giá trị cũ' };
    const key = randomUUID();
    expect((await postAs(admin, systemLoginOf(system), '/system-settings/phone-verification', revert, key)).status).toBe(200);
    expect((await postAs(admin, systemLoginOf(system), '/system-settings/phone-verification', revert, key)).status).toBe(200);
    const reverted = await groupOf('security');
    expect(reverted.version).toBeGreaterThan(after.version);
    expect(valueOf(reverted, 'otp_registration_enabled')).toBe(valueOf(before, 'otp_registration_enabled'));
    const all = (await history('security')).filter((e) => e.metadata.setting_key === 'otp_registration_enabled');
    expect(all.filter((e) => e.metadata.reason === 'Hoàn nguyên về giá trị cũ')).toHaveLength(1);
    expect(all.length).toBeGreaterThanOrEqual(2);
    const old = { expected_version: reverted.version, otp_registration_enabled: valueOf(reverted, 'otp_registration_enabled'), otp_password_reset_enabled: !valueOf(reverted, 'otp_password_reset_enabled') };
    expect((await postAs(admin, systemLoginOf(system), '/system-settings/phone-verification', old)).status).toBe(200);
    expect(await countRows(admin.pool, `SELECT 1 FROM app.audit_logs WHERE action = 'admin.system_setting.update.v1' AND metadata ? 'reason'`)).toBeGreaterThanOrEqual(2);
    expect((await postAs(admin, systemLoginOf(system), '/system-settings/phone-verification', { ...old, expected_version: (await groupOf('security')).version, otp_password_reset_enabled: valueOf(reverted, 'otp_password_reset_enabled') })).status).toBe(200);
  });

  it('wallet parameters: a new minimum applies to new requests and is in the history with its reason; the fixed commission stays out of every edit', async () => {
    const before = await groupOf('shipper_wallet');
    const topup = valueOf(before, 'topup_min_vnd') as number;
    const withdraw = valueOf(before, 'withdraw_min_vnd') as number;
    const change = { expected_version: before.version, topup_min_vnd: topup + 1000, withdraw_min_vnd: withdraw, reason: 'Tăng mức nạp tối thiểu' };
    expect(code(await postAs(admin, viewer.login, '/system-settings/shipper-wallet', change)).status).toBe(403);
    expect((await postAs(admin, systemLoginOf(system), '/system-settings/shipper-wallet', change)).status).toBe(200);
    expect(valueOf(await groupOf('shipper_wallet'), 'topup_min_vnd')).toBe(topup + 1000);
    const entry = (await history('shipper_wallet')).find((e) => e.metadata.reason === 'Tăng mức nạp tối thiểu');
    expect(entry?.metadata).toMatchObject({ param_key: 'topup_min_vnd', old_value: topup, new_value: topup + 1000 });
    expect(code(await postAs(admin, systemLoginOf(system), '/system-settings/shipper-wallet', { ...change, expected_version: (await groupOf('shipper_wallet')).version, commission_vnd: 5 })).code).toBe('ADMIN_INPUT_INVALID');
    const now = await groupOf('shipper_wallet');
    expect((await postAs(admin, systemLoginOf(system), '/system-settings/shipper-wallet', { expected_version: now.version, topup_min_vnd: topup, withdraw_min_vnd: withdraw, reason: 'Hoàn nguyên' })).status).toBe(200);
    expect((await groupOf('shipper_wallet')).version).toBeGreaterThan(now.version);
  });

  it('"Thời gian trả lời đề xuất phí" (Đơn hàng): default 5 minutes, only SYSTEM changes it (API too), only a positive whole number of minutes, audited with its reason, a stale screen is refused', async () => {
    const before = await groupOf('orders');
    expect(before).toMatchObject({ title: 'Đơn hàng', owner: 'M07', edit: { kind: 'ORDER', system_only: true, path: '/v1/admin/system-settings/order-parameters' } });
    expect(before.values).toEqual([{ key: 'fee_answer_minutes', label: 'Thời gian trả lời đề xuất phí', value: 5, unit: 'phút' }]);
    expect(before.fixed_rules.map((r: Json) => [r.key, r.value])).toEqual([['search_window_minutes', 30]]);
    const change = { expected_version: before.version, fee_answer_minutes: 8, reason: 'Khách trả lời chậm vào giờ cao điểm' };
    expect(code(await getAs(admin, viewer.login, '/system-settings/order-parameters')).status).toBe(200);
    expect(code(await postAs(admin, viewer.login, '/system-settings/order-parameters', change))).toEqual({ status: 403, code: 'ADMIN_FORBIDDEN' });
    expect(valueOf(await groupOf('orders'), 'fee_answer_minutes')).toBe(5);
    expect(code(await getAs(admin, undefined, '/system-settings/order-parameters')).status).toBe(401);
    for (const bad of [0, -3, 2.5, '8', null, 1441]) {
      expect(code(await postAs(admin, systemLoginOf(system), '/system-settings/order-parameters', { ...change, fee_answer_minutes: bad })).code).toBe('ADMIN_INPUT_INVALID');
    }
    expect(code(await postAs(admin, systemLoginOf(system), '/system-settings/order-parameters', { expected_version: before.version, reason: 'x' })).code).toBe('ADMIN_INPUT_INVALID');
    expect(code(await postAs(admin, systemLoginOf(system), '/system-settings/order-parameters', { ...change, other: 1 })).code).toBe('ADMIN_INPUT_INVALID');
    expect(valueOf(await groupOf('orders'), 'fee_answer_minutes')).toBe(5);
    const key = randomUUID();
    expect((await postAs(admin, systemLoginOf(system), '/system-settings/order-parameters', change, key)).status).toBe(200);
    expect((await postAs(admin, systemLoginOf(system), '/system-settings/order-parameters', change, key)).status).toBe(200);
    const after = await groupOf('orders');
    expect(valueOf(after, 'fee_answer_minutes')).toBe(8);
    expect(after.version).toBe(before.version + 1);
    expect(await countRows(admin.pool, `SELECT 1 FROM app.order_parameter_changes WHERE param_key = 'fee_answer_minutes' AND old_value = 5 AND new_value = 8`)).toBe(1);
    expect(await countRows(admin.pool, `SELECT 1 FROM app.audit_logs WHERE action = 'admin.order_parameters.update.v1' AND metadata->>'reason' = $1`, [change.reason])).toBe(1);
    const entry = (await history('orders')).find((e) => e.metadata.reason === change.reason);
    expect(entry).toMatchObject({ group: 'orders', actor_name: 'SYSTEM', metadata: { param_key: 'fee_answer_minutes', old_value: 5, new_value: 8 } });
    expect((await postAs(admin, systemLoginOf(system), '/system-settings/order-parameters', { ...change, expected_version: after.version })).status).toBe(200);
    expect((await groupOf('orders')).version).toBe(after.version);
    expect(code(await postAs(admin, systemLoginOf(system), '/system-settings/order-parameters', change)).code).toBe('ORDER_PARAMETER_VERSION_CONFLICT');
    expect((await postAs(admin, systemLoginOf(system), '/system-settings/order-parameters', { expected_version: after.version, fee_answer_minutes: 5, reason: 'Hoàn nguyên' })).status).toBe(200);
    expect(valueOf(await groupOf('orders'), 'fee_answer_minutes')).toBe(5);
  });

  it('a second writer on an empty group waits for the first and is refused (the first is held between its read and its write)', async () => {
    await admin.pool.query(`DELETE FROM app.system_setting_changes`);
    await admin.pool.query(`DELETE FROM app.system_settings`);
    const before = await groupOf('security');
    expect(before.version).toBe(0);
    const body = { expected_version: 0, otp_registration_enabled: false, otp_password_reset_enabled: true };
    const hold = gatedSettings.holdNextWriter();
    const first = postAs(admin, systemLoginOf(system), '/system-settings/phone-verification', { ...body, reason: 'Người ghi A' });
    let second: Promise<AdminResponse> | undefined;
    let secondDone = false;
    try {
      await hold.reached;
      second = postAs(admin, systemLoginOf(system), '/system-settings/phone-verification', { ...body, reason: 'Người ghi B' }).then((response) => {
        secondDone = true;
        return response;
      });
      expect(await waitForSecondWriter(() => secondDone)).toBe('waiting');
    } finally {
      hold.release();
    }
    const [a, b] = await Promise.all([first, second as Promise<AdminResponse>]);
    expect([a.status, b.status].sort()).toEqual([200, 409]);
    expect(code(a.status === 409 ? a : b).code).toBe('SYSTEM_SETTING_VERSION_CONFLICT');
    expect(valueOf(await groupOf('security'), 'otp_registration_enabled')).toBe(false);
    expect((await groupOf('security')).version).toBe(1);
  });

  it('only SYSTEM can enable the personal market and disable it again independently of ranking and OTP', async () => {
    await admin.pool.query(`DELETE FROM app.system_setting_changes WHERE setting_key IN ('market_enabled','market_moderation_enabled')`);
    await admin.pool.query(`DELETE FROM app.system_settings WHERE setting_key IN ('market_enabled','market_moderation_enabled')`);
    const client: AuthApp = await startAuthApp();
    try {
      const market = async (): Promise<Json> => dataOf(await api(client.running.baseUrl, 'GET', '/market/config'));
      const path = '/system-settings/market';
      expect(await market()).toEqual({ enabled: false });
      expect(await groupOf('market')).toMatchObject({
        version: 0,
        values: [
          { key: 'market_enabled', value: false },
          { key: 'market_moderation_enabled', value: false },
        ],
        edit: { kind: 'MARKET', system_only: true },
      });
      const change = { expected_version: 0, market_enabled: true, reason: 'Mở Chợ thử nghiệm' };
      expect(code(await postAs(admin, viewer.login, path, change)).status).toBe(403);
      expect(code(await postAs(admin, systemLoginOf(system), path, { ...change, ranking_enabled: true })).code).toBe('ADMIN_INPUT_INVALID');
      expect(code(await postAs(admin, systemLoginOf(system), path, { ...change, market_enabled: 'true' })).code).toBe('ADMIN_INPUT_INVALID');
      await withoutMarketLinks(client, async () => {
        expect(code(await postAs(admin, systemLoginOf(system), path, change))).toEqual({ status: 503, code: 'MARKET_STORAGE_UNAVAILABLE' });
        expect(await market()).toEqual({ enabled: false });
        expect(await groupOf('market')).toMatchObject({ version: 0 });
      });
      expect((await postAs(admin, systemLoginOf(system), path, change)).status).toBe(200);
      expect(code(await postAs(admin, systemLoginOf(system), path, change)).code).toBe('SYSTEM_SETTING_VERSION_CONFLICT');
      expect(await market()).toEqual({ enabled: true });
      expect((await history('market'))[0]).toMatchObject({
        group: 'market',
        actor_name: 'SYSTEM',
        metadata: { setting_key: 'market_enabled', old_value: false, new_value: true, reason: change.reason },
      });
      expect((await groupOf('security')).values.map((v: Json) => v.key)).not.toContain('market_enabled');
      expect(
        (
          await postAs(admin, systemLoginOf(system), path, {
            expected_version: 1,
            market_enabled: true,
            market_moderation_enabled: true,
            reason: 'Duyệt trước',
          })
        ).status,
      ).toBe(200);
      expect((await groupOf('market')).values[1]).toMatchObject({ value: true });
      expect(
        (
          await postAs(admin, systemLoginOf(system), path, {
            expected_version: 2,
            market_enabled: false,
            market_moderation_enabled: false,
            reason: 'Đóng Chợ',
          })
        ).status,
      ).toBe(200);
      expect(await market()).toEqual({ enabled: false });
    } finally {
      await client.close();
    }
  });

  it('market reports exclude private pickup data and require a versioned SYSTEM decision with an audit reason', async () => {
    const path = '/system-settings/market-reports';
    const id = randomUUID();
    const area = await createServiceArea(admin.pool);
    const body = { listing_id: id, expected_version: 1, block: true, reason: 'Tin vi phạm quy định' };
    try {
      await admin.pool.query(
        `INSERT INTO app.market_listings(id,seller,seller_name,area_id,pickup,title,category,description,unit,price,image,state,expires_at)
           VALUES ($1,$2,'Mai',$3,'{"address":"private-pickup"}','Dâu vườn','produce','500 g','hộp',45000,$4,'pending',now()+interval '1 day')`,
        [id, viewer.userId, area, Buffer.from('test')],
      );
      const image = path + '/' + id + '/image';
      expect((await getAs(admin, viewer.login, image)).status).toBe(403);
      expect((await getAs(admin, systemLoginOf(system), image)).status).toBe(200);
      expect(adminData(await getAs(admin, systemLoginOf(system), path)).items).toContainEqual(
        expect.objectContaining({ id, state: 'pending', reports: 0 }),
      );
      expect((await postAs(admin, systemLoginOf(system), path, { ...body, block: false, reason: 'Duyệt tin' })).status).toBe(200);
      expect(await countRows(admin.pool, "SELECT 1 FROM app.market_listings WHERE id=$1 AND state='active'", [id])).toBe(1);
      body.expected_version = 2;
      await admin.pool.query("INSERT INTO app.market_marks(user_id,listing_id,report) VALUES ($1,$2,'review')", [system.account.userId, id]);
      expect((await getAs(admin, viewer.login, path)).status).toBe(403);
      const reports = adminData(await getAs(admin, systemLoginOf(system), path)) as Json;
      expect(reports.items).toContainEqual(expect.objectContaining({ id, reports: 1, version: 2 }));
      expect(JSON.stringify(reports)).not.toContain('private-pickup');
      expect((await postAs(admin, viewer.login, path, body)).status).toBe(403);
      expect((await postAs(admin, systemLoginOf(system), path, { ...body, reason: '' })).status).toBe(400);
      const key = randomUUID();
      expect((await postAs(admin, systemLoginOf(system), path, body, key)).status).toBe(200);
      expect((await postAs(admin, systemLoginOf(system), path, body, key)).status).toBe(200);
      expect((await postAs(admin, systemLoginOf(system), path, body)).status).toBe(409);
      expect(await countRows(admin.pool, "SELECT 1 FROM app.market_listings WHERE id=$1 AND state='blocked'", [id])).toBe(1);
      expect(
        await countRows(admin.pool, "SELECT 1 FROM app.audit_logs WHERE resource_id=$1 AND metadata->>'reason'=$2", [id, body.reason]),
      ).toBe(1);
    } finally {
      await admin.pool.query('DELETE FROM app.market_marks WHERE listing_id=$1', [id]);
      await admin.pool.query('DELETE FROM app.market_listings WHERE id=$1', [id]);
    }
  });

  it('the ranking switch is off without a row, only SYSTEM turns it on, and the public ranking follows it', async () => {
    await admin.pool.query(`DELETE FROM app.system_setting_changes`);
    await admin.pool.query(`DELETE FROM app.system_settings`);
    const client: AuthApp = await startAuthApp();
    try {
      const rankings = async (): Promise<Json> => dataOf(await api(client.running.baseUrl, 'GET', `/discovery/rankings?area_id=${randomUUID()}&limit=1`));
      expect(await rankings()).toEqual({ enabled: false, dishes: [], next_refresh_ms: null });
      const before = await groupOf('ranking');
      expect(before).toMatchObject({ version: 0, values: [{ key: 'ranking_enabled', value: false }], edit: { kind: 'RANKING' } });
      const change = { expected_version: 0, ranking_enabled: true, reason: 'Mở bảng xếp hạng' };
      expect(code(await postAs(admin, viewer.login, '/system-settings/ranking', change)).status).toBe(403);
      expect(code(await postAs(admin, systemLoginOf(system), '/system-settings/ranking', { ...change, otp_registration_enabled: false })).code).toBe('ADMIN_INPUT_INVALID');
      expect((await postAs(admin, systemLoginOf(system), '/system-settings/ranking', change)).status).toBe(200);
      expect(code(await postAs(admin, systemLoginOf(system), '/system-settings/ranking', change)).code).toBe('SYSTEM_SETTING_VERSION_CONFLICT');
      expect(await rankings()).toMatchObject({ enabled: true, dishes: [] });
      expect((await history('ranking'))[0]).toMatchObject({ group: 'ranking', actor_name: 'SYSTEM', metadata: { setting_key: 'ranking_enabled', old_value: false, new_value: true, reason: change.reason } });
      const security = await groupOf('security');
      expect(security.version).toBe(0);
      expect(security.values.map((v: Json) => v.key)).not.toContain('ranking_enabled');
      const phone = adminData(await getAs(admin, systemLoginOf(system), '/system-settings/phone-verification')) as Json;
      expect(phone.history).toEqual([]);
      expect((await postAs(admin, systemLoginOf(system), '/system-settings/ranking', { expected_version: 1, ranking_enabled: false, reason: 'Tắt' })).status).toBe(200);
      expect(await rankings()).toMatchObject({ enabled: false, dishes: [] });
    } finally {
      await client.close();
    }
  });
  it('the remember-phone switch is off without a row, only SYSTEM changes it, repeats and races stay consistent, and app-updates/check follows it', async () => {
    await admin.pool.query(`DELETE FROM app.system_setting_changes`);
    await admin.pool.query(`DELETE FROM app.system_settings`);
    const client: AuthApp = await startAuthApp();
    try {
      const flag = async (): Promise<unknown> => (dataOf(await api(client.running.baseUrl, 'GET', '/app-updates/check?component=FOOD')) as Json).remember_phone_enabled;
      expect(await flag()).toBe(false);
      expect(await groupOf('remember_phone')).toMatchObject({ version: 0, values: [{ key: 'remember_phone_enabled', value: false }], edit: { kind: 'REMEMBER_PHONE' } });
      const change = { expected_version: 0, remember_phone_enabled: true, reason: 'Mở ghi nhớ SĐT' };
      expect(code(await postAs(admin, viewer.login, '/system-settings/remember-phone', change)).status).toBe(403);
      expect(code(await postAs(admin, systemLoginOf(system), '/system-settings/remember-phone', { ...change, ranking_enabled: true })).code).toBe('ADMIN_INPUT_INVALID');
      expect(await flag()).toBe(false);
      const results = await Promise.all([
        postAs(admin, systemLoginOf(system), '/system-settings/remember-phone', change),
        postAs(admin, systemLoginOf(system), '/system-settings/remember-phone', change),
      ]);
      expect(results.map((r) => r.status).sort()).toEqual([200, 409]);
      expect(await flag()).toBe(true);
      expect((await groupOf('remember_phone')).version).toBe(1);
      expect((await postAs(admin, systemLoginOf(system), '/system-settings/remember-phone', { expected_version: 1, remember_phone_enabled: true, reason: 'Lặp lại' })).status).toBe(200);
      expect((await groupOf('remember_phone')).version).toBe(1);
      expect(await countRows(admin.pool, `SELECT 1 FROM app.system_setting_changes WHERE setting_key = 'remember_phone_enabled'`)).toBe(1);
      expect((await history('remember_phone'))[0]).toMatchObject({ group: 'remember_phone', actor_name: 'SYSTEM', metadata: { setting_key: 'remember_phone_enabled', old_value: false, new_value: true, reason: change.reason } });
      expect((await postAs(admin, systemLoginOf(system), '/system-settings/remember-phone', { expected_version: 1, remember_phone_enabled: false, reason: 'Tắt' })).status).toBe(200);
      expect(await flag()).toBe(false);
    } finally {
      await client.close();
    }
  });
  it('the e-invoice switch turns on only after the SePay check passes, always turns off, keeps its start time when set again and survives races', async () => {
    await admin.pool.query(`DELETE FROM app.system_setting_changes`);
    await admin.pool.query(`DELETE FROM app.system_settings`);
    const keys = { EINVOICE_CLIENT_ID: 'int-client', EINVOICE_CLIENT_SECRET: 'int-secret', EINVOICE_PROVIDER_ACCOUNT_ID: 'int-provider' };
    const saved = Object.fromEntries(Object.keys(keys).map((name) => [name, process.env[name]]));
    const path = '/system-settings/einvoice';
    const login = () => systemLoginOf(system);
    const turn = (enabled: boolean, version: number, key?: string): Promise<AdminResponse> => postAs(admin, login(), path, { expected_version: version, einvoice_enabled: enabled, reason: 'Thử' }, key);
    const startedMs = async (): Promise<number> => Number((await admin.pool.query(`SELECT (extract(epoch FROM updated_at) * 1000)::bigint::text AS ms FROM app.system_settings WHERE setting_key = 'einvoice_enabled'`)).rows[0].ms);
    const changes = (): Promise<number> => countRows(admin.pool, `SELECT 1 FROM app.system_setting_changes WHERE setting_key = 'einvoice_enabled'`);
    const reasonOf = (response: AdminResponse): unknown => ((JSON.parse(response.text) as Json).error as Json).details.reason;
    try {
      expect(await groupOf('einvoice')).toMatchObject({ version: 0, values: [{ key: 'einvoice_enabled', value: false }], edit: { kind: 'EINVOICE', system_only: true } });
      expect(code(await turn(true, 0)).status).toBe(409);
      expect(code(await postAs(admin, viewer.login, path, { expected_version: 0, einvoice_enabled: true, reason: 'Thử' })).status).toBe(403);
      expect(code(await postAs(admin, login(), path, { expected_version: 0, einvoice_enabled: true, reason: 'Thử', extra: 1 })).code).toBe('ADMIN_INPUT_INVALID');
      const missing = await turn(true, 0);
      expect(code(missing)).toEqual({ status: 409, code: 'EINVOICE_NOT_READY' });
      expect(reasonOf(missing)).toBe('NOT_CONFIGURED_EINVOICE_CLIENT_ID');
      Object.assign(process.env, keys);
      sepay.account = async () => ({ kind: 'UNKNOWN', code: 'TOKEN_HTTP_401' });
      const refused = await turn(true, 0);
      expect(code(refused)).toEqual({ status: 409, code: 'EINVOICE_NOT_READY' });
      expect(reasonOf(refused)).toBe('SEPAY_TOKEN_HTTP_401');
      expect(JSON.stringify(refused.text)).not.toMatch(/int-secret|int-client/);
      sepay.account = async () => {
        throw new Error('ECONNRESET');
      };
      expect(reasonOf(await turn(true, 0))).toBe('SEPAY_UNKNOWN');
      sepay.account = async () => ({ kind: 'OK', account: { active: true, taxApprovedDate: '2026-04-20', templates: [] } });
      expect(reasonOf(await turn(true, 0))).toBe('SERIES_NOT_FOUND');
      expect((await groupOf('einvoice')).version).toBe(0);
      expect(await changes()).toBe(0);
      expect(await countRows(admin.pool, `SELECT 1 FROM app.system_settings WHERE setting_key = 'einvoice_enabled'`)).toBe(0);

      sepay.account = okAccount;
      sepay.usage = async () => ({ kind: 'OK', quotaRemaining: 0 });
      expect(reasonOf(await turn(true, 0))).toBe('QUOTA_EXHAUSTED');
      sepay.usage = okUsage;

      const first = await turn(true, 0);
      expect(first.status).toBe(200);
      expect(await groupOf('einvoice')).toMatchObject({ version: 1, values: [{ key: 'einvoice_enabled', value: true }] });
      const startedAt1 = await startedMs();
      await pause(30);
      expect((await turn(true, 1)).status).toBe(200);
      expect(await startedMs()).toBe(startedAt1);
      expect(await changes()).toBe(1);
      expect((await history('einvoice'))[0]).toMatchObject({ group: 'einvoice', actor_name: 'SYSTEM', metadata: { setting_key: 'einvoice_enabled', old_value: false, new_value: true, reason: 'Thử' } });

      const key = randomUUID();
      sepay.account = async () => {
        throw new Error('SePay is down');
      };
      expect(code(await turn(true, 1)).status).toBe(200);
      const first_off = await turn(false, 1, key);
      expect(first_off.status).toBe(200);
      expect(await turn(false, 1, key)).toMatchObject({ status: 200, text: first_off.text });
      expect((await groupOf('einvoice')).version).toBe(2);
      expect(await changes()).toBe(2);

      sepay.account = okAccount;
      await pause(30);
      const race = await Promise.all([turn(true, 2), turn(true, 2)]);
      expect(race.map((r) => r.status).sort()).toEqual([200, 409]);
      expect(await changes()).toBe(3);
      expect(await startedMs()).toBeGreaterThan(startedAt1);
      expect((await groupOf('einvoice')).version).toBe(3);

      const hold = gatedSettings.holdNextReader();
      const sneaking = turn(true, 4);
      await hold.reached;
      expect((await turn(false, 3)).status).toBe(200);
      hold.release();
      expect(code(await sneaking)).toEqual({ status: 409, code: 'SYSTEM_SETTING_VERSION_CONFLICT' });
      expect(await groupOf('einvoice')).toMatchObject({ version: 4, values: [{ key: 'einvoice_enabled', value: false }] });

      const attempts: Array<[string, unknown]> = [
        [path, { expected_version: 4, einvoice_enabled: true, reason: 'Thử' }],
        ['/system-settings/einvoice-check', {}],
      ];
      sepayCalls.count = 0;
      for (const [target, body] of attempts) {
        const call = (options: Record<string, unknown>): Promise<AdminResponse> => admin.call('POST', target, { basePath: '/v1/admin', body, headers: { 'idempotency-key': randomUUID() }, ...options });
        const who = login();
        expect(code(await call({ cookies: sessionCookies(who) })).code).toBe('ADMIN_CSRF_INVALID');
        expect(code(await call({ cookies: sessionCookies(who), csrf: 'wrong-token' })).code).toBe('ADMIN_CSRF_INVALID');
        expect(code(await call({ cookies: sessionCookies(who), csrf: who.csrf, origin: 'https://evil.example' })).code).toBe('ADMIN_CSRF_INVALID');
        expect(code(await call({ csrf: who.csrf })).code).toBe('ADMIN_SESSION_INVALID');
        expect(code(await call({ cookies: sessionCookies(viewer.login), csrf: viewer.login.csrf })).status).toBe(403);
      }
      expect(sepayCalls.count).toBe(0);
      expect((await groupOf('einvoice')).version).toBe(4);
      expect(await postAs(admin, login(), '/system-settings/einvoice-check', {})).toMatchObject({ status: 200 });
      expect(sepayCalls.count).toBeGreaterThan(0);
    } finally {
      for (const [name, value] of Object.entries(saved)) {
        if (value === undefined) delete process.env[name];
        else process.env[name] = value;
      }
    }
  });
  it('the Zalo ordering switch is off without a row, only SYSTEM changes it, repeats and races stay consistent, and zalo/config follows it', async () => {
    await admin.pool.query(`DELETE FROM app.system_setting_changes`);
    await admin.pool.query(`DELETE FROM app.system_settings`);
    const client: AuthApp = await startAuthApp();
    try {
      const flag = async (): Promise<unknown> => (dataOf(await api(client.running.baseUrl, 'GET', '/zalo/config')) as Json).ordering_enabled;
      expect(await flag()).toBe(false);
      expect(await groupOf('zalo_ordering')).toMatchObject({ version: 0, values: [{ key: 'zalo_ordering_enabled', value: false }], edit: { kind: 'ZALO_ORDERING' } });
      const change = { expected_version: 0, zalo_ordering_enabled: true, reason: 'Mở đặt hàng Zalo' };
      expect(code(await postAs(admin, viewer.login, '/system-settings/zalo-ordering', change)).status).toBe(403);
      expect(code(await postAs(admin, systemLoginOf(system), '/system-settings/zalo-ordering', { ...change, ranking_enabled: true })).code).toBe('ADMIN_INPUT_INVALID');
      expect(await flag()).toBe(false);
      const results = await Promise.all([
        postAs(admin, systemLoginOf(system), '/system-settings/zalo-ordering', change),
        postAs(admin, systemLoginOf(system), '/system-settings/zalo-ordering', change),
      ]);
      expect(results.map((r) => r.status).sort()).toEqual([200, 409]);
      expect(await flag()).toBe(true);
      expect((await groupOf('zalo_ordering')).version).toBe(1);
      expect((await postAs(admin, systemLoginOf(system), '/system-settings/zalo-ordering', { expected_version: 1, zalo_ordering_enabled: true, reason: 'Lặp lại' })).status).toBe(200);
      expect((await groupOf('zalo_ordering')).version).toBe(1);
      expect(await countRows(admin.pool, `SELECT 1 FROM app.system_setting_changes WHERE setting_key = 'zalo_ordering_enabled'`)).toBe(1);
      expect((await history('zalo_ordering'))[0]).toMatchObject({ group: 'zalo_ordering', actor_name: 'SYSTEM', metadata: { setting_key: 'zalo_ordering_enabled', old_value: false, new_value: true, reason: change.reason } });
      expect((await postAs(admin, systemLoginOf(system), '/system-settings/zalo-ordering', { expected_version: 1, zalo_ordering_enabled: false, reason: 'Tắt' })).status).toBe(200);
      expect(await flag()).toBe(false);
    } finally {
      await client.close();
    }
  });
});
