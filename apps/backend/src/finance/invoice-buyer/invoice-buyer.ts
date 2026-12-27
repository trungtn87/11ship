import { InvoiceBuyerInvalidError } from '../../platform/common/app-errors';

export type InvoiceBuyer =
  | { readonly type: 'personal'; readonly name: string; readonly nationalId: string; readonly address: string; readonly email: string | null }
  | { readonly type: 'company'; readonly name: string; readonly taxCode: string; readonly address: string; readonly email: string | null };

export const INVOICE_BUYER_FIELD = 'invoice_buyer';
const NAME_MAX = 100;
const ADDRESS_MAX = 200;
const EMAIL_MAX = 100;
const NATIONAL_ID = /^[0-9]{12}$/;
const TAX_CODE = /^([0-9]{10}|[0-9]{12}|[0-9]{10}-[0-9]{3})$/;
const EMAIL_LOCAL = /^[^\s@.]+(\.[^\s@.]+)*$/;
const EMAIL_LABEL = /^[A-Za-z0-9]([A-Za-z0-9-]*[A-Za-z0-9])?$/;
const CONTROL = /[\u0000-\u001f\u007f-\u009f\u2028\u2029]/;

function emailOk(value: string): boolean {
  const parts = value.split('@');
  const labels = parts[1]?.split('.') ?? [];
  return parts.length === 2 && EMAIL_LOCAL.test(parts[0] ?? '') && labels.length >= 2 && labels.every((label) => EMAIL_LABEL.test(label)) && (labels.at(-1) ?? '').length >= 2;
}

function invalid(field: string): never {
  throw new InvoiceBuyerInvalidError(field);
}

function text(source: Record<string, unknown>, key: string, max: number): string {
  const raw = source[key];
  if (typeof raw !== 'string' || CONTROL.test(raw)) {
    return invalid(`${INVOICE_BUYER_FIELD}.${key}`);
  }
  const value = raw.trim();
  if (value === '' || [...value].length > max) {
    return invalid(`${INVOICE_BUYER_FIELD}.${key}`);
  }
  return value;
}

function code(source: Record<string, unknown>, key: string, pattern: RegExp): string {
  const value = text(source, key, 20);
  return pattern.test(value) ? value : invalid(`${INVOICE_BUYER_FIELD}.${key}`);
}

export function parseInvoiceBuyer(raw: unknown): InvoiceBuyer {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    return invalid(INVOICE_BUYER_FIELD);
  }
  const source = raw as Record<string, unknown>;
  const type = source.type;
  if (type !== 'personal' && type !== 'company') {
    return invalid(`${INVOICE_BUYER_FIELD}.type`);
  }
  const identity = type === 'personal' ? 'national_id' : 'tax_code';
  const allowed = new Set(['type', 'name', identity, 'address', 'email']);
  if (!Object.keys(source).every((key) => allowed.has(key))) {
    return invalid(INVOICE_BUYER_FIELD);
  }
  const common = { name: text(source, 'name', NAME_MAX), address: text(source, 'address', ADDRESS_MAX) };
  const email = source.email === undefined ? null : text(source, 'email', EMAIL_MAX);
  if (email !== null && !emailOk(email)) {
    return invalid(`${INVOICE_BUYER_FIELD}.email`);
  }
  return type === 'personal'
    ? { type, ...common, nationalId: code(source, 'national_id', NATIONAL_ID), email }
    : { type, ...common, taxCode: code(source, 'tax_code', TAX_CODE), email };
}

export function invoiceBuyerView(buyer: InvoiceBuyer): Record<string, string> {
  const email: Record<string, string> = buyer.email === null ? {} : { email: buyer.email };
  return buyer.type === 'personal'
    ? { type: buyer.type, name: buyer.name, national_id: buyer.nationalId, address: buyer.address, ...email }
    : { type: buyer.type, name: buyer.name, tax_code: buyer.taxCode, address: buyer.address, ...email };
}

export function parseOptionalInvoiceBuyer(raw: unknown): InvoiceBuyer | undefined {
  return raw === undefined || raw === null ? undefined : parseInvoiceBuyer(raw);
}

export function parseTopupAmountBody(body: unknown, fail: () => never): { readonly amountVnd: number; readonly invoiceBuyer: InvoiceBuyer | undefined } {
  if (typeof body !== 'object' || body === null || Array.isArray(body)) {
    return fail();
  }
  const source = body as Record<string, unknown>;
  if (!Object.keys(source).every((key) => key === 'amount_vnd' || key === INVOICE_BUYER_FIELD)) {
    return fail();
  }
  const amount = source.amount_vnd;
  if (typeof amount !== 'number' || !Number.isSafeInteger(amount) || amount < 1) {
    return fail();
  }
  return { amountVnd: amount, invoiceBuyer: parseOptionalInvoiceBuyer(source[INVOICE_BUYER_FIELD]) };
}

export function topupLogicalRequest(amountVnd: number, buyer: InvoiceBuyer | undefined): { readonly amount_vnd: number; readonly invoice_buyer?: Record<string, string> } {
  return buyer === undefined ? { amount_vnd: amountVnd } : { amount_vnd: amountVnd, invoice_buyer: invoiceBuyerView(buyer) };
}
