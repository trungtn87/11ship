import { Injectable } from '@nestjs/common';
import { CommissionAdjustmentPort, CommissionAdjustmentRequest, CommissionAdjustmentResult } from '../../orders-delivery/feedback/feedback-finance-port';
import { AppError } from '../../platform/common/app-errors';
import { ShipperFreeWindow } from '../../platform/config/shipper-free-window';
import { TransactionContext } from '../../platform/transaction/transaction-context';
import { WalletAdjustmentService } from './wallet-adjustment-service';

@Injectable()
export class WalletCommissionAdjustmentAdapter implements CommissionAdjustmentPort {
  readonly integrated = true;

  constructor(
    private readonly adjustments: WalletAdjustmentService,
    private readonly free: ShipperFreeWindow,
  ) {}

  async post(context: TransactionContext, request: CommissionAdjustmentRequest): Promise<CommissionAdjustmentResult> {
    if (request.direction === 'CHARGE_TO_SHIPPER' && this.free.isFreeAt(Date.now())) {
      throw new AppError('ADMIN_ACTION_NOT_ALLOWED');
    }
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
