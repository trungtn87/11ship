import { describe, expect, it } from '@jest/globals';
import { CUSTOMER_PROPOSED_FEE_NOTE } from './shipping-fee-agreement';
import { ShippingFeeAgreementService } from './shipping-fee-agreement-service';

function rig() {
  const inserted: Array<Record<string, unknown>> = [];
  const repo = {
    insert: async (_c: unknown, row: Record<string, unknown>) => {
      inserted.push(row);
      throw new Error('stop after insert');
    },
  };
  const policies = { active: async () => null };
  const service = new ShippingFeeAgreementService(repo as never, policies as never, {} as never, {} as never);
  return { service, inserted };
}

const base = { deliveryId: 'd', payer: 'CUSTOMER' as const, distanceM: null, createdBy: 'u', expiresAtMs: 2_000_000, requestId: 'r', nowMs: 1_000_000, reasonCode: 'OTHER' as const, proposedFeeVnd: 20_000 };

describe('ShippingFeeAgreementService.createAgreed customer-proposed marker', () => {
  it('refuses the reserved note when the caller did not come through the customer-raised path', async () => {
    const { service, inserted } = rig();
    const out = await service.createAgreed({} as never, { ...base, reasonNote: CUSTOMER_PROPOSED_FEE_NOTE });
    expect(out).toEqual({ kind: 'refused', code: 'PROPOSAL_INVALID' });
    expect(inserted).toEqual([]);
  });

  it('refuses the reserved note even with different case spacing normalisation', async () => {
    const { service, inserted } = rig();
    const out = await service.createAgreed({} as never, { ...base, reasonNote: `  ${CUSTOMER_PROPOSED_FEE_NOTE}  ` });
    expect(out).toEqual({ kind: 'refused', code: 'PROPOSAL_INVALID' });
    expect(inserted).toEqual([]);
  });

  it('stores the reserved note only when the server marks the proposal as the customer own', async () => {
    const { service, inserted } = rig();
    await expect(service.createAgreed({} as never, { ...base, reasonNote: 'bất kỳ', customerProposed: true })).rejects.toThrow('stop after insert');
    expect(inserted[0]).toMatchObject({ reasonNote: CUSTOMER_PROPOSED_FEE_NOTE, proposedFeeVnd: 20_000, payer: 'CUSTOMER' });
  });
});

describe('ShippingFeeAgreementService.act trusts the customer-proposed note only when the order shows it', () => {
  const agreement = {
    agreementId: 'a', deliveryId: 'd', feeMode: 'AGREED', payer: 'CUSTOMER', status: 'PROPOSED', baseFeeVnd: 15_000, basePolicyVersionNo: 1,
    reasonCode: 'OTHER', reasonNote: CUSTOMER_PROPOSED_FEE_NOTE, proposedFeeVnd: 20_000, counterFeeVnd: null, counterBy: null, boundDriverId: null,
    pendingFeeVnd: null, pendingSource: null, finalFeeVnd: null, expiresAtMs: 9_000_000, version: 1, revisionFeeVnd: null, revisionBy: null,
    revisionPreviousFeeVnd: null, answerExpiresAtMs: null, createdBy: 'u',
  };
  async function accept(orderFee: { feeQuoteVnd: number | null; feeEstimateVnd: number | null } | undefined) {
    const updates: Array<Record<string, unknown>> = [];
    const repo = {
      lock: async () => agreement,
      eventByRequest: async () => undefined,
      rejectedCounters: async () => new Set<string>(),
      orderFeeOfDelivery: async () => orderFee,
      update: async (_c: unknown, _id: string, patch: Record<string, unknown>) => (updates.push(patch), { ...agreement, ...patch, version: 2 }),
      appendEvent: async () => undefined,
    };
    const drivers = { findById: async () => ({ driverId: 'drv', userId: 'du' }) };
    const service = new ShippingFeeAgreementService(repo as never, {} as never, drivers as never, {} as never);
    const outcome = await service.act({} as never, { agreementId: 'a', expectedVersion: 1, requestId: 'r', nowMs: 1_000_000, action: { type: 'DRIVER_ACCEPT', driverId: 'drv' } } as never);
    expect(outcome.kind).toBe('ok');
    return updates[0];
  }

  it('settles at once when the order really carries a fee the customer raised', async () => {
    expect(await accept({ feeQuoteVnd: 15_000, feeEstimateVnd: 20_000 })).toMatchObject({ status: 'ACCEPTED', finalFeeVnd: 20_000 });
  });

  it.each([
    ['an older agreement whose shop typed the note on an order the customer never raised', { feeQuoteVnd: 15_000, feeEstimateVnd: 15_000 }],
    ['an order whose fee differs from the agreement', { feeQuoteVnd: 15_000, feeEstimateVnd: 25_000 }],
    ['an order without a recorded quote', { feeQuoteVnd: null, feeEstimateVnd: 20_000 }],
    ['an agreement with no order behind it', undefined],
  ])('still asks the customer for %s', async (_name, fee) => {
    expect(await accept(fee)).toMatchObject({ status: 'AWAITING_CUSTOMER', pendingFeeVnd: 20_000 });
  });
});
