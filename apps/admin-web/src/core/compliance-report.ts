import { record } from './api.js';

export interface ReportDates {
  from: string;
  to: string;
}

export interface Indicator {
  key: string;
  label: string;
  note: string;
  unit: string;
  value: string | null;
  check: boolean;
}

export interface ManagementReport extends ReportDates {
  generated_at: string;
  can_export: boolean;
  fingerprint: string;
  sections: { title: string; rows: Indicator[] }[];
}

export type ReportFormat = 'csv' | 'xlsx';

export function parseReport(data: Record<string, unknown>) {
  const date = (value: unknown) => typeof value === 'string' && /^\d{4}-\d\d-\d\d$/.test(value);
  if (!date(data.from) || !date(data.to) || typeof data.generated_at !== 'string' || !Number.isFinite(Date.parse(data.generated_at)) ||
      typeof data.fingerprint !== 'string' || !/^[0-9a-f]{64}$/.test(data.fingerprint) ||
      typeof data.can_export !== 'boolean' || !Array.isArray(data.sections) || !data.sections.length) return undefined;
  for (const item of data.sections) {
    const section = record(item);
    if (typeof section?.title !== 'string' || !Array.isArray(section.rows)) return undefined;
    for (const value of section.rows) {
      const row = record(value);
      if (!row || typeof row.label !== 'string' || typeof row.key !== 'string' || typeof row.note !== 'string' ||
          typeof row.check !== 'boolean' || typeof row.unit !== 'string' ||
          (row.value !== null && (typeof row.value !== 'string' || !/^-?\d+$/.test(row.value)))) return undefined;
    }
  }
  return data as unknown as ManagementReport;
}

export function preset(period: string, today: string): ReportDates {
  const year = Number(today.slice(0, 4));
  const month = Number(today.slice(5, 7)) - 1;
  const start = period === 'year' ? 0 : period === 'quarter' ? Math.floor(month / 3) * 3 : month;
  const date = (index: number, day: number) => new Date(Date.UTC(year, index, day)).toISOString().slice(0, 10);
  if (period === 'previous') return { from: date(month - 1, 1), to: date(month, 0) };
  if (period === 'lastYear') return { from: date(-12, 1), to: date(0, 0) };
  return { from: date(start, 1), to: today };
}

export function displayValue(row: Indicator) {
  if (row.value === null) return 'Cần đối chiếu';
  return BigInt(row.value).toLocaleString('vi-VN') + (row.unit === 'VND' ? ' ₫' : ' ' + row.unit);
}
