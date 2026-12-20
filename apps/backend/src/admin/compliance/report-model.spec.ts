import { describe, expect, it } from '@jest/globals';
import { exportFile, exportInput, periodInput, reportPeriod, snapshot } from './report-model';

describe('compliance report period and accounting boundaries', () => {
  const now = Date.parse('2028-12-31T17:01:00Z');
  it('includes the last day in Vietnam, permits a leap year and rejects future or ambiguous filters', () => {
    expect(reportPeriod(undefined, now)).toMatchObject({ from: '2029-01-01', to: '2029-01-01', until: now });
    expect(reportPeriod({ from: '2028-01-01', to: '2028-12-31' }, now)).toMatchObject({
      start: Date.parse('2027-12-31T17:00:00Z'), until: Date.parse('2028-12-31T17:00:00Z'),
    });
    for (const from of ['2027-12-31', '2028-02-30', '2029-01-01']) {
      expect(() => reportPeriod({ from, to: '2028-12-31' }, now)).toThrow();
    }
    expect(() => reportPeriod({ from: '2029-01-01', to: '2029-01-02' }, now)).toThrow();
    expect(() => periodInput({ from: ['2028-12-01'], to: '2028-12-31' })).toThrow();
    expect(() => exportInput({ format: 'pdf', fingerprint: '0'.repeat(64) })).toThrow();
  });

  it('keeps exact integers, flags missing evidence and refuses to export changed figures', () => {
    const numbers = new Proxy({ gmv: '99007199254740993', gross: '9007199254740993', debited: '2', commission_errors: '1' },
      { get: (obj, key) => Reflect.get(obj, key) ?? '0' });
    const report = snapshot('2028-01-01', '2028-12-31', numbers);
    const rows = report.sections.flatMap((group) => group.rows);
    expect(rows.find((r) => r.key === 'estimated')).toMatchObject({ value: '9007199254740991', check: true });
    expect(rows.find((r) => r.key === 'revenue')).toMatchObject({ value: null, check: true });
    const command = exportInput({ format: 'csv', from: report.from, to: report.to, fingerprint: report.fingerprint });
    const csv = exportFile(report, command, new Date(now).toISOString());
    expect(Buffer.from(csv, 'base64').toString()).toContain(numbers.gmv);
    expect(() => exportFile(report, { ...command, fingerprint: '0'.repeat(64) }, '')).toThrow();
  });
});
