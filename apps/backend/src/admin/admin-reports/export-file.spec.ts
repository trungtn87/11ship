import { describe, expect, it } from '@jest/globals';
import { Period } from '../admin-m12/vietnam-time';
import { renderExport } from './export-file';
import { Report } from './report-builder';

const period: Period = { range: 'custom', fromMs: 0, toMs: 1, fromDay: '2026-11-01', toDay: '2026-11-30' };

const report = (extra: boolean): Report => ({
  kind: 'shops',
  title: 'Báo cáo theo quán: Quán A',
  basisLabel: 'Theo ngày tạo đơn',
  summary: [{ key: 'orders', label: 'Số đơn trong kỳ', value: 2, format: 'count' }],
  columns: [{ key: 'code', label: 'Mã đơn', format: 'text' }],
  rows: [{ cells: ['ORD-1'] }],
  truncated: false,
  notes: [],
  ...(extra ? { accountLabel: 'Quán Quán A (3f0c1b52)', extra: { title: 'Đối soát công nợ', columns: [{ key: 'month', label: 'Tháng phí', format: 'text' as const }], rows: [{ cells: ['2026-11'] }] } } : {}),
});

describe('renderExport with an account report', () => {
  it('CSV adds the account line and the second table only for an account report', () => {
    const plain = renderExport('csv', report(false), period, 'created', '2026-12-19 10:00:00').toString('utf8');
    expect(plain).not.toContain('Tài khoản');
    expect(plain).not.toContain('Đối soát công nợ');
    const account = renderExport('csv', report(true), period, 'created', '2026-12-19 10:00:00').toString('utf8');
    expect(account).toContain('Tài khoản,Quán Quán A (3f0c1b52)');
    expect(account).toContain('Đối soát công nợ');
    expect(account).toContain('Tháng phí');
    expect(account).toContain('2026-11');
    expect(plain).toMatch(/^Số dòng,1$/m);
    expect(account).toMatch(/^Số dòng,2$/m);
    expect(account.indexOf('ORD-1')).toBeLessThan(account.indexOf('Đối soát công nợ'));
  });

  it('Excel keeps three sheets for the aggregate report and adds one for an account report', () => {
    const sheetCount = (buffer: Buffer): number => (buffer.toString('latin1').match(/xl\/worksheets\/sheet\d+\.xml/g) ?? []).length / 2;
    expect(sheetCount(renderExport('xlsx', report(false), period, 'created', 'x'))).toBe(3);
    expect(sheetCount(renderExport('xlsx', report(true), period, 'created', 'x'))).toBe(4);
  });
});
