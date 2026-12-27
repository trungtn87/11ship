import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from '@jest/globals';
import { EinvoiceRepository, EinvoiceJob } from '../../apps/backend/src/integrations/einvoice/einvoice-repository';
import { TransactionContext } from '../../apps/backend/src/platform/transaction/transaction-context';
import { EINVOICE_CLIENT, EinvoiceClient, FoundInvoice, LookupResult } from '../../apps/backend/src/integrations/einvoice/einvoice-client';
import { einvoiceReference } from '../../apps/backend/src/integrations/einvoice/einvoice-payload';
import { AdminApp, adminData, adminErrorCode, AdminResponse, sessionCookies, startAdminApp } from './support/admin-fixtures';
import { activatedAdmin, getAs, loginAdmin, Login, permission, postAs, systemLoginOf } from './support/m12-fixtures';
import { systemSession, SystemSession } from './support/provisioning-fixtures';
import { REPO_ROOT } from './support/test-helpers';

const PATH = '/finance/einvoices';
const ENV_KEYS = { EINVOICE_CLIENT_ID: 'id-test', EINVOICE_CLIENT_SECRET: 'secret-test', EINVOICE_PROVIDER_ACCOUNT_ID: 'acct-test' };
const MIGRATION = '1801699200000_einvoice-admin-actions.sql';

describe('E-invoice actions of the Web Admin: re-check, re-send and manual record', () => {
  let admin: AdminApp;
  let system: SystemSession;
  let login: Login;
  let plain: Login;
  let lookupImpl: (reference: string) => Promise<LookupResult>;
  let creates = 0;
  let lookups = 0;

  const client: EinvoiceClient = {
    authorize: async () => null,
    create: async () => {
      creates += 1;
      throw new Error('an admin action must never send');
    },
    checkCreation: async () => ({ kind: 'UNKNOWN', code: 'NO_STATUS' }),
    lookup: async (_config, reference) => {
      lookups += 1;
      return lookupImpl(reference);
    },
    account: async () => ({ kind: 'UNKNOWN', code: 'NO_ACCOUNT' }),
    usage: async () => ({ kind: 'UNKNOWN', code: 'NO_USAGE' }),
  };

  beforeAll(async () => {
    Object.assign(process.env, ENV_KEYS);
    admin = await startAdminApp({ activationDisabledTest: true, overrides: [{ provide: EINVOICE_CLIENT, useValue: client }] });
    system = await systemSession(admin);
    login = systemLoginOf(system);
    const who = await activatedAdmin(admin, system, [permission('DRIVER', { view: true, review: true, lock: true })], 'Admin thường hành động hóa đơn');
    plain = await loginAdmin(admin, who);
    await admin.pool.query('DELETE FROM app.einvoice_jobs');
  });

  afterAll(async () => {
    try {
      await admin.pool.query('DELETE FROM app.einvoice_jobs');
      await admin.pool.query("DELETE FROM app.system_settings WHERE setting_key = 'einvoice_enabled'");
    } finally {
      for (const key of Object.keys(ENV_KEYS)) {
        delete process.env[key];
      }
      await admin.close();
    }
  });

  const setSwitch = (value: boolean): Promise<unknown> =>
    admin.pool.query(
      `INSERT INTO app.system_settings (setting_key, bool_value, version, updated_by, updated_at) VALUES ('einvoice_enabled', $1, 1, $2::uuid, now() - interval '1 hour')
       ON CONFLICT (setting_key) DO UPDATE SET bool_value = EXCLUDED.bool_value, version = app.system_settings.version + 1`,
      [value, system.account.userId],
    );

  async function seed(state: string, over: { error?: string | null; paidAgo?: string; attempts?: number; kind?: string; provider?: string; tracking?: string } = {}): Promise<string> {
    const topupId = randomUUID();
    await admin.pool.query(
      `INSERT INTO app.einvoice_jobs (environment, topup_id, provider_account_id, source_kind, amount_vnd, paid_at, state, attempts, last_error, sent_at, tracking_code, invoice_number)
       VALUES ('SANDBOX', $1::uuid, $2, $3, 100000, now() - $4::interval, $5::text, $6, $7, CASE WHEN $5::text IN ('SENDING', 'SUBMITTED') THEN now() END, COALESCE($8, CASE WHEN $5::text = 'SUBMITTED' THEN 'trk-1' END), CASE WHEN $5::text = 'ISSUED' THEN '00000001' END)`,
      [topupId, over.provider ?? 'acct-test', over.kind ?? 'SHIPPER_TOPUP', over.paidAgo ?? '1 second', state, over.attempts ?? 2, over.error ?? null, over.tracking ?? null],
    );
    return topupId;
  }

  const row = async (topupId: string): Promise<Record<string, unknown>> => (await admin.pool.query('SELECT * FROM app.einvoice_jobs WHERE topup_id = $1::uuid', [topupId])).rows[0] as Record<string, unknown>;
  const audits = async (topupId: string, action: string): Promise<Array<Record<string, unknown>>> =>
    (await admin.pool.query('SELECT metadata FROM app.audit_logs WHERE resource_id = $1 AND action = $2', [topupId, action])).rows as Array<Record<string, unknown>>;
  const act = (topupId: string, command: string, body: unknown, key?: string, who: Login = login): Promise<AdminResponse> => postAs(admin, who, `${PATH}/${topupId}/${command}`, body, key);
  const code = (response: AdminResponse): { status: number; code: string | undefined } => ({ status: response.status, code: adminErrorCode(response) });
  const issued = (topupId: string, over: Partial<FoundInvoice> = {}): LookupResult => ({
    kind: 'FOUND',
    invoice: { status: 'issued', referenceCode: einvoiceReference(topupId), invoiceNumber: '00000123', totalVnd: 100000, pdfUrl: 'https://example.test/pdf', ...over },
  });
  const RECHECK = { reason: 'Kiểm tra lại sau sự cố mạng' };

  it('re-check settles a job from what SePay answers, never sends, and writes one audit row without personal data', async () => {
    await setSwitch(true);
    const id = await seed('SUBMITTED');
    lookupImpl = async () => issued(id);
    creates = 0;
    const done = await act(id, 'recheck', RECHECK);
    expect(done.status).toBe(200);
    expect(adminData(done)).toMatchObject({ topup_id: id, state: 'ISSUED', invoice_number: '00000123', result: 'ISSUED' });
    expect(await row(id)).toMatchObject({ state: 'ISSUED', invoice_number: '00000123', last_error: null });
    expect(creates).toBe(0);
    const [audit] = await audits(id, 'admin.einvoice.recheck.v1');
    expect(audit?.metadata).toEqual({ reason: RECHECK.reason, state_before: 'SUBMITTED', result: 'ISSUED' });
  });

  it('pressing twice with the same key answers the same and writes one audit row; the same key with another reason is refused', async () => {
    const id = await seed('FAILED', { error: 'CREATION_FAILED' });
    lookupImpl = async () => issued(id);
    const key = randomUUID();
    const first = await act(id, 'recheck', RECHECK, key);
    const again = await act(id, 'recheck', RECHECK, key);
    expect(adminData(again)).toEqual(adminData(first));
    expect(await audits(id, 'admin.einvoice.recheck.v1')).toHaveLength(1);
    expect(adminErrorCode(await act(id, 'recheck', { reason: 'Lý do khác' }, key))).toBe('IDEMPOTENCY_KEY_REUSED');
  });

  it.each<[string, (id: string) => LookupResult | Error, string, string, string]>([
    ['SePay does not know it', () => ({ kind: 'NOT_FOUND' }), 'NOT_FOUND', 'FAILED', 'CREATION_FAILED'],
    ['SePay answers with an error', () => ({ kind: 'UNKNOWN', code: 'HTTP_503' }), 'UNREACHABLE', 'FAILED', 'CREATION_FAILED'],
    ['the call breaks', () => new Error('timeout'), 'UNREACHABLE', 'FAILED', 'CREATION_FAILED'],
  ])('re-check leaves the job as it is when %s', async (_name, answer, result, state, error) => {
    const id = await seed(state, { error });
    lookupImpl = async () => {
      const value = answer(id);
      if (value instanceof Error) {
        throw value;
      }
      return value;
    };
    const done = await act(id, 'recheck', RECHECK);
    expect(adminData(done)).toMatchObject({ result, state });
    expect(await row(id)).toMatchObject({ state, last_error: error });
  });

  it('re-check applies the same rules as the worker: a different amount or a cancelled invoice goes to MANUAL', async () => {
    const wrong = await seed('SENDING');
    lookupImpl = async () => issued(wrong, { totalVnd: 99999 });
    expect(adminData(await act(wrong, 'recheck', RECHECK))).toMatchObject({ state: 'MANUAL', error_code: 'INVOICE_MISMATCH' });
    const cancelled = await seed('MANUAL', { error: 'RESULT_UNCONFIRMED' });
    lookupImpl = async () => issued(cancelled, { status: 'cancelled' });
    expect(adminData(await act(cancelled, 'recheck', RECHECK))).toMatchObject({ state: 'MANUAL', error_code: 'INVOICE_CANCELLED' });
  });

  it('re-check refuses a job that is waiting to be sent, one already issued, another provider account, and an unknown id', async () => {
    lookupImpl = async () => ({ kind: 'NOT_FOUND' });
    lookups = 0;
    for (const state of ['PENDING', 'ISSUED']) {
      expect(code(await act(await seed(state, state === 'ISSUED' ? {} : { error: 'SERIES_NOT_FOUND' }), 'recheck', RECHECK))).toEqual({ status: 409, code: 'EINVOICE_JOB_STATE_CONFLICT' });
    }
    expect(code(await act(await seed('FAILED', { provider: 'other-account' }), 'recheck', RECHECK))).toEqual({ status: 409, code: 'EINVOICE_JOB_STATE_CONFLICT' });
    expect(code(await act(randomUUID(), 'recheck', RECHECK))).toEqual({ status: 404, code: 'EINVOICE_JOB_NOT_FOUND' });
    expect(lookups).toBe(0);
  });

  it('re-check loses to a worker that moved the job while SePay was being asked: nothing is overwritten', async () => {
    const id = await seed('SENDING');
    lookupImpl = async () => {
      await admin.pool.query("UPDATE app.einvoice_jobs SET attempts = attempts + 1 WHERE topup_id = $1::uuid", [id]);
      return issued(id);
    };
    expect(code(await act(id, 'recheck', RECHECK))).toEqual({ status: 409, code: 'EINVOICE_JOB_STATE_CONFLICT' });
    expect(await row(id)).toMatchObject({ state: 'SENDING', invoice_number: null });
  });

  it('only SYSTEM may act, with CSRF, an Idempotency-Key and a reason', async () => {
    const id = await seed('FAILED', { error: 'CREATION_FAILED' });
    lookupImpl = async () => ({ kind: 'NOT_FOUND' });
    expect(code(await act(id, 'recheck', RECHECK, undefined, plain))).toEqual({ status: 403, code: 'ADMIN_FORBIDDEN' });
    await admin.clearLimits();
    const noCsrf = await admin.call('POST', `${PATH}/${id}/recheck`, { basePath: '/v1/admin', body: RECHECK, cookies: sessionCookies(login), headers: { 'idempotency-key': randomUUID() } });
    expect(code(noCsrf)).toEqual({ status: 403, code: 'ADMIN_CSRF_INVALID' });
    const noKey = await admin.call('POST', `${PATH}/${id}/recheck`, { basePath: '/v1/admin', body: RECHECK, cookies: sessionCookies(login), csrf: login.csrf });
    expect(code(noKey)).toEqual({ status: 400, code: 'IDEMPOTENCY_KEY_REQUIRED' });
    for (const bad of [{}, { reason: '' }, { reason: 'ok', extra: 1 }, { reason: 5 }]) {
      expect(code(await act(id, 'recheck', bad))).toEqual({ status: 400, code: 'ADMIN_INPUT_INVALID' });
    }
    expect(await row(id)).toMatchObject({ state: 'FAILED' });
  });

  it('re-send queues a FAILED job for the worker (never sends itself), keeps the buyer details unless asked, and audits', async () => {
    await setSwitch(true);
    const id = await seed('FAILED', { error: 'BUYER_REJECTED', attempts: 3 });
    lookupImpl = async () => ({ kind: 'NOT_FOUND' });
    creates = 0;
    const done = await act(id, 'resend', { reason: 'Khách đồng ý xuất cho người tiêu dùng', as_consumer: true });
    expect(done.status).toBe(200);
    expect(adminData(done)).toMatchObject({ state: 'PENDING', error_code: null });
    expect(await row(id)).toMatchObject({ state: 'PENDING', as_consumer: true, last_error: null, tracking_code: null, attempts: 3 });
    expect(creates).toBe(0);
    expect((await audits(id, 'admin.einvoice.resend.v1'))[0]?.metadata).toEqual({ reason: 'Khách đồng ý xuất cho người tiêu dùng', state_before: 'FAILED', state: 'PENDING', as_consumer: true });
    const plainResend = await seed('MANUAL', { error: 'ISSUE_DATE_PASSED' });
    expect((await act(plainResend, 'resend', { reason: 'Gửi lại', as_consumer: false })).status).toBe(200);
    expect(await row(plainResend)).toMatchObject({ state: 'PENDING', as_consumer: false });
  });

  it('re-send is refused when SePay has the invoice, cannot be asked, the switch is off, the day passed, or the result is unconfirmed', async () => {
    await setSwitch(true);
    const id = await seed('FAILED', { error: 'CREATION_FAILED' });
    const body = { reason: 'Gửi lại', as_consumer: false };
    lookupImpl = async () => issued(id);
    expect(code(await act(id, 'resend', body))).toEqual({ status: 409, code: 'EINVOICE_ALREADY_AT_PROVIDER' });
    lookupImpl = async () => ({ kind: 'UNKNOWN', code: 'HTTP_503' });
    expect(code(await act(id, 'resend', body))).toEqual({ status: 503, code: 'EINVOICE_PROVIDER_UNREACHABLE' });
    lookupImpl = async () => {
      throw new Error('timeout');
    };
    expect(code(await act(id, 'resend', body))).toEqual({ status: 503, code: 'EINVOICE_PROVIDER_UNREACHABLE' });
    lookupImpl = async () => ({ kind: 'NOT_FOUND' });
    const unconfirmed = await seed('MANUAL', { error: 'RESULT_UNCONFIRMED' });
    lookups = 0;
    expect(code(await act(unconfirmed, 'resend', body))).toEqual({ status: 409, code: 'EINVOICE_JOB_STATE_CONFLICT' });
    expect(code(await act(await seed('FAILED', { error: 'X', paidAgo: '2 days' }), 'resend', body))).toEqual({ status: 409, code: 'EINVOICE_DAY_PASSED' });
    expect(lookups).toBe(0);
    await setSwitch(false);
    expect(code(await act(id, 'resend', body))).toEqual({ status: 409, code: 'EINVOICE_SWITCH_OFF' });
    await setSwitch(true);
    expect(await row(id)).toMatchObject({ state: 'FAILED' });
    expect(await row(unconfirmed)).toMatchObject({ state: 'MANUAL' });
  });

  it('re-send checks the day again inside the transaction: midnight passing while SePay is asked refuses it', async () => {
    const id = await seed('FAILED', { error: 'CREATION_FAILED' });
    lookupImpl = async () => {
      await admin.pool.query("UPDATE app.einvoice_jobs SET paid_at = now() - interval '2 days' WHERE topup_id = $1::uuid", [id]);
      return { kind: 'NOT_FOUND' };
    };
    expect(code(await act(id, 'resend', { reason: 'Gửi lại', as_consumer: false }))).toEqual({ status: 409, code: 'EINVOICE_DAY_PASSED' });
    expect(await row(id)).toMatchObject({ state: 'FAILED' });
  });

  it('two SYSTEM requests re-sending one job at once: exactly one queues it, the other is refused', async () => {
    const id = await seed('FAILED', { error: 'CREATION_FAILED' });
    lookupImpl = async () => ({ kind: 'NOT_FOUND' });
    const results = await Promise.all([act(id, 'resend', { reason: 'Gửi lại một', as_consumer: false }), act(id, 'resend', { reason: 'Gửi lại hai', as_consumer: true })]);
    expect(results.map((response) => response.status).sort()).toEqual([200, 409]);
    expect(await audits(id, 'admin.einvoice.resend.v1')).toHaveLength(1);
    expect(await row(id)).toMatchObject({ state: 'PENDING' });
  });

  it('re-send is refused when there may already be an invoice: unconfirmed, mismatch, cancelled, another account, or a tracking code without CREATION_FAILED', async () => {
    await setSwitch(true);
    const body = { reason: 'Gửi lại', as_consumer: false };
    lookupImpl = async () => ({ kind: 'NOT_FOUND' });
    lookups = 0;
    const blocked = [
      await seed('MANUAL', { error: 'INVOICE_MISMATCH', tracking: 'trk-9' }),
      await seed('MANUAL', { error: 'INVOICE_MISMATCH' }),
      await seed('MANUAL', { error: 'INVOICE_CANCELLED' }),
      await seed('MANUAL', { error: 'RESULT_UNCONFIRMED' }),
      await seed('MANUAL', { error: 'PROVIDER_ACCOUNT_CHANGED' }),
      await seed('FAILED', { error: 'BUYER_REJECTED', tracking: 'trk-9' }),
    ];
    for (const id of blocked) {
      expect(code(await act(id, 'resend', body))).toEqual({ status: 409, code: 'EINVOICE_JOB_STATE_CONFLICT' });
      expect(await row(id)).toMatchObject({ state: expect.stringMatching(/^(MANUAL|FAILED)$/) });
    }
    expect(lookups).toBe(0);
    const failedCreation = await seed('FAILED', { error: 'CREATION_FAILED', tracking: 'trk-9' });
    expect((await act(failedCreation, 'resend', body)).status).toBe(200);
    expect(await row(failedCreation)).toMatchObject({ state: 'PENDING', tracking_code: null });
  });

  it('re-send twice with the same key answers the same and queues once', async () => {
    await setSwitch(true);
    const id = await seed('FAILED', { error: 'CREATION_FAILED' });
    lookupImpl = async () => ({ kind: 'NOT_FOUND' });
    const key = randomUUID();
    const body = { reason: 'Gửi lại hai lần', as_consumer: false };
    const first = await act(id, 'resend', body, key);
    const second = await act(id, 'resend', body, key);
    expect([first.status, second.status]).toEqual([200, 200]);
    expect(await audits(id, 'admin.einvoice.resend.v1')).toHaveLength(1);
    expect(code(await act(id, 'resend', body))).toEqual({ status: 409, code: 'EINVOICE_JOB_STATE_CONFLICT' });
  });

  it('record treats 777 and 00000777 as one number, refuses an all-zero number, and keeps what was typed', async () => {
    const day = new Date().toISOString().slice(0, 10);
    const body = { reason: 'Xuất tay', kind: 'shipper', invoice_series: 'C26TSN', invoice_number: '00000555', invoice_date: day };
    const first = await seed('FAILED', { error: 'CREATION_FAILED' });
    expect((await act(first, 'record', body)).status).toBe(200);
    expect(await row(first)).toMatchObject({ state: 'RECORDED', invoice_number: '00000555' });
    const second = await seed('FAILED', { error: 'CREATION_FAILED' });
    expect(code(await act(second, 'record', { ...body, invoice_number: '555' }))).toEqual({ status: 409, code: 'EINVOICE_NUMBER_DUPLICATE' });
    expect(code(await act(second, 'record', { ...body, invoice_number: '0000555' }))).toEqual({ status: 409, code: 'EINVOICE_NUMBER_DUPLICATE' });
    for (const zero of ['0', '00000000']) {
      expect(code(await act(second, 'record', { ...body, invoice_number: zero }))).toEqual({ status: 400, code: 'ADMIN_INPUT_INVALID' });
    }
    expect(code(await act(second, 'record', { ...body, kind: 'constructor' }))).toEqual({ status: 400, code: 'ADMIN_INPUT_INVALID' });
    expect(await row(second)).toMatchObject({ state: 'FAILED' });
    expect((await act(second, 'record', { ...body, invoice_number: '556' })).status).toBe(200);
    expect(await row(second)).toMatchObject({ invoice_number: '556' });
  });

  it('record writes a hand-made invoice on a FAILED job, one invoice per top-up, and refuses a repeated series and number', async () => {
    const id = await seed('FAILED', { error: 'CREATION_FAILED' });
    const body = { reason: 'Xuất tay trên cổng SePay', kind: 'shipper', invoice_series: 'C26TSE', invoice_number: '00000777', invoice_date: new Date().toISOString().slice(0, 10), note: 'Xuất tay do lỗi' };
    const done = await act(id, 'record', body);
    expect(done.status).toBe(200);
    expect(adminData(done)).toMatchObject({ state: 'RECORDED', invoice_number: '00000777' });
    expect(adminData(await getAs(admin, login, `${PATH}/${id}`))).toMatchObject({ state: 'RECORDED', invoice_series: 'C26TSE', invoice_number: '00000777', invoice_date: body.invoice_date, manual_note: 'Xuất tay do lỗi' });
    const other = await seed('FAILED', { error: 'CREATION_FAILED' });
    expect(adminData(await getAs(admin, login, `${PATH}/${other}`))).toMatchObject({ invoice_series: null, invoice_date: null, manual_note: null });
    expect(await row(id)).toMatchObject({ state: 'RECORDED', invoice_series: 'C26TSE', manual_note: 'Xuất tay do lỗi', recorded_by: system.account.userId });
    expect((await audits(id, 'admin.einvoice.record.v1'))[0]?.metadata).toEqual({ reason: body.reason, state_before: 'FAILED', state: 'RECORDED', invoice_series: 'C26TSE', invoice_number: '00000777' });
    expect(code(await act(id, 'record', { ...body, invoice_number: '00000778' }))).toEqual({ status: 409, code: 'EINVOICE_JOB_STATE_CONFLICT' });
    const second = await seed('MANUAL', { error: 'ISSUE_DATE_PASSED' });
    expect(code(await act(second, 'record', body))).toEqual({ status: 409, code: 'EINVOICE_NUMBER_DUPLICATE' });
    expect(await row(second)).toMatchObject({ state: 'MANUAL' });
    expect((await act(second, 'record', { ...body, invoice_number: '00000779' })).status).toBe(200);
  });

  it('record refuses a job still being sent or issued, a wrong kind, a future date and malformed input', async () => {
    const base = { reason: 'Xuất tay', kind: 'shipper', invoice_series: 'C26TSE', invoice_number: '00000900', invoice_date: new Date().toISOString().slice(0, 10) };
    for (const state of ['SENDING', 'SUBMITTED', 'ISSUED']) {
      expect(code(await act(await seed(state), 'record', base))).toEqual({ status: 409, code: 'EINVOICE_JOB_STATE_CONFLICT' });
    }
    const failed = await seed('FAILED', { error: 'X' });
    expect(code(await act(failed, 'record', { ...base, kind: 'shop' }))).toEqual({ status: 409, code: 'EINVOICE_JOB_STATE_CONFLICT' });
    expect(code(await act(failed, 'record', { ...base, invoice_date: '2999-01-01' }))).toEqual({ status: 400, code: 'ADMIN_INPUT_INVALID' });
    for (const bad of [{ ...base, invoice_series: 'c26 tse' }, { ...base, invoice_number: 'abc' }, { ...base, invoice_date: '2026-02-30' }, { ...base, kind: 'x' }, { ...base, note: '' }, { ...base, extra: 1 }]) {
      expect(code(await act(failed, 'record', bad))).toEqual({ status: 400, code: 'ADMIN_INPUT_INVALID' });
    }
    expect(await row(failed)).toMatchObject({ state: 'FAILED' });
  });


  it('record accepts a PENDING job only after its Vietnam day has passed; a same-day PENDING job is refused', async () => {
    const body = { reason: 'Xuất tay', kind: 'shipper', invoice_series: 'C26TSE', invoice_number: '00000950', invoice_date: new Date().toISOString().slice(0, 10) };
    const sameDay = await seed('PENDING', { error: 'SWITCH_OFF' });
    expect(code(await act(sameDay, 'record', body))).toEqual({ status: 409, code: 'EINVOICE_JOB_STATE_CONFLICT' });
    const stale = await seed('PENDING', { error: 'SWITCH_OFF', paidAgo: '2 days' });
    expect((await act(stale, 'record', body)).status).toBe(200);
    expect(await row(stale)).toMatchObject({ state: 'RECORDED', invoice_number: '00000950' });
  });

  it('a worker that finishes after the job was recorded changes nothing', async () => {
    const id = await seed('PENDING', { paidAgo: '2 days', attempts: 1 });
    const body = { reason: 'Xuất tay', kind: 'shipper', invoice_series: 'C26TSE', invoice_number: '00000951', invoice_date: new Date().toISOString().slice(0, 10) };
    expect((await act(id, 'record', body)).status).toBe(200);
    const context = { query: (text: string, params?: unknown[]) => admin.pool.query(text, params) } as unknown as TransactionContext;
    const stale = { environment: 'SANDBOX', topupId: id, attempts: 1 } as unknown as EinvoiceJob;
    await new EinvoiceRepository().finish(context, stale, { state: 'MANUAL', error: 'ISSUE_DATE_PASSED' });
    await new EinvoiceRepository().finish(context, stale, { state: 'ISSUED', invoiceNumber: '1' });
    expect(await row(id)).toMatchObject({ state: 'RECORDED', invoice_number: '00000951', last_error: null });
  });

  it('the list and the attention count include a PENDING job from a past day and not a same-day one', async () => {
    await admin.pool.query('DELETE FROM app.einvoice_jobs');
    await seed('PENDING');
    const old = await seed('PENDING', { paidAgo: '2 days' });
    await seed('FAILED', { error: 'X' });
    await setSwitch(false);
    const response = await getAs(admin, login, `${PATH}?status=ATTENTION`);
    const data = adminData(response);
    expect(data.needs_attention_count).toBe(2);
    expect((data.items as Array<{ topup_id: string }>).map((item) => item.topup_id)).toContain(old);
    expect(data.items).toHaveLength(2);
    await setSwitch(true);
  });

  it('a wrong base URL has no environment: record is refused as not ready and touches nothing', async () => {
    const failed = await seed('FAILED', { error: 'X' });
    const saved = process.env.EINVOICE_BASE_URL;
    process.env.EINVOICE_BASE_URL = 'https://wrong.example';
    try {
      const body = { reason: 'Xuất tay', kind: 'shipper', invoice_series: 'C26TSE', invoice_number: '00000902', invoice_date: new Date().toISOString().slice(0, 10) };
      expect(code(await act(failed, 'record', body))).toEqual({ status: 409, code: 'EINVOICE_NOT_READY' });
    } finally {
      if (saved === undefined) {
        delete process.env.EINVOICE_BASE_URL;
      } else {
        process.env.EINVOICE_BASE_URL = saved;
      }
    }
    expect(await row(failed)).toMatchObject({ state: 'FAILED' });
  });

  it('record for a top-up that has no job and does not exist is refused', async () => {
    const body = { reason: 'Xuất tay', kind: 'shop', invoice_series: 'C26TSE', invoice_number: '00000901', invoice_date: new Date().toISOString().slice(0, 10) };
    expect(code(await act(randomUUID(), 'record', body))).toEqual({ status: 404, code: 'TOPUP_REQUEST_NOT_FOUND' });
  });

  it('the migration refuses to go down while only a consumer override exists', async () => {
    const down = readFileSync(join(REPO_ROOT, 'database', 'migrations', MIGRATION), 'utf8').split('-- Down Migration')[1] as string;
    await admin.pool.query('DELETE FROM app.einvoice_jobs');
    await setSwitch(true);
    const id = await seed('FAILED', { error: 'BUYER_REJECTED' });
    lookupImpl = async () => ({ kind: 'NOT_FOUND' });
    expect((await act(id, 'resend', { reason: 'Xuất cho người tiêu dùng', as_consumer: true })).status).toBe(200);
    expect(await row(id)).toMatchObject({ state: 'PENDING', as_consumer: true });
    const client2 = await admin.pool.connect();
    try {
      await client2.query('BEGIN');
      await expect(client2.query(down)).rejects.toThrow('EINVOICE_ADMIN_ACTIONS_EXIST');
    } finally {
      await client2.query('ROLLBACK').catch(() => undefined);
      client2.release();
    }
  });

  it('the migration refuses to go down while a hand-made record or a consumer override exists, and goes down once none does', async () => {
    const down = readFileSync(join(REPO_ROOT, 'database', 'migrations', MIGRATION), 'utf8').split('-- Down Migration')[1] as string;
    const kept = await seed('FAILED', { error: 'X' });
    await act(kept, 'record', { reason: 'Xuất tay', kind: 'shipper', invoice_series: 'C26TSE', invoice_number: '00000960', invoice_date: new Date().toISOString().slice(0, 10) });
    const client2 = await admin.pool.connect();
    try {
      await client2.query('BEGIN');
      await expect(client2.query(down)).rejects.toThrow('EINVOICE_ADMIN_ACTIONS_EXIST');
      await client2.query('ROLLBACK');
      await admin.pool.query('DELETE FROM app.einvoice_jobs');
      await client2.query('BEGIN');
      await client2.query(down);
      const columns = await client2.query("SELECT column_name FROM information_schema.columns WHERE table_schema = 'app' AND table_name = 'einvoice_jobs' AND column_name IN ('as_consumer', 'invoice_series')");
      expect(columns.rowCount).toBe(0);
    } finally {
      await client2.query('ROLLBACK').catch(() => undefined);
      client2.release();
    }
  });
});
