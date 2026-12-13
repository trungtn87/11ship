import { Injectable } from '@nestjs/common';
import { CommissionAdjustmentPort, CommissionAdjustmentRequest, CommissionAdjustmentResult } from '../../orders-delivery/feedback/feedback-finance-port';
import { TransactionContext } from '../../platform/transaction/transaction-context';
import { WalletAdjustmentService } from './wallet-adjustment-service';

@Injectable()
export class WalletCommissionAdjustmentAdapter implements CommissionAdjustmentPort {
  readonly integrated = true;

  constructor(private readonly adjustments: WalletAdjustmentService) {}

  async post(context: TransactionContext, request: CommissionAdjustmentRequest): Promise<CommissionAdjustmentResult> {
    const result = await this.adjustments.post(context, {
      driverId: request.driverId,
      sourceType: 'COMPLAINT',
      sourceId: request.adjustmentId,
      direction: request.direction,
      amountVnd: BigInt(request.amountVnd),
      postedByUserId: request.actorUserId,
    });
    return result.kind === 'POSTED' ? { kind: 'POSTED' } : { kind: 'INSUFFICIENT_BALANCE' };
  }
}
