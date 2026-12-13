import { DynamicModule, Module } from '@nestjs/common';
import { ShopModule } from '../../merchants/shop/shop.module';
import { ShopRevenueReader } from '../../orders-delivery/orders/shop-revenue-reader';
import { TransactionModule } from '../../platform/transaction/transaction.module';
import { ShopRevenueController } from './shop-revenue-controller';
import { ShopRevenueService } from './shop-revenue-service';

@Module({})
export class ShopRevenueModule {
  static register(auth: DynamicModule): DynamicModule {
    return {
      module: ShopRevenueModule,
      imports: [auth, ShopModule, TransactionModule],
      controllers: [ShopRevenueController],
      providers: [ShopRevenueReader, ShopRevenueService],
    };
  }
}
