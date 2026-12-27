import { describe, expect, it } from '@jest/globals';
import { Transport, TransportRequest, TransportResponse } from './api';
import { AdminEinvoiceApi, createEinvoiceSource, parseCheck, parseDetail, parsePage, parseRow, parseSwitch } from './finance-einvoice-api';

const ID = '11111111-1111-4111-8111-111111111111';
const reply = (status: number, body: unknown): TransportResponse => ({ status, header: () => null, json: () => Promise.resolve(body) });
const err = (code: string) => ({ error: { code, message: 'x', request_id: 'r', details: {} } });
const row = (over: Record<string, unknown> = {}) => ({ topup_id: ID, kind: 'shipper', owner_name: 'Nguyễn Văn A', amount_vnd: 100000, paid_at: '2026-12-27T01:00:00.000Z', state: 'FAILED', invoice_number: null, pdf_url: null, error_code: 'CREATION_FAILED', buyer_type: 'consumer', ...over });

function scripted(...answers: (TransportResponse | 'throw')[]): { transport: Transport; requests: TransportRequest[] } {
  const requests: TransportRequest[] = [];
  const queue = [...answers];
  const transport: Transport = (request) => {
    requests.push(request);
    const next = queue.shift();
    return next === 'throw' || next === undefined ? Promise.reject(new Error('down')) : Promise.resolve(next);
  };
  return { transport, requests };
}
const session = (csrf: string | null = 'csrf-1') => {
  let refreshed = 0;
  return { port: { csrf: () => csrf ?? undefined, refresh: () => { refreshed += 1; return Promise.resolve(true); } }, refreshed: () => refreshed };
};

describe('e-invoice API - parsers', () => {
  it('reads a row and keeps an unknown state or buyer type instead of dropping the row', () => {
    expect(parseRow(row())).toMatchObject({ topupId: ID, kind: 'shipper', state: 'FAILED', buyerType: 'consumer' });
    expect(parseRow(row({ state: 'FROM_THE_FUTURE', buyer_type: 'alien' }))).toMatchObject({ state: 'FROM_THE_FUTURE', buyerType: 'consumer' });
    expect(parseRow(row({ owner_name: null }))?.ownerName).toBeNull();
    for (const bad of [row({ topup_id: 'x' }), row({ kind: 'bank' }), row({ amount_vnd: '5' }), row({ paid_at: 'never' }), row({ pdf_url: 5 }), null]) {
      expect(parseRow(bad)).toBeUndefined();
    }
  });
  it('reads a page and refuses a half-broken one', () => {
    expect(parsePage({ items: [row()], next_cursor: null, environment: 'SANDBOX', needs_attention_count: 3 })).toMatchObject({ attentionCount: 3, environment: 'SANDBOX', nextCursor: null });
    expect(parsePage({ items: [row(), { x: 1 }], next_cursor: null, environment: 'SANDBOX', needs_attention_count: 0 })).toBeUndefined();
    expect(parsePage({ items: [], next_cursor: null, environment: 'SANDBOX' })).toBeUndefined();
  });
  it('reads a detail with a masked buyer', () => {
    const base = { ...row(), attempts: 2, sent_at: null, updated_at: '2026-12-27T02:00:00.000Z', tracking_code: null };
    expect(parseDetail({ ...base, buyer: null })).toMatchObject({ attempts: 2, buyer: null });
    expect(parseDetail({ ...base, buyer: { type: 'personal', name: 'A', address: 'B', email_masked: 'a***@x.vn', national_id_masked: '*********789' } })?.buyer).toMatchObject({ type: 'personal', nationalIdMasked: '*********789', taxCode: null });
    expect(parseDetail({ ...base, buyer: { type: 'company', name: 'A', address: 'B', email_masked: null, tax_code: '0101234567' } })?.buyer).toMatchObject({ taxCode: '0101234567' });
    expect(parseDetail({ ...base, buyer: null })).toMatchObject({ invoiceSeries: null, invoiceDate: null, manualNote: null });
    expect(parseDetail({ ...base, buyer: null, invoice_series: 'C26TSE', invoice_date: '2026-12-27', manual_note: 'Xuất tay' })).toMatchObject({ invoiceSeries: 'C26TSE', invoiceDate: '2026-12-27', manualNote: 'Xuất tay' });
    expect(parseDetail({ ...base, buyer: null, invoice_date: '2026-02-30' })).toBeUndefined();
    expect(parseDetail({ ...base, buyer: null, invoice_series: 5 })).toBeUndefined();
    expect(parseDetail({ ...base, buyer: { type: 'robot', name: 'A', address: 'B', email_masked: null } })).toBeUndefined();
    expect(parseDetail({ ...base, buyer: undefined })).toBeUndefined();
  });
  it('reads the connection report and the switch from the central configuration', () => {
    expect(parseCheck({ ok: false, reason: 'QUOTA_EXHAUSTED', environment: 'SANDBOX', account_active: true, tax_authority_approved_date: '2026-01-01', invoice_series: 'C26TSE', quota_remaining: 0 })).toMatchObject({ ok: false, quotaRemaining: 0, invoiceSeries: 'C26TSE' });
    expect(parseCheck({ ok: false, reason: 'X', environment: null, account_active: null, tax_authority_approved_date: null, invoice_series: null, quota_remaining: null })).toMatchObject({ environment: null });
    expect(parseCheck({ ok: 'yes' })).toBeUndefined();
    const group = (value: unknown) => ({ generated_at: '2026-12-27T00:00:00.000Z', editable: true, groups: [{ key: 'einvoice', title: 't', owner: 'o', version: 1, updated_at: null, values: [{ key: 'einvoice_enabled', label: 'l', value }], fixed_rules: [], edit: null }] });
    expect(parseSwitch(group(true))).toBe(true);
    expect(parseSwitch(group(false))).toBe(false);
    expect(parseSwitch(group('on'))).toBeUndefined();
  });
});

describe('e-invoice API - requests and outcomes', () => {
  it('sends the filters, the cursor and the page size', async () => {
    const { transport, requests } = scripted(reply(200, { data: { items: [], next_cursor: null, environment: 'SANDBOX', needs_attention_count: 0 } }));
    const read = await createEinvoiceSource(new AdminEinvoiceApi(transport), session().port).list({ status: 'ATTENTION', kind: 'shop', from: '2026-12-01', q: 'a b' }, 'cur');
    expect(read.kind).toBe('ready');
    expect(requests[0]?.path).toBe('/admin/finance/einvoices?status=ATTENTION&kind=shop&from=2026-12-01&q=a%20b&limit=20&cursor=cur');
  });
  it('maps read failures: 404 not found, 401 session, 403 forbidden, offline, and a malformed answer', async () => {
    const run = async (answer: TransportResponse | 'throw') => createEinvoiceSource(new AdminEinvoiceApi(scripted(answer).transport), session().port).detail(ID);
    expect(await run(reply(404, err('EINVOICE_JOB_NOT_FOUND')))).toEqual({ kind: 'not-found' });
    expect(await run(reply(401, err('ADMIN_SESSION_INVALID')))).toMatchObject({ kind: 'failed', failure: 'session-expired' });
    expect(await run(reply(403, err('ADMIN_FORBIDDEN')))).toMatchObject({ kind: 'failed', failure: 'forbidden' });
    expect(await run('throw')).toMatchObject({ kind: 'failed', failure: 'offline' });
    expect(await run(reply(200, { data: { nope: 1 } }))).toMatchObject({ kind: 'failed' });
  });
  it('posts each action with the key, the reason and the right body, and returns the recheck result', async () => {
    const { transport, requests } = scripted(reply(200, { data: { state: 'ISSUED', result: 'ISSUED' } }), reply(200, { data: {} }), reply(200, { data: {} }), reply(200, { data: {} }));
    const source = createEinvoiceSource(new AdminEinvoiceApi(transport), session().port);
    expect(await source.recheck({ key: 'k1', topupId: ID, reason: 'r' })).toEqual({ kind: 'ok', result: 'ISSUED' });
    expect(await source.resend({ key: 'k2', topupId: ID, reason: 'r', asConsumer: true })).toEqual({ kind: 'ok', result: null });
    await source.record({ key: 'k3', topupId: ID, reason: 'r', kind: 'shop', invoiceSeries: 'C26TSE', invoiceNumber: '00000001', invoiceDate: '2026-12-27', note: null });
    await source.record({ key: 'k4', topupId: ID, reason: 'r', kind: 'shop', invoiceSeries: 'C26TSE', invoiceNumber: '00000001', invoiceDate: '2026-12-27', note: 'n' });
    expect(requests.map((request) => [request.method, request.path, request.idempotencyKey, request.csrf])).toEqual([
      ['POST', `/admin/finance/einvoices/${ID}/recheck`, 'k1', 'csrf-1'],
      ['POST', `/admin/finance/einvoices/${ID}/resend`, 'k2', 'csrf-1'],
      ['POST', `/admin/finance/einvoices/${ID}/record`, 'k3', 'csrf-1'],
      ['POST', `/admin/finance/einvoices/${ID}/record`, 'k4', 'csrf-1'],
    ]);
    expect(requests[0]?.body).toEqual({ reason: 'r' });
    expect(requests[1]?.body).toEqual({ reason: 'r', as_consumer: true });
    expect(requests[2]?.body).toEqual({ reason: 'r', kind: 'shop', invoice_series: 'C26TSE', invoice_number: '00000001', invoice_date: '2026-12-27' });
    expect(requests[3]?.body).toMatchObject({ note: 'n' });
  });
  it('tells conflicts, refusals, lost network, busy keys, expired sessions and missing CSRF apart', async () => {
    const cmd = { key: 'k', topupId: ID, reason: 'r' };
    const run = async (answer: TransportResponse | 'throw', csrf: string | null = 'csrf-1') => {
      const s = session(csrf);
      const outcome = await createEinvoiceSource(new AdminEinvoiceApi(scripted(answer).transport), s.port).recheck(cmd);
      return { outcome, refreshed: s.refreshed() };
    };
    expect((await run(reply(409, err('EINVOICE_JOB_STATE_CONFLICT')))).outcome).toEqual({ kind: 'conflict', code: 'EINVOICE_JOB_STATE_CONFLICT' });
    expect((await run(reply(409, err('EINVOICE_NUMBER_DUPLICATE')))).outcome).toEqual({ kind: 'refused', code: 'EINVOICE_NUMBER_DUPLICATE' });
    expect((await run(reply(503, err('EINVOICE_PROVIDER_UNREACHABLE')))).outcome).toEqual({ kind: 'refused', code: 'EINVOICE_PROVIDER_UNREACHABLE' });
    expect((await run('throw')).outcome).toEqual({ kind: 'unknown' });
    expect((await run(reply(500, err('INTERNAL')))).outcome).toEqual({ kind: 'unknown' });
    expect((await run(reply(409, err('IDEMPOTENCY_BUSY')))).outcome).toEqual({ kind: 'unknown' });
    expect(await run(reply(403, err('ADMIN_CSRF_INVALID')))).toEqual({ outcome: { kind: 'unknown' }, refreshed: 1 });
    expect((await run(reply(401, err('ADMIN_SESSION_INVALID')))).outcome).toEqual({ kind: 'session-expired' });
    expect((await run(reply(403, err('ADMIN_FORBIDDEN')))).outcome).toEqual({ kind: 'forbidden' });
    expect((await run(reply(429, err('ADMIN_AUTH_RATE_LIMITED')))).outcome.kind).toBe('rate-limited');
    expect((await run(reply(200, { data: {} }), null)).outcome).toEqual({ kind: 'session-expired' });
  });
  it('asks the server for the connection check with an empty body and reads the report', async () => {
    const { transport, requests } = scripted(reply(200, { data: { ok: true, reason: null, environment: 'PRODUCTION', account_active: true, tax_authority_approved_date: '2026-01-01', invoice_series: 'C26TSE', quota_remaining: 12 } }));
    const read = await createEinvoiceSource(new AdminEinvoiceApi(transport), session().port).check();
    expect(read).toMatchObject({ kind: 'ready', data: { ok: true, quotaRemaining: 12 } });
    expect(requests[0]).toMatchObject({ method: 'POST', path: '/admin/system-settings/einvoice-check', body: {}, csrf: 'csrf-1' });
  });
});
