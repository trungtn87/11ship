import { DriverModule } from '../driver/driver.module';
import { OrderTimeoutSweeper } from '../order-timeouts/order-timeout-sweeper';
import { DynamicModule, Module } from '@nestjs/common';
import { CustomersModule } from '../../accounts/customers/customers.module';
import { DeliveryCoreModule } from '../delivery/delivery-core.module';
import { M14RoutingModule } from '../delivery/m14-routing.module';
import { IdempotencyModule } from '../../platform/idempotency/idempotency.module';
import { AddressChangeModule } from '../address-change/address-change.module';
import { MenuModule } from '../../merchants/menu/menu.module';
import { ShopSetupCoreModule } from '../../merchants/shop-setup/shop-setup-core.module';
import { ShopModule } from '../../merchants/shop/shop.module';
import { TransactionModule } from '../../platform/transaction/transaction.module';
import { OrderCustomerController } from './order-customer.controller';
import { OrderCustomerDeliveryService } from './order-customer-delivery-service';
import { OrderCustomerService } from './order-customer-service';
import { OrderShopController } from './order-shop.controller';
import { OrderShopService } from './order-shop-service';
import { DispatchReminderSweeper } from './dispatch-reminder-sweeper';
import { OrderSweeper, OrderSweeperRunner } from './order-sweeper';
import { RouteSnapshotJanitor, RouteSnapshotJanitorRuntime } from './route-snapshot-janitor';
import { OrderViews } from './order-views';
import { OrdersCoreModule } from './orders-core.module';
import { InvoiceBuyerModule } from '../../finance/invoice-buyer/invoice-buyer.module';
import { ShopWalletModule } from '../../finance/shop-wallet/shop-wallet.module';
import { ShopWalletApiService } from '../../finance/shop-wallet/shop-wallet-api-service';
import { ShopWalletController } from '../../finance/shop-wallet/shop-wallet.controller';
import { WalletModule } from '../../finance/wallet/wallet.module';

@Module({})
export class OrdersModule {
  static register(auth: DynamicModule, delivery: DynamicModule): DynamicModule {
    return {
      module: OrdersModule,
      imports: [DriverModule, ShopWalletModule, InvoiceBuyerModule, WalletModule, auth, delivery, DeliveryCoreModule.register(auth), OrdersCoreModule, MenuModule.register(auth), CustomersModule.register(auth), ShopModule, ShopSetupCoreModule, M14RoutingModule, TransactionModule, IdempotencyModule, AddressChangeModule.register(auth)],
      controllers: [OrderCustomerController, OrderShopController, ShopWalletController],
      providers: [ShopWalletApiService, OrderTimeoutSweeper, OrderCustomerService, OrderCustomerDeliveryService, OrderShopService, OrderViews, DispatchReminderSweeper, OrderSweeper, OrderSweeperRunner, RouteSnapshotJanitor, RouteSnapshotJanitorRuntime],
      exports: [OrderSweeper],
    };
  }
}
