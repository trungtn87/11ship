import { computeShippingFee, FeePolicy } from './shipping-fee-policy';

export type UnpricedReason = 'POLICY_NOT_CONFIGURED' | 'ROUTE_DATA_UNAVAILABLE' | 'OUT_OF_PRICE_RANGE';

export interface PolicySnapshot {
  readonly versionNo: number;
  readonly policy: FeePolicy;
}

export type QuoteOutcome =
  | { readonly status: 'PRICED'; readonly feeVnd: number; readonly distanceM: number; readonly policyVersionNo: number; readonly band: number }
  | { readonly status: 'UNPRICED'; readonly feeVnd: null; readonly reason: UnpricedReason };

export function evaluateQuote(snapshot: PolicySnapshot | null, distanceM: number | null | undefined): QuoteOutcome {
  if (snapshot === null) {
    return { status: 'UNPRICED', feeVnd: null, reason: 'POLICY_NOT_CONFIGURED' };
  }
  if (typeof distanceM !== 'number' || !Number.isFinite(distanceM) || distanceM < 0) {
    return { status: 'UNPRICED', feeVnd: null, reason: 'ROUTE_DATA_UNAVAILABLE' };
  }
  const result = computeShippingFee(snapshot.policy, distanceM);
  if (result.status === 'OUT_OF_PRICE_RANGE') {
    return { status: 'UNPRICED', feeVnd: null, reason: 'OUT_OF_PRICE_RANGE' };
  }
  return { status: 'PRICED', feeVnd: result.feeVnd, distanceM, policyVersionNo: snapshot.versionNo, band: result.band };
}

export interface QuoteSnapshot {
  readonly policyVersionNo: number;
  readonly expiresAtMs: number;
  readonly pickupKey: string;
  readonly dropoffKey: string;
}

export type QuoteRecheck = 'VALID' | 'EXPIRED' | 'POLICY_CHANGED' | 'LOCATION_CHANGED';

export function recheckQuote(quote: QuoteSnapshot, nowMs: number, current: { policyVersionNo: number | null; pickupKey: string; dropoffKey: string }): QuoteRecheck {
  if (nowMs >= quote.expiresAtMs) {
    return 'EXPIRED';
  }
  if (quote.pickupKey !== current.pickupKey || quote.dropoffKey !== current.dropoffKey) {
    return 'LOCATION_CHANGED';
  }
  if (current.policyVersionNo !== quote.policyVersionNo) {
    return 'POLICY_CHANGED';
  }
  return 'VALID';
}
