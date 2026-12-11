import { describe, expect, it, jest } from '@jest/globals';
import { ShopWithdrawalService } from './shop-withdrawal-service';

const principal = { userId: 'user-1', sessionId: 'session-1', activeRole: 'SHOP', phoneNormalized: '+84900000000' };
const input = { bank: { code: 'VCB', name: 'Vietcombank' }, accountNumber: '0123456789', accountHolder: 'NGUYEN VAN QUAN', verificationToken: 'token' };

function harness(current?: { verificationState: string; accountNumber: string }) {
  const stored = current === undefined ? undefined : { bankCode: 'VCB', bankName: 'Vietcombank', accountHolder: input.accountHolder, ...current };
  const upsertUnverified = jest.fn(async () => ({ bankCode: 'VCB', bankName: 'Vietcombank', accountNumber: input.accountNumber, accountHolder: input.accountHolder, verificationState: 'UNVERIFIED' }));
  const markVerified = jest.fn(async () => undefined);
  const audit = jest.fn(async () => undefined);
  const service = new ShopWithdrawalService(
    {} as never,
    { execute: async (_request: unknown, work: (context: unknown) => Promise<{ payload: unknown }>) => work({}) } as never,
    { shopWriter: async () => ({ actor: { userId: principal.userId }, shop: { shopId: 'shop-1' } }) } as never,
    {} as never,
    { find: async () => stored, upsertUnverified, markVerified } as never,
    { openCount: async () => 0 } as never,
    {} as never,
    { bankBindingDigest: () => 'digest', spendBankProof: async () => undefined } as never,
    { append: audit } as never,
    { append: async () => undefined } as never,
  );
  return { service, upsertUnverified, markVerified, audit };
}

const stateOf = (payload: Record<string, unknown>): unknown => (payload.bank as { verification_state: unknown }).verification_state;

describe('ShopWithdrawalService.saveBank verification (#592)', () => {
  it('leaves a new account waiting for an Administrator even when the holder looks like the owner name', async () => {
    const { service, upsertUnverified, markVerified } = harness();
    const payload = await service.saveBank(principal, input, 'key', 'request');
    expect(stateOf(payload)).toBe('UNVERIFIED');
    expect(upsertUnverified).toHaveBeenCalledTimes(1);
    expect(markVerified).not.toHaveBeenCalled();
  });

  it('puts a changed account back to UNVERIFIED', async () => {
    const { service, markVerified } = harness({ verificationState: 'VERIFIED', accountNumber: '999' });
    expect(stateOf(await service.saveBank(principal, input, 'key', 'request'))).toBe('UNVERIFIED');
    expect(markVerified).not.toHaveBeenCalled();
  });

  it.each(['VERIFIED', 'UNVERIFIED', 'REJECTED'])('does not touch an unchanged %s account', async (verificationState) => {
    const { service, upsertUnverified, markVerified, audit } = harness({ verificationState, accountNumber: input.accountNumber });
    expect(stateOf(await service.saveBank(principal, input, 'key', 'request'))).toBe(verificationState);
    expect(upsertUnverified).not.toHaveBeenCalled();
    expect(markVerified).not.toHaveBeenCalled();
    expect(audit).not.toHaveBeenCalled();
  });
});
