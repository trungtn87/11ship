import { randomUUID } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import { DriverRepository } from '../driver/driver-repository';
import { AppError } from '../../platform/common/app-errors';
import { freshClockMs } from '../../platform/idempotency/idempotency-repository';
import { ShippingFeeAgreementService } from '../shipping-policy/shipping-fee-agreement-service';
import { TransactionContext } from '../../platform/transaction/transaction-context';
import { TransactionManager } from '../../platform/transaction/transaction-manager';
import { OPERATIONS } from './delivery-constants';
import { DeliveryHandback, FEE_EXPIRED_REASON } from './delivery-handback';
import { DeliveryRecorder } from './delivery-recorder';
import { DeliveryRepository, DeliveryRow } from './delivery-repository';

const BATCH = 50;

@Injectable()
export class FeeAnswerExpiry {
  constructor(
    private readonly transactions: TransactionManager,
    private readonly deliveries: DeliveryRepository,
    private readonly drivers: DriverRepository,
    private readonly agreements: ShippingFeeAgreementService,
    private readonly recorder: DeliveryRecorder,
    private readonly handback: DeliveryHandback,
  ) {}

  async sweep(): Promise<number> {
    const due = await this.transactions.withTransaction(async (context) => this.agreements.answerDue(context, await freshClockMs(context), BATCH));
    let count = 0;
    for (const item of due) {
      count += await this.#expire(item.deliveryId);
    }
    return count;
  }

  async expireIfDue(deliveryId: string): Promise<boolean> {
    return (await this.#expire(deliveryId)) > 0;
  }

  async saveExpiryIfRefused<T>(run: () => Promise<T>, drop: () => Promise<boolean>): Promise<T> {
    try {
      return await run();
    } catch (error) {
      if (error instanceof AppError && error.code === 'FEE_ANSWER_EXPIRED') {
        await drop();
      }
      throw error;
    }
  }

  async expireIfDueForOrder(orderId: string): Promise<boolean> {
    const ids = await this.transactions.withTransaction(async (context) => (await this.deliveries.listOfOrder(context, orderId)).map((d) => d.deliveryId));
    let dropped = false;
    for (const id of ids) {
      dropped = (await this.#expire(id)) > 0 || dropped;
    }
    return dropped;
  }

  async #expire(deliveryId: string): Promise<number> {
    return this.transactions.withTransaction(async (context): Promise<number> => {
      const assignment = await this.deliveries.findActiveAssignment(context, deliveryId);
      if (assignment !== undefined) {
        await this.drivers.lockById(context, assignment.driverId);
      }
      const delivery = await this.deliveries.lockById(context, deliveryId);
      const agreement = await this.agreements.readByDelivery(context, deliveryId);
      if (delivery === undefined || agreement === undefined) {
        return 0;
      }
      const nowMs = await freshClockMs(context);
      const outcome = await this.agreements.act(context, {
        agreementId: agreement.agreementId,
        expectedVersion: agreement.version,
        requestId: randomUUID(),
        nowMs,
        action: { type: 'EXPIRE_ANSWER' },
      });
      if (outcome.kind !== 'ok' && outcome.kind !== 'expired') {
        return 0;
      }
      if (delivery.state === 'waiting_driver' || delivery.state === 'accepted' || delivery.state === 'location_confirmed') {
        const proposer = agreement.revisionFeeVnd === null ? null : agreement.revisionBy;
        const ended = proposer === null ? undefined : await this.handback.endProposerTurn(context, delivery, proposer, { status: 'CANCELLED_BY_SYSTEM', actor: 'SYSTEM', reason: FEE_EXPIRED_REASON, stoppedReason: 'Hết thời gian tìm shipper', nowMs });
        const after = ended === undefined ? await this.deliveries.update(context, delivery.deliveryId, delivery.version, {}) : ended.delivery;
        if (after !== undefined) {
          await this.#record(context, after, outcome.agreement.status, agreement.counterBy ?? agreement.revisionBy ?? agreement.boundDriverId, ended !== undefined);
        }
      }
      return 1;
    });
  }

  async #record(context: TransactionContext, delivery: DeliveryRow, agreementStatus: string, driverId: string | null, turnEnded: boolean): Promise<void> {
    await this.recorder.record(context, {
      delivery,
      type: turnEnded ? 'fee_answer_expired_released' : 'fee_answer_expired',
      actorType: 'SYSTEM',
      actorId: null,
      driverId,
      operation: OPERATIONS.feeAnswerExpired,
      requestId: randomUUID(),
      note: 'Hết thời gian trả lời đề xuất phí',
      metadata: { agreement_status: agreementStatus, fee_payer: delivery.feePayer, turn_ended: turnEnded },
    });
  }
}
