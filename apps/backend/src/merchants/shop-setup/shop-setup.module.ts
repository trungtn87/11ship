import { DynamicModule, Module } from '@nestjs/common';
import { TransactionModule } from '../../platform/transaction/transaction.module';
import { ShopModule } from '../shop/shop.module';
import { ShopSetupController } from './shop-setup.controller';
import { ShopSetupCoreModule } from './shop-setup-core.module';
import { ShopSetupQueryService } from './shop-setup-query-service';

@Module({})
export class ShopSetupModule {
  static register(auth: DynamicModule): DynamicModule {
    return {
      module: ShopSetupModule,
      imports: [auth, ShopModule, ShopSetupCoreModule, TransactionModule],
      controllers: [ShopSetupController],
      providers: [ShopSetupQueryService],
    };
  }
}
