import { describe, expect, it } from '@jest/globals';
import { BadRequestException } from '@nestjs/common';
import { encodeCursor, TOPUP_LIST_DEFAULT_LIMIT, TOPUP_LIST_MAX_LIMIT } from '../wallet-topup/topup-request-validation';
import { parseFeeAccrualListQuery } from './shop-fee-accrual-validation';

const ID = '0f8fad5b-d9cb-469f-a165-70867728950e';

describe('fee accrual list query', () => {
  it('defaults to the first page', () => {
    expect(parseFeeAccrualListQuery(undefined)).toEqual({ limit: TOPUP_LIST_DEFAULT_LIMIT, after: undefined });
    expect(parseFeeAccrualListQuery({})).toEqual({ limit: TOPUP_LIST_DEFAULT_LIMIT, after: undefined });
  });

  it('reads a limit and a cursor made by the server', () => {
    expect(parseFeeAccrualListQuery({ limit: '5', cursor: encodeCursor(1_800_000_000_000, ID) })).toEqual({ limit: 5, after: { createdAtMs: 1_800_000_000_000, accrualId: ID } });
    expect(parseFeeAccrualListQuery({ limit: String(TOPUP_LIST_MAX_LIMIT) }).limit).toBe(TOPUP_LIST_MAX_LIMIT);
  });

  it('refuses unknown keys, bad limits, repeated values and forged cursors', () => {
    for (const bad of [{ shop_id: ID }, { limit: '0' }, { limit: String(TOPUP_LIST_MAX_LIMIT + 1) }, { limit: '1.5' }, { limit: ['1', '2'] }, { cursor: 'not a cursor' }, { cursor: Buffer.from('12.not-a-uuid').toString('base64url') }, [], 'x']) {
      expect(() => parseFeeAccrualListQuery(bad)).toThrow(BadRequestException);
    }
  });
});
