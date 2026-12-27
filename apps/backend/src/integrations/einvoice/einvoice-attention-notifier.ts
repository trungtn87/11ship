import { createHash } from 'node:crypto';
import { Inject, Injectable, Optional } from '@nestjs/common';
import { OpsEngine } from '../../admin/ops/ops-engine';
import { safeErrorCode } from '../../platform/common/safe-error';
import { JsonLogger } from '../../platform/logging/json-logger';
import { APP_LOGGER } from '../../platform/logging/logging.module';
import { TransactionManager } from '../../platform/transaction/transaction-manager';
import { AttentionJob, EinvoiceRunResult } from './einvoice.service';

const REASON_LABEL: Readonly<Record<string, string>> = {
  ISSUE_DATE_PASSED: 'Qua ngày xuất hóa đơn',
  RESULT_UNCONFIRMED: 'Chưa xác nhận được kết quả',
  INVOICE_MISMATCH: 'Hóa đơn lệch với lần nạp',
  INVOICE_CANCELLED: 'Hóa đơn đã bị hủy',
  PROVIDER_ACCOUNT_CHANGED: 'Đổi tài khoản SePay',
  CREATION_FAILED: 'SePay tạo hóa đơn thất bại',
  SERIES_NOT_FOUND: 'Chưa có ký hiệu hóa đơn của năm',
  SERIES_AMBIGUOUS: 'Có nhiều ký hiệu hóa đơn trùng trong năm',
  ACCOUNT_INACTIVE: 'Tài khoản SePay không hoạt động',
  BILLING_IS_UNPAID: 'SePay chưa nhận phí dịch vụ',
  NOT_RECORDED: 'SePay chưa ghi nhận hóa đơn',
  FAILED: 'Bị từ chối',
  MANUAL: 'Cần xử lý tay',
};
const SAFE_CODE = /^[A-Z0-9_]{1,64}$/;
const LONG_DIGITS = /[0-9]{6,}/;
const VN_OFFSET_MS = 7 * 60 * 60_000;
const DAY_MS = 24 * 60 * 60_000;
const MAX_REASONS = 6;
const WINDOW_MS = 6 * 60 * 60_000;
const CONNECTION_LABEL = 'Không kết nối được SePay';

export function reasonLabel(code: string): string {
  if (!SAFE_CODE.test(code) || LONG_DIGITS.test(code)) {
    return 'OTHER';
  }
  if (REASON_LABEL[code] !== undefined) {
    return REASON_LABEL[code] as string;
  }
  if (code.includes('QUOTA')) {
    return 'Hết hạn mức hóa đơn';
  }
  return code.startsWith('TOKEN_') || code.startsWith('ACCOUNT_') ? CONNECTION_LABEL : code;
}

export function attentionGroups(codes: readonly string[]): { readonly label: string; readonly count: number }[] {
  const counts = new Map<string, number>();
  for (const code of codes) {
    const label = reasonLabel(code);
    counts.set(label, (counts.get(label) ?? 0) + 1);
  }
  return [...counts.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).map(([label, count]) => ({ label, count }));
}

function detailOf(codes: readonly string[]): string {
  const groups = attentionGroups(codes);
  const shown = groups.slice(0, MAX_REASONS).map((group) => `${group.label}: ${group.count}`);
  return `${shown.join('; ')}${groups.length > MAX_REASONS ? ` (+${groups.length - MAX_REASONS} nhóm khác)` : ''}`;
}

const hashOf = (text: string): string => createHash('sha256').update(text).digest('hex').slice(0, 24);

@Injectable()
export class EinvoiceAttentionNotifier {
  constructor(
    private readonly transactions: TransactionManager,
    private readonly engine: OpsEngine,
    @Optional() @Inject(APP_LOGGER) private readonly logger?: JsonLogger,
  ) {}

  async handle(result: EinvoiceRunResult, nowMs: number = Date.now()): Promise<void> {
    if (result.outcome === 'MISCONFIGURED') {
      await this.#windowed(nowMs, 'config', 'Thiếu hoặc sai cấu hình SePay', [result.reason], (group) => `Biến cấu hình: ${group.label}`);
    } else if (result.outcome === 'OK') {
      await this.notify(result.attention);
      await this.#windowed(nowMs, 'queue', 'Không xếp được hóa đơn vào hàng đợi', result.queueIssues, (group) => `Lỗi: ${group.label}`);
      await this.#daily(nowMs, result.unresolved);
      await this.#windowed(nowMs, 'stuck', 'Hóa đơn đang kẹt, chưa gửi được', result.stuck, (group) => `${group.label}: ${group.count} hóa đơn`);
    }
  }

  async notify(jobs: readonly AttentionJob[]): Promise<void> {
    if (jobs.length === 0) {
      return;
    }
    const dedupe = hashOf(jobs.map((job) => `${job.topupId}:${job.attempts}`).sort().join(','));
    await this.#enqueue(`einvoice-attention:${dedupe}`, `Hóa đơn điện tử cần xử lý: ${jobs.length}`, `${jobs.length} hóa đơn chưa xuất được`, detailOf(jobs.map((job) => job.code)));
  }

  async #daily(nowMs: number, codes: readonly string[]): Promise<void> {
    if (codes.length === 0) {
      return;
    }
    const day = Math.floor((nowMs + VN_OFFSET_MS) / DAY_MS);
    await this.#enqueue(`einvoice-unresolved:${day}`, 'Hóa đơn điện tử còn tồn đọng', `${codes.length} hóa đơn chưa xử lý xong`, detailOf(codes));
  }

  async #windowed(nowMs: number, kind: string, title: string, codes: readonly string[], describe: (group: { readonly label: string; readonly count: number }) => string): Promise<void> {
    const bucket = Math.floor(nowMs / WINDOW_MS);
    for (const group of attentionGroups(codes)) {
      await this.#enqueue(`einvoice-${kind}:${hashOf(group.label)}:${bucket}`, title, `${group.count}`, describe(group));
    }
  }

  async #enqueue(dedupeKey: string, title: string, impact: string, detail: string): Promise<void> {
    try {
      const link = this.engine.adminUrl('');
      await this.transactions.withTransaction((context) =>
        this.engine.enqueueFreeNotice(context, 'EINVOICE_ALERT', 'INFO', { title, source: 'Hóa đơn điện tử', impact, detail, ...(link === undefined ? {} : { link }) }, dedupeKey),
      );
    } catch (error) {
      this.logger?.log('warn', 'einvoice_attention_notice_failed', { code: safeErrorCode(error) });
    }
  }
}
