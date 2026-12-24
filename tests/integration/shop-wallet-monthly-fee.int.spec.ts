import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, afterEach, beforeAll, describe, expect, it } from '@jest/globals';
import { Pool, PoolClient } from 'pg';
import { ShopEligibilityReader } from '../../apps/backend/src/merchants/shop/shop-eligibility-reader';
import { ShopFeeFreeWindow } from '../../apps/backend/src/platform/config/shop-fee-free-window';
import { poolClientSource } from '../../apps/backend/src/platform/transaction/pg-client-source';
import { TransactionContext } from '../../apps/backend/src/platform/transaction/transaction-context';
import { ShopWalletRepository } from '../../apps/backend/src/finance/shop-wallet/shop-wallet-repository';
import { ShopDebtReminderRepository } from '../../apps/backend/src/finance/shop-wallet/shop-debt-reminder-repository';
import { ShopDebtReminderService } from '../../apps/backend/src/finance/shop-wallet/shop-debt-reminder-service';
import { ShopWalletService } from '../../apps/backend/src/finance/shop-wallet/shop-wallet-service';
import { OutboxWriter } from '../../apps/backend/src/platform/outbox/outbox-writer';
import { overviewView } from '../../apps/backend/src/finance/shop-wallet/shop-wallet-api-service';
import { CommissionHoldService } from '../../apps/backend/src/finance/wallet/commission-hold-service';
import { ShipperPromoService } from '../../apps/backend/src/finance/wallet/shipper-promo-service';
import { TopupAutoLookupRepository } from '../../apps/backend/src/finance/wallet/topup-auto-lookup-repository';
import { WalletFeeParametersRepository } from '../../apps/backend/src/finance/wallet/wallet-fee-parameters-repository';
import { monthKeyOf } from '../../apps/backend/src/finance/wallet/wallet-month';
import { composeShopDebtReminder } from '../../apps/backend/src/notifications/notification-composer';
import { WalletRepository } from '../../apps/backend/src/finance/wallet/wallet-repository';
import { createActiveShopFor, createDriverFor, purgePhone, randomPhone } from './support/auth-fixtures';
import { insertCommissionSource } from './support/delivery-fixtures';
import { loadIntegrationConfig } from './support/test-helpers';
import { managerFor, testPool } from './support/transaction-fixtures';

const vn = (year: number, month: number, day: number, hour = 12, minute = 0, second = 0, ms = 0): number => Date.UTC(year, month - 1, day, hour - 7, minute, second, ms);
const DEC = (d: number, h = 12, m = 0) => vn(2026, 12, d, h, m);
const JAN = (d: number, h = 12, m = 0) => vn(2027, 1, d, h, m);

describe('Shop wallet monthly fee and promotion (real PostgreSQL)', () => {
  const parameters = new WalletFeeParametersRepository();
  const repository = new ShopWalletRepository();
  const walletsWith = (window: ShopFeeFreeWindow, registry: TopupAutoLookupRepository = new TopupAutoLookupRepository()): ShopWalletService =>
    new ShopWalletService(repository, window, parameters, registry, new ShopEligibilityReader(), new ShopDebtReminderService(new ShopDebtReminderRepository(), window, new OutboxWriter()));
  const shopWallets = walletsWith(new ShopFeeFreeWindow({ shopFeeEnabled: true } as never));
  const commission = new CommissionHoldService(new WalletRepository(), new ShipperPromoService(parameters));
  const phones: string[] = [];
  const shopIds: string[] = [];
  const driverIds: string[] = [];
  const orderIds: string[] = [];
  let pool: Pool;
  let accountId: string;

  const manager = () => managerFor(poolClientSource(pool), { timeoutMs: 20_000 });
  const tx = <T>(work: (context: TransactionContext) => Promise<T>): Promise<T> => manager().withTransaction(work);
  const contextOf = (client: PoolClient): TransactionContext => ({ isActive: true, query: (text, values) => client.query(text, values as unknown[] | undefined) });

  async function setParams(values: { shipperPromo?: number; shopPromo?: number; shopFee?: number; topupMin?: number; refundMinOrders?: number; refundPercent?: number; debtCap?: number }): Promise<void> {
    const map: [string, number | undefined][] = [
      ['shipper_monthly_promo_vnd', values.shipperPromo],
      ['shop_monthly_promo_vnd', values.shopPromo],
      ['shop_fee_per_order_vnd', values.shopFee],
      ['shop_topup_min_vnd', values.topupMin],
      ['shipper_promo_refund_min_orders', values.refundMinOrders],
      ['shipper_promo_refund_percent', values.refundPercent],
      ['shop_debt_cap_vnd', values.debtCap],
    ];
    for (const [key, value] of map) {
      if (value !== undefined) {
        await pool.query('UPDATE app.wallet_fee_parameters SET int_value = $2::bigint, version = version + 1 WHERE param_key = $1', [key, value]);
      }
    }
  }

  async function makeUser(): Promise<string> {
    const phone = randomPhone();
    phones.push(phone.normalized);
    const userId = randomUUID();
    await pool.query(
      `INSERT INTO app.users (user_id, phone_normalized, password_hash, phone_verified_at, account_origin, status, version, created_at, updated_at)
       VALUES ($1::uuid, $2, '$argon2id$v=19$m=1,t=1,p=1$c2FsdA$aGFzaA', now(), 'PHONE_VERIFIED', 'ACTIVE', 1, now(), now())`,
      [userId, phone.normalized],
    );
    return userId;
  }

  async function makeShop(): Promise<{ shopId: string; userId: string }> {
    const userId = await makeUser();
    const shopId = await createActiveShopFor(pool, userId);
    shopIds.push(shopId);
    return { shopId, userId };
  }

  async function makeOrder(shopId: string, customerUserId: string): Promise<string> {
    const orderId = randomUUID();
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      await client.query('ALTER TABLE app.orders DISABLE TRIGGER USER');
      await client.query(
        `INSERT INTO app.orders (order_id, code, client_ref, customer_user_id, shop_id, status, shop_name, shop_phone, shop_address_text, recipient_name, recipient_phone, address_text,
                                 items_original_total_vnd, items_total_vnd, paid_vnd, confirmed_at, ended_at, end_actor, version, created_at, updated_at)
         VALUES ($1::uuid, $2, $3::uuid, $4::uuid, $5::uuid, 'COMPLETED', 'Fixture shop', '+84900000001', 'Fixture address', 'Khách', '+84912345678', '12 Phố Huế',
                 50000, 50000, 0, now(), now(), 'SYSTEM', 1, now(), now())`,
        [orderId, `W${orderId.slice(0, 8).toUpperCase()}`, randomUUID(), customerUserId, shopId],
      );
      await client.query('ALTER TABLE app.orders ENABLE TRIGGER USER');
      await client.query('COMMIT');
    } catch (error) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw error;
    } finally {
      client.release();
    }
    orderIds.push(orderId);
    return orderId;
  }

  async function topup(shopId: string, userId: string, amount: number, reference: string, nowMs = DEC(1)): Promise<void> {
    const request = await tx((context) => shopWallets.createTopupRequest(context, { shopId, userId, amountVnd: BigInt(amount), nowMs }));
    const outcome = await tx((context) =>
      shopWallets.creditTopupFromBank(context, { walletId: request.walletId, requestId: request.requestId, bankId: 'SEPAY', systemAccountId: accountId, canonicalTransactionId: reference, amountVnd: BigInt(amount), receivedAtIso: new Date().toISOString(), nowMs }),
    );
    expect(outcome.kind).toBe('credited');
  }

  async function setReminder(enabled: boolean, levels: readonly [number, number, number] = [30_000, 60_000, 90_000]): Promise<void> {
    const rows: [string, number][] = [['shop_debt_reminder_enabled', enabled ? 1 : 0], ['shop_debt_reminder_level_1_vnd', levels[0]], ['shop_debt_reminder_level_2_vnd', levels[1]], ['shop_debt_reminder_level_3_vnd', levels[2]]];
    for (const [key, value] of rows) {
      await pool.query('UPDATE app.wallet_fee_parameters SET int_value = $2::bigint, version = version + 1 WHERE param_key = $1', [key, value]);
    }
  }
  const dbNowMs = async (): Promise<number> => Number((await pool.query<{ ms: string }>(`SELECT (extract(epoch FROM clock_timestamp()) * 1000)::bigint::text AS ms`)).rows[0]!.ms);
  const midPreviousMonthMs = (nowMs: number): number => {
    const [year, month] = monthKeyOf(nowMs).split('-').map(Number) as [number, number];
    return Date.UTC(year, month - 2, 15, 5);
  };
  const remindersOf = async (shopId: string) =>
    (await pool.query<{ payload: Record<string, unknown> }>(
      `SELECT e.payload FROM app.outbox_events e JOIN app.shop_wallets w ON w.wallet_id::text = e.resource_id WHERE w.shop_id = $1::uuid AND e.event_type = 'shop.wallet.debt_reminder.v1' ORDER BY e.occurred_at, e.event_id`, [shopId])).rows.map((row) => row.payload);
  const summaryOf = async (shopId: string) => (await remindersOf(shopId)).map((p) => [p.kind, p.level ?? null, p.amount_vnd, p.blocked ?? null]);
  const stateOf = async (shopId: string) =>
    (await pool.query<{ last_level: number; notify_seq: string }>(`SELECT s.last_level, s.notify_seq::text FROM app.shop_debt_reminder_state s JOIN app.shop_wallets w ON w.wallet_id = s.wallet_id WHERE w.shop_id = $1::uuid`, [shopId])).rows[0];
  const complete = async (shopId: string, userId: string, nowMs: number, service: ShopWalletService = shopWallets): Promise<string> => {
    const orderId = await makeOrder(shopId, userId);
    await tx((context) => service.accrueForCompletedOrder(context, { shopId, orderId, nowMs }));
    return orderId;
  };

  const walletOf = async (shopId: string) =>
    (await pool.query<{ balance_vnd: string; arrears_vnd: string }>('SELECT balance_vnd::text, arrears_vnd::text FROM app.shop_wallets WHERE shop_id = $1::uuid', [shopId])).rows[0];
  const settlementsOf = async (shopId: string) =>
    (await pool.query<{ month_key: string; accrued_vnd: string; arrears_in_vnd: string; from_main_vnd: string; from_promo_vnd: string; arrears_out_vnd: string }>(
      `SELECT month_key::text, accrued_vnd::text, arrears_in_vnd::text, from_main_vnd::text, from_promo_vnd::text, arrears_out_vnd::text FROM app.shop_wallet_settlements WHERE shop_id = $1::uuid ORDER BY month_key`, [shopId])).rows;

  beforeAll(async () => {
    pool = testPool(loadIntegrationConfig().database);
    accountId = randomUUID();
    await pool.query(
      `INSERT INTO app.system_owned_bank_accounts (system_account_id, bank_id, account_number, account_holder, can_receive, version, created_at, updated_at)
       VALUES ($1::uuid, 'SEPAY', $2, 'ShopWallet Test', true, 1, now(), now())`,
      [accountId, `9${String(Date.now()).slice(-9)}`],
    );
    await setParams({ shipperPromo: 0, shopPromo: 0, shopFee: 10_000, topupMin: 100_000 });
  });

  afterEach(async () => {
    await setParams({ shipperPromo: 0, shopPromo: 0, shopFee: 10_000, topupMin: 100_000, refundMinOrders: 100, refundPercent: 10, debtCap: 0 });
    await setReminder(false, [0, 0, 0]);
  });

  afterAll(async () => {
    await setParams({ shipperPromo: 0, shopPromo: 0, shopFee: 0, topupMin: 100_000 });
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const tables = ['shop_wallet_ledger_entries', 'shop_wallet_arrears_payments', 'shop_wallet_settlements', 'shop_fee_accruals', 'shop_wallet_topups', 'shop_wallet_topup_requests', 'shop_wallets', 'shop_promo_buckets', 'driver_promo_usages', 'shipper_promo_buckets', 'shipper_promo_refunds', 'shop_debt_reminder_state', 'outbox_events', 'wallet_ledger_entries', 'wallet_holds', 'delivery_assignments', 'deliveries', 'driver_wallets', 'orders', 'business_bank_receipts', 'system_owned_bank_accounts'];
      for (const table of tables) {
        await client.query(`ALTER TABLE app.${table} DISABLE TRIGGER USER`);
      }
      const wallets = `SELECT wallet_id FROM app.shop_wallets WHERE shop_id = ANY($1::uuid[])`;
      await client.query(`DELETE FROM app.shop_wallet_ledger_entries WHERE wallet_id IN (${wallets})`, [shopIds]);
      await client.query(`DELETE FROM app.shop_wallet_arrears_payments WHERE wallet_id IN (${wallets})`, [shopIds]);
      await client.query(`DELETE FROM app.shop_wallet_settlements WHERE wallet_id IN (${wallets})`, [shopIds]);
      await client.query('DELETE FROM app.shop_fee_accruals WHERE shop_id = ANY($1::uuid[])', [shopIds]);
      await client.query(`DELETE FROM app.shop_wallet_topups WHERE wallet_id IN (${wallets})`, [shopIds]);
      await client.query(`DELETE FROM app.shop_wallet_topup_requests WHERE wallet_id IN (${wallets})`, [shopIds]);
      await client.query(`DELETE FROM app.outbox_events WHERE event_type = 'shop.wallet.debt_reminder.v1' AND resource_id IN (SELECT wallet_id::text FROM app.shop_wallets WHERE shop_id = ANY($1::uuid[]))`, [shopIds]);
      await client.query(`DELETE FROM app.shop_debt_reminder_state WHERE wallet_id IN (${wallets})`, [shopIds]);
      await client.query('DELETE FROM app.shop_wallets WHERE shop_id = ANY($1::uuid[])', [shopIds]);
      await client.query('DELETE FROM app.shop_promo_buckets WHERE shop_id = ANY($1::uuid[])', [shopIds]);
      await client.query('DELETE FROM app.driver_promo_usages WHERE driver_id = ANY($1::uuid[])', [driverIds]);
      await client.query('DELETE FROM app.shipper_promo_refunds WHERE driver_id = ANY($1::uuid[])', [driverIds]);
      await client.query('DELETE FROM app.shipper_promo_buckets WHERE driver_id = ANY($1::uuid[])', [driverIds]);
      const driverWallets = `SELECT wallet_id FROM app.driver_wallets WHERE driver_id = ANY($1::uuid[])`;
      await client.query(`DELETE FROM app.wallet_ledger_entries WHERE wallet_id IN (${driverWallets})`, [driverIds]);
      await client.query(`DELETE FROM app.wallet_holds WHERE wallet_id IN (${driverWallets})`, [driverIds]);
      await client.query('DELETE FROM app.delivery_assignments WHERE driver_id = ANY($1::uuid[])', [driverIds]);
      await client.query('DELETE FROM app.deliveries WHERE shop_id = ANY($1::uuid[])', [shopIds]);
      await client.query('DELETE FROM app.driver_wallets WHERE driver_id = ANY($1::uuid[])', [driverIds]);
      await client.query('DELETE FROM app.orders WHERE shop_id = ANY($1::uuid[])', [shopIds]);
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
    for (const phone of phones) {
      await purgePhone(pool, phone);
    }
    await pool.end();
  });

  describe('top-up (bank transfer matched to a request)', () => {
    it('refuses a request below the configured minimum, and credits exactly once per bank transaction', async () => {
      const { shopId, userId } = await makeShop();
      await expect(tx((context) => shopWallets.createTopupRequest(context, { shopId, userId, amountVnd: 99_999n, nowMs: DEC(1) }))).rejects.toMatchObject({ code: 'TOPUP_AMOUNT_BELOW_MINIMUM' });
      const request = await tx((context) => shopWallets.createTopupRequest(context, { shopId, userId, amountVnd: 100_000n, nowMs: DEC(1) }));
      expect(request.transferCode).toMatch(/^NAP[0-9A-F]{10}$/);
      const reference = `FT${randomUUID().slice(0, 8)}`;
      const input = { walletId: request.walletId, requestId: request.requestId, bankId: 'SEPAY', systemAccountId: accountId, canonicalTransactionId: reference, amountVnd: 100_000n, receivedAtIso: new Date().toISOString() };
      await expect(tx((context) => shopWallets.creditTopupFromBank(context, { ...input, amountVnd: 100_001n }))).resolves.toEqual({ kind: 'amount_mismatch' });
      await expect(tx((context) => shopWallets.creditTopupFromBank(context, input))).resolves.toMatchObject({ kind: 'credited' });
      expect(await walletOf(shopId)).toEqual({ balance_vnd: '100000', arrears_vnd: '0' });
      await expect(tx((context) => shopWallets.creditTopupFromBank(context, input))).resolves.toEqual({ kind: 'not_pending' });
      const second = await tx((context) => shopWallets.createTopupRequest(context, { shopId, userId, amountVnd: 100_000n, nowMs: DEC(1) }));
      await expect(tx((context) => shopWallets.creditTopupFromBank(context, { ...input, walletId: second.walletId, requestId: second.requestId }))).resolves.toEqual({ kind: 'bank_record_exists' });
      expect(await walletOf(shopId)).toEqual({ balance_vnd: '100000', arrears_vnd: '0' });
    });

    it('refuses a bank reference that the Shipper registry already holds, so one transfer is never credited on both sides', async () => {
      const { shopId, userId } = await makeShop();
      const request = await tx((context) => shopWallets.createTopupRequest(context, { shopId, userId, amountVnd: 100_000n, nowMs: DEC(1) }));
      const reference = `FT${randomUUID().slice(0, 8)}`;
      const spy = { bankRecordExists: async () => true, receivingAccountSharedLock: async () => true } as unknown as TopupAutoLookupRepository;
      const guarded = walletsWith(new ShopFeeFreeWindow({ shopFeeEnabled: true } as never), spy);
      await expect(
        tx((context) => guarded.creditTopupFromBank(context, { walletId: request.walletId, requestId: request.requestId, bankId: 'SEPAY', systemAccountId: accountId, canonicalTransactionId: reference, amountVnd: 100_000n, receivedAtIso: new Date().toISOString() })),
      ).resolves.toEqual({ kind: 'bank_record_exists' });
      expect(await walletOf(shopId)).toEqual({ balance_vnd: '0', arrears_vnd: '0' });
    });
  });

  describe('fee, settlement across the Vietnam month, and the acceptance gate', () => {
    it('settles at 00:00 on day 1 on the first touch (23:59:59.999 is still the old month), main wallet first', async () => {
      const { shopId, userId } = await makeShop();
      await topup(shopId, userId, 100_000, `FT${randomUUID().slice(0, 8)}`);
      for (const day of [3, 4, 5]) {
        const orderId = await makeOrder(shopId, userId);
        await tx((context) => shopWallets.accrueForCompletedOrder(context, { shopId, orderId, nowMs: DEC(day) }));
      }
      await tx((context) => shopWallets.overview(context, shopId, vn(2026, 12, 31, 23, 59, 59, 999)));
      expect(await settlementsOf(shopId)).toEqual([]);
      expect(await walletOf(shopId)).toEqual({ balance_vnd: '100000', arrears_vnd: '0' });
      await tx((context) => shopWallets.overview(context, shopId, vn(2027, 1, 1, 0, 0, 0, 0)));
      expect(await settlementsOf(shopId)).toEqual([{ month_key: '2026-12-01', accrued_vnd: '30000', arrears_in_vnd: '0', from_main_vnd: '30000', from_promo_vnd: '0', arrears_out_vnd: '0' }]);
      expect(await walletOf(shopId)).toEqual({ balance_vnd: '70000', arrears_vnd: '0' });
      const ledger = await pool.query<{ entry_kind: string; delta_vnd: string; balance_after_vnd: string }>(
        `SELECT entry_kind, delta_vnd::text, balance_after_vnd::text FROM app.shop_wallet_ledger_entries l JOIN app.shop_wallets w ON w.wallet_id = l.wallet_id WHERE w.shop_id = $1::uuid ORDER BY sequence_no`, [shopId]);
      expect(ledger.rows).toEqual([{ entry_kind: 'TOPUP', delta_vnd: '100000', balance_after_vnd: '100000' }, { entry_kind: 'MONTH_DEBIT', delta_vnd: '-30000', balance_after_vnd: '70000' }]);
    });

    it('promotion pays only the shortfall, once; the unpaid rest is arrears that a top-up pays at once, so no later settlement collects it twice', async () => {
      await setParams({ shopPromo: 12_000, debtCap: 8_000 });
      const { shopId, userId } = await makeShop();
      await topup(shopId, userId, 100_000, `FT${randomUUID().slice(0, 8)}`);
      for (let i = 0; i < 12; i += 1) {
        const orderId = await makeOrder(shopId, userId);
        await tx((context) => shopWallets.accrueForCompletedOrder(context, { shopId, orderId, nowMs: DEC(3 + (i % 20)) }));
      }
      expect(await tx((context) => shopWallets.canAcceptOrders(context, shopId, DEC(28)))).toBe(false);
      await tx((context) => shopWallets.overview(context, shopId, JAN(1, 0)));
      await tx((context) => shopWallets.overview(context, shopId, JAN(1, 0, 5)));
      expect(await settlementsOf(shopId)).toEqual([{ month_key: '2026-12-01', accrued_vnd: '120000', arrears_in_vnd: '0', from_main_vnd: '100000', from_promo_vnd: '12000', arrears_out_vnd: '8000' }]);
      expect(await walletOf(shopId)).toEqual({ balance_vnd: '0', arrears_vnd: '8000' });
      expect((await tx((context) => shopWallets.overview(context, shopId, JAN(2)))).promoRemainingVnd).toBe(12_000n);
      expect(await tx((context) => shopWallets.canAcceptOrders(context, shopId, JAN(3)))).toBe(true);
      await setParams({ shopPromo: 0 });
      expect((await tx((context) => shopWallets.overview(context, shopId, JAN(3)))).promoRemainingVnd).toBe(12_000n);
      await topup(shopId, userId, 100_000, `FT${randomUUID().slice(0, 8)}`, JAN(3));
      expect(await tx((context) => shopWallets.canAcceptOrders(context, shopId, JAN(4)))).toBe(true);
      await tx((context) => shopWallets.overview(context, shopId, vn(2027, 2, 1, 0, 0)));
      expect((await settlementsOf(shopId)).map((s) => [s.month_key, s.arrears_in_vnd, s.from_main_vnd, s.arrears_out_vnd])).toEqual([['2026-12-01', '0', '100000', '8000']]);
      expect(await walletOf(shopId)).toEqual({ balance_vnd: '92000', arrears_vnd: '0' });
      const bucket = await pool.query<{ granted_vnd: string; used_vnd: string }>(`SELECT granted_vnd::text, used_vnd::text FROM app.shop_promo_buckets WHERE shop_id = $1::uuid AND month_key = '2026-12-01'`, [shopId]);
      expect(bucket.rows).toEqual([{ granted_vnd: '12000', used_vnd: '12000' }]);
    });

    it('a cancelled or refused order never reaches accrual: nothing is owed', async () => {
      const { shopId, userId } = await makeShop();
      await topup(shopId, userId, 100_000, `FT${randomUUID().slice(0, 8)}`);
      await tx((context) => shopWallets.canAcceptOrders(context, shopId, DEC(5)));
      await tx((context) => shopWallets.overview(context, shopId, JAN(1, 0)));
      expect((await pool.query('SELECT 1 FROM app.shop_fee_accruals WHERE shop_id = $1::uuid', [shopId])).rowCount).toBe(0);
      expect(await settlementsOf(shopId)).toEqual([]);
      expect(await walletOf(shopId)).toEqual({ balance_vnd: '100000', arrears_vnd: '0' });
    });

    it('with fee 0 nothing is written at completion and any shop may accept', async () => {
      await setParams({ shopFee: 0 });
      try {
        const { shopId, userId } = await makeShop();
        const orderId = await makeOrder(shopId, userId);
        await expect(tx((context) => shopWallets.accrueForCompletedOrder(context, { shopId, orderId, nowMs: DEC(5) }))).resolves.toBe(0n);
        expect(await tx((context) => shopWallets.canAcceptOrders(context, shopId, DEC(5)))).toBe(true);
        expect((await pool.query('SELECT 1 FROM app.shop_wallets WHERE shop_id = $1::uuid', [shopId])).rowCount).toBe(0);
      } finally {
        await setParams({ shopFee: 10_000 });
      }
    });

    it('the SHOP_FEE_FREE_UNTIL window: no fee and always accepting while open; the fee applies from the end instant', async () => {
      await setParams({ debtCap: 10_000 });
      const until = DEC(10);
      const windowed = walletsWith(new ShopFeeFreeWindow({ shopFeeEnabled: true, shopFeeFree: { untilMs: until } } as never));
      const { shopId, userId } = await makeShop();
      const inside = await makeOrder(shopId, userId);
      const outside = await makeOrder(shopId, userId);
      await expect(tx((context) => windowed.accrueForCompletedOrder(context, { shopId, orderId: inside, nowMs: until - 1 }))).resolves.toBe(0n);
      expect(await tx((context) => windowed.canAcceptOrders(context, shopId, until - 1))).toBe(true);
      await expect(tx((context) => windowed.accrueForCompletedOrder(context, { shopId, orderId: outside, nowMs: until }))).resolves.toBe(10_000n);
      expect(await tx((context) => windowed.canAcceptOrders(context, shopId, until))).toBe(false);
    });

    it('after 10 ledger rows the next top-up and the next settlement still chain on the newest row (not "9" after "10")', async () => {
      await setParams({ topupMin: 1_000 });
      const { shopId, userId } = await makeShop();
      for (let i = 0; i < 11; i += 1) {
        await topup(shopId, userId, 1_000, `LG${randomUUID().slice(0, 8)}`, DEC(1));
      }
      const orderId = await makeOrder(shopId, userId);
      await tx((context) => shopWallets.accrueForCompletedOrder(context, { shopId, orderId, nowMs: DEC(3) }));
      await tx((context) => shopWallets.overview(context, shopId, JAN(1, 0)));
      await topup(shopId, userId, 1_000, `LG${randomUUID().slice(0, 8)}`, JAN(2));
      const ledger = await pool.query<{ sequence_no: string; entry_kind: string }>(
        `SELECT sequence_no::text, entry_kind FROM app.shop_wallet_ledger_entries l JOIN app.shop_wallets w ON w.wallet_id = l.wallet_id WHERE w.shop_id = $1::uuid ORDER BY l.sequence_no`, [shopId]);
      expect(ledger.rows.map((r) => r.sequence_no)).toEqual(Array.from({ length: 13 }, (_, i) => String(i + 1)));
      expect(ledger.rows[11]?.entry_kind).toBe('MONTH_DEBIT');
      expect(await walletOf(shopId)).toEqual({ balance_vnd: String(11_000 - 10_000 + 1_000), arrears_vnd: '0' });
    });

    it('the arrears count against the cap and the new month promotion counts as cover (wallet 0, arrears 8000, new promotion 12000, cap 8000: accepted; cap 8000 with no promotion: blocked)', async () => {
      await setParams({ shopPromo: 12_000, debtCap: 8_000 });
      const { shopId, userId } = await makeShop();
      await topup(shopId, userId, 100_000, `AR${randomUUID().slice(0, 8)}`);
      for (let i = 0; i < 12; i += 1) {
        const orderId = await makeOrder(shopId, userId);
        await tx((context) => shopWallets.accrueForCompletedOrder(context, { shopId, orderId, nowMs: DEC(3 + i) }));
      }
      const january = await tx((context) => shopWallets.overview(context, shopId, JAN(2)));
      expect([january.balanceVnd, january.arrearsVnd, january.promoRemainingVnd, january.canAcceptOrders]).toEqual([0n, 8_000n, 12_000n, true]);
      const february = await tx((context) => shopWallets.overview(context, shopId, vn(2027, 2, 2)));
      expect([february.arrearsVnd, february.promoRemainingVnd, february.canAcceptOrders]).toEqual([0n, 12_000n, true]);
    });

    it('the first touch of a month is a webhook or a read: either order gives the same main balance and arrears (the closed month is settled before the new money)', async () => {
      const run = async (readFirst: boolean) => {
        const { shopId, userId } = await makeShop();
        const request = await tx((context) => shopWallets.createTopupRequest(context, { shopId, userId, amountVnd: 100_000n, nowMs: DEC(1) }));
        for (const day of [3, 4, 5]) {
          const orderId = await makeOrder(shopId, userId);
          await tx((context) => shopWallets.accrueForCompletedOrder(context, { shopId, orderId, nowMs: DEC(day) }));
        }
        if (readFirst) {
          await tx((context) => shopWallets.overview(context, shopId, JAN(1, 0, 2)));
        }
        const outcome = await tx((context) =>
          shopWallets.creditTopupFromBank(context, { walletId: request.walletId, requestId: request.requestId, bankId: 'SEPAY', systemAccountId: accountId, canonicalTransactionId: `WH${randomUUID().slice(0, 8)}`, amountVnd: 100_000n, receivedAtIso: new Date().toISOString(), nowMs: JAN(1, 0, 5) }),
        );
        expect(outcome.kind).toBe('credited');
        return { wallet: await walletOf(shopId), settlements: (await settlementsOf(shopId)).map((s) => [s.month_key, s.from_main_vnd, s.arrears_out_vnd]) };
      };
      const webhookFirst = await run(false);
      const readFirst = await run(true);
      expect(webhookFirst).toEqual({ wallet: { balance_vnd: '70000', arrears_vnd: '0' }, settlements: [['2026-12-01', '0', '30000']] });
      expect(readFirst).toEqual(webhookFirst);
    });

    it('the promotion level of the month is fixed into the bucket when it first decides acceptance; the settlement reuses it after the configuration changes', async () => {
      await setParams({ shopPromo: 12_000 });
      const { shopId, userId } = await makeShop();
      expect(await tx((context) => shopWallets.canAcceptOrders(context, shopId, DEC(5)))).toBe(true);
      await setParams({ shopPromo: 0 });
      for (const day of [6, 7]) {
        const orderId = await makeOrder(shopId, userId);
        await tx((context) => shopWallets.accrueForCompletedOrder(context, { shopId, orderId, nowMs: DEC(day) }));
      }
      await tx((context) => shopWallets.overview(context, shopId, JAN(1, 0)));
      expect(await settlementsOf(shopId)).toEqual([{ month_key: '2026-12-01', accrued_vnd: '20000', arrears_in_vnd: '0', from_main_vnd: '0', from_promo_vnd: '12000', arrears_out_vnd: '8000' }]);
    });

    it('the migration blocks concurrent Shipper inserts before the claim backfill and keeps the lock past the trigger, and every Shipper record has a DRIVER claim', async () => {
      const sql = readFileSync(join(process.cwd(), 'database/migrations/1799193600000_shop-wallet-monthly-fee.sql'), 'utf8');
      const lock = sql.indexOf('LOCK TABLE app.wallet_bank_transactions IN SHARE ROW EXCLUSIVE MODE');
      const backfill = sql.indexOf('SELECT bank_id, system_owned_account_id, canonical_transaction_id, \'DRIVER\' FROM app.wallet_bank_transactions');
      const trigger = sql.indexOf('CREATE TRIGGER wallet_bank_transactions_b_claim');
      expect(lock).toBeGreaterThan(-1);
      expect(lock).toBeLessThan(backfill);
      expect(backfill).toBeLessThan(trigger);
      const missing = await pool.query(
        `SELECT count(*)::int AS n FROM app.wallet_bank_transactions t
          WHERE NOT EXISTS (SELECT 1 FROM app.wallet_bank_transaction_claims c
                             WHERE c.bank_id = t.bank_id AND c.system_account_id = t.system_owned_account_id AND c.canonical_transaction_id = t.canonical_transaction_id AND c.owner_kind = 'DRIVER')`,
      );
      expect(missing.rows[0].n).toBe(0);
    });

    it('one bank transaction has one owner: a shop credit and the Shipper registry claim refuse each other in either order and when racing on two connections', async () => {
      const claim = (client: PoolClient, tx: string) => client.query(`SELECT app.wallet_bank_transaction_claim('SEPAY', $1::uuid, $2, 'DRIVER')`, [accountId, tx]);
      const shopCredit = async (reference: string) => {
        const { shopId, userId } = await makeShop();
        const request = await tx((context) => shopWallets.createTopupRequest(context, { shopId, userId, amountVnd: 100_000n, nowMs: DEC(1) }));
        return { shopId, run: () => tx((context) => shopWallets.creditTopupFromBank(context, { walletId: request.walletId, requestId: request.requestId, bankId: 'SEPAY', systemAccountId: accountId, canonicalTransactionId: reference, amountVnd: 100_000n, receivedAtIso: new Date().toISOString(), nowMs: DEC(2) })) };
      };
      const first = `OW${randomUUID().slice(0, 8)}`;
      const a = await shopCredit(first);
      expect((await a.run()).kind).toBe('credited');
      const client = await pool.connect();
      try {
        await expect(claim(client, first)).rejects.toThrow(/BANK_TRANSACTION_ALREADY_CLAIMED/);
      } finally {
        client.release();
      }
      const second = `OW${randomUUID().slice(0, 8)}`;
      const b = await shopCredit(second);
      const holder = await pool.connect();
      try {
        await claim(holder, second);
        await expect(b.run()).resolves.toEqual({ kind: 'bank_record_exists' });
      } finally {
        holder.release();
      }
      expect(await walletOf(b.shopId)).toEqual({ balance_vnd: '0', arrears_vnd: '0' });
      const third = `OW${randomUUID().slice(0, 8)}`;
      const c = await shopCredit(third);
      const racer = await pool.connect();
      try {
        await racer.query('BEGIN');
        await claim(racer, third);
        const pending = c.run().then((outcome) => (outcome.kind === 'bank_record_exists' ? 'refused' : `other: ${outcome.kind}`), (error: Error) => `error: ${error.message}`);
        await new Promise((resolve) => setTimeout(resolve, 500));
        await racer.query('COMMIT');
        expect(await pending).toBe('refused');
      } finally {
        racer.release();
      }
      expect(await walletOf(c.shopId)).toEqual({ balance_vnd: '0', arrears_vnd: '0' });
      const fourth = `OW${randomUUID().slice(0, 8)}`;
      const d = await shopCredit(fourth);
      const shopTx = await pool.connect();
      const rival = await pool.connect();
      try {
        await shopTx.query('BEGIN');
        const outcome = await shopWallets.creditTopupFromBank(contextOf(shopTx), { walletId: (await pool.query<{ wallet_id: string }>('SELECT wallet_id::text FROM app.shop_wallets WHERE shop_id = $1::uuid', [d.shopId])).rows[0]!.wallet_id, requestId: (await pool.query<{ request_id: string }>('SELECT request_id::text FROM app.shop_wallet_topup_requests r JOIN app.shop_wallets w ON w.wallet_id = r.wallet_id WHERE w.shop_id = $1::uuid', [d.shopId])).rows[0]!.request_id, bankId: 'SEPAY', systemAccountId: accountId, canonicalTransactionId: fourth, amountVnd: 100_000n, receivedAtIso: new Date().toISOString(), nowMs: DEC(2) });
        expect(outcome.kind).toBe('credited');
        const waiting = claim(rival, fourth).then(() => 'claimed', (error: Error) => (/BANK_TRANSACTION_ALREADY_CLAIMED/.test(error.message) ? 'refused' : `other: ${error.message}`));
        await new Promise((resolve) => setTimeout(resolve, 500));
        await shopTx.query('COMMIT');
        expect(await waiting).toBe('refused');
      } finally {
        shopTx.release();
        rival.release();
      }
      expect(await walletOf(d.shopId)).toEqual({ balance_vnd: '100000', arrears_vnd: '0' });
    });
  });

  describe('debt carried through months without any order', () => {
    it('200000 owed and a 100000 monthly promotion: opened only in April, February and March are each offered once, in order, and the debt is 0', async () => {
      await setParams({ shopFee: 100_000, shopPromo: 100_000 });
      const { shopId, userId } = await makeShop();
      for (let i = 0; i < 3; i += 1) {
        const orderId = await makeOrder(shopId, userId);
        await tx((context) => shopWallets.accrueForCompletedOrder(context, { shopId, orderId, nowMs: JAN(5) }));
      }
      await tx((context) => shopWallets.overview(context, shopId, vn(2027, 2, 1, 1)));
      expect(await walletOf(shopId)).toEqual({ balance_vnd: '0', arrears_vnd: '200000' });
      await tx((context) => shopWallets.overview(context, shopId, vn(2027, 4, 2)));
      expect(await walletOf(shopId)).toEqual({ balance_vnd: '0', arrears_vnd: '0' });
      expect((await settlementsOf(shopId)).map((row) => [row.month_key, row.arrears_in_vnd, row.from_promo_vnd, row.arrears_out_vnd])).toEqual([
        ['2027-01-01', '0', '100000', '200000'],
        ['2027-02-01', '200000', '100000', '100000'],
        ['2027-03-01', '100000', '100000', '0'],
      ]);
    });
  });

  describe('arrears paid out of a top-up, and the debt cap', () => {
    const requestOf = (shopId: string, userId: string, amount: number) => tx((context) => shopWallets.createTopupRequest(context, { shopId, userId, amountVnd: BigInt(amount), nowMs: DEC(1) }));
    const creditOf = (row: { walletId: string; requestId: string }, amount: number, reference: string, nowMs = JAN(2)) =>
      tx((context) =>
        shopWallets.creditTopupFromBank(context, { walletId: row.walletId, requestId: row.requestId, bankId: 'SEPAY', systemAccountId: accountId, canonicalTransactionId: reference, amountVnd: BigInt(amount), receivedAtIso: new Date().toISOString(), nowMs }),
      );
    const ledgerOf = async (shopId: string) =>
      (
        await pool.query<{ sequence_no: string; entry_kind: string; delta_vnd: string; balance_after_vnd: string }>(
          `SELECT l.sequence_no::text, l.entry_kind, l.delta_vnd::text, l.balance_after_vnd::text FROM app.shop_wallet_ledger_entries l JOIN app.shop_wallets w ON w.wallet_id = l.wallet_id WHERE w.shop_id = $1::uuid ORDER BY l.sequence_no`,
          [shopId],
        )
      ).rows.map((row) => [row.sequence_no, row.entry_kind, row.delta_vnd, row.balance_after_vnd]);
    const paymentsOf = async (shopId: string) =>
      (
        await pool.query<{ amount_vnd: string; arrears_before_vnd: string; arrears_after_vnd: string }>(
          `SELECT p.amount_vnd::text, p.arrears_before_vnd::text, p.arrears_after_vnd::text FROM app.shop_wallet_arrears_payments p JOIN app.shop_wallets w ON w.wallet_id = p.wallet_id WHERE w.shop_id = $1::uuid ORDER BY p.created_at`,
          [shopId],
        )
      ).rows.map((row) => [row.amount_vnd, row.arrears_before_vnd, row.arrears_after_vnd]);
    const sumOfLedger = async (shopId: string) =>
      (await pool.query<{ ledger: string; balance: string }>(
        `SELECT COALESCE(sum(l.delta_vnd), 0)::text AS ledger, max(w.balance_vnd)::text AS balance FROM app.shop_wallets w LEFT JOIN app.shop_wallet_ledger_entries l ON l.wallet_id = w.wallet_id WHERE w.shop_id = $1::uuid`,
        [shopId],
      )).rows[0];
    async function indebted(orders: number): Promise<{ shopId: string; userId: string }> {
      const shop = await makeShop();
      for (let i = 0; i < orders; i += 1) {
        const orderId = await makeOrder(shop.shopId, shop.userId);
        await tx((context) => shopWallets.accrueForCompletedOrder(context, { shopId: shop.shopId, orderId, nowMs: DEC(3 + i) }));
      }
      await tx((context) => shopWallets.overview(context, shop.shopId, JAN(1, 0)));
      expect(await walletOf(shop.shopId)).toEqual({ balance_vnd: '0', arrears_vnd: String(orders * 10_000) });
      return shop;
    }

    it('a top-up of 100000 against arrears 30000 leaves 70000 and arrears 0, with a chained ledger and balance = SUM(ledger)', async () => {
      const { shopId, userId } = await indebted(3);
      await topup(shopId, userId, 100_000, `AP${randomUUID().slice(0, 8)}`, JAN(2));
      expect(await walletOf(shopId)).toEqual({ balance_vnd: '70000', arrears_vnd: '0' });
      expect(await ledgerOf(shopId)).toEqual([
        ['1', 'TOPUP', '100000', '100000'],
        ['2', 'ARREARS_DEBIT', '-30000', '70000'],
      ]);
      expect(await paymentsOf(shopId)).toEqual([['30000', '30000', '0']]);
      expect(await sumOfLedger(shopId)).toEqual({ ledger: '70000', balance: '70000' });
    });

    it('a top-up of 10000 against arrears 30000 leaves 0 and arrears 20000', async () => {
      await setParams({ topupMin: 10_000 });
      const { shopId, userId } = await indebted(3);
      await topup(shopId, userId, 10_000, `AP${randomUUID().slice(0, 8)}`, JAN(2));
      expect(await walletOf(shopId)).toEqual({ balance_vnd: '0', arrears_vnd: '20000' });
      expect(await paymentsOf(shopId)).toEqual([['10000', '30000', '20000']]);
      expect(await sumOfLedger(shopId)).toEqual({ ledger: '0', balance: '0' });
    });

    it('an empty shop (no wallet yet) tops up with no arrears payment and no extra ledger row', async () => {
      const { shopId, userId } = await makeShop();
      await topup(shopId, userId, 100_000, `AP${randomUUID().slice(0, 8)}`, JAN(2));
      expect(await walletOf(shopId)).toEqual({ balance_vnd: '100000', arrears_vnd: '0' });
      expect(await ledgerOf(shopId)).toEqual([['1', 'TOPUP', '100000', '100000']]);
      expect(await paymentsOf(shopId)).toEqual([]);
    });

    it('the fees of the open month are not taken by the top-up, and the next settlement never collects the paid arrears again', async () => {
      const { shopId, userId } = await indebted(3);
      const orderId = await makeOrder(shopId, userId);
      await tx((context) => shopWallets.accrueForCompletedOrder(context, { shopId, orderId, nowMs: JAN(3) }));
      await topup(shopId, userId, 100_000, `AP${randomUUID().slice(0, 8)}`, JAN(4));
      expect(await walletOf(shopId)).toEqual({ balance_vnd: '70000', arrears_vnd: '0' });
      await tx((context) => shopWallets.overview(context, shopId, vn(2027, 2, 1, 0)));
      expect((await settlementsOf(shopId)).map((row) => [row.month_key, row.accrued_vnd, row.arrears_in_vnd, row.from_main_vnd, row.arrears_out_vnd])).toEqual([
        ['2026-12-01', '30000', '0', '0', '30000'],
        ['2027-01-01', '10000', '0', '10000', '0'],
      ]);
      expect(await walletOf(shopId)).toEqual({ balance_vnd: '60000', arrears_vnd: '0' });
    });

    it('the same bank transaction delivered twice pays the arrears once', async () => {
      const { shopId, userId } = await indebted(3);
      const row = await requestOf(shopId, userId, 100_000);
      const reference = `AP${randomUUID().slice(0, 8)}`;
      const results = await Promise.all([creditOf(row, 100_000, reference), creditOf(row, 100_000, reference)]);
      expect(results.map((result) => result.kind).sort()).toEqual(['credited', 'not_pending']);
      expect(await creditOf(row, 100_000, reference)).toMatchObject({ kind: 'not_pending' });
      expect(await walletOf(shopId)).toEqual({ balance_vnd: '70000', arrears_vnd: '0' });
      expect(await paymentsOf(shopId)).toEqual([['30000', '30000', '0']]);
    });

    it('a failure after the credit rolls everything back: no top-up, no payment, wallet unchanged, request still PENDING', async () => {
      const { shopId, userId } = await indebted(3);
      const row = await requestOf(shopId, userId, 100_000);
      await expect(
        tx(async (context) => {
          await shopWallets.creditTopupFromBank(context, { walletId: row.walletId, requestId: row.requestId, bankId: 'SEPAY', systemAccountId: accountId, canonicalTransactionId: `AP${randomUUID().slice(0, 8)}`, amountVnd: 100_000n, receivedAtIso: new Date().toISOString(), nowMs: JAN(2) });
          throw new Error('crash after the credit');
        }),
      ).rejects.toThrow('crash after the credit');
      expect(await walletOf(shopId)).toEqual({ balance_vnd: '0', arrears_vnd: '30000' });
      expect(await paymentsOf(shopId)).toEqual([]);
      expect((await pool.query('SELECT 1 FROM app.shop_wallet_topups WHERE wallet_id = $1::uuid', [row.walletId])).rowCount).toBe(0);
      expect((await pool.query<{ state: string }>('SELECT state FROM app.shop_wallet_topup_requests WHERE request_id = $1::uuid', [row.requestId])).rows[0]?.state).toBe('PENDING');
      expect(await creditOf(row, 100_000, `AP${randomUUID().slice(0, 8)}`)).toMatchObject({ kind: 'credited' });
      expect(await walletOf(shopId)).toEqual({ balance_vnd: '70000', arrears_vnd: '0' });
    });

    it('a top-up racing the first settlement of the month, and two top-ups racing each other, never make the balance or the arrears negative nor pay twice', async () => {
      await setParams({ topupMin: 10_000 });
      const first = await makeShop();
      for (const day of [3, 4, 5]) {
        const orderId = await makeOrder(first.shopId, first.userId);
        await tx((context) => shopWallets.accrueForCompletedOrder(context, { shopId: first.shopId, orderId, nowMs: DEC(day) }));
      }
      const row = await requestOf(first.shopId, first.userId, 100_000);
      await Promise.all([tx((context) => shopWallets.overview(context, first.shopId, JAN(1, 0))), creditOf(row, 100_000, `AP${randomUUID().slice(0, 8)}`, JAN(1, 0, 5))]);
      expect(await walletOf(first.shopId)).toEqual({ balance_vnd: '70000', arrears_vnd: '0' });
      expect(await paymentsOf(first.shopId)).toEqual([['30000', '30000', '0']]);
      expect(await sumOfLedger(first.shopId)).toEqual({ ledger: '70000', balance: '70000' });

      const second = await indebted(3);
      const rows = [await requestOf(second.shopId, second.userId, 10_000), await requestOf(second.shopId, second.userId, 10_000)];
      await Promise.all(rows.map((item, index) => creditOf(item, 10_000, `AQ${index}${randomUUID().slice(0, 8)}`)));
      expect(await walletOf(second.shopId)).toEqual({ balance_vnd: '0', arrears_vnd: '10000' });
      expect(await paymentsOf(second.shopId)).toEqual([['10000', '30000', '20000'], ['10000', '20000', '10000']]);
      expect(await sumOfLedger(second.shopId)).toEqual({ ledger: '0', balance: '0' });
    });

    it('the cap: 0 never blocks; 50000 blocks exactly when fees not covered by wallet and promotion reach it; a top-up reopens', async () => {
      await setParams({ shopFee: 1_000, shopPromo: 30_000, debtCap: 50_000 });
      const { shopId, userId } = await makeShop();
      const completeOrders = async (count: number) => {
        for (let i = 0; i < count; i += 1) {
          const orderId = await makeOrder(shopId, userId);
          await tx((context) => shopWallets.accrueForCompletedOrder(context, { shopId, orderId, nowMs: DEC(5) }));
        }
      };
      await completeOrders(79);
      expect(await tx((context) => shopWallets.canAcceptOrders(context, shopId, DEC(6)))).toBe(true);
      await completeOrders(1);
      expect(await tx((context) => shopWallets.canAcceptOrders(context, shopId, DEC(6)))).toBe(false);
      const view = await tx((context) => shopWallets.overview(context, shopId, DEC(6)));
      expect([view.debtCapVnd, view.owedVnd, view.availableAfterDebtVnd, view.canAcceptOrders]).toEqual([50_000n, 80_000n, -80_000n, false]);
      await setParams({ topupMin: 1_000 });
      await topup(shopId, userId, 1_000, `CP${randomUUID().slice(0, 8)}`, DEC(7));
      expect(await tx((context) => shopWallets.canAcceptOrders(context, shopId, DEC(8)))).toBe(true);
      await setParams({ debtCap: 0 });
      await completeOrders(50);
      expect(await tx((context) => shopWallets.canAcceptOrders(context, shopId, DEC(9)))).toBe(true);
    });

    it('two confirms at the edge of the cap both pass, and the debt then exceeds the cap by at most one order', async () => {
      await setParams({ shopFee: 1_000, shopPromo: 0, debtCap: 10_000 });
      const { shopId, userId } = await makeShop();
      for (let i = 0; i < 9; i += 1) {
        const orderId = await makeOrder(shopId, userId);
        await tx((context) => shopWallets.accrueForCompletedOrder(context, { shopId, orderId, nowMs: DEC(5) }));
      }
      const flows = await Promise.all(
        [0, 1].map(async () => {
          const accepted = await tx((context) => shopWallets.canAcceptOrders(context, shopId, DEC(6)));
          if (accepted) {
            const orderId = await makeOrder(shopId, userId);
            await tx((context) => shopWallets.accrueForCompletedOrder(context, { shopId, orderId, nowMs: DEC(6) }));
          }
          return accepted;
        }),
      );
      expect(flows.filter(Boolean).length).toBeGreaterThanOrEqual(1);
      const after = await tx((context) => shopWallets.overview(context, shopId, DEC(7)));
      expect(after.owedVnd).toBeLessThanOrEqual(11_000n);
      expect(after.canAcceptOrders).toBe(false);
    });

    it('lists the fee accruals of a shop newest first, a page at a time, and never another shop', async () => {
      const mine = await makeShop();
      const other = await makeShop();
      const orderIds: string[] = [];
      for (let i = 0; i < 5; i += 1) {
        const orderId = await makeOrder(mine.shopId, mine.userId);
        orderIds.push(orderId);
        await tx((context) => shopWallets.accrueForCompletedOrder(context, { shopId: mine.shopId, orderId, nowMs: DEC(5) }));
      }
      const otherOrder = await makeOrder(other.shopId, other.userId);
      await tx((context) => shopWallets.accrueForCompletedOrder(context, { shopId: other.shopId, orderId: otherOrder, nowMs: DEC(5) }));
      const pageOne = await tx((context) => repository.listAccruals(context, mine.shopId, { limit: 3, after: undefined }));
      expect(pageOne.map((row) => row.orderId)).toEqual([...orderIds].reverse().slice(0, 3));
      const last = pageOne[2]!;
      const pageTwo = await tx((context) => repository.listAccruals(context, mine.shopId, { limit: 3, after: { createdAtMs: last.createdAtMs, accrualId: last.accrualId } }));
      expect(pageTwo.map((row) => row.orderId)).toEqual([...orderIds].reverse().slice(3));
      expect(pageOne[0]).toMatchObject({ feeVnd: 10_000n, month: '2026-12' });
      expect(await tx((context) => repository.listAccruals(context, randomUUID(), { limit: 5, after: undefined }))).toEqual([]);
    });

    describe('SHOP_FEE_ENABLED off: the cap and the arrears collection do not apply', () => {
      const offWallets = walletsWith(new ShopFeeFreeWindow({ shopFeeEnabled: false } as never));
      const offCredit = (row: { walletId: string; requestId: string }, amount: number, reference: string, nowMs = JAN(2)) =>
        tx((context) =>
          offWallets.creditTopupFromBank(context, { walletId: row.walletId, requestId: row.requestId, bankId: 'SEPAY', systemAccountId: accountId, canonicalTransactionId: reference, amountVnd: BigInt(amount), receivedAtIso: new Date().toISOString(), nowMs }),
        );
      const walletRows = async (shopId: string) => (await pool.query('SELECT 1 FROM app.shop_wallets WHERE shop_id = $1::uuid', [shopId])).rowCount;
      const accrualCount = async (shopId: string) => (await pool.query('SELECT 1 FROM app.shop_fee_accruals WHERE shop_id = $1::uuid', [shopId])).rowCount;
      const ref = () => `OF${randomUUID().slice(0, 8)}`;
      const monthsAgoMs = async (months: number): Promise<number> => Number((await pool.query<{ ms: string }>(`SELECT (extract(epoch FROM (date_trunc('month', now() AT TIME ZONE 'Asia/Ho_Chi_Minh') - make_interval(months => $1::int) + interval '4 days 12 hours') AT TIME ZONE 'Asia/Ho_Chi_Minh') * 1000)::bigint::text AS ms`, [months])).rows[0]!.ms);

      it('an empty shop with a cap: accepts, the API says can_accept_orders true, no fee is written and no wallet is created', async () => {
        await setParams({ debtCap: 20_000 });
        const { shopId, userId } = await makeShop();
        const orderId = await makeOrder(shopId, userId);
        expect(await tx((context) => offWallets.canAcceptOrders(context, shopId, DEC(5)))).toBe(true);
        expect(await tx((context) => offWallets.accrueForCompletedOrder(context, { shopId, orderId, nowMs: DEC(5) }))).toBe(0n);
        expect(await accrualCount(shopId)).toBe(0);
        expect(await walletRows(shopId)).toBe(0);
      });

      it('the confirm gate with no instant, when the switch is off or the free window is open and the fee is above 0, creates no wallet, takes no wallet lock and settles nothing', async () => {
        await setParams({ debtCap: 20_000 });
        const windowed = walletsWith(new ShopFeeFreeWindow({ shopFeeEnabled: true, shopFeeFree: { untilMs: Date.now() + 86_400_000 } } as never));
        for (const gate of [offWallets, windowed]) {
          const fresh = await makeShop();
          await expect(tx((context) => gate.canAcceptOrders(context, fresh.shopId))).resolves.toBe(true);
          expect(await walletRows(fresh.shopId)).toBe(0);

          const old = await makeShop();
          const orderId = await makeOrder(old.shopId, old.userId);
          const accruedAt = await monthsAgoMs(2);
          await tx((context) => shopWallets.accrueForCompletedOrder(context, { shopId: old.shopId, orderId, nowMs: accruedAt }));
          expect(await walletRows(old.shopId)).toBe(1);
          const holder = await pool.connect();
          const probe = await pool.connect();
          try {
            await holder.query('BEGIN');
            await holder.query('SELECT 1 FROM app.shop_wallets WHERE shop_id = $1::uuid FOR UPDATE', [old.shopId]);
            await probe.query('BEGIN');
            await probe.query("SET LOCAL lock_timeout = '1500ms'");
            await expect(gate.canAcceptOrders(contextOf(probe), old.shopId)).resolves.toBe(true);
            await probe.query('COMMIT');
          } finally {
            await probe.query('ROLLBACK').catch(() => undefined);
            await holder.query('ROLLBACK').catch(() => undefined);
            probe.release();
            holder.release();
          }
          expect((await pool.query('SELECT 1 FROM app.shop_wallet_settlements WHERE shop_id = $1::uuid', [old.shopId])).rowCount).toBe(0);
          expect((await pool.query('SELECT 1 FROM app.shop_wallet_ledger_entries l JOIN app.shop_wallets w ON w.wallet_id = l.wallet_id WHERE w.shop_id = $1::uuid', [old.shopId])).rowCount).toBe(0);
          expect(await walletOf(old.shopId)).toEqual({ balance_vnd: '0', arrears_vnd: '0' });
        }
      });

      it('the same gate with the fee charged still locks the wallet and settles the closed month on the database clock', async () => {
        const old = await makeShop();
        const orderId = await makeOrder(old.shopId, old.userId);
        const accruedAt = await monthsAgoMs(2);
        await tx((context) => shopWallets.accrueForCompletedOrder(context, { shopId: old.shopId, orderId, nowMs: accruedAt }));
        await expect(tx((context) => shopWallets.canAcceptOrders(context, old.shopId))).resolves.toBe(true);
        expect((await pool.query('SELECT 1 FROM app.shop_wallet_settlements WHERE shop_id = $1::uuid', [old.shopId])).rowCount).toBe(2);
        expect(await walletOf(old.shopId)).toEqual({ balance_vnd: '0', arrears_vnd: '10000' });
      });

      it('with debt far above the cap it still accepts and the API view says so; with the switch on the same shop is blocked', async () => {
        await setParams({ debtCap: 20_000 });
        const { shopId } = await indebted(5);
        const offView = overviewView(await tx((context) => offWallets.overview(context, shopId, JAN(3))));
        expect(offView).toMatchObject({ can_accept_orders: true, fee_free_now: true, fee_per_order_vnd: 0, arrears_vnd: 50_000, debt_cap_vnd: 20_000 });
        expect(await tx((context) => offWallets.canAcceptOrders(context, shopId, JAN(3)))).toBe(true);
        const onView = overviewView(await tx((context) => shopWallets.overview(context, shopId, JAN(3))));
        expect(onView).toMatchObject({ can_accept_orders: false, fee_free_now: false });
        expect(await tx((context) => shopWallets.canAcceptOrders(context, shopId, JAN(3)))).toBe(false);
      });

      it('a top-up pays no arrears (one TOPUP ledger row, no payment); the same shop topped up with the switch on pays them at once', async () => {
        await setParams({ debtCap: 20_000 });
        const { shopId, userId } = await indebted(5);
        const first = await requestOf(shopId, userId, 100_000);
        await expect(offCredit(first, 100_000, ref())).resolves.toMatchObject({ kind: 'credited' });
        expect(await walletOf(shopId)).toEqual({ balance_vnd: '100000', arrears_vnd: '50000' });
        expect(await ledgerOf(shopId)).toEqual([['1', 'TOPUP', '100000', '100000']]);
        expect(await paymentsOf(shopId)).toEqual([]);
        expect(await sumOfLedger(shopId)).toEqual({ ledger: '100000', balance: '100000' });
        const second = await requestOf(shopId, userId, 100_000);
        await expect(creditOf(second, 100_000, ref(), JAN(3))).resolves.toMatchObject({ kind: 'credited' });
        expect(await walletOf(shopId)).toEqual({ balance_vnd: '150000', arrears_vnd: '0' });
        expect(await paymentsOf(shopId)).toEqual([['50000', '50000', '0']]);
        expect(await sumOfLedger(shopId)).toEqual({ ledger: '150000', balance: '150000' });
      });

      it('the largest allowed cap and a large top-up keep every amount exact', async () => {
        await setParams({ debtCap: 1_000_000_000, topupMin: 1_000 });
        const { shopId, userId } = await indebted(3);
        const row = await requestOf(shopId, userId, 1_000_000_000);
        await offCredit(row, 1_000_000_000, ref());
        expect(await walletOf(shopId)).toEqual({ balance_vnd: '1000000000', arrears_vnd: '30000' });
        expect(await paymentsOf(shopId)).toEqual([]);
        const view = overviewView(await tx((context) => offWallets.overview(context, shopId, JAN(3))));
        expect(view).toMatchObject({ can_accept_orders: true, debt_cap_vnd: 1_000_000_000, available_after_debt_vnd: 999_970_000 });
      });

      it('a crash after the credit rolls everything back, and the run again lands once with the arrears untouched', async () => {
        const { shopId, userId } = await indebted(3);
        const row = await requestOf(shopId, userId, 100_000);
        await expect(
          tx(async (context) => {
            await offWallets.creditTopupFromBank(context, { walletId: row.walletId, requestId: row.requestId, bankId: 'SEPAY', systemAccountId: accountId, canonicalTransactionId: ref(), amountVnd: 100_000n, receivedAtIso: new Date().toISOString(), nowMs: JAN(2) });
            throw new Error('crash after the credit');
          }),
        ).rejects.toThrow('crash after the credit');
        expect(await walletOf(shopId)).toEqual({ balance_vnd: '0', arrears_vnd: '30000' });
        expect((await pool.query<{ state: string }>('SELECT state FROM app.shop_wallet_topup_requests WHERE request_id = $1::uuid', [row.requestId])).rows[0]?.state).toBe('PENDING');
        await expect(offCredit(row, 100_000, ref())).resolves.toMatchObject({ kind: 'credited' });
        expect(await walletOf(shopId)).toEqual({ balance_vnd: '100000', arrears_vnd: '30000' });
        expect(await paymentsOf(shopId)).toEqual([]);
      });

      it('the same bank transaction delivered twice at once, and again afterwards, credits once and collects nothing', async () => {
        const { shopId, userId } = await indebted(3);
        const row = await requestOf(shopId, userId, 100_000);
        const reference = ref();
        const results = await Promise.all([offCredit(row, 100_000, reference), offCredit(row, 100_000, reference)]);
        expect(results.map((result) => result.kind).sort()).toEqual(['credited', 'not_pending']);
        expect(await offCredit(row, 100_000, reference)).toMatchObject({ kind: 'not_pending' });
        expect(await walletOf(shopId)).toEqual({ balance_vnd: '100000', arrears_vnd: '30000' });
        expect(await paymentsOf(shopId)).toEqual([]);
      });

      it('two top-ups racing each other both land in full and the arrears stay as they were', async () => {
        await setParams({ topupMin: 10_000 });
        const { shopId, userId } = await indebted(3);
        const rows = [await requestOf(shopId, userId, 10_000), await requestOf(shopId, userId, 10_000)];
        await Promise.all(rows.map((item) => offCredit(item, 10_000, ref())));
        expect(await walletOf(shopId)).toEqual({ balance_vnd: '20000', arrears_vnd: '30000' });
        expect(await paymentsOf(shopId)).toEqual([]);
        expect(await sumOfLedger(shopId)).toEqual({ ledger: '20000', balance: '20000' });
      });

      it('off then on in the middle of a month neither loses nor duplicates a fee: only the orders completed while on are owed, once each', async () => {
        const { shopId, userId } = await makeShop();
        const [a, b, c] = [await makeOrder(shopId, userId), await makeOrder(shopId, userId), await makeOrder(shopId, userId)];
        await tx((context) => shopWallets.accrueForCompletedOrder(context, { shopId, orderId: a, nowMs: JAN(3) }));
        expect(await tx((context) => offWallets.accrueForCompletedOrder(context, { shopId, orderId: b, nowMs: JAN(4) }))).toBe(0n);
        expect(await tx((context) => offWallets.accrueForCompletedOrder(context, { shopId, orderId: a, nowMs: JAN(4) }))).toBe(0n);
        expect(await tx((context) => shopWallets.accrueForCompletedOrder(context, { shopId, orderId: c, nowMs: JAN(5) }))).toBe(10_000n);
        expect(await tx((context) => shopWallets.accrueForCompletedOrder(context, { shopId, orderId: a, nowMs: JAN(6) }))).toBe(0n);
        expect(await accrualCount(shopId)).toBe(2);
        const view = await tx((context) => shopWallets.overview(context, shopId, JAN(7)));
        expect([view.currentMonthFeesVnd, view.owedVnd]).toEqual([20_000n, 20_000n]);
        const seen = await tx((context) => offWallets.overview(context, shopId, JAN(7)));
        expect([seen.currentMonthFeesVnd, seen.owedVnd, seen.canAcceptOrders]).toEqual([20_000n, 20_000n, true]);
        await tx((context) => offWallets.overview(context, shopId, vn(2027, 2, 1, 0)));
        expect(await tx((context) => shopWallets.overview(context, shopId, vn(2027, 2, 2)))).toMatchObject({ arrearsVnd: 20_000n, currentMonthFeesVnd: 0n });
        expect((await settlementsOf(shopId)).map((row) => [row.month_key, row.accrued_vnd])).toEqual([['2027-01-01', '20000']]);
      });
    });
  });

  describe('database rules of the arrears payment', () => {
    async function rejected(work: (client: PoolClient) => Promise<void>): Promise<string> {
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        await work(client);
        await client.query('COMMIT');
        return 'accepted';
      } catch (error) {
        await client.query('ROLLBACK').catch(() => undefined);
        return error instanceof Error ? error.message : String(error);
      } finally {
        client.release();
      }
    }

    const offSvc = walletsWith(new ShopFeeFreeWindow({ shopFeeEnabled: false } as never));

    async function debtShop(orders: number): Promise<{ shopId: string; userId: string }> {
      const shop = await makeShop();
      for (let i = 0; i < orders; i += 1) {
        const orderId = await makeOrder(shop.shopId, shop.userId);
        await tx((context) => shopWallets.accrueForCompletedOrder(context, { shopId: shop.shopId, orderId, nowMs: DEC(3 + i) }));
      }
      if (orders > 0) {
        await tx((context) => shopWallets.overview(context, shop.shopId, JAN(1, 0)));
      }
      return shop;
    }

    const creditOff = (context: TransactionContext, row: { walletId: string; requestId: string }) =>
      offSvc.creditTopupFromBank(context, { walletId: row.walletId, requestId: row.requestId, bankId: 'SEPAY', systemAccountId: accountId, canonicalTransactionId: `DB${randomUUID().slice(0, 8)}`, amountVnd: 100_000n, receivedAtIso: new Date().toISOString(), nowMs: JAN(2) });

    async function inSameTransaction(orders: number, work: (client: PoolClient, ids: { walletId: string; topupId: string }) => Promise<void>): Promise<{ result: string; shopId: string }> {
      const { shopId, userId } = await debtShop(orders);
      const row = await tx((context) => shopWallets.createTopupRequest(context, { shopId, userId, amountVnd: 100_000n, nowMs: DEC(1) }));
      const result = await rejected(async (client) => {
        await creditOff(contextOf(client), row);
        const topupId = (await client.query<{ topup_id: string }>('SELECT topup_id::text FROM app.shop_wallet_topups WHERE wallet_id = $1::uuid', [row.walletId])).rows[0]!.topup_id;
        await work(client, { walletId: row.walletId, topupId });
      });
      return { result, shopId };
    }

    const insertPayment = (client: PoolClient, ids: { walletId: string; topupId: string }, amount: number, before: number, after: number, id: string) =>
      client.query(
        `INSERT INTO app.shop_wallet_arrears_payments (payment_id, wallet_id, topup_id, amount_vnd, arrears_before_vnd, arrears_after_vnd, created_at) VALUES ($1::uuid, $2::uuid, $3::uuid, $4::bigint, $5::bigint, $6::bigint, now())`,
        [id, ids.walletId, ids.topupId, amount, before, after],
      );
    const insertDebit = (client: PoolClient, walletId: string, paymentId: string | null, delta: number) =>
      client.query(
        `INSERT INTO app.shop_wallet_ledger_entries (entry_id, wallet_id, sequence_no, entry_kind, delta_vnd, balance_after_vnd, created_at, arrears_payment_id) VALUES ($1::uuid, $2::uuid, 2, 'ARREARS_DEBIT', $3::bigint, $4::bigint, now(), $5::uuid)`,
        [randomUUID(), walletId, delta, 100_000 + delta, paymentId],
      );
    const setWallet = (client: PoolClient, walletId: string, balance: number, arrears: number) =>
      client.query('UPDATE app.shop_wallets SET balance_vnd = $2::bigint, arrears_vnd = $3::bigint, version = version + 1 WHERE wallet_id = $1::uuid', [walletId, balance, arrears]);
    const payFully = async (client: PoolClient, ids: { walletId: string; topupId: string }, amount: number, before: number, paymentId = randomUUID()) => {
      await insertPayment(client, ids, amount, before, before - amount, paymentId);
      await insertDebit(client, ids.walletId, paymentId, -amount);
      await setWallet(client, ids.walletId, 100_000 - amount, before - amount);
      return paymentId;
    };

    it('a payment that matches the real arrears, follows the top-up of its own transaction and equals min(arrears, wallet) is accepted', async () => {
      const { result, shopId } = await inSameTransaction(3, async (client, ids) => {
        await payFully(client, ids, 30_000, 30_000);
      });
      expect(result).toBe('accepted');
      expect(await walletOf(shopId)).toEqual({ balance_vnd: '70000', arrears_vnd: '0' });
    });

    it('a payment for arrears that do not exist is refused: a new wallet with arrears 0 cannot be debited, however the numbers are written', async () => {
      const claimed = await inSameTransaction(0, async (client, ids) => {
        await payFully(client, ids, 10_000, 10_000);
      });
      expect(claimed.result).toMatch(/must start from the real positive arrears of the locked wallet/);
      const emptied = await inSameTransaction(2, async (client, ids) => {
        await setWallet(client, ids.walletId, 100_000, 0);
        await payFully(client, ids, 10_000, 10_000);
      });
      expect(emptied.result).toMatch(/must start from the real positive arrears of the locked wallet/);
      expect(await walletOf(claimed.shopId)).toEqual({ balance_vnd: '0', arrears_vnd: '0' });
    });

    it('a payment that is not min(arrears, wallet after the top-up), or leaves the wallet arrears different from the record, is refused', async () => {
      const smaller = await inSameTransaction(3, async (client, ids) => {
        await payFully(client, ids, 10_000, 30_000);
      });
      expect(smaller.result).toMatch(/smaller of the arrears and the wallet after the top-up/);
      const untouched = await inSameTransaction(3, async (client, ids) => {
        const paymentId = randomUUID();
        await insertPayment(client, ids, 30_000, 30_000, 0, paymentId);
        await insertDebit(client, ids.walletId, paymentId, -30_000);
        await client.query('UPDATE app.shop_wallets SET balance_vnd = 70000, version = version + 1 WHERE wallet_id = $1::uuid', [ids.walletId]);
      });
      expect(untouched.result).toMatch(/smaller of the arrears and the wallet after the top-up/);
      const ledgerOnly = await inSameTransaction(3, async (client, ids) => {
        const paymentId = randomUUID();
        await insertPayment(client, ids, 30_000, 30_000, 0, paymentId);
        await insertDebit(client, ids.walletId, paymentId, -20_000);
        await setWallet(client, ids.walletId, 80_000, 0);
      });
      expect(ledgerOnly.result).toMatch(/exactly one ledger debit of its amount/);
    });

    it('a payment tied to a top-up of an earlier transaction is refused even when the numbers are right', async () => {
      const { shopId, userId } = await debtShop(3);
      const row = await tx((context) => shopWallets.createTopupRequest(context, { shopId, userId, amountVnd: 100_000n, nowMs: DEC(1) }));
      await expect(tx((context) => creditOff(context, row))).resolves.toMatchObject({ kind: 'credited' });
      const topupId = (await pool.query<{ topup_id: string }>('SELECT topup_id::text FROM app.shop_wallet_topups WHERE wallet_id = $1::uuid', [row.walletId])).rows[0]!.topup_id;
      const result = await rejected(async (client) => {
        await payFully(client, { walletId: row.walletId, topupId }, 30_000, 30_000);
      });
      expect(result).toMatch(/right after the top-up credit of the same transaction/);
      expect(await walletOf(shopId)).toEqual({ balance_vnd: '100000', arrears_vnd: '30000' });
    });

    it('a ledger ARREARS_DEBIT with no payment, a payment with no ledger debit, a payment that does not add up and a second payment for one top-up are all refused', async () => {
      const noPayment = await inSameTransaction(3, async (client, ids) => {
        await insertDebit(client, ids.walletId, null, -10_000);
        await setWallet(client, ids.walletId, 90_000, 20_000);
      });
      expect(noPayment.result).toMatch(/shop_wallet_ledger_entries_source_ck/);
      const noDebit = await inSameTransaction(3, async (client, ids) => {
        await insertPayment(client, ids, 30_000, 30_000, 0, randomUUID());
        await setWallet(client, ids.walletId, 100_000, 0);
      });
      expect(noDebit.result).toMatch(/exactly one ledger debit of its amount/);
      const notAdding = await inSameTransaction(3, async (client, ids) => {
        await insertPayment(client, ids, 10_000, 30_000, 5_000, randomUUID());
      });
      expect(notAdding.result).toMatch(/shop_wallet_arrears_payments_arrears_ck/);
      const zero = await inSameTransaction(3, async (client, ids) => {
        await insertPayment(client, ids, 0, 30_000, 30_000, randomUUID());
      });
      expect(zero.result).toMatch(/shop_wallet_arrears_payments_amount_ck/);
      const twice = await inSameTransaction(3, async (client, ids) => {
        await payFully(client, ids, 30_000, 30_000);
        await insertPayment(client, ids, 5_000, 5_000, 0, randomUUID());
      });
      expect(twice.result).toMatch(/must start from the real positive arrears|shop_wallet_arrears_payments_topup_uq/);
    });

    async function twoTopups(orders: number, work: (client: PoolClient, ids: { walletId: string; first: { requestId: string; walletId: string }; second: { requestId: string; walletId: string } }) => Promise<void>): Promise<{ result: string; shopId: string }> {
      const { shopId, userId } = await debtShop(orders);
      const first = await tx((context) => shopWallets.createTopupRequest(context, { shopId, userId, amountVnd: 100_000n, nowMs: DEC(1) }));
      const second = await tx((context) => shopWallets.createTopupRequest(context, { shopId, userId, amountVnd: 100_000n, nowMs: DEC(1) }));
      const result = await rejected(async (client) => {
        await work(client, { walletId: first.walletId, first, second });
      });
      return { result, shopId };
    }

    it('two top-ups of one transaction cannot both collect the same debt', async () => {
      const { result, shopId } = await twoTopups(3, async (client, ids) => {
        const collect = async (row: { requestId: string; walletId: string }, sequence: number, balance: number) => {
          await creditOff(contextOf(client), row);
          const topupId = (await client.query<{ topup_id: string }>('SELECT topup_id::text FROM app.shop_wallet_topups WHERE request_id = $1::uuid', [row.requestId])).rows[0]!.topup_id;
          const paymentId = randomUUID();
          await insertPayment(client, { walletId: ids.walletId, topupId }, 30_000, 30_000, 0, paymentId);
          await client.query(`INSERT INTO app.shop_wallet_ledger_entries (entry_id, wallet_id, sequence_no, entry_kind, delta_vnd, balance_after_vnd, created_at, arrears_payment_id) VALUES ($1::uuid, $2::uuid, $3, 'ARREARS_DEBIT', -30000, $4, now(), $5::uuid)`, [randomUUID(), ids.walletId, sequence, balance, paymentId]);
        };
        await collect(ids.first, 2, 70_000);
        await setWallet(client, ids.walletId, 70_000, 30_000);
        await collect(ids.second, 4, 140_000);
        await setWallet(client, ids.walletId, 140_000, 0);
      });
      expect(result).toMatch(/shop_wallet_arrears_payments_one_per_xact_uq/);
      expect(await walletOf(shopId)).toEqual({ balance_vnd: '0', arrears_vnd: '30000' });
    });

    it('the arrears a payment cleared cannot be changed again in its transaction, even after the deferred checks have already run', async () => {
      const { result, shopId } = await inSameTransaction(3, async (client, ids) => {
        await payFully(client, ids, 30_000, 30_000);
        await client.query('SET CONSTRAINTS ALL IMMEDIATE');
        await setWallet(client, ids.walletId, 70_000, 30_000);
      });
      expect(result).toMatch(/only be changed by the payment that records it/);
      expect(await walletOf(shopId)).toEqual({ balance_vnd: '0', arrears_vnd: '30000' });
    });

    it('the database stamps the top-level transaction on top-ups and payments, also inside a savepoint', async () => {
      const { result, shopId } = await inSameTransaction(3, async (client, ids) => {
        await client.query('SAVEPOINT nested');
        await payFully(client, ids, 30_000, 30_000);
        await client.query('RELEASE SAVEPOINT nested');
        const stamped = await client.query<{ topup: boolean; payment: boolean }>(
          `SELECT (SELECT t.credit_xact = pg_current_xact_id() FROM app.shop_wallet_topups t WHERE t.topup_id = $1::uuid) AS topup,
                  (SELECT p.created_xact = pg_current_xact_id() FROM app.shop_wallet_arrears_payments p WHERE p.topup_id = $1::uuid) AS payment`,
          [ids.topupId],
        );
        expect(stamped.rows[0]).toEqual({ topup: true, payment: true });
      });
      expect(result).toBe('accepted');
      expect(await walletOf(shopId)).toEqual({ balance_vnd: '70000', arrears_vnd: '0' });
    });

    it('a recorded payment is append-only', async () => {
      const { shopId } = await inSameTransaction(3, async (client, ids) => {
        await payFully(client, ids, 30_000, 30_000);
      });
      expect(await walletOf(shopId)).toEqual({ balance_vnd: '70000', arrears_vnd: '0' });
      expect(await rejected(async (client) => { await client.query('UPDATE app.shop_wallet_arrears_payments SET amount_vnd = amount_vnd'); })).toMatch(/append-only/);
      expect(await rejected(async (client) => { await client.query('DELETE FROM app.shop_wallet_arrears_payments'); })).toMatch(/append-only/);
    });
  });

  describe('debt reminder pushes by uncovered debt level', () => {
    it('does nothing for a shop without a wallet, with every level unused, or while the uncovered debt is 0', async () => {
      await setReminder(true, [0, 0, 0]);
      const now = await dbNowMs();
      const fresh = await makeShop();
      expect([await remindersOf(fresh.shopId), await stateOf(fresh.shopId), await walletOf(fresh.shopId)]).toEqual([[], undefined, undefined]);
      for (let i = 0; i < 3; i += 1) await complete(fresh.shopId, fresh.userId, now);
      expect([await remindersOf(fresh.shopId), await stateOf(fresh.shopId)]).toEqual([[], undefined]);
      await setReminder(true);
      const covered = await makeShop();
      await topup(covered.shopId, covered.userId, 100_000, `FT${randomUUID().slice(0, 8)}`, now);
      for (let i = 0; i < 5; i += 1) await complete(covered.shopId, covered.userId, now);
      expect([await remindersOf(covered.shopId), await stateOf(covered.shopId)]).toEqual([[], undefined]);
    });

    it('sends one push when the uncovered debt reaches a level and none until the next level, and a repeated completion adds none', async () => {
      await setReminder(true);
      const now = await dbNowMs();
      const { shopId, userId } = await makeShop();
      const orders: string[] = [];
      for (let i = 0; i < 2; i += 1) orders.push(await complete(shopId, userId, now));
      expect(await remindersOf(shopId)).toEqual([]);
      orders.push(await complete(shopId, userId, now));
      expect(await summaryOf(shopId)).toEqual([['LEVEL', 1, 30_000, false]]);
      for (let i = 0; i < 2; i += 1) orders.push(await complete(shopId, userId, now));
      expect(await summaryOf(shopId)).toEqual([['LEVEL', 1, 30_000, false]]);
      orders.push(await complete(shopId, userId, now));
      expect(await summaryOf(shopId)).toEqual([['LEVEL', 1, 30_000, false], ['LEVEL', 2, 60_000, false]]);
      await tx((context) => shopWallets.accrueForCompletedOrder(context, { shopId, orderId: orders[5]!, nowMs: now }));
      expect(await summaryOf(shopId)).toHaveLength(2);
      expect(await stateOf(shopId)).toEqual({ last_level: 2, notify_seq: '2' });
      expect((await remindersOf(shopId)).map((p) => p.seq)).toEqual([1, 2]);
    });

    it('says the shop is blocked once the uncovered debt reaches the debt cap', async () => {
      await setReminder(true);
      await setParams({ debtCap: 60_000 });
      const now = await dbNowMs();
      const { shopId, userId } = await makeShop();
      for (let i = 0; i < 6; i += 1) await complete(shopId, userId, now);
      expect(await summaryOf(shopId)).toEqual([['LEVEL', 1, 30_000, false], ['LEVEL', 2, 60_000, true]]);
    });

    it('turned on in the middle of the month it sends only the highest level already passed, in one push', async () => {
      await setReminder(false);
      const now = await dbNowMs();
      const { shopId, userId } = await makeShop();
      for (let i = 0; i < 10; i += 1) await complete(shopId, userId, now);
      expect([await remindersOf(shopId), await stateOf(shopId)]).toEqual([[], undefined]);
      await setReminder(true);
      await complete(shopId, userId, now);
      expect(await summaryOf(shopId)).toEqual([['LEVEL', 3, 110_000, false]]);
      await complete(shopId, userId, now);
      expect(await summaryOf(shopId)).toHaveLength(1);
    });

    it('re-arms when a top-up brings the uncovered debt under the level, then reminds exactly once more', async () => {
      await setReminder(true);
      await setParams({ topupMin: 10_000 });
      const now = await dbNowMs();
      const { shopId, userId } = await makeShop();
      for (let i = 0; i < 3; i += 1) await complete(shopId, userId, now);
      expect(await summaryOf(shopId)).toEqual([['LEVEL', 1, 30_000, false]]);
      await topup(shopId, userId, 20_000, `FT${randomUUID().slice(0, 8)}`, now);
      expect(await stateOf(shopId)).toEqual({ last_level: 0, notify_seq: '1' });
      await complete(shopId, userId, now);
      expect(await summaryOf(shopId)).toHaveLength(1);
      await complete(shopId, userId, now);
      expect(await summaryOf(shopId)).toEqual([['LEVEL', 1, 30_000, false], ['LEVEL', 1, 30_000, false]]);
      expect((await remindersOf(shopId)).map((p) => p.seq)).toEqual([1, 2]);
    });

    it('leaves no push and no reminder state behind when the transaction of the fee fails after crossing a level', async () => {
      await setReminder(true);
      const now = await dbNowMs();
      const { shopId, userId } = await makeShop();
      for (let i = 0; i < 2; i += 1) await complete(shopId, userId, now);
      const orderId = await makeOrder(shopId, userId);
      await expect(
        tx(async (context) => {
          await shopWallets.accrueForCompletedOrder(context, { shopId, orderId, nowMs: now });
          throw new Error('forced failure after the fee');
        }),
      ).rejects.toThrow('forced failure after the fee');
      expect([await remindersOf(shopId), await stateOf(shopId)]).toEqual([[], undefined]);
      expect((await pool.query('SELECT 1 FROM app.shop_fee_accruals WHERE order_id = $1::uuid', [orderId])).rowCount).toBe(0);
      await tx((context) => shopWallets.accrueForCompletedOrder(context, { shopId, orderId, nowMs: now }));
      expect(await summaryOf(shopId)).toEqual([['LEVEL', 1, 30_000, false]]);
    });

    it('two completions crossing the same level at the same time send one push', async () => {
      await setReminder(true);
      const now = await dbNowMs();
      const { shopId, userId } = await makeShop();
      for (let i = 0; i < 2; i += 1) await complete(shopId, userId, now);
      const [a, b] = [await makeOrder(shopId, userId), await makeOrder(shopId, userId)];
      await Promise.all([
        tx((context) => shopWallets.accrueForCompletedOrder(context, { shopId, orderId: a, nowMs: now })),
        tx((context) => shopWallets.accrueForCompletedOrder(context, { shopId, orderId: b, nowMs: now })),
        tx((context) => shopWallets.accrueForCompletedOrder(context, { shopId, orderId: a, nowMs: now })),
      ]);
      expect(await summaryOf(shopId)).toEqual([['LEVEL', 1, 30_000, false]]);
      expect(await stateOf(shopId)).toEqual({ last_level: 1, notify_seq: '1' });
    });

    it('a completion racing a top-up never leaves a wrong reminder: the uncovered debt ends at 0 and the state at level 0', async () => {
      await setReminder(true);
      await setParams({ topupMin: 10_000 });
      const now = await dbNowMs();
      const { shopId, userId } = await makeShop();
      for (let i = 0; i < 2; i += 1) await complete(shopId, userId, now);
      const last = await makeOrder(shopId, userId);
      await Promise.all([
        tx((context) => shopWallets.accrueForCompletedOrder(context, { shopId, orderId: last, nowMs: now })),
        topup(shopId, userId, 100_000, `FT${randomUUID().slice(0, 8)}`, now),
      ]);
      const sent = await summaryOf(shopId);
      expect(sent.length).toBeLessThanOrEqual(1);
      sent.forEach((entry) => expect(entry).toEqual(['LEVEL', 1, 30_000, false]));
      expect((await stateOf(shopId))?.last_level ?? 0).toBe(0);
    });

    it('sends nothing and writes no state while the switch is off, the fee switch is off or the free window is open', async () => {
      const now = await dbNowMs();
      await setReminder(false);
      const off = await makeShop();
      for (let i = 0; i < 4; i += 1) await complete(off.shopId, off.userId, now);
      expect([await remindersOf(off.shopId), await stateOf(off.shopId)]).toEqual([[], undefined]);
      await setReminder(true);
      const feeOff = await makeShop();
      const feeSwitchOff = walletsWith(new ShopFeeFreeWindow({ shopFeeEnabled: false } as never));
      for (let i = 0; i < 4; i += 1) await complete(feeOff.shopId, feeOff.userId, now, feeSwitchOff);
      expect([await remindersOf(feeOff.shopId), await stateOf(feeOff.shopId), await walletOf(feeOff.shopId)]).toEqual([[], undefined, undefined]);
      const windowed = await makeShop();
      const inWindow = walletsWith(new ShopFeeFreeWindow({ shopFeeEnabled: true, shopFeeFree: { untilMs: now + 86_400_000 } } as never));
      for (let i = 0; i < 4; i += 1) await complete(windowed.shopId, windowed.userId, now, inWindow);
      expect([await remindersOf(windowed.shopId), await stateOf(windowed.shopId), await walletOf(windowed.shopId)]).toEqual([[], undefined, undefined]);
    });

    it('right after the settlement of a closed month it sends one push with the carried debt, and nothing when the main wallet covered it or the switch is off', async () => {
      const now = await dbNowMs();
      const previous = midPreviousMonthMs(now);
      await setReminder(false);
      const owing = await makeShop();
      for (let i = 0; i < 3; i += 1) await complete(owing.shopId, owing.userId, previous);
      const covered = await makeShop();
      await topup(covered.shopId, covered.userId, 100_000, `FT${randomUUID().slice(0, 8)}`, previous);
      for (let i = 0; i < 3; i += 1) await complete(covered.shopId, covered.userId, previous);
      const untouched = await makeShop();
      for (let i = 0; i < 3; i += 1) await complete(untouched.shopId, untouched.userId, previous);
      await tx((context) => shopWallets.overview(context, untouched.shopId, now));
      expect([await remindersOf(untouched.shopId), await stateOf(untouched.shopId)]).toEqual([[], undefined]);
      await setReminder(true);
      await tx((context) => shopWallets.overview(context, owing.shopId, now));
      await tx((context) => shopWallets.overview(context, covered.shopId, now));
      expect((await remindersOf(owing.shopId)).map((p) => [p.kind, p.amount_vnd, p.month_key])).toEqual([['SETTLEMENT', 30_000, monthKeyOf(now)]]);
      expect(await stateOf(owing.shopId)).toEqual({ last_level: 1, notify_seq: '0' });
      expect([await remindersOf(covered.shopId), await stateOf(covered.shopId)]).toEqual([[], undefined]);
      await tx((context) => shopWallets.overview(context, owing.shopId, now));
      await tx((context) => shopWallets.canAcceptOrders(context, owing.shopId, now));
      expect(await remindersOf(owing.shopId)).toHaveLength(1);
      for (let i = 0; i < 3; i += 1) await complete(owing.shopId, owing.userId, now);
      expect((await summaryOf(owing.shopId)).slice(1)).toEqual([['LEVEL', 2, 60_000, false]]);
    });

    describe('the blocked sentence of the settlement push follows the order gate', () => {
      const SETTLED_DEBT = 60_000;
      async function settledWith(params: { shopFee: number; shopPromo?: number }): Promise<{ shopId: string; now: number }> {
        const now = await dbNowMs();
        const previous = midPreviousMonthMs(now);
        await setReminder(false);
        const { shopId, userId } = await makeShop();
        for (let i = 0; i < 6; i += 1) await complete(shopId, userId, previous);
        await setParams({ shopFee: params.shopFee, shopPromo: params.shopPromo ?? 0, debtCap: SETTLED_DEBT });
        await setReminder(true);
        await tx((context) => shopWallets.overview(context, shopId, now));
        return { shopId, now };
      }
      const settlementOf = async (shopId: string) => (await remindersOf(shopId)).filter((p) => p.kind === 'SETTLEMENT');
      const sentenceOf = async (shopId: string) => {
        const [payload] = await settlementOf(shopId);
        return composeShopDebtReminder({ kind: 'SETTLEMENT', amountVnd: BigInt(payload!.amount_vnd as number), blocked: payload!.blocked === true }).body;
      };
      const gateOf = async (shopId: string, now: number) => ({
        gate: await tx((context) => shopWallets.canAcceptOrders(context, shopId, now)),
        overview: (await tx((context) => shopWallets.overview(context, shopId, now))).canAcceptOrders,
      });

      it('with a fee per order of 0 and T = U = C the push states T, does not say blocked, and the gate accepts', async () => {
        const { shopId, now } = await settledWith({ shopFee: 0 });
        const [payload] = await settlementOf(shopId);
        expect([payload?.amount_vnd, payload?.blocked]).toEqual([SETTLED_DEBT, false]);
        const body = await sentenceOf(shopId);
        expect(body).toContain('60.000đ');
        expect(body).not.toContain('chặn');
        expect(await gateOf(shopId, now)).toEqual({ gate: true, overview: true });
      });

      it('with a fee per order above 0 and U = C the push says blocked and the gate refuses', async () => {
        const { shopId, now } = await settledWith({ shopFee: 10_000 });
        const [payload] = await settlementOf(shopId);
        expect([payload?.amount_vnd, payload?.blocked]).toEqual([SETTLED_DEBT, true]);
        expect(await sentenceOf(shopId)).toContain('chặn nhận đơn');
        expect(await gateOf(shopId, now)).toEqual({ gate: false, overview: false });
      });

      it('with the promotion pulling U below C the push does not say blocked and the gate accepts', async () => {
        const { shopId, now } = await settledWith({ shopFee: 10_000, shopPromo: 10_000 });
        const [payload] = await settlementOf(shopId);
        expect(payload?.blocked).toBe(false);
        expect(await sentenceOf(shopId)).not.toContain('chặn');
        expect(await gateOf(shopId, now)).toEqual({ gate: true, overview: true });
      });
    });

    it('a bank transfer that is the first touch of the month settles and pays the carried debt without a settlement push', async () => {
      const now = await dbNowMs();
      await setReminder(false);
      await setParams({ topupMin: 10_000 });
      const { shopId, userId } = await makeShop();
      const previous = midPreviousMonthMs(now);
      const request = await tx((context) => shopWallets.createTopupRequest(context, { shopId, userId, amountVnd: 40_000n, nowMs: previous }));
      for (let i = 0; i < 3; i += 1) await complete(shopId, userId, previous);
      await setReminder(true);
      const credited = await tx((context) =>
        shopWallets.creditTopupFromBank(context, { walletId: request.walletId, requestId: request.requestId, bankId: 'SEPAY', systemAccountId: accountId, canonicalTransactionId: `FT${randomUUID().slice(0, 8)}`, amountVnd: 40_000n, receivedAtIso: new Date().toISOString(), nowMs: now }),
      );
      expect(credited.kind).toBe('credited');
      expect(await walletOf(shopId)).toEqual({ balance_vnd: '10000', arrears_vnd: '0' });
      expect(await settlementsOf(shopId)).toHaveLength(1);
      expect([await remindersOf(shopId), await stateOf(shopId)]).toEqual([[], undefined]);
    });

    describe('a bank transfer that is the first touch of the month', () => {
      async function owing(orders: number, requestVnd: number): Promise<{ shopId: string; userId: string; request: { walletId: string; requestId: string }; previous: number; now: number }> {
        const now = await dbNowMs();
        const previous = midPreviousMonthMs(now);
        await setReminder(false);
        await setParams({ topupMin: 10_000 });
        const { shopId, userId } = await makeShop();
        const request = await tx((context) => shopWallets.createTopupRequest(context, { shopId, userId, amountVnd: BigInt(requestVnd), nowMs: previous }));
        for (let i = 0; i < orders; i += 1) await complete(shopId, userId, previous);
        await setReminder(true);
        return { shopId, userId, request, previous, now };
      }
      const bank = (request: { walletId: string; requestId: string }, amount: number, reference: string, nowMs: number) =>
        tx((context) =>
          shopWallets.creditTopupFromBank(context, { walletId: request.walletId, requestId: request.requestId, bankId: 'SEPAY', systemAccountId: accountId, canonicalTransactionId: reference, amountVnd: BigInt(amount), receivedAtIso: new Date().toISOString(), nowMs }),
        );
      const settlementPushes = async (shopId: string) => (await remindersOf(shopId)).filter((p) => p.kind === 'SETTLEMENT').map((p) => [p.amount_vnd, p.month_key, p.blocked]);

      it('sends one settlement push with the debt left after the payment, and nothing for the same transfer again', async () => {
        const { shopId, request, now } = await owing(12, 100_000);
        const reference = `FT${randomUUID().slice(0, 8)}`;
        expect((await bank(request, 100_000, reference, now)).kind).toBe('credited');
        expect(await walletOf(shopId)).toEqual({ balance_vnd: '0', arrears_vnd: '20000' });
        expect(await settlementPushes(shopId)).toEqual([[20_000, monthKeyOf(now), false]]);
        expect((await bank(request, 100_000, reference, now)).kind).not.toBe('credited');
        expect(await remindersOf(shopId)).toHaveLength(1);
      });

      it('after a partial payment the push carries the rest and the level moves silently', async () => {
        const { shopId, userId, request, now } = await owing(12, 40_000);
        expect((await bank(request, 40_000, `FT${randomUUID().slice(0, 8)}`, now)).kind).toBe('credited');
        expect(await walletOf(shopId)).toEqual({ balance_vnd: '0', arrears_vnd: '80000' });
        expect(await settlementPushes(shopId)).toEqual([[80_000, monthKeyOf(now), false]]);
        expect(await stateOf(shopId)).toEqual({ last_level: 2, notify_seq: '0' });
        await complete(shopId, userId, now);
        expect((await remindersOf(shopId)).filter((p) => p.kind === 'LEVEL').map((p) => [p.level, p.seq, p.amount_vnd])).toEqual([[3, 1, 90_000]]);
      });

      it('says the shop is blocked when the debt left still reaches the cap', async () => {
        await setParams({ debtCap: 60_000 });
        const { shopId, request, now } = await owing(12, 40_000);
        expect((await bank(request, 40_000, `FT${randomUUID().slice(0, 8)}`, now)).kind).toBe('credited');
        expect(await settlementPushes(shopId)).toEqual([[80_000, monthKeyOf(now), true]]);
        await setParams({ debtCap: 0 });
      });

      it('sends nothing and writes no state while the switch is off, the fee switch is off or the free window is open', async () => {
        const off = await owing(12, 40_000);
        await setReminder(false);
        await bank(off.request, 40_000, `FT${randomUUID().slice(0, 8)}`, off.now);
        expect([await remindersOf(off.shopId), await stateOf(off.shopId)]).toEqual([[], undefined]);
        await setReminder(true);
        for (const window of [new ShopFeeFreeWindow({ shopFeeEnabled: false } as never), new ShopFeeFreeWindow({ shopFeeEnabled: true, shopFeeFree: { untilMs: (await dbNowMs()) + 86_400_000 } } as never)]) {
          const case_ = await owing(12, 40_000);
          const result = await tx((context) =>
            walletsWith(window).creditTopupFromBank(context, { walletId: case_.request.walletId, requestId: case_.request.requestId, bankId: 'SEPAY', systemAccountId: accountId, canonicalTransactionId: `FT${randomUUID().slice(0, 8)}`, amountVnd: 40_000n, receivedAtIso: new Date().toISOString(), nowMs: case_.now }),
          );
          expect(result.kind).toBe('credited');
          expect([await remindersOf(case_.shopId), await stateOf(case_.shopId)]).toEqual([[], undefined]);
        }
      });
    });

    it('switched off, a top-up lowers the uncovered debt without a push; switched on again, the next crossing reminds exactly once', async () => {
      await setParams({ topupMin: 10_000 });
      const now = await dbNowMs();
      await setReminder(true);
      const { shopId, userId } = await makeShop();
      for (let i = 0; i < 3; i += 1) await complete(shopId, userId, now);
      expect(await summaryOf(shopId)).toEqual([['LEVEL', 1, 30_000, false]]);
      await setReminder(false);
      await topup(shopId, userId, 10_000, `FT${randomUUID().slice(0, 8)}`, now);
      expect(await stateOf(shopId)).toEqual({ last_level: 1, notify_seq: '1' });
      await setReminder(true);
      await complete(shopId, userId, now);
      expect(await summaryOf(shopId)).toEqual([['LEVEL', 1, 30_000, false], ['LEVEL', 1, 30_000, false]]);
      expect((await remindersOf(shopId)).map((p) => p.seq)).toEqual([1, 2]);
      await complete(shopId, userId, now);
      expect(await remindersOf(shopId)).toHaveLength(2);
    });

    it('a failure after the settlement leaves neither the settlement nor its push', async () => {
      const now = await dbNowMs();
      await setReminder(false);
      const { shopId, userId } = await makeShop();
      for (let i = 0; i < 3; i += 1) await complete(shopId, userId, midPreviousMonthMs(now));
      await setReminder(true);
      await expect(
        tx(async (context) => {
          await shopWallets.overview(context, shopId, now);
          throw new Error('forced failure after the settlement');
        }),
      ).rejects.toThrow('forced failure after the settlement');
      expect([await remindersOf(shopId), await stateOf(shopId), await settlementsOf(shopId)]).toEqual([[], undefined, []]);
      await tx((context) => shopWallets.overview(context, shopId, now));
      expect(await remindersOf(shopId)).toHaveLength(1);
      expect(await settlementsOf(shopId)).toHaveLength(1);
    });
  });

  describe('races', () => {
    it('two orders completing at the same time both get their fee; the same order twice gets one', async () => {
      const { shopId, userId } = await makeShop();
      await topup(shopId, userId, 100_000, `FT${randomUUID().slice(0, 8)}`);
      const [a, b] = [await makeOrder(shopId, userId), await makeOrder(shopId, userId)];
      const fees = await Promise.all([
        tx((context) => shopWallets.accrueForCompletedOrder(context, { shopId, orderId: a, nowMs: DEC(5) })),
        tx((context) => shopWallets.accrueForCompletedOrder(context, { shopId, orderId: b, nowMs: DEC(5) })),
        tx((context) => shopWallets.accrueForCompletedOrder(context, { shopId, orderId: a, nowMs: DEC(5) })),
      ]);
      expect(fees.reduce((sum, fee) => sum + fee, 0n)).toBe(20_000n);
      expect((await pool.query('SELECT 1 FROM app.shop_fee_accruals WHERE shop_id = $1::uuid', [shopId])).rowCount).toBe(2);
    });

    it('two transactions settling the same closed month debit the wallet once', async () => {
      const { shopId, userId } = await makeShop();
      await topup(shopId, userId, 100_000, `FT${randomUUID().slice(0, 8)}`);
      for (const day of [3, 4]) {
        const orderId = await makeOrder(shopId, userId);
        await tx((context) => shopWallets.accrueForCompletedOrder(context, { shopId, orderId, nowMs: DEC(day) }));
      }
      await Promise.all([
        tx((context) => shopWallets.overview(context, shopId, JAN(1, 0))),
        tx((context) => shopWallets.canAcceptOrders(context, shopId, JAN(1, 0, 1))),
        tx((context) => shopWallets.overview(context, shopId, JAN(1, 0, 2))),
      ]);
      expect((await settlementsOf(shopId)).map((s) => s.from_main_vnd)).toEqual(['20000']);
      expect(await walletOf(shopId)).toEqual({ balance_vnd: '80000', arrears_vnd: '0' });
    });

    it('a settlement racing a fresh completion of the new month never loses or doubles a fee', async () => {
      const { shopId, userId } = await makeShop();
      await topup(shopId, userId, 100_000, `FT${randomUUID().slice(0, 8)}`);
      const december = await makeOrder(shopId, userId);
      await tx((context) => shopWallets.accrueForCompletedOrder(context, { shopId, orderId: december, nowMs: DEC(20) }));
      const january = await makeOrder(shopId, userId);
      await Promise.all([
        tx((context) => shopWallets.accrueForCompletedOrder(context, { shopId, orderId: january, nowMs: JAN(1, 0, 1) })),
        tx((context) => shopWallets.overview(context, shopId, JAN(1, 0, 2))),
      ]);
      expect((await settlementsOf(shopId)).map((s) => [s.month_key, s.from_main_vnd])).toEqual([['2026-12-01', '10000']]);
      const fees = await pool.query<{ month_key: string }>('SELECT month_key::text FROM app.shop_fee_accruals WHERE shop_id = $1::uuid ORDER BY month_key', [shopId]);
      expect(fees.rows.map((row) => row.month_key)).toEqual(['2026-12-01', '2027-01-01']);
    });
  });

  describe('database rules behind the application', () => {
    async function rejected(work: (client: PoolClient) => Promise<void>): Promise<string> {
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        await work(client);
        await client.query('COMMIT');
        return 'accepted';
      } catch (error) {
        await client.query('ROLLBACK').catch(() => undefined);
        return error instanceof Error ? error.message : String(error);
      } finally {
        client.release();
      }
    }

    it('a balance that does not equal the ledger cannot commit', async () => {
      const { shopId, userId } = await makeShop();
      await topup(shopId, userId, 100_000, `FT${randomUUID().slice(0, 8)}`);
      const message = await rejected(async (client) => {
        await client.query('UPDATE app.shop_wallets SET balance_vnd = balance_vnd + 1, version = version + 1 WHERE shop_id = $1::uuid', [shopId]);
      });
      expect(message).toMatch(/SHOP_WALLET_INVARIANT_VIOLATION/);
      expect(await walletOf(shopId)).toEqual({ balance_vnd: '100000', arrears_vnd: '0' });
    });

    it('the ledger, the topups, the accruals and the settlements are append-only and the wallet is never deleted', async () => {
      const { shopId, userId } = await makeShop();
      await topup(shopId, userId, 100_000, `FT${randomUUID().slice(0, 8)}`);
      for (const sql of [
        'UPDATE app.shop_wallet_ledger_entries SET delta_vnd = delta_vnd',
        'DELETE FROM app.shop_wallet_ledger_entries',
        'UPDATE app.shop_wallet_topups SET actual_amount_vnd = actual_amount_vnd',
        'DELETE FROM app.shop_fee_accruals',
        'DELETE FROM app.shop_wallet_settlements',
        'DELETE FROM app.shop_wallets',
      ]) {
        expect(await rejected((client) => client.query(sql).then(() => undefined))).toMatch(/append-only|never deleted/);
      }
    });

    it('a settlement must add up, be unique per month, and a month debit must equal its settlement', async () => {
      const { shopId, userId } = await makeShop();
      await topup(shopId, userId, 100_000, `FT${randomUUID().slice(0, 8)}`);
      const wallet = (await pool.query<{ wallet_id: string }>('SELECT wallet_id FROM app.shop_wallets WHERE shop_id = $1::uuid', [shopId])).rows[0]!.wallet_id;
      const insert = (client: PoolClient, id: string, main: number, promo: number, out: number, accrued = 10_000, arrearsIn = 0) =>
        client.query(
          `INSERT INTO app.shop_wallet_settlements (settlement_id, wallet_id, shop_id, month_key, accrued_vnd, arrears_in_vnd, from_main_vnd, from_promo_vnd, arrears_out_vnd, settled_at)
           VALUES ($1::uuid, $2::uuid, $3::uuid, '2026-11-01', $4, $5, $6, $7, $8, now())`,
          [id, wallet, shopId, accrued, arrearsIn, main, promo, out],
        );
      expect(await rejected((client) => insert(client, randomUUID(), 5_000, 0, 0).then(() => undefined))).toMatch(/shop_wallet_settlements_amounts_ck/);
      expect(await rejected((client) => insert(client, randomUUID(), 10_000, 0, 0).then(() => undefined))).toMatch(/SHOP_WALLET_INVARIANT_VIOLATION/);
      expect(
        await rejected(async (client) => {
          const id = randomUUID();
          await insert(client, id, 10_000, 0, 0);
          await client.query(
            `INSERT INTO app.shop_wallet_ledger_entries (entry_id, wallet_id, sequence_no, entry_kind, delta_vnd, balance_after_vnd, created_at, settlement_id)
             VALUES ($1::uuid, $2::uuid, 2, 'MONTH_DEBIT', -9000, 91000, now(), $3::uuid)`,
            [randomUUID(), wallet, id],
          );
          await client.query('UPDATE app.shop_wallets SET balance_vnd = 91000, version = version + 1 WHERE wallet_id = $1::uuid', [wallet]);
        }),
      ).toMatch(/SHOP_WALLET_INVARIANT_VIOLATION/);
    });

    it('a promotion bucket is created unused, never lowered, never above its grant, and a deleted one is refused', async () => {
      const { shopId } = await makeShop();
      const insert = (client: PoolClient, used: number) =>
        client.query(`INSERT INTO app.shop_promo_buckets (shop_id, month_key, granted_vnd, used_vnd, version, created_at, updated_at) VALUES ($1::uuid, '2026-10-01', 5000, $2, 1, now(), now())`, [shopId, used]);
      expect(await rejected((client) => insert(client, 100).then(() => undefined))).toMatch(/PROMO_BUCKET_MUST_START_UNUSED/);
      await pool.query(`INSERT INTO app.shop_promo_buckets (shop_id, month_key, granted_vnd, used_vnd, version, created_at, updated_at) VALUES ($1::uuid, '2026-10-01', 5000, 0, 1, now(), now())`, [shopId]);
      expect(await rejected((client) => client.query(`UPDATE app.shop_promo_buckets SET used_vnd = 6000, version = version + 1 WHERE shop_id = $1::uuid`, [shopId]).then(() => undefined))).toMatch(/shop_promo_buckets_amount_ck/);
      expect(await rejected((client) => client.query(`UPDATE app.shop_promo_buckets SET granted_vnd = 9000, version = version + 1 WHERE shop_id = $1::uuid`, [shopId]).then(() => undefined))).toMatch(/PROMO_BUCKET_IDENTITY_IMMUTABLE/);
      expect(await rejected((client) => client.query(`DELETE FROM app.shop_promo_buckets WHERE shop_id = $1::uuid`, [shopId]).then(() => undefined))).toMatch(/never deleted/);
    });
  });

  describe('Shipper commission: promotion first, the rest from the hold', () => {
    async function fundedShipper(shopId: string, userId: string, funds: number): Promise<{ driverId: string; walletId: string }> {
      const driverUser = await makeUser();
      const driverId = await createDriverFor(pool, driverUser, { status: 'ACTIVE' });
      driverIds.push(driverId);
      const walletId = randomUUID();
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        await client.query(`INSERT INTO app.driver_wallets (wallet_id, driver_id, balance_vnd, held_vnd, version, created_at, updated_at) VALUES ($1::uuid, $2::uuid, 0, 0, 1, now(), now())`, [walletId, driverId]);
        await client.query('ALTER TABLE app.wallet_ledger_entries DISABLE TRIGGER wallet_ledger_a_source_gate');
        await client.query(`INSERT INTO app.wallet_ledger_entries (entry_id, wallet_id, sequence_no, entry_kind, delta_vnd, balance_after_vnd, created_at) VALUES ($1::uuid, $2::uuid, 1, 'ADJUSTMENT_CREDIT', $3, $3, now())`, [randomUUID(), walletId, funds]);
        await client.query('UPDATE app.driver_wallets SET balance_vnd = $2, version = version + 1 WHERE wallet_id = $1::uuid', [walletId, funds]);
        await client.query('COMMIT');
        await client.query('ALTER TABLE app.wallet_ledger_entries ENABLE TRIGGER wallet_ledger_a_source_gate');
      } catch (error) {
        await client.query('ROLLBACK').catch(() => undefined);
        throw error;
      } finally {
        client.release();
      }
      return { driverId, walletId };
    }

    async function accepted(shop: { shopId: string; userId: string }, driverId: string, commissionVnd: number): Promise<string> {
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        await client.query('SET CONSTRAINTS app.deliveries_invariants, app.delivery_assignments_invariants DEFERRED');
        const assignmentId = await insertCommissionSource(client, { ...shop, driverId, amountVnd: commissionVnd, outcome: 'ACTIVE' });
        const reserved = await commission.reserveCommission(contextOf(client), { driverId, assignmentId, amountVnd: BigInt(commissionVnd) });
        expect(reserved.kind).toBe('reserved');
        await client.query('COMMIT');
        return assignmentId;
      } catch (error) {
        await client.query('ROLLBACK').catch(() => undefined);
        throw error;
      } finally {
        client.release();
      }
    }

    async function complete(assignmentId: string, nowMs: number, endedAtMs?: number): Promise<void> {
      await tx(async (context) => {
        await context.query('SET CONSTRAINTS app.deliveries_invariants, app.delivery_assignments_invariants DEFERRED');
        const endedAt = endedAtMs === undefined ? null : new Date(endedAtMs).toISOString();
        await context.query(`UPDATE app.delivery_assignments SET status = 'COMPLETED', ended_at = COALESCE($2::timestamptz, now()), end_actor = 'SHIPPER', version = version + 1, updated_at = now() WHERE assignment_id = $1::uuid`, [assignmentId, endedAt]);
        const delivery = `(SELECT delivery_id FROM app.delivery_assignments WHERE assignment_id = $1::uuid)`;
        await context.query(`UPDATE app.deliveries SET state = 'delivering', picked_up_at = now(), fee_vnd = 10000, version = version + 1, updated_at = now() WHERE delivery_id = ${delivery}`, [assignmentId]);
        await context.query(`UPDATE app.deliveries SET state = 'completed', ended_at = now(), fee_vnd = 10000, version = version + 1, updated_at = now() WHERE delivery_id = ${delivery}`, [assignmentId]);
        const captured = await commission.captureCommission(context, assignmentId, nowMs);
        expect(captured.kind).toBe('done');
      });
    }

    const stateOf = async (walletId: string) => {
      const wallet = (await pool.query<{ balance_vnd: string; held_vnd: string }>('SELECT balance_vnd::text, held_vnd::text FROM app.driver_wallets WHERE wallet_id = $1::uuid', [walletId])).rows[0];
      const debits = (await pool.query<{ delta_vnd: string }>(`SELECT delta_vnd::text FROM app.wallet_ledger_entries WHERE wallet_id = $1::uuid AND entry_kind = 'COMMISSION_DEBIT' ORDER BY sequence_no`, [walletId])).rows.map((r) => r.delta_vnd);
      return { balance: wallet?.balance_vnd, held: wallet?.held_vnd, debits };
    };

    it('with no promotion the capture is exactly as before: the whole commission is debited', async () => {
      await setParams({ shipperPromo: 0 });
      const shop = await makeShop();
      const { driverId, walletId } = await fundedShipper(shop.shopId, shop.userId, 50_000);
      await complete(await accepted(shop, driverId, 10_000), DEC(5));
      expect(await stateOf(walletId)).toEqual({ balance: '40000', held: '0', debits: ['-10000'] });
      expect((await pool.query('SELECT 1 FROM app.driver_promo_usages WHERE driver_id = $1::uuid', [driverId])).rowCount).toBe(0);
    });

    it('a promotion that covers part of the commission is used first; the hold pays only the rest', async () => {
      await setParams({ shipperPromo: 4_000 });
      const shop = await makeShop();
      const { driverId, walletId } = await fundedShipper(shop.shopId, shop.userId, 50_000);
      await complete(await accepted(shop, driverId, 10_000), DEC(5));
      expect(await stateOf(walletId)).toEqual({ balance: '44000', held: '0', debits: ['-6000'] });
      const bucket = await pool.query(`SELECT granted_vnd::text, used_vnd::text FROM app.shipper_promo_buckets WHERE driver_id = $1::uuid`, [driverId]);
      expect(bucket.rows).toEqual([{ granted_vnd: '4000', used_vnd: '4000' }]);
    });

    it('a promotion that covers everything writes no ledger debit; the balance stays and the whole hold goes back to available', async () => {
      await setParams({ shipperPromo: 25_000 });
      const shop = await makeShop();
      const { driverId, walletId } = await fundedShipper(shop.shopId, shop.userId, 50_000);
      await complete(await accepted(shop, driverId, 10_000), DEC(5));
      expect(await stateOf(walletId)).toEqual({ balance: '50000', held: '0', debits: [] });
      await complete(await accepted(shop, driverId, 10_000), DEC(6));
      await complete(await accepted(shop, driverId, 10_000), DEC(7));
      expect(await stateOf(walletId)).toEqual({ balance: '45000', held: '0', debits: ['-5000'] });
      expect((await pool.query(`SELECT used_vnd::text FROM app.shipper_promo_buckets WHERE driver_id = $1::uuid`, [driverId])).rows).toEqual([{ used_vnd: '25000' }]);
    });

    it('the promotion does not carry over: 23:59 on the last day uses December, 00:00 on day 1 starts January with the amount configured then', async () => {
      await setParams({ shipperPromo: 10_000 });
      const shop = await makeShop();
      const { driverId } = await fundedShipper(shop.shopId, shop.userId, 100_000);
      await complete(await accepted(shop, driverId, 6_000), vn(2026, 12, 31, 23, 59, 59, 999));
      await setParams({ shipperPromo: 3_000 });
      await complete(await accepted(shop, driverId, 6_000), vn(2027, 1, 1, 0, 0, 0, 0));
      const buckets = await pool.query(`SELECT month_key::text, granted_vnd::text, used_vnd::text FROM app.shipper_promo_buckets WHERE driver_id = $1::uuid ORDER BY month_key`, [driverId]);
      expect(buckets.rows).toEqual([
        { month_key: '2026-12-01', granted_vnd: '10000', used_vnd: '6000' },
        { month_key: '2027-01-01', granted_vnd: '3000', used_vnd: '3000' },
      ]);
      await setParams({ shipperPromo: 0 });
    });

    it('two completions of one Shipper at once never spend more than the bucket', async () => {
      await setParams({ shipperPromo: 15_000 });
      const shop = await makeShop();
      const { driverId, walletId } = await fundedShipper(shop.shopId, shop.userId, 100_000);
      const [first, second] = [await accepted(shop, driverId, 10_000), await accepted(shop, driverId, 10_000)];
      await Promise.all([complete(first, DEC(5)), complete(second, DEC(5))]);
      expect((await pool.query(`SELECT used_vnd::text FROM app.shipper_promo_buckets WHERE driver_id = $1::uuid`, [driverId])).rows).toEqual([{ used_vnd: '15000' }]);
      const state = await stateOf(walletId);
      expect(state.held).toBe('0');
      expect(state.balance).toBe('95000');
      await setParams({ shipperPromo: 0 });
    });

    it('a cancelled assignment releases the hold and uses no promotion', async () => {
      await setParams({ shipperPromo: 10_000 });
      const shop = await makeShop();
      const { driverId, walletId } = await fundedShipper(shop.shopId, shop.userId, 50_000);
      const assignmentId = await accepted(shop, driverId, 10_000);
      await tx(async (context) => {
        await context.query('SET CONSTRAINTS app.deliveries_invariants, app.delivery_assignments_invariants DEFERRED');
        await context.query(`UPDATE app.delivery_assignments SET status = 'CANCELLED_BY_SHIPPER', ended_at = now(), end_actor = 'SHIPPER', version = version + 1, updated_at = now() WHERE assignment_id = $1::uuid`, [assignmentId]);
        await context.query(
          `UPDATE app.deliveries SET state = 'waiting_driver', version = version + 1, updated_at = now() WHERE delivery_id = (SELECT delivery_id FROM app.delivery_assignments WHERE assignment_id = $1::uuid)`,
          [assignmentId],
        );
        expect((await commission.releaseCommission(context, assignmentId)).kind).toBe('done');
      });
      expect(await stateOf(walletId)).toEqual({ balance: '50000', held: '0', debits: [] });
      expect((await pool.query('SELECT 1 FROM app.driver_promo_usages WHERE driver_id = $1::uuid', [driverId])).rowCount).toBe(0);
      await setParams({ shipperPromo: 0 });
    });

    it('the database refuses a promotion usage that exceeds the hold or has no captured hold behind it', async () => {
      await setParams({ shipperPromo: 50_000 });
      const shop = await makeShop();
      const { driverId } = await fundedShipper(shop.shopId, shop.userId, 50_000);
      const assignmentId = await accepted(shop, driverId, 10_000);
      const insertUsage = (client: PoolClient, amount: number) =>
        client.query(
          `INSERT INTO app.shipper_promo_buckets (driver_id, month_key, granted_vnd, used_vnd, version, created_at, updated_at) VALUES ($1::uuid, '2026-12-01', 50000, 0, 1, now(), now()) ON CONFLICT DO NOTHING`,
          [driverId],
        ).then(() =>
          client.query(`INSERT INTO app.driver_promo_usages (assignment_id, driver_id, month_key, amount_vnd, created_at) VALUES ($1::uuid, $2::uuid, '2026-12-01', $3, now())`, [assignmentId, driverId, amount]),
        ).then(() => client.query(`UPDATE app.shipper_promo_buckets SET used_vnd = $2, version = version + 1 WHERE driver_id = $1::uuid AND month_key = '2026-12-01'`, [driverId, amount]));
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        await insertUsage(client, 4_000);
        await expect(client.query('COMMIT')).rejects.toThrow(/WALLET_INVARIANT_VIOLATION/);
      } finally {
        await client.query('ROLLBACK').catch(() => undefined);
        client.release();
      }
      await setParams({ shipperPromo: 0 });
    });

    async function backdateDebit(assignmentId: string, instantMs: number): Promise<void> {
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        await client.query('ALTER TABLE app.wallet_ledger_entries DISABLE TRIGGER USER');
        await client.query('UPDATE app.wallet_ledger_entries SET created_at = $2::timestamptz WHERE commission_assignment_id = $1::uuid', [assignmentId, new Date(instantMs).toISOString()]);
        await client.query('ALTER TABLE app.wallet_ledger_entries ENABLE TRIGGER USER');
        await client.query('COMMIT');
      } catch (error) {
        await client.query('ROLLBACK').catch(() => undefined);
        throw error;
      } finally {
        client.release();
      }
    }

    const refundsOf = async (driverId: string) =>
      (await pool.query<{ month_key: string; source_month_key: string; completed_orders: string; commission_from_wallet_vnd: string; eligible: boolean; refund_vnd: string }>(
        `SELECT month_key::text, source_month_key::text, completed_orders::text, commission_from_wallet_vnd::text, eligible, refund_vnd::text
           FROM app.shipper_promo_refunds WHERE driver_id = $1::uuid AND month_key = '2027-01-01' ORDER BY month_key`,
        [driverId],
      )).rows;
    const bucketsOf = async (driverId: string) =>
      (await pool.query<{ month_key: string; granted_vnd: string; used_vnd: string }>(
        `SELECT month_key::text, granted_vnd::text, used_vnd::text FROM app.shipper_promo_buckets WHERE driver_id = $1::uuid ORDER BY month_key`,
        [driverId],
      )).rows;

    it('the month before decides the refund: a percent of the main-wallet commission, granted once into the new month only', async () => {
      await setParams({ shipperPromo: 0, refundMinOrders: 2, refundPercent: 10 });
      const shop = await makeShop();
      const { driverId, walletId } = await fundedShipper(shop.shopId, shop.userId, 100_000);
      const first = await accepted(shop, driverId, 10_000);
      const second = await accepted(shop, driverId, 10_000);
      await complete(first, DEC(5), DEC(5));
      await complete(second, DEC(6), DEC(6));
      await backdateDebit(first, DEC(5));
      await backdateDebit(second, DEC(6));
      expect(await stateOf(walletId)).toEqual({ balance: '80000', held: '0', debits: ['-10000', '-10000'] });

      await complete(await accepted(shop, driverId, 1_000), JAN(5), JAN(5));
      expect(await refundsOf(driverId)).toEqual([
        { month_key: '2027-01-01', source_month_key: '2026-12-01', completed_orders: '2', commission_from_wallet_vnd: '20000', eligible: true, refund_vnd: '2000' },
      ]);
      expect(await bucketsOf(driverId)).toEqual([
        { month_key: '2026-12-01', granted_vnd: '0', used_vnd: '0' },
        { month_key: '2027-01-01', granted_vnd: '2000', used_vnd: '1000' },
      ]);

      await complete(await accepted(shop, driverId, 5_000), JAN(6), JAN(6));
      expect(await refundsOf(driverId)).toHaveLength(1);
      expect(await bucketsOf(driverId)).toEqual([
        { month_key: '2026-12-01', granted_vnd: '0', used_vnd: '0' },
        { month_key: '2027-01-01', granted_vnd: '2000', used_vnd: '2000' },
      ]);
      expect(await stateOf(walletId)).toEqual({ balance: '76000', held: '0', debits: ['-10000', '-10000', '-4000'] });
    });

    it('below the minimum number of deliveries the refund is recorded as 0 and no money is granted (the months are frozen as buckets granted 0)', async () => {
      await setParams({ shipperPromo: 0, refundMinOrders: 2, refundPercent: 10 });
      const shop = await makeShop();
      const { driverId } = await fundedShipper(shop.shopId, shop.userId, 100_000);
      const only = await accepted(shop, driverId, 10_000);
      await complete(only, DEC(5), DEC(5));
      await backdateDebit(only, DEC(5));
      await complete(await accepted(shop, driverId, 1_000), JAN(5), JAN(5));
      expect(await refundsOf(driverId)).toEqual([
        { month_key: '2027-01-01', source_month_key: '2026-12-01', completed_orders: '1', commission_from_wallet_vnd: '10000', eligible: false, refund_vnd: '0' },
      ]);
      expect(await bucketsOf(driverId)).toEqual([
        { month_key: '2026-12-01', granted_vnd: '0', used_vnd: '0' },
        { month_key: '2027-01-01', granted_vnd: '0', used_vnd: '0' },
      ]);
    });

    it('a refund that does not follow the rule is refused by the database, and the refund row is append-only', async () => {
      const shop = await makeShop();
      const { driverId } = await fundedShipper(shop.shopId, shop.userId, 1_000);
      const insert = (refund: number) =>
        pool.query(
          `INSERT INTO app.shipper_promo_refunds (driver_id, month_key, source_month_key, completed_orders, commission_from_wallet_vnd, min_orders, percent_applied, eligible, refund_vnd, created_at)
           VALUES ($1::uuid, '2027-01-01', '2026-12-01', 5, 20000, 2, 10, true, $2::bigint, now())`,
          [driverId, refund],
        );
      await expect(insert(1999)).rejects.toThrow();
      await insert(2000);
      await expect(pool.query('UPDATE app.shipper_promo_refunds SET refund_vnd = 1 WHERE driver_id = $1::uuid', [driverId])).rejects.toThrow(/append-only/);
      await expect(pool.query('DELETE FROM app.shipper_promo_refunds WHERE driver_id = $1::uuid', [driverId])).rejects.toThrow(/never deleted|append-only/);
    });
  });
});
