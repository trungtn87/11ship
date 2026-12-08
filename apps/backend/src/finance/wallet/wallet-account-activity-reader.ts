import { Injectable } from '@nestjs/common';
import { TransactionContext } from '../../platform/transaction/transaction-context';

const OPEN_WITHDRAWAL_STATES = ['PENDING', 'PROCESSING', 'RECONCILIATION'] as const;

export interface ShopWalletsOpen {
  readonly balanceVnd: bigint;
  readonly arrearsVnd: bigint;
  /** Fee accruals of months that have no settlement yet (the open month included). */
  readonly unsettledFees: number;
  readonly openWithdrawals: number;
  /** Any of the four above: the owner's shop money is not settled. */
  readonly open: boolean;
}

/**
 * What the account lifecycle (M01-LOCK-01) asks of the wallet about ONE shipper (driver id), answered from the wallet's own tables: the
 * Wallet package is the only place that issues SQL against them. Plain reads except `lockWallet`, which only takes the row lock that
 * the wallet writers take too, so a concurrent writer waits until the lock / delete transaction ends. No state, balance rule or amount is
 * decided here: a balance alone is NOT money in progress.
 */
@Injectable()
export class WalletAccountActivityReader {
  /** The driver has a wallet (and so a ledger, holds, top-ups, withdrawals, adjustments that must be kept). */
  async hasWallet(context: TransactionContext, driverId: string | undefined): Promise<boolean> {
    if (driverId === undefined) {
      return false;
    }
    const result = await context.query('SELECT 1 FROM app.driver_wallets WHERE driver_id = $1::uuid LIMIT 1', [driverId]);
    return result.rows.length > 0;
  }

  /**
   * A balance or a held amount still in the wallet (Owner decision 2026-11-22, OD-31): that money is owed to the shipper, so the account is
   * not anonymized until it is withdrawn. Unlike `moneyInProgress`, this one is about the amount itself, not the requests.
   */
  async hasOpenBalance(context: TransactionContext, driverId: string | undefined): Promise<boolean> {
    if (driverId === undefined) {
      return false;
    }
    const result = await context.query<{ open: boolean }>(
      'SELECT (balance_vnd <> 0 OR held_vnd <> 0) AS open FROM app.driver_wallets WHERE driver_id = $1::uuid',
      [driverId],
    );
    return result.rows[0]?.open === true;
  }

  /** The balance and the held amount of the driver's wallet (zero when there is no wallet). Read only. */
  async money(context: TransactionContext, driverId: string): Promise<{ readonly balanceVnd: bigint; readonly heldVnd: bigint }> {
    const result = await context.query<{ balance_vnd: string; held_vnd: string }>(
      'SELECT balance_vnd::text AS balance_vnd, held_vnd::text AS held_vnd FROM app.driver_wallets WHERE driver_id = $1::uuid',
      [driverId],
    );
    const row = result.rows[0];
    return row === undefined ? { balanceVnd: 0n, heldVnd: 0n } : { balanceVnd: BigInt(row.balance_vnd), heldVnd: BigInt(row.held_vnd) };
  }

  /** ACTIVE holds + withdrawals not paid or cancelled + top-up requests awaiting a decision. */
  async moneyInProgress(context: TransactionContext, driverId: string | undefined): Promise<number> {
    if (driverId === undefined) {
      return 0;
    }
    const result = await context.query<{ n: number }>(
      `SELECT (
          (SELECT count(*) FROM app.wallet_holds h JOIN app.driver_wallets w ON w.wallet_id = h.wallet_id WHERE h.status = 'ACTIVE' AND w.driver_id = $1::uuid)
        + (SELECT count(*) FROM app.wallet_withdrawals x WHERE x.state = ANY($2::text[]) AND x.driver_id = $1::uuid)
        + (SELECT count(*) FROM app.wallet_topup_requests t WHERE t.state = 'PENDING' AND t.driver_id = $1::uuid)
        )::int AS n`,
      [driverId, [...OPEN_WITHDRAWAL_STATES]],
    );
    const row = result.rows[0];
    if (row === undefined || !Number.isInteger(row.n) || row.n < 0) {
      throw new Error('Wallet activity check returned no count');
    }
    return row.n;
  }

  /**
   * What an owner's SHOP wallets still hold or owe (Owner 2026-12-07: a shop owner's account cannot be closed or deleted while any of it stands): a balance, arrears, a
   * monthly fee that has not been settled yet (an accrual of a month without its settlement, the open month included), or a withdrawal not finished. Plain reads.
   */
  async shopWalletsOpen(context: TransactionContext, shopIds: readonly string[]): Promise<ShopWalletsOpen> {
    if (shopIds.length === 0) {
      return { balanceVnd: 0n, arrearsVnd: 0n, unsettledFees: 0, openWithdrawals: 0, open: false };
    }
    const result = await context.query<{ balance: string; arrears: string; unsettled: string; withdrawals: string }>(
      `SELECT COALESCE((SELECT SUM(w.balance_vnd) FROM app.shop_wallets w WHERE w.shop_id = ANY($1::uuid[])), 0)::text AS balance,
              COALESCE((SELECT SUM(w.arrears_vnd) FROM app.shop_wallets w WHERE w.shop_id = ANY($1::uuid[])), 0)::text AS arrears,
              (SELECT count(*) FROM app.shop_fee_accruals a WHERE a.shop_id = ANY($1::uuid[])
                  AND NOT EXISTS (SELECT 1 FROM app.shop_wallet_settlements s WHERE s.wallet_id = a.wallet_id AND s.month_key = a.month_key))::text AS unsettled,
              (SELECT count(*) FROM app.shop_wallet_withdrawals x WHERE x.shop_id = ANY($1::uuid[]) AND x.state = ANY($2::text[]))::text AS withdrawals`,
      [[...shopIds], [...OPEN_WITHDRAWAL_STATES]],
    );
    const row = result.rows[0];
    if (row === undefined || ![row.balance, row.arrears].every((v) => /^[0-9]{1,19}$/.test(v)) || ![row.unsettled, row.withdrawals].every((v) => /^[0-9]{1,9}$/.test(v))) {
      throw new Error('Shop wallet activity check returned no figures');
    }
    const balanceVnd = BigInt(row.balance);
    const arrearsVnd = BigInt(row.arrears);
    const unsettledFees = Number(row.unsettled);
    const openWithdrawals = Number(row.withdrawals);
    return { balanceVnd, arrearsVnd, unsettledFees, openWithdrawals, open: balanceVnd > 0n || arrearsVnd > 0n || unsettledFees > 0 || openWithdrawals > 0 };
  }

  /** The shops' wallets FOR UPDATE, in id order (after the shop rows; the shop wallet is the last lock of every shop money path). */
  async lockShopWallets(context: TransactionContext, shopIds: readonly string[]): Promise<void> {
    if (shopIds.length > 0) {
      await context.query('SELECT wallet_id FROM app.shop_wallets WHERE shop_id = ANY($1::uuid[]) ORDER BY shop_id FOR UPDATE', [[...shopIds]]);
    }
  }

  /** The wallet row FOR UPDATE (none = nothing to lock). */
  async lockWallet(context: TransactionContext, driverId: string | undefined): Promise<void> {
    if (driverId !== undefined) {
      await context.query('SELECT wallet_id FROM app.driver_wallets WHERE driver_id = $1::uuid FOR UPDATE', [driverId]);
    }
  }
}
