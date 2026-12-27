import { randomUUID } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import { TechnicalError } from '../../platform/common/app-errors';
import { DriverRepository } from '../driver/driver-repository';
import { TransactionContext } from '../../platform/transaction/transaction-context';
import {
  Agreement,
  AGREEMENT_REASONS,
  AgreementAction,
  AgreementReason,
  answerDeadline,
  applyAgreementAction,
  FeePayer,
  holderLeftEffect,
  isValidAmount,
  REASON_NOTE_MAX,
  RefusalCode,
  CUSTOMER_PROPOSED_FEE_NOTE,
} from './shipping-fee-agreement';
import { FeeAnswerParameterReader } from './fee-answer-parameter';
import { ActorType, ShippingFeeAgreementRepository } from './shipping-fee-agreement-repository';
import { ShippingFeePolicyReader } from './shipping-fee-policy-repository';
import { evaluateQuote, QuoteOutcome, UnpricedReason } from './shipping-fee-quote';

export function noteLooksLikePhone(note: string): boolean {
  return /\d{8,}/.test(note.replace(/[\s.\-()+]/g, ''));
}

export type ServiceRefusal = RefusalCode | 'NOT_FOUND' | 'DELIVERY_ALREADY_HAS_AGREEMENT' | 'PROPOSAL_INVALID' | 'DRIVER_NOT_FOUND' | 'ACTOR_REQUIRED';

export type AgreementOutcome =
  | { readonly kind: 'ok'; readonly agreement: Agreement }
  | { readonly kind: 'replayed'; readonly agreement: Agreement }
  | { readonly kind: 'expired'; readonly agreement: Agreement }
  | { readonly kind: 'answer_expired'; readonly agreement: Agreement }
  | { readonly kind: 'conflict'; readonly agreement: Agreement }
  | { readonly kind: 'refused'; readonly code: ServiceRefusal }
  | { readonly kind: 'unpriced'; readonly reason: UnpricedReason };

interface CreateBase {
  readonly deliveryId: string;
  readonly payer: FeePayer;
  readonly distanceM: number | null;
  readonly createdBy: string;
  readonly expiresAtMs: number;
  readonly requestId: string;
  readonly nowMs: number;
}

export interface Act {
  readonly agreementId: string;
  readonly expectedVersion: number;
  readonly requestId: string;
  readonly nowMs: number;
  readonly action: AgreementAction;
  readonly actorUserId?: string;
  readonly answeredBy?: 'CUSTOMER' | 'SHOP';
  readonly eventNote?: string;
  readonly onBehalfOf?: 'CUSTOMER';
}

const ACTOR_OF: Readonly<Record<AgreementAction['type'], ActorType>> = {
  DRIVER_ACCEPT: 'DRIVER',
  DRIVER_SKIP: 'DRIVER',
  COUNTER: 'DRIVER',
  SHOP_ACCEPT_COUNTER: 'SHOP',
  SHOP_REJECT_COUNTER: 'SHOP',
  CUSTOMER_CONFIRM: 'CUSTOMER',
  LOCK: 'SYSTEM',
  ADMIN_ADJUST: 'ADMIN',
  EXTEND_DEADLINE: 'SYSTEM',
  EXPIRE_ANSWER: 'SYSTEM',
  HOLDER_LEFT: 'DRIVER',
  ADDRESS_FEE: 'SYSTEM',
  ADDRESS_FEE_REVISE: 'SYSTEM',
};

@Injectable()
export class ShippingFeeAgreementService {
  constructor(
    private readonly agreements: ShippingFeeAgreementRepository,
    private readonly policies: ShippingFeePolicyReader,
    private readonly drivers: DriverRepository,
    private readonly answerTime: FeeAnswerParameterReader,
  ) {}

  async estimate(context: TransactionContext, distanceM: number | null): Promise<QuoteOutcome> {
    return evaluateQuote(await this.policies.active(context), distanceM);
  }

  async bands(context: TransactionContext): Promise<{ readonly versionNo: number; readonly bands: readonly { readonly index: number; readonly fromM: number; readonly toM: number; readonly feeVnd: number }[] } | null> {
    const active = await this.policies.active(context);
    if (active === null) {
      return null;
    }
    return { versionNo: active.versionNo, bands: active.policy.tiers.map((tier, index) => ({ index, fromM: tier.fromM, toM: tier.toM, feeVnd: tier.feeVnd })) };
  }

  async createStandard(context: TransactionContext, input: CreateBase): Promise<AgreementOutcome> {
    const quote = evaluateQuote(await this.policies.active(context), input.distanceM);
    if (quote.status !== 'PRICED') {
      return { kind: 'unpriced', reason: quote.reason };
    }
    if (input.expiresAtMs <= input.nowMs) {
      return { kind: 'refused', code: 'PROPOSAL_INVALID' };
    }
    const agreementId = randomUUID();
    const inserted = await this.agreements.insert(context, {
      agreementId,
      deliveryId: input.deliveryId,
      feeMode: 'STANDARD',
      payer: input.payer,
      status: 'ACCEPTED',
      baseFeeVnd: quote.feeVnd,
      basePolicyVersionNo: quote.policyVersionNo,
      reasonCode: null,
      reasonNote: null,
      proposedFeeVnd: null,
      finalFeeVnd: quote.feeVnd,
      expiresAtMs: input.expiresAtMs,
      createdBy: input.createdBy,
    });
    return inserted ? this.#created(context, agreementId, input, 'STANDARD_CREATED', quote.feeVnd) : this.#existing(context, input);
  }

  async createAgreed(context: TransactionContext, input: CreateBase & { reasonCode: AgreementReason; reasonNote?: string | null; proposedFeeVnd: number; customerProposed?: boolean }): Promise<AgreementOutcome> {
    const note = input.customerProposed === true ? CUSTOMER_PROPOSED_FEE_NOTE : input.reasonNote === undefined || input.reasonNote === null ? null : input.reasonNote.normalize('NFC').trim();
    if (
      !AGREEMENT_REASONS.includes(input.reasonCode) ||
      (input.customerProposed !== true && note === CUSTOMER_PROPOSED_FEE_NOTE) ||
      !isValidAmount(input.proposedFeeVnd) ||
      (note !== null && ([...note].length > REASON_NOTE_MAX || noteLooksLikePhone(note))) ||
      (input.reasonCode === 'OTHER' && (note === null || note === '')) ||
      input.expiresAtMs <= input.nowMs
    ) {
      return { kind: 'refused', code: 'PROPOSAL_INVALID' };
    }
    const quote = evaluateQuote(await this.policies.active(context), input.distanceM);
    const agreementId = randomUUID();
    const inserted = await this.agreements.insert(context, {
      agreementId,
      deliveryId: input.deliveryId,
      feeMode: 'AGREED',
      payer: input.payer,
      status: 'PROPOSED',
      baseFeeVnd: quote.status === 'PRICED' ? quote.feeVnd : null,
      basePolicyVersionNo: quote.status === 'PRICED' ? quote.policyVersionNo : null,
      reasonCode: input.reasonCode,
      reasonNote: note === '' ? null : note,
      proposedFeeVnd: input.proposedFeeVnd,
      finalFeeVnd: null,
      expiresAtMs: input.expiresAtMs,
      createdBy: input.createdBy,
    });
    return inserted ? this.#created(context, agreementId, input, 'PROPOSED', input.proposedFeeVnd) : this.#existing(context, input);
  }

  async act(context: TransactionContext, input: Act): Promise<AgreementOutcome> {
    const current = await this.agreements.lock(context, input.agreementId);
    if (current === undefined) {
      return { kind: 'refused', code: 'NOT_FOUND' };
    }
    if ((await this.agreements.eventByRequest(context, input.agreementId, input.requestId)) !== undefined) {
      return { kind: 'replayed', agreement: current };
    }
    if (current.version !== input.expectedVersion) {
      return { kind: 'conflict', agreement: current };
    }
    const actorType = input.answeredBy ?? ACTOR_OF[input.action.type];
    let actorUserId: string | null = null;
    let driverId: string | null = null;
    if ('driverId' in input.action) {
      const driver = await this.drivers.findById(context, input.action.driverId);
      if (driver === undefined) {
        return { kind: 'refused', code: 'DRIVER_NOT_FOUND' };
      }
      actorUserId = driver.userId;
      driverId = driver.driverId;
    } else if (actorType === 'SHOP' || actorType === 'CUSTOMER' || actorType === 'ADMIN') {
      if (input.actorUserId === undefined) {
        return { kind: 'refused', code: 'ACTOR_REQUIRED' };
      }
      actorUserId = input.actorUserId;
    }
    const action: AgreementAction =
      input.action.type === 'COUNTER' && input.action.answerExpiresAtMs === undefined
        ? { ...input.action, answerExpiresAtMs: answerDeadline(input.nowMs, await this.answerTime.minutes(context), current.expiresAtMs) }
        : input.action;
    const transition = applyAgreementAction(current, action, input.nowMs, await this.agreements.rejectedCounters(context, input.agreementId));
    if (transition.kind === 'refused') {
      return { kind: 'refused', code: transition.code };
    }
    if (transition.kind === 'answer_expired') {
      const dropped = applyAgreementAction(current, { type: 'EXPIRE_ANSWER' }, input.nowMs);
      if (dropped.kind !== 'ok' || dropped.patch === null) {
        return { kind: 'refused', code: 'INVALID_STATE' };
      }
      const after = await this.agreements.update(context, input.agreementId, dropped.patch);
      await this.agreements.appendEvent(context, {
        eventId: randomUUID(),
        agreementId: input.agreementId,
        eventType: dropped.eventType,
        actorType: 'SYSTEM',
        actorId: null,
        driverId: dropped.driverId,
        amountVnd: dropped.amountVnd,
        reason: null,
        requestId: input.requestId,
        agreementVersion: after.version,
        onBehalfOf: null,
        feePayer: current.payer,
      });
      return { kind: 'answer_expired', agreement: after };
    }
    if (transition.kind === 'expire') {
      const expired = await this.agreements.update(context, input.agreementId, { status: 'EXPIRED', counterFeeVnd: null, counterBy: null, pendingFeeVnd: null, pendingSource: null, answerExpiresAtMs: null });
      await this.agreements.appendEvent(context, {
        eventId: randomUUID(),
        agreementId: input.agreementId,
        eventType: 'EXPIRED',
        actorType: 'SYSTEM',
        actorId: null,
        driverId: null,
        amountVnd: null,
        reason: null,
        requestId: input.requestId,
        agreementVersion: expired.version,
        onBehalfOf: null,
        feePayer: current.payer,
      });
      return { kind: 'expired', agreement: expired };
    }
    const next = transition.patch === null ? current : await this.agreements.update(context, input.agreementId, transition.patch);
    await this.agreements.appendEvent(context, {
      eventId: randomUUID(),
      agreementId: input.agreementId,
      eventType: transition.eventType,
      actorType,
      actorId: actorUserId,
      driverId: transition.driverId ?? driverId,
      amountVnd: transition.amountVnd,
      reason: transition.reason ?? input.eventNote ?? null,
      requestId: input.requestId,
      agreementVersion: next.version,
      onBehalfOf: input.onBehalfOf ?? null,
      feePayer: current.payer,
    });
    return { kind: 'ok', agreement: next };
  }

  async holderLeft(context: TransactionContext, deliveryId: string, driverId: string, nowMs: number): Promise<Agreement | undefined> {
    const found = await this.agreements.findByDelivery(context, deliveryId);
    const current = found === undefined ? undefined : await this.agreements.lock(context, found.agreementId);
    if (current === undefined) {
      return undefined;
    }
    const effect = holderLeftEffect(current, driverId);
    if (!effect.withdrawn && !effect.revert) {
      return current;
    }
    const outcome = await this.act(context, { agreementId: current.agreementId, expectedVersion: current.version, requestId: randomUUID(), nowMs, action: { type: 'HOLDER_LEFT', driverId } });
    if (outcome.kind !== 'ok') {
      throw new TechnicalError('internal', 'Fee agreement did not release its Shipper');
    }
    return outcome.agreement;
  }

  async applyAddressFee(context: TransactionContext, deliveryId: string, amountVnd: number, nowMs: number, note: string): Promise<boolean> {
    const found = await this.agreements.findByDelivery(context, deliveryId);
    const current = found === undefined ? undefined : await this.agreements.lock(context, found.agreementId);
    if (current === undefined || current.feeMode !== 'AGREED') {
      return false;
    }
    const outcome = await this.act(context, {
      agreementId: current.agreementId,
      expectedVersion: current.version,
      requestId: randomUUID(),
      nowMs,
      action: { type: 'ADDRESS_FEE', amountVnd },
      eventNote: note,
    });
    return outcome.kind === 'ok';
  }

  async reviseAddressFee(context: TransactionContext, deliveryId: string, expectedFeeVnd: number, amountVnd: number, driverId: string, nowMs: number, note: string): Promise<boolean> {
    const found = await this.agreements.findByDelivery(context, deliveryId);
    const current = found === undefined ? undefined : await this.agreements.lock(context, found.agreementId);
    if (current === undefined || current.feeMode !== 'AGREED' || current.status !== 'ACCEPTED' || current.finalFeeVnd !== expectedFeeVnd) {
      return false;
    }
    const outcome = await this.act(context, {
      agreementId: current.agreementId,
      expectedVersion: current.version,
      requestId: randomUUID(),
      nowMs,
      action: { type: 'ADDRESS_FEE_REVISE', amountVnd, driverId },
      eventNote: note,
    });
    return outcome.kind === 'ok';
  }

  read(context: TransactionContext, agreementId: string): Promise<Agreement | undefined> {
    return this.agreements.find(context, agreementId);
  }

  answerDue(context: TransactionContext, nowMs: number, limit: number): Promise<{ agreementId: string; deliveryId: string; boundDriverId: string | null; counterBy: string | null }[]> {
    return this.agreements.answerDue(context, nowMs, limit);
  }

  answerWasDropped(context: TransactionContext, agreementId: string): Promise<boolean> {
    return this.agreements.lastEventIsExpiry(context, agreementId);
  }

  lastAnsweredDriver(context: TransactionContext, agreementId: string): Promise<string | undefined> {
    return this.agreements.lastAnsweredDriver(context, agreementId);
  }

  readByDelivery(context: TransactionContext, deliveryId: string): Promise<Agreement | undefined> {
    return this.agreements.findByDelivery(context, deliveryId);
  }

  async #created(context: TransactionContext, agreementId: string, input: CreateBase, eventType: 'STANDARD_CREATED' | 'PROPOSED', amountVnd: number): Promise<AgreementOutcome> {
    await this.agreements.appendEvent(context, {
      eventId: randomUUID(),
      agreementId,
      eventType,
      actorType: 'SHOP',
      actorId: input.createdBy,
      driverId: null,
      amountVnd,
      reason: null,
      requestId: input.requestId,
      agreementVersion: 1,
      onBehalfOf: null,
      feePayer: input.payer,
    });
    return { kind: 'ok', agreement: (await this.agreements.find(context, agreementId)) as Agreement };
  }

  async #existing(context: TransactionContext, input: CreateBase): Promise<AgreementOutcome> {
    const found = await this.agreements.findByDelivery(context, input.deliveryId);
    if (found !== undefined && (await this.agreements.eventByRequest(context, found.agreementId, input.requestId)) !== undefined) {
      return { kind: 'replayed', agreement: found };
    }
    return { kind: 'refused', code: 'DELIVERY_ALREADY_HAS_AGREEMENT' };
  }
}
