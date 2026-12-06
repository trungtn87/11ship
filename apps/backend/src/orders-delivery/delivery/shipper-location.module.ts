import { Module } from '@nestjs/common';
import { TransactionModule } from '../../platform/transaction/transaction.module';
import { ShipperLocationJanitor } from './shipper-location-janitor';
import { ShipperLocationReader, ShipperLocationRepository } from './shipper-location';

/** M14, the Shipper's latest position: one row per Shipper, no history. The reader is M06's location port. */
@Module({
  imports: [TransactionModule],
  providers: [ShipperLocationRepository, ShipperLocationReader, ShipperLocationJanitor],
  exports: [ShipperLocationRepository, ShipperLocationReader],
})
export class ShipperLocationModule {}
