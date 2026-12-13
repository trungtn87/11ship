import { Module } from '@nestjs/common';
import { AuditModule } from '../../platform/audit/audit.module';
import { DriverModule } from '../../orders-delivery/driver/driver.module';
import { OutboxModule } from '../../platform/outbox/outbox.module';
import { TransactionModule } from '../../platform/transaction/transaction.module';
import { WalletModule } from '../../finance/wallet/wallet.module';
import { ShopWalletModule } from '../../finance/shop-wallet/shop-wallet.module';
import { SepayReconciliationCursorRepository } from './sepay-reconciliation-cursor-repository';
import { SepayReconciliationService } from './sepay-reconciliation.service';
import { SepayReconciliationSweeper } from './sepay-reconciliation-sweeper';
import { SepaySettlementRepository } from './sepay-settlement-repository';
import { SepaySettlementService } from './sepay-settlement-service';
import { SepayWebhookController } from './sepay-webhook.controller';
import { SepayWebhookService } from './sepay-webhook.service';
import { HttpSepayTransactionsClient, SEPAY_TRANSACTIONS_CLIENT } from './sepay-transactions-client';

@Module({
  imports: [DriverModule, WalletModule, ShopWalletModule, TransactionModule, AuditModule, OutboxModule],
  controllers: [SepayWebhookController],
  providers: [
    SepaySettlementRepository,
    SepaySettlementService,
    SepayWebhookService,
    SepayReconciliationCursorRepository,
    SepayReconciliationService,
    SepayReconciliationSweeper,
    { provide: SEPAY_TRANSACTIONS_CLIENT, useClass: HttpSepayTransactionsClient },
  ],
  exports: [SepaySettlementRepository],
})
export class SepayModule {}
