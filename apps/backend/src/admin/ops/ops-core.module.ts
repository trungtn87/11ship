import { Module } from '@nestjs/common';
import { SmsGatewayOpsReader } from '../../integrations/sms-gateway/sms-gateway-ops-reader';
import { TransactionModule } from '../../platform/transaction/transaction.module';
import { FetchDiscordClient, OPS_DISCORD_CLIENT, OpsDiscordDispatcher } from './ops-discord';
import { APP_COMPAT, APP_COMPAT_MATRIX } from './ops-compat';
import { OpsEngine } from './ops-engine';
import { OpsGatewayUpdate } from './ops-gateway-update';
import { OpsIncidentRepository } from './ops-incident-repository';
import { OpsIngestService } from './ops-ingest-service';
import { OpsReleaseRepository } from './ops-release-repository';
import { OpsRepository } from './ops-repository';
import { OpsSettingsService } from './ops-settings-service';
import { OpsTelemetryRepository } from './ops-telemetry-repository';

@Module({
  imports: [TransactionModule],
  providers: [
    OpsRepository,
    OpsIncidentRepository,
    OpsReleaseRepository,
    OpsTelemetryRepository,
    SmsGatewayOpsReader,
    OpsSettingsService,
    OpsEngine,
    { provide: OPS_DISCORD_CLIENT, useFactory: () => new FetchDiscordClient() },
    OpsDiscordDispatcher,
    OpsIngestService,
    OpsGatewayUpdate,
    { provide: APP_COMPAT_MATRIX, useValue: APP_COMPAT },
  ],
  exports: [APP_COMPAT_MATRIX, OpsRepository, OpsIncidentRepository, OpsReleaseRepository, OpsTelemetryRepository, SmsGatewayOpsReader, OpsSettingsService, OpsEngine, OPS_DISCORD_CLIENT, OpsDiscordDispatcher, OpsIngestService, OpsGatewayUpdate],
})
export class OpsCoreModule {}
