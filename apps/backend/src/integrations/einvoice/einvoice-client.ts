import { Injectable } from '@nestjs/common';
import { EinvoiceConfig } from './einvoice-config';
import { ProviderTemplate } from './einvoice-series';

const REQUEST_TIMEOUT_MS = 15_000;
const TOKEN_MARGIN_MS = 60_000;
const UNCONFIRMED_MESSAGE = 'chưa xác nhận được kết quả';
const ACCOUNT_CODES: ReadonlySet<string> = new Set([
  'QUOTA_HAS_BEEN_USERD_UP',
  'QUOTA_EXCEEDED',
  'BILLING_IS_UNPAID',
  'REGISTRATION_NOT_COMPLETE',
  'REGISTRATION_NOT_TAX_APPROVED',
  'EINVOICE_ACCOUNT_NOT_FOUND',
]);

export interface FoundInvoice {
  readonly status: string | null;
  readonly referenceCode: string | null;
  readonly invoiceNumber: string | null;
  readonly totalVnd: number | null;
  readonly pdfUrl: string | null;
}

export type CreateResult =
  | { readonly kind: 'ACCEPTED'; readonly trackingCode: string }
  | { readonly kind: 'NOT_SENT' }
  | { readonly kind: 'REFUSED'; readonly code: string }
  | { readonly kind: 'NOT_CREATED'; readonly code: string }
  | { readonly kind: 'UNCERTAIN'; readonly code: string };

export type StatusResult =
  | { readonly kind: 'SUCCESS'; readonly invoice: FoundInvoice }
  | { readonly kind: 'PENDING' }
  | { readonly kind: 'FAILED'; readonly unconfirmed: boolean }
  | { readonly kind: 'UNKNOWN'; readonly code: string };

export type LookupResult =
  | { readonly kind: 'FOUND'; readonly invoice: FoundInvoice }
  | { readonly kind: 'NOT_FOUND' }
  | { readonly kind: 'UNKNOWN'; readonly code: string };

export interface ProviderAccount {
  readonly active: boolean;
  readonly taxApprovedDate: string | null;
  readonly templates: readonly ProviderTemplate[];
}

export type AccountResult = { readonly kind: 'OK'; readonly account: ProviderAccount } | { readonly kind: 'UNKNOWN'; readonly code: string };

export type UsageResult = { readonly kind: 'OK'; readonly quotaRemaining: number } | { readonly kind: 'UNKNOWN'; readonly code: string };

export interface EinvoiceClient {
  authorize(config: EinvoiceConfig): Promise<string | null>;
  create(config: EinvoiceConfig, body: Record<string, unknown>, maySend: () => boolean): Promise<CreateResult>;
  checkCreation(config: EinvoiceConfig, trackingCode: string): Promise<StatusResult>;
  lookup(config: EinvoiceConfig, referenceCode: string): Promise<LookupResult>;
  account(config: EinvoiceConfig): Promise<AccountResult>;
  usage(config: EinvoiceConfig): Promise<UsageResult>;
}

export const EINVOICE_CLIENT = Symbol('EINVOICE_CLIENT');

type Json = Record<string, unknown>;
interface Reply {
  readonly status: number;
  readonly json: Json;
  readonly code: string;
}

@Injectable()
export class HttpEinvoiceClient implements EinvoiceClient {
  #token: { readonly key: string; readonly value: string; readonly expiresAtMs: number } | undefined;

  async authorize(config: EinvoiceConfig): Promise<string | null> {
    const key = `${config.baseUrl} ${config.clientId}`;
    if (this.#token !== undefined && this.#token.key === key && this.#token.expiresAtMs > Date.now()) {
      return null;
    }
    this.#token = undefined;
    const credentials = Buffer.from(`${config.clientId}:${config.clientSecret}`).toString('base64');
    const reply = await send(`${config.baseUrl}/v1/token`, { method: 'POST', headers: { Authorization: `Basic ${credentials}` } });
    const data = record(reply.json.data);
    const value = text(data.access_token);
    const seconds = Number(data.expires_in);
    if (reply.status !== 200 || value === null || !Number.isFinite(seconds)) {
      return `TOKEN_${reply.code}`.slice(0, 64);
    }
    this.#token = { key, value, expiresAtMs: Date.now() + seconds * 1000 - TOKEN_MARGIN_MS };
    return null;
  }

  async create(config: EinvoiceConfig, body: Record<string, unknown>, maySend: () => boolean): Promise<CreateResult> {
    const reply = await this.#call(config, '/v1/invoices/create', body, maySend);
    if (reply === null) {
      return { kind: 'NOT_SENT' };
    }
    const { status, json, code } = reply;
    const trackingCode = text(record(json.data).tracking_code);
    if ((status === 200 || status === 202) && json.success === true && trackingCode !== null && trackingCode.length <= 64) {
      return { kind: 'ACCEPTED', trackingCode };
    }
    if (status === 401 || status === 429) {
      return { kind: 'NOT_CREATED', code };
    }
    const refused = ACCOUNT_CODES.has(code) || (status >= 400 && status < 500 && status !== 408 && status !== 409);
    return { kind: refused ? 'REFUSED' : 'UNCERTAIN', code };
  }

  async checkCreation(config: EinvoiceConfig, trackingCode: string): Promise<StatusResult> {
    const { status, json, code } = await this.#get(config, `/v1/invoices/create/check/${encodeURIComponent(trackingCode)}`);
    const data = record(json.data);
    if (status === 200 && data.status === 'Pending') {
      return { kind: 'PENDING' };
    }
    if (status === 200 && data.status === 'Success') {
      return { kind: 'SUCCESS', invoice: invoiceOf(record(data.invoice)) };
    }
    if (status === 200 && data.status === 'Failed') {
      return { kind: 'FAILED', unconfirmed: (text(data.message) ?? UNCONFIRMED_MESSAGE).normalize('NFC').includes(UNCONFIRMED_MESSAGE) };
    }
    return { kind: 'UNKNOWN', code };
  }

  async lookup(config: EinvoiceConfig, referenceCode: string): Promise<LookupResult> {
    const { status, json, code } = await this.#get(config, `/v1/invoices/${encodeURIComponent(referenceCode)}`);
    const data = record(json.data);
    if (status === 200 && text(data.status) !== null) {
      return { kind: 'FOUND', invoice: invoiceOf(data) };
    }
    const absent = status === 404 && json.success === false && record(json.error).code === DOCUMENT_NOT_FOUND;
    return absent ? { kind: 'NOT_FOUND' } : { kind: 'UNKNOWN', code };
  }

  async account(config: EinvoiceConfig): Promise<AccountResult> {
    const { status, json, code } = await this.#get(config, `/v1/provider-accounts/${encodeURIComponent(config.providerAccountId)}`);
    const data = record(json.data);
    if (status !== 200 || typeof data.active !== 'boolean') {
      return { kind: 'UNKNOWN', code };
    }
    const approved = text(data.tax_authority_approved_date);
    const templates = (Array.isArray(data.templates) ? (data.templates as unknown[]) : []).flatMap((item): ProviderTemplate[] => {
      const entry = record(item);
      const templateCode = text(entry.template_code);
      const invoiceSeries = text(entry.invoice_series);
      return templateCode === null || invoiceSeries === null ? [] : [{ templateCode, invoiceSeries }];
    });
    return { kind: 'OK', account: { active: data.active, taxApprovedDate: approved !== null && /^\d{4}-\d{2}-\d{2}$/.test(approved) ? approved : null, templates } };
  }

  async usage(config: EinvoiceConfig): Promise<UsageResult> {
    const { status, json, code } = await this.#get(config, '/v1/usage');
    const parsed = quotaOf(record(json.data).quota_remaining);
    return status === 200 && parsed !== null ? { kind: 'OK', quotaRemaining: parsed } : { kind: 'UNKNOWN', code: status === 200 ? 'QUOTA_INVALID' : code };
  }

  async #get(config: EinvoiceConfig, path: string): Promise<Reply> {
    return (await this.#call(config, path)) ?? { status: 0, json: {}, code: 'NOT_SENT' };
  }

  async #call(config: EinvoiceConfig, path: string, body?: unknown, maySend: () => boolean = () => true): Promise<Reply | null> {
    const refused = await this.authorize(config);
    if (refused !== null || this.#token === undefined) {
      return { status: 401, json: {}, code: refused ?? 'TOKEN_MISSING' };
    }
    if (!maySend()) {
      return null;
    }
    const reply = await send(`${config.baseUrl}${path}`, {
      method: body === undefined ? 'GET' : 'POST',
      headers: { Authorization: `Bearer ${this.#token.value}`, ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    if (reply.status === 401) {
      this.#token = undefined;
    }
    return reply;
  }
}

async function send(url: string, init: { method: string; headers: Record<string, string>; body?: string }): Promise<Reply> {
  const response = await fetch(url, { ...init, headers: { Accept: 'application/json', ...init.headers }, signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS), redirect: 'error' });
  const json = record(await response.json().catch(() => ({})));
  const code = record(json.error).code;
  return { status: response.status, json, code: typeof code === 'string' && /^[A-Z][A-Z0-9_]{2,50}$/.test(code) ? code : `HTTP_${response.status}` };
}

function record(value: unknown): Json {
  return typeof value === 'object' && value !== null ? (value as Json) : {};
}

const DOCUMENT_NOT_FOUND = 'EINVOICE_DOCUMENT_NOT_FOUND';

function quotaOf(value: unknown): number | null {
  if (typeof value === 'number') {
    return Number.isSafeInteger(value) && value >= 0 ? value : null;
  }
  return typeof value === 'string' && /^\d{1,15}$/.test(value) ? Number(value) : null;
}

function text(value: unknown): string | null {
  return typeof value === 'string' && value !== '' ? value : null;
}

function invoiceOf(data: Json): FoundInvoice {
  const total = data.total_amount === null || data.total_amount === undefined ? Number.NaN : Number(data.total_amount);
  return {
    status: text(data.status),
    referenceCode: text(data.reference_code),
    invoiceNumber: text(data.invoice_number),
    totalVnd: Number.isFinite(total) ? total : null,
    pdfUrl: text(data.pdf_url),
  };
}
