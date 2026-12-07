import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, jest } from '@jest/globals';
import { Pool, PoolClient } from 'pg';
import { AuthPrincipal } from '../../apps/backend/src/accounts/auth/auth-principal';
import { CustomerProfileRepository } from '../../apps/backend/src/accounts/auth/customer-profile-repository';
import { VerificationService } from '../../apps/backend/src/accounts/auth/verification-service';
import { AdminSystemActor } from '../../apps/backend/src/admin/admin-provisioning/admin-system-actor';
import { AdminShopWithdrawalService } from '../../apps/backend/src/admin/admin-finance/admin-shop-withdrawal-service';
import { WalletFeeParametersService } from '../../apps/backend/src/admin/admin-shippers/wallet-fee-parameters-service';
import { parseWalletFeeParametersBody } from '../../apps/backend/src/admin/admin-shippers/admin-shipper-validation';
import { FinanceAccessParticipant } from '../../apps/backend/src/finance/finance-access/finance-access-participant';
import { ShopWalletRepository } from '../../apps/backend/src/finance/shop-wallet/shop-wallet-repository';
import { ShopWalletService } from '../../apps/backend/src/finance/shop-wallet/shop-wallet-service';
import { ShopBankRepository } from '../../apps/backend/src/finance/shop-wallet/shop-bank-repository';
import { ShopWithdrawalRepository } from '../../apps/backend/src/finance/shop-wallet/shop-withdrawal-repository';
import { ShopWithdrawalService } from '../../apps/backend/src/finance/shop-wallet/shop-withdrawal-service';
import { TopupAutoLookupRepository } from '../../apps/backend/src/finance/wallet/topup-auto-lookup-repository';
import { SystemBankAccountRepository } from '../../apps/backend/src/finance/wallet/system-bank-account-repository';
import { WalletFeeParametersRepository } from '../../apps/backend/src/finance/wallet/wallet-fee-parameters-repository';
// The module object itself is needed (not a namespace copy) so the clock the services read can be simulated.
// eslint-disable-next-line @typescript-eslint/no-require-imports
import idempotencyClock = require('../../apps/backend/src/platform/idempotency/idempotency-repository');
import { monthKeyOf, nextMonthKey, previousMonthKey } from '../../apps/backend/src/finance/wallet/wallet-month';
import { DeliveryActors, ShopCaller } from '../../apps/backend/src/orders-delivery/delivery/delivery-actors';
import { ShopRepository } from '../../apps/backend/src/merchants/shop/shop-repository';
import { AuditWriter } from '../../apps/backend/src/platform/audit/audit-writer';
import { AppError } from '../../apps/backend/src/platform/common/app-errors';
import { AppConfig } from '../../apps/backend/src/platform/config/app-config';
import { ShopFeeFreeWindow } from '../../apps/backend/src/platform/config/shop-fee-free-window';
import { IdempotencyExecutor } from '../../apps/backend/src/platform/idempotency/idempotency-executor';
import { OutboxWriter } from '../../apps/backend/src/platform/outbox/outbox-writer';
import { poolClientSource } from '../../apps/backend/src/platform/transaction/pg-client-source';
import { TransactionContext } from '../../apps/backend/src/platform/transaction/transaction-context';
import { TransactionManager } from '../../apps/backend/src/platform/transaction/transaction-manager';
import { createActiveShopFor, purgePhone, randomPhone } from './support/auth-fixtures';
import { loadIntegrationConfig } from './support/test-helpers';
import { managerFor, testPool } from './support/transaction-fixtures';

// The shop wallet withdrawal (Owner decision 2026-12-07) on a REAL PostgreSQL (the test database only). The shop services run for real (the real transaction manager,
// repositories, ledger, audit and outbox writers); the HTTP guard, the session and the idempotency record are replaced by pass-through fakes, because none of them is
// what is new. The OTP spend is a stand-in with the same refusals (wrong, spent, changed content); its real class is covered by verification-service.spec.ts.

const VERIFIED_HOLDER = 'NGUYEN VAN QUAN';
const OWNER_NAME = 'Nguyễn Văn Quán';

describe('Shop wallet withdrawal (real PostgreSQL)', () => {
  const parameters = new WalletFeeParametersRepository();
  const walletRows = new ShopWalletRepository();
  const wallets = new ShopWalletService(walletRows, new ShopFeeFreeWindow({} as never), parameters, new TopupAutoLookupRepository());
  const banks = new ShopBankRepository();
  const withdrawals = new ShopWithdrawalRepository();
  const shopRepository = new ShopRepository();
  const phones: string[] = [];
  const shopIds: string[] = [];
  const userIds: string[] = [];
  const orderIds: string[] = [];
  const systemAccounts: string[] = [];
  let pool: Pool;
  let accountId: string;

  const manager = () => managerFor(poolClientSource(pool), { timeoutMs: 20_000 });
  const tx = <T>(work: (context: TransactionContext) => Promise<T>): Promise<T> => manager().withTransaction(work);
  const contextOf = (client: PoolClient): TransactionContext => ({ isActive: true, query: (text, values) => client.query(text, values as unknown[] | undefined) });

  // ---- fakes of what is not under test ----------------------------------------------------------------------------------------
  const executor = {
    execute: async (_request: unknown, work: (context: TransactionContext) => Promise<{ status: number; payload: unknown }>) => {
      const result = await tx(work);
      return { status: result.status, payload: result.payload, replayed: false, persisted: true };
    },
  } as unknown as IdempotencyExecutor;

  const actors = {
    shopWriter: async (context: TransactionContext, principal: AuthPrincipal): Promise<ShopCaller> => {
      const shop = await shopRepository.lockOwnedShop(context, principal.userId);
      if (shop === undefined) {
        throw new AppError('SHOP_NOT_FOUND');
      }
      return { actor: { userId: principal.userId, sessionId: principal.sessionId }, shop };
    },
    shopReader: async (context: TransactionContext, principal: AuthPrincipal): Promise<ShopCaller> => {
      const shop = await shopRepository.findOwnedShop(context, principal.userId);
      if (shop === undefined) {
        throw new AppError('SHOP_NOT_FOUND');
      }
      return { actor: { userId: principal.userId, sessionId: principal.sessionId }, shop };
    },
  } as unknown as DeliveryActors;

  // The proofs the stand-in OTP has issued: token -> the phone and the digest it was issued for, and whether it is spent.
  const proofs = new Map<string, { phone: string; digest: string; spent: boolean }>();
  const verification = {
    bankBindingDigest: (code: string, number: string, holder: string, scope: 'DRIVER' | 'SHOP' = 'DRIVER') => JSON.stringify([scope, code, number, holder]),
    spendBankProof: async (_context: TransactionContext, token: string, phone: string, digest: string): Promise<void> => {
      const proof = proofs.get(token);
      if (proof === undefined || proof.phone !== phone) {
        throw new AppError('OTP_INVALID');
      }
      if (proof.spent) {
        throw new AppError('OTP_ALREADY_USED');
      }
      if (proof.digest !== digest) {
        throw new AppError('BANK_OTP_MISMATCH');
      }
      proof.spent = true;
    },
  } as unknown as VerificationService;

  // The pool exists only after beforeAll: the manager is resolved on every call.
  const lazyManager = { withTransaction: <T>(work: (context: TransactionContext) => Promise<T>) => tx(work) } as unknown as TransactionManager;
  const service = new ShopWithdrawalService(lazyManager, executor, actors, wallets, banks, withdrawals, parameters, verification, new CustomerProfileRepository(), new AuditWriter(), new OutboxWriter());

  // The administration: the actor and the finance rights are mutable fakes; everything below them is real.
  let adminUser = '';
  let adminRights = new Set<string>();
  const adminActor = {
    precheck: async () => ({ userId: adminUser }),
    lock: async () => ({ known: { userId: adminUser }, checked: { membership: { adminRole: 'SYSTEM' } } }),
  } as unknown as AdminSystemActor;
  const adminAccess = {
    require: async (_context: TransactionContext, _locked: unknown, key: string): Promise<void> => {
      if (!adminRights.has(key)) {
        throw new AppError('ADMIN_FORBIDDEN');
      }
    },
  } as unknown as FinanceAccessParticipant;
  const admin = new AdminShopWithdrawalService(lazyManager, executor, adminActor, adminAccess, shopRepository, withdrawals, banks, walletRows, wallets, new SystemBankAccountRepository(), new AuditWriter(), new OutboxWriter(), {
    idempotency: { businessLockTimeoutMs: 5000 },
  } as unknown as AppConfig);
  const feeActor = {
    precheck: async () => ({ userId: adminUser }),
    lock: async () => ({ known: { userId: adminUser }, checked: { membership: { adminRole: 'SYSTEM' } } }),
    assertLive: () => undefined,
    assertSessionLive: () => undefined,
  } as unknown as AdminSystemActor;
  const feeService = new WalletFeeParametersService(lazyManager, executor, feeActor, parameters, new AuditWriter(), new OutboxWriter(), { idempotency: { businessLockTimeoutMs: 5000 } } as unknown as AppConfig);
  const ALL = ['wallet.read', 'wallet.withdrawal.process', 'wallet.withdrawal.confirm', 'wallet.withdrawal.reconcile'];
  async function asAdmin(rights: readonly string[] = ALL): Promise<string> {
    adminUser = await makeUser();
    adminRights = new Set(rights);
    return adminUser;
  }
  const meta = () => ({ requestId: randomUUID() });
  const key = () => randomUUID();

  // ---- fixtures ---------------------------------------------------------------------------------------------------------------
  async function setParams(values: { shopFee?: number; shopPromo?: number; withdrawalMin?: number }): Promise<void> {
    const map: [string, number | undefined][] = [['shop_fee_per_order_vnd', values.shopFee], ['shop_monthly_promo_vnd', values.shopPromo], ['shop_withdrawal_min_vnd', values.withdrawalMin]];
    for (const [paramKey, value] of map) {
      if (value !== undefined) {
        await pool.query('UPDATE app.wallet_fee_parameters SET int_value = $2::bigint, version = version + 1 WHERE param_key = $1', [paramKey, value]);
      }
    }
  }

  async function makeUser(withName = false): Promise<string> {
    const phone = randomPhone();
    phones.push(phone.normalized);
    const userId = randomUUID();
    await pool.query(
      `INSERT INTO app.users (user_id, phone_normalized, password_hash, phone_verified_at, account_origin, status, version, created_at, updated_at)
       VALUES ($1::uuid, $2, '$argon2id$v=19$m=1,t=1,p=1$c2FsdA$aGFzaA', now(), 'PHONE_VERIFIED', 'ACTIVE', 1, now(), now())`,
      [userId, phone.normalized],
    );
    userIds.push(userId);
    if (withName) {
      await pool.query(`INSERT INTO app.customer_profiles (user_id, full_name, version, created_at, updated_at) VALUES ($1::uuid, $2, 1, now(), now())`, [userId, OWNER_NAME]);
    }
    return userId;
  }

  interface Shop {
    shopId: string;
    userId: string;
    principal: AuthPrincipal;
    phone: string;
  }
  async function makeShop(): Promise<Shop> {
    const userId = await makeUser(true);
    const shopId = await createActiveShopFor(pool, userId);
    shopIds.push(shopId);
    const phone = (await pool.query<{ phone_normalized: string }>('SELECT phone_normalized FROM app.users WHERE user_id = $1::uuid', [userId])).rows[0]!.phone_normalized;
    return { shopId, userId, phone, principal: { userId, sessionId: randomUUID(), phoneNormalized: phone } as unknown as AuthPrincipal };
  }

  /** Real top-up path: request, then the bank credit. */
  async function fund(shop: Shop, amount: number): Promise<void> {
    await pool.query('UPDATE app.wallet_fee_parameters SET int_value = 1000 WHERE param_key = $1', ['shop_topup_min_vnd']);
    const nowMs = Date.now();
    const request = await tx((context) => wallets.createTopupRequest(context, { shopId: shop.shopId, userId: shop.userId, amountVnd: BigInt(amount), nowMs }));
    const outcome = await tx((context) =>
      wallets.creditTopupFromBank(context, { walletId: request.walletId, requestId: request.requestId, bankId: 'SEPAY', systemAccountId: accountId, canonicalTransactionId: `FT${randomUUID().slice(0, 10)}`, amountVnd: BigInt(amount), receivedAtIso: new Date().toISOString(), nowMs }),
    );
    expect(outcome.kind).toBe('credited');
  }

  /** The OTP flow stand-in, then the real save. */
  async function saveBank(shop: Shop, holder: string, number = '0123456789'): Promise<Record<string, unknown>> {
    const token = `tok-${randomUUID()}`;
    proofs.set(token, { phone: shop.phone, digest: verification.bankBindingDigest('VCB', number, holder, 'SHOP'), spent: false });
    const out = await service.saveBank(shop.principal, { bank: { code: 'VCB', name: 'Vietcombank' }, accountNumber: number, accountHolder: holder, verificationToken: token }, key(), randomUUID());
    return out;
  }
  const verifiedShop = async (balance: number): Promise<Shop> => {
    const shop = await makeShop();
    await saveBank(shop, VERIFIED_HOLDER);
    await fund(shop, balance);
    return shop;
  };

  const walletOf = async (shopId: string) => (await pool.query<{ balance_vnd: string; arrears_vnd: string }>('SELECT balance_vnd::text, arrears_vnd::text FROM app.shop_wallets WHERE shop_id = $1::uuid', [shopId])).rows[0]!;
  const ledgerKinds = async (shopId: string) =>
    (await pool.query<{ entry_kind: string; delta_vnd: string }>(`SELECT l.entry_kind, l.delta_vnd::text FROM app.shop_wallet_ledger_entries l JOIN app.shop_wallets w ON w.wallet_id = l.wallet_id WHERE w.shop_id = $1::uuid ORDER BY l.sequence_no`, [shopId])).rows.map((r) => `${r.entry_kind}:${r.delta_vnd}`);
  const stateOf = async (id: string) => (await pool.query<{ state: string; outcome: string | null }>('SELECT state, outcome FROM app.shop_wallet_withdrawals WHERE withdrawal_id = $1::uuid', [id])).rows[0]!;
  const options = async (shop: Shop) => (await service.options(shop.principal)) as { balance_vnd: number; max_withdrawable_vnd: number; min_withdrawal_vnd: number; can_withdraw: boolean; open_withdrawals: number };
  const create = async (shop: Shop, amount: number) => (await service.create(shop.principal, amount, key(), randomUUID())) as { withdrawal_id: string; version: number; state: string };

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

  /** A fee debt of THIS month (accrued, not yet settled) through the real repository. */
  async function accrueThisMonth(shop: Shop, amount: number): Promise<void> {
    const orderId = await makeOrder(shop.shopId, shop.userId);
    await tx(async (context) => {
      const wallet = await wallets.lockSettledWallet(context, shop.shopId, Date.now());
      expect(await walletRows.insertAccrual(context, { walletId: wallet.walletId, shopId: shop.shopId, orderId, monthKey: monthKeyOf(Date.now()), amountVnd: BigInt(amount) })).toBe(true);
    });
  }

  /** Arrears of closed months that the wallet could not pay: the previous month's settlement exists (so the lazy rule does not offer them again) and the wallet owes. */
  async function giveArrears(shop: Shop, amount: number): Promise<void> {
    await tx(async (context) => {
      const wallet = await wallets.lockSettledWallet(context, shop.shopId, Date.now());
      await walletRows.insertSettlement(context, { settlementId: randomUUID(), walletId: wallet.walletId, shopId: shop.shopId, monthKey: previousMonthKey(monthKeyOf(Date.now())), accruedVnd: 0n, arrearsInVnd: BigInt(amount), fromMainVnd: 0n, fromPromoVnd: 0n, arrearsOutVnd: BigInt(amount) });
      await walletRows.updateWallet(context, wallet, wallet.balanceVnd, BigInt(amount));
    });
  }

  const evidence = (number: number, txId: string, amount: number) => ({
    actualAmountVnd: amount,
    bankId: 'SEPAY',
    systemAccountId: accountId,
    canonicalTransactionId: txId,
    paidAtIso: new Date().toISOString(),
    paidAtMs: Date.now(),
    _n: number,
  });
  const start = (id: string, version: number) => admin.startProcessing('t', 'c', id, { expectedVersion: version }, key(), meta());
  const paid = (id: string, version: number, txId: string, amount: number) => admin.markPaid('t', 'c', id, { expectedVersion: version, evidence: evidence(0, txId, amount) }, key(), meta());

  beforeAll(async () => {
    pool = testPool(loadIntegrationConfig().database);
    accountId = randomUUID();
    systemAccounts.push(accountId);
    await pool.query(
      `INSERT INTO app.system_owned_bank_accounts (system_account_id, bank_id, account_number, account_holder, can_receive, version, created_at, updated_at)
       VALUES ($1::uuid, 'SEPAY', $2, 'ShopWithdrawal Test', true, 1, now(), now())`,
      [accountId, `8${String(Date.now()).slice(-9)}`],
    );
    await setParams({ shopFee: 10_000, shopPromo: 0, withdrawalMin: 50_000 });
  });

  afterAll(async () => {
    await setParams({ shopFee: 0, shopPromo: 0, withdrawalMin: 50_000 });
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const tables = ['shop_wallet_withdrawal_payouts', 'shop_wallet_withdrawal_events', 'shop_wallet_withdrawals', 'shop_bank_accounts', 'shop_wallet_ledger_entries', 'shop_wallet_settlements', 'shop_fee_accruals', 'shop_wallet_topups', 'shop_wallet_topup_requests', 'shop_wallets', 'shop_promo_buckets', 'orders', 'business_bank_receipts', 'system_owned_bank_accounts'];
      for (const table of tables) {
        await client.query(`ALTER TABLE app.${table} DISABLE TRIGGER USER`);
      }
      const wallets_ = `SELECT wallet_id FROM app.shop_wallets WHERE shop_id = ANY($1::uuid[])`;
      await client.query(`DELETE FROM app.shop_wallet_withdrawal_payouts WHERE withdrawal_id IN (SELECT withdrawal_id FROM app.shop_wallet_withdrawals WHERE shop_id = ANY($1::uuid[]))`, [shopIds]);
      await client.query(`DELETE FROM app.shop_wallet_withdrawal_events WHERE withdrawal_id IN (SELECT withdrawal_id FROM app.shop_wallet_withdrawals WHERE shop_id = ANY($1::uuid[]))`, [shopIds]);
      await client.query(`DELETE FROM app.shop_wallet_ledger_entries WHERE wallet_id IN (${wallets_})`, [shopIds]);
      await client.query('DELETE FROM app.shop_wallet_withdrawals WHERE shop_id = ANY($1::uuid[])', [shopIds]);
      await client.query('DELETE FROM app.shop_bank_accounts WHERE shop_id = ANY($1::uuid[])', [shopIds]);
      await client.query(`DELETE FROM app.shop_wallet_settlements WHERE wallet_id IN (${wallets_})`, [shopIds]);
      await client.query('DELETE FROM app.shop_fee_accruals WHERE shop_id = ANY($1::uuid[])', [shopIds]);
      await client.query(`DELETE FROM app.shop_wallet_topups WHERE wallet_id IN (${wallets_})`, [shopIds]);
      await client.query(`DELETE FROM app.shop_wallet_topup_requests WHERE wallet_id IN (${wallets_})`, [shopIds]);
      await client.query('DELETE FROM app.shop_wallets WHERE shop_id = ANY($1::uuid[])', [shopIds]);
      await client.query('DELETE FROM app.shop_promo_buckets WHERE shop_id = ANY($1::uuid[])', [shopIds]);
      await client.query('DELETE FROM app.orders WHERE shop_id = ANY($1::uuid[])', [shopIds]);
      await client.query('DELETE FROM app.business_bank_receipts WHERE system_account_id = ANY($1::uuid[])', [systemAccounts]);
      await client.query('DELETE FROM app.system_owned_bank_accounts WHERE system_account_id = ANY($1::uuid[])', [systemAccounts]);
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
    await pool.query('UPDATE app.wallet_fee_parameters SET updated_by = NULL WHERE updated_by = ANY($1::uuid[])', [userIds]);
    await pool.query('DELETE FROM app.wallet_fee_parameter_changes WHERE changed_by = ANY($1::uuid[])', [userIds]);
    await pool.query('DELETE FROM app.customer_profiles WHERE user_id = ANY($1::uuid[])', [userIds]);
    for (const phone of phones) {
      await purgePhone(pool, phone);
    }
    await pool.end();
  });

  // -------------------------------------------------------------------------------------------------------------------------------
  describe('the most a shop may withdraw', () => {
    it('is the balance minus this month\'s fees and the arrears, and minus what is already requested', async () => {
      const shop = await verifiedShop(1_000_000);
      expect((await options(shop)).max_withdrawable_vnd).toBe(1_000_000);
      await accrueThisMonth(shop, 150_000);
      await giveArrears(shop, 200_000);
      expect(await options(shop)).toMatchObject({ balance_vnd: 1_000_000, max_withdrawable_vnd: 650_000, min_withdrawal_vnd: 50_000, can_withdraw: true });
      // One over the limit is refused, nothing is written.
      await expect(create(shop, 650_001)).rejects.toMatchObject({ code: 'WITHDRAWAL_INSUFFICIENT_AVAILABLE' });
      expect(await ledgerKinds(shop.shopId)).toEqual(['TOPUP:1000000']);
      // Exactly the limit passes, and a pending request is already out of the next limit (no double use of the same money).
      const first = await create(shop, 400_000);
      expect(await options(shop)).toMatchObject({ balance_vnd: 600_000, max_withdrawable_vnd: 250_000, open_withdrawals: 1 });
      await expect(create(shop, 250_001)).rejects.toMatchObject({ code: 'WITHDRAWAL_INSUFFICIENT_AVAILABLE' });
      await create(shop, 250_000);
      expect((await options(shop)).max_withdrawable_vnd).toBe(0);
      expect(first.state).toBe('PENDING');
    });

    it('is zero when the shop owes more than it holds, and a shop cannot withdraw its way out of its debt', async () => {
      const shop = await verifiedShop(100_000);
      await accrueThisMonth(shop, 120_000);
      expect((await options(shop)).max_withdrawable_vnd).toBe(0);
      await expect(create(shop, 50_000)).rejects.toMatchObject({ code: 'WITHDRAWAL_INSUFFICIENT_AVAILABLE' });
    });

    it('keeps the minimum a parameter', async () => {
      const shop = await verifiedShop(500_000);
      await expect(create(shop, 49_999)).rejects.toMatchObject({ code: 'WITHDRAWAL_AMOUNT_BELOW_MINIMUM' });
      await setParams({ withdrawalMin: 60_000 });
      try {
        await expect(create(shop, 55_000)).rejects.toMatchObject({ code: 'WITHDRAWAL_AMOUNT_BELOW_MINIMUM' });
        await expect(create(shop, 60_000)).resolves.toMatchObject({ state: 'PENDING' });
      } finally {
        await setParams({ withdrawalMin: 50_000 });
      }
    });

    it('never counts the promotion: a shop with promotion and no money withdraws nothing', async () => {
      await setParams({ shopPromo: 500_000 });
      try {
        const shop = await verifiedShop(0 + 1_000);
        // The promotion bucket exists after the first overview of the wallet; it is not balance.
        await tx((context) => wallets.overview(context, shop.shopId, Date.now()));
        const promo = (await pool.query<{ granted_vnd: string }>('SELECT granted_vnd::text FROM app.shop_promo_buckets WHERE shop_id = $1::uuid', [shop.shopId])).rows[0];
        expect(promo?.granted_vnd).toBe('500000');
        expect((await options(shop)).max_withdrawable_vnd).toBe(1_000);
        await expect(create(shop, 50_000)).rejects.toMatchObject({ code: 'WITHDRAWAL_INSUFFICIENT_AVAILABLE' });
      } finally {
        await setParams({ shopPromo: 0 });
      }
    });
  });

  // -------------------------------------------------------------------------------------------------------------------------------
  describe('the life of a request: balance and ledger', () => {
    it('create debits at once; the shop cancels a PENDING one and the debit is refunded', async () => {
      const shop = await verifiedShop(300_000);
      const w = await create(shop, 200_000);
      expect(await walletOf(shop.shopId)).toEqual({ balance_vnd: '100000', arrears_vnd: '0' });
      expect(await ledgerKinds(shop.shopId)).toEqual(['TOPUP:300000', 'WITHDRAW_DEBIT:-200000']);
      const cancelled = (await service.cancel(shop.principal, w.withdrawal_id, w.version, key(), randomUUID())) as { state: string };
      expect(cancelled.state).toBe('CANCELLED');
      expect(await stateOf(w.withdrawal_id)).toEqual({ state: 'CANCELLED', outcome: 'CANCELLED_BY_SHOP' });
      expect(await walletOf(shop.shopId)).toEqual({ balance_vnd: '300000', arrears_vnd: '0' });
      expect(await ledgerKinds(shop.shopId)).toEqual(['TOPUP:300000', 'WITHDRAW_DEBIT:-200000', 'WITHDRAW_REFUND:200000']);
    });

    it('PAID moves no money again, records the payout once, and a request already taken by an administrator cannot be cancelled by the shop', async () => {
      const shop = await verifiedShop(300_000);
      const w = await create(shop, 200_000);
      const root = await asAdmin();
      await start(w.withdrawal_id, w.version);
      // Taken by an Administrator: the shop's cancel is refused and nothing moves.
      await expect(service.cancel(shop.principal, w.withdrawal_id, w.version + 1, key(), randomUUID())).rejects.toMatchObject({ code: 'WITHDRAWAL_STATE_CONFLICT' });
      expect(await walletOf(shop.shopId)).toEqual({ balance_vnd: '100000', arrears_vnd: '0' });
      // Only the administrator who took it records it; another one is refused.
      const other = await asAdmin();
      await expect(paid(w.withdrawal_id, w.version + 1, `OUT${randomUUID().slice(0, 8)}`, 200_000)).rejects.toMatchObject({ code: 'WITHDRAWAL_NOT_OWNER' });
      adminUser = root;
      // The evidence of another amount is not a PAID withdrawal.
      await expect(paid(w.withdrawal_id, w.version + 1, `OUT${randomUUID().slice(0, 8)}`, 199_999)).rejects.toMatchObject({ code: 'WITHDRAWAL_EVIDENCE_MISMATCH' });
      await paid(w.withdrawal_id, w.version + 1, `OUT${randomUUID().slice(0, 8)}`, 200_000);
      expect(other).not.toBe(root);
      expect(await stateOf(w.withdrawal_id)).toEqual({ state: 'PAID', outcome: 'PAID' });
      expect(await walletOf(shop.shopId)).toEqual({ balance_vnd: '100000', arrears_vnd: '0' });
      expect(await ledgerKinds(shop.shopId)).toEqual(['TOPUP:300000', 'WITHDRAW_DEBIT:-200000']);
      expect((await pool.query('SELECT 1 FROM app.shop_wallet_withdrawal_payouts WHERE withdrawal_id = $1::uuid', [w.withdrawal_id])).rowCount).toBe(1);
      // A paid request cannot be paid or cancelled again.
      await expect(paid(w.withdrawal_id, w.version + 2, `OUT${randomUUID().slice(0, 8)}`, 200_000)).rejects.toMatchObject({ code: 'WITHDRAWAL_STATE_CONFLICT' });
    });

    it('CONFIRMED_NOT_SENT_FINAL refunds the debit exactly once; CONFIRMED_PAID after a reported outgoing transfer keeps it', async () => {
      const shop = await verifiedShop(500_000);
      const a = await create(shop, 100_000);
      const b = await create(shop, 150_000);
      await asAdmin();
      await start(a.withdrawal_id, a.version);
      await admin.reportReconciliation('t', 'c', a.withdrawal_id, { expectedVersion: a.version + 1, reason: 'UNKNOWN_OUTCOME', evidence: undefined }, key(), meta());
      expect(await walletOf(shop.shopId)).toEqual({ balance_vnd: '250000', arrears_vnd: '0' });
      await admin.reconcile('t', 'c', a.withdrawal_id, { expectedVersion: a.version + 2, outcome: 'CONFIRMED_NOT_SENT_FINAL', reasonCode: 'BANK_CONFIRMED_NOT_SENT', evidence: undefined }, key(), meta());
      expect(await stateOf(a.withdrawal_id)).toEqual({ state: 'CANCELLED', outcome: 'CONFIRMED_NOT_SENT_FINAL' });
      expect(await walletOf(shop.shopId)).toEqual({ balance_vnd: '350000', arrears_vnd: '0' });
      // A second settlement of the same case is refused (terminal): the refund cannot repeat.
      await expect(admin.reconcile('t', 'c', a.withdrawal_id, { expectedVersion: a.version + 3, outcome: 'CONFIRMED_NOT_SENT_FINAL', reasonCode: 'BANK_CONFIRMED_NOT_SENT', evidence: undefined }, key(), meta())).rejects.toMatchObject({ code: 'WITHDRAWAL_STATE_CONFLICT' });
      // The other one: reported with the transfer that did go out, then confirmed paid; nothing is refunded, and "not sent" is then refused.
      await start(b.withdrawal_id, b.version);
      await admin.reportReconciliation('t', 'c', b.withdrawal_id, { expectedVersion: b.version + 1, reason: 'UNKNOWN_OUTCOME', evidence: evidence(0, `OUT${randomUUID().slice(0, 8)}`, 150_000) }, key(), meta());
      await expect(admin.reconcile('t', 'c', b.withdrawal_id, { expectedVersion: b.version + 2, outcome: 'CONFIRMED_NOT_SENT_FINAL', reasonCode: 'BANK_CONFIRMED_NOT_SENT', evidence: undefined }, key(), meta())).rejects.toMatchObject({ code: 'WITHDRAWAL_STATE_CONFLICT' });
      await admin.reconcile('t', 'c', b.withdrawal_id, { expectedVersion: b.version + 2, outcome: 'CONFIRMED_PAID', reasonCode: 'STATEMENT_CONFIRMED', evidence: undefined }, key(), meta());
      expect(await stateOf(b.withdrawal_id)).toEqual({ state: 'PAID', outcome: 'PAID' });
      expect(await walletOf(shop.shopId)).toEqual({ balance_vnd: '350000', arrears_vnd: '0' });
    });

    it('two requests at once cannot together exceed the balance', async () => {
      const shop = await verifiedShop(1_000_000);
      const results = await Promise.allSettled([create(shop, 600_000), create(shop, 600_000)]);
      expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
      const failed = results.find((r) => r.status === 'rejected') as PromiseRejectedResult;
      expect(failed.reason).toMatchObject({ code: 'WITHDRAWAL_INSUFFICIENT_AVAILABLE' });
      expect(await walletOf(shop.shopId)).toEqual({ balance_vnd: '400000', arrears_vnd: '0' });
      expect((await ledgerKinds(shop.shopId)).filter((k) => k.startsWith('WITHDRAW_DEBIT'))).toHaveLength(1);
    });
  });

  // -------------------------------------------------------------------------------------------------------------------------------
  describe('one bank transaction, one record', () => {
    it('a transaction already recorded for a shop withdrawal, or claimed by a Shipper payout, is refused and the withdrawal stays as it was', async () => {
      const shop = await verifiedShop(500_000);
      const a = await create(shop, 100_000);
      const b = await create(shop, 100_000);
      const c = await create(shop, 100_000);
      await asAdmin();
      const shared = `DUP${randomUUID().slice(0, 8)}`;
      await start(a.withdrawal_id, a.version);
      await start(b.withdrawal_id, b.version);
      await start(c.withdrawal_id, c.version);
      await paid(a.withdrawal_id, a.version + 1, shared, 100_000);
      await expect(paid(b.withdrawal_id, b.version + 1, shared, 100_000)).rejects.toMatchObject({ code: 'BANK_TRANSACTION_ALREADY_RECORDED' });
      expect(await stateOf(b.withdrawal_id)).toEqual({ state: 'PROCESSING', outcome: null });
      // The same identity as a Shipper's payout (claimed in the shared registry by the Shipper side) is refused too.
      const shipperTx = `SHP${randomUUID().slice(0, 8)}`;
      await pool.query(`SELECT app.wallet_bank_transaction_claim('SEPAY', $1::uuid, $2, 'DRIVER')`, [accountId, shipperTx]);
      await expect(paid(c.withdrawal_id, c.version + 1, shipperTx, 100_000)).rejects.toMatchObject({ code: 'BANK_TRANSACTION_ALREADY_RECORDED' });
      expect(await stateOf(c.withdrawal_id)).toEqual({ state: 'PROCESSING', outcome: null });
    });
  });

  // -------------------------------------------------------------------------------------------------------------------------------
  describe('the shop bank account', () => {
    it('a holder that is not the owner is UNVERIFIED and cannot withdraw until an Administrator decides on the exact version', async () => {
      const shop = await makeShop();
      await fund(shop, 300_000);
      const saved = (await saveBank(shop, 'TRAN THI KHAC NGUOI')) as { bank: { verification_state: string } };
      expect(saved.bank.verification_state).toBe('UNVERIFIED');
      await expect(create(shop, 100_000)).rejects.toMatchObject({ code: 'WITHDRAWAL_BANK_NOT_VERIFIED' });
      expect(await ledgerKinds(shop.shopId)).toEqual(['TOPUP:300000']);
      await asAdmin();
      const queue = (await admin.unverifiedBanks('t')) as { items: Array<{ shop_id: string; version_token: number }> };
      const mine = queue.items.find((item) => item.shop_id === shop.shopId);
      expect(mine).toBeDefined();
      // A stale version is a different account.
      await expect(admin.verifyBank('t', 'c', shop.shopId, (mine as { version_token: number }).version_token + 1, key(), meta())).rejects.toMatchObject({ code: 'VERSION_CONFLICT' });
      await admin.verifyBank('t', 'c', shop.shopId, (mine as { version_token: number }).version_token, key(), meta());
      await expect(create(shop, 100_000)).resolves.toMatchObject({ state: 'PENDING' });
    });

    it('a rejected account cannot withdraw; a holder equal to the owner name is VERIFIED at once', async () => {
      const shop = await makeShop();
      await fund(shop, 300_000);
      await saveBank(shop, 'AI DO');
      await asAdmin();
      const token = ((await admin.unverifiedBanks('t')) as { items: Array<{ shop_id: string; version_token: number }> }).items.find((i) => i.shop_id === shop.shopId) as { version_token: number };
      await admin.rejectBank('t', 'c', shop.shopId, token.version_token, 'Tên không khớp', key(), meta());
      await expect(create(shop, 100_000)).rejects.toMatchObject({ code: 'WITHDRAWAL_BANK_NOT_VERIFIED' });
      const verified = (await saveBank(shop, 'nguyễn văn quán')) as { bank: { verification_state: string } };
      expect(verified.bank.verification_state).toBe('VERIFIED');
      await expect(create(shop, 100_000)).resolves.toMatchObject({ state: 'PENDING' });
    });

    it('a change of the account after the request does not change the snapshot, stops the transfer, and cannot be saved while the request is open', async () => {
      const shop = await verifiedShop(300_000);
      const w = await create(shop, 100_000);
      await expect(saveBank(shop, VERIFIED_HOLDER, '0999888777')).rejects.toMatchObject({ code: 'SHOP_WITHDRAWAL_OPEN' });
      // The account is changed under the request (as another path would): the destination of the request is untouched.
      await pool.query(`UPDATE app.shop_bank_accounts SET account_number = '0999888777', updated_at = clock_timestamp() WHERE shop_id = $1::uuid`, [shop.shopId]);
      const snapshot = (await pool.query<{ account_number: string }>('SELECT account_number FROM app.shop_wallet_withdrawals WHERE withdrawal_id = $1::uuid', [w.withdrawal_id])).rows[0]!;
      expect(snapshot.account_number).toBe('0123456789');
      await asAdmin();
      await expect(start(w.withdrawal_id, w.version)).rejects.toMatchObject({ code: 'BANK_SNAPSHOT_STALE' });
      // The snapshot is immutable in the database too.
      await expect(pool.query(`UPDATE app.shop_wallet_withdrawals SET account_number = '0999888777' WHERE withdrawal_id = $1::uuid`, [w.withdrawal_id])).rejects.toMatchObject({ message: expect.stringContaining('SHOP_WITHDRAWAL_IDENTITY_IMMUTABLE') });
      // The shop cancels the stale request and may then change its account.
      await service.cancel(shop.principal, w.withdrawal_id, w.version, key(), randomUUID());
      await expect(saveBank(shop, VERIFIED_HOLDER, '0999888777')).resolves.toBeDefined();
    });

    it('refuses a wrong, spent, other-phone or changed-content code, and writes nothing', async () => {
      const shop = await makeShop();
      const stranger = await makeShop();
      const number = '0123456789';
      const proofFor = (owner: Shop, holder: string, scope: 'DRIVER' | 'SHOP' = 'SHOP') => {
        const token = `tok-${randomUUID()}`;
        proofs.set(token, { phone: owner.phone, digest: verification.bankBindingDigest('VCB', number, holder, scope), spent: false });
        return token;
      };
      const attempt = (token: string, holder = VERIFIED_HOLDER) =>
        service.saveBank(shop.principal, { bank: { code: 'VCB', name: 'Vietcombank' }, accountNumber: number, accountHolder: holder, verificationToken: token }, key(), randomUUID());
      await expect(attempt('no-such-token')).rejects.toMatchObject({ code: 'OTP_INVALID' });
      await expect(attempt(proofFor(stranger, VERIFIED_HOLDER))).rejects.toMatchObject({ code: 'OTP_INVALID' });
      // Issued for another content: a changed holder after the code needs a new code.
      await expect(attempt(proofFor(shop, 'AN OTHER'), VERIFIED_HOLDER)).rejects.toMatchObject({ code: 'BANK_OTP_MISMATCH' });
      // A Shipper-scope proof cannot be spent on a shop bank account.
      await expect(attempt(proofFor(shop, VERIFIED_HOLDER, 'DRIVER'))).rejects.toMatchObject({ code: 'BANK_OTP_MISMATCH' });
      expect(((await service.readBank(shop.principal)) as { bank: unknown }).bank).toBeNull();
      const good = proofFor(shop, VERIFIED_HOLDER);
      await attempt(good);
      await expect(attempt(good)).rejects.toMatchObject({ code: 'OTP_ALREADY_USED' });
      expect(((await service.readBank(shop.principal)) as { bank: { verification_state: string } }).bank.verification_state).toBe('VERIFIED');
    });
  });

  // -------------------------------------------------------------------------------------------------------------------------------
  describe('another shop', () => {
    it('cannot read or cancel a request of this shop (it reads as not found); the list shows only its own', async () => {
      const mine = await verifiedShop(300_000);
      const theirs = await verifiedShop(300_000);
      const w = await create(mine, 100_000);
      await expect(service.read(theirs.principal, w.withdrawal_id)).rejects.toMatchObject({ code: 'WITHDRAWAL_NOT_FOUND' });
      await expect(service.cancel(theirs.principal, w.withdrawal_id, w.version, key(), randomUUID())).rejects.toMatchObject({ code: 'WITHDRAWAL_NOT_FOUND' });
      expect(await stateOf(w.withdrawal_id)).toEqual({ state: 'PENDING', outcome: null });
      const listed = (await service.list(theirs.principal, { state: undefined, limit: 20, after: undefined })) as { items: unknown[] };
      expect(listed.items).toHaveLength(0);
      expect(await walletOf(theirs.shopId)).toEqual({ balance_vnd: '300000', arrears_vnd: '0' });
    });
  });

  // -------------------------------------------------------------------------------------------------------------------------------
  describe('the database rules', () => {
    async function rejected(work: (client: PoolClient) => Promise<void>): Promise<string> {
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        await work(client);
        await client.query('COMMIT');
        return 'COMMITTED';
      } catch (error) {
        await client.query('ROLLBACK').catch(() => undefined);
        return (error as Error).message;
      } finally {
        client.release();
      }
    }

    it('refuses a refund while the request is not cancelled, a payout for a request that is not being paid, a second debit, and any delete', async () => {
      const shop = await verifiedShop(300_000);
      const w = await create(shop, 100_000);
      const walletId = (await pool.query<{ wallet_id: string }>('SELECT wallet_id::text FROM app.shop_wallets WHERE shop_id = $1::uuid', [shop.shopId])).rows[0]!.wallet_id;
      // A refund on a PENDING request: the commit-time rule refuses it.
      expect(
        await rejected(async (client) => {
          await walletRows.insertLedger(contextOf(client), { walletId, sequenceNo: 3n, kind: 'WITHDRAW_REFUND', deltaVnd: 100_000n, balanceAfterVnd: 300_000n, topupId: null, settlementId: null, withdrawalId: w.withdrawal_id });
          await client.query('UPDATE app.shop_wallets SET balance_vnd = 300000, version = version + 1 WHERE wallet_id = $1::uuid', [walletId]);
        }),
      ).toContain('SHOP_WITHDRAWAL_INVARIANT_VIOLATION');
      // A payout for a PENDING request.
      expect(
        await rejected(async (client) => {
          await client.query(
            `INSERT INTO app.shop_wallet_withdrawal_payouts (payout_id, withdrawal_id, bank_id, system_account_id, canonical_transaction_id, amount_vnd, occurred_at, created_at)
             VALUES (gen_random_uuid(), $1::uuid, 'SEPAY', $2::uuid, $3, 100000, now(), now())`,
            [w.withdrawal_id, accountId, `X${randomUUID().slice(0, 8)}`],
          );
        }),
      ).toContain('SHOP_WITHDRAWAL_PAYOUT_REFUSED');
      // A second debit for the same request, and a debit larger than the balance (balance_after >= 0).
      expect(
        await rejected(async (client) => {
          await walletRows.insertLedger(contextOf(client), { walletId, sequenceNo: 3n, kind: 'WITHDRAW_DEBIT', deltaVnd: -100_000n, balanceAfterVnd: 100_000n, topupId: null, settlementId: null, withdrawalId: w.withdrawal_id });
          await client.query('UPDATE app.shop_wallets SET balance_vnd = 100000, version = version + 1 WHERE wallet_id = $1::uuid', [walletId]);
        }),
      ).toMatch(/duplicate key|SHOP_WITHDRAWAL_INVARIANT_VIOLATION/);
      expect(await rejected((client) => client.query('DELETE FROM app.shop_wallet_withdrawals WHERE withdrawal_id = $1::uuid', [w.withdrawal_id]).then(() => undefined))).toContain('never deleted');
      expect(await rejected((client) => client.query('DELETE FROM app.shop_bank_accounts WHERE shop_id = $1::uuid', [shop.shopId]).then(() => undefined))).toContain('never deleted');
      // None of it changed the money.
      expect(await walletOf(shop.shopId)).toEqual({ balance_vnd: '200000', arrears_vnd: '0' });
    });

    it('never lets a state jump (PENDING straight to PAID) or a rewritten claim', async () => {
      const shop = await verifiedShop(300_000);
      const w = await create(shop, 100_000);
      expect(await rejected((client) => client.query(`UPDATE app.shop_wallet_withdrawals SET state = 'PAID', version = version + 1 WHERE withdrawal_id = $1::uuid`, [w.withdrawal_id]).then(() => undefined))).toMatch(/SHOP_WITHDRAWAL_TRANSITION_REFUSED|check/);
    });
  });

  // -------------------------------------------------------------------------------------------------------------------------------
  describe('a refund never lands before the closed months are settled', () => {
    // Wallet 0 after a full withdrawal, last month owes 50.000, the promotion covers it, then 100.000 comes back: the shop must end with the whole 100.000 whether or
    // not the wallet was read (which settles) before the refund.
    const cases: Array<['shop' | 'admin', boolean]> = [['shop', false], ['shop', true], ['admin', false], ['admin', true]];
    it.each(cases)('%s refund, wallet read first: %s', async (path, readFirst) => {
      await setParams({ shopPromo: 500_000 });
      try {
        const shop = await verifiedShop(100_000);
        const w = await create(shop, 100_000);
        expect(await walletOf(shop.shopId)).toEqual({ balance_vnd: '0', arrears_vnd: '0' });
        const orderId = await makeOrder(shop.shopId, shop.userId);
        await tx(async (context) => {
          const wallet = await walletRows.lockByShop(context, shop.shopId);
          await walletRows.insertAccrual(context, { walletId: wallet!.walletId, shopId: shop.shopId, orderId, monthKey: previousMonthKey(monthKeyOf(Date.now())), amountVnd: 50_000n });
        });
        if (readFirst) {
          await options(shop);
        }
        if (path === 'shop') {
          await service.cancel(shop.principal, w.withdrawal_id, w.version, key(), randomUUID());
        } else {
          await asAdmin();
          await start(w.withdrawal_id, w.version);
          await admin.reportReconciliation('t', 'c', w.withdrawal_id, { expectedVersion: w.version + 1, reason: 'UNKNOWN_OUTCOME', evidence: undefined }, key(), meta());
          await admin.reconcile('t', 'c', w.withdrawal_id, { expectedVersion: w.version + 2, outcome: 'CONFIRMED_NOT_SENT_FINAL', reasonCode: 'BANK_CONFIRMED_NOT_SENT', evidence: undefined }, key(), meta());
        }
        expect(await walletOf(shop.shopId)).toEqual({ balance_vnd: '100000', arrears_vnd: '0' });
        const settlement = (await pool.query<{ from_main_vnd: string; from_promo_vnd: string }>('SELECT from_main_vnd::text, from_promo_vnd::text FROM app.shop_wallet_settlements WHERE shop_id = $1::uuid', [shop.shopId])).rows;
        expect(settlement).toEqual([{ from_main_vnd: '0', from_promo_vnd: '50000' }]);
      } finally {
        await setParams({ shopPromo: 0 });
      }
    });
  });

  // -------------------------------------------------------------------------------------------------------------------------------
  describe('the shared bank receipt registry (business_bank_receipts)', () => {
    const receiptRow = (client: Pool | PoolClient, txId: string, kind: string) =>
      client.query(
        `INSERT INTO app.business_bank_receipts (bank_id, system_account_id, canonical_transaction_id, source_kind, source_id, amount_vnd, received_at)
         VALUES ('SEPAY', $1::uuid, $2, $3, gen_random_uuid(), 100000, now()) ON CONFLICT DO NOTHING`,
        [accountId, txId, kind],
      );
    async function processing(): Promise<{ id: string; version: number }> {
      const shop = await verifiedShop(300_000);
      const w = await create(shop, 100_000);
      await asAdmin();
      await start(w.withdrawal_id, w.version);
      return { id: w.withdrawal_id, version: w.version + 1 };
    }

    it('a payout enters the registry, and a SHOP_PAYMENT or Shipper record of the same bank transaction is refused after it', async () => {
      const w = await processing();
      const txId = `RCP${randomUUID().slice(0, 8)}`;
      await paid(w.id, w.version, txId, 100_000);
      const kinds = (await pool.query<{ source_kind: string }>('SELECT source_kind FROM app.business_bank_receipts WHERE canonical_transaction_id = $1', [txId])).rows;
      expect(kinds).toEqual([{ source_kind: 'SHOP_WALLET_OUT' }]);
      expect((await receiptRow(pool, txId, 'SHOP_PAYMENT')).rowCount).toBe(0);
      expect((await receiptRow(pool, txId, 'WALLET')).rowCount).toBe(0);
    });

    it.each(['SHOP_PAYMENT', 'WALLET'])('a %s receipt that is already there refuses the payout, and the withdrawal stays PROCESSING', async (kind) => {
      const w = await processing();
      const txId = `RCP${randomUUID().slice(0, 8)}`;
      expect((await receiptRow(pool, txId, kind)).rowCount).toBe(1);
      await expect(paid(w.id, w.version, txId, 100_000)).rejects.toMatchObject({ code: 'BANK_TRANSACTION_ALREADY_RECORDED' });
      expect(await stateOf(w.id)).toEqual({ state: 'PROCESSING', outcome: null });
    });

    it('a SHOP_PAYMENT confirmation that is still uncommitted makes a concurrent payout wait and then be refused', async () => {
      const w = await processing();
      const txId = `RCP${randomUUID().slice(0, 8)}`;
      const hold = await pool.connect();
      try {
        await hold.query('BEGIN');
        expect((await receiptRow(hold, txId, 'SHOP_PAYMENT')).rowCount).toBe(1);
        const racing = paid(w.id, w.version, txId, 100_000).then(() => 'PAID', (error: unknown) => (error as { code?: string }).code);
        await new Promise((resolve) => setTimeout(resolve, 600));
        await hold.query('COMMIT');
        expect(await racing).toBe('BANK_TRANSACTION_ALREADY_RECORDED');
      } finally {
        hold.release();
      }
      expect(await stateOf(w.id)).toEqual({ state: 'PROCESSING', outcome: null });
    });

    it('a payout that is still uncommitted makes a concurrent SHOP_PAYMENT confirmation wait and then be refused', async () => {
      const w = await processing();
      const txId = `RCP${randomUUID().slice(0, 8)}`;
      const hold = await pool.connect();
      try {
        await hold.query('BEGIN');
        const payoutId = randomUUID();
        await hold.query(
          `INSERT INTO app.shop_wallet_withdrawal_payouts (payout_id, withdrawal_id, bank_id, system_account_id, canonical_transaction_id, amount_vnd, occurred_at, created_at)
           VALUES ($4::uuid, $1::uuid, 'SEPAY', $2::uuid, $3, 100000, now(), now())`,
          [w.id, accountId, txId, payoutId],
        );
        // The same two statements the service runs: the payout and the PAID state commit together (the commit-time rule checks them).
        await hold.query(
          `UPDATE app.shop_wallet_withdrawals SET state = 'PAID', outcome = 'PAID', bank_record_id = $2::uuid, resolved_by_user_id = $3::uuid, resolved_at = clock_timestamp(), paid_at = now(),
                  updated_at = clock_timestamp(), version = version + 1 WHERE withdrawal_id = $1::uuid`,
          [w.id, payoutId, adminUser],
        );
        const racing = receiptRow(pool, txId, 'SHOP_PAYMENT').then((result) => result.rowCount);
        await new Promise((resolve) => setTimeout(resolve, 600));
        await hold.query('COMMIT');
        expect(await racing).toBe(0);
      } finally {
        hold.release();
      }
      expect((await pool.query('SELECT 1 FROM app.business_bank_receipts WHERE canonical_transaction_id = $1', [txId])).rowCount).toBe(1);
    });
  });

  // -------------------------------------------------------------------------------------------------------------------------------
  describe('the wallet-fees contracts', () => {
    const current = async () => Object.fromEntries((await parameters.readAll({ query: (text: string, values?: unknown[]) => pool.query(text, values) } as unknown as TransactionContext)).map((row) => [row.key, row.valueVnd]));
    const groupVersion = async () => Number((await pool.query<{ v: string }>('SELECT sum(version)::text AS v FROM app.wallet_fee_parameters')).rows[0]!.v);
    const sixKeys = async (extra: Record<string, number> = {}) => {
      const now = await current();
      return { expected_version: await groupVersion(), shipper_monthly_promo_vnd: now.shipper_monthly_promo_vnd, shop_monthly_promo_vnd: now.shop_monthly_promo_vnd, shop_fee_per_order_vnd: now.shop_fee_per_order_vnd, shop_topup_min_vnd: now.shop_topup_min_vnd, shipper_promo_refund_min_orders: now.shipper_promo_refund_min_orders, shipper_promo_refund_percent: now.shipper_promo_refund_percent, ...extra };
    };

    it('six keys (the screen of #565) save and keep the current withdrawal minimum; seven keys change it', async () => {
      await asAdmin();
      await setParams({ withdrawalMin: 70_000, shopFee: 10_000 });
      try {
        const six = await sixKeys({ shop_fee_per_order_vnd: 12_000 });
        const done = await feeService.update('t', 'c', parseWalletFeeParametersBody(six), key(), meta());
        expect(done.status).toBe(200);
        expect(await current()).toMatchObject({ shop_fee_per_order_vnd: 12_000, shop_withdrawal_min_vnd: 70_000 });
        const seven = await sixKeys({ shop_withdrawal_min_vnd: 80_000 });
        expect((await feeService.update('t', 'c', parseWalletFeeParametersBody(seven), key(), meta())).status).toBe(200);
        expect(await current()).toMatchObject({ shop_fee_per_order_vnd: 12_000, shop_withdrawal_min_vnd: 80_000 });
        // A stale version is still a conflict for both shapes.
        await expect(feeService.update('t', 'c', parseWalletFeeParametersBody({ ...six, expected_version: 1 }), key(), meta())).rejects.toMatchObject({ code: 'WALLET_FEE_PARAMETER_VERSION_CONFLICT' });
      } finally {
        await setParams({ withdrawalMin: 50_000, shopFee: 10_000 });
      }
    });
  });

  // -------------------------------------------------------------------------------------------------------------------------------
  describe('a command that waits for the wallet lock across 00:00 on day 1 (Vietnam time)', () => {
    // The command starts in the last instant of a month and gets the wallet lock just after midnight: the month it settles must be the one that has just closed.
    // The database clock the services read is simulated; the wait for the lock is real (a second connection holds the wallet).
    const nextMonthStartMs = (): number => {
      const [year, month] = nextMonthKey(monthKeyOf(Date.now())).split('-').map(Number) as [number, number];
      return Date.UTC(year, month - 1, 1, -7);
    };
    const cases: Array<['shop' | 'admin', boolean]> = [['shop', false], ['shop', true], ['admin', false], ['admin', true]];

    /** Waits until a session is blocked BY THE CONNECTION THAT HOLDS THE WALLET (its pid is in pg_blocking_pids of the waiting session), not by any other lock wait. */
    async function waitUntilBlockedBy(holderPid: number): Promise<void> {
      for (let attempt = 0; attempt < 60; attempt += 1) {
        const blocked = await pool.query<{ n: string }>('SELECT count(*)::text AS n FROM pg_stat_activity WHERE datname = current_database() AND $1::int = ANY(pg_blocking_pids(pid))', [holderPid]);
        if (Number(blocked.rows[0]!.n) > 0) {
          return;
        }
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
      throw new Error('the command never waited for the wallet lock');
    }
    const pidOf = async (client: PoolClient): Promise<number> => (await client.query<{ pid: number }>('SELECT pg_backend_pid() AS pid')).rows[0]!.pid;

    it.each(cases)('%s refund, wallet read first: %s', async (path, readFirst) => {
      await setParams({ shopPromo: 500_000 });
      const clock = { now: nextMonthStartMs() - 100 };
      const spy = jest.spyOn(idempotencyClock, 'freshClockMs');
      try {
        const shop = await verifiedShop(100_000);
        const w = await create(shop, 100_000);
        const orderId = await makeOrder(shop.shopId, shop.userId);
        await tx(async (context) => {
          const wallet = await walletRows.lockByShop(context, shop.shopId);
          // The fee of the month that is about to close.
          await walletRows.insertAccrual(context, { walletId: wallet!.walletId, shopId: shop.shopId, orderId, monthKey: monthKeyOf(Date.now()), amountVnd: 50_000n });
        });
        let admin1 = '';
        if (path === 'admin') {
          admin1 = await asAdmin();
          await start(w.withdrawal_id, w.version);
          await admin.reportReconciliation('t', 'c', w.withdrawal_id, { expectedVersion: w.version + 1, reason: 'UNKNOWN_OUTCOME', evidence: undefined }, key(), meta());
        }
        if (readFirst) {
          // The wallet is read after midnight first: that read settles the closed month under its own lock.
          spy.mockImplementation(async () => nextMonthStartMs() + 100);
          await options(shop);
        }
        spy.mockImplementation(async () => clock.now);
        const hold = await pool.connect();
        let command: Promise<unknown>;
        try {
          await hold.query('BEGIN');
          await hold.query('SELECT 1 FROM app.shop_wallets WHERE shop_id = $1::uuid FOR UPDATE', [shop.shopId]);
          command =
            path === 'shop'
              ? service.cancel(shop.principal, w.withdrawal_id, w.version, key(), randomUUID())
              : (adminUser = admin1, admin.reconcile('t', 'c', w.withdrawal_id, { expectedVersion: w.version + 2, outcome: 'CONFIRMED_NOT_SENT_FINAL', reasonCode: 'BANK_CONFIRMED_NOT_SENT', evidence: undefined }, key(), meta()));
          const settledCommand = command.then(() => undefined, (error: unknown) => error);
          await waitUntilBlockedBy(await pidOf(hold));
          // Midnight passes while the command waits.
          clock.now = nextMonthStartMs() + 100;
          await hold.query('COMMIT');
          const error = await settledCommand;
          expect(error).toBeUndefined();
        } finally {
          hold.release();
        }
        expect(await walletOf(shop.shopId)).toEqual({ balance_vnd: '100000', arrears_vnd: '0' });
        const settlement = (await pool.query<{ from_main_vnd: string; from_promo_vnd: string }>('SELECT from_main_vnd::text, from_promo_vnd::text FROM app.shop_wallet_settlements WHERE shop_id = $1::uuid', [shop.shopId])).rows;
        expect(settlement).toEqual([{ from_main_vnd: '0', from_promo_vnd: '50000' }]);
      } finally {
        spy.mockRestore();
        await setParams({ shopPromo: 0 });
      }
    });

    it('options and create read the clock once: midnight between the settlement and the limit changes neither (wallet 300.000, fee 50.000 of the month, limit 250.000)', async () => {
      const shop = await verifiedShop(300_000);
      const orderId = await makeOrder(shop.shopId, shop.userId);
      await tx(async (context) => {
        const wallet = await walletRows.lockByShop(context, shop.shopId);
        await walletRows.insertAccrual(context, { walletId: wallet!.walletId, shopId: shop.shopId, orderId, monthKey: monthKeyOf(Date.now()), amountVnd: 50_000n });
      });
      // The first read of a command is just before midnight, every later read just after it: a command that read twice would settle with one month and bound with the next.
      const spy = jest.spyOn(idempotencyClock, 'freshClockMs');
      const midnightBetweenReads = () => {
        let reads = 0;
        spy.mockImplementation(async () => {
          reads += 1;
          return reads === 1 ? nextMonthStartMs() - 100 : nextMonthStartMs() + 100;
        });
      };
      try {
        midnightBetweenReads();
        expect((await options(shop)).max_withdrawable_vnd).toBe(250_000);
        midnightBetweenReads();
        await expect(create(shop, 300_000)).rejects.toMatchObject({ code: 'WITHDRAWAL_INSUFFICIENT_AVAILABLE' });
        expect(await walletOf(shop.shopId)).toEqual({ balance_vnd: '300000', arrears_vnd: '0' });
        expect(await ledgerKinds(shop.shopId)).toEqual(['TOPUP:300000']);
      } finally {
        spy.mockRestore();
      }
    });

    it('a withdrawal request that waits across midnight settles the month that has just closed before it decides the limit', async () => {
      const clock = { now: nextMonthStartMs() - 100 };
      const spy = jest.spyOn(idempotencyClock, 'freshClockMs');
      try {
        const shop = await verifiedShop(300_000);
        const orderId = await makeOrder(shop.shopId, shop.userId);
        await tx(async (context) => {
          const wallet = await walletRows.lockByShop(context, shop.shopId);
          await walletRows.insertAccrual(context, { walletId: wallet!.walletId, shopId: shop.shopId, orderId, monthKey: monthKeyOf(Date.now()), amountVnd: 50_000n });
        });
        spy.mockImplementation(async () => clock.now);
        const hold = await pool.connect();
        try {
          await hold.query('BEGIN');
          await hold.query('SELECT 1 FROM app.shop_wallets WHERE shop_id = $1::uuid FOR UPDATE', [shop.shopId]);
          const command = create(shop, 250_000).then(() => 'CREATED', (error: unknown) => (error as { code?: string }).code);
          await waitUntilBlockedBy(await pidOf(hold));
          clock.now = nextMonthStartMs() + 100;
          await hold.query('COMMIT');
          // After midnight the 50.000 is settled from the wallet (no promotion), so only 250.000 is left and 250.000 may be withdrawn: nothing is double counted.
          expect(await command).toBe('CREATED');
        } finally {
          hold.release();
        }
        expect(await walletOf(shop.shopId)).toEqual({ balance_vnd: '0', arrears_vnd: '0' });
      } finally {
        spy.mockRestore();
      }
    });
  });
});
