import { createHash } from 'node:crypto';

export interface SepayTransferEvent {
  readonly webhookEventId: number | null;
  readonly sepayTransactionUuid: string | null;
  readonly gateway: string;
  readonly transactionAtIso: string;
  readonly transactionDateText: string;
  readonly accountNumber: string;
  readonly code: string | null;
  readonly content: string;
  readonly transferType: 'in' | 'out';
  readonly transferAmountVnd: number;
  readonly referenceCode: string;
}

const DATE_PATTERN = /^([0-9]{4})-([0-9]{2})-([0-9]{2}) ([0-9]{2}):([0-9]{2}):([0-9]{2})$/;
const ISO_VN_PATTERN = /^([0-9]{4}-[0-9]{2}-[0-9]{2})[T ]([0-9]{2}:[0-9]{2}:[0-9]{2})\+07:00$/;
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const PRINTABLE_PATTERN = /^[^\p{Cc}]*$/u;
const EVIDENCE_MAX_LENGTH = 2000;
const UNKNOWN_TEXT = 'UNKNOWN';
const UNREADABLE_AMOUNT_VND = 1;
const VN_OFFSET_MS = 7 * 3_600_000;

export interface UnreadableSepayTransaction {
  readonly sepayId: string | null;
  readonly identity: SepayTransferEvent;
  readonly evidence: SepayTransferEvent;
}

function isText(value: unknown, min: number, max: number): value is string {
  return typeof value === 'string' && value.length >= min && value.length <= max;
}

function hasNul(values: readonly unknown[]): boolean {
  return values.some((value) => typeof value === 'string' && value.includes('\u0000'));
}

function canonicalize(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(canonicalize);
  }
  if (typeof value === 'object' && value !== null) {
    const source = value as Record<string, unknown>;
    return Object.fromEntries(
      Object.keys(source)
        .sort()
        .map((key) => [key, canonicalize(source[key])]),
    );
  }
  return value;
}

function canonicalJson(item: unknown, omitKey: string): string {
  return JSON.stringify(canonicalize(item), (key, value: unknown) => (key === omitKey ? undefined : value)) ?? 'null';
}

export function parseSepayEvent(body: unknown): SepayTransferEvent | undefined {
  if (typeof body !== 'object' || body === null || Array.isArray(body)) {
    return undefined;
  }
  const raw = body as Record<string, unknown>;
  const id = raw.id;
  const amount = raw.transferAmount;
  const date = raw.transactionDate;
  const code = raw.code;
  if (typeof id !== 'number' || !Number.isSafeInteger(id) || id < 1) return undefined;
  if (!isText(raw.gateway, 1, 64) || !isText(raw.accountNumber, 1, 40) || !isText(raw.content, 0, 2000)) return undefined;
  if (!isText(raw.referenceCode, 0, 128)) return undefined;
  if (code !== null && !isText(code, 0, 64)) return undefined;
  if (raw.transferType !== 'in' && raw.transferType !== 'out') return undefined;
  if (typeof amount !== 'number' || !Number.isSafeInteger(amount) || amount < 1) return undefined;
  if (hasNul([raw.gateway, raw.accountNumber, raw.content, raw.referenceCode, code])) return undefined;
  if (!isText(date, 19, 19)) return undefined;
  const parts = DATE_PATTERN.exec(date);
  if (parts === null) return undefined;
  const transactionAtIso = `${parts[1]}-${parts[2]}-${parts[3]}T${parts[4]}:${parts[5]}:${parts[6]}+07:00`;
  if (readableWallClock(transactionAtIso) === undefined) return undefined;
  return {
    webhookEventId: id,
    sepayTransactionUuid: null,
    gateway: raw.gateway as string,
    transactionAtIso,
    transactionDateText: date,
    accountNumber: raw.accountNumber as string,
    code,
    content: raw.content as string,
    transferType: raw.transferType,
    transferAmountVnd: amount,
    referenceCode: raw.referenceCode as string,
  };
}

function printable(value: unknown, max: number): string | undefined {
  return isText(value, 1, max) && PRINTABLE_PATTERN.test(value) ? value : undefined;
}

function fingerprintUuid(text: string): string {
  const hex = createHash('sha256').update(text, 'utf8').digest('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20, 32)}`;
}

function vnWallClock(epochMs: number): string {
  return new Date(epochMs + VN_OFFSET_MS).toISOString().slice(0, 19);
}

function readableWallClock(value: unknown): string | undefined {
  const parts = typeof value === 'string' ? ISO_VN_PATTERN.exec(value) : null;
  if (parts === null) return undefined;
  const wallClock = `${parts[1]}T${parts[2]}`;
  const epochMs = Date.parse(`${wallClock}+07:00`);
  return !Number.isNaN(epochMs) && vnWallClock(epochMs) === wallClock && !wallClock.startsWith('0000') ? wallClock : undefined;
}

export function unreadableSepayTransaction(item: unknown, nowMs: number): UnreadableSepayTransaction {
  const raw = typeof item === 'object' && item !== null && !Array.isArray(item) ? (item as Record<string, unknown>) : {};
  const text = canonicalJson(item, 'accumulated');
  const sepayId = typeof raw.id === 'string' && UUID_PATTERN.test(raw.id) ? raw.id.toLowerCase() : null;
  const amount = Number(raw.amount_in);
  const wallClock = readableWallClock(raw.transaction_date) ?? vnWallClock(nowMs);
  const evidence: SepayTransferEvent = {
    webhookEventId: null,
    sepayTransactionUuid: sepayId ?? fingerprintUuid(text),
    gateway: printable(raw.bank_brand_name, 64) ?? UNKNOWN_TEXT,
    transactionAtIso: `${wallClock}+07:00`,
    transactionDateText: wallClock.replace('T', ' '),
    accountNumber: printable(raw.account_number, 40) ?? UNKNOWN_TEXT,
    code: null,
    content: text.slice(0, EVIDENCE_MAX_LENGTH),
    transferType: raw.transfer_type === 'out' ? 'out' : 'in',
    transferAmountVnd: Number.isSafeInteger(amount) && amount >= 1 ? amount : UNREADABLE_AMOUNT_VND,
    referenceCode: '',
  };
  return { sepayId, evidence, identity: { ...evidence, referenceCode: printable(raw.reference_number, 128) ?? '' } };
}

export function parseSepayApiTransaction(item: unknown): SepayTransferEvent | undefined {
  if (typeof item !== 'object' || item === null || Array.isArray(item)) {
    return undefined;
  }
  const raw = item as Record<string, unknown>;
  const uuid = raw.id;
  const amount = raw.amount_in;
  const when = raw.transaction_date;
  const code = raw.code;
  const reference = raw.reference_number;
  if (typeof uuid !== 'string' || !UUID_PATTERN.test(uuid)) return undefined;
  if (typeof amount !== 'number' || !Number.isSafeInteger(amount) || amount < 1) return undefined;
  if (!isText(when, 25, 25)) return undefined;
  const wallClock = readableWallClock(when);
  if (wallClock === undefined) return undefined;
  if (hasNul([raw.account_number, raw.transaction_content, raw.bank_brand_name, code, reference])) return undefined;
  if (!isText(raw.account_number, 1, 40) || !isText(raw.transaction_content, 0, 2000) || !isText(raw.bank_brand_name, 1, 64)) return undefined;
  if (raw.transfer_type !== 'in') return undefined;
  if (code !== null && code !== undefined && !isText(code, 0, 64)) return undefined;
  if (reference !== null && reference !== undefined && !isText(reference, 0, 128)) return undefined;
  return {
    webhookEventId: null,
    sepayTransactionUuid: uuid.toLowerCase(),
    gateway: raw.bank_brand_name as string,
    transactionAtIso: `${wallClock}+07:00`,
    transactionDateText: wallClock.replace('T', ' '),
    accountNumber: raw.account_number as string,
    code: typeof code === 'string' ? code : null,
    content: raw.transaction_content as string,
    transferType: 'in',
    transferAmountVnd: amount,
    referenceCode: typeof reference === 'string' ? reference : '',
  };
}
