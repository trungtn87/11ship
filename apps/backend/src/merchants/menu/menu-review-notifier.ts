import { Inject, Injectable, Optional } from '@nestjs/common';
import { OpsEngine } from '../../admin/ops/ops-engine';
import { safeErrorCode } from '../../platform/common/safe-error';
import { JsonLogger } from '../../platform/logging/json-logger';
import { APP_LOGGER } from '../../platform/logging/logging.module';
import { TransactionManager } from '../../platform/transaction/transaction-manager';
import { ReviewNotice } from './menu-moderation-flow';

const clip = (value: string, max: number): string => (value.length > max ? `${value.slice(0, max - 1)}…` : value);

@Injectable()
export class MenuReviewNotifier {
  constructor(
    private readonly transactions: TransactionManager,
    private readonly engine: OpsEngine,
    @Optional() @Inject(APP_LOGGER) private readonly logger?: JsonLogger,
  ) {}

  async notify(shopName: string, notice: ReviewNotice): Promise<void> {
    try {
      const link = this.engine.adminUrl('');
      await this.transactions.withTransaction((context) =>
        this.engine.enqueueFreeNotice(
          context,
          'MENU_REVIEW',
          'INFO',
          {
            title: clip(`Món chờ duyệt: ${notice.itemName}`, 120),
            source: 'Duyệt món',
            impact: clip(`Quán: ${shopName}`, 200),
            detail: clip(`Món: ${notice.itemName}. Lý do: ${notice.reason}`, 300),
            ...(link === undefined ? {} : { link }),
          },
          `menu-review:${notice.revisionId}`,
        ),
      );
    } catch (error) {
      this.logger?.log('warn', 'menu_review_notice_failed', { code: safeErrorCode(error) });
    }
  }
}
