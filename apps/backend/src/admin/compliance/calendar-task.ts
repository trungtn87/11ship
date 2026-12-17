import { AppError } from '../../platform/common/app-errors';
import { dates, Rule } from './calendar-engine';

export const NEXT: Record<string, string[]> = {
  NEW: ['PREPARING', 'VERIFY'], PREPARING: ['PENDING', 'VERIFY'],
  PENDING: ['SENT', 'REJECTED', 'SUPPLEMENT'], SENT: ['RECEIVED', 'REJECTED', 'SUPPLEMENT'],
  RECEIVED: ['ACCEPTED', 'REJECTED', 'SUPPLEMENT'], ACCEPTED: ['DONE', 'SUPPLEMENT'],
  REJECTED: ['PREPARING'], SUPPLEMENT: ['PREPARING'], VERIFY: ['PREPARING', 'EXEMPT', 'INAPPLICABLE'],
  DONE: ['REOPENED'], EXEMPT: ['REOPENED'], INAPPLICABLE: ['REOPENED'], REOPENED: ['PREPARING', 'VERIFY'],
};

export const CLOSED = ['DONE', 'INAPPLICABLE', 'EXEMPT'];
export const APPROVAL = ['SENT', 'ACCEPTED', 'DONE', 'EXEMPT', 'INAPPLICABLE', 'REOPENED', 'REJECTED', 'SUPPLEMENT'];

export function initial(rule: Rule, period: string, anchor: string, profile: number) {
  return {
    key: rule.code + ':' + period, period, rule, profile, revision: 1, dates: dates(anchor, rule),
    assignee: rule.assignee, reviewer: '', state: 'NEW', priority: 'NORMAL', checked: [] as number[],
    note: '', proof: '', attachment: '', receipt: '', payment: rule.payment ? 'DUE' : 'NONE', completed: '',
  };
}
export type Task = ReturnType<typeof initial>;

export function invalid(): never {
  throw new AppError('ADMIN_INPUT_INVALID');
}

export function line(raw: unknown, limit = 300, required = false) {
  if (typeof raw !== 'string' || raw.length > limit || /[\p{Cc}\p{Cf}]|-----BEGIN .*PRIVATE KEY-----/iu.test(raw)) return invalid();
  const value = raw.trim().normalize('NFC');
  if (required && !value) return invalid();
  return value;
}

export function dateValue(raw: unknown) {
  const day = line(raw, 10, true);
  if (!/^20\d\d-\d\d-\d\d$/.test(day) || !Number.isFinite(Date.parse(day)) ||
    !new Date(day).toISOString().startsWith(day)) return invalid();
  return day;
}

function numbers(raw: unknown, min: number, max: number, size: number): number[] {
  if (!Array.isArray(raw) || raw.length > size || new Set(raw).size !== raw.length ||
    raw.some((n) => !Number.isInteger(n) || n < min || n > max)) return invalid();
  return raw as number[];
}

export function command(raw: unknown) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return invalid();
  const body = raw as Record<string, unknown>;
  const kind = body.kind;
  const code = line(body.code, 50, true);
  const version = body.version;
  if (typeof version !== 'number' || !Number.isSafeInteger(version) || version < 1 || version >= 2147483647) return invalid();
  const base = { code, version };
  if (kind === 'configure') {
    const reminders = numbers(body.reminders, -1, 365, 32);
    const lead = body.lead;
    if (typeof lead !== 'number' || !Number.isInteger(lead) || lead < 0 || lead > 365) return invalid();
    return { ...base, kind, reminders, lead, assignee: line(body.assignee, 100, true) } as const;
  }
  if (kind === 'event') return { ...base, kind, date: dateValue(body.date) } as const;
  const key = line(body.key, 100, true);
  if (kind === 'read') return { ...base, kind, key, milestone: numbers([body.milestone], -1, 365, 1)[0] } as const;
  if (kind !== 'transition') return invalid();
  const state = line(body.state, 20, true);
  const priority = line(body.priority, 10, true);
  const payment = line(body.payment, 10, true);
  if (!Object.hasOwn(NEXT, state) || !['HIGH', 'NORMAL', 'LOW'].includes(priority) ||
      !['NONE', 'DUE', 'PARTIAL', 'PAID'].includes(payment)) return invalid();
  return {
    ...base, kind, key, state, payment, priority, assignee: line(body.assignee, 100, true),
    checked: numbers(body.checked, 0, 99, 100), note: line(body.note), proof: line(body.proof),
    receipt: line(body.receipt), attachment: line(body.attachment),
  } as const;
}
export type Command = ReturnType<typeof command>;

export function transition(task: Task, change: Extract<Command, { kind: 'transition' }>, today: string, actor: string) {
  const { state, priority, payment, proof, receipt, attachment, note, checked, assignee } = change;
  if (!NEXT[task.state].includes(state) || checked.some((n) => n >= task.rule.checklist.length)) return invalid();
  if ((!task.rule.payment && (payment !== 'NONE' || receipt)) || (task.rule.payment && payment === 'NONE')) return invalid();
  if (payment === 'PAID' && !receipt) return invalid();
  if (['EXEMPT', 'INAPPLICABLE', 'REOPENED', 'REJECTED', 'SUPPLEMENT'].includes(state) && !note) return invalid();
  if (state === 'DONE' && ((task.rule.proof && !proof) || checked.length !== task.rule.checklist.length ||
      (task.rule.payment && payment !== 'PAID'))) return invalid();
  return {
    ...task, state, priority, payment, proof, receipt, attachment, note, checked, assignee,
    reviewer: state === 'SENT' ? actor : task.reviewer, completed: state === 'DONE' ? today : '',
    revision: task.revision + 1,
  };
}
