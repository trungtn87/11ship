import { DynamicModule, Module } from '@nestjs/common';
import { AuditModule } from '../../platform/audit/audit.module';
import { IdempotencyModule } from '../../platform/idempotency/idempotency.module';
import { OutboxModule } from '../../platform/outbox/outbox.module';
import { TransactionModule } from '../../platform/transaction/transaction.module';
import { DeliveryCoreModule } from '../../orders-delivery/delivery/delivery-core.module';
import { WalletModule } from '../wallet/wallet.module';
import { ShopBankRepository } from './shop-bank-repository';
import { ShopWalletModule } from './shop-wallet.module';
import { ShopWithdrawalController } from './shop-withdrawal.controller';
import { ShopWithdrawalRepository } from './shop-withdrawal-repository';
import { ShopWithdrawalService } from './shop-withdrawal-service';

/**
 * The shop's bank account and withdrawals (Owner decision 2026-12-07) under /v1/shop/me/wallet. It sits ABOVE Auth (the very same object AppModule passes to its
 * imports), the shop wallet and the Delivery actors. The repositories are exported for the Administration side, which pays and settles the requests.
 */
@Module({})
export class ShopWithdrawalModule {
  static register(auth: DynamicModule): DynamicModule {
    return {
      module: ShopWithdrawalModule,
      imports: [auth, ShopWalletModule, WalletModule, DeliveryCoreModule.register(auth), TransactionModule, IdempotencyModule, AuditModule, OutboxModule],
      controllers: [ShopWithdrawalController],
      providers: [ShopBankRepository, ShopWithdrawalRepository, ShopWithdrawalService],
      exports: [ShopBankRepository, ShopWithdrawalRepository],
    };
  }
}
