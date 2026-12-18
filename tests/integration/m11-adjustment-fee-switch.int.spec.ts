import { afterAll, beforeAll, describe, expect, it } from '@jest/globals';
import { adminData, adminErrorCode, AdminResponse } from './support/admin-fixtures';
import { dataOf } from './support/auth-fixtures';
import { AdminLogin, Json, M11World, Shipper } from './support/m11-harness';
import { WalletCommissionAdjustmentAdapter } from '../../apps/backend/src/finance/wallet/wallet-commission-adjustment.adapter';
import { WalletDriverPort } from '../../apps/backend/src/finance/wallet/wallet-driver-port';
import { DriverWalletService } from '../../apps/backend/src/finance/driver-wallet/driver-wallet-service';
import { DeliveryOfferReader } from '../../apps/backend/src/orders-delivery/delivery/delivery-ports';
import { DeliveryShipperService } from '../../apps/backend/src/orders-delivery/delivery/delivery-shipper-service';
import { AppConfig } from '../../apps/backend/src/platform/config/app-config';
import { ShipperFreeWindow } from '../../apps/backend/src/platform/config/shipper-free-window';

interface PendingCharge {
  readonly shipper: Shipper;
  readonly id: string;
  readonly adjustmentId: string;
  readonly amount: number;
}

describe('M11 + M04 — commission adjustment follows SHIPPER_FEE_ENABLED', () => {
  let on: M11World;
  let onSystem: AdminLogin;
  let waiting: PendingCharge;
  let fundedForOff: PendingCharge;

  beforeAll(async () => {
    on = await M11World.start({
      admin: true,
      realFinance: true,
      configOverride: { shipperFeeEnabled: true },
    });
    onSystem = on.systemLogin();
    waiting = await pendingChargeOnWorld(2_000);
    fundedForOff = await pendingChargeOnWorld(2_000);
    await on.topUp(waiting.shipper, 10_000);
    await on.topUp(fundedForOff.shipper, 10_000);
  });
  afterAll(async () => {
    await on.close();
  });

  const data = (r: AdminResponse): Json => {
    expect([r.status, r.text.slice(0, 300)]).toEqual([200, r.text.slice(0, 300)]);
    return adminData(r) as Json;
  };
  const q = (world: M11World, sql: string, values: unknown[] = []): Promise<Json[]> => world.app.pool.query(sql, values).then((r) => r.rows as Json[]);

  async function openFile(world: M11World, system: AdminLogin, shipper: Shipper): Promise<string> {
    const deliveryId = await world.completed(shipper);
    const created = await world.asShop('POST', '/shop/me/complaints', {
      category: 'MONEY_FEE',
      body: 'Hoa hồng sai',
      delivery_id: deliveryId,
    });
    expect(created.status).toBe(201);
    const c = dataOf(created).complaint as Json;
    const id = String(c.complaint_id);
    data(
      await world.adminPost(system, `/complaints/${id}/actions/receive`, {
        expected_version: Number(c.version),
      }),
    );
    return id;
  }
  const act = async (world: M11World, system: AdminLogin, id: string, action: string, over: Json): Promise<AdminResponse> => {
    const detail = data(await world.adminGet(system, `/complaints/${id}`));
    return world.adminPost(system, `/complaints/${id}/actions/${action}`, {
      expected_version: Number((detail.complaint as Json).version),
      ...over,
    });
  };
  const adjust = (world: M11World, system: AdminLogin, id: string, direction: string, amount: number): Promise<AdminResponse> =>
    act(world, system, id, 'adjust-commission', {
      direction,
      amount_vnd: amount,
      reason: 'Điều chỉnh hoa hồng',
      history_reviewed: false,
    });
  const retry = (world: M11World, system: AdminLogin, id: string): Promise<AdminResponse> =>
    act(world, system, id, 'retry-commission', {
      reason: 'Shipper đã nạp thêm',
    });
  const adjustmentRows = async (world: M11World, shipper: Shipper): Promise<number> =>
    Number(((await q(world, 'SELECT count(*)::int AS n FROM app.wallet_adjustments WHERE wallet_id = $1::uuid', [shipper.walletId]))[0] as Json).n);
  const snapshot = async (world: M11World, shipper: Shipper) => ({
    wallet: await world.wallet(shipper),
    ledger: await world.ledgerCount(shipper),
    adjustments: await adjustmentRows(world, shipper),
  });
  const lastLedgerKind = async (world: M11World, shipper: Shipper): Promise<string> =>
    String(((await q(world, 'SELECT entry_kind FROM app.wallet_ledger_entries WHERE wallet_id = $1::uuid ORDER BY sequence_no DESC LIMIT 1', [shipper.walletId]))[0] as Json).entry_kind);

  async function pendingChargeOnWorld(funds: number): Promise<PendingCharge> {
    const poor = await on.newShipper(funds);
    const id = await openFile(on, onSystem, poor);
    const wallet = await on.wallet(poor);
    const amount = wallet.balance - wallet.held + 1;
    const refused = data(await adjust(on, onSystem, id, 'CHARGE_TO_SHIPPER', amount));
    const row = (refused.adjustments as Json[])[0] as Json;
    expect(row).toMatchObject({
      status: 'PENDING_FINANCE',
      pending_reason: 'INSUFFICIENT_BALANCE',
    });
    return {
      shipper: poor,
      id,
      adjustmentId: String(row.adjustment_id),
      amount,
    };
  }

  it('ON: a charge within the available money posts an ADJUSTMENT_DEBIT, as before', async () => {
    const shipper = await on.newShipper(50_000);
    const id = await openFile(on, onSystem, shipper);
    const before = await snapshot(on, shipper);
    const done = data(await adjust(on, onSystem, id, 'CHARGE_TO_SHIPPER', 700));
    expect((done.adjustments as Json[])[0]).toMatchObject({
      direction: 'CHARGE_TO_SHIPPER',
      amount_vnd: 700,
      status: 'EXECUTED',
    });
    expect(await snapshot(on, shipper)).toEqual({
      wallet: {
        balance: before.wallet.balance - 700,
        held: before.wallet.held,
      },
      ledger: before.ledger + 1,
      adjustments: before.adjustments + 1,
    });
    expect(await lastLedgerKind(on, shipper)).toBe('ADJUSTMENT_DEBIT');
  });

  it('ON: a retry of a charge that once lacked money posts it exactly once once the wallet can pay', async () => {
    const f = waiting;
    const before = await snapshot(on, f.shipper);
    const done = data(await retry(on, onSystem, f.id));
    expect((done.adjustments as Json[])[0]).toMatchObject({
      adjustment_id: f.adjustmentId,
      direction: 'CHARGE_TO_SHIPPER',
      status: 'EXECUTED',
    });
    expect(await snapshot(on, f.shipper)).toEqual({
      wallet: {
        balance: before.wallet.balance - f.amount,
        held: before.wallet.held,
      },
      ledger: before.ledger + 1,
      adjustments: before.adjustments + 1,
    });
    expect(await lastLedgerKind(on, f.shipper)).toBe('ADJUSTMENT_DEBIT');
  });

  describe('after the switch is turned OFF on the same running app', () => {
    beforeAll(async () => {
      const free = new ShipperFreeWindow({ shipperFeeEnabled: false } as AppConfig);
      for (const holder of [WalletCommissionAdjustmentAdapter, WalletDriverPort, DeliveryOfferReader, DeliveryShipperService, DriverWalletService]) {
        Object.assign(on.app.running.app.get(holder as never), { free });
      }
    });

    it('OFF: a charge on a 0 VND order whose wallet could pay is refused with ADMIN_ACTION_NOT_ALLOWED and moves nothing, on every attempt', async () => {
      const shipper = await on.newShipper(50_000);
      const id = await openFile(on, onSystem, shipper);
      expect((await q(on, `SELECT commission_vnd::int AS c FROM app.delivery_assignments WHERE driver_id = $1::uuid`, [shipper.driverId])).every((row) => row.c === 0)).toBe(true);
      for (let attempt = 0; attempt < 2; attempt += 1) {
        const before = await snapshot(on, shipper);
        expect(before.wallet.balance - before.wallet.held).toBeGreaterThan(700);
        expect(adminErrorCode(await adjust(on, onSystem, id, 'CHARGE_TO_SHIPPER', 700))).toBe('ADMIN_ACTION_NOT_ALLOWED');
        expect(await snapshot(on, shipper)).toEqual(before);
      }
      expect(await q(on, `SELECT 1 FROM app.complaint_adjustments WHERE complaint_id = $1::uuid`, [id])).toHaveLength(0);
    });

    it('OFF: a retry of a charge that once lacked money and is now fundable is refused with ADMIN_ACTION_NOT_ALLOWED and moves nothing', async () => {
      const f = fundedForOff;
      for (let attempt = 0; attempt < 2; attempt += 1) {
        const before = await snapshot(on, f.shipper);
        expect(before.wallet.balance - before.wallet.held).toBeGreaterThanOrEqual(f.amount);
        expect(adminErrorCode(await retry(on, onSystem, f.id))).toBe('ADMIN_ACTION_NOT_ALLOWED');
        expect(await snapshot(on, f.shipper)).toEqual(before);
        expect(await q(on, `SELECT status FROM app.complaint_adjustments WHERE adjustment_id = $1::uuid`, [f.adjustmentId])).toEqual([{ status: 'PENDING_FINANCE' }]);
      }
    });

    it('OFF: a refund still posts once as an ADJUSTMENT_CREDIT', async () => {
      const shipper = await on.newShipper(50_000);
      const id = await openFile(on, onSystem, shipper);
      const before = await snapshot(on, shipper);
      const done = data(await adjust(on, onSystem, id, 'REFUND_TO_SHIPPER', 1000));
      expect((done.adjustments as Json[])[0]).toMatchObject({
        direction: 'REFUND_TO_SHIPPER',
        amount_vnd: 1000,
        status: 'EXECUTED',
      });
      expect(await snapshot(on, shipper)).toEqual({
        wallet: {
          balance: before.wallet.balance + 1000,
          held: before.wallet.held,
        },
        ledger: before.ledger + 1,
        adjustments: before.adjustments + 1,
      });
      expect(await lastLedgerKind(on, shipper)).toBe('ADJUSTMENT_CREDIT');
    });
  });
});
