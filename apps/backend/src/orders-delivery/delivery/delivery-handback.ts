import { Injectable } from '@nestjs/common';
import { TechnicalError } from '../../platform/common/app-errors';
import { ShippingFeeAgreementService } from '../shipping-policy/shipping-fee-agreement-service';
import { TransactionContext } from '../../platform/transaction/transaction-context';
import { CommissionHoldService } from '../../finance/wallet/commission-hold-service';
import { ActorType } from './delivery-constants';
import { AssignmentRow, DeliveryPatch, DeliveryRepository, DeliveryRow } from './delivery-repository';
import { stateAfterRelease } from './delivery-rules';

export const FEE_NOT_AGREED_REASON = 'Mức phí đề xuất không được đồng ý';
export const FEE_EXPIRED_REASON = 'Hết thời gian trả lời đề xuất phí';

export interface HandbackInput {
  readonly status: 'CANCELLED_BY_SHIPPER' | 'CANCELLED_BY_SYSTEM' | 'RELEASED_BY_ADMIN';
  readonly actor: ActorType;
  readonly reason: string | null;
  readonly stoppedReason: string;
  readonly nowMs: number;
}

@Injectable()
export class DeliveryHandback {
  constructor(
    private readonly deliveries: DeliveryRepository,
    private readonly commission: CommissionHoldService,
    private readonly agreements: ShippingFeeAgreementService,
  ) {}

  async endTurn(context: TransactionContext, delivery: DeliveryRow, assignment: AssignmentRow, input: HandbackInput): Promise<{ readonly delivery: DeliveryRow; readonly next: 'waiting_driver' | 'search_stopped' }> {
    if (!(await this.deliveries.endAssignment(context, assignment.assignmentId, assignment.version, input.status, input.actor, input.reason))) {
      throw new TechnicalError('internal', 'Assignment changed under its lock');
    }
    const released = await this.commission.releaseCommission(context, assignment.assignmentId);
    if (released.kind === 'conflict') {
      throw new TechnicalError('internal', 'Commission hold was not releasable');
    }
    const agreement = await this.agreements.holderLeft(context, delivery.deliveryId, assignment.driverId, input.nowMs);
    const fee: DeliveryPatch = agreement === undefined ? {} : this.#feeOf(delivery, agreement.finalFeeVnd);
    const next = stateAfterRelease(input.nowMs, delivery.searchExpiresAtMs);
    const after = await this.deliveries.update(
      context,
      delivery.deliveryId,
      delivery.version,
      next === 'waiting_driver' ? { ...fee, state: 'waiting_driver' } : { ...fee, state: 'search_stopped', searchStoppedNow: true, endedNow: true, endReason: input.stoppedReason },
    );
    if (after === undefined) {
      throw new TechnicalError('internal', 'Delivery changed under its lock');
    }
    return { delivery: after, next };
  }

  async endProposerTurn(context: TransactionContext, delivery: DeliveryRow, proposerDriverId: string, input: HandbackInput): Promise<{ readonly delivery: DeliveryRow; readonly next: 'waiting_driver' | 'search_stopped' } | undefined> {
    if (delivery.state !== 'accepted' && delivery.state !== 'location_confirmed') {
      return undefined;
    }
    const assignment = await this.deliveries.lockActiveAssignment(context, delivery.deliveryId);
    if (assignment === undefined || assignment.driverId !== proposerDriverId) {
      return undefined;
    }
    return this.endTurn(context, delivery, assignment, input);
  }

  #feeOf(delivery: DeliveryRow, finalFeeVnd: number | null): DeliveryPatch {
    return finalFeeVnd === delivery.feeVnd ? {} : { feeVnd: finalFeeVnd };
  }
}
