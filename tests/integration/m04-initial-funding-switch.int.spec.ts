import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from '@jest/globals';
import { adminData } from './support/admin-fixtures';
import { dataOf } from './support/auth-fixtures';
import { AdminLogin, Json, M11World, Shipper } from './support/m11-harness';
import { WalletDriverPort } from '../../apps/backend/src/finance/wallet/wallet-driver-port';
import { DriverWalletService } from '../../apps/backend/src/finance/driver-wallet/driver-wallet-service';
import { DeliveryOfferReader } from '../../apps/backend/src/orders-delivery/delivery/delivery-ports';
import { DeliveryShipperService } from '../../apps/backend/src/orders-delivery/delivery/delivery-shipper-service';
import { AppConfig } from '../../apps/backend/src/platform/config/app-config';
import { ShipperFreeWindow } from '../../apps/backend/src/platform/config/shipper-free-window';

describe('#650 turning the shipper fee back on without SHIPPER_FREE_UNTIL', () => {
  let world: M11World;
  let system: AdminLogin;
  const accountId = randomUUID();
  const wallets: string[] = [];

  beforeAll(async () => {
    world = await M11World.start({ admin: true, realFinance: true, configOverride: { shipperFeeEnabled: true } });
    system = world.systemLogin();
    await world.app.pool.query(
      `INSERT INTO app.system_owned_bank_accounts (system_account_id, bank_id, account_number, account_holder, can_receive, version, created_at, updated_at)
       VALUES ($1::uuid, 'VCB', $2, '11Ship Test', true, 1, now(), now())`,
      [accountId, `7${String(Date.now()).slice(-9)}`],
    );
  });
  afterAll(async () => {
    await purgeTopups();
    await world.close();
  });

  async function purgeTopups(): Promise<void> {
    const client = await world.app.pool.connect();
    const tables = ['wallet_ledger_entries', 'wallet_topups', 'wallet_bank_transactions', 'wallet_topup_requests', 'business_bank_receipts', 'system_owned_bank_accounts'];
    try {
      await client.query('BEGIN');
      for (const table of tables) {
        await client.query(`ALTER TABLE app.${table} DISABLE TRIGGER USER`);
      }
      await client.query('DELETE FROM app.wallet_ledger_entries WHERE wallet_id = ANY($1::uuid[])', [wallets]);
      await client.query(
        `WITH gone AS (DELETE FROM app.wallet_topups WHERE wallet_id = ANY($1::uuid[]) RETURNING bank_record_id)
         DELETE FROM app.wallet_bank_transactions WHERE bank_record_id IN (SELECT bank_record_id FROM gone)`,
        [wallets],
      );
      await client.query('DELETE FROM app.wallet_topup_requests WHERE wallet_id = ANY($1::uuid[])', [wallets]);
      await client.query('DELETE FROM app.business_bank_receipts WHERE system_account_id = $1::uuid', [accountId]);
      await client.query('DELETE FROM app.system_owned_bank_accounts WHERE system_account_id = $1::uuid', [accountId]);
      await client.query('SET CONSTRAINTS ALL IMMEDIATE');
      for (const table of tables) {
        await client.query(`ALTER TABLE app.${table} ENABLE TRIGGER USER`);
      }
      await client.query('COMMIT');
    } catch (error) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw error;
    } finally {
      client.release();
    }
  }

  function feeSwitch(enabled: boolean): void {
    const free = new ShipperFreeWindow({ shipperFeeEnabled: enabled } as AppConfig);
    for (const holder of [WalletDriverPort, DeliveryOfferReader, DeliveryShipperService, DriverWalletService]) {
      Object.assign(world.app.running.app.get(holder as never), { free });
    }
  }

  async function accept(shipper: Shipper, delivery: Json): Promise<{ status: number; code: string | null }> {
    const response = await world.asShipper(shipper, 'POST', `/driver/deliveries/${String(delivery.delivery_id)}/accept`, {});
    const error = (response.body as { error?: { code?: string } }).error;
    return { status: response.status, code: error?.code ?? null };
  }

  async function confirmedTopup(shipper: Shipper, amount: number): Promise<void> {
    const requested = await world.asShipper(shipper, 'POST', '/driver/wallet/topup-requests', { amount_vnd: amount });
    expect([requested.status, requested.text.slice(0, 200)]).toEqual([201, requested.text.slice(0, 200)]);
    const request = dataOf(requested) as Json;
    const confirmed = await world.adminPost(system, `/finance/topup-requests/${String(request.request_id)}/confirm`, {
      expected_version: Number(request.version),
      actual_amount_vnd: amount,
      bank_id: 'VCB',
      system_owned_account_id: accountId,
      canonical_transaction_id: `FT${Date.now()}`,
      received_at: new Date(Date.now() - 60_000).toISOString(),
    });
    expect([confirmed.status, confirmed.text.slice(0, 300)]).toEqual([200, confirmed.text.slice(0, 300)]);
    expect(adminData(confirmed)).toBeDefined();
  }

  it('a never-topped-up shipper with money from an adjustment takes free orders, is refused paid ones, and takes them after the first top-up', async () => {
    const shipper = await world.newShipper(500_000);
    wallets.push(shipper.walletId);
    await world.app.pool.query('UPDATE app.drivers SET initial_funding_required = true WHERE driver_id = $1::uuid', [shipper.driverId]);

    feeSwitch(false);
    await world.completed(shipper);

    feeSwitch(true);
    const delivery = await world.newDelivery();
    const refused = await accept(shipper, delivery);
    expect(refused.code).toBe('DELIVERY_NOT_ELIGIBLE');

    await confirmedTopup(shipper, 100_000);
    const paid = await accept(shipper, delivery);
    expect([paid.status, paid.code]).toEqual([200, null]);
  });
});
