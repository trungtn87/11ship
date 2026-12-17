import { DynamicModule, Module } from '@nestjs/common';
import { OtpClientIp } from '../../accounts/auth/otp-client-ip';
import { APP_CONFIG, AppConfig } from '../../platform/config/app-config';
import { NotificationsReadModule } from '../../notifications/notifications-read.module';
import { TransactionModule } from '../../platform/transaction/transaction.module';
import { SystemSettingsReader } from '../system-settings/system-settings-reader';
import { SystemSettingsRepository } from '../system-settings/system-settings-repository';
import { OpsClientController } from './ops-client.controller';
import { OpsCollector } from './ops-collector';
import { OpsCoreModule } from './ops-core.module';
import { OpsRetention, OpsRuntime } from './ops-runtime';
import { NodeSystemProbe, OPS_SYSTEM_PROBE } from './ops-system-probe';

@Module({})
export class OpsModule {
  static register(auth: DynamicModule): DynamicModule {
    return {
      module: OpsModule,
      imports: [auth, TransactionModule, OpsCoreModule, NotificationsReadModule],
      controllers: [OpsClientController],
      providers: [
        { provide: OPS_SYSTEM_PROBE, inject: [APP_CONFIG], useFactory: (config: AppConfig) => new NodeSystemProbe({ host: config.host, port: config.port }) },
        OtpClientIp,
        SystemSettingsRepository,
        SystemSettingsReader,
        OpsRetention,
        OpsRuntime,
        OpsCollector,
      ],
      exports: [OpsRuntime, OpsRetention],
    };
  }
}
