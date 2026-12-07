import { Module } from '@nestjs/common';
import { APP_CONFIG, AppConfig } from '../../platform/config/app-config';
import { M14GatewayProbe } from './m14-gateway-probe';
import { M14_ROUTING, M14RouteClient } from './m14-route-client';

@Module({
  providers: [{ provide: M14_ROUTING, useFactory: (config: AppConfig) => config.m14Routing, inject: [APP_CONFIG] }, M14RouteClient, M14GatewayProbe],
  exports: [M14RouteClient],
})
export class M14RoutingModule {}
