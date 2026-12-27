import { DynamicModule, Module } from '@nestjs/common';
import { AuditModule } from '../../platform/audit/audit.module';
import { DriverModule } from '../../orders-delivery/driver/driver.module';
import { IdempotencyModule } from '../../platform/idempotency/idempotency.module';
import { OutboxModule } from '../../platform/outbox/outbox.module';
import { TransactionModule } from '../../platform/transaction/transaction.module';
import { InvoiceBuyerModule } from '../invoice-buyer/invoice-buyer.module';
import { WalletModule } from '../wallet/wallet.module';
import { TopupExpiryJob, TopupExpirySweeper } from './topup-expiry';
import { TopupRequestService } from './topup-request-service';
import { WalletTopupController } from './wallet-topup.controller';

@Module({})
export class WalletTopupModule {
  static register(auth: DynamicModule): DynamicModule {
    return {
      module: WalletTopupModule,
      imports: [auth, DriverModule, WalletModule, InvoiceBuyerModule, TransactionModule, IdempotencyModule, AuditModule, OutboxModule],
      controllers: [WalletTopupController],
      providers: [TopupRequestService, TopupExpiryJob, TopupExpirySweeper],
    };
  }
}
