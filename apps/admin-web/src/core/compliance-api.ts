import { ManagementReport, parseReport, ReportDates, ReportFormat } from './compliance-report.js';
import { AccessEvent, CompanyFile, parseLibrary } from './documents.js';
import { parseCalendar } from './calendar.js';
import { CsrfPort, failureOf } from './accounts-api.js';
import { ApiClient, record } from './api.js';
import { CommandResult, commandResultOf } from './commands.js';

export const STATUS: Record<string, string> = {
  PLANNED: 'Đang chuẩn bị', REGISTRATION_SUBMITTED: 'Đã nộp đăng ký', REGISTERED: 'Đã đăng ký',
  ACTIVE: 'Đang hoạt động', SUSPENDED: 'Tạm ngừng', DISSOLVED: 'Đã giải thể',
};

interface Field {
  key: string;
  group: string;
  label: string;
  kind: string;
}

export interface Company {
  version: number;
  effective_at: string | null;
  status: string;
  profile: Record<string, string>;
  fields: Field[];
  planning: boolean;
  today: string;
  can_manage: boolean;
  can_report: boolean;
  checklist: { key: string; label: string; done: boolean; after: boolean }[];
}

export type Update = { expected_version: number } & (
  { status: string; profile: Record<string, string> } | { item: string; done: boolean }
);

export function parseCompany(data: Record<string, unknown>): Company | undefined {
  const profile = record(data.profile);
  if (!profile || typeof data.version !== 'number' || !Number.isSafeInteger(data.version) || data.version < 0 ||
    typeof data.today !== 'string' || typeof data.status !== 'string' || !Object.hasOwn(STATUS, data.status) ||
    typeof data.can_manage !== 'boolean' || typeof data.planning !== 'boolean' ||
    (data.effective_at !== null && typeof data.effective_at !== 'string') ||
    !Array.isArray(data.fields) || !Array.isArray(data.checklist)) return undefined;
  for (const value of data.fields) {
    const f = record(value);
    if (!f || typeof f.key !== 'string' || typeof f.group !== 'string' || typeof f.label !== 'string' ||
      typeof f.kind !== 'string' || typeof profile[f.key] !== 'string') return undefined;
  }
  for (const value of data.checklist) {
    const item = record(value);
    if (!item || typeof item.key !== 'string' || typeof item.label !== 'string' ||
      typeof item.done !== 'boolean' || typeof item.after !== 'boolean') return undefined;
  }
  return {
    version: data.version, today: data.today, status: data.status, effective_at: data.effective_at,
    can_report: data.can_report === true, can_manage: data.can_manage, planning: data.planning, profile: profile as Record<string, string>,
    fields: data.fields, checklist: data.checklist,
  };
}

const BASE = '/admin/compliance';
export class ComplianceApi extends ApiClient {
  report(period?: ReportDates) {
    const path = BASE + '/reports' + (period ? '?' + new URLSearchParams({ ...period }).toString() : '');
    return this.call({ method: 'GET', path }, parseReport);
  }

  exportReport(report: ManagementReport, format: ReportFormat, key: string, csrf: string) {
    const { from, to, fingerprint } = report;
    return this.call({ method: 'POST', path: BASE + '/reports/export', csrf, idempotencyKey: key,
      body: { from, to, format, fingerprint } }, (result) => typeof result.data === 'string' ? result.data : undefined);
  }

  library() {
    return this.call({ method: 'GET', path: BASE + '/documents' }, parseLibrary);
  }

  file(file: CompanyFile, mode: 'preview' | 'download' | 'history') {
    const path = BASE + '/documents/' + encodeURIComponent(file.id) + '/' + file.version + '/' + mode;
    return this.call({ method: 'GET', path }, (result) => {
      if (mode === 'history' && Array.isArray(result.events)) return { events: result.events as AccessEvent[] };
      if (typeof result.data === 'string' && result.sha256 === file.sha256) return { data: result.data };
      return undefined;
    });
  }

  submit(body: unknown, key: string, csrf: string) {
    return this.call({ method: 'POST', path: BASE + '/documents', body, idempotencyKey: key, csrf },
      (result) => typeof result.id === 'string' && typeof result.version === 'number' ? result : undefined);
  }

  calendar(simulation?: string) {
    const path = BASE + '/calendar' + (simulation ? '?simulation=' + encodeURIComponent(simulation) : '');
    return this.call({ method: 'GET', path }, parseCalendar);
  }

  reminders() {
    return this.call({ method: 'GET', path: BASE + '/reminders' }, (d) =>
      typeof d.count === 'number' && typeof d.overdue === 'number' ? { count: d.count, overdue: d.overdue } : undefined);
  }

  update(body: unknown, key: string, csrf: string) {
    return this.call({ method: 'POST', path: BASE + '/calendar', body, idempotencyKey: key, csrf },
      (result) => typeof result.version === 'number' ? result : undefined);
  }

  read(version?: number) {
    const path = version === undefined ? BASE + '/profile' : BASE + '/history/' + String(version);
    return this.call({ method: 'GET', path }, parseCompany);
  }

  save(body: Update, key: string, csrf: string) {
    return this.call({ method: 'POST', path: BASE + '/profile', body, idempotencyKey: key, csrf },
      (result) => result.version === body.expected_version + 1 ? result : undefined);
  }
}

export class ComplianceSource {
  constructor(private readonly api: ComplianceApi, private readonly session: CsrfPort) {}

  async report(period?: ReportDates) {
    const result = await this.api.report(period);
    return result.kind === 'ok' ? result : failureOf(result);
  }

  async exportReport(report: ManagementReport, format: ReportFormat, key: string) {
    const csrf = this.session.csrf();
    if (!csrf) return { kind: 'session-expired' } as const;
    const result = await this.api.exportReport(report, format, key, csrf);
    if (result.kind === 'ok') return result;
    return commandResultOf(result, this.session);
  }

  async library() {
    const result = await this.api.library();
    return result.kind === 'ok' ? result : failureOf(result);
  }

  async file(file: CompanyFile, mode: 'preview' | 'download' | 'history') {
    const result = await this.api.file(file, mode);
    return result.kind === 'ok' ? result : failureOf(result);
  }

  async submit(body: unknown, key: string): Promise<CommandResult> {
    const csrf = this.session.csrf();
    if (!csrf) return { kind: 'session-expired' };
    return commandResultOf(await this.api.submit(body, key, csrf), this.session);
  }

  async calendar(simulation?: string) {
    const result = await this.api.calendar(simulation);
    return result.kind === 'ok' ? result : failureOf(result);
  }

  reminders() {
    return this.api.reminders();
  }

  async update(body: unknown, key: string): Promise<CommandResult> {
    const csrf = this.session.csrf();
    if (!csrf) return { kind: 'session-expired' };
    return commandResultOf(await this.api.update(body, key, csrf), this.session);
  }

  async read(version?: number) {
    const result = await this.api.read(version);
    return result.kind === 'ok' ? result : failureOf(result);
  }

  async save(body: Update, key: string): Promise<CommandResult> {
    const csrf = this.session.csrf();
    if (!csrf) return { kind: 'session-expired' };
    return commandResultOf(await this.api.save(body, key, csrf), this.session);
  }
}
