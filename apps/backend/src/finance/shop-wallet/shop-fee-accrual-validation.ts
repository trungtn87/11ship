import { BadRequestException } from '@nestjs/common';
import { decodeCursor, TOPUP_LIST_DEFAULT_LIMIT, TOPUP_LIST_MAX_LIMIT } from '../wallet-topup/topup-request-validation';

export interface FeeAccrualListQuery {
  readonly limit: number;
  readonly after: { readonly createdAtMs: number; readonly accrualId: string } | undefined;
}

function reject(): never {
  throw new BadRequestException();
}

function textOf(source: Record<string, unknown>, key: string): string | undefined {
  const value = source[key];
  if (value === undefined) {
    return undefined;
  }
  return typeof value === 'string' ? value : reject();
}

export function parseFeeAccrualListQuery(query: unknown): FeeAccrualListQuery {
  if (query === undefined) {
    return { limit: TOPUP_LIST_DEFAULT_LIMIT, after: undefined };
  }
  if (typeof query !== 'object' || query === null || Array.isArray(query)) {
    return reject();
  }
  const source = query as Record<string, unknown>;
  if (!Object.keys(source).every((key) => key === 'limit' || key === 'cursor')) {
    return reject();
  }
  const limitText = textOf(source, 'limit');
  if (limitText !== undefined && (!/^[0-9]{1,3}$/.test(limitText) || Number(limitText) < 1 || Number(limitText) > TOPUP_LIST_MAX_LIMIT)) {
    return reject();
  }
  const cursor = textOf(source, 'cursor');
  const decoded = cursor === undefined ? undefined : decodeCursor(cursor);
  return { limit: limitText === undefined ? TOPUP_LIST_DEFAULT_LIMIT : Number(limitText), after: decoded === undefined ? undefined : { createdAtMs: decoded.createdAtMs, accrualId: decoded.requestId } };
}
