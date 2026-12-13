import { DynamicModule, Module } from '@nestjs/common';
import { AuditModule } from '../../platform/audit/audit.module';
import { DriverModule } from '../../orders-delivery/driver/driver.module';
import { IdempotencyModule } from '../../platform/idempotency/idempotency.module';
import { TransactionModule } from '../../platform/transaction/transaction.module';
import { CustomerProfileController } from './customer-profile.controller';
import { CustomerProfileService } from './customer-profile-service';

@Module({})
export class CustomerProfileModule {
  static register(auth: DynamicModule): DynamicModule {
    return {
      module: CustomerProfileModule,
      imports: [auth, DriverModule, TransactionModule, IdempotencyModule, AuditModule],
      controllers: [CustomerProfileController],
      providers: [CustomerProfileService],
    };
  }
}
