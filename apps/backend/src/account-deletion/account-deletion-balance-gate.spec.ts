import { describe, expect, it, jest } from '@jest/globals';
import { AccountDeletionService, mayRequestDeletion } from './account-deletion-service';

// Regression: a Shipper with money left in the wallet and no verified bank account must not be locked for deletion (the money would have no way out).

const USER_ID = '11111111-1111-4111-8111-111111111111';
const DRIVER_ID = '22222222-2222-4222-8222-222222222222';
const WALLET_ID = '44444444-4444-4444-8444-444444444444';
const KEY = '33333333-3333-4333-8333-333333333333';
const PHONE = '+84900000001';
const PASSWORD = 'correct-horse';
const ctx = {} as never;

function service(options: { balanceVnd: bigint; bank?: { verificationState: string }; hasDriver?: boolean }) {
  const disable = jest.fn(async () => ({ version: 2, revokedSessions: 0 }));
  // The order in which the gate takes its locks and reads: the driver row, the wallet row, then the bank account (ADR-004).
  const order: string[] = [];
  const user = { userId: USER_ID, phone: PHONE, passwordHash: 'hash', accountOrigin: 'PHONE_VERIFIED', status: 'ACTIVE' };
  const deps = {
    transactions: { withTransaction: async (fn: (c: unknown) => unknown) => fn(ctx) },
    limiter: { reserve: async () => undefined },
    executor: { execute: async (_o: unknown, fn: (c: unknown) => Promise<{ status: number; payload: unknown }>) => ({ ...(await fn(ctx)), replayed: false }) },
    users: {
      findByPhone: async () => user,
      lockById: async () => user,
      deleteRequestState: async () => ({ requested: false }),
    },
    accounts: {
      lockOrdinary: async () => ({ userId: USER_ID, status: 'ACTIVE', lockReason: null, version: 1 }),
      disable,
    },
    audit: { append: async () => undefined },
    outbox: { append: async () => undefined },
    hasher: { verify: async () => true, verifyAgainstDummy: async () => false },
    originPolicy: { allows: () => true },
    drivers: {
      lockByUserId: async () => {
        order.push('lock driver');
        return options.hasDriver === false ? undefined : { driverId: DRIVER_ID };
      },
    },
    driverBanks: {
      find: async () => {
        order.push('read bank');
        return options.bank;
      },
    },
    money: {
      lockWalletOfDriver: async () => {
        order.push('lock wallet');
        return { walletId: WALLET_ID, balanceVnd: options.balanceVnd, heldVnd: 0n, version: '1' };
      },
    },
  };
  const svc = new (AccountDeletionService as unknown as new (...args: unknown[]) => AccountDeletionService)(
    deps.transactions, deps.limiter, deps.executor, deps.users, deps.accounts, deps.audit, deps.outbox, deps.hasher, deps.originPolicy, deps.drivers, deps.driverBanks, deps.money,
  );
  return { svc, disable, order };
}

const confirm = (svc: AccountDeletionService) => svc.confirm({ phoneNormalized: PHONE, password: PASSWORD }, KEY, 'req-1', 'client-1');

describe('account deletion refuses while money has no way out (regression)', () => {
  it('balance above zero and no bank account: refused with its own code, and nothing is locked', async () => {
    const { svc, disable } = service({ balanceVnd: 50000n });
    await expect(confirm(svc)).rejects.toMatchObject({ code: 'ACCOUNT_DELETE_BALANCE_REMAINS', status: 409 });
    expect(disable).not.toHaveBeenCalled();
  });

  it('balance above zero and the bank account not verified (unverified or rejected): refused', async () => {
    for (const state of ['UNVERIFIED', 'REJECTED']) {
      const { svc, disable } = service({ balanceVnd: 50000n, bank: { verificationState: state } });
      await expect(confirm(svc)).rejects.toMatchObject({ code: 'ACCOUNT_DELETE_BALANCE_REMAINS' });
      expect(disable).not.toHaveBeenCalled();
    }
  });

  it('the balance is read only under the driver and wallet locks, in that order, before the bank account', async () => {
    const { svc, order } = service({ balanceVnd: 0n });
    await confirm(svc);
    expect(order).toEqual(['lock driver', 'lock wallet', 'read bank']);
  });

  it('balance zero and no bank account: deletion request goes on as before (locked)', async () => {
    const { svc, disable } = service({ balanceVnd: 0n });
    await expect(confirm(svc)).resolves.toMatchObject({ status: 200, payload: { result: 'LOCKED' } });
    expect(disable).toHaveBeenCalledTimes(1);
  });

  it('balance above zero but a verified bank account: deletion request goes on as before (locked)', async () => {
    const { svc, disable } = service({ balanceVnd: 50000n, bank: { verificationState: 'VERIFIED' } });
    await expect(confirm(svc)).resolves.toMatchObject({ status: 200, payload: { result: 'LOCKED' } });
    expect(disable).toHaveBeenCalledTimes(1);
  });

  it('a user without a Shipper profile is not affected by the wallet rule', async () => {
    const { svc, disable } = service({ balanceVnd: 0n, hasDriver: false });
    await expect(confirm(svc)).resolves.toMatchObject({ payload: { result: 'LOCKED' } });
    expect(disable).toHaveBeenCalledTimes(1);
  });
});

describe('mayRequestDeletion', () => {
  it('allows zero or negative-free balances, and any balance once a bank account is verified', () => {
    expect(mayRequestDeletion(0n, false)).toBe(true);
    expect(mayRequestDeletion(1n, true)).toBe(true);
    expect(mayRequestDeletion(1n, false)).toBe(false);
  });
});
