import { CustomersRepository } from '../../accounts/customers/customers-repository';
import { SystemSettingsRepository } from '../../admin/system-settings/system-settings-repository';
import { ServiceAreaRepository } from '../../merchants/shop/service-area-repository';
import { NotificationRepository } from '../../notifications/notification-repository';
import { NotificationPushQueue } from '../../notifications/notification-push-queue';
import { MarketController } from '../market/market.controller';
import { MarketAlerts } from '../market/market-alerts';
import { MarketService } from '../market/market-service';
import { MarketShipping } from '../market/market-shipping';
import { DynamicModule, Module } from '@nestjs/common';
import { AuditModule } from '../../platform/audit/audit.module';
import { DriverModule } from '../driver/driver.module';
import { IdempotencyModule } from '../../platform/idempotency/idempotency.module';
import { ShipperSettlementModule } from '../../finance/shipper-settlement/shipper-settlement.module';
import { TransactionModule } from '../../platform/transaction/transaction.module';
import { DeliveryCoreModule } from './delivery-core.module';
import { ORDER_DELIVERY_PORT } from './delivery-order-port';
import { OrdersCoreModule } from '../orders/orders-core.module';
import { OrderDeliveryAdapter } from '../orders/order-delivery-adapter';
import { DeliveryCustomerController } from './delivery-customer.controller';
import { DeliveryCustomerService } from './delivery-customer-service';
import { DeliveryShipperController } from './delivery-shipper.controller';
import { DeliveryShipperService } from './delivery-shipper-service';
import { DeliveryShopController } from './delivery-shop.controller';
import { DeliveryShopService } from './delivery-shop-service';
import { DeliverySweeper, DeliverySweeperRunner } from './delivery-sweeper';
import { DeliveryTrackingPublicController } from './delivery-tracking-public.controller';
import { M14RoutingModule } from './m14-routing.module';
import { AddressChangeModule } from '../address-change/address-change.module';

@Module({})
export class DeliveryModule {
  static register(auth: DynamicModule): DynamicModule {
    return {
      module: DeliveryModule,
      imports: [auth, DeliveryCoreModule.register(auth), OrdersCoreModule, M14RoutingModule, DriverModule, TransactionModule, IdempotencyModule, AuditModule, ShipperSettlementModule, AddressChangeModule.register(auth)],
      controllers: [MarketController, DeliveryShopController, DeliveryShipperController, DeliveryCustomerController, DeliveryTrackingPublicController],
      providers: [MarketService, MarketShipping, MarketAlerts, CustomersRepository, ServiceAreaRepository, SystemSettingsRepository, NotificationRepository, NotificationPushQueue, DeliveryShopService, DeliveryShipperService, DeliveryCustomerService, DeliverySweeper, DeliverySweeperRunner, { provide: ORDER_DELIVERY_PORT, useExisting: OrderDeliveryAdapter }],
      exports: [DeliverySweeper, DeliveryShopService, DeliveryCustomerService],
    };
  }
}
