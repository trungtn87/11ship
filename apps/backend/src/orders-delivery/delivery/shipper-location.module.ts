import { Module } from '@nestjs/common';
import { TransactionModule } from '../../platform/transaction/transaction.module';
import { ShipperLocationJanitor } from './shipper-location-janitor';
import { ShipperLocationReader, ShipperLocationRepository } from './shipper-location';

@Module({
  imports: [TransactionModule],
  providers: [ShipperLocationRepository, ShipperLocationReader, ShipperLocationJanitor],
  exports: [ShipperLocationRepository, ShipperLocationReader],
})
export class ShipperLocationModule {}
