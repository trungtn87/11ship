import { describe, expect, it, jest } from '@jest/globals';
import { AccountErasureService } from './account-erasure-service';

// The owner's erasure (OTP flow) is refused while a shop the account owns still holds money, owes arrears or an unsettled monthly fee, or has a withdrawal in progress.

const USER = { userId: '11111111-1111-4111-8111-111111111111', phoneNormalized: '+84900000001' } as never;
const ctx = {} as never;

function service(open: boolean) {
  const requestOtp = jest.fn(async () => ({ verification_id: 'v', expires_in_seconds: 300, resend_after_seconds: 60 }));
  const deps = [
    { withTransaction: async (fn: (c: unknown) => unknown) => fn(ctx) },
    { lockOrdinary: async () => ({ userId: 'u', status: 'ACTIVE' }) },
    { activeWork: async () => [], shopWalletsOpen: async () => ({ open }) },
    { requestOtp },
    { limits: async () => ({ withdrawMinVnd: 10_000 }) },
    { driverIdOf: async () => undefined },
    {},
    {},
    {},
  ];
  return { svc: new (AccountErasureService as unknown as new (...args: unknown[]) => AccountErasureService)(...deps), requestOtp };
}

describe('account erasure and the shop wallet', () => {
  it('names the shop wallet in the pre-check and sends no code', async () => {
    const { svc, requestOtp } = service(true);
    await expect(svc.precheck(USER)).resolves.toEqual({ kind: 'BLOCKED', blockers: [{ code: 'SHOP_WALLET_OPEN' }] });
    await expect(svc.requestCode(USER, { forfeitVnd: 0n, acceptForfeit: false } as never, '1.2.3.4')).rejects.toMatchObject({ code: 'SHOP_WALLET_NOT_SETTLED', status: 409 });
    expect(requestOtp).not.toHaveBeenCalled();
  });

  it('a settled shop wallet leaves the pre-check READY', async () => {
    const { svc } = service(false);
    await expect(svc.precheck(USER)).resolves.toMatchObject({ kind: 'READY' });
  });
});
