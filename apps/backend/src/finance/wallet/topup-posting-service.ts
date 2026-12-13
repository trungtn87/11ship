import { randomUUID } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import { AppError, TechnicalError } from '../../platform/common/app-errors';
import { TransactionContext } from '../../platform/transaction/transaction-context';
import { TopupSettlementRepository } from './topup-settlement-repository';
import { MAX_WALLET_VND } from './wallet-types';
import { TopupSettler } from './topup-settler';

export interface CreditTopupInput {
  readonly walletId: string;
  readonly driverId: string;
  readonly requestId: string;
  readonly bankId: string;
  readonly systemAccountId: string;
  readonly canonicalTransactionId: string;
  readonly actualAmountVnd: bigint;
  readonly receivedAtIso: string;
  readonly settledBy: TopupSettler;
}

export interface CreditedTopup {
  readonly topupId: string;
  readonly sequenceNo: number;
  readonly balanceAfterVnd: bigint;
}

@Injectable()
export class TopupPostingService {
  constructor(private readonly repository: TopupSettlementRepository) {}

  async lockWalletOf(context: TransactionContext, walletId: string, driverId: string): Promise<boolean> {
    const wallet = await this.repository.lockWallet(context, walletId);
    return wallet !== undefined && wallet.driverId === driverId;
  }

  async creditTopup(context: TransactionContext, input: CreditTopupInput): Promise<CreditedTopup> {
    if (input.actualAmountVnd <= 0n || input.actualAmountVnd > MAX_WALLET_VND) {
      throw new TechnicalError('internal', 'Invalid top-up amount');
    }
    const wallet = await this.repository.lockWallet(context, input.walletId);
    if (wallet === undefined || wallet.driverId !== input.driverId) {
      throw new TechnicalError('internal', 'Wallet does not belong to the request owner');
    }
    const account = await this.repository.lockAccountShared(context, input.systemAccountId);
    if (account === undefined || account.bankId !== input.bankId || !account.canReceive) {
      throw new AppError('TOPUP_ACCOUNT_NOT_RECEIVING');
    }
    const balanceAfter = wallet.balanceVnd + input.actualAmountVnd;
    if (balanceAfter > MAX_WALLET_VND) {
      throw new AppError('TOPUP_WALLET_LIMIT_EXCEEDED');
    }
    const last = await this.repository.lastLedger(context, input.walletId);
    if ((last?.balanceAfterVnd ?? 0n) !== wallet.balanceVnd) {
      throw new TechnicalError('internal', 'Wallet balance differs from its ledger');
    }
    const topupId = randomUUID();
    const bankRecordId = randomUUID();
    const recorded = await this.repository.insertBankRecord(context, {
      bankRecordId,
      bankId: input.bankId,
      systemAccountId: input.systemAccountId,
      canonicalTransactionId: input.canonicalTransactionId,
      amountVnd: input.actualAmountVnd,
      occurredAtIso: input.receivedAtIso,
      topupId,
    });
    if (!recorded) {
      throw new AppError('BANK_TRANSACTION_ALREADY_RECORDED');
    }
    await this.repository.insertTopup(context, {
      topupId,
      walletId: input.walletId,
      requestId: input.requestId,
      bankRecordId,
      amountVnd: input.actualAmountVnd,
      receivedAtIso: input.receivedAtIso,
      settledBy: input.settledBy,
    });
    const sequenceNo = (last?.sequenceNo ?? 0) + 1;
    await this.repository.insertTopupLedger(context, { entryId: randomUUID(), walletId: input.walletId, sequenceNo, deltaVnd: input.actualAmountVnd, balanceAfterVnd: balanceAfter, topupId });
    await this.repository.addToBalance(context, { walletId: input.walletId, expectedVersion: wallet.version, newBalanceVnd: balanceAfter });
    return { topupId, sequenceNo, balanceAfterVnd: balanceAfter };
  }
}
