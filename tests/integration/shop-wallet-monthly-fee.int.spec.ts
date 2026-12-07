import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, afterEach, beforeAll, describe, expect, it } from '@jest/globals';
import { Pool, PoolClient } from 'pg';
import { ShopFeeFreeWindow } from '../../apps/backend/src/platform/config/shop-fee-free-window';
import { poolClientSource } from '../../apps/backend/src/platform/transaction/pg-client-source';
import { TransactionContext } from '../../apps/backend/src/platform/transaction/transaction-context';
import { ShopWalletRepository } from '../../apps/backend/src/finance/shop-wallet/shop-wallet-repository';
import { ShopWalletService } from '../../apps/backend/src/finance/shop-wallet/shop-wallet-service';
import { CommissionHoldService } from '../../apps/backend/src/finance/wallet/commission-hold-service';
import { ShipperPromoService } from '../../apps/backend/src/finance/wallet/shipper-promo-service';
import { TopupAutoLookupRepository } from '../../apps/backend/src/finance/wallet/topup-auto-lookup-repository';
import { WalletFeeParametersRepository } from '../../apps/backend/src/finance/wallet/wallet-fee-parameters-repository';
import { WalletRepository } from '../../apps/backend/src/finance/wallet/wallet-repository';
import { createActiveShopFor, createDriverFor, purgePhone, randomPhone } from './support/auth-fixtures';
import { insertCommissionSource } from './support/delivery-fixtures';
import { loadIntegrationConfig } from './support/test-helpers';
import { managerFor, testPool } from './support/transaction-fixtures';

// The shop wallet with a monthly fee and the monthly promotion (Owner decision 2026-12-06) on a REAL PostgreSQL (the test database only): the database rules
// (invariants, append-only, one settlement per month, one fee per order), the lazy settlement across the Vietnam month boundary, the acceptance gate, the
// promotion order for a Shipper, and the races (two orders at once, two settlements at once, two completions spending one promotion).

const vn = (year: number, month: number, day: number, hour = 12, minute = 0, second = 0, ms = 0): number => Date.UTC(year, month - 1, day, hour - 7, minute, second, ms);
const DEC = (d: number, h = 12, m = 0) => vn(2026, 12, d, h, m);
const JAN = (d: number, h = 12, m = 0) => vn(2027, 1, d, h, m);

describe('Shop wallet monthly fee and promotion (real PostgreSQL)', () => {
  const parameters = new WalletFeeParametersRepository();
  const repository = new ShopWalletRepository();
  const shopWallets = new ShopWalletService(repository, new ShopFeeFreeWindow({} as never), parameters, new TopupAutoLookupRepository());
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

  async function setParams(values: { shipperPromo?: number; shopPromo?: number; shopFee?: number; topupMin?: number; refundMinOrders?: number; refundPercent?: number }): Promise<void> {
    const map: [string, number | undefined][] = [
      ['shipper_monthly_promo_vnd', values.shipperPromo],
      ['shop_monthly_promo_vnd', values.shopPromo],
      ['shop_fee_per_order_vnd', values.shopFee],
      ['shop_topup_min_vnd', values.topupMin],
      ['shipper_promo_refund_min_orders', values.refundMinOrders],
      ['shipper_promo_refund_percent', values.refundPercent],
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

  /** A minimal order row of the shop (the fee needs a real order to point at). Its own triggers are lifted only for this insert. */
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

  /** Test-only funding of a shop wallet through the real top-up path (request, then the bank credit). */
  async function topup(shopId: string, userId: string, amount: number, reference: string, nowMs = DEC(1)): Promise<void> {
    const request = await tx((context) => shopWallets.createTopupRequest(context, { shopId, userId, amountVnd: BigInt(amount), nowMs }));
    const outcome = await tx((context) =>
      shopWallets.creditTopupFromBank(context, { walletId: request.walletId, requestId: request.requestId, bankId: 'SEPAY', systemAccountId: accountId, canonicalTransactionId: reference, amountVnd: BigInt(amount), receivedAtIso: new Date().toISOString(), nowMs }),
    );
    expect(outcome.kind).toBe('credited');
  }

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

  // Every case starts from the same parameters, whatever the previous one did before a failure.
  afterEach(async () => {
    await setParams({ shipperPromo: 0, shopPromo: 0, shopFee: 10_000, topupMin: 100_000, refundMinOrders: 100, refundPercent: 10 });
  });

  afterAll(async () => {
    await setParams({ shipperPromo: 0, shopPromo: 0, shopFee: 0, topupMin: 100_000 });
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const tables = ['shop_wallet_ledger_entries', 'shop_wallet_settlements', 'shop_fee_accruals', 'shop_wallet_topups', 'shop_wallet_topup_requests', 'shop_wallets', 'shop_promo_buckets', 'driver_promo_usages', 'shipper_promo_buckets', 'shipper_promo_refunds', 'wallet_ledger_entries', 'wallet_holds', 'delivery_assignments', 'deliveries', 'driver_wallets', 'orders', 'system_owned_bank_accounts'];
      for (const table of tables) {
        await client.query(`ALTER TABLE app.${table} DISABLE TRIGGER USER`);
      }
      const wallets = `SELECT wallet_id FROM app.shop_wallets WHERE shop_id = ANY($1::uuid[])`;
      await client.query(`DELETE FROM app.shop_wallet_ledger_entries WHERE wallet_id IN (${wallets})`, [shopIds]);
      await client.query(`DELETE FROM app.shop_wallet_settlements WHERE wallet_id IN (${wallets})`, [shopIds]);
      await client.query('DELETE FROM app.shop_fee_accruals WHERE shop_id = ANY($1::uuid[])', [shopIds]);
      await client.query(`DELETE FROM app.shop_wallet_topups WHERE wallet_id IN (${wallets})`, [shopIds]);
      await client.query(`DELETE FROM app.shop_wallet_topup_requests WHERE wallet_id IN (${wallets})`, [shopIds]);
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

  // ---------------------------------------------------------------------------------------------------------------------------------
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
      // A repeat of the same transfer, and the same bank reference for another request, credit nothing.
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
      const guarded = new ShopWalletService(repository, new ShopFeeFreeWindow({} as never), parameters, spy);
      await expect(
        tx((context) => guarded.creditTopupFromBank(context, { walletId: request.walletId, requestId: request.requestId, bankId: 'SEPAY', systemAccountId: accountId, canonicalTransactionId: reference, amountVnd: 100_000n, receivedAtIso: new Date().toISOString() })),
      ).resolves.toEqual({ kind: 'bank_record_exists' });
      expect(await walletOf(shopId)).toEqual({ balance_vnd: '0', arrears_vnd: '0' });
    });
  });

  // ---------------------------------------------------------------------------------------------------------------------------------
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

    it('promotion pays only the shortfall, once; the unpaid rest is arrears that blocks acceptance until a top-up covers it, then is paid first', async () => {
      await setParams({ shopPromo: 12_000 });
      const { shopId, userId } = await makeShop();
      await topup(shopId, userId, 100_000, `FT${randomUUID().slice(0, 8)}`);
      // 12 orders in December = 120000 owed, 100000 in the wallet, 12000 of promotion: 8000 stays as arrears.
      for (let i = 0; i < 12; i += 1) {
        const orderId = await makeOrder(shopId, userId);
        await tx((context) => shopWallets.accrueForCompletedOrder(context, { shopId, orderId, nowMs: DEC(3 + (i % 20)) }));
      }
      // 100000 in the wallet + 12000 of promotion is LESS than the 120000 owed: no new order in December.
      expect(await tx((context) => shopWallets.canAcceptOrders(context, shopId, DEC(28)))).toBe(false);
      await tx((context) => shopWallets.overview(context, shopId, JAN(1, 0)));
      await tx((context) => shopWallets.overview(context, shopId, JAN(1, 0, 5)));
      expect(await settlementsOf(shopId)).toEqual([{ month_key: '2026-12-01', accrued_vnd: '120000', arrears_in_vnd: '0', from_main_vnd: '100000', from_promo_vnd: '12000', arrears_out_vnd: '8000' }]);
      expect(await walletOf(shopId)).toEqual({ balance_vnd: '0', arrears_vnd: '8000' });
      // January has its own promotion (12000 > the 8000 of arrears), but the arrears are paid by the MAIN wallet: with 0 in the wallet the shop stays blocked.
      expect((await tx((context) => shopWallets.overview(context, shopId, JAN(2)))).promoRemainingVnd).toBe(12_000n);
      expect(await tx((context) => shopWallets.canAcceptOrders(context, shopId, JAN(3)))).toBe(false);
      // The level of the month is fixed into the bucket when it was first used to decide: a later change of the configured level does not touch it.
      await setParams({ shopPromo: 0 });
      expect((await tx((context) => shopWallets.overview(context, shopId, JAN(3)))).promoRemainingVnd).toBe(12_000n);
      await topup(shopId, userId, 100_000, `FT${randomUUID().slice(0, 8)}`, JAN(3));
      expect(await tx((context) => shopWallets.canAcceptOrders(context, shopId, JAN(4)))).toBe(true);
      // The arrears are paid FIRST by the next monthly settlement, from the new top-up, even in a month with no new order.
      await tx((context) => shopWallets.overview(context, shopId, vn(2027, 2, 1, 0, 0)));
      expect((await settlementsOf(shopId)).map((s) => [s.month_key, s.arrears_in_vnd, s.from_main_vnd, s.arrears_out_vnd])).toEqual([['2026-12-01', '0', '100000', '8000'], ['2027-01-01', '8000', '8000', '0']]);
      expect(await walletOf(shopId)).toEqual({ balance_vnd: '92000', arrears_vnd: '0' });
      // The December bucket used exactly its grant and is never touched again.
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
      const until = DEC(10);
      const windowed = new ShopWalletService(repository, new ShopFeeFreeWindow({ shopFeeFree: { untilMs: until } } as never), parameters, new TopupAutoLookupRepository());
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

    it('the arrears are paid by the main wallet, never unlocked by the new month promotion (wallet 0, arrears 8000, new promotion 12000: blocked)', async () => {
      await setParams({ shopPromo: 12_000 });
      const { shopId, userId } = await makeShop();
      await topup(shopId, userId, 100_000, `AR${randomUUID().slice(0, 8)}`);
      for (let i = 0; i < 12; i += 1) {
        const orderId = await makeOrder(shopId, userId);
        await tx((context) => shopWallets.accrueForCompletedOrder(context, { shopId, orderId, nowMs: DEC(3 + i) }));
      }
      const january = await tx((context) => shopWallets.overview(context, shopId, JAN(2)));
      expect([january.balanceVnd, january.arrearsVnd, january.promoRemainingVnd, january.canAcceptOrders]).toEqual([0n, 8_000n, 12_000n, false]);
      // Fee 0 and the free window keep their exceptions.
      await setParams({ shopFee: 0 });
      expect(await tx((context) => shopWallets.canAcceptOrders(context, shopId, JAN(3)))).toBe(true);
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
      // 30000 owed in December with an EMPTY wallet at 00:00: it becomes arrears; the 100000 that arrives afterwards is not used for it.
      expect(webhookFirst).toEqual({ wallet: { balance_vnd: '100000', arrears_vnd: '30000' }, settlements: [['2026-12-01', '0', '30000']] });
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
      // No UNLOCK exists in PostgreSQL: the lock lasts until the migration transaction ends, i.e. after the trigger is installed.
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
      // Shop first, then the Shipper side.
      const first = `OW${randomUUID().slice(0, 8)}`;
      const a = await shopCredit(first);
      expect((await a.run()).kind).toBe('credited');
      const client = await pool.connect();
      try {
        await expect(claim(client, first)).rejects.toThrow(/BANK_TRANSACTION_ALREADY_CLAIMED/);
      } finally {
        client.release();
      }
      // Shipper first, then the shop: the shop credit answers bank_record_exists and nothing is credited.
      const second = `OW${randomUUID().slice(0, 8)}`;
      const b = await shopCredit(second);
      const holder = await pool.connect();
      try {
        await claim(holder, second);
        // The loser is a valid duplicate (Backlog G3 item 9), not an error: nothing is credited.
        await expect(b.run()).resolves.toEqual({ kind: 'bank_record_exists' });
      } finally {
        holder.release();
      }
      expect(await walletOf(b.shopId)).toEqual({ balance_vnd: '0', arrears_vnd: '0' });
      // Racing: the Shipper claim is open in one transaction while the shop credit starts in another; the shop waits, and is refused once the claim commits.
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
      // Racing the other way: the shop credit holds the identity open, the Shipper claim waits and is refused after the shop commits.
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

  // ---------------------------------------------------------------------------------------------------------------------------------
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

  // ---------------------------------------------------------------------------------------------------------------------------------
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
      // Money taken (from_main > 0) without its MONTH_DEBIT cannot commit.
      expect(await rejected((client) => insert(client, randomUUID(), 10_000, 0, 0).then(() => undefined))).toMatch(/SHOP_WALLET_INVARIANT_VIOLATION/);
      // A month debit that is smaller than the settlement's main part cannot commit.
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

  // ---------------------------------------------------------------------------------------------------------------------------------
  describe('Shipper commission: promotion first, the rest from the hold', () => {
    /** A funded Shipper wallet (the credit is written with the source gate lifted: the money-in path is not under test here). */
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

    /** An accepted assignment with its ACTIVE hold, as the accept command leaves it. */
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

    /** "Giao thành công": the assignment and the delivery end and the commission is captured, in one transaction at the clock `nowMs`. */
    async function complete(assignmentId: string, nowMs: number, endedAtMs?: number): Promise<void> {
      await tx(async (context) => {
        await context.query('SET CONSTRAINTS app.deliveries_invariants, app.delivery_assignments_invariants DEFERRED');
        // The refund reads ended_at, so a test can say when the delivery ended (default: the real clock, as before).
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
      // 25000 of promotion: 10000 + 10000 + 5000, so the third commission is debited 5000 only; it is never spent twice.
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

    /** Test-only: the commission debit of an assignment is written at the real clock; this moves its created_at into the Vietnam month the case is about. */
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

      // January, first capture: December had 2 deliveries (>= 2) and 20000 paid from the main wallet, so the refund is 10% = 2000 in the January bucket.
      // This delivery is fully covered by that promotion: no ledger debit, the balance stays.
      await complete(await accepted(shop, driverId, 1_000), JAN(5), JAN(5));
      expect(await refundsOf(driverId)).toEqual([
        { month_key: '2027-01-01', source_month_key: '2026-12-01', completed_orders: '2', commission_from_wallet_vnd: '20000', eligible: true, refund_vnd: '2000' },
      ]);
      // December was decided at level 0 and is frozen as a bucket granted nothing (Backlog G3 item 5); only January is granted the refund.
      expect(await bucketsOf(driverId)).toEqual([
        { month_key: '2026-12-01', granted_vnd: '0', used_vnd: '0' },
        { month_key: '2027-01-01', granted_vnd: '2000', used_vnd: '1000' },
      ]);

      // A second capture of January reads the stored refund (no second grant) and the bucket still caps the spending: 1000 left, 4000 from the main wallet.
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
