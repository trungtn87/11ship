import { Snapshot, planning } from './compliance-validation';

export type Cycle = 'ONCE' | 'MONTH' | 'QUARTER' | 'HALF' | 'YEAR' | 'EVENT' | 'EXPIRY' | 'REQUEST';
export type Formula = { kind: 'DAYS' | 'WORKDAYS' | 'MONTH_END' | 'QUARTER_END'; offset: number }
  | { kind: 'BEFORE' | 'BY' | 'FIXED'; month: number; day: number; juneDay?: number };
export interface Rule {
  code: string;
  title: string;
  group: string;
  type: 'LEGAL' | 'CONDITIONAL' | 'INTERNAL';
  grants: string[];
  guidance: string;
  condition: string;
  sources: { name: string; article: string; url: string }[];
  form: string;
  recipient: string;
  channel: string;
  cycle: Cycle;
  formula: Formula;
  effective: string;
  expires: string | null;
  transition: string;
  checklist: string[];
  assignee: string;
  reminders: number[];
  verified: boolean;
  version: number;
  payment: boolean;
  proof: boolean;
  roll: boolean;
  holidays: string[];
  working: string[];
  lead: number;
  extensions: { original: string; adjusted: string; document: string }[];
}

export function iso(year: number, month: number, day: number): string {
  return new Date(Date.UTC(year, month - 1, day)).toISOString().slice(0, 10);
}

export function shift(day: string, days: number) {
  return new Date(Date.parse(day) + days * 86400000).toISOString().slice(0, 10);
}

export function delta(day: string, today: string) {
  return (Date.parse(day) - Date.parse(today)) / 86400000;
}

export function dates(anchor: string, rule: Rule) {
  const year = Number(anchor.slice(0, 4));
  const month = Number(anchor.slice(5, 7));
  const work = (day: string) => rule.working.includes(day) ||
    (![0, 6].includes(new Date(day).getUTCDay()) && !rule.holidays.includes(day));
  const f = rule.formula;
  let original = anchor;
  if (f.kind === 'DAYS') original = shift(anchor, f.offset);
  if (f.kind === 'WORKDAYS') {
    for (let n = f.offset; n > 0;) {
      original = shift(original, 1);
      if (work(original)) n--;
    }
  }
  if (f.kind === 'MONTH_END') original = iso(year, month + f.offset + 1, 0);
  if (f.kind === 'QUARTER_END') original = iso(year, (Math.ceil(month / 3) + f.offset) * 3 + 1, 0);
  if ('day' in f) original = iso(year, month + f.month, (month === 6 && f.juneDay ? f.juneDay : f.day) - (f.kind === 'BEFORE' ? 1 : 0));
  const extension = rule.extensions.find((item) => item.original === original);
  let adjusted = extension?.adjusted ?? original;
  if (rule.roll && !extension) while (!work(adjusted)) adjusted = shift(adjusted, 1);
  return { original, adjusted, internal: shift(adjusted, -rule.lead), document: extension?.document ?? '' };
}

export function applicability(rule: Rule, company: Snapshot) {
  const p = company.profile;
  if (planning(company.status)) return 'NEEDS_VERIFICATION';
  if (company.status === 'DISSOLVED') return 'NOT_APPLICABLE';
  if (company.status === 'SUSPENDED' && rule.type !== 'INTERNAL') return 'NEEDS_VERIFICATION';
  if (rule.condition === 'standard_contribution' && p.standard_contribution !== 'YES') return 'NEEDS_VERIFICATION';
  if (rule.cycle === 'EXPIRY' && !p[rule.condition]) return 'NEEDS_VERIFICATION';
  if (rule.condition === 'employs_workers' || rule.condition === 'pays_wages') {
    if (p[rule.condition] === 'NO') return 'NOT_APPLICABLE';
    if (p[rule.condition] !== 'YES') return 'NEEDS_VERIFICATION';
  }
  if (rule.condition === 'vat') {
    const cycle = p.filing_cycle?.toLowerCase();
    if (!p.vat_method || !cycle || !['tháng', 'quý'].includes(cycle)) return 'NEEDS_VERIFICATION';
    if ((cycle === 'quý') !== (rule.cycle === 'QUARTER')) return 'NOT_APPLICABLE';
  }
  if (rule.condition === 'financial' && (!p.accounting_regime || !p.first_period_end || !p.first_period_start)) return 'NEEDS_VERIFICATION';
  if (rule.condition === 'cit' && !p.cit_method) return 'NEEDS_VERIFICATION';
  if (rule.condition.endsWith('_intermediary') || rule.condition.endsWith('_withholding')) {
    if (p[rule.condition] === 'NO') return 'NOT_APPLICABLE';
    if (p[rule.condition] !== 'YES') return 'NEEDS_VERIFICATION';
  }
  if (rule.condition === 'review') return 'NEEDS_VERIFICATION';
  return 'APPLICABLE';
}

export function official(company: Snapshot) {
  return ['REGISTERED', 'ACTIVE', 'SUSPENDED'].includes(company.status) &&
    !!(company.profile.registered_on && company.profile.tax_id && company.profile.certificate_reference);
}

export function schedule(rule: Rule, company: Snapshot, year: number, event?: string) {
  const p = company.profile;
  const registered = p.registered_on;
  const start = rule.condition.endsWith('_intermediary') || rule.condition.endsWith('_withholding')
    ? p[rule.condition.split('_')[0] + '_opened_on'] : undefined;
  const since = start && registered && start > registered ? start : registered;
  const result: { period: string; anchor: string; dates: ReturnType<typeof dates> }[] = [];
  if (!since || planning(company.status) || company.status === 'DISSOLVED') return result;
  const add = (anchor: string | undefined, period?: string) => {
    if (!anchor || anchor < since || Number(anchor.slice(0, 4)) !== year ||
        anchor < rule.effective || (rule.expires && anchor > rule.expires)) return;
    const due = dates(anchor, rule);
    if (due.original < since) return;
    result.push({ period: period ?? anchor, anchor, dates: due });
  };
  switch (rule.cycle) {
    case 'ONCE': add(registered, 'once'); break;
    case 'EXPIRY': add(p[rule.condition]); break;
    case 'REQUEST':
    case 'EVENT': add(event); break;
    default: {
      const months = { MONTH: 1, QUARTER: 3, HALF: 6, YEAR: 12 }[rule.cycle];
      if (rule.condition === 'financial' && p.first_period_end) {
        const first = p.first_period_end;
        const end = iso(year, Number(first.slice(5, 7)) + 1, 0);
        if (year === Number(first.slice(0, 4))) add(first);
        else if (end > first) add(end);
      } else {
        for (let m = months; m <= 12; m += months) add(iso(year, m + 1, 0), iso(year, m, 1).slice(0, 7));
      }
    }
  }
  return result;
}

export function milestone(days: number, reminders: number[]): number | undefined {
  if (days < 0) return reminders.includes(-1) ? -1 : undefined;
  if (days === 0) return reminders.includes(0) ? 0 : undefined;
  return reminders.filter((d) => d >= days).sort((a, b) => a - b)[0];
}

export function todayInVietnam(now: number): string {
  return new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Ho_Chi_Minh' }).format(now);
}
