import { CsrfPort, failureOf } from './accounts-api.js';
import { ApiClient, ApiResult, record, str } from './api.js';
import { parseGroups } from './config-api.js';
import { FinanceRead } from './finance-admin.js';
import {
  EinvoiceActionOutcome,
  EinvoiceBuyerDetail,
  EinvoiceBuyerType,
  EinvoiceCheckReport,
  EinvoiceDetail,
  EinvoicePage,
  EinvoiceQuery,
  EinvoiceRow,
  EinvoiceSource,
  EINVOICE_PAGE_SIZE,
  isRealDay,
  RecheckCommand,
  RecordCommand,
  ResendCommand,
} from './finance-einvoice.js';

export const EINVOICE_BASE = '/v1';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const BUYER_TYPES: readonly string[] = ['consumer', 'personal', 'company'];
const nullableText = (value: unknown): string | null | undefined => (value === null ? null : typeof value === 'string' ? value : undefined);
const iso = (value: unknown): string | undefined => {
  const text = str(value);
  return text !== undefined && !Number.isNaN(Date.parse(text)) ? text : undefined;
};
const whole = (value: unknown): value is number => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;

export function parseRow(value: unknown): EinvoiceRow | undefined {
  const raw = record(value);
  if (raw === undefined) {
    return undefined;
  }
  const topupId = str(raw.topup_id);
  const paidAt = iso(raw.paid_at);
  const state = str(raw.state);
  const ownerName = nullableText(raw.owner_name);
  const invoiceNumber = nullableText(raw.invoice_number);
  const pdfUrl = nullableText(raw.pdf_url);
  const errorCode = nullableText(raw.error_code);
  if (
    topupId === undefined || !UUID_RE.test(topupId) || paidAt === undefined || state === undefined || ownerName === undefined || invoiceNumber === undefined || pdfUrl === undefined || errorCode === undefined ||
    (raw.kind !== 'shipper' && raw.kind !== 'shop') || !whole(raw.amount_vnd) || typeof raw.buyer_type !== 'string'
  ) {
    return undefined;
  }
  const buyerType = (BUYER_TYPES.includes(raw.buyer_type) ? raw.buyer_type : 'consumer') as EinvoiceBuyerType;
  return { topupId, kind: raw.kind, ownerName, amountVnd: raw.amount_vnd, paidAt, state, invoiceNumber, pdfUrl, errorCode, buyerType };
}

function parseBuyer(value: unknown): EinvoiceBuyerDetail | null | undefined {
  if (value === null) {
    return null;
  }
  const raw = record(value);
  const name = str(raw?.name);
  const address = str(raw?.address);
  const email = nullableText(raw?.email_masked);
  if (raw === undefined || (raw.type !== 'personal' && raw.type !== 'company') || name === undefined || address === undefined || email === undefined) {
    return undefined;
  }
  const nationalId = raw.national_id_masked === undefined ? null : nullableText(raw.national_id_masked);
  const taxCode = raw.tax_code === undefined ? null : nullableText(raw.tax_code);
  if (nationalId === undefined || taxCode === undefined) {
    return undefined;
  }
  return { type: raw.type, name, address, emailMasked: email, nationalIdMasked: nationalId, taxCode };
}

export function parseDetail(data: Record<string, unknown>): EinvoiceDetail | undefined {
  const row = parseRow(data);
  const sentAt = data.sent_at === null ? null : iso(data.sent_at);
  const updatedAt = iso(data.updated_at);
  const tracking = nullableText(data.tracking_code);
  const buyer = parseBuyer(data.buyer);
  const series = data.invoice_series === undefined ? null : nullableText(data.invoice_series);
  const note = data.manual_note === undefined ? null : nullableText(data.manual_note);
  const day = data.invoice_date === undefined || data.invoice_date === null ? null : typeof data.invoice_date === 'string' && isRealDay(data.invoice_date) ? data.invoice_date : undefined;
  if (series === undefined || note === undefined || day === undefined || row === undefined || sentAt === undefined || updatedAt === undefined || tracking === undefined || buyer === undefined || !whole(data.attempts)) {
    return undefined;
  }
  return { ...row, attempts: data.attempts, sentAt, updatedAt, trackingCode: tracking, invoiceSeries: series, invoiceDate: day, manualNote: note, buyer };
}

export function parsePage(data: Record<string, unknown>): EinvoicePage | undefined {
  const next = data.next_cursor === null ? null : str(data.next_cursor);
  const environment = data.environment === null ? null : str(data.environment);
  if (!Array.isArray(data.items) || next === undefined || environment === undefined || !whole(data.needs_attention_count)) {
    return undefined;
  }
  const items: EinvoiceRow[] = [];
  for (const entry of data.items) {
    const row = parseRow(entry);
    if (row === undefined) {
      return undefined;
    }
    items.push(row);
  }
  return { items, nextCursor: next, environment, attentionCount: data.needs_attention_count };
}

export function parseCheck(data: Record<string, unknown>): EinvoiceCheckReport | undefined {
  const reason = nullableText(data.reason);
  const environment = nullableText(data.environment);
  const series = nullableText(data.invoice_series);
  const approved = nullableText(data.tax_authority_approved_date);
  const active = data.account_active === null ? null : typeof data.account_active === 'boolean' ? data.account_active : undefined;
  const quota = data.quota_remaining === null ? null : whole(data.quota_remaining) ? data.quota_remaining : undefined;
  if (typeof data.ok !== 'boolean' || reason === undefined || environment === undefined || series === undefined || approved === undefined || active === undefined || quota === undefined) {
    return undefined;
  }
  return { ok: data.ok, reason, environment, accountActive: active, taxApprovedDate: approved, invoiceSeries: series, quotaRemaining: quota };
}

export function parseSwitch(data: Record<string, unknown>): boolean | undefined {
  const parsed = parseGroups(data);
  const group = parsed?.groups.find((entry) => entry.key === 'einvoice');
  const value = group?.values.find((entry) => entry.key === 'einvoice_enabled')?.value;
  return typeof value === 'boolean' ? value : undefined;
}

const query = (values: Record<string, string | undefined>): string => {
  const parts = Object.entries(values)
    .filter((entry): entry is [string, string] => entry[1] !== undefined && entry[1] !== '')
    .map(([name, value]) => `${encodeURIComponent(name)}=${encodeURIComponent(value)}`);
  return parts.length === 0 ? '' : `?${parts.join('&')}`;
};

const resultOf = (data: Record<string, unknown>): { result: string | null } => ({ result: typeof data.result === 'string' ? data.result : null });

export class AdminEinvoiceApi extends ApiClient {
  list(filter: EinvoiceQuery, cursor: string | null): Promise<ApiResult<EinvoicePage>> {
    return this.call({ method: 'GET', path: `/admin/finance/einvoices${query({ status: filter.status, kind: filter.kind, from: filter.from, to: filter.to, q: filter.q, limit: String(EINVOICE_PAGE_SIZE), cursor: cursor ?? undefined })}` }, parsePage);
  }
  detail(topupId: string): Promise<ApiResult<EinvoiceDetail>> {
    return this.call({ method: 'GET', path: `/admin/finance/einvoices/${encodeURIComponent(topupId)}` }, parseDetail);
  }
  recheck(csrf: string, command: RecheckCommand): Promise<ApiResult<{ result: string | null }>> {
    return this.call({ method: 'POST', path: `/admin/finance/einvoices/${encodeURIComponent(command.topupId)}/recheck`, body: { reason: command.reason }, csrf, idempotencyKey: command.key }, resultOf);
  }
  resend(csrf: string, command: ResendCommand): Promise<ApiResult<{ result: string | null }>> {
    return this.call({ method: 'POST', path: `/admin/finance/einvoices/${encodeURIComponent(command.topupId)}/resend`, body: { reason: command.reason, as_consumer: command.asConsumer }, csrf, idempotencyKey: command.key }, resultOf);
  }
  record(csrf: string, command: RecordCommand): Promise<ApiResult<{ result: string | null }>> {
    const body: Record<string, unknown> = { reason: command.reason, kind: command.kind, invoice_series: command.invoiceSeries, invoice_number: command.invoiceNumber, invoice_date: command.invoiceDate };
    if (command.note !== null) {
      body.note = command.note;
    }
    return this.call({ method: 'POST', path: `/admin/finance/einvoices/${encodeURIComponent(command.topupId)}/record`, body, csrf, idempotencyKey: command.key }, resultOf);
  }
  check(csrf: string): Promise<ApiResult<EinvoiceCheckReport>> {
    return this.call({ method: 'POST', path: '/admin/system-settings/einvoice-check', body: {}, csrf }, parseCheck);
  }
  switchState(): Promise<ApiResult<boolean>> {
    return this.call({ method: 'GET', path: '/admin/config/groups' }, parseSwitch);
  }
}

function readOf<T>(result: ApiResult<T>): FinanceRead<T> {
  if (result.kind === 'ok') {
    return { kind: 'ready', data: result.data };
  }
  if (result.kind === 'error' && result.status === 404) {
    return { kind: 'not-found' };
  }
  return failureOf(result);
}

export async function actionOutcome(result: ApiResult<{ result: string | null }>, session: CsrfPort): Promise<EinvoiceActionOutcome> {
  if (result.kind === 'ok') {
    return { kind: 'ok', result: result.data.result };
  }
  if (result.kind === 'network') {
    return { kind: 'unknown' };
  }
  switch (result.code) {
    case 'EINVOICE_JOB_STATE_CONFLICT':
      return { kind: 'conflict', code: result.code };
    case 'ADMIN_CSRF_INVALID':
      await session.refresh();
      return { kind: 'unknown' };
    case 'IDEMPOTENCY_BUSY':
      return { kind: 'unknown' };
    case 'ADMIN_SESSION_INVALID':
      return { kind: 'session-expired' };
    case 'ADMIN_FORBIDDEN':
      return { kind: 'forbidden' };
    case 'ADMIN_AUTH_RATE_LIMITED':
      return { kind: 'rate-limited', ...(result.retryAfterSeconds === undefined ? {} : { retryAfterSec: result.retryAfterSeconds }) };
    case 'EINVOICE_PROVIDER_UNREACHABLE':
    case 'EINVOICE_NOT_READY':
      return { kind: 'refused', code: result.code };
    default:
      return result.status >= 500 ? { kind: 'unknown' } : { kind: 'refused', code: result.code };
  }
}

export function createEinvoiceSource(api: AdminEinvoiceApi, session: CsrfPort): EinvoiceSource {
  const send = async (call: (csrf: string) => Promise<ApiResult<{ result: string | null }>>): Promise<EinvoiceActionOutcome> => {
    const csrf = session.csrf();
    if (csrf === undefined) {
      return { kind: 'session-expired' };
    }
    return actionOutcome(await call(csrf), session);
  };
  return {
    list: async (filter, cursor) => readOf(await api.list(filter, cursor)),
    detail: async (topupId) => readOf(await api.detail(topupId)),
    recheck: (command) => send((csrf) => api.recheck(csrf, command)),
    resend: (command) => send((csrf) => api.resend(csrf, command)),
    record: (command) => send((csrf) => api.record(csrf, command)),
    check: async () => {
      const csrf = session.csrf();
      return csrf === undefined ? { kind: 'failed', failure: 'session-expired' } : readOf(await api.check(csrf));
    },
    switchState: async () => readOf(await api.switchState()),
  };
}
