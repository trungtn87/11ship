import { ShipperSettlementModule } from '../shipper-settlement/shipper-settlement.module';
import { DynamicModule, Module } from '@nestjs/common';
import { AuditModule } from '../../platform/audit/audit.module';
import { DriverModule } from '../../orders-delivery/driver/driver.module';
import { IdempotencyModule } from '../../platform/idempotency/idempotency.module';
import { OutboxModule } from '../../platform/outbox/outbox.module';
import { TransactionModule } from '../../platform/transaction/transaction.module';
import { InvoiceBuyerModule } from '../invoice-buyer/invoice-buyer.module';
import { WalletModule } from '../wallet/wallet.module';
import { DriverWalletAccess } from './driver-wallet-access';
import { DriverWalletController } from './driver-wallet.controller';
import { DriverWalletService } from './driver-wallet-service';
import { DriverWithdrawalService } from './driver-withdrawal-service';

@Module({})
export class DriverWalletModule {
  static register(auth: DynamicModule): DynamicModule {
    return {
      module: DriverWalletModule,
      imports: [ShipperSettlementModule, auth, DriverModule, WalletModule, InvoiceBuyerModule, TransactionModule, IdempotencyModule, AuditModule, OutboxModule],
      controllers: [DriverWalletController],
      providers: [DriverWalletAccess, DriverWalletService, DriverWithdrawalService],
    };
  }
}
