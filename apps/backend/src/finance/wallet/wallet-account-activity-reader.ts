import { Injectable } from '@nestjs/common';
import { TransactionContext } from '../../platform/transaction/transaction-context';

const OPEN_WITHDRAWAL_STATES = ['PENDING', 'PROCESSING', 'RECONCILIATION'] as const;
export const SHOP_TOPUP_OPEN_WINDOW_HOURS = 24;

export interface ShopWalletsOpen {
  readonly balanceVnd: bigint;
  readonly arrearsVnd: bigint;
  readonly unsettledFees: number;
  readonly openWithdrawals: number;
  readonly recentTopupRequests: number;
  readonly open: boolean;
}

@Injectable()
export class WalletAccountActivityReader {
  async hasWallet(context: TransactionContext, driverId: string | undefined): Promise<boolean> {
    if (driverId === undefined) {
      return false;
    }
    const result = await context.query('SELECT 1 FROM app.driver_wallets WHERE driver_id = $1::uuid LIMIT 1', [driverId]);
    return result.rows.length > 0;
  }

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

  async money(context: TransactionContext, driverId: string): Promise<{ readonly balanceVnd: bigint; readonly heldVnd: bigint }> {
    const result = await context.query<{ balance_vnd: string; held_vnd: string }>(
      'SELECT balance_vnd::text AS balance_vnd, held_vnd::text AS held_vnd FROM app.driver_wallets WHERE driver_id = $1::uuid',
      [driverId],
    );
    const row = result.rows[0];
    return row === undefined ? { balanceVnd: 0n, heldVnd: 0n } : { balanceVnd: BigInt(row.balance_vnd), heldVnd: BigInt(row.held_vnd) };
  }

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

  async shopWalletsOpen(context: TransactionContext, shopIds: readonly string[]): Promise<ShopWalletsOpen> {
    if (shopIds.length === 0) {
      return { balanceVnd: 0n, arrearsVnd: 0n, unsettledFees: 0, openWithdrawals: 0, recentTopupRequests: 0, open: false };
    }
    const result = await context.query<{ balance: string; arrears: string; unsettled: string; withdrawals: string; topups: string }>(
      `SELECT COALESCE((SELECT SUM(w.balance_vnd) FROM app.shop_wallets w WHERE w.shop_id = ANY($1::uuid[])), 0)::text AS balance,
              COALESCE((SELECT SUM(w.arrears_vnd) FROM app.shop_wallets w WHERE w.shop_id = ANY($1::uuid[])), 0)::text AS arrears,
              (SELECT count(*) FROM app.shop_fee_accruals a WHERE a.shop_id = ANY($1::uuid[])
                  AND NOT EXISTS (SELECT 1 FROM app.shop_wallet_settlements s WHERE s.wallet_id = a.wallet_id AND s.month_key = a.month_key))::text AS unsettled,
              (SELECT count(*) FROM app.shop_wallet_withdrawals x WHERE x.shop_id = ANY($1::uuid[]) AND x.state = ANY($2::text[]))::text AS withdrawals,
              (SELECT count(*) FROM app.shop_wallet_topup_requests t WHERE t.shop_id = ANY($1::uuid[]) AND t.state = 'PENDING'
                  AND t.created_at > clock_timestamp() - make_interval(hours => $3::int))::text AS topups`,
      [[...shopIds], [...OPEN_WITHDRAWAL_STATES], SHOP_TOPUP_OPEN_WINDOW_HOURS],
    );
    const row = result.rows[0];
    if (row === undefined || ![row.balance, row.arrears].every((v) => /^[0-9]{1,19}$/.test(v)) || ![row.unsettled, row.withdrawals, row.topups].every((v) => /^[0-9]{1,9}$/.test(v))) {
      throw new Error('Shop wallet activity check returned no figures');
    }
    const balanceVnd = BigInt(row.balance);
    const arrearsVnd = BigInt(row.arrears);
    const unsettledFees = Number(row.unsettled);
    const openWithdrawals = Number(row.withdrawals);
    const recentTopupRequests = Number(row.topups);
    return { balanceVnd, arrearsVnd, unsettledFees, openWithdrawals, recentTopupRequests, open: balanceVnd > 0n || arrearsVnd > 0n || unsettledFees > 0 || openWithdrawals > 0 || recentTopupRequests > 0 };
  }

  async lockShopWallets(context: TransactionContext, shopIds: readonly string[]): Promise<void> {
    if (shopIds.length > 0) {
      await context.query('SELECT wallet_id FROM app.shop_wallets WHERE shop_id = ANY($1::uuid[]) ORDER BY shop_id FOR UPDATE', [[...shopIds]]);
    }
  }

  async lockWallet(context: TransactionContext, driverId: string | undefined): Promise<void> {
    if (driverId !== undefined) {
      await context.query('SELECT wallet_id FROM app.driver_wallets WHERE driver_id = $1::uuid FOR UPDATE', [driverId]);
    }
  }
}
