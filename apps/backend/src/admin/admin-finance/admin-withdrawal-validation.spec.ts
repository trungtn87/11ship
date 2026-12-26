import { describe, expect, it } from '@jest/globals';
import { AppError } from '../../platform/common/app-errors';
import { parseCorrectionBody, parseMarkPaidBody, parseReconcileBody } from './admin-withdrawal-validation';

const ACCOUNT = '22222222-2222-4222-8222-222222222222';
const evidence = { actual_amount_vnd: 50000, bank_id: 'VCB', system_owned_account_id: ACCOUNT, canonical_transaction_id: '000AbC', paid_at: '2026-10-18T09:30:00.000Z' };

function refused(action: () => unknown): boolean {
  try {
    action();
    return false;
  } catch (error) {
    expect(error).toBeInstanceOf(AppError);
    expect((error as AppError).code).toBe('ADMIN_INPUT_INVALID');
    return true;
  }
}

describe('withdrawal PAID needs the administrator to confirm the destination (regression)', () => {
  it('mark-paid without destination_checked=true is refused, whatever the evidence says', () => {
    expect(refused(() => parseMarkPaidBody({ expected_version: 2, evidence }))).toBe(true);
    expect(refused(() => parseMarkPaidBody({ expected_version: 2, destination_checked: false, ...evidence }))).toBe(true);
  });

  it('mark-paid with destination_checked=true and the right evidence is accepted', () => {
    expect(parseMarkPaidBody({ expected_version: 2, destination_checked: true, ...evidence })).toMatchObject({ expectedVersion: 2, evidence: { actualAmountVnd: 50000, bankId: 'VCB' } });
  });

  it('reconcile CONFIRMED_PAID without destination_checked=true is refused, with or without evidence or an attached record', () => {
    expect(refused(() => parseReconcileBody({ expected_version: 3, outcome: 'CONFIRMED_PAID', reason_code: 'STATEMENT_CONFIRMED' }))).toBe(true);
    expect(refused(() => parseReconcileBody({ expected_version: 3, outcome: 'CONFIRMED_PAID', reason_code: 'STATEMENT_CONFIRMED', evidence }))).toBe(true);
  });

  it('reconcile CONFIRMED_PAID with destination_checked=true is accepted, with evidence or with an attached record', () => {
    expect(parseReconcileBody({ expected_version: 3, outcome: 'CONFIRMED_PAID', reason_code: 'STATEMENT_CONFIRMED', destination_checked: true, evidence })).toMatchObject({ outcome: 'CONFIRMED_PAID' });
    expect(parseReconcileBody({ expected_version: 3, outcome: 'CONFIRMED_PAID', reason_code: 'STATEMENT_CONFIRMED', destination_checked: true })).toMatchObject({ outcome: 'CONFIRMED_PAID', evidence: undefined });
  });

  it('destination_checked is not accepted on UNKNOWN', () => {
    expect(refused(() => parseReconcileBody({ expected_version: 3, outcome: 'UNKNOWN', reason_code: 'STILL_UNCLEAR', destination_checked: true }))).toBe(true);
  });
});

describe('parseCorrectionBody', () => {
  it('replacing evidence needs the new evidence and no returned flag', () => {
    expect(parseCorrectionBody({ expected_version: 3, mode: 'REPLACE_EVIDENCE', reason_code: 'WRONG_AMOUNT', evidence, destination_checked: true })).toMatchObject({ expectedVersion: 3, mode: 'REPLACE_EVIDENCE', reasonCode: 'WRONG_AMOUNT' });
    expect(refused(() => parseCorrectionBody({ expected_version: 3, mode: 'REPLACE_EVIDENCE', reason_code: 'WRONG_AMOUNT', destination_checked: true }))).toBe(true);
    expect(refused(() => parseCorrectionBody({ expected_version: 3, mode: 'REPLACE_EVIDENCE', reason_code: 'WRONG_AMOUNT', evidence }))).toBe(true);
    expect(refused(() => parseCorrectionBody({ expected_version: 3, mode: 'REPLACE_EVIDENCE', reason_code: 'WRONG_AMOUNT', evidence, destination_checked: false }))).toBe(true);
    expect(refused(() => parseCorrectionBody({ expected_version: 3, mode: 'REPLACE_EVIDENCE', reason_code: 'WRONG_AMOUNT', evidence, bank_confirmed_returned: true }))).toBe(true);
  });

  it('money returned needs the confirmation flag and no evidence', () => {
    expect(parseCorrectionBody({ expected_version: 3, mode: 'MONEY_RETURNED', reason_code: 'BANK_RETURNED', bank_confirmed_returned: true })).toMatchObject({ mode: 'MONEY_RETURNED', evidence: undefined });
    expect(refused(() => parseCorrectionBody({ expected_version: 3, mode: 'MONEY_RETURNED', reason_code: 'BANK_RETURNED' }))).toBe(true);
    expect(refused(() => parseCorrectionBody({ expected_version: 3, mode: 'MONEY_RETURNED', reason_code: 'BANK_RETURNED', bank_confirmed_returned: false }))).toBe(true);
    expect(refused(() => parseCorrectionBody({ expected_version: 3, mode: 'MONEY_RETURNED', reason_code: 'BANK_RETURNED', bank_confirmed_returned: true, evidence }))).toBe(true);
  });

  it('refuses an unknown mode, an unknown reason, a missing or bad version, and extra keys', () => {
    expect(refused(() => parseCorrectionBody({ expected_version: 3, mode: 'X', reason_code: 'OTHER' }))).toBe(true);
    expect(refused(() => parseCorrectionBody({ expected_version: 3, mode: 'MONEY_RETURNED', reason_code: 'NOPE', bank_confirmed_returned: true }))).toBe(true);
    expect(refused(() => parseCorrectionBody({ mode: 'MONEY_RETURNED', reason_code: 'OTHER', bank_confirmed_returned: true }))).toBe(true);
    expect(refused(() => parseCorrectionBody({ expected_version: 0, mode: 'MONEY_RETURNED', reason_code: 'OTHER', bank_confirmed_returned: true }))).toBe(true);
    expect(refused(() => parseCorrectionBody({ expected_version: 3, mode: 'MONEY_RETURNED', reason_code: 'OTHER', bank_confirmed_returned: true, extra: 1 }))).toBe(true);
    expect(refused(() => parseCorrectionBody(null))).toBe(true);
  });
});
