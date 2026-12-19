import { randomUUID } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import { AppError, TechnicalError } from '../../platform/common/app-errors';
import { ShopEligibilityReader } from '../../merchants/shop/shop-eligibility-reader';
import { ShopFeeFreeWindow } from '../../platform/config/shop-fee-free-window';
import { freshClockMs } from '../../platform/idempotency/idempotency-repository';
import { TransactionContext } from '../../platform/transaction/transaction-context';
import { monthKeyOf, nextMonthKey } from '../wallet/wallet-month';
import { FeeParameters, WalletFeeParametersRepository } from '../wallet/wallet-fee-parameters-repository';
import { TopupAutoLookupRepository } from '../wallet/topup-auto-lookup-repository';
import { ShopDebtReminderService } from './shop-debt-reminder-service';
import { ShopWalletRepository, ShopWalletRow, TopupRequestRow } from './shop-wallet-repository';

const MAX_WALLET_VND = 9_007_199_254_740_991n;

export type TopupCreditOutcome =
  | { readonly kind: 'credited'; readonly topupId: string }
  | { readonly kind: 'not_pending' }
  | { readonly kind: 'owner_closed' }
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
  readonly debtCapVnd: bigint;
  readonly availableAfterDebtVnd: bigint;
}

export function unbackedDebt(input: { readonly arrearsVnd: bigint; readonly monthFeesVnd: bigint; readonly balanceVnd: bigint; readonly promoRemainingVnd: bigint }): bigint {
  const uncovered = input.arrearsVnd + input.monthFeesVnd - input.balanceVnd - input.promoRemainingVnd;
  return uncovered > 0n ? uncovered : 0n;
}

export function acceptsOrders(debtCapVnd: bigint, unbacked: bigint): boolean {
  return debtCapVnd === 0n || unbacked < debtCapVnd;
}

@Injectable()
export class ShopWalletService {
  constructor(
    private readonly repository: ShopWalletRepository,
    private readonly freeWindow: ShopFeeFreeWindow,
    private readonly parameters: WalletFeeParametersRepository,
    private readonly shipperRegistry: TopupAutoLookupRepository,
    private readonly shops: ShopEligibilityReader,
    private readonly reminders: ShopDebtReminderService,
  ) {}

  async canAcceptOrders(context: TransactionContext, shopId: string, nowMs?: number): Promise<boolean> {
    const params = await this.parameters.feeParameters(context);
    if (this.#feeFreeAt(nowMs ?? (await freshClockMs(context)), params)) {
      return true;
    }
    return (await this.overview(context, shopId, nowMs)).canAcceptOrders;
  }

  async overview(context: TransactionContext, shopId: string, nowMs?: number): Promise<ShopWalletOverview> {
    const params = await this.parameters.feeParameters(context);
    const { wallet, nowMs: at } = await this.#lockSettled(context, shopId, nowMs);
    const feeFreeNow = this.#feeFreeAt(at, params);
    const month = monthKeyOf(at);
    const fees = await this.repository.accruedInMonth(context, wallet.walletId, month);
    let bucket = await this.repository.lockBucket(context, shopId, month);
    if (bucket === undefined && !feeFreeNow) {
      await this.repository.insertBucket(context, shopId, month, params.shopMonthlyPromoVnd);
      bucket = await this.repository.lockBucket(context, shopId, month);
    }
    const promoRemaining = bucket === undefined ? 0n : bucket.grantedVnd - bucket.usedVnd;
    const owed = wallet.arrearsVnd + fees;
    const unbacked = unbackedDebt({ arrearsVnd: wallet.arrearsVnd, monthFeesVnd: fees, balanceVnd: wallet.balanceVnd, promoRemainingVnd: promoRemaining });
    return {
      balanceVnd: wallet.balanceVnd,
      arrearsVnd: wallet.arrearsVnd,
      currentMonthKey: month,
      currentMonthFeesVnd: fees,
      owedVnd: owed,
      promoRemainingVnd: promoRemaining,
      feePerOrderVnd: feeFreeNow ? 0n : params.shopFeePerOrderVnd,
      feeFreeNow,
      canAcceptOrders: feeFreeNow || acceptsOrders(params.shopDebtCapVnd, unbacked),
      topupMinVnd: params.shopTopupMinVnd,
      debtCapVnd: params.shopDebtCapVnd,
      availableAfterDebtVnd: wallet.balanceVnd - owed,
    };
  }

  async accrueForCompletedOrder(context: TransactionContext, input: { readonly shopId: string; readonly orderId: string; readonly nowMs: number }): Promise<bigint> {
    const params = await this.parameters.feeParameters(context);
    if (this.#feeFreeAt(input.nowMs, params)) {
      return 0n;
    }
    const wallet = await this.#settledWallet(context, input.shopId, input.nowMs);
    let monthKey = monthKeyOf(input.nowMs);
    if (await this.repository.hasSettlement(context, wallet.walletId, monthKey)) {
      monthKey = monthKeyOf(await freshClockMs(context));
    }
    const inserted = await this.repository.insertAccrual(context, { walletId: wallet.walletId, shopId: input.shopId, orderId: input.orderId, monthKey, amountVnd: params.shopFeePerOrderVnd });
    if (inserted && this.reminders.isActive(params, input.nowMs)) {
      const unbacked = await this.#unbackedIn(context, wallet, params, monthKey, params.shopFeePerOrderVnd);
      await this.reminders.evaluate(context, { wallet, unbackedVnd: unbacked.now, priorUnbackedVnd: unbacked.before, params });
    }
    return inserted ? params.shopFeePerOrderVnd : 0n;
  }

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
    if (!(await this.shops.hasReachableOwner(context, wallet.shopId))) {
      return { kind: 'owner_closed' };
    }
    if (request.amountRequestedVnd !== input.amountVnd) {
      return { kind: 'amount_mismatch' };
    }
    if (!(await this.shipperRegistry.receivingAccountSharedLock(context, input.systemAccountId, input.bankId))) {
      return { kind: 'account_not_receiving' };
    }
    if (!this.#fits(wallet.balanceVnd, input.amountVnd)) {
      return { kind: 'wallet_limit' };
    }
    if ((await this.repository.topupExists(context, input.bankId, input.systemAccountId, input.canonicalTransactionId)) || (await this.repository.bankReceiptExists(context, input.bankId, input.systemAccountId, input.canonicalTransactionId)) || (await this.shipperRegistry.bankRecordExists(context, input.bankId, input.systemAccountId, input.canonicalTransactionId))) {
      return { kind: 'bank_record_exists' };
    }
    const at = input.nowMs ?? (await freshClockMs(context));
    const closed = await this.#settleClosedMonthsOnly(context, wallet, at);
    const settled = closed.wallet;
    const collectArrears = !this.freeWindow.isFreeAt(at);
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
    let after: ShopWalletRow;
    const arrearsPaid = !collectArrears ? 0n : settled.arrearsVnd < balanceNow ? settled.arrearsVnd : balanceNow;
    if (arrearsPaid > 0n) {
      const paymentId = randomUUID();
      const arrearsAfter = settled.arrearsVnd - arrearsPaid;
      await this.repository.insertArrearsPayment(context, { paymentId, walletId: wallet.walletId, topupId, amountVnd: arrearsPaid, arrearsBeforeVnd: settled.arrearsVnd, arrearsAfterVnd: arrearsAfter });
      await this.repository.insertLedger(context, { walletId: wallet.walletId, sequenceNo: (last?.sequenceNo ?? 0n) + 2n, kind: 'ARREARS_DEBIT', deltaVnd: -arrearsPaid, balanceAfterVnd: balanceNow - arrearsPaid, topupId: null, settlementId: null, arrearsPaymentId: paymentId });
      after = await this.repository.updateWallet(context, settled, balanceNow - arrearsPaid, arrearsAfter);
    } else {
      after = await this.repository.updateWallet(context, settled, balanceNow, settled.arrearsVnd);
    }
    const params = await this.parameters.feeParameters(context);
    if (this.reminders.isActive(params, at)) {
      const month = monthKeyOf(at);
      const unbackedVnd = (await this.#unbackedIn(context, after, params, month)).now;
      if (closed.settled) {
        await this.reminders.afterSettlement(context, { wallet: after, unbackedVnd, params, monthKey: month });
      } else {
        await this.reminders.evaluate(context, { wallet: after, unbackedVnd, params });
      }
    }
    await this.repository.confirmRequest(context, request);
    return { kind: 'credited', topupId };
  }

  lockSettledWallet(context: TransactionContext, shopId: string, nowMs?: number): Promise<ShopWalletRow> {
    return this.#settledWallet(context, shopId, nowMs);
  }

  async lockSettledWalletAt(context: TransactionContext, shopId: string): Promise<{ readonly wallet: ShopWalletRow; readonly nowMs: number }> {
    return this.#lockSettled(context, shopId, undefined);
  }

  async lockWalletOnly(context: TransactionContext, shopId: string): Promise<ShopWalletRow> {
    await this.repository.ensureWallet(context, shopId);
    const locked = await this.repository.lockByShop(context, shopId);
    if (locked === undefined) {
      throw new TechnicalError('internal', 'Shop wallet vanished');
    }
    return locked;
  }

  assertCreditFits(wallet: ShopWalletRow, creditVnd: bigint): void {
    if (!this.#fits(wallet.balanceVnd, creditVnd)) {
      throw new AppError('TOPUP_WALLET_LIMIT_EXCEEDED');
    }
  }

  async settleLocked(context: TransactionContext, wallet: ShopWalletRow, nowMs?: number): Promise<ShopWalletRow> {
    return this.#settleClosedMonths(context, wallet, nowMs ?? (await freshClockMs(context)));
  }

  async maxWithdrawable(context: TransactionContext, wallet: ShopWalletRow, nowMs?: number): Promise<bigint> {
    const fees = await this.repository.accruedInMonth(context, wallet.walletId, monthKeyOf(nowMs ?? (await freshClockMs(context))));
    const owed = wallet.arrearsVnd + fees;
    return wallet.balanceVnd > owed ? wallet.balanceVnd - owed : 0n;
  }

  async postWithdrawalEntry(context: TransactionContext, wallet: ShopWalletRow, input: { readonly kind: 'WITHDRAW_DEBIT' | 'WITHDRAW_REFUND'; readonly withdrawalId: string; readonly amountVnd: bigint }): Promise<ShopWalletRow> {
    const delta = input.kind === 'WITHDRAW_DEBIT' ? -input.amountVnd : input.amountVnd;
    const balanceAfter = wallet.balanceVnd + delta;
    if (input.kind === 'WITHDRAW_REFUND') {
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

  async #settledWallet(context: TransactionContext, shopId: string, nowMs: number | undefined): Promise<ShopWalletRow> {
    return (await this.#lockSettled(context, shopId, nowMs)).wallet;
  }

  async #lockSettled(context: TransactionContext, shopId: string, nowMs: number | undefined): Promise<{ readonly wallet: ShopWalletRow; readonly nowMs: number }> {
    const locked = await this.lockWalletOnly(context, shopId);
    const at = nowMs ?? (await freshClockMs(context));
    return { wallet: await this.#settleClosedMonths(context, locked, at), nowMs: at };
  }

  #feeFreeAt(nowMs: number, params: FeeParameters): boolean {
    return this.freeWindow.isFreeAt(nowMs) || params.shopFeePerOrderVnd === 0n;
  }

  #fits(balanceVnd: bigint, creditVnd: bigint): boolean {
    return balanceVnd + creditVnd <= MAX_WALLET_VND;
  }

  async #settleClosedMonths(context: TransactionContext, start: ShopWalletRow, nowMs: number): Promise<ShopWalletRow> {
    const closed = await this.#settleClosedMonthsOnly(context, start, nowMs);
    if (closed.settled) {
      const params = await this.parameters.feeParameters(context);
      if (this.reminders.isActive(params, nowMs)) {
        const month = monthKeyOf(nowMs);
        await this.reminders.afterSettlement(context, { wallet: closed.wallet, unbackedVnd: (await this.#unbackedIn(context, closed.wallet, params, month)).now, params, monthKey: month });
      }
    }
    return closed.wallet;
  }

  async #settleClosedMonthsOnly(context: TransactionContext, start: ShopWalletRow, nowMs: number): Promise<{ readonly wallet: ShopWalletRow; readonly settled: boolean }> {
    const current = monthKeyOf(nowMs);
    const feeMonths = await this.repository.unsettledMonths(context, start.walletId, current);
    if (feeMonths.length === 0 && start.arrearsVnd === 0n) {
      return { wallet: start, settled: false };
    }
    const lastSettled = await this.repository.lastSettledMonth(context, start.walletId);
    const firstDebtMonth = start.arrearsVnd > 0n && lastSettled !== undefined ? nextMonthKey(lastSettled) : undefined;
    const first = [...feeMonths, ...(firstDebtMonth === undefined ? [] : [firstDebtMonth])].sort()[0];
    if (first === undefined || first >= current) {
      return { wallet: start, settled: false };
    }
    const params = await this.parameters.feeParameters(context);
    let wallet = start;
    let settledAny = false;
    for (let month = first; month < current; month = nextMonthKey(month)) {
      const carriesDebt = wallet.arrearsVnd > 0n && (lastSettled === undefined || month > lastSettled);
      if (feeMonths.includes(month) || carriesDebt) {
        const next = await this.#settleMonth(context, wallet, month, params);
        settledAny = settledAny || next !== wallet;
        wallet = next;
      }
    }
    return { wallet, settled: settledAny };
  }

  async #unbackedIn(context: TransactionContext, wallet: ShopWalletRow, params: FeeParameters, monthKey: string, justAccruedVnd = 0n): Promise<{ readonly now: bigint; readonly before: bigint }> {
    const fees = await this.repository.accruedInMonth(context, wallet.walletId, monthKey);
    const bucket = await this.repository.lockBucket(context, wallet.shopId, monthKey);
    const promoRemainingVnd = bucket === undefined ? params.shopMonthlyPromoVnd : bucket.grantedVnd - bucket.usedVnd;
    const facts = { arrearsVnd: wallet.arrearsVnd, balanceVnd: wallet.balanceVnd, promoRemainingVnd };
    return { now: unbackedDebt({ ...facts, monthFeesVnd: fees }), before: unbackedDebt({ ...facts, monthFeesVnd: fees - justAccruedVnd }) };
  }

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
