import { Module } from '@nestjs/common';
import { WalletModule } from '../../finance/wallet/wallet.module';
import { DeliveryOfferReader, ShipperWorkReader } from './delivery-ports';
import { DeliveryReportReader } from './delivery-report-reader';
import { DeliveryRepository } from './delivery-repository';

@Module({
  imports: [WalletModule],
  providers: [DeliveryRepository, DeliveryOfferReader, ShipperWorkReader, DeliveryReportReader],
  exports: [DeliveryRepository, DeliveryOfferReader, ShipperWorkReader, DeliveryReportReader],
})
export class DeliveryReadModule {}
