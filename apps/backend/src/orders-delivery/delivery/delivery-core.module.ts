import { DynamicModule, Module } from '@nestjs/common';
import { AuditModule } from '../../platform/audit/audit.module';
import { DriverModule } from '../driver/driver.module';
import { IdempotencyModule } from '../../platform/idempotency/idempotency.module';
import { OutboxModule } from '../../platform/outbox/outbox.module';
import { ShippingEligibilityModule } from '../shipping-policy/shipping-eligibility.module';
import { ShopModule } from '../../merchants/shop/shop.module';
import { TransactionModule } from '../../platform/transaction/transaction.module';
import { WalletModule } from '../../finance/wallet/wallet.module';
import { DeliveryActors } from './delivery-actors';
import { MarketAlertsModule } from '../market/market-alerts.module';
import { MarketFulfillment } from '../market/market-fulfillment';
import { DeliveryCancel } from './delivery-cancel';
import { DeliveryHandback } from './delivery-handback';
import { DeliveryReadModule } from './delivery-read.module';
import { DeliveryRecorder } from './delivery-recorder';
import { DeliveryViews } from './delivery-views';
import { OrdersCoreModule } from '../orders/orders-core.module';
import { FeeAnswerExpiry } from './fee-answer-expiry';
import { AddressChangeReadModule } from '../address-change/address-change-read.module';
import { ShipperLocationModule } from './shipper-location.module';

@Module({})
export class DeliveryCoreModule {
  static register(auth: DynamicModule): DynamicModule {
    return {
      module: DeliveryCoreModule,
      imports: [MarketAlertsModule, auth, TransactionModule, IdempotencyModule, AuditModule, OutboxModule, DriverModule, ShopModule, WalletModule, ShippingEligibilityModule, DeliveryReadModule, ShipperLocationModule, AddressChangeReadModule, OrdersCoreModule],
      providers: [MarketFulfillment, DeliveryActors, DeliveryViews, DeliveryRecorder, DeliveryCancel, DeliveryHandback, FeeAnswerExpiry],
      exports: [MarketFulfillment, MarketAlertsModule, DeliveryActors, DeliveryViews, DeliveryRecorder, DeliveryCancel, DeliveryHandback, FeeAnswerExpiry, DeliveryReadModule, ShipperLocationModule, WalletModule, ShippingEligibilityModule, AddressChangeReadModule],
    };
  }
}
