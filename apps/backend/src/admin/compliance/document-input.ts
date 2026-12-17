import { isCanonicalUuid } from '../../platform/shared/identifiers';
import { dateValue, invalid, line } from './calendar-task';
import { FINANCE, HR } from './compliance-validation';
import { checkText, parseFile } from './document-file';

export const READ_FILES = 'compliance.documents.read';
export const WRITE_FILES = 'compliance.documents.write';
export const CATEGORIES: Record<string, string[]> = {
  GENERAL: [], PAYROLL: [HR, FINANCE], HR: [HR], TAX: [FINANCE],
  INCOMING: [], OUTGOING: [], RECEIPT: [], PAYMENT: [FINANCE],
};

export function documentRef(id: unknown, version: unknown) {
  if (!isCanonicalUuid(id) || typeof version !== 'number' || !Number.isInteger(version) || version < 1 || version >= 2147483647) return invalid();
  return { id, version };
}

function money(value: unknown) {
  if (typeof value !== 'string' || !/^(0|[1-9]\d{0,17})$/.test(value)) return invalid();
  return value;
}

export function settlement(due: string, paid: string) {
  if (BigInt(paid) > BigInt(due) || due === '0') return invalid();
  return paid === '0' ? 'DUE' : paid === due ? 'PAID' : 'PARTIAL';
}

export async function parseDocument(raw: unknown) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return invalid();
  const body = raw as Record<string, unknown>;
  const kind = body.kind;
  const text = (key: string, required = false, limit = 160) => {
    const value = line(body[key] ?? '', limit, required);
    checkText(value);
    return value;
  };
  if (kind === 'decision') {
    const decision = text('decision', true);
    if (!['APPROVED', 'REJECTED', 'SUPPLEMENT'].includes(decision)) return invalid();
    const reason = text('reason', decision !== 'APPROVED', 300);
    return { kind, ...documentRef(body.id, body.version), decision, reason } as const;
  }
  if (kind !== 'upload') return invalid();
  const ref = body.version === 0 && !body.id ? { id: '', version: 0 } : documentRef(body.id, body.version);
  const category = text('category', true);
  if (!Object.hasOwn(CATEGORIES, category)) return invalid();
  const assigned = text('assigned');
  if (assigned && !isCanonicalUuid(assigned)) return invalid();
  const task = text('task', false, 100);
  const revision = body.revision;
  if (task && (typeof revision !== 'number' || !Number.isInteger(revision) || revision < 1)) return invalid();
  const official = ['INCOMING', 'OUTGOING', 'RECEIPT', 'PAYMENT'].includes(category);
  const issued = body.issued || official ? dateValue(body.issued) : '';
  const expires = body.expires ? dateValue(body.expires) : '';
  if (expires && expires < issued) return invalid();
  const sensitivity = text('sensitivity') || 'GENERAL';
  if (!['GENERAL', 'HR', 'TAX', 'PAYROLL'].includes(sensitivity)) return invalid();
  const metadata = {
    title: text('title', true), issuer: text('issuer', official), reference: text('reference', official, 100),
    issued, expires, tags: text('tags'), sensitivity, note: text('note', false, 300),
  };
  const payment = category === 'PAYMENT' ? { due: money(body.due), paid: money(body.paid) } : null;
  if (payment) settlement(payment.due, payment.paid);
  const { bytes, sha256, filename, mime } = await parseFile(body);
  return { kind, ...ref, category, task, revision: task ? Number(revision) : null, assigned, payment, sha256,
    metadata: { ...metadata, filename, mime }, bytes } as const;
}

export type DocumentCommand = Awaited<ReturnType<typeof parseDocument>>;
export type Upload = Extract<DocumentCommand, { kind: 'upload' }>;
