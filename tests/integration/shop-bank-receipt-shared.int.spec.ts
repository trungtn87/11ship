import { InvoiceBuyer } from '../../apps/backend/src/finance/invoice-buyer/invoice-buyer';
import { TopupInvoiceBuyers } from '../../apps/backend/src/finance/invoice-buyer/topup-invoice-buyers';
import { EinvoiceAdminReader } from '../../apps/backend/src/integrations/einvoice/einvoice-admin-reader';
import { DriverNameReader } from '../../apps/backend/src/orders-delivery/driver/driver-name-reader';
import { ShopNameReader } from '../../apps/backend/src/merchants/shop/shop-name-reader';
import { EinvoiceBuyerSource } from '../../apps/backend/src/integrations/einvoice/einvoice-buyer-source';
import { EinvoiceRepository } from '../../apps/backend/src/integrations/einvoice/einvoice-repository';
import { EinvoiceConfig } from '../../apps/backend/src/integrations/einvoice/einvoice-config';
import { EinvoiceQueue } from '../../apps/backend/src/integrations/einvoice/einvoice-queue';
import { ShopWalletInvoiceSourceReader } from '../../apps/backend/src/finance/shop-wallet/shop-wallet-invoice-source-reader';
import { WalletInvoiceSourceReader } from '../../apps/backend/src/finance/wallet/wallet-invoice-source-reader';
import { randomInt, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from '@jest/globals';
import { PoolClient } from 'pg';
import { ShopWalletService } from '../../apps/backend/src/finance/shop-wallet/shop-wallet-service';
import { SepayConfig } from '../../apps/backend/src/integrations/sepay/sepay-config';
import { parseSepayEvent } from '../../apps/backend/src/integrations/sepay/sepay-event';
import { SepaySettlementService } from '../../apps/backend/src/integrations/sepay/sepay-settlement-service';
import { TransactionContext } from '../../apps/backend/src/platform/transaction/transaction-context';
import { TransactionManager } from '../../apps/backend/src/platform/transaction/transaction-manager';
import { AdminApp, adminData, adminErrorCode, startAdminApp } from './support/admin-fixtures';
import { eventually } from './support/async-helpers';
import { AuthApp, dataOf, PASSWORD, startAuthApp } from './support/auth-fixtures';
import { PRIVACY, TERMS } from './support/m10-fixtures';
import { postAs, systemLoginOf } from './support/m12-fixtures';
import { systemSession, SystemSession } from './support/provisioning-fixtures';
import { createShopOwner, ShopOwner } from './support/shop-management-fixtures';
import { REPO_ROOT } from './support/test-helpers';

const AMOUNT = 100_000;
const MIGRATION = readFileSync(join(REPO_ROOT, 'database', 'migrations', '1799625600000_shop-topup-shared-bank-receipt.sql'), 'utf8');
const UP_SQL = MIGRATION.split('-- Down Migration')[0]!;
const RUNBOOK = readFileSync(join(REPO_ROOT, 'ops', 'runbooks', 'vps-safe-update.md'), 'utf8').replaceAll('\r\n', '\n');
const DUPLICATE_CHECK_SQL = RUNBOOK.split('Kiểm chỉ đọc trước deploy')[1]!.split('```sql\n')[1]!.split('```')[0]!.replace(/;\s*$/, '');

describe('One bank transaction serves one purpose: shop wallet top-up and shop payment (real PostgreSQL)', () => {
  let admin: AdminApp;
  let app: AuthApp;
  let system: SystemSession;
  let shop: ShopOwner;
  let accountId: string;
  let accountNumber: string;

  beforeAll(async () => {
    const clientAuth = { termsVersion: TERMS, privacyVersion: PRIVACY };
    app = await startAuthApp({}, { configOverride: { clientAuth } });
    admin = await startAdminApp({ activationDisabledTest: true, configOverride: { clientAuth } });
    system = await systemSession(admin);
    shop = await clientShop();
    accountId = randomUUID();
    accountNumber = String(randomInt(1_000_000_000, 9_000_000_000));
    await admin.pool.query(
      `INSERT INTO app.system_owned_bank_accounts(system_account_id,bank_id,account_number,account_holder,can_receive,created_at,updated_at) VALUES($1,'MB',$2,'TEST SHARED',true,now(),now())`,
      [accountId, accountNumber],
    );
  });

  afterAll(async () => {
    await purgeShopWalletData();
    await app.close();
    await admin.close();
  });

  async function purgeShopWalletData(): Promise<void> {
    const client = await admin.pool.connect();
    const tables = ['shop_wallet_ledger_entries', 'shop_wallet_topups', 'shop_wallet_topup_requests', 'shop_wallets', 'business_bank_receipts', 'system_owned_bank_accounts'];
    try {
      await client.query('BEGIN');
      for (const table of tables) await client.query(`ALTER TABLE app.${table} DISABLE TRIGGER USER`);
      const owned = 'SELECT wallet_id FROM app.shop_wallets WHERE shop_id = $1::uuid';
      await client.query(`DELETE FROM app.shop_wallet_ledger_entries WHERE wallet_id IN (${owned})`, [shop.shopId]);
      await client.query(`DELETE FROM app.shop_wallet_topups WHERE wallet_id IN (${owned})`, [shop.shopId]);
      await client.query(`DELETE FROM app.shop_wallet_topup_requests WHERE wallet_id IN (${owned})`, [shop.shopId]);
      await client.query('DELETE FROM app.shop_wallets WHERE shop_id = $1::uuid', [shop.shopId]);
      await client.query('DELETE FROM app.business_bank_receipts WHERE system_account_id = $1::uuid', [accountId]);
      await client.query('DELETE FROM app.system_owned_bank_accounts WHERE system_account_id = $1::uuid', [accountId]);
      await client.query('SET CONSTRAINTS ALL IMMEDIATE');
      for (const table of tables) await client.query(`ALTER TABLE app.${table} ENABLE TRIGGER USER`);
      await client.query('COMMIT');
    } catch (error) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw error;
    } finally {
      client.release();
    }
  }

  async function clientShop(): Promise<ShopOwner> {
    const owner = await createShopOwner(app);
    const login = await app.call('POST', '/client-auth/login', {
      headers: { 'idempotency-key': randomUUID() },
      body: { phone: owner.user.phone.local, password: PASSWORD, device: { device_id: 'shared-receipt-test', platform: 'WEB', app: 'FOOD' } },
    });
    const token = String(dataOf(login).access_token);
    await app.call('POST', '/client-auth/context', { bearer: token, headers: { 'idempotency-key': randomUUID() }, body: { context: 'SHOP_OWNER' } });
    return { ...owner, token };
  }

  const transactions = () => admin.running.app.get(TransactionManager, { strict: false });
  const settlement = () => admin.running.app.get(SepaySettlementService, { strict: false });
  const wallets = () => admin.running.app.get(ShopWalletService, { strict: false });
  const reference = () => `FT${randomUUID().replaceAll('-', '').slice(0, 14).toUpperCase()}`;

  async function paymentRequest(): Promise<string> {
    const created = await admin.call('POST', '/finance/me/shop-payments', {
      basePath: '/v1',
      headers: { authorization: 'Bearer ' + shop.token, 'idempotency-key': randomUUID() },
      body: { amount_vnd: AMOUNT, note: 'Đã chuyển khoản, nhờ kiểm tra' },
    });
    expect(created.status).toBe(201);
    return String(adminData(created).request_id);
  }

  const confirm = (requestId: string, txid: string) =>
    postAs(admin, systemLoginOf(system), `/business/requests/${requestId}/confirm`, {
      expected_version: 1,
      actual_amount_vnd: AMOUNT,
      bank_id: 'MB',
      system_owned_account_id: accountId,
      canonical_transaction_id: txid,
      received_at: new Date().toISOString(),
    });

  const topupRequest = () => transactions().withTransaction((c) => wallets().createTopupRequest(c, { shopId: shop.shopId, userId: shop.userId, amountVnd: BigInt(AMOUNT) }));

  const bankEvent = (code: string, txid: string) => {
    const event = parseSepayEvent({
      id: randomInt(5_200_000_000, 6_000_000_000),
      gateway: 'MBBank',
      transactionDate: '2026-12-13 09:00:00',
      accountNumber,
      subAccount: '',
      code,
      content: `${code} shared receipt`,
      transferType: 'in',
      description: '',
      transferAmount: AMOUNT,
      accumulated: 0,
      referenceCode: txid,
    });
    if (event === undefined) throw new Error('fixture is not a valid SePay payload');
    return event;
  };

  const CONFIG = { autoCreditReady: true } as unknown as SepayConfig;
  const credit = (code: string, txid: string) => transactions().withTransaction((c) => settlement().settle(c, bankEvent(code, txid), CONFIG));

  const contextOf = (client: PoolClient): TransactionContext => ({
    isActive: true,
    query: async (text, values, options) => {
      if (options === undefined) return client.query(text, values as unknown[] | undefined);
      await client.query('SAVEPOINT recovery');
      try {
        const result = await client.query(text, values as unknown[] | undefined);
        await client.query('RELEASE SAVEPOINT recovery');
        return result;
      } catch (error) {
        const rejected = error as { code?: string; constraint?: string; message: string };
        const named = rejected.constraint === options.recoverUniqueConstraint;
        const byMessage = options.recoverUniqueMessage !== undefined && rejected.message.startsWith(options.recoverUniqueMessage);
        if (rejected.code !== '23505' || !(named || byMessage)) throw error;
        await client.query('ROLLBACK TO SAVEPOINT recovery');
        return { rows: [], rowCount: 0 };
      }
    },
  });

  const blocked = () =>
    eventually(async () => Number((await admin.pool.query(`SELECT count(*)::int AS n FROM pg_stat_activity WHERE datname=current_database() AND wait_event_type='Lock'`)).rows[0].n) > 0, 'the second writer waits for the first');

  async function outcomeOf(txid: string, requestId: string) {
    const row = (
      await admin.pool.query<{ topups: number; receipts: number; payment_state: string; inbox_state: string | null; inbox_reason: string | null }>(
        `SELECT (SELECT count(*)::int FROM app.shop_wallet_topups WHERE system_account_id=$1 AND canonical_transaction_id=$2) AS topups,
                (SELECT count(*)::int FROM app.business_bank_receipts WHERE system_account_id=$1 AND canonical_transaction_id=$2) AS receipts,
                (SELECT state FROM app.business_finance_requests WHERE request_id=$3) AS payment_state,
                (SELECT max(state) FROM app.sepay_transfer_inbox WHERE reference_code=$2) AS inbox_state,
                (SELECT max(reason_code) FROM app.sepay_transfer_inbox WHERE reference_code=$2) AS inbox_reason`,
        [accountId, txid, requestId],
      )
    ).rows[0]!;
    return row;
  }

  const walletWon = { topups: 1, receipts: 1, payment_state: 'PENDING' };
  const paymentWon = { topups: 0, receipts: 1, payment_state: 'CONFIRMED', inbox_state: 'NEEDS_ADMIN', inbox_reason: 'BANK_TRANSACTION_ALREADY_RECORDED' };

  it('SePay credits the shop wallet first: the manual shop payment with the same transaction is refused', async () => {
    const payment = await paymentRequest();
    const txid = reference();
    await credit((await topupRequest()).transferCode, txid);
    const refused = await confirm(payment, txid);
    expect([refused.status, adminErrorCode(refused)]).toEqual([409, 'BANK_TRANSACTION_ALREADY_RECORDED']);
    expect(await outcomeOf(txid, payment)).toMatchObject({ ...walletWon, inbox_state: 'CREDITED' });
  });

  it('a credited shop top-up is queued once for an e-invoice with the amount received and no name or phone of the payer', async () => {
    const since = new Date(Date.now() - 1000).toISOString();
    const txid = reference();
    await credit((await topupRequest()).transferCode, txid);
    const client = await admin.pool.connect();
    try {
      await client.query('BEGIN');
      const jobs = new EinvoiceQueue(new EinvoiceRepository(), new WalletInvoiceSourceReader(), new ShopWalletInvoiceSourceReader());
      const config = { environment: 'SANDBOX', providerAccountId: 'p' } as EinvoiceConfig;
      await jobs.enqueue(contextOf(client), config, since);
      await jobs.enqueue(contextOf(client), config, since);
      const rows = (await client.query(`SELECT source_kind, amount_vnd::text AS amount, state, buyer_name, buyer_phone FROM app.einvoice_jobs WHERE topup_id = (SELECT topup_id FROM app.shop_wallet_topups WHERE canonical_transaction_id = $1)`, [txid])).rows;
      expect(rows).toEqual([{ source_kind: 'SHOP_TOPUP', amount: String(AMOUNT), state: 'PENDING', buyer_name: null, buyer_phone: null }]);
    } finally {
      await client.query('ROLLBACK');
      client.release();
    }
  });

  it('the buyer of a credited shop top-up is read at send time from its own request, and is gone after the account is erased', async () => {
    const buyers = new TopupInvoiceBuyers({ stateIn: async () => ({ value: true, updatedAtMs: 1 }) } as never);
    const source = new EinvoiceBuyerSource(buyers, new WalletInvoiceSourceReader(), new ShopWalletInvoiceSourceReader());
    const buyer: InvoiceBuyer = { type: 'company', name: 'Công ty ABC', taxCode: '0101234567', address: '2 Hai Bà Trưng', email: null };
    const withInfo = await topupRequest();
    const without = await topupRequest();
    await transactions().withTransaction((c) => buyers.record(c, { kind: 'SHOP', requestId: withInfo.requestId, ownerId: shop.shopId, userId: shop.userId, buyer }));
    const withTxid = reference();
    const withoutTxid = reference();
    await credit(withInfo.transferCode, withTxid);
    await credit(without.transferCode, withoutTxid);
    const topupOf = async (txid: string): Promise<string> => String((await admin.pool.query('SELECT topup_id FROM app.shop_wallet_topups WHERE canonical_transaction_id = $1', [txid])).rows[0].topup_id);
    const read = (topupId: string) => transactions().withTransaction((c) => source.buyerOf(c, 'SHOP_TOPUP', topupId));
    expect(await read(await topupOf(withTxid))).toEqual(buyer);
    expect(await read(await topupOf(withoutTxid))).toBeUndefined();
    expect(await read(randomUUID())).toBeUndefined();
    await transactions().withTransaction((c) => buyers.eraseForUser(c, shop.userId));
    expect(await read(await topupOf(withTxid))).toBeUndefined();
  });

  it('the admin reader names the shop, tells the buyer type apart and finds nothing about an erased buyer', async () => {
    const buyers = new TopupInvoiceBuyers({ stateIn: async () => ({ value: true, updatedAtMs: 1 }) } as never);
    const reader = new EinvoiceAdminReader(buyers, new WalletInvoiceSourceReader(), new ShopWalletInvoiceSourceReader(), new DriverNameReader(), new ShopNameReader());
    const buyer: InvoiceBuyer = { type: 'personal', name: 'Nguyễn Văn A', nationalId: '012345678901', address: '1 Lê Lợi', email: 'a@b.test' };
    const withInfo = await topupRequest();
    const without = await topupRequest();
    await transactions().withTransaction((c) => buyers.record(c, { kind: 'SHOP', requestId: withInfo.requestId, ownerId: shop.shopId, userId: shop.userId, buyer }));
    const withTxid = reference();
    const withoutTxid = reference();
    await credit(withInfo.transferCode, withTxid);
    await credit(without.transferCode, withoutTxid);
    const ids: string[] = [];
    for (const txid of [withTxid, withoutTxid]) {
      const topupId = String((await admin.pool.query('SELECT topup_id FROM app.shop_wallet_topups WHERE canonical_transaction_id = $1', [txid])).rows[0].topup_id);
      ids.push(topupId);
      await admin.pool.query(`INSERT INTO app.einvoice_jobs (environment, topup_id, provider_account_id, source_kind, amount_vnd, paid_at, state, last_error) VALUES ('SANDBOX', $1::uuid, 'acct', 'SHOP_TOPUP', $2, now(), 'FAILED', 'X')`, [topupId, AMOUNT]);
    }
    const shopName = String((await admin.pool.query('SELECT name FROM app.shops WHERE shop_id = $1::uuid', [shop.shopId])).rows[0].name);
    const filter = { states: undefined, sourceKind: undefined, fromMs: undefined, toMs: undefined, topupId: undefined, invoiceNumber: undefined, after: undefined, limit: 50 };
    const read = (topupId: string) => transactions().withTransaction((c) => reader.find(c, 'SANDBOX', topupId));
    expect(await read(ids[0] as string)).toMatchObject({ ownerName: shopName, buyer });
    expect(await read(ids[1] as string)).toMatchObject({ ownerName: shopName, buyer: undefined });
    const listed = await transactions().withTransaction((c) => reader.list(c, 'SANDBOX', { ...filter, states: ['FAILED'] }));
    expect(listed.map((row) => row.topupId).sort()).toEqual([...ids].sort());
    expect(await transactions().withTransaction((c) => reader.attentionCount(c, 'SANDBOX'))).toBe(2);
    await transactions().withTransaction((c) => buyers.eraseForUser(c, shop.userId));
    expect(await read(ids[0] as string)).toMatchObject({ buyer: undefined });
    await admin.pool.query('DELETE FROM app.einvoice_jobs WHERE topup_id = ANY($1::uuid[])', [ids]);
  });

  it('the manual shop payment is confirmed first: SePay credits no wallet and holds the transfer', async () => {
    const payment = await paymentRequest();
    const txid = reference();
    expect((await confirm(payment, txid)).status).toBe(200);
    const request = await topupRequest();
    await credit(request.transferCode, txid);
    expect(await outcomeOf(txid, payment)).toMatchObject(paymentWon);
    expect((await admin.pool.query('SELECT state FROM app.shop_wallet_topup_requests WHERE request_id=$1', [request.requestId])).rows[0].state).toBe('PENDING');
  });

  it('two flows racing on one transaction: exactly one wins', async () => {
    for (let round = 0; round < 4; round += 1) {
      const payment = await paymentRequest();
      const txid = reference();
      const code = (await topupRequest()).transferCode;
      const [manual] = await Promise.all([confirm(payment, txid), credit(code, txid)]);
      expect(await outcomeOf(txid, payment)).toMatchObject(manual.status === 200 ? paymentWon : walletWon);
    }
  });

  it('the wallet credit is uncommitted while the manual confirmation arrives: the confirmation waits and is refused', async () => {
    const payment = await paymentRequest();
    const txid = reference();
    const code = (await topupRequest()).transferCode;
    const client = await admin.pool.connect();
    try {
      await client.query('BEGIN');
      await settlement().settle(contextOf(client), bankEvent(code, txid), CONFIG);
      const manual = confirm(payment, txid);
      await blocked();
      await client.query('COMMIT');
      expect(adminErrorCode(await manual)).toBe('BANK_TRANSACTION_ALREADY_RECORDED');
    } finally {
      await client.query('ROLLBACK').catch(() => undefined);
      client.release();
    }
    expect(await outcomeOf(txid, payment)).toMatchObject(walletWon);
  });

  it('the shop payment receipt is uncommitted after the service check has passed: the database key still refuses the wallet credit', async () => {
    const payment = await paymentRequest();
    const txid = reference();
    const code = (await topupRequest()).transferCode;
    const writer = await admin.pool.connect();
    try {
      await writer.query('BEGIN');
      await writer.query(
        `INSERT INTO app.business_bank_receipts(bank_id,system_account_id,canonical_transaction_id,source_kind,source_id,amount_vnd,received_at) VALUES('MB',$1,$2,'SHOP_PAYMENT',$3,$4,now())`,
        [accountId, txid, payment, AMOUNT],
      );
      const webhook = credit(code, txid);
      await blocked();
      await writer.query('COMMIT');
      await webhook;
    } finally {
      await writer.query('ROLLBACK').catch(() => undefined);
      writer.release();
    }
    expect(await outcomeOf(txid, payment)).toMatchObject({ topups: 0, receipts: 1, inbox_state: 'NEEDS_ADMIN', inbox_reason: 'BANK_TRANSACTION_ALREADY_RECORDED' });
  });

  async function heldRow(gateway: string, txid: string, at: string): Promise<string> {
    const inboxId = randomUUID();
    await admin.pool.query(
      `INSERT INTO app.sepay_transfer_inbox (inbox_id, sepay_transaction_uuid, gateway, account_number, transfer_type, transfer_amount_vnd, transaction_at, code, content, reference_code, state, reason_code, received_at, processed_at)
       VALUES ($1::uuid, $2::uuid, $3, $4, 'in', $5, $6::timestamptz, NULL, 'chuyen tien', $7, 'NEEDS_ADMIN', 'NO_CODE', now(), now())`,
      [inboxId, randomUUID(), gateway, accountNumber, AMOUNT, at, txid],
    );
    return inboxId;
  }

  const inboxStateOf = async (inboxId: string) => (await admin.pool.query<{ state: string; reason_code: string | null }>('SELECT state, reason_code FROM app.sepay_transfer_inbox WHERE inbox_id=$1::uuid', [inboxId])).rows[0]!;

  it('a webhook credit closes only the queue item of its own bank, never the same account, reference and amount of another bank', async () => {
    const txid = reference();
    const sameBank = await heldRow('MBBank', txid, '2026-12-13T09:00:01+07:00');
    const otherBank = await heldRow('VPBank', txid, '2026-12-13T09:00:02+07:00');
    await credit((await topupRequest()).transferCode, txid);
    expect(await inboxStateOf(sameBank)).toEqual({ state: 'LINKED', reason_code: 'ALREADY_RECORDED' });
    expect(await inboxStateOf(otherBank)).toEqual({ state: 'NEEDS_ADMIN', reason_code: 'NO_CODE' });
  });

  it('a poller item that commits after the webhook credited the transfer waits for it and is closed, not left open', async () => {
    const txid = reference();
    const code = (await topupRequest()).transferCode;
    const client = await admin.pool.connect();
    try {
      await client.query('BEGIN');
      await settlement().settle(contextOf(client), bankEvent(code, txid), CONFIG);
      const lateEvent = { ...bankEvent(code, txid), webhookEventId: null, sepayTransactionUuid: randomUUID(), code: null, transactionAtIso: '2026-12-13T09:00:05+07:00', transactionDateText: '2026-12-13 09:00:05' };
      const poller = transactions().withTransaction((c) => settlement().settle(c, lateEvent, CONFIG));
      await blocked();
      await client.query('COMMIT');
      await poller;
      const rows = await admin.pool.query<{ state: string }>('SELECT state FROM app.sepay_transfer_inbox WHERE reference_code=$1 ORDER BY received_at', [txid]);
      expect(rows.rows.map((row) => row.state).sort()).toEqual(['CREDITED', 'LINKED']);
    } finally {
      await client.query('ROLLBACK').catch(() => undefined);
      client.release();
    }
    expect((await admin.pool.query('SELECT 1 FROM app.shop_wallet_topups WHERE system_account_id=$1 AND canonical_transaction_id=$2', [accountId, txid])).rowCount).toBe(1);
  });

  it('different transactions stay independent: both purposes succeed', async () => {
    const payment = await paymentRequest();
    const walletTxid = reference();
    const paymentTxid = reference();
    const code = (await topupRequest()).transferCode;
    const [manual] = await Promise.all([confirm(payment, paymentTxid), credit(code, walletTxid)]);
    expect(manual.status).toBe(200);
    expect(await outcomeOf(walletTxid, payment)).toMatchObject({ topups: 1, receipts: 1, inbox_state: 'CREDITED' });
    expect(await outcomeOf(paymentTxid, payment)).toMatchObject({ topups: 0, receipts: 1, payment_state: 'CONFIRMED' });
  });

  it('the migration applies over a transaction already used twice, keeps both records and guards every new one', async () => {
    const payment = await paymentRequest();
    const txid = reference();
    const freshTxid = reference();
    await credit((await topupRequest()).transferCode, txid);
    await credit((await topupRequest()).transferCode, freshTxid);
    const client = await admin.pool.connect();
    try {
      await client.query('BEGIN');
      await client.query('DROP TRIGGER shop_wallet_topups_receipt ON app.shop_wallet_topups');
      await client.query('DROP FUNCTION app.shop_wallet_topups_receipt()');
      await client.query('ALTER TABLE app.business_bank_receipts DISABLE TRIGGER business_bank_receipts_immutable');
      await client.query(`DELETE FROM app.business_bank_receipts WHERE source_kind='SHOP_WALLET_IN'`);
      await client.query('ALTER TABLE app.business_bank_receipts ENABLE TRIGGER business_bank_receipts_immutable');
      await client.query(
        `INSERT INTO app.business_bank_receipts(bank_id,system_account_id,canonical_transaction_id,source_kind,source_id,amount_vnd,received_at) VALUES('MB',$1,$2,'SHOP_PAYMENT',$3,$4,now())`,
        [accountId, txid, payment, AMOUNT],
      );
      const duplicates = async () =>
        (await client.query<{ canonical_transaction_id: string; source_kind: string; source_id: string }>(DUPLICATE_CHECK_SQL)).rows.filter((row) => [txid, freshTxid].includes(row.canonical_transaction_id));
      expect(await duplicates()).toEqual([expect.objectContaining({ canonical_transaction_id: txid, source_kind: 'SHOP_PAYMENT', source_id: payment })]);
      await client.query(UP_SQL);
      expect(await duplicates()).toEqual([expect.objectContaining({ canonical_transaction_id: txid, source_kind: 'SHOP_PAYMENT', source_id: payment })]);
      const kinds = await client.query<{ canonical_transaction_id: string; source_kind: string }>(
        'SELECT canonical_transaction_id, source_kind FROM app.business_bank_receipts WHERE system_account_id=$1 AND canonical_transaction_id = ANY($2::text[])',
        [accountId, [txid, freshTxid]],
      );
      expect(Object.fromEntries(kinds.rows.map((row) => [row.canonical_transaction_id, row.source_kind]))).toEqual({ [txid]: 'SHOP_PAYMENT', [freshTxid]: 'SHOP_WALLET_IN' });
      expect((await client.query('SELECT 1 FROM app.shop_wallet_topups WHERE system_account_id=$1 AND canonical_transaction_id=$2', [accountId, txid])).rowCount).toBe(1);
      expect((await client.query(`SELECT 1 FROM pg_trigger WHERE tgname='shop_wallet_topups_receipt' AND tgrelid='app.shop_wallet_topups'::regclass`)).rowCount).toBe(1);
    } finally {
      await client.query('ROLLBACK').catch(() => undefined);
      client.release();
    }
  });
});
