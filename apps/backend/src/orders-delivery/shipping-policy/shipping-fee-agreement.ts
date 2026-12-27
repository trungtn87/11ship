import { MAX_FEE_VND } from './shipping-fee-policy';

export type FeeMode = 'STANDARD' | 'AGREED';
export type FeePayer = 'CUSTOMER' | 'SHOP' | 'SENDER' | 'RECIPIENT';
export type AgreementStatus = 'PROPOSED' | 'COUNTERED' | 'AWAITING_CUSTOMER' | 'ACCEPTED' | 'DECLINED' | 'EXPIRED' | 'LOCKED';
export type AgreementReason = 'URGENT' | 'BULKY' | 'BAD_WEATHER' | 'OUT_OF_PRICE_RANGE' | 'OTHER';
export const AGREEMENT_REASONS: readonly AgreementReason[] = ['URGENT', 'BULKY', 'BAD_WEATHER', 'OUT_OF_PRICE_RANGE', 'OTHER'];
export const REASON_NOTE_MAX = 200;
export const CUSTOMER_PROPOSED_FEE_NOTE = 'Khách tự nguyện đề xuất phí giao khi đặt đơn';

export function isCustomerProposedFee(reasonNote: string | null, order: { readonly feeQuoteVnd?: number | null; readonly feeEstimateVnd: number | null }, agreedFeeVnd: number): boolean {
  return reasonNote === CUSTOMER_PROPOSED_FEE_NOTE && order.feeQuoteVnd != null && order.feeEstimateVnd !== null && order.feeEstimateVnd > order.feeQuoteVnd && order.feeEstimateVnd === agreedFeeVnd;
}

export interface Agreement {
  readonly agreementId: string;
  readonly deliveryId: string;
  readonly feeMode: FeeMode;
  readonly payer: FeePayer;
  readonly status: AgreementStatus;
  readonly baseFeeVnd: number | null;
  readonly addressFeeVnd?: number | null;
  readonly basePolicyVersionNo: number | null;
  readonly reasonCode: AgreementReason | null;
  readonly reasonNote: string | null;
  readonly proposedFeeVnd: number | null;
  readonly counterFeeVnd: number | null;
  readonly counterBy: string | null;
  readonly boundDriverId: string | null;
  readonly pendingFeeVnd: number | null;
  readonly pendingSource: 'PROPOSAL' | 'COUNTER' | null;
  readonly revisionFeeVnd: number | null;
  readonly revisionBy: string | null;
  readonly finalFeeVnd: number | null;
  readonly expiresAtMs: number;
  readonly answerExpiresAtMs: number | null;
  readonly version: number;
  readonly createdBy: string;
  readonly createdAtMs: number;
  readonly updatedAtMs: number;
  readonly lockedAtMs: number | null;
}

export type AgreementAction =
  | { readonly type: 'DRIVER_ACCEPT'; readonly driverId: string }
  | { readonly type: 'DRIVER_SKIP'; readonly driverId: string }
  | { readonly type: 'COUNTER'; readonly driverId: string; readonly amountVnd: number; readonly answerExpiresAtMs?: number }
  | { readonly type: 'SHOP_ACCEPT_COUNTER' }
  | { readonly type: 'SHOP_REJECT_COUNTER' }
  | { readonly type: 'CUSTOMER_CONFIRM'; readonly approve: boolean }
  | { readonly type: 'EXPIRE_ANSWER' }
  | { readonly type: 'HOLDER_LEFT'; readonly driverId: string }
  | { readonly type: 'ADDRESS_FEE'; readonly amountVnd: number }
  | { readonly type: 'ADDRESS_FEE_REVISE'; readonly amountVnd: number; readonly driverId: string }
  | { readonly type: 'LOCK' }
  | { readonly type: 'ADMIN_ADJUST'; readonly amountVnd: number; readonly reason: string }
  | { readonly type: 'EXTEND_DEADLINE'; readonly newExpiresAtMs: number };

export type EventType =
  | 'STANDARD_CREATED'
  | 'PROPOSED'
  | 'DRIVER_ACCEPTED'
  | 'DRIVER_SKIPPED'
  | 'COUNTERED'
  | 'COUNTER_ACCEPTED'
  | 'COUNTER_REJECTED'
  | 'CUSTOMER_CONFIRMED'
  | 'CUSTOMER_DECLINED'
  | 'COUNTER_EXPIRED'
  | 'COUNTER_WITHDRAWN'
  | 'FEE_REVERTED'
  | 'ADDRESS_FEE_APPLIED'
  | 'ADDRESS_FEE_REVISED'
  | 'EXPIRED'
  | 'LOCKED'
  | 'ADMIN_ADJUSTED'
  | 'DEADLINE_EXTENDED';

export type RefusalCode =
  | 'INVALID_STATE'
  | 'AMOUNT_INVALID'
  | 'COUNTER_SAME_AS_PROPOSAL'
  | 'COUNTER_ALREADY_REJECTED'
  | 'REASON_REQUIRED'
  | 'DEADLINE_NOT_LATER'
  | 'ANSWER_NOT_DUE';

export type AgreementPatch = Partial<
  Pick<
    Agreement,
    'status' | 'proposedFeeVnd' | 'counterFeeVnd' | 'counterBy' | 'boundDriverId' | 'pendingFeeVnd' | 'pendingSource' | 'revisionFeeVnd' | 'revisionBy' | 'finalFeeVnd' | 'expiresAtMs' | 'answerExpiresAtMs' | 'lockedAtMs'
  >
>;

export type Transition =
  | {
      readonly kind: 'ok';
      readonly patch: AgreementPatch | null;
      readonly eventType: EventType;
      readonly amountVnd: number | null;
      readonly reason: string | null;
      readonly driverId: string | null;
    }
  | { readonly kind: 'expire' }
  | { readonly kind: 'answer_expired' }
  | { readonly kind: 'refused'; readonly code: RefusalCode };

export const isValidAmount = (value: unknown): value is number => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 && value <= MAX_FEE_VND;

export function needsCustomerConsent(agreement: Agreement, amountVnd: number): boolean {
  return agreement.payer === 'CUSTOMER' && agreement.feeMode === 'AGREED' && (agreement.baseFeeVnd === null || amountVnd !== agreement.baseFeeVnd);
}

const OPEN: readonly AgreementStatus[] = ['PROPOSED', 'COUNTERED', 'AWAITING_CUSTOMER'];
const NO_COUNTER = { counterFeeVnd: null, counterBy: null } as const;
const NO_PENDING = { pendingFeeVnd: null, pendingSource: null } as const;
const NO_ANSWER_CLOCK = { answerExpiresAtMs: null } as const;
const NO_REVISION = { revisionFeeVnd: null, revisionBy: null } as const;

export const revisionIsPending = (agreement: Pick<Agreement, 'status' | 'revisionFeeVnd'>): boolean => agreement.status === 'ACCEPTED' && agreement.revisionFeeVnd !== null;

export const originalFeeOf = (agreement: Pick<Agreement, 'feeMode' | 'baseFeeVnd' | 'addressFeeVnd' | 'proposedFeeVnd'>): number | null => (agreement.feeMode === 'STANDARD' ? agreement.addressFeeVnd ?? agreement.baseFeeVnd : agreement.proposedFeeVnd);

export function holderLeftEffect(agreement: Agreement, driverId: string): { readonly withdrawn: boolean; readonly revert: boolean; readonly original: number | null } {
  const original = originalFeeOf(agreement);
  return {
    withdrawn: revisionIsPending(agreement) && agreement.revisionBy === driverId,
    revert: agreement.status === 'ACCEPTED' && agreement.boundDriverId === driverId && agreement.finalFeeVnd !== null && original !== null && agreement.finalFeeVnd !== original,
    original,
  };
}

export const answerIsWaiting = (agreement: Pick<Agreement, 'status' | 'pendingSource' | 'revisionFeeVnd'>): boolean =>
  agreement.status === 'COUNTERED' || (agreement.status === 'AWAITING_CUSTOMER' && agreement.pendingSource === 'COUNTER') || revisionIsPending(agreement);

export const answerIsDue = (agreement: Agreement, nowMs: number): boolean => answerIsWaiting(agreement) && agreement.answerExpiresAtMs !== null && nowMs >= agreement.answerExpiresAtMs;

export const answerDeadline = (nowMs: number, answerMinutes: number, searchExpiresAtMs: number): number => Math.min(nowMs + answerMinutes * 60_000, searchExpiresAtMs);

export const rejectedKey = (driverId: string, amountVnd: number): string => `${driverId}:${String(amountVnd)}`;

export function applyAgreementAction(agreement: Agreement, action: AgreementAction, nowMs: number, rejected: ReadonlySet<string> = new Set()): Transition {
  if (OPEN.includes(agreement.status) && nowMs >= agreement.expiresAtMs && action.type !== 'EXTEND_DEADLINE') {
    return { kind: 'expire' };
  }
  if (action.type === 'EXPIRE_ANSWER') {
    if (!answerIsDue(agreement, nowMs)) {
      return { kind: 'refused', code: 'ANSWER_NOT_DUE' };
    }
    if (revisionIsPending(agreement)) {
      return { kind: 'ok', patch: { ...NO_REVISION, ...NO_ANSWER_CLOCK }, eventType: 'COUNTER_EXPIRED', amountVnd: agreement.revisionFeeVnd, reason: null, driverId: agreement.revisionBy };
    }
    return agreement.status === 'COUNTERED'
      ? { kind: 'ok', patch: { status: 'PROPOSED', ...NO_COUNTER, ...NO_ANSWER_CLOCK }, eventType: 'COUNTER_EXPIRED', amountVnd: agreement.counterFeeVnd, reason: null, driverId: agreement.counterBy }
      : { kind: 'ok', patch: { status: 'PROPOSED', boundDriverId: null, ...NO_PENDING, ...NO_ANSWER_CLOCK }, eventType: 'COUNTER_EXPIRED', amountVnd: agreement.pendingFeeVnd, reason: null, driverId: agreement.boundDriverId };
  }
  if (answerIsDue(agreement, nowMs) && action.type !== 'EXTEND_DEADLINE' && action.type !== 'HOLDER_LEFT' && action.type !== 'ADDRESS_FEE' && action.type !== 'ADDRESS_FEE_REVISE') {
    return { kind: 'answer_expired' };
  }
  const refuse = (code: RefusalCode): Transition => ({ kind: 'refused', code });
  const ok = (patch: AgreementPatch | null, eventType: EventType, amountVnd: number | null = null, driverId: string | null = null, reason: string | null = null): Transition => ({
    kind: 'ok',
    patch,
    eventType,
    amountVnd,
    reason,
    driverId,
  });
  const settle = (amount: number, driverId: string, source: 'PROPOSAL' | 'COUNTER', accepted: EventType): Transition =>
    needsCustomerConsent(agreement, amount) && !(source === 'PROPOSAL' && agreement.reasonNote === CUSTOMER_PROPOSED_FEE_NOTE)
      ? ok({ status: 'AWAITING_CUSTOMER', pendingFeeVnd: amount, pendingSource: source, boundDriverId: driverId, ...NO_COUNTER }, accepted, amount, driverId)
      : ok({ status: 'ACCEPTED', finalFeeVnd: amount, boundDriverId: driverId, ...NO_COUNTER, ...NO_PENDING, ...NO_ANSWER_CLOCK }, accepted, amount, driverId);

  switch (action.type) {
    case 'HOLDER_LEFT': {
      const { withdrawn, revert, original } = holderLeftEffect(agreement, action.driverId);
      if (!withdrawn && !revert) {
        return refuse('INVALID_STATE');
      }
      const dropRevision = withdrawn ? { ...NO_REVISION, ...NO_ANSWER_CLOCK } : {};
      if (!revert) {
        return ok({ ...dropRevision }, 'COUNTER_WITHDRAWN', agreement.revisionFeeVnd, action.driverId);
      }
      return agreement.feeMode === 'AGREED'
        ? ok({ status: 'PROPOSED', boundDriverId: null, finalFeeVnd: null, ...NO_PENDING, ...NO_COUNTER, ...dropRevision }, 'FEE_REVERTED', agreement.finalFeeVnd, action.driverId)
        : ok({ boundDriverId: null, finalFeeVnd: original, ...dropRevision }, 'FEE_REVERTED', agreement.finalFeeVnd, action.driverId);
    }
    case 'ADDRESS_FEE': {
      if (agreement.feeMode !== 'AGREED') {
        return refuse('INVALID_STATE');
      }
      if (!isValidAmount(action.amountVnd)) {
        return refuse('AMOUNT_INVALID');
      }
      if (agreement.status !== 'ACCEPTED' && !OPEN.includes(agreement.status)) {
        return refuse('INVALID_STATE');
      }
      return ok(
        { status: 'PROPOSED', proposedFeeVnd: action.amountVnd, boundDriverId: null, finalFeeVnd: null, ...NO_PENDING, ...NO_COUNTER, ...NO_REVISION, ...NO_ANSWER_CLOCK },
        'ADDRESS_FEE_APPLIED',
        action.amountVnd,
        agreement.boundDriverId,
      );
    }
    case 'ADDRESS_FEE_REVISE': {
      if (agreement.feeMode !== 'AGREED' || agreement.status !== 'ACCEPTED' || agreement.finalFeeVnd === null) {
        return refuse('INVALID_STATE');
      }
      if (!isValidAmount(action.amountVnd)) {
        return refuse('AMOUNT_INVALID');
      }
      return ok({ finalFeeVnd: action.amountVnd, boundDriverId: action.driverId, ...NO_REVISION, ...NO_ANSWER_CLOCK }, 'ADDRESS_FEE_REVISED', action.amountVnd, action.driverId);
    }
    case 'DRIVER_ACCEPT':
      if (agreement.feeMode !== 'AGREED' || agreement.status !== 'PROPOSED' || agreement.proposedFeeVnd === null) {
        return refuse('INVALID_STATE');
      }
      return settle(agreement.proposedFeeVnd, action.driverId, 'PROPOSAL', 'DRIVER_ACCEPTED');
    case 'DRIVER_SKIP':
      if (agreement.feeMode !== 'AGREED' || (agreement.status !== 'PROPOSED' && agreement.status !== 'COUNTERED')) {
        return refuse('INVALID_STATE');
      }
      return ok(null, 'DRIVER_SKIPPED', null, action.driverId);
    case 'COUNTER':
      if (agreement.status === 'ACCEPTED') {
        if (agreement.revisionFeeVnd !== null || agreement.finalFeeVnd === null) {
          return refuse('INVALID_STATE');
        }
        if (!isValidAmount(action.amountVnd)) {
          return refuse('AMOUNT_INVALID');
        }
        if (action.amountVnd === agreement.finalFeeVnd) {
          return refuse('COUNTER_SAME_AS_PROPOSAL');
        }
        if (rejected.has(rejectedKey(action.driverId, action.amountVnd))) {
          return refuse('COUNTER_ALREADY_REJECTED');
        }
        return ok(
          { revisionFeeVnd: action.amountVnd, revisionBy: action.driverId, answerExpiresAtMs: Math.min(action.answerExpiresAtMs ?? agreement.expiresAtMs, agreement.expiresAtMs) },
          'COUNTERED',
          action.amountVnd,
          action.driverId,
        );
      }
      if (agreement.feeMode !== 'AGREED' || agreement.status !== 'PROPOSED') {
        return refuse('INVALID_STATE');
      }
      if (!isValidAmount(action.amountVnd)) {
        return refuse('AMOUNT_INVALID');
      }
      if (action.amountVnd === agreement.proposedFeeVnd) {
        return refuse('COUNTER_SAME_AS_PROPOSAL');
      }
      if (rejected.has(rejectedKey(action.driverId, action.amountVnd))) {
        return refuse('COUNTER_ALREADY_REJECTED');
      }
      return ok(
        { status: 'COUNTERED', counterFeeVnd: action.amountVnd, counterBy: action.driverId, answerExpiresAtMs: Math.min(action.answerExpiresAtMs ?? agreement.expiresAtMs, agreement.expiresAtMs) },
        'COUNTERED',
        action.amountVnd,
        action.driverId,
      );
    case 'SHOP_ACCEPT_COUNTER':
      if (revisionIsPending(agreement) && agreement.revisionFeeVnd !== null && agreement.revisionBy !== null) {
        return ok({ finalFeeVnd: agreement.revisionFeeVnd, boundDriverId: agreement.revisionBy, ...NO_REVISION, ...NO_ANSWER_CLOCK }, 'COUNTER_ACCEPTED', agreement.revisionFeeVnd, agreement.revisionBy);
      }
      if (agreement.status !== 'COUNTERED' || agreement.counterFeeVnd === null || agreement.counterBy === null) {
        return refuse('INVALID_STATE');
      }
      return settle(agreement.counterFeeVnd, agreement.counterBy, 'COUNTER', 'COUNTER_ACCEPTED');
    case 'SHOP_REJECT_COUNTER':
      if (revisionIsPending(agreement)) {
        return ok({ ...NO_REVISION, ...NO_ANSWER_CLOCK }, 'COUNTER_REJECTED', agreement.revisionFeeVnd, agreement.revisionBy);
      }
      if (agreement.status !== 'COUNTERED' || agreement.counterFeeVnd === null) {
        return refuse('INVALID_STATE');
      }
      return ok({ status: 'PROPOSED', ...NO_COUNTER, ...NO_ANSWER_CLOCK }, 'COUNTER_REJECTED', agreement.counterFeeVnd, agreement.counterBy);
    case 'CUSTOMER_CONFIRM':
      if (agreement.status !== 'AWAITING_CUSTOMER' || agreement.pendingFeeVnd === null) {
        return refuse('INVALID_STATE');
      }
      if (action.approve) {
        return ok({ status: 'ACCEPTED', finalFeeVnd: agreement.pendingFeeVnd, ...NO_PENDING, ...NO_ANSWER_CLOCK }, 'CUSTOMER_CONFIRMED', agreement.pendingFeeVnd, agreement.boundDriverId);
      }
      return agreement.pendingSource === 'COUNTER'
        ? ok({ status: 'PROPOSED', boundDriverId: null, ...NO_PENDING, ...NO_ANSWER_CLOCK }, 'CUSTOMER_DECLINED', agreement.pendingFeeVnd, agreement.boundDriverId)
        : ok({ status: 'DECLINED', ...NO_PENDING, ...NO_ANSWER_CLOCK }, 'CUSTOMER_DECLINED', agreement.pendingFeeVnd, agreement.boundDriverId);
    case 'LOCK':
      if (agreement.status !== 'ACCEPTED' || agreement.revisionFeeVnd !== null) {
        return refuse('INVALID_STATE');
      }
      return ok({ status: 'LOCKED', lockedAtMs: nowMs }, 'LOCKED', agreement.finalFeeVnd, agreement.boundDriverId);
    case 'ADMIN_ADJUST': {
      if (agreement.status !== 'LOCKED') {
        return refuse('INVALID_STATE');
      }
      if (!isValidAmount(action.amountVnd) || action.amountVnd === agreement.finalFeeVnd) {
        return refuse('AMOUNT_INVALID');
      }
      const reason = action.reason.normalize('NFC').trim();
      if (reason === '' || [...reason].length > REASON_NOTE_MAX) {
        return refuse('REASON_REQUIRED');
      }
      return ok({ finalFeeVnd: action.amountVnd }, 'ADMIN_ADJUSTED', action.amountVnd, agreement.boundDriverId, reason);
    }
    case 'EXTEND_DEADLINE':
      if (!OPEN.includes(agreement.status)) {
        return refuse('INVALID_STATE');
      }
      return action.newExpiresAtMs > agreement.expiresAtMs ? ok({ expiresAtMs: action.newExpiresAtMs }, 'DEADLINE_EXTENDED') : refuse('DEADLINE_NOT_LATER');
  }
}

export function feeAllowsAssignment(agreement: Agreement, driverId: string): boolean {
  if ((agreement.status !== 'ACCEPTED' && agreement.status !== 'LOCKED') || agreement.revisionFeeVnd !== null) {
    return false;
  }
  return agreement.boundDriverId === driverId || (agreement.finalFeeVnd !== null && agreement.finalFeeVnd === originalFeeOf(agreement));
}

export function offeredFeeVnd(agreement: Agreement): number | null {
  if (revisionIsPending(agreement)) {
    return agreement.revisionFeeVnd;
  }
  return agreement.status === 'COUNTERED' ? agreement.counterFeeVnd : agreement.pendingFeeVnd;
}
