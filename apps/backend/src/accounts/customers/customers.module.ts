import { DynamicModule, Module } from '@nestjs/common';
import { AuditModule } from '../../platform/audit/audit.module';
import { IdempotencyModule } from '../../platform/idempotency/idempotency.module';
import { TransactionModule } from '../../platform/transaction/transaction.module';
import { CustomersController } from './customers.controller';
import { CustomersRepository } from './customers-repository';
import { CustomersService } from './customers-service';
import { PlaceSearchService } from './place-search';

@Module({})
export class CustomersModule {
  static register(auth: DynamicModule): DynamicModule {
    return {
      module: CustomersModule,
      imports: [auth, TransactionModule, IdempotencyModule, AuditModule],
      controllers: [CustomersController],
      providers: [CustomersService, CustomersRepository, PlaceSearchService],
      exports: [CustomersService],
    };
  }
}
