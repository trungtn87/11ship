import { Injectable } from '@nestjs/common';
import { EinvoiceConfig } from './einvoice-config';

const REQUEST_TIMEOUT_MS = 15_000;
const TOKEN_MARGIN_MS = 60_000;
const PERMANENT_CODES: readonly string[] = ['QUOTA_HAS_BEEN_USERD_UP', 'REGISTRATION_NOT_COMPLETE', 'REGISTRATION_NOT_TAX_APPROVED'];

export interface IssuedInvoice {
  readonly invoiceNumber: string | null;
  readonly pdfUrl: string | null;
}

export type CreateResult =
  | { readonly kind: 'ACCEPTED'; readonly trackingCode: string }
  | { readonly kind: 'EXISTS' }
  | { readonly kind: 'REJECTED'; readonly code: string }
  | { readonly kind: 'RETRY'; readonly code: string };

export type StatusResult =
  | ({ readonly kind: 'ISSUED' } & IssuedInvoice)
  | { readonly kind: 'PENDING' }
  | { readonly kind: 'REJECTED'; readonly code: string }
  | { readonly kind: 'RETRY'; readonly code: string };

export interface EinvoiceClient {
  create(config: EinvoiceConfig, body: Record<string, unknown>): Promise<CreateResult>;
  checkCreation(config: EinvoiceConfig, trackingCode: string): Promise<StatusResult>;
  findByReference(config: EinvoiceConfig, referenceCode: string): Promise<IssuedInvoice | null>;
}

export const EINVOICE_CLIENT = Symbol('EINVOICE_CLIENT');

type Json = Record<string, unknown>;

@Injectable()
export class HttpEinvoiceClient implements EinvoiceClient {
  #token: { readonly key: string; readonly value: string; readonly expiresAtMs: number } | undefined;

  async create(config: EinvoiceConfig, body: Record<string, unknown>): Promise<CreateResult> {
    const { status, json } = await this.#call(config, '/v1/invoices/create', body);
    const trackingCode = text(record(json.data).tracking_code);
    if (status === 200 && json.success === true && trackingCode !== null) {
      return { kind: 'ACCEPTED', trackingCode };
    }
    const code = errorCode(status, json);
    if (status === 409) {
      return { kind: 'EXISTS' };
    }
    const permanent = status === 400 || status === 422 || PERMANENT_CODES.includes(code);
    return permanent ? { kind: 'REJECTED', code } : { kind: 'RETRY', code };
  }

  async checkCreation(config: EinvoiceConfig, trackingCode: string): Promise<StatusResult> {
    const { status, json } = await this.#call(config, `/v1/invoices/create/check/${encodeURIComponent(trackingCode)}`);
    const data = record(json.data);
    if (status !== 200) {
      return { kind: 'RETRY', code: errorCode(status, json) };
    }
    if (data.status === 'Failed') {
      return { kind: 'REJECTED', code: 'CREATION_FAILED' };
    }
    if (data.status !== 'Success') {
      return { kind: 'PENDING' };
    }
    return { kind: 'ISSUED', ...issued(record(data.invoice)) };
  }

  async findByReference(config: EinvoiceConfig, referenceCode: string): Promise<IssuedInvoice | null> {
    const { status, json } = await this.#call(config, `/v1/invoices/${encodeURIComponent(referenceCode)}`);
    const data = record(json.data);
    return status === 200 && data.status === 'issued' ? issued(data) : null;
  }

  async #call(config: EinvoiceConfig, path: string, body?: unknown): Promise<{ readonly status: number; readonly json: Json }> {
    const response = await fetch(`${config.baseUrl}${path}`, {
      method: body === undefined ? 'GET' : 'POST',
      headers: { Authorization: `Bearer ${await this.#accessToken(config)}`, Accept: 'application/json', ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      redirect: 'error',
    });
    if (response.status === 401) {
      this.#token = undefined;
    }
    return { status: response.status, json: record(await response.json().catch(() => ({}))) };
  }

  async #accessToken(config: EinvoiceConfig): Promise<string> {
    const key = `${config.baseUrl} ${config.clientId}`;
    if (this.#token !== undefined && this.#token.key === key && this.#token.expiresAtMs > Date.now()) {
      return this.#token.value;
    }
    const response = await fetch(`${config.baseUrl}/v1/token`, {
      method: 'POST',
      headers: { Authorization: `Basic ${Buffer.from(`${config.clientId}:${config.clientSecret}`).toString('base64')}`, Accept: 'application/json' },
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      redirect: 'error',
    });
    const data = record(record(await response.json().catch(() => ({}))).data);
    const value = text(data.access_token);
    if (response.status !== 200 || value === null) {
      throw new Error(`EINVOICE_TOKEN_HTTP_${response.status}`);
    }
    this.#token = { key, value, expiresAtMs: Date.now() + Number(data.expires_in ?? 0) * 1000 - TOKEN_MARGIN_MS };
    return value;
  }
}

function record(value: unknown): Json {
  return typeof value === 'object' && value !== null ? (value as Json) : {};
}

function text(value: unknown): string | null {
  return typeof value === 'string' && value !== '' ? value : null;
}

function issued(invoice: Json): IssuedInvoice {
  return { invoiceNumber: text(invoice.invoice_number), pdfUrl: text(invoice.pdf_url) };
}

function errorCode(status: number, json: Json): string {
  const candidate = [json.code, record(json.error).code, json.error, json.message].find((item): item is string => typeof item === 'string' && /^[A-Z][A-Z0-9_]{2,63}$/.test(item));
  return candidate ?? `HTTP_${status}`;
}
