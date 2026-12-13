import { Injectable } from '@nestjs/common';
import { TransactionContext } from '../../platform/transaction/transaction-context';
import { ShopWalletRepository, TopupRequestRow } from './shop-wallet-repository';
import { ShopWalletService, TopupCreditOutcome } from './shop-wallet-service';

@Injectable()
export class ShopTopupGateway {
  constructor(
    private readonly repository: ShopWalletRepository,
    private readonly wallets: ShopWalletService,
  ) {}

  findRequestByCode(context: TransactionContext, code: string): Promise<TopupRequestRow | undefined> {
    return this.repository.findRequestByCode(context, code);
  }

  topupExists(context: TransactionContext, bankId: string, systemAccountId: string, canonicalTransactionId: string): Promise<boolean> {
    return this.repository.topupExists(context, bankId, systemAccountId, canonicalTransactionId);
  }

  requestIdOfTopup(context: TransactionContext, bankId: string, systemAccountId: string, canonicalTransactionId: string): Promise<string | undefined> {
    return this.repository.requestIdOfTopup(context, bankId, systemAccountId, canonicalTransactionId);
  }

  creditTopupFromBank(context: TransactionContext, input: Parameters<ShopWalletService['creditTopupFromBank']>[1]): Promise<TopupCreditOutcome> {
    return this.wallets.creditTopupFromBank(context, input);
  }
}
