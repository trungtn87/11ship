import { Injectable } from '@nestjs/common';
import { TechnicalError } from '../../platform/common/app-errors';
import { TransactionContext } from '../../platform/transaction/transaction-context';
import { FeedbackScope } from './feedback-constants';
import { complaintScopeSql } from './complaint-repository';

@Injectable()
export class FeedbackReportReader {
  async unhandledComplaints(context: TransactionContext, scope: FeedbackScope): Promise<number> {
    const result = await context.query<{ n: string }>(
      `SELECT count(*)::text AS n FROM app.complaints c WHERE c.status IN ('PENDING', 'IN_PROGRESS', 'AWAITING_INFO') AND ${complaintScopeSql('c', 1, 2)}`,
      [scope.shop, scope.driver],
    );
    const value = Number(result.rows[0]?.n);
    if (!Number.isSafeInteger(value)) {
      throw new TechnicalError('internal', 'Database returned an unexpected number');
    }
    return value;
  }
}
