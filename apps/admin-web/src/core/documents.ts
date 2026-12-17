import { record } from './api.js';

export const TYPES: Record<string, string> = {
  GENERAL: 'Hồ sơ chung', INCOMING: 'Công văn đến', OUTGOING: 'Công văn đi', RECEIPT: 'Biên nhận, bằng chứng',
  PAYMENT: 'Chứng từ thanh toán', HR: 'Nhân sự', PAYROLL: 'Bảng lương', TAX: 'Thuế, kế toán',
};

export const DECISIONS: Record<string, string> = {
  PENDING: 'Chờ duyệt', APPROVED: 'Đã duyệt', SUPPLEMENT: 'Cần bổ sung', REJECTED: 'Từ chối',
};

export interface CompanyFile {
  id: string;
  version: number;
  latest: number;
  category: string;
  task?: string;
  assigned?: string;
  uploader?: string;
  created: string;
  state: string;
  size: number;
  sha256: string;
  reviewer?: string;
  reason?: string;
  decided?: string;
  due?: string;
  paid?: string;
  settlement: string;
  metadata: {
    title: string; issuer: string; reference: string; issued: string; expires: string; tags: string;
    filename: string; mime: string; sensitivity: string; note: string;
  };
}

export interface Library {
  full: boolean;
  approve: boolean;
  write: boolean;
  today: string;
  files: CompanyFile[];
  categories: string[];
  tasks: { key: string; revision: number; title: string; payment: boolean }[];
}

export interface AccessEvent {
  action: string;
  version: number;
  actor: string;
  at: string;
}

export function parseLibrary(data: Record<string, unknown>) {
  if (typeof data.full !== 'boolean' || typeof data.approve !== 'boolean' || typeof data.write !== 'boolean' ||
      typeof data.today !== 'string' || !Array.isArray(data.categories) || !Array.isArray(data.tasks) || !Array.isArray(data.files)) return undefined;
  for (const item of data.files) {
    const row = record(item);
    const meta = record(row?.metadata);
    if (!row || !meta || typeof row.id !== 'string' || typeof row.version !== 'number' ||
        typeof row.sha256 !== 'string' || typeof meta.title !== 'string' || typeof meta.mime !== 'string' ||
        typeof row.category !== 'string' || !Object.hasOwn(TYPES, row.category) ||
        typeof row.state !== 'string' || !Object.hasOwn(DECISIONS, row.state)) return undefined;
  }
  return data as unknown as Library;
}
