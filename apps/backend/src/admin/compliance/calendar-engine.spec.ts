import { describe, expect, it } from '@jest/globals';
import { CATALOG } from './calendar-catalog';
import { applicability, dates, milestone, official, schedule, shift, todayInVietnam } from './calendar-engine';
import { command, initial, transition } from './calendar-task';
import { Snapshot } from './compliance-validation';
import { activeMilestone } from './calendar-repository';

const rule = (code: string) => CATALOG.find((item) => item.code === code)!;
const company = (day: string, profile: Record<string, string> = {}): Snapshot => ({
  version: 1, profile: { registered_on: day, ...profile }, status: 'ACTIVE', completed: [], effective_at: null,
});
const vat = rule('vat_quarter');
const capital = rule('capital');
const labor = rule('labor');

describe('company calendar', () => {
  it('refuses planning, incomplete registration and unchecked assumptions', () => {
    const model = company('2027-04-15');
    expect(official(model)).toBe(false);
    expect(official({ ...model, status: 'PLANNED' })).toBe(false);
    expect(schedule(vat, { ...model, status: 'PLANNED' }, 2027)).toEqual([]);
    expect(applicability(capital, model)).toBe('NEEDS_VERIFICATION');
    expect(applicability(labor, model)).toBe('NEEDS_VERIFICATION');
    expect(applicability(labor, { ...model, status: 'SUSPENDED' })).toBe('NEEDS_VERIFICATION');
    expect(applicability(rule('manager'), company('2027-04-15', { pays_wages: 'NO' }))).toBe('APPLICABLE');
    expect(applicability(rule('pit_final'), company('2027-04-15', { pays_wages: 'YES' }))).toBe('APPLICABLE');
    expect(applicability(labor, company('2027-04-15', { employs_workers: 'NO' }))).toBe('NOT_APPLICABLE');
    expect(applicability(labor, company('2027-04-15', { employs_workers: 'YES' }))).toBe('APPLICABLE');
  });

  it('never schedules an earlier period for any registration day of 2027', () => {
    for (let n = 0; n < 365; n++) {
      const day = shift('2027-01-01', n);
      const model = company(day);
      const periods = schedule(vat, model, 2027);
      expect(periods).toHaveLength(5 - Math.ceil(Number(day.slice(5, 7)) / 3));
      expect(schedule(capital, model, 2027)[0].dates.original).toBe(shift(day, 90));
      expect(schedule(labor, model, 2027).every((r) => r.dates.original >= day)).toBe(true);
    }
    expect(schedule(labor, company('2027-12-15'), 2027)).toEqual([]);
    expect(schedule(vat, company('2027-04-15'), 2027)[0].dates.original).toBe('2027-07-31');
  });

  it('distinguishes fixed limits, working days, extensions and short periods', () => {
    expect(todayInVietnam(Date.parse('2027-12-31T17:00:00Z'))).toBe('2028-01-01');
    const model = company('2027-12-15', { first_period_end: '2028-12-31' });
    expect(schedule(rule('statements'), model, 2027)).toHaveLength(0);
    expect(schedule(rule('cit'), model, 2027)[0].dates.original).toBe('2028-03-31');
    expect(dates('2027-12-31', rule('statements')).original).toBe('2028-03-30');
    expect(schedule(rule('accident'), company('2027-01-01'), 2027).map((p) => p.dates.original)).toEqual(['2027-07-04', '2028-01-09']);
    expect(dates('2027-12-31', labor).original).toBe('2027-12-04');
    expect(dates('2027-12-31', { ...labor, formula: { kind: 'BY', day: 5, month: 0 } }).original).toBe('2027-12-05');
    expect(dates('2027-12-31', { ...labor, roll: true, holidays: ['2027-12-06'] }).adjusted).toBe('2027-12-07');
    expect(dates('2027-12-31', { ...labor, formula: { kind: 'WORKDAYS', offset: 1 }, holidays: ['2028-01-03'] }).original).toBe('2028-01-04');
    expect(dates('2027-12-31', { ...labor, extensions: [{ original: '2027-12-04', adjusted: '2027-12-09', document: 'test' }], lead: 1 }))
      .toEqual({ original: '2027-12-04', adjusted: '2027-12-09', internal: '2027-12-08', document: 'test' });
  });

  it('keeps a single active milestone, stops when closed and rejects invalid input', () => {
    const task = initial(capital, 'once', '2027-04-15', 1);
    expect([31, 30, 14, 7, 5, 3, 1, 0, -3].map((n) => milestone(n, capital.reminders))).toEqual([undefined, 30, 14, 7, 7, 3, 1, 0, -1]);
    expect(activeMilestone({ ...task, state: 'DONE' }, task.dates.internal, [capital])).toBeUndefined();
    expect(() => command({ kind: 'configure', code: 'capital', version: 1, reminders: [3, 3], lead: 0, assignee: 'A' })).toThrow();
    expect(new Set(CATALOG.map((r) => r.code)).size).toBe(CATALOG.length);
    expect(CATALOG.every((r) => r.type === 'INTERNAL' || r.sources.every((s) => s.article && s.url.startsWith('https://')) && r.sources.length > 0)).toBe(true);
    expect(CATALOG.filter((r) => r.verified && r.type !== 'INTERNAL').map((r) => r.code)).toEqual(['capital']);
  });

  it('requires acceptance, proof, checklist and full payment separately', () => {
    const task = initial(rule('cit_advance'), '2027-06', '2027-06-30', 1);
    const change = command({ ...task, state: 'DONE', kind: 'transition', version: 1, code: task.rule.code, checked: [0, 1, 2], payment: 'PAID', proof: 'A', receipt: 'B' });
    if (change.kind !== 'transition') throw new Error('transition expected');
    const apply = (state: string, patch = {}) => transition({ ...task, state }, { ...change, ...patch }, '2027-07-01', 'user');
    expect(() => apply('REJECTED')).toThrow();
    expect(() => apply('ACCEPTED', { proof: '' })).toThrow();
    expect(() => apply('ACCEPTED', { payment: 'PARTIAL' })).toThrow();
    expect(() => apply('ACCEPTED', { receipt: '' })).toThrow();
    expect(() => apply('ACCEPTED', { checked: [] })).toThrow();
    expect(apply('ACCEPTED').completed).toBe('2027-07-01');
  });
});
