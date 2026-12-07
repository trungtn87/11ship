
export const MAX_WALLET_VND = 9_007_199_254_740_991n;

export interface WalletRow {
  readonly walletId: string;
  readonly driverId: string;
  readonly balanceVnd: bigint;
  readonly heldVnd: bigint;
  readonly version: bigint;
  readonly createdAtMs: number;
  readonly updatedAtMs: number;
}

export type WalletView =
  | { readonly provisioned: false; readonly driverId: string; readonly balanceVnd: 0n; readonly heldVnd: 0n; readonly availableVnd: 0n }
  | {
      readonly provisioned: true;
      readonly walletId: string;
      readonly driverId: string;
      readonly balanceVnd: bigint;
      readonly heldVnd: bigint;
      readonly availableVnd: bigint;
      readonly version: bigint;
    };

export function availableOf(balanceVnd: bigint, heldVnd: bigint): bigint {
  return balanceVnd - heldVnd;
}

export function assertWalletRowSound(row: WalletRow): WalletRow {
  if (row.balanceVnd < 0n || row.balanceVnd > MAX_WALLET_VND || row.heldVnd < 0n || row.heldVnd > row.balanceVnd || row.version < 1n) {
    throw new WalletInvariantError();
  }
  return row;
}

export function viewOfRow(row: WalletRow): WalletView {
  const sound = assertWalletRowSound(row);
  return {
    provisioned: true,
    walletId: sound.walletId,
    driverId: sound.driverId,
    balanceVnd: sound.balanceVnd,
    heldVnd: sound.heldVnd,
    availableVnd: availableOf(sound.balanceVnd, sound.heldVnd),
    version: sound.version,
  };
}

export function unprovisionedView(driverId: string): WalletView {
  return { provisioned: false, driverId, balanceVnd: 0n, heldVnd: 0n, availableVnd: 0n };
}

export class WalletInvariantError extends Error {
  constructor() {
    super('WALLET_INVARIANT_VIOLATION');
    this.name = 'WalletInvariantError';
  }
}

export type HoldPurpose = 'COMMISSION' | 'WITHDRAWAL';
export type HoldStatus = 'ACTIVE' | 'CAPTURED' | 'RELEASED';

export interface WalletHoldRow {
  readonly holdId: string;
  readonly walletId: string;
  readonly purpose: HoldPurpose;
  readonly amountVnd: bigint;
  readonly status: HoldStatus;
  readonly commissionAssignmentId: string | null;
  readonly withdrawalId: string | null;
  readonly version: bigint;
  readonly createdAtMs: number;
  readonly resolvedAtMs: number | null;
}

export interface HoldSummary {
  readonly provisioned: boolean;
  readonly driverId: string;
  readonly heldVnd: bigint;
  readonly activeHoldCount: number;
  readonly activeHoldTotalVnd: bigint;
  readonly consistent: boolean;
}

export function isHoldRowSound(row: WalletHoldRow): boolean {
  const sourceOk =
    (row.purpose === 'COMMISSION' && row.commissionAssignmentId !== null && row.withdrawalId === null) ||
    (row.purpose === 'WITHDRAWAL' && row.withdrawalId !== null && row.commissionAssignmentId === null);
  const resolvedOk = row.status === 'ACTIVE' ? row.resolvedAtMs === null : row.resolvedAtMs !== null;
  return sourceOk && resolvedOk && row.amountVnd > 0n && row.amountVnd <= MAX_WALLET_VND && row.version >= 1n;
}

export function assertHoldRowSound(row: WalletHoldRow): WalletHoldRow {
  if (!isHoldRowSound(row)) {
    throw new WalletInvariantError();
  }
  return row;
}
