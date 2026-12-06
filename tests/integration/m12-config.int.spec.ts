import { randomBytes, randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from '@jest/globals';
import { AdminApp, adminData, adminErrorCode, AdminResponse, startAdminApp } from './support/admin-fixtures';
import { countRows } from './support/auth-fixtures';
import { ActivatedAdmin, activatedAdmin, getAs, permission, postAs, systemLoginOf } from './support/m12-fixtures';
import { systemSession, SystemSession } from './support/provisioning-fixtures';
import { SystemSettingsRepository } from '../../apps/backend/src/admin/system-settings/system-settings-repository';

// M12-D on a REAL PostgreSQL: the configuration hub reads the OWNERS' values (no second source), every administrator may read and only SYSTEM changes (the owner decides
// again), the change flow carries a reason into the owner's audit row, a stale screen is refused, two writers racing on one version have exactly one winner, and a revert
// is an ordinary new change (a new version) whose history keeps both. The history is the owners' own audit rows.

const tag = randomBytes(3).toString('hex').toUpperCase();
type Json = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

/**
 * The real repository, with one optional pause: the NEXT writer that reads the settings rows stops right after its read,
 * still inside its own transaction, until released. Every other call is the plain repository.
 */
class GatedSystemSettingsRepository extends SystemSettingsRepository {
  #gate: { reached: () => void; open: Promise<void> } | undefined;

  holdNextWriter(): { reached: Promise<void>; release: () => void } {
    let reached!: () => void;
    let release!: () => void;
    const reachedP = new Promise<void>((resolve) => (reached = resolve));
    const open = new Promise<void>((resolve) => (release = resolve));
    this.#gate = { reached, open };
    return { reached: reachedP, release };
  }

  override async lockAll(context: Parameters<SystemSettingsRepository['lockAll']>[0]): ReturnType<SystemSettingsRepository['lockAll']> {
    const states = await super.lockAll(context);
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
const pause = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

describe('M12-D — central configuration', () => {
  let admin: AdminApp;
  let system: SystemSession;
  let viewer: ActivatedAdmin;
  const startedAt = Date.now() - 1000;
  const code = (response: AdminResponse): { status: number; code: string | undefined } => ({ status: response.status, code: adminErrorCode(response) });

  beforeAll(async () => {
    admin = await startAdminApp({ activationDisabledTest: true, overrides: [{ provide: SystemSettingsRepository, useValue: gatedSettings }] });
    system = await systemSession(admin);
    viewer = await activatedAdmin(admin, system, [permission('DRIVER')], `Xem cấu hình ${tag}`);
  });

  afterAll(async () => {
    try {
      await admin.pool.query(`DELETE FROM app.system_setting_changes`);
      await admin.pool.query(`DELETE FROM app.system_settings`); // an absent row means the default
      await admin.pool.query(`DELETE FROM app.shipper_wallet_parameter_changes`);
      await admin.pool.query(`UPDATE app.shipper_wallet_parameters SET updated_by = NULL`);
      // The change log of the order parameters is append-only: lifted for this cleanup only, then the default (5 minutes, version 1) is back for the next suite.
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

  /**
   * Polls PostgreSQL until a writer is WAITING on the advisory lock of a settings group ('waiting'), or until the writer has already
   * finished ('finished', checked first on every round). The poll interval and the bound only pace and stop a hang: a pass or a fail
   * never depends on how long the runner takes.
   */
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

  it('every administrator reads the seven groups from the owners; fixed rules are listed apart and have no edit; only SYSTEM is marked editable', async () => {
    const asAdmin = await groups(viewer.login);
    const asSystem = await groups();
    expect(asAdmin.editable).toBe(false);
    expect(asSystem.editable).toBe(true);
    expect((asSystem.groups as Json[]).map((g) => g.key)).toEqual(['security', 'shipper_wallet', 'delivery_policy', 'orders', 'notifications', 'map_gps', 'storage_backup']);
    const security = await groupOf('security');
    expect(security.values.map((v: Json) => v.key)).toEqual(['otp_registration_enabled', 'otp_password_reset_enabled', 'cooldown_seconds', 'max_wrong_attempts', 'phone_per_hour', 'phone_per_day', 'ip_per_hour', 'global_per_day']);
    // Issue #117: the six SMS OTP limits are read from the PostgreSQL policy the application RUNS with; nothing in the security group is fixed any more.
    expect(security.values.slice(2).map((v: Json) => [v.key, v.value])).toEqual([['cooldown_seconds', 60], ['max_wrong_attempts', 3], ['phone_per_hour', 20], ['phone_per_day', 100], ['ip_per_hour', 1000], ['global_per_day', 10000]]);
    expect(security.fixed_rules).toEqual([]);
    const policy = await groupOf('delivery_policy');
    expect(policy.fixed_rules.map((r: Json) => [r.key, r.value])).toEqual([['search_radius_m', 3000], ['search_window_minutes', 30]]);
    const map = await groupOf('map_gps');
    expect(map.values).toEqual([]);
    expect(map.edit).toBeNull(); // nothing to edit: the rules are fixed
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
    // Writers racing on one version while NO settings row exists yet (the group's default state): exactly one wins, the rest are stale.
    expect(before.version).toBe(0);
    const racers = await Promise.all(Array.from({ length: 8 }, (_, i) => postAs(admin, systemLoginOf(system), '/system-settings/phone-verification', { ...body, reason: `Người ghi ${i}` })));
    expect(racers.map((r) => r.status).sort()).toEqual([200, ...Array(7).fill(409)]);
    expect(racers.filter((r) => r.status === 409).map((r) => adminErrorCode(r))).toEqual(Array(7).fill('SYSTEM_SETTING_VERSION_CONFLICT'));
    const after = await groupOf('security');
    expect(after.version).toBeGreaterThan(before.version);
    expect(valueOf(after, 'otp_registration_enabled')).toBe(!valueOf(before, 'otp_registration_enabled'));
    // Stale screen.
    expect(code(await postAs(admin, systemLoginOf(system), '/system-settings/phone-verification', body)).code).toBe('SYSTEM_SETTING_VERSION_CONFLICT');
    // The history shows who, when, before/after and the reason of the winner.
    const entries = (await history('security')).filter((e) => e.metadata.setting_key === 'otp_registration_enabled');
    expect(entries[0]).toMatchObject({ group: 'security', actor_name: 'SYSTEM', metadata: { setting_key: 'otp_registration_enabled', old_value: valueOf(before, 'otp_registration_enabled'), new_value: !valueOf(before, 'otp_registration_enabled') } });
    expect(entries[0]?.metadata.reason).toMatch(/^(Kiểm thử cấu hình|Người ghi \d)$/);
    // Revert = a new, ordinary change: a new version, both entries stay in the history.
    const revert = { expected_version: after.version, otp_registration_enabled: valueOf(before, 'otp_registration_enabled'), otp_password_reset_enabled: valueOf(after, 'otp_password_reset_enabled'), reason: 'Hoàn nguyên về giá trị cũ' };
    const key = randomUUID();
    expect((await postAs(admin, systemLoginOf(system), '/system-settings/phone-verification', revert, key)).status).toBe(200);
    expect((await postAs(admin, systemLoginOf(system), '/system-settings/phone-verification', revert, key)).status).toBe(200); // retry: answered, not applied twice
    const reverted = await groupOf('security');
    expect(reverted.version).toBeGreaterThan(after.version);
    expect(valueOf(reverted, 'otp_registration_enabled')).toBe(valueOf(before, 'otp_registration_enabled'));
    const all = (await history('security')).filter((e) => e.metadata.setting_key === 'otp_registration_enabled');
    expect(all.filter((e) => e.metadata.reason === 'Hoàn nguyên về giá trị cũ')).toHaveLength(1);
    expect(all.length).toBeGreaterThanOrEqual(2);
    // The older body without a reason is still accepted (the existing screen), and leaves no reason.
    const old = { expected_version: reverted.version, otp_registration_enabled: valueOf(reverted, 'otp_registration_enabled'), otp_password_reset_enabled: !valueOf(reverted, 'otp_password_reset_enabled') };
    expect((await postAs(admin, systemLoginOf(system), '/system-settings/phone-verification', old)).status).toBe(200);
    expect(await countRows(admin.pool, `SELECT 1 FROM app.audit_logs WHERE action = 'admin.system_setting.update.v1' AND metadata ? 'reason'`)).toBeGreaterThanOrEqual(2);
    // Restore the second switch for later suites.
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
    // The commission is a rule, not a parameter: no key of the wallet body can carry it.
    expect(code(await postAs(admin, systemLoginOf(system), '/system-settings/shipper-wallet', { ...change, expected_version: (await groupOf('shipper_wallet')).version, commission_vnd: 5 })).code).toBe('ADMIN_INPUT_INVALID');
    // Revert to the earlier value: a NEW version, same endpoint.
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
    // An ADMIN (even with every other right) reads but never writes, and the refused write changed nothing.
    expect(code(await getAs(admin, viewer.login, '/system-settings/order-parameters')).status).toBe(200);
    expect(code(await postAs(admin, viewer.login, '/system-settings/order-parameters', change))).toEqual({ status: 403, code: 'ADMIN_FORBIDDEN' });
    expect(valueOf(await groupOf('orders'), 'fee_answer_minutes')).toBe(5);
    expect(code(await getAs(admin, undefined, '/system-settings/order-parameters')).status).toBe(401);
    // Zero, negative, decimal, text, above the range, a missing or an extra field: refused, nothing stored.
    for (const bad of [0, -3, 2.5, '8', null, 1441]) {
      expect(code(await postAs(admin, systemLoginOf(system), '/system-settings/order-parameters', { ...change, fee_answer_minutes: bad })).code).toBe('ADMIN_INPUT_INVALID');
    }
    expect(code(await postAs(admin, systemLoginOf(system), '/system-settings/order-parameters', { expected_version: before.version, reason: 'x' })).code).toBe('ADMIN_INPUT_INVALID');
    expect(code(await postAs(admin, systemLoginOf(system), '/system-settings/order-parameters', { ...change, other: 1 })).code).toBe('ADMIN_INPUT_INVALID');
    expect(valueOf(await groupOf('orders'), 'fee_answer_minutes')).toBe(5);
    // SYSTEM changes it; a retry with the same key is answered, not applied twice.
    const key = randomUUID();
    expect((await postAs(admin, systemLoginOf(system), '/system-settings/order-parameters', change, key)).status).toBe(200);
    expect((await postAs(admin, systemLoginOf(system), '/system-settings/order-parameters', change, key)).status).toBe(200);
    const after = await groupOf('orders');
    expect(valueOf(after, 'fee_answer_minutes')).toBe(8);
    expect(after.version).toBe(before.version + 1);
    expect(await countRows(admin.pool, `SELECT 1 FROM app.order_parameter_changes WHERE param_key = 'fee_answer_minutes' AND old_value = 5 AND new_value = 8`)).toBe(1);
    // Audit and history: who, before / after and the reason.
    expect(await countRows(admin.pool, `SELECT 1 FROM app.audit_logs WHERE action = 'admin.order_parameters.update.v1' AND metadata->>'reason' = $1`, [change.reason])).toBe(1);
    const entry = (await history('orders')).find((e) => e.metadata.reason === change.reason);
    expect(entry).toMatchObject({ group: 'orders', actor_name: 'SYSTEM', metadata: { param_key: 'fee_answer_minutes', old_value: 5, new_value: 8 } });
    // The same value again is no change at all (no new version, no new log row); a stale screen is refused.
    expect((await postAs(admin, systemLoginOf(system), '/system-settings/order-parameters', { ...change, expected_version: after.version })).status).toBe(200);
    expect((await groupOf('orders')).version).toBe(after.version);
    expect(code(await postAs(admin, systemLoginOf(system), '/system-settings/order-parameters', change)).code).toBe('ORDER_PARAMETER_VERSION_CONFLICT');
    // Back to the default as an ordinary new change.
    expect((await postAs(admin, systemLoginOf(system), '/system-settings/order-parameters', { expected_version: after.version, fee_answer_minutes: 5, reason: 'Hoàn nguyên' })).status).toBe(200);
    expect(valueOf(await groupOf('orders'), 'fee_answer_minutes')).toBe(5);
  });

  // Deterministic lost-update check (no timing luck): the first writer is held between reading the group (version 0, no row yet) and
  // writing it. A second writer with the same expected version must WAIT for the first and then be refused, never succeed beside it.
  // The hold is not a sleep: the test waits until the second writer is observed blocked on the group's advisory lock.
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
      // Red on the old code: nothing is locked, so the second writer reads version 0 too and finishes while the first is still held,
      // and the outcome is 'finished' at once, never by elapsed time.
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
});
