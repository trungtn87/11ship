import { createHash } from 'node:crypto';
import { Inject, Injectable, Optional } from '@nestjs/common';
import { OpsEngine } from '../../admin/ops/ops-engine';
import { safeErrorCode } from '../../platform/common/safe-error';
import { JsonLogger } from '../../platform/logging/json-logger';
import { APP_LOGGER } from '../../platform/logging/logging.module';
import { TransactionManager } from '../../platform/transaction/transaction-manager';
import { AttentionJob } from './einvoice.service';

const REASON_LABEL: Readonly<Record<string, string>> = {
  ISSUE_DATE_PASSED: 'Qua ngày xuất hóa đơn',
  RESULT_UNCONFIRMED: 'Chưa xác nhận được kết quả',
  INVOICE_MISMATCH: 'Hóa đơn lệch với lần nạp',
  INVOICE_CANCELLED: 'Hóa đơn đã bị hủy',
  PROVIDER_ACCOUNT_CHANGED: 'Đổi tài khoản SePay',
  CREATION_FAILED: 'SePay tạo hóa đơn thất bại',
  FAILED: 'Bị từ chối',
  MANUAL: 'Cần xử lý tay',
};
const SAFE_CODE = /^[A-Z0-9_]{1,64}$/;
const MAX_REASONS = 6;

export function attentionGroups(jobs: readonly AttentionJob[]): { readonly label: string; readonly count: number }[] {
  const counts = new Map<string, number>();
  for (const job of jobs) {
    const code = SAFE_CODE.test(job.code) ? job.code : 'OTHER';
    counts.set(code, (counts.get(code) ?? 0) + 1);
  }
  return [...counts.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).map(([code, count]) => ({ label: REASON_LABEL[code] ?? code, count }));
}

@Injectable()
export class EinvoiceAttentionNotifier {
  constructor(
    private readonly transactions: TransactionManager,
    private readonly engine: OpsEngine,
    @Optional() @Inject(APP_LOGGER) private readonly logger?: JsonLogger,
  ) {}

  async notify(jobs: readonly AttentionJob[]): Promise<void> {
    if (jobs.length === 0) {
      return;
    }
    try {
      const groups = attentionGroups(jobs);
      const shown = groups.slice(0, MAX_REASONS).map((group) => `${group.label}: ${group.count}`);
      const more = groups.length > MAX_REASONS ? ` (+${groups.length - MAX_REASONS} nhóm khác)` : '';
      const link = this.engine.adminUrl('');
      const dedupe = createHash('sha256').update(jobs.map((job) => job.topupId).sort().join(',')).digest('hex').slice(0, 24);
      await this.transactions.withTransaction((context) =>
        this.engine.enqueueFreeNotice(
          context,
          'EINVOICE_ALERT',
          'INFO',
          {
            title: `Hóa đơn điện tử cần xử lý: ${jobs.length}`,
            source: 'Hóa đơn điện tử',
            impact: `${jobs.length} hóa đơn chưa xuất được`,
            detail: `${shown.join('; ')}${more}`,
            ...(link === undefined ? {} : { link }),
          },
          `einvoice-attention:${dedupe}`,
        ),
      );
    } catch (error) {
      this.logger?.log('warn', 'einvoice_attention_notice_failed', { code: safeErrorCode(error) });
    }
  }
}
