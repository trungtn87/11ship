import { Period } from '../admin-m12/vietnam-time';
import { Cell, Sheet, buildCsv, buildXlsx } from './report-format';
import { Report } from './report-builder';

function info(report: Report, period: Period, basis: string, madeAt: string, rowCount: number): Cell[][] {
  return [
    ['Báo cáo', report.title],
    ...(report.accountLabel === undefined ? [] : [['Tài khoản', report.accountLabel] as Cell[]]),
    ['Kỳ (giờ Việt Nam)', period.fromDay === period.toDay ? period.fromDay : `${period.fromDay} đến ${period.toDay}`],
    ['Mốc thời gian', report.basisLabel],
    ['Bộ lọc', `range=${period.range}; basis=${basis}`],
    ['Xuất lúc (giờ Việt Nam)', madeAt],
    ['Số dòng', rowCount],
    ...report.notes.map((note): Cell[] => ['Ghi chú', note]),
  ];
}

const summaryRows = (report: Report): Cell[][] => [['Chỉ số', 'Giá trị', 'Ghi chú'], ...report.summary.map((item): Cell[] => [item.label, item.value, item.note ?? (item.value === null ? 'Không có số liệu' : null)])];
const tableRows = (report: Report): Cell[][] => [report.columns.map((column): Cell => column.label), ...report.rows.map((row): Cell[] => [...row.cells])];

const extraRows = (report: Report): Cell[][] => (report.extra === undefined ? [] : [report.extra.columns.map((column): Cell => column.label), ...report.extra.rows.map((row): Cell[] => [...row.cells])]);

export function renderExport(format: 'csv' | 'xlsx', report: Report, period: Period, basis: string, madeAt: string): Buffer {
  const table = tableRows(report);
  const meta = info(report, period, basis, madeAt, report.rows.length + (report.extra?.rows.length ?? 0));
  if (format === 'csv') {
    return buildCsv([...meta, [], ['Tổng hợp'], ...summaryRows(report), [], ['Chi tiết'], ...table, ...(report.extra === undefined ? [] : [[], [report.extra.title], ...extraRows(report)])]);
  }
  const sheets: Sheet[] = [
    { name: 'Chi tiết', rows: table },
    { name: 'Tổng hợp', rows: summaryRows(report) },
    ...(report.extra === undefined ? [] : [{ name: 'Bảng đối soát', rows: [[report.extra.title], ...extraRows(report)] }]),
    { name: 'Thông tin', rows: meta },
  ];
  return buildXlsx(sheets);
}
