import { describe, expect, it } from '@jest/globals';
import { DriverRepository } from '../../orders-delivery/driver/driver-repository';
import { ShipperWalletParametersReader } from '../../orders-delivery/driver/shipper-wallet-parameters';
import { TransactionContext } from '../../platform/transaction/transaction-context';
import { CommissionPolicyRepository } from './commission-policy-repository';
import { WalletDriverPort } from './wallet-driver-port';
import { WalletReadRepository } from './wallet-read-repository';
import { WalletService } from './wallet-service';
import { ShipperFreeWindow } from '../../platform/config/shipper-free-window';
import { AppConfig } from '../../platform/config/app-config';

const context = {} as TransactionContext;
function rig(over: { feeEnabled?: boolean; available?: bigint; confirmed?: bigint; initial?: boolean; minimum?: number; balance?: bigint; holds?: number; open?: number; pending?: boolean; freeUntilMs?: number } = {}) {
  const available = over.available ?? 100_000n;
  return new WalletDriverPort(
    { readWallet: async () => ({ provisioned: true, walletId: 'wallet', availableVnd: available, balanceVnd: over.balance ?? available }), holdSummary: async () => ({ activeHoldCount: over.holds ?? 0 }) } as unknown as WalletService,
    { fundingOfDriver: async () => ({ confirmedTopupVnd: over.confirmed ?? 100_000n, availableVnd: available }), openWithdrawalCountOfDriver: async () => over.open ?? 0 } as unknown as WalletReadRepository,
    { current: async () => ({ amountVnd: 1000n }) } as unknown as CommissionPolicyRepository,
    { limits: async () => ({ topupMinVnd: over.minimum ?? 100_000 }) } as unknown as ShipperWalletParametersReader,
    { findById: async () => ({ initialFundingRequired: over.initial ?? true }) } as unknown as DriverRepository,
    new ShipperFreeWindow({ shipperFeeEnabled: over.feeEnabled ?? true, shipperFree: over.freeUntilMs === undefined ? undefined : { untilMs: over.freeUntilMs } } as unknown as AppConfig),
  );
}

const OPEN = Date.now() + 3_600_000;
const CLOSED = Date.now() - 1_000;

describe('M03 wallet activity gates', () => {
  it('commission-free window: a Shipper with no top-up and no money can be activated and receive orders', async () => {
    expect(await rig({ confirmed: 0n, available: 0n, freeUntilMs: OPEN }).fundingForActivation(context, 'driver')).toEqual({ funded: true });
    expect(await rig({ confirmed: 0n, available: 0n, freeUntilMs: OPEN }).readinessForOrders(context, 'driver')).toEqual({ ready: true });
    expect(await rig({ confirmed: 0n, available: 0n, initial: true, freeUntilMs: OPEN }).readinessForOrders(context, 'driver')).toEqual({ ready: true });
  });
  it('after the window ends the old rules apply again (no top-up is BALANCE/FUNDING_TOO_LOW)', async () => {
    expect(await rig({ confirmed: 0n, available: 0n, freeUntilMs: CLOSED }).fundingForActivation(context, 'driver')).toEqual({ funded: false, reason: 'FUNDING_TOO_LOW' });
    expect(await rig({ available: 0n, freeUntilMs: CLOSED }).readinessForOrders(context, 'driver')).toEqual({ ready: false, reason: 'BALANCE_TOO_LOW' });
  });
  it('without SHIPPER_FREE_UNTIL nothing changes', async () => {
    expect(await rig({ available: 0n }).readinessForOrders(context, 'driver')).toEqual({ ready: false, reason: 'BALANCE_TOO_LOW' });
  });
  it('zero money never enables new orders', async () => {
    expect(await rig({ available: 0n }).readinessForOrders(context, 'driver')).toEqual({ ready: false, reason: 'BALANCE_TOO_LOW' });
  });
  it('names the cause: confirmed funding below the threshold is FUNDING_TOO_LOW, too little available money is BALANCE_TOO_LOW', async () => {
    expect(await rig({ confirmed: 99_999n }).readinessForOrders(context, 'driver')).toEqual({ ready: false, reason: 'FUNDING_TOO_LOW' });
    expect(await rig({ available: 999n }).readinessForOrders(context, 'driver')).toEqual({ ready: false, reason: 'BALANCE_TOO_LOW' });
  });
  it('unconfirmed or partial first funding does not activate a new shipper', async () => {
    expect((await rig({ confirmed: 0n }).readinessForOrders(context, 'driver')).ready).toBe(false);
    expect((await rig({ confirmed: 99_999n }).readinessForOrders(context, 'driver')).ready).toBe(false);
  });
  it('uses the configured initial minimum, with no bank or approval requirement', async () => {
    expect((await rig({ minimum: 120_000 }).readinessForOrders(context, 'driver')).ready).toBe(false);
    expect((await rig({ minimum: 120_000, confirmed: 120_000n }).readinessForOrders(context, 'driver')).ready).toBe(true);
  });
  it('after first funding, only the available expected commission is needed', async () => {
    expect((await rig({ available: 1000n }).readinessForOrders(context, 'driver')).ready).toBe(true);
    expect((await rig({ available: 999n }).readinessForOrders(context, 'driver')).ready).toBe(false);
  });
  it('preserves old shipper eligibility without imposing initial funding again', async () => {
    expect((await rig({ initial: false, confirmed: 0n, available: 1000n }).readinessForOrders(context, 'driver')).ready).toBe(true);
  });
  it('cannot close while money, holds, withdrawal or unconfirmed topup remains', async () => {
    for (const over of [{ balance: 1n }, { balance: 0n, holds: 1 }, { balance: 0n, open: 1 }, { balance: 0n, pending: true }]) {
      const tx = { query: async () => ({ rows: over.pending ? [{}] : [] }) } as unknown as TransactionContext;
      expect((await rig(over).settlementForClosure(tx, 'driver')).settled).toBe(false);
    }
    const tx = { query: async () => ({ rows: [] }) } as unknown as TransactionContext;
    expect((await rig({ balance: 0n }).settlementForClosure(tx, 'driver')).settled).toBe(true);
  });
});

describe('initial funding rule at a fixed instant (checked again on every paid acceptance)', () => {
  const UNTIL = Date.UTC(2026, 11, 28, 16, 59, 59, 999);
  it('while the free window is open the rule is met without any top-up', async () => {
    expect(await rig({ confirmed: 0n, freeUntilMs: UNTIL }).initialFundingMet(context, 'driver', UNTIL - 1)).toBe(true);
  });
  it('exactly at the end instant the rule applies again: no top-up is not met, even with 1.000 VND available', async () => {
    expect(await rig({ confirmed: 0n, available: 1000n, freeUntilMs: UNTIL }).initialFundingMet(context, 'driver', UNTIL)).toBe(false);
  });
  it('after the end: confirmed top-ups below the minimum are not met; reaching the minimum is met', async () => {
    expect(await rig({ confirmed: 99_999n, available: 1000n, freeUntilMs: UNTIL }).initialFundingMet(context, 'driver', UNTIL + 1)).toBe(false);
    expect(await rig({ confirmed: 100_000n, available: 1000n, freeUntilMs: UNTIL }).initialFundingMet(context, 'driver', UNTIL + 1)).toBe(true);
  });
  it('SHIPPER_FREE_UNTIL unset: a raised top-up minimum never stops a Shipper who already topped up 100.000 (behaviour as on main)', async () => {
    expect(await rig({ confirmed: 100_000n, minimum: 150_000, available: 1000n }).initialFundingMet(context, 'driver', Date.now())).toBe(true);
    expect(await rig({ confirmed: 1n, minimum: 150_000, available: 1000n }).initialFundingMet(context, 'driver', Date.now())).toBe(true);
  });
  it('SHIPPER_FREE_UNTIL unset and switch ON: a shipper who requires initial funding and never topped up is not met', async () => {
    expect(await rig({ confirmed: 0n, available: 1000n }).initialFundingMet(context, 'driver', Date.now())).toBe(false);
    expect(await rig({ confirmed: 0n, available: 1000n, initial: false }).initialFundingMet(context, 'driver', Date.now())).toBe(true);
  });
  it('SHIPPER_FREE_UNTIL set and ended: the current minimum applies to the paid acceptance (100.000 is not enough at 150.000)', async () => {
    expect(await rig({ confirmed: 100_000n, minimum: 150_000, freeUntilMs: UNTIL }).initialFundingMet(context, 'driver', UNTIL)).toBe(false);
    expect(await rig({ confirmed: 150_000n, minimum: 150_000, freeUntilMs: UNTIL }).initialFundingMet(context, 'driver', UNTIL)).toBe(true);
  });
  it('a Shipper who does not require initial funding is always met', async () => {
    expect(await rig({ initial: false, confirmed: 0n, freeUntilMs: UNTIL }).initialFundingMet(context, 'driver', UNTIL + 1)).toBe(true);
  });
});

describe('SHIPPER_FEE_ENABLED switch OFF', () => {
  const off = { feeEnabled: false, confirmed: 0n, available: 0n, initial: true } as const;
  it('a shipper who never topped up is activated, ready for orders, and meets the initial funding rule', async () => {
    expect(await rig(off).fundingForActivation(context, 'driver')).toEqual({ funded: true });
    expect(await rig(off).readinessForOrders(context, 'driver')).toEqual({ ready: true });
    expect(await rig(off).initialFundingMet(context, 'driver', Date.now())).toBe(true);
  });
  it('an expired SHIPPER_FREE_UNTIL does not bring the rules back', async () => {
    expect(await rig({ ...off, freeUntilMs: CLOSED }).readinessForOrders(context, 'driver')).toEqual({ ready: true });
    expect(await rig({ ...off, freeUntilMs: CLOSED }).initialFundingMet(context, 'driver', Date.now())).toBe(true);
  });
  it('switching back ON restores the old rules', async () => {
    expect(await rig({ ...off, feeEnabled: true }).readinessForOrders(context, 'driver')).toEqual({ ready: false, reason: 'FUNDING_TOO_LOW' });
    expect(await rig({ ...off, feeEnabled: true }).fundingForActivation(context, 'driver')).toEqual({ funded: false, reason: 'FUNDING_TOO_LOW' });
  });
  it('the same account that never topped up is met while OFF and not met after ON; one who topped up stays met', async () => {
    const never = { confirmed: 0n, available: 1000n, initial: true } as const;
    expect(await rig({ ...never, feeEnabled: false }).initialFundingMet(context, 'driver', Date.now())).toBe(true);
    expect(await rig({ ...never, feeEnabled: true }).initialFundingMet(context, 'driver', Date.now())).toBe(false);
    const funded = { confirmed: 100_000n, available: 1000n, initial: true, minimum: 150_000 } as const;
    expect(await rig({ ...funded, feeEnabled: false }).initialFundingMet(context, 'driver', Date.now())).toBe(true);
    expect(await rig({ ...funded, feeEnabled: true }).initialFundingMet(context, 'driver', Date.now())).toBe(true);
  });
  it('closing the account still needs the money, holds and withdrawals cleared', async () => {
    const tx = { query: async () => ({ rows: [] }) } as unknown as TransactionContext;
    expect((await rig({ ...off, balance: 5n }).settlementForClosure(tx, 'driver')).settled).toBe(false);
  });
});
