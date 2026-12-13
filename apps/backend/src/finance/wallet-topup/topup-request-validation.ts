import { BadRequestException } from '@nestjs/common';
import { exactObject } from '../../accounts/auth/auth-validation';
import { AppError } from '../../platform/common/app-errors';
import { isCanonicalUuid } from '../../platform/shared/identifiers';
import { TOPUP_REQUEST_STATES, TopupListCursor, TopupRequestState } from '../wallet/topup-request-repository';

function reject(): never {
  throw new BadRequestException();
}

export const TOPUP_LIST_DEFAULT_LIMIT = 20;
export const TOPUP_LIST_MAX_LIMIT = 50;

export function parseCreateTopupRequest(body: unknown): { readonly amountVnd: number } {
  const amount = exactObject(body, ['amount_vnd']).amount_vnd;
  if (typeof amount !== 'number' || !Number.isSafeInteger(amount) || amount < 1) {
    return reject();
  }
  return { amountVnd: amount };
}

export function parseReportTopupRequest(body: unknown): void {
  exactObject(body, []);
}

export function parseCancelTopupRequest(body: unknown): { readonly expectedVersion: number } {
  const version = exactObject(body, ['expected_version']).expected_version;
  if (typeof version !== 'number' || !Number.isSafeInteger(version) || version < 1) {
    return reject();
  }
  return { expectedVersion: version };
}

export function parseRequestIdParam(value: unknown): string {
  if (!isCanonicalUuid(value)) {
    throw new AppError('TOPUP_REQUEST_NOT_FOUND');
  }
  return value;
}

export interface TopupListQuery {
  readonly state: TopupRequestState | undefined;
  readonly limit: number;
  readonly after: TopupListCursor | undefined;
}

const CURSOR_PATTERN = /^([0-9]{1,16})\.([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/;

export function encodeCursor(createdAtMs: number, requestId: string): string {
  return Buffer.from(`${createdAtMs}.${requestId}`, 'utf8').toString('base64url');
}

export function decodeCursor(raw: string): TopupListCursor {
  if (!/^[A-Za-z0-9_-]{1,120}$/.test(raw)) {
    return reject();
  }
  const match = CURSOR_PATTERN.exec(Buffer.from(raw, 'base64url').toString('utf8'));
  const createdAtMs = match === null ? Number.NaN : Number(match[1]);
  if (match === null || !Number.isSafeInteger(createdAtMs) || !isCanonicalUuid(match[2])) {
    return reject();
  }
  return { createdAtMs, requestId: match[2] as string };
}

export function parseTopupListQuery(query: unknown): TopupListQuery {
  if (query === undefined) {
    return { state: undefined, limit: TOPUP_LIST_DEFAULT_LIMIT, after: undefined };
  }
  if (typeof query !== 'object' || query === null || Array.isArray(query)) {
    return reject();
  }
  const source = query as Record<string, unknown>;
  if (!Object.keys(source).every((key) => key === 'status' || key === 'limit' || key === 'cursor')) {
    return reject();
  }
  const text = (key: string): string | undefined => {
    const value = source[key];
    if (value === undefined) {
      return undefined;
    }
    return typeof value === 'string' ? value : reject();
  };
  const status = text('status');
  if (status !== undefined && !TOPUP_REQUEST_STATES.includes(status as TopupRequestState)) {
    return reject();
  }
  const limitText = text('limit');
  let limit = TOPUP_LIST_DEFAULT_LIMIT;
  if (limitText !== undefined) {
    if (!/^[0-9]{1,3}$/.test(limitText)) {
      return reject();
    }
    limit = Number(limitText);
    if (limit < 1 || limit > TOPUP_LIST_MAX_LIMIT) {
      return reject();
    }
  }
  const cursor = text('cursor');
  return { state: status as TopupRequestState | undefined, limit, after: cursor === undefined ? undefined : decodeCursor(cursor) };
}
