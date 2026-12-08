import { Injectable } from '@nestjs/common';
import { AppError } from '../../platform/common/app-errors';
import { SmsGatewayOpsReader } from '../../integrations/sms-gateway/sms-gateway-ops-reader';
import { TransactionContext } from '../../platform/transaction/transaction-context';
import { TransactionManager } from '../../platform/transaction/transaction-manager';
import { JsonObject } from '../../platform/idempotency/idempotency-executor';
import { ArtifactStream, OpsIngestService } from './ops-ingest-service';
import { OpsTelemetryRepository } from './ops-telemetry-repository';

const REPORT_FRESH_MS = 3 * 60_000;

@Injectable()
export class OpsGatewayUpdate {
  constructor(
    private readonly transactions: TransactionManager,
    private readonly telemetry: OpsTelemetryRepository,
    private readonly gateways: SmsGatewayOpsReader,
    private readonly ingest: OpsIngestService,
  ) {}

  async ready(context: TransactionContext, deviceId: string, paused: boolean | null): Promise<boolean> {
    const t = (await this.telemetry.listTelemetry(context)).find((x) => x.deviceId === deviceId);
    if (t === undefined || Date.now() - t.reportedAtMs > REPORT_FRESH_MS || t.pendingReports !== 0 || t.currentTask !== 'IDLE' || paused !== true) {
      return false;
    }
    return !(await this.gateways.hasClaimedJob(context, deviceId));
  }

  async offer(context: TransactionContext, deviceId: string, versionCode: number | null, paused: boolean | null): Promise<JsonObject | null> {
    return this.ingest.gatewayOffer(context, versionCode, await this.ready(context, deviceId, paused));
  }

  async open(deviceId: string, releaseId: string, paused: boolean | null): Promise<ArtifactStream> {
    const ok = await this.transactions.withTransaction((context) => this.ready(context, deviceId, paused));
    if (!ok) {
      throw new AppError('OPS_UPDATE_NOT_READY');
    }
    return this.ingest.openArtifact(releaseId, ['GATEWAY']);
  }
}
