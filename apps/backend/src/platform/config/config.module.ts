import { DynamicModule, Module } from '@nestjs/common';
import { APP_CONFIG, AppConfig } from './app-config';
import { ShipperFreeWindow } from './shipper-free-window';
import { ShopFeeFreeWindow } from './shop-fee-free-window';

@Module({})
export class ConfigModule {
  // The configuration is validated once by the caller (main.ts or a test) and injected,
  // so the module itself never reads process.env.
  static forRoot(config: AppConfig): DynamicModule {
    return {
      module: ConfigModule,
      global: true,
      providers: [{ provide: APP_CONFIG, useValue: config }, ShipperFreeWindow, ShopFeeFreeWindow],
      exports: [APP_CONFIG, ShipperFreeWindow, ShopFeeFreeWindow],
    };
  }
}
