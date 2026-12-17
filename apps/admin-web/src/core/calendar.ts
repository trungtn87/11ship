import { record } from './api.js';

export interface Dates {
  original: string;
  adjusted: string;
  internal: string;
  document: string;
}

export interface Definition {
  code: string;
  version: number;
  title: string;
  group: string;
  verified: boolean;
  type: string;
  guidance: string;
  checklist: string[];
  cycle: string;
  form: string;
  recipient: string;
  channel: string;
  transition: string;
  effective: string;
  expires: string | null;
  sources: { url: string; name: string; article: string }[];
  assignee: string;
  reminders: number[];
  lead: number;
  proof: boolean;
  payment: boolean;
}

export interface CalendarRule extends Definition {
  applies: string;
  preview: { period: string; dates: Dates }[];
}

export interface Work {
  key: string;
  period: string;
  dates: Dates;
  rule: Definition;
  revision: number;
  next: string[];
  state: string;
  completed: string;
  payment: string;
  assignee: string;
  reviewer: string;
  priority: string;
  proof: string;
  attachment: string;
  note: string;
  checked: number[];
  receipt: string;
  files?: { ref: string; title: string; category: string }[];
  history: { state: string; at: string; actor: string | null; note: string }[];
}

export interface Calendar {
  today: string;
  official: boolean;
  can_manage: boolean;
  can_configure: boolean;
  can_approve: boolean;
  tasks: Work[];
  rules: CalendarRule[];
  alerts: { key: string; deadline: string; milestone: number }[];
}

export function parseCalendar(data: Record<string, unknown>) {
  if (typeof data.today !== 'string' || typeof data.official !== 'boolean' || typeof data.can_manage !== 'boolean' ||
      typeof data.can_configure !== 'boolean' || typeof data.can_approve !== 'boolean' ||
      !Array.isArray(data.rules) || !Array.isArray(data.tasks) || !Array.isArray(data.alerts)) return undefined;
  for (const r of data.rules) {
    const rule = record(r);
    if (!rule || typeof rule.code !== 'string' || !Array.isArray(rule.sources) || !Array.isArray(rule.preview) ||
        !Array.isArray(rule.reminders) || typeof rule.title !== 'string') return undefined;
  }
  for (const item of data.tasks) {
    const task = record(item);
    if (!task || !record(task.rule) || !record(task.dates) || typeof task.key !== 'string' ||
        !Array.isArray(task.next) || !Array.isArray(task.history) || !Array.isArray(task.checked)) return undefined;
  }
  return data as unknown as Calendar;
}

export const STATES: Record<string, string> = {
  NEW: 'Chưa thực hiện', PREPARING: 'Đang chuẩn bị', PENDING: 'Chờ duyệt', SENT: 'Đã gửi',
  RECEIVED: 'Đã tiếp nhận', ACCEPTED: 'Được chấp nhận', DONE: 'Hoàn thành', VERIFY: 'Chờ xác minh',
  SUPPLEMENT: 'Yêu cầu bổ sung', REJECTED: 'Bị từ chối', EXEMPT: 'Được miễn', INAPPLICABLE: 'Không áp dụng',
  REOPENED: 'Mở lại',
};

export function openWork(task: Work) {
  return !['DONE', 'EXEMPT', 'INAPPLICABLE'].includes(task.state);
}

export function remaining(day: string, today: string) {
  return (Date.parse(day) - Date.parse(today)) / 86400000;
}

export function dateText(day: string) {
  return day.split('-').reverse().join('/');
}
