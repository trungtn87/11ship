import { DynamicModule, Module } from '@nestjs/common';
import { AdminChallengeRepository } from '../../admin/admin-auth/admin-challenge-repository';
import { AdminMembershipRepository } from '../../admin/admin-auth/admin-membership-repository';
import { AdminSessionRepository } from '../../admin/admin-auth/admin-session-repository';
import { AuditModule } from '../../platform/audit/audit.module';
import { IdempotencyModule } from '../../platform/idempotency/idempotency.module';
import { TransactionModule } from '../../platform/transaction/transaction.module';
import { OutboxModule } from '../../platform/outbox/outbox.module';
import { AccountRecoveryController, AdminAccountRecoveryController } from './account-recovery.controller';
import { AccountRecoveryService } from './account-recovery-service';

@Module({})
export class AccountRecoveryModule {
  static register(auth: DynamicModule): DynamicModule {
    return {
      module: AccountRecoveryModule,
      imports: [auth, TransactionModule, AuditModule, IdempotencyModule, OutboxModule],
      controllers: [AccountRecoveryController, AdminAccountRecoveryController],
      providers: [AccountRecoveryService, AdminMembershipRepository, AdminSessionRepository, AdminChallengeRepository],
    };
  }
}
