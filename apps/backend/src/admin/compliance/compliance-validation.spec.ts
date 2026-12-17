import { describe, expect, it } from '@jest/globals';
import { AppError } from '../../platform/common/app-errors';
import { applyChange, parseChange, planning, Snapshot } from './compliance-validation';

const initial: Snapshot = { version: 0, status: 'PLANNED', profile: {}, completed: [], effective_at: null };
const update = (profile: unknown, status = 'PLANNED') => parseChange({ expected_version: 0, status, profile });

describe('company registration', () => {
  it('preserves unknowns, zero and exact VND amounts separately', () => {
    const amount = '9123456789123456789';
    const next = applyChange(initial, update({ charter_capital: amount, employees: '', paid_capital: '0' }), '2027-04-15');
    expect(next.profile).toEqual({ charter_capital: amount, paid_capital: '0' });
    expect(initial.profile).toEqual({});
    expect(planning(next.status)).toBe(true);
    expect(planning('REGISTRATION_SUBMITTED')).toBe(true);
  });

  it('rejects invalid fields', () => {
    for (const profile of [{ employees: -1 }, { employees: '-1' }, { tax_id: '123' }, { charter_capital: '1.5' },
    { signature_expires: '2027-02-29' }, { password: 'x' }, { owner: {} }, { constructor: 'x' }]) {
      expect(() => update(profile)).toThrow(AppError);
    }
  });

  it('requires a real registration date, never inferred from the checklist', () => {
    const marked = applyChange(initial, parseChange({ item: 'certificate', done: true, expected_version: 0 }), '2027-01-01');
    expect(marked.status).toBe('PLANNED');
    expect(marked.profile).toEqual({});
    expect(() => applyChange(initial, update({}, 'ACTIVE'), '2027-01-01')).toThrow(AppError);
    expect(() => applyChange(initial, update({ registered_on: '2027-01-01' }), '2027-01-01')).toThrow(AppError);
    expect(() => applyChange(initial, parseChange({ item: 'tax', done: true, expected_version: 0 }), '2027-01-01')).toThrow(AppError);
    expect(() => parseChange({ item: 'toString', done: true, expected_version: 0 })).toThrow(AppError);
  });

  it('uses the local registration day boundary for every day in 2027', () => {
    for (let day = 1; day <= 365; day++) {
      const iso = (d: number) => new Date(Date.UTC(2027, 0, d)).toISOString().slice(0, 10);
      const change = update({ registered_on: iso(day) }, 'REGISTERED');
      expect(() => applyChange(initial, change, iso(day - 1))).toThrow(AppError);
      expect(planning(applyChange(initial, change, iso(day)).status)).toBe(false);
    }
  });
});
