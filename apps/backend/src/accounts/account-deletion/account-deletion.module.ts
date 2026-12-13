import { DynamicModule, Module } from '@nestjs/common';
import { AuditModule } from '../../platform/audit/audit.module';
import { IdempotencyModule } from '../../platform/idempotency/idempotency.module';
import { OutboxModule } from '../../platform/outbox/outbox.module';
import { DriverModule } from '../../orders-delivery/driver/driver.module';
import { WalletModule } from '../../finance/wallet/wallet.module';
import { TransactionModule } from '../../platform/transaction/transaction.module';
import { AccountDeletionController, DeleteAccountPageController } from './account-deletion.controller';
import { AccountDeletionLimiter } from './account-deletion-limiter';
import { AccountDeletionService } from './account-deletion-service';
import { AccountErasureService } from './account-erasure-service';
import { AccountErasureRepository } from './account-erasure-repository';
import { ClientAccountErasureController } from './account-erasure.controller';
import { AccountDeletionSweeper, AccountDeletionSweeperRunner } from './account-deletion-sweeper';

@Module({})
export class AccountDeletionModule {
  static register(auth: DynamicModule): DynamicModule {
    return {
      module: AccountDeletionModule,
      imports: [auth, TransactionModule, AuditModule, IdempotencyModule, OutboxModule, DriverModule, WalletModule],
      controllers: [AccountDeletionController, DeleteAccountPageController, ClientAccountErasureController],
      providers: [AccountDeletionLimiter, AccountDeletionService, AccountDeletionSweeper, AccountDeletionSweeperRunner, AccountErasureRepository, AccountErasureService],
    };
  }
}
