import { createHmac } from 'node:crypto';
import { describe, expect, it } from '@jest/globals';
import { AppError, TechnicalError } from '../../platform/common/app-errors';
import { SepayWebhookService } from './sepay-webhook.service';
import { API_KEY, buildService, CODE, freshStore, NOW, REQUEST_ID, SECRET } from './sepay-test-harness';

function body(overrides: Record<string, unknown> = {}): Buffer {
  return Buffer.from(
    JSON.stringify({
      id: 92704,
      gateway: 'MBBank',
      transactionDate: '2026-11-19 11:08:33',
      accountNumber: '0123456789',
      subAccount: '',
      code: CODE,
      content: `${CODE} chuyen tien`,
      transferType: 'in',
      description: '',
      transferAmount: 150000,
      accumulated: 0,
      referenceCode: 'FT24012345678',
      ...overrides,
    }),
    'utf8',
  );
}

function signed(raw: Buffer, timestamp = String(NOW), secret = SECRET): { timestampHeader: string; signatureHeader: string } {
  return { timestampHeader: timestamp, signatureHeader: `sha256=${createHmac('sha256', secret).update(`${timestamp}.`).update(raw).digest('hex')}` };
}

function receive(service: SepayWebhookService, raw: Buffer, env: Record<string, string | undefined> = { SEPAY_WEBHOOK_SECRET: SECRET, SEPAY_API_KEY: API_KEY, SEPAY_AUTO_TOPUP_ENABLED: 'true' }, headers = signed(raw), now = NOW) {
  return service.receive({ rawBody: raw, timestampHeader: headers.timestampHeader, signatureHeader: headers.signatureHeader, nowSeconds: now, env: env as NodeJS.ProcessEnv });
}

describe('SePay webhook service: the automatic credit decision', () => {
  it('credits exactly once: a valid, signed, matching transfer posts through the posting path as a SePay settlement', async () => {
    const store = freshStore();
    const { service } = buildService(store);
    const result = await receive(service, body());
    expect(result).toEqual({ status: 200, body: { success: true } });
    expect(store.creditCalls).toHaveLength(1);
    expect(store.creditCalls[0]).toMatchObject({ settledBy: { kind: 'SEPAY_WEBHOOK' }, actualAmountVnd: 150000n, bankId: 'MB' });
    expect(store.resolvedBy).toEqual([{ kind: 'SEPAY_WEBHOOK' }]);
    expect(store.requestState).toBe('CONFIRMED');
    expect(store.auditRows).toBe(1);
    expect(store.outboxRows).toBe(1);
    expect(store.inbox.get(92704)).toEqual({ state: 'CREDITED', reason: null, topupRequestId: REQUEST_ID });
  });

  it('a repeated delivery of the same webhook id (SePay retries) answers success and credits nothing more', async () => {
    const store = freshStore();
    const { service } = buildService(store);
    await receive(service, body());
    const again = await receive(service, body());
    expect(again).toEqual({ status: 200, body: { success: true } });
    expect(store.creditCalls).toHaveLength(1);
    expect(store.topups).toBe(1);
  });

  it('a DIFFERENT webhook id for the same bank transfer is the same transfer: no second inbox row and no second credit', async () => {
    const store = freshStore();
    const { service } = buildService(store);
    await receive(service, body({ id: 1001 }));
    const again = await receive(service, body({ id: 1002 }));
    expect(again).toEqual({ status: 200, body: { success: true } });
    expect(store.topups).toBe(1);
    expect(store.inbox.has(1002)).toBe(false);
  });

  it('a bank reference already recorded (for example by an Administrator) is linked to the request that holds it, never credited again', async () => {
    const store = freshStore({ bankRecords: new Map([['FT24012345678', 'b1b2c3d4-e5f6-4789-8abc-0123456789ab']]) });
    const { service } = buildService(store);
    await receive(service, body());
    expect(store.creditCalls).toHaveLength(0);
    expect(store.inbox.get(92704)).toEqual({ state: 'LINKED', reason: 'ALREADY_RECORDED', topupRequestId: 'b1b2c3d4-e5f6-4789-8abc-0123456789ab' });
  });

  it('with the switch off, the event is recorded as RECEIVED and nothing is credited', async () => {
    const store = freshStore();
    const { service } = buildService(store);
    const result = await receive(service, body(), { SEPAY_WEBHOOK_SECRET: SECRET });
    expect(result.status).toBe(200);
    expect(store.creditCalls).toHaveLength(0);
    expect(store.inbox.get(92704)).toEqual({ state: 'RECEIVED', reason: 'AUTO_TOPUP_DISABLED', topupRequestId: null });
  });

  it('the switch is on only for exactly "true"', async () => {
    const store = freshStore();
    const { service } = buildService(store);
    await receive(service, body(), { SEPAY_WEBHOOK_SECRET: SECRET, SEPAY_AUTO_TOPUP_ENABLED: 'TRUE' });
    expect(store.creditCalls).toHaveLength(0);
  });

  it('tells the Shipper when a transfer for their request is held (wrong amount), and says nothing when no request is named', async () => {
    const store = freshStore();
    const { service } = buildService(store);
    await receive(service, body({ transferAmount: 150001 }));
    expect(store.outboxEvents.map((e) => e.eventType)).toEqual(['wallet.topup_request.held.v1']);
    expect(store.outboxEvents[0]?.payload).toMatchObject({ reason: 'AMOUNT_MISMATCH' });

    const other = freshStore();
    const built = buildService(other);
    await receive(built.service, body({ code: 'NAPFFFFFFFFFF', content: 'NAPFFFFFFFFFF' }));
    expect(other.outboxEvents).toHaveLength(0);
  });

  it.each([
    ['a wrong amount', { transferAmount: 150001 }, 'AMOUNT_MISMATCH'],
    ['a missing code', { code: null, content: 'chuyen tien' }, 'NO_CODE'],
    ['an empty code', { code: '', content: 'chuyen tien' }, 'NO_CODE'],
    ['a wrong code', { code: 'NAPFFFFFFFFFF', content: 'NAPFFFFFFFFFF' }, 'NO_REQUEST_FOR_CODE'],
    ['an empty reference', { referenceCode: '' }, 'NO_REFERENCE'],
  ])('holds %s for an Administrator and credits nothing', async (_name, override, reason) => {
    const store = freshStore();
    const { service } = buildService(store);
    const result = await receive(service, body(override));
    expect(result.status).toBe(200);
    expect(store.creditCalls).toHaveLength(0);
    expect(store.requestState).toBe('PENDING');
    expect(store.inbox.get(92704)).toEqual({ state: 'NEEDS_ADMIN', reason, topupRequestId: null });
  });

  it('holds money to an unknown or non-receiving account', async () => {
    const unknown = freshStore({ accountExists: false });
    await receive(buildService(unknown).service, body());
    expect(unknown.inbox.get(92704)?.reason).toBe('ACCOUNT_NOT_RECEIVING');
    const closed = freshStore({ accountCanReceive: false });
    await receive(buildService(closed).service, body());
    expect(closed.creditCalls).toHaveLength(0);
    expect(closed.inbox.get(92704)?.reason).toBe('ACCOUNT_NOT_RECEIVING');
  });

  it('holds money for a driver who is not ACTIVE (closing or closed profiles are an Administrator decision)', async () => {
    const store = freshStore({ driverStatus: 'CLOSING' });
    await receive(buildService(store).service, body());
    expect(store.creditCalls).toHaveLength(0);
    expect(store.inbox.get(92704)?.reason).toBe('DRIVER_NOT_ACTIVE');
  });

  it('holds a late payment: a request that is already CONFIRMED, CANCELLED or REJECTED is never credited again', async () => {
    const store = freshStore({ requestState: 'CONFIRMED' });
    await receive(buildService(store).service, body());
    expect(store.creditCalls).toHaveLength(0);
    expect(store.inbox.get(92704)?.reason).toBe('REQUEST_NOT_PENDING');
  });

  it('holds outbound money as ignored and never looks at a request', async () => {
    const store = freshStore();
    await receive(buildService(store).service, body({ transferType: 'out' }));
    expect(store.creditCalls).toHaveLength(0);
    expect(store.inbox.get(92704)).toEqual({ state: 'IGNORED', reason: 'OUTBOUND_TRANSFER', topupRequestId: null });
  });

  it('turns a refusal the posting path raises before writing into an Administrator item, not a failed webhook', async () => {
    const store = freshStore({ creditError: new AppError('TOPUP_WALLET_LIMIT_EXCEEDED') });
    const result = await receive(buildService(store).service, body());
    expect(result.status).toBe(200);
    expect(store.requestState).toBe('PENDING');
    expect(store.inbox.get(92704)).toEqual({ state: 'NEEDS_ADMIN', reason: 'TOPUP_WALLET_LIMIT_EXCEEDED', topupRequestId: null });
  });

  it('lets a technical failure roll the whole event back, so SePay retries it (no half-recorded credit)', async () => {
    const store = freshStore({ creditError: new TechnicalError('internal', 'database went away') });
    const { service, transactions } = buildService(store);
    await expect(receive(service, body())).rejects.toThrow('database went away');
    expect(transactions.count).toBe(1);
    expect(store.requestState).toBe('PENDING');
  });
});

describe('SePay webhook service: refusals before any database work', () => {
  it('refuses a bad signature with 401 and opens no transaction', async () => {
    const store = freshStore();
    const { service, transactions } = buildService(store);
    const raw = body();
    const result = await receive(service, raw, undefined, { timestampHeader: String(NOW), signatureHeader: 'sha256=' + '0'.repeat(64) });
    expect(result).toEqual({ status: 401, body: { success: false, error: 'SIGNATURE_INVALID' } });
    expect(transactions.count).toBe(0);
    expect(store.creditCalls).toHaveLength(0);
  });

  it('refuses a body changed after signing with 401', async () => {
    const store = freshStore();
    const { service, transactions } = buildService(store);
    const headers = signed(body());
    const result = await receive(service, body({ transferAmount: 999999 }), undefined, headers);
    expect(result.status).toBe(401);
    expect(transactions.count).toBe(0);
  });

  it('refuses a correctly signed but expired request with 400', async () => {
    const store = freshStore();
    const { service, transactions } = buildService(store);
    const old = String(NOW - 301);
    const result = await receive(service, body(), undefined, signed(body(), old));
    expect(result).toEqual({ status: 400, body: { success: false, error: 'TIMESTAMP_OUT_OF_WINDOW' } });
    expect(transactions.count).toBe(0);
  });

  it('fails closed with 503 when no secret is configured, even for a validly signed request', async () => {
    const store = freshStore();
    const { service, transactions } = buildService(store);
    const result = await receive(service, body(), { SEPAY_AUTO_TOPUP_ENABLED: 'true' }, signed(body(), String(NOW), SECRET));
    expect(result.status).toBe(503);
    expect(transactions.count).toBe(0);
  });

  it('fails closed with 503 when the transfer prefix is not NAP', async () => {
    const store = freshStore();
    const { service } = buildService(store);
    const result = await receive(service, body(), { SEPAY_WEBHOOK_SECRET: SECRET, SEPAY_TRANSFER_PREFIX: 'ABC', SEPAY_AUTO_TOPUP_ENABLED: 'true' });
    expect(result.status).toBe(503);
  });

  it('refuses an invalid JSON body and an incomplete payload with 400 after the signature passed', async () => {
    const store = freshStore();
    const { service } = buildService(store);
    const notJson = Buffer.from('{not json', 'utf8');
    expect((await receive(service, notJson)).status).toBe(400);
    const incomplete = body();
    const incompleteObject = JSON.parse(incomplete.toString('utf8')) as Record<string, unknown>;
    delete incompleteObject.referenceCode;
    const raw = Buffer.from(JSON.stringify(incompleteObject), 'utf8');
    expect(await receive(service, raw)).toEqual({ status: 400, body: { success: false, error: 'PAYLOAD_INVALID' } });
    expect(store.creditCalls).toHaveLength(0);
  });
});

describe('SePay webhook service: stable identity, damaged records and queue items of the same transfer', () => {
  const reordered = (raw: Buffer): Buffer => {
    const parsed = JSON.parse(raw.toString('utf8')) as Record<string, unknown>;
    return Buffer.from(JSON.stringify(Object.fromEntries(Object.entries(parsed).reverse())), 'utf8');
  };

  it('the same payload with its keys in another order credits once', async () => {
    const store = freshStore();
    const { service } = buildService(store);
    const first = body();
    await receive(service, first);
    const second = reordered(first);
    expect(second.equals(first)).toBe(false);
    expect(await receive(service, second)).toEqual({ status: 200, body: { success: true } });
    expect(store.creditCalls).toHaveLength(1);
    expect(store.topups).toBe(1);
    expect(store.inbox.size).toBe(1);
  });

  it.each([
    ['a NUL in the content', { content: `${CODE}\u0000 chuyen tien` }],
    ['a NUL in the reference', { referenceCode: 'FT24\u00001234' }],
    ['a NUL in the account number', { accountNumber: '0123\u0000456789' }],
    ['a date that does not exist', { transactionDate: '2026-02-31 10:00:00' }],
    ['an hour that does not exist', { transactionDate: '2026-11-19 25:08:33' }],
    ['year zero', { transactionDate: '0000-11-19 11:08:33' }],
  ])('refuses %s with 400 and records nothing', async (_name, overrides) => {
    const store = freshStore();
    const { service, transactions } = buildService(store);
    expect(await receive(service, body(overrides))).toEqual({ status: 400, body: { success: false, error: 'PAYLOAD_INVALID' } });
    expect(store.inbox.size).toBe(0);
    expect(store.creditCalls).toHaveLength(0);
    expect(transactions.count).toBe(0);
  });

  it('a queue item of the same transfer is closed when the webhook credits it, and a credit is never repeated', async () => {
    const store = freshStore();
    const { service } = buildService(store);
    const raw = body();
    const heldEvent = {
      webhookEventId: null,
      sepayTransactionUuid: '0b2c3d4e-0000-4000-8000-000000000001',
      gateway: 'MBBank',
      transactionAtIso: '2026-11-19T11:08:34+07:00',
      transactionDateText: '2026-11-19 11:08:34',
      accountNumber: '0123456789',
      code: null,
      content: 'chuyen tien',
      transferType: 'in' as const,
      transferAmountVnd: 150000,
      referenceCode: 'FT24012345678',
    };
    store.inbox.set('held', { state: 'NEEDS_ADMIN', reason: 'NO_CODE', topupRequestId: null });
    store.inboxEvents.set('held', heldEvent);
    store.inboxIds.set('held', 'c0c0c0c0-0000-4000-8000-000000000002');
    await receive(service, raw);
    expect(store.topups).toBe(1);
    expect(store.inbox.get('held')).toEqual({ state: 'LINKED', reason: 'ALREADY_RECORDED', topupRequestId: REQUEST_ID });
    await receive(service, reordered(raw));
    expect(store.topups).toBe(1);
    expect(store.creditCalls).toHaveLength(1);
  });

  it('a queue item of a different transfer stays open', async () => {
    const store = freshStore();
    const { service } = buildService(store);
    store.inbox.set('other', { state: 'NEEDS_ADMIN', reason: 'NO_CODE', topupRequestId: null });
    store.inboxEvents.set('other', {
      webhookEventId: null,
      sepayTransactionUuid: '0b2c3d4e-0000-4000-8000-000000000003',
      gateway: 'MBBank',
      transactionAtIso: '2026-11-19T11:08:33+07:00',
      transactionDateText: '2026-11-19 11:08:33',
      accountNumber: '0123456789',
      code: null,
      content: 'khac',
      transferType: 'in',
      transferAmountVnd: 150000,
      referenceCode: 'FT99999999999',
    });
    store.inboxIds.set('other', 'c0c0c0c0-0000-4000-8000-000000000004');
    await receive(service, body());
    expect(store.inbox.get('other')).toEqual({ state: 'NEEDS_ADMIN', reason: 'NO_CODE', topupRequestId: null });
  });

  it('only the queue item of the same bank is closed: another bank with the same account, reference and amount stays open', async () => {
    const store = freshStore();
    const { service } = buildService(store);
    const held = (uuid: string, gateway: string) => ({
      webhookEventId: null,
      sepayTransactionUuid: uuid,
      gateway,
      transactionAtIso: '2026-11-19T11:08:34+07:00',
      transactionDateText: '2026-11-19 11:08:34',
      accountNumber: '0123456789',
      code: null,
      content: 'chuyen tien',
      transferType: 'in' as const,
      transferAmountVnd: 150000,
      referenceCode: 'FT24012345678',
    });
    store.inbox.set('same', { state: 'NEEDS_ADMIN', reason: 'NO_CODE', topupRequestId: null });
    store.inboxEvents.set('same', held('0b2c3d4e-0000-4000-8000-000000000011', 'MBBank'));
    store.inboxIds.set('same', 'c0c0c0c0-0000-4000-8000-000000000012');
    store.inbox.set('other-bank', { state: 'NEEDS_ADMIN', reason: 'NO_CODE', topupRequestId: null });
    store.inboxEvents.set('other-bank', held('0b2c3d4e-0000-4000-8000-000000000013', 'VPBank'));
    store.inboxIds.set('other-bank', 'c0c0c0c0-0000-4000-8000-000000000014');
    await receive(service, body());
    expect(store.inbox.get('same')).toMatchObject({ state: 'LINKED' });
    expect(store.inbox.get('other-bank')).toEqual({ state: 'NEEDS_ADMIN', reason: 'NO_CODE', topupRequestId: null });
  });

  it('a poller item that commits after the webhook credited the transfer is closed, never left open', async () => {
    const store = freshStore();
    const { service, settlement } = buildService(store);
    await receive(service, body());
    expect(store.topups).toBe(1);
    const late = {
      webhookEventId: null,
      sepayTransactionUuid: '0b2c3d4e-0000-4000-8000-000000000021',
      gateway: 'MBBank',
      transactionAtIso: '2026-11-19T11:08:35+07:00',
      transactionDateText: '2026-11-19 11:08:35',
      accountNumber: '0123456789',
      code: null,
      content: 'chuyen tien',
      transferType: 'in' as const,
      transferAmountVnd: 150000,
      referenceCode: 'FT24012345678',
    };
    await settlement.settle({} as never, late, { autoCreditReady: true } as never);
    expect(store.inbox.get(late.sepayTransactionUuid)).toEqual({ state: 'LINKED', reason: 'ALREADY_RECORDED', topupRequestId: REQUEST_ID });
    expect(store.topups).toBe(1);
  });
});
