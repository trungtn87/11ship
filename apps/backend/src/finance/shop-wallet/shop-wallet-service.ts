import { randomUUID } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import { AppError, TechnicalError } from '../../platform/common/app-errors';
import { ShopFeeFreeWindow } from '../../platform/config/shop-fee-free-window';
import { freshClockMs } from '../../platform/idempotency/idempotency-repository';
import { TransactionContext } from '../../platform/transaction/transaction-context';
import { monthKeyOf, previousMonthKey } from '../wallet/wallet-month';
import { FeeParameters, WalletFeeParametersRepository } from '../wallet/wallet-fee-parameters-repository';
import { TopupAutoLookupRepository } from '../wallet/topup-auto-lookup-repository';
import { ShopWalletRepository, ShopWalletRow, TopupRequestRow } from './shop-wallet-repository';

// The shop wallet and its monthly platform fee (Owner decision 2026-12-06).
//
//   * a fee is ACCRUED (a debit in the month, nothing reserved) when an order is COMPLETED; a cancelled or failed order owes nothing;
//   * a shop may accept an order only when (main wallet + the month's promotion still unused) is MORE than what it owes now (arrears + this month's fees);
//     a zero fee or an open SHOP_FEE_FREE_UNTIL window means it always may;
//   * at 00:00 on day 1 (Asia/Ho_Chi_Minh) the month closes, LAZILY: the first transaction or read of the new month settles every closed month in order,
//     main wallet first, then the month's promotion (once, at most its bucket), and the rest becomes arrears that the next settlement pays first of all.
//
// Everything runs inside the caller's transaction (this class opens none). The shop wallet row is the LAST lock a path takes (after the order and the shop), so
// two orders, a top-up and a read of one shop are serialised by that one row. All amounts are bigint.

const MAX_WALLET_VND = 9_007_199_254_740_991n;

export type TopupCreditOutcome =
  | { readonly kind: 'credited'; readonly topupId: string }
  | { readonly kind: 'not_pending' }
  | { readonly kind: 'amount_mismatch' }
  | { readonly kind: 'account_not_receiving' }
  | { readonly kind: 'wallet_limit' }
  | { readonly kind: 'bank_record_exists' };

export interface ShopWalletOverview {
  readonly balanceVnd: bigint;
  readonly arrearsVnd: bigint;
  readonly currentMonthKey: string;
  readonly currentMonthFeesVnd: bigint;
  readonly owedVnd: bigint;
  readonly promoRemainingVnd: bigint;
  readonly feePerOrderVnd: bigint;
  readonly feeFreeNow: boolean;
  readonly canAcceptOrders: boolean;
  readonly topupMinVnd: bigint;
}

@Injectable()
export class ShopWalletService {
  constructor(
    private readonly repository: ShopWalletRepository,
    private readonly freeWindow: ShopFeeFreeWindow,
    private readonly parameters: WalletFeeParametersRepository,
    private readonly shipperRegistry: TopupAutoLookupRepository,
  ) {}

  /**
   * The A3 gate: may this shop take a new order now? Called by the shop's "confirm" with the Order and the shop already locked. Without `nowMs` the database clock is
   * read ONCE, after the wallet lock, and that one instant decides the free window and the money (see overview). A zero fee decides without touching the wallet.
   */
  async canAcceptOrders(context: TransactionContext, shopId: string, nowMs?: number): Promise<boolean> {
    const params = await this.parameters.feeParameters(context);
    if (params.shopFeePerOrderVnd === 0n || (nowMs !== undefined && this.freeWindow.isFreeAt(nowMs))) {
      return true;
    }
    // overview reads the free window with its own (post-lock) instant, so a free window never costs an extra clock read before the lock.
    return (await this.overview(context, shopId, nowMs)).canAcceptOrders;
  }

  /**
   * What the shop sees: settles the closed months first (lazily), then reads the open month. Without `nowMs` the database clock is read ONCE, after the wallet lock is
   * held, and that one instant decides the settlement, the open month and the free window: a read that waited for the lock across 00:00 on day 1 (Vietnam time) shows
   * the month that has just opened, not the one it started in.
   */
  async overview(context: TransactionContext, shopId: string, nowMs?: number): Promise<ShopWalletOverview> {
    const params = await this.parameters.feeParameters(context);
    const { wallet, nowMs: at } = await this.#lockSettled(context, shopId, nowMs);
    const feeFreeNow = this.freeWindow.isFreeAt(at) || params.shopFeePerOrderVnd === 0n;
    const month = monthKeyOf(at);
    const fees = await this.repository.accruedInMonth(context, wallet.walletId, month);
    // The month's promotion level is FIXED into the bucket the first time it is used to decide acceptance, and the settlement reuses that bucket: a later change of
    // the configured level cannot turn an order that was accepted on it into arrears. A level of ZERO is fixed too (a bucket granted nothing): the Owner raising the
    // level in the middle of the month does not give this month a promotion it was decided to have none of.
    let bucket = await this.repository.lockBucket(context, shopId, month);
    if (bucket === undefined && !feeFreeNow) {
      await this.repository.insertBucket(context, shopId, month, params.shopMonthlyPromoVnd);
      bucket = await this.repository.lockBucket(context, shopId, month);
    }
    const promoRemaining = bucket === undefined ? 0n : bucket.grantedVnd - bucket.usedVnd;
    const owed = wallet.arrearsVnd + fees;
    // Arrears are paid by the MAIN wallet (a top-up), never by the new month's promotion; only then does the strict rule apply to this month's fees.
    const arrearsCovered = wallet.balanceVnd >= wallet.arrearsVnd;
    return {
      balanceVnd: wallet.balanceVnd,
      arrearsVnd: wallet.arrearsVnd,
      currentMonthKey: month,
      currentMonthFeesVnd: fees,
      owedVnd: owed,
      promoRemainingVnd: promoRemaining,
      feePerOrderVnd: params.shopFeePerOrderVnd,
      feeFreeNow,
      canAcceptOrders: feeFreeNow || (arrearsCovered && wallet.balanceVnd - wallet.arrearsVnd + promoRemaining > fees),
      topupMinVnd: params.shopTopupMinVnd,
    };
  }

  /**
   * An order of the shop was COMPLETED: its fee becomes debt of the month of `nowMs`, which is THE completion instant (the order's own ended_at): the fee and the
   * end of the order can never fall on two sides of 00:00 on day 1 (Vietnam time). Free window or a zero fee at that instant: nothing. One fee per order, ever (a
   * repeat of the completion writes nothing). Returns the fee that was accrued (0n when none).
   *
   * Under the wallet lock the months closed BEFORE that instant are settled first. If a command that ran in between already settled the completion's own month
   * (the lock was waited for past 00:00), the fee is owed by the month that is open now (read from the database clock, after the lock) so no fee is ever left in a
   * month that is settled already.
   */
  async accrueForCompletedOrder(context: TransactionContext, input: { readonly shopId: string; readonly orderId: string; readonly nowMs: number }): Promise<bigint> {
    const params = await this.parameters.feeParameters(context);
    if (this.freeWindow.isFreeAt(input.nowMs) || params.shopFeePerOrderVnd === 0n) {
      return 0n;
    }
    const wallet = await this.#settledWallet(context, input.shopId, input.nowMs);
    let monthKey = monthKeyOf(input.nowMs);
    if (await this.repository.hasSettlement(context, wallet.walletId, monthKey)) {
      monthKey = monthKeyOf(await freshClockMs(context));
    }
    const inserted = await this.repository.insertAccrual(context, { walletId: wallet.walletId, shopId: input.shopId, orderId: input.orderId, monthKey, amountVnd: params.shopFeePerOrderVnd });
    return inserted ? params.shopFeePerOrderVnd : 0n;
  }

  // ---- top-up -----------------------------------------------------------------------------------------------------------------
  /** A request to top up (it moves no money). The amount is at least the configured minimum (default 100000). The month is decided from ONE database clock read after the wallet lock. */
  async createTopupRequest(context: TransactionContext, input: { readonly shopId: string; readonly userId: string; readonly amountVnd: bigint; readonly nowMs?: number }): Promise<TopupRequestRow> {
    const params = await this.parameters.feeParameters(context);
    if (input.amountVnd < params.shopTopupMinVnd) {
      throw new AppError('TOPUP_AMOUNT_BELOW_MINIMUM');
    }
    if (input.amountVnd > MAX_WALLET_VND) {
      throw new AppError('TOPUP_WALLET_LIMIT_EXCEEDED');
    }
    const wallet = await this.#settledWallet(context, input.shopId, input.nowMs);
    return this.repository.insertRequest(context, { requestId: randomUUID(), wallet, amountVnd: input.amountVnd, userId: input.userId });
  }

  /**
   * Money received by the bank for the request that owns the transfer code (the automatic SePay path). Locks the wallet, then the request; refusals are
   * returned BEFORE any write so the caller can queue the event for an Administrator. The closed months are settled under the wallet lock BEFORE the
   * money is added (never with the money that just arrived).
   */
  async creditTopupFromBank(
    context: TransactionContext,
    input: { readonly walletId: string; readonly requestId: string; readonly bankId: string; readonly systemAccountId: string; readonly canonicalTransactionId: string; readonly amountVnd: bigint; readonly receivedAtIso: string; readonly nowMs?: number },
  ): Promise<TopupCreditOutcome> {
    const wallet = await this.repository.lockById(context, input.walletId);
    if (wallet === undefined) {
      throw new TechnicalError('internal', 'Shop wallet of a top-up request vanished');
    }
    const request = await this.repository.lockRequest(context, input.requestId);
    if (request === undefined || request.walletId !== wallet.walletId) {
      throw new TechnicalError('internal', 'Shop top-up request does not belong to its wallet');
    }
    if (request.state !== 'PENDING') {
      return { kind: 'not_pending' };
    }
    if (request.amountRequestedVnd !== input.amountVnd) {
      return { kind: 'amount_mismatch' };
    }
    if (!(await this.shipperRegistry.receivingAccountSharedLock(context, input.systemAccountId, input.bankId))) {
      return { kind: 'account_not_receiving' };
    }
    // The ceiling is checked BEFORE anything is written (the settlement below writes): a refusal is returned, never half done.
    if (!this.#fits(wallet.balanceVnd, input.amountVnd)) {
      return { kind: 'wallet_limit' };
    }
    if ((await this.repository.topupExists(context, input.bankId, input.systemAccountId, input.canonicalTransactionId)) || (await this.shipperRegistry.bankRecordExists(context, input.bankId, input.systemAccountId, input.canonicalTransactionId))) {
      return { kind: 'bank_record_exists' };
    }
    // Closed months are settled under the wallet lock BEFORE the new money is added: a webhook that is the first touch of a new month must not pay last month's
    // fees with the money it brings, and the outcome must not depend on whether the shop read its wallet before the webhook (that read would have settled first).
    const settled = await this.#settleClosedMonths(context, wallet, input.nowMs ?? (await freshClockMs(context)));
    const balanceNow = settled.balanceVnd + input.amountVnd;
    const last = await this.repository.lastLedger(context, settled.walletId);
    if ((last?.balanceAfterVnd ?? 0n) !== settled.balanceVnd) {
      throw new TechnicalError('internal', 'Shop wallet balance differs from its ledger');
    }
    const topupId = randomUUID();
    const inserted = await this.repository.insertTopup(context, {
      topupId,
      walletId: wallet.walletId,
      requestId: request.requestId,
      bankId: input.bankId,
      systemAccountId: input.systemAccountId,
      canonicalTransactionId: input.canonicalTransactionId,
      amountVnd: input.amountVnd,
      receivedAtIso: input.receivedAtIso,
    });
    if (!inserted) {
      return { kind: 'bank_record_exists' };
    }
    await this.repository.insertLedger(context, { walletId: wallet.walletId, sequenceNo: (last?.sequenceNo ?? 0n) + 1n, kind: 'TOPUP', deltaVnd: input.amountVnd, balanceAfterVnd: balanceNow, topupId, settlementId: null });
    await this.repository.updateWallet(context, settled, balanceNow, settled.arrearsVnd);
    await this.repository.confirmRequest(context, request);
    return { kind: 'credited', topupId };
  }

  // ---- withdrawal (Owner decision 2026-12-07) ---------------------------------------------------------------------------------
  /**
   * The wallet FOR UPDATE with every closed month settled first (created at zero when the shop has none). The shop wallet row is the last lock of the path. Without an
   * explicit `nowMs` the month is decided from a database clock read AFTER the lock is held: a command that waited for the lock across 00:00 on day 1 (Vietnam time)
   * must settle the month that has just closed, not the one it started in.
   */
  lockSettledWallet(context: TransactionContext, shopId: string, nowMs?: number): Promise<ShopWalletRow> {
    return this.#settledWallet(context, shopId, nowMs);
  }

  /**
   * Like lockSettledWallet, and also returns the database clock it used: read ONCE, after the lock is held, and used for the settlement. The caller uses the same
   * instant (so the same month) for everything it decides next (the limit of a withdrawal), never a second read.
   */
  async lockSettledWalletAt(context: TransactionContext, shopId: string): Promise<{ readonly wallet: ShopWalletRow; readonly nowMs: number }> {
    return this.#lockSettled(context, shopId, undefined);
  }

  /** The wallet FOR UPDATE and NOTHING settled yet (created at zero when the shop has none): for a command that must check what it is about to credit before the settlement writes. */
  async lockWalletOnly(context: TransactionContext, shopId: string): Promise<ShopWalletRow> {
    await this.repository.ensureWallet(context, shopId);
    const locked = await this.repository.lockByShop(context, shopId);
    if (locked === undefined) {
      throw new TechnicalError('internal', 'Shop wallet vanished');
    }
    return locked;
  }

  /** The balance ceiling for a credit (a top-up or a refund): refuses with TOPUP_WALLET_LIMIT_EXCEEDED, before any write, when the credit would pass it. */
  assertCreditFits(wallet: ShopWalletRow, creditVnd: bigint): void {
    if (!this.#fits(wallet.balanceVnd, creditVnd)) {
      throw new AppError('TOPUP_WALLET_LIMIT_EXCEEDED');
    }
  }

  /** Settles every closed month under a wallet the caller already holds FOR UPDATE, then returns the wallet as it stands (a refund must never land before it). */
  async settleLocked(context: TransactionContext, wallet: ShopWalletRow, nowMs?: number): Promise<ShopWalletRow> {
    // The clock is read now, with the lock already held (see lockSettledWallet).
    return this.#settleClosedMonths(context, wallet, nowMs ?? (await freshClockMs(context)));
  }

  /**
   * The most the shop may withdraw now: main wallet balance MINUS what it owes this month (arrears + the fees accrued in the current month, after the lazy
   * settlement of the closed ones). Amounts already requested for withdrawal were debited from the balance when they were requested, so they are already out of it.
   * The promotion is not part of it (it can be neither withdrawn nor counted). Never negative: a shop that owes more than it holds can withdraw nothing.
   */
  async maxWithdrawable(context: TransactionContext, wallet: ShopWalletRow, nowMs?: number): Promise<bigint> {
    const fees = await this.repository.accruedInMonth(context, wallet.walletId, monthKeyOf(nowMs ?? (await freshClockMs(context))));
    const owed = wallet.arrearsVnd + fees;
    return wallet.balanceVnd > owed ? wallet.balanceVnd - owed : 0n;
  }

  /** WITHDRAW_DEBIT at the creation of a withdrawal (or WITHDRAW_REFUND when it is cancelled / certainly not sent). The caller holds the wallet lock. */
  async postWithdrawalEntry(context: TransactionContext, wallet: ShopWalletRow, input: { readonly kind: 'WITHDRAW_DEBIT' | 'WITHDRAW_REFUND'; readonly withdrawalId: string; readonly amountVnd: bigint }): Promise<ShopWalletRow> {
    const delta = input.kind === 'WITHDRAW_DEBIT' ? -input.amountVnd : input.amountVnd;
    const balanceAfter = wallet.balanceVnd + delta;
    if (input.kind === 'WITHDRAW_REFUND') {
      // A refund is a credit: it may not pass the ceiling (the refusal says so, not "insufficient").
      this.assertCreditFits(wallet, input.amountVnd);
    } else if (balanceAfter < 0n) {
      throw new AppError('WITHDRAWAL_INSUFFICIENT_AVAILABLE');
    }
    const last = await this.repository.lastLedger(context, wallet.walletId);
    if ((last?.balanceAfterVnd ?? 0n) !== wallet.balanceVnd) {
      throw new TechnicalError('internal', 'Shop wallet balance differs from its ledger');
    }
    await this.repository.insertLedger(context, { walletId: wallet.walletId, sequenceNo: (last?.sequenceNo ?? 0n) + 1n, kind: input.kind, deltaVnd: delta, balanceAfterVnd: balanceAfter, topupId: null, settlementId: null, withdrawalId: input.withdrawalId });
    return this.repository.updateWallet(context, wallet, balanceAfter, wallet.arrearsVnd);
  }

  // ---- the lazy monthly settlement -------------------------------------------------------------------------------------------
  /** Creates (if needed) and locks the wallet, then settles every closed month that is still open. Returns the wallet as it stands afterwards. */
  async #settledWallet(context: TransactionContext, shopId: string, nowMs: number | undefined): Promise<ShopWalletRow> {
    return (await this.#lockSettled(context, shopId, nowMs)).wallet;
  }

  /** The one entry of every path: the wallet lock first, THEN (when the caller gave no instant) one database clock read, then the settlement with that instant. */
  async #lockSettled(context: TransactionContext, shopId: string, nowMs: number | undefined): Promise<{ readonly wallet: ShopWalletRow; readonly nowMs: number }> {
    const locked = await this.lockWalletOnly(context, shopId);
    const at = nowMs ?? (await freshClockMs(context));
    return { wallet: await this.#settleClosedMonths(context, locked, at), nowMs: at };
  }

  #fits(balanceVnd: bigint, creditVnd: bigint): boolean {
    return balanceVnd + creditVnd <= MAX_WALLET_VND;
  }

  async #settleClosedMonths(context: TransactionContext, start: ShopWalletRow, nowMs: number): Promise<ShopWalletRow> {
    const current = monthKeyOf(nowMs);
    const months = await this.repository.unsettledMonths(context, start.walletId, current);
    if (start.arrearsVnd > 0n) {
      // Arrears are offered to the main wallet and to the month's promotion at EVERY month end, even a month without a new fee.
      const previous = previousMonthKey(current);
      if (!months.includes(previous) && !(await this.repository.hasSettlement(context, start.walletId, previous))) {
        months.push(previous);
      }
    }
    months.sort();
    if (months.length === 0) {
      return start;
    }
    const params = await this.parameters.feeParameters(context);
    let wallet = start;
    for (const month of months) {
      wallet = await this.#settleMonth(context, wallet, month, params);
    }
    return wallet;
  }

  /**
   * Settles one closed month: owed = that month's fees + arrears brought in; the main wallet pays first, the month's promotion pays the rest (once, at most its
   * bucket), what is still unpaid becomes the new arrears. One settlement row per wallet and month: it is the idempotency key.
   */
  async #settleMonth(context: TransactionContext, wallet: ShopWalletRow, month: string, params: FeeParameters): Promise<ShopWalletRow> {
    const accrued = await this.repository.accruedInMonth(context, wallet.walletId, month);
    const owed = accrued + wallet.arrearsVnd;
    if (owed === 0n) {
      return wallet;
    }
    const fromMain = wallet.balanceVnd < owed ? wallet.balanceVnd : owed;
    const shortfall = owed - fromMain;
    let fromPromo = 0n;
    if (shortfall > 0n) {
      let bucket = await this.repository.lockBucket(context, wallet.shopId, month);
      if (bucket === undefined) {
        // Fixed at the level that is configured NOW, even a level of zero (a bucket granted nothing): see overview.
        await this.repository.insertBucket(context, wallet.shopId, month, params.shopMonthlyPromoVnd);
        bucket = await this.repository.lockBucket(context, wallet.shopId, month);
      }
      if (bucket !== undefined) {
        const available = bucket.grantedVnd - bucket.usedVnd;
        fromPromo = available < shortfall ? available : shortfall;
        if (fromPromo > 0n) {
          await this.repository.useBucket(context, wallet.shopId, month, bucket, fromPromo);
        }
      }
    }
    const arrearsOut = shortfall - fromPromo;
    const settlementId = randomUUID();
    await this.repository.insertSettlement(context, { settlementId, walletId: wallet.walletId, shopId: wallet.shopId, monthKey: month, accruedVnd: accrued, arrearsInVnd: wallet.arrearsVnd, fromMainVnd: fromMain, fromPromoVnd: fromPromo, arrearsOutVnd: arrearsOut });
    if (fromMain > 0n) {
      const last = await this.repository.lastLedger(context, wallet.walletId);
      await this.repository.insertLedger(context, { walletId: wallet.walletId, sequenceNo: (last?.sequenceNo ?? 0n) + 1n, kind: 'MONTH_DEBIT', deltaVnd: -fromMain, balanceAfterVnd: wallet.balanceVnd - fromMain, topupId: null, settlementId });
    }
    return this.repository.updateWallet(context, wallet, wallet.balanceVnd - fromMain, arrearsOut);
  }
}
