import { WalletModule } from '../../finance/wallet/wallet.module';
import { DynamicModule, Module } from '@nestjs/common';
import { AuditModule } from '../../platform/audit/audit.module';
import { DriverModule } from '../driver/driver.module';
import { IdempotencyModule } from '../../platform/idempotency/idempotency.module';
import { ShipperLocationModule } from '../delivery/shipper-location.module';
import { ShipperSettlementModule } from '../../finance/shipper-settlement/shipper-settlement.module';
import { OutboxModule } from '../../platform/outbox/outbox.module';
import { TransactionModule } from '../../platform/transaction/transaction.module';
import { ShipperSelfController } from './shipper-self.controller';
import { ShipperSelfService } from './shipper-self-service';

@Module({})
export class ShipperSelfModule {
  static register(auth: DynamicModule): DynamicModule {
    return {
      module: ShipperSelfModule,
      imports: [auth, DriverModule, WalletModule, TransactionModule, IdempotencyModule, AuditModule, OutboxModule, ShipperLocationModule, ShipperSettlementModule],
      controllers: [ShipperSelfController],
      providers: [ShipperSelfService],
    };
  }
}
