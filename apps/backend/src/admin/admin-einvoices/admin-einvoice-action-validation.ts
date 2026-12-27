import { AppError } from '../../platform/common/app-errors';
import { parseReason } from '../admin-access/admin-access-validation';
import { EinvoiceSourceKind } from '../../integrations/einvoice/einvoice-admin-reader';

export interface RecheckBody {
  readonly reason: string;
}

export interface ResendBody {
  readonly reason: string;
  readonly asConsumer: boolean;
}

export interface RecordBody {
  readonly reason: string;
  readonly sourceKind: EinvoiceSourceKind;
  readonly invoiceSeries: string;
  readonly invoiceNumber: string;
  readonly invoiceDate: string;
  readonly note: string | null;
}

const KINDS: Readonly<Record<string, EinvoiceSourceKind>> = { shipper: 'SHIPPER_TOPUP', shop: 'SHOP_TOPUP' };
const SERIES = /^[A-Z0-9]{1,16}$/;
const NUMBER = /^[0-9]{1,32}$/;
const ZEROS = /^0+$/;
const DAY = /^\d{4}-\d{2}-\d{2}$/;
const CONTROL = /[\p{Cc}\p{Cf}]/u;
const NOTE_MAX = 200;

function invalid(): never {
  throw new AppError('ADMIN_INPUT_INVALID');
}

function exact(body: unknown, required: readonly string[], optional: readonly string[] = []): Record<string, unknown> {
  if (typeof body !== 'object' || body === null || Array.isArray(body)) {
    return invalid();
  }
  const proto = Object.getPrototypeOf(body) as unknown;
  const keys = Object.keys(body);
  if ((proto !== Object.prototype && proto !== null) || !required.every((key) => keys.includes(key)) || !keys.every((key) => required.includes(key) || optional.includes(key))) {
    return invalid();
  }
  return body as Record<string, unknown>;
}

export function parseRecheckBody(body: unknown): RecheckBody {
  return { reason: parseReason(exact(body, ['reason']).reason) };
}

export function parseResendBody(body: unknown): ResendBody {
  const parsed = exact(body, ['reason', 'as_consumer']);
  if (typeof parsed.as_consumer !== 'boolean') {
    return invalid();
  }
  return { reason: parseReason(parsed.reason), asConsumer: parsed.as_consumer };
}

export function isRealDay(value: string): boolean {
  const ms = Date.parse(`${value}T00:00:00Z`);
  return DAY.test(value) && Number.isFinite(ms) && new Date(ms).toISOString().startsWith(value);
}

export function parseRecordBody(body: unknown): RecordBody {
  const parsed = exact(body, ['reason', 'kind', 'invoice_series', 'invoice_number', 'invoice_date'], ['note']);
  const { kind, invoice_series: series, invoice_number: number, invoice_date: date, note } = parsed;
  if (typeof kind !== 'string' || !Object.hasOwn(KINDS, kind) || typeof series !== 'string' || !SERIES.test(series) || typeof number !== 'string' || !NUMBER.test(number) || ZEROS.test(number) || typeof date !== 'string' || !isRealDay(date)) {
    return invalid();
  }
  let text: string | null = null;
  if (note !== undefined && note !== null) {
    const value = typeof note === 'string' ? note.normalize('NFC').replace(/\s+/gu, ' ').trim() : invalid();
    if (value === '' || [...value].length > NOTE_MAX || CONTROL.test(value)) {
      return invalid();
    }
    text = value;
  }
  return { reason: parseReason(parsed.reason), sourceKind: KINDS[kind] as EinvoiceSourceKind, invoiceSeries: series, invoiceNumber: number, invoiceDate: date, note: text };
}
