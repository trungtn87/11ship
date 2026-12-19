import { AppError } from '../../platform/common/app-errors';
import { isCanonicalUuid } from '../../platform/shared/identifiers';
import { MENU_MODERATION_REASON_MAX_LENGTH, MENU_TERM_KINDS, MENU_TERM_MAX_LENGTH, MenuTermKind } from '../../merchants/menu/menu-constants';
import { foldTerm } from '../../merchants/menu/menu-moderation-policy';

export interface PendingListQuery {
  readonly limit: number;
  readonly offset: number;
}

export interface DecisionBody {
  readonly expectedVersion: number;
  readonly reason: string | null;
}

export interface TermBody {
  readonly kind: MenuTermKind;
  readonly term: string;
  readonly folded: string;
}

function invalid(): never {
  throw new AppError('ADMIN_INPUT_INVALID');
}

function plainObject(value: unknown): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    invalid();
  }
  const proto = Object.getPrototypeOf(value) as unknown;
  if (proto !== Object.prototype && proto !== null) {
    invalid();
  }
  return value as Record<string, unknown>;
}

function onlyKeys(source: Record<string, unknown>, required: readonly string[], optional: readonly string[]): void {
  if (required.some((key) => !Object.hasOwn(source, key)) || Object.keys(source).some((key) => !required.includes(key) && !optional.includes(key))) {
    invalid();
  }
}

function singleLine(value: unknown, max: number): string {
  if (typeof value !== 'string') {
    invalid();
  }
  const text = value.normalize('NFC').replace(/\s+/gu, ' ').trim();
  if (text === '' || [...text].length > max || /[\p{Cc}\p{Cf}]/u.test(text)) {
    invalid();
  }
  return text;
}

export function parseId(value: unknown): string {
  if (!isCanonicalUuid(value)) {
    invalid();
  }
  return value;
}

function integerParam(raw: unknown, fallback: number, min: number, max: number): number {
  if (raw === undefined) {
    return fallback;
  }
  if (typeof raw !== 'string' || !/^(0|[1-9][0-9]{0,6})$/.test(raw) || Number(raw) < min || Number(raw) > max) {
    invalid();
  }
  return Number(raw);
}

export function parsePendingListQuery(query: unknown): PendingListQuery {
  const source = plainObject(query);
  onlyKeys(source, [], ['limit', 'offset']);
  return { limit: integerParam(source.limit, 20, 1, 50), offset: integerParam(source.offset, 0, 0, 100000) };
}

export function parseDecisionBody(body: unknown, reasonRequired: boolean): DecisionBody {
  const source = plainObject(body);
  onlyKeys(source, ['expected_version'], reasonRequired ? ['reason'] : []);
  const version = source.expected_version;
  if (typeof version !== 'number' || !Number.isSafeInteger(version) || version < 1) {
    invalid();
  }
  if (reasonRequired && !Object.hasOwn(source, 'reason')) {
    invalid();
  }
  return { expectedVersion: version, reason: reasonRequired ? singleLine(source.reason, MENU_MODERATION_REASON_MAX_LENGTH) : null };
}

export function parseTermBody(body: unknown): TermBody {
  const source = plainObject(body);
  onlyKeys(source, ['kind', 'term'], []);
  if (typeof source.kind !== 'string' || !(MENU_TERM_KINDS as readonly string[]).includes(source.kind)) {
    invalid();
  }
  const term = singleLine(source.term, MENU_TERM_MAX_LENGTH);
  const folded = foldTerm(term);
  if (folded === '') {
    invalid();
  }
  return { kind: source.kind as MenuTermKind, term, folded };
}
