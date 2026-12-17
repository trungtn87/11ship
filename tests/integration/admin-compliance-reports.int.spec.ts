import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from '@jest/globals';
import { adminData } from './support/admin-fixtures';
import { changeGrant, purgeGrants, seedDelivery } from './support/m12-fixtures';
import { M11World } from './support/m11-harness';
import { shift, todayInVietnam } from '../../apps/backend/src/admin/compliance/calendar-engine';
import { snapshot } from '../../apps/backend/src/admin/compliance/report-model';

const path = '/compliance/reports';
const download = path + '/export';
type Report = ReturnType<typeof snapshot> & { can_export: boolean };

describe('administrative aggregates on PostgreSQL', () => {
  let world: M11World;
  beforeAll(async () => {
    world = await M11World.start({ admin: true, realFinance: true });
  });
  afterAll(async () => {
    if (world) {
      await purgeGrants(world.app.pool);
      await world.close();
    }
  });

  it('separates completed GMV from revenue, tracks commissions and does not mutate ledger or wallets', async () => {
    const sys = world.systemLogin();
    const today = todayInVietnam(Date.now());
    const query = path + '?from=' + shift(today, -1) + '&to=' + today;
    const load = async () => {
      const response = await world.adminGet(sys, query);
      expect(response.status).toBe(200);
      const report = adminData(response) as Report;
      const rows = report.sections.flatMap((s) => s.rows);
      const get = (key: string) => rows.find((r) => r.key === key)?.value;
      return { report, get };
    };
    const before = await load();
    const driver = await world.newShipper();
    const customer = await world.newCustomer();
    const id = await world.completed(driver, { goods_value_vnd: 50000, paid_vnd: 10000 });
    await world.linkToOrder(id, customer);
    const wallets = async () => (await world.app.pool.query(
      `SELECT (SELECT count(*) FROM app.wallet_ledger_entries) AS entries,
        (SELECT count(*) FROM app.shop_wallet_ledger_entries) AS shop_entries,
        (SELECT sum(balance_vnd) FROM app.shop_wallets) AS shop_balance,
        (SELECT sum(balance_vnd) FROM app.driver_wallets) AS balance,
        (SELECT sum(held_vnd) FROM app.driver_wallets) AS held`)).rows;
    const balance = await wallets();
    const after = await load();
    const delta = (key: string) => BigInt(after.get(key)!) - BigInt(before.get(key)!);
    expect(delta('created_goods')).toBe(50000n);
    expect(delta('gmv')).toBe(50000n);
    expect(delta('created')).toBe(1n);
    expect(delta('completed')).toBe(1n);
    expect(delta('direct')).toBe(0n);
    expect(delta('food')).toBe(1n);
    expect(delta('cod')).toBe(40000n);
    expect(delta('delivery_fees')).toBeGreaterThan(0n);
    expect(delta('estimated')).toBe(delta('delivery_fees') - delta('debited'));
    expect(after.get('revenue')).toBeNull();
    expect(after.get('withheld')).toBeNull();
    const body = { from: after.report.from, to: today, fingerprint: after.report.fingerprint, format: 'xlsx' };
    const exported = await world.adminPost(sys, download, body);
    expect(exported.status).toBe(200);
    expect(Buffer.from(String(adminData(exported).data), 'base64').readUInt32LE()).toBe(0x04034b50);
    expect(await wallets()).toEqual(balance);
  });

  it('counts a chain once, excludes midnight and guards CSV, stale data, replay and role revocation', async () => {
    const sys = world.systemLogin();
    const reader = await world.adminWith('BOTH', { review: false });
    const limited = await world.adminWith('DRIVER', { review: false });
    const day = '2021-03-17';
    const url = path + '?from=' + day + '&to=' + day;
    expect((await world.adminGet(undefined, path)).status).toBe(401);
    expect((await world.adminGet(reader, url)).status).toBe(403);
    expect((await world.adminGet(sys, url + '&app=SHOP')).status).toBe(400);
    for (const who of [reader, limited]) {
      for (const right of ['report.read', 'wallet.read', 'compliance.read', 'compliance.finance.read', 'report.export']) {
        expect((await changeGrant(world.admin!, world.system!, 'grant', who.userId, right, 0)).status).toBe(200);
      }
    }
    expect((await world.adminGet(limited, url)).status).toBe(403);
    const initial = adminData(await world.adminGet(reader, url)) as Report;
    expect(initial.can_export).toBe(false);
    const old = { from: day, to: day, format: 'csv', fingerprint: initial.fingerprint };
    expect((await world.adminPost(reader, download, old)).status).toBe(403);
    expect((await changeGrant(world.admin!, world.system!, 'grant', reader.userId, 'compliance.export', 0)).status).toBe(200);
    const base = { shopId: world.shop.shopId, userId: world.shop.userId };
    const root = await seedDelivery(world.app.pool, { ...base, state: 'search_stopped', createdAtIso: '2021-03-16T17:00:00Z' });
    await seedDelivery(world.app.pool, { ...base, previousDeliveryId: root, state: 'cancelled_by_system', createdAtIso: '2021-03-16T18:00:00Z' });
    await seedDelivery(world.app.pool, { ...base, createdAtIso: '2021-03-17T17:00:00Z' });
    expect((await world.adminPost(reader, download, old)).status).toBe(409);
    const report = adminData(await world.adminGet(reader, url)) as Report;
    expect(report.sections[0]!.rows).toEqual(expect.arrayContaining([
      expect.objectContaining({ key: 'created', value: '1' }), expect.objectContaining({ key: 'cancelled', value: '1' }),
    ]));
    const command = { ...old, fingerprint: report.fingerprint };
    const key = randomUUID();
    expect((await world.adminPost({ ...reader, csrf: 'invalid' }, download, command)).status).toBe(403);
    const first = await world.adminPost(reader, download, command, key);
    expect(first.status).toBe(200);
    const file = String(adminData(first).data);
    expect(Buffer.from(file, 'base64').toString('utf8')).toContain('Cần đối chiếu');
    expect(Buffer.from(file, 'base64').toString('utf8')).not.toContain('Fixture shop');
    expect(adminData(await world.adminPost(reader, download, command, key)).data === file).toBe(true);
    expect((await changeGrant(world.admin!, world.system!, 'revoke', reader.userId, 'compliance.export', 1)).status).toBe(200);
    expect((await world.adminPost(reader, download, command, key)).status).toBe(403);
    const logs = await world.app.pool.query("SELECT action FROM app.audit_logs WHERE resource_type = 'compliance_report' AND actor_id = $1", [reader.userId]);
    expect(logs.rows.filter((row) => row.action.endsWith('.csv.v1'))).toHaveLength(1);
    expect(logs.rows.some((row) => row.action.endsWith('.view.v1'))).toBe(true);
  });
});
