import { describe, expect, it, jest } from '@jest/globals';
import { ShipperSelfService } from './shipper-self-service';

const principal = { userId: 'user-1', sessionId: 'session-1', activeRole: 'DRIVER', phoneNormalized: '+84900000000' };
const driver = { driverId: 'driver-1', status: 'ACTIVE', reviewState: 'APPROVED', fullName: 'Nguyễn Văn A', plateNumber: '29A-1', version: 1, acceptingDeliveries: false };
const bankInput = { expectedVersion: 1, bank: { code: 'VCB', name: 'Vietcombank' }, accountNumber: '0123456789', accountHolder: 'NGUYEN VAN A', verificationToken: 'token' };

function harness(current?: { verificationState: string; accountNumber: string }) {
  const stored = current === undefined ? undefined : { bankCode: 'VCB', accountHolder: bankInput.accountHolder, ...current };
  const banks = {
    find: jest.fn(async () => stored),
    upsertUnverified: jest.fn(async () => undefined),
    markVerified: jest.fn(async () => undefined),
    resetToUnverified: jest.fn(async () => undefined),
  };
  const service = new ShipperSelfService(
    {} as never,
    { execute: async (_request: unknown, work: (context: unknown) => Promise<{ payload: unknown }>) => work({}) } as never,
    { lock: async () => ({ userId: principal.userId }) } as never,
    { lockByUserId: async () => driver, update: async () => ({ ...driver, version: 2 }) } as never,
    banks as never,
    { append: async () => undefined } as never,
    { build: async () => ({ readiness: { can_accept: false } }) } as never,
    {} as never,
    { append: async () => undefined } as never,
    { append: async () => undefined } as never,
    { openWithdrawalCountOfDriver: async () => 0 } as never,
    { current: async () => undefined } as never,
    { hasActiveWork: async () => false } as never,
    { bankBindingDigest: () => 'digest', spendBankProof: async () => undefined } as never,
  );
  return { service, banks };
}

describe('ShipperSelfService bank verification (#592)', () => {
  it('does not verify a new account because the holder matches the editable profile name', async () => {
    const { service, banks } = harness();
    await service.saveBank(principal, bankInput, 'key', 'request');
    expect(banks.upsertUnverified).toHaveBeenCalledTimes(1);
    expect(banks.markVerified).not.toHaveBeenCalled();
  });

  it('does not verify an existing UNVERIFIED account saved again with a matching holder', async () => {
    const { service, banks } = harness({ verificationState: 'UNVERIFIED', accountNumber: bankInput.accountNumber });
    await service.saveBank(principal, bankInput, 'key', 'request');
    expect(banks.upsertUnverified).not.toHaveBeenCalled();
    expect(banks.markVerified).not.toHaveBeenCalled();
  });

  it('takes VERIFIED away when the profile name changes', async () => {
    const { service, banks } = harness({ verificationState: 'VERIFIED', accountNumber: bankInput.accountNumber });
    await service.updateProfile(principal, { expectedVersion: 1, fullName: 'Trần Thị B', plateNumber: driver.plateNumber }, 'key', 'request');
    expect(banks.resetToUnverified).toHaveBeenCalledTimes(1);
    expect(banks.markVerified).not.toHaveBeenCalled();
  });
});
