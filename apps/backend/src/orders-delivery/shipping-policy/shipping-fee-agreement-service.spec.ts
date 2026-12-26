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
