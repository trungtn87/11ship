import { Body, Controller, Get, Headers, HttpCode, HttpException, HttpStatus, Inject, Param, Post, Query, Req, Res, StreamableFile, UseGuards } from '@nestjs/common';
import { OtpClientIp, OtpIpRequest } from '../../accounts/auth/otp-client-ip';
import { AuthenticatedRequest, AuthPrincipal } from '../../accounts/auth/auth-principal';
import { SessionAuthGuard } from '../../accounts/auth/session-auth.guard';
import { APP_CONFIG, AppConfig } from '../../platform/config/app-config';
import { AppError } from '../../platform/common/app-errors';
import { PublicRateLimiter } from '../../orders-delivery/delivery/public-rate-limiter';
import { REMEMBER_PHONE_ENABLED, ZALO_ORDERING_ENABLED } from '../system-settings/system-settings-constants';
import { SystemSettingsReader } from '../system-settings/system-settings-reader';
import { OpsIngestService } from './ops-ingest-service';
import { APP_UPDATE_DOWNLOAD_LIMIT_PER_MINUTE, OPS_INGEST_LIMIT_PER_MINUTE } from './ops-client-rate-limits';
import { parseAppUpdateCheck, parseBackupBody, parseClientLogs, parseDeployBody, parseProbeBody, parseReleaseId, parseVersionReport } from './ops-validation';

interface DownloadResponse {
  setHeader(name: string, value: string | number): unknown;
}

@Controller()
export class OpsClientController {
  private readonly ingestLimiter = new PublicRateLimiter(() => Date.now(), OPS_INGEST_LIMIT_PER_MINUTE);
  private readonly downloadLimiter = new PublicRateLimiter(() => Date.now(), APP_UPDATE_DOWNLOAD_LIMIT_PER_MINUTE);

  constructor(
    private readonly ingest: OpsIngestService,
    private readonly clientIp: OtpClientIp,
    private readonly settings: SystemSettingsReader,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  @Post('ops/ingest/probe')
  @HttpCode(200)
  async probe(@Req() req: OtpIpRequest, @Headers('authorization') authorization: string | undefined, @Body() body: unknown) {
    this.#refuseOverLimit(this.ingestLimiter, req);
    await this.ingest.authenticate(authorization, 'PROBE');
    return { data: await this.ingest.probe(parseProbeBody(body)) };
  }

  @Post('ops/ingest/backup')
  @HttpCode(200)
  async backup(@Req() req: OtpIpRequest, @Headers('authorization') authorization: string | undefined, @Body() body: unknown) {
    this.#refuseOverLimit(this.ingestLimiter, req);
    await this.ingest.authenticate(authorization, 'BACKUP');
    return { data: await this.ingest.backup(parseBackupBody(body)) };
  }

  @Post('ops/ingest/deploy')
  @HttpCode(200)
  async deploy(@Req() req: OtpIpRequest, @Headers('authorization') authorization: string | undefined, @Body() body: unknown) {
    this.#refuseOverLimit(this.ingestLimiter, req);
    await this.ingest.authenticate(authorization, 'DEPLOY');
    return { data: await this.ingest.deploy(parseDeployBody(body)) };
  }

  @UseGuards(SessionAuthGuard)
  @Post('ops/client/logs')
  @HttpCode(200)
  async logs(@Req() request: AuthenticatedRequest, @Body() body: unknown) {
    return { data: await this.ingest.clientLogs(this.#principal(request), parseClientLogs(body).entries) };
  }

  @UseGuards(SessionAuthGuard)
  @Post('ops/client/version')
  @HttpCode(200)
  async version(@Req() request: AuthenticatedRequest, @Body() body: unknown) {
    return { data: await this.ingest.versionReport(this.#principal(request), parseVersionReport(body)) };
  }

  @Get('app-updates/check')
  async check(@Query() query: unknown) {
    const q = parseAppUpdateCheck(query);
    const update = await this.ingest.updateCheck(q.component, q.versionCode);
    const rememberPhoneEnabled = await this.settings.isEnabled(REMEMBER_PHONE_ENABLED).catch(() => false);
    return { data: { ...update, wallet_ui_enabled: this.config.walletUiEnabled ?? false, remember_phone_enabled: rememberPhoneEnabled } };
  }

  @Get('zalo/config')
  async zaloConfig(@Req() req: OtpIpRequest) {
    this.#refuseOverLimit(this.ingestLimiter, req);
    const orderingEnabled = await this.settings.isEnabled(ZALO_ORDERING_ENABLED).catch(() => false);
    return { data: { ordering_enabled: orderingEnabled } };
  }

  @Get('app-updates/compatibility')
  async compatibility() {
    return { data: await this.ingest.compatibilityView() };
  }

  @Get('app-updates/download/:release_id')
  async download(@Param('release_id') id: string, @Req() req: OtpIpRequest, @Res({ passthrough: true }) response: DownloadResponse): Promise<StreamableFile> {
    this.#refuseOverLimit(this.downloadLimiter, req);
    const file = await this.ingest.openArtifact(parseReleaseId(id), ['FOOD', 'SHIP']);
    response.setHeader('Content-Type', 'application/vnd.android.package-archive');
    response.setHeader('Content-Length', file.sizeBytes);
    response.setHeader('Content-Disposition', `attachment; filename="${file.fileName}"`);
    response.setHeader('X-Checksum-SHA256', file.sha256);
    response.setHeader('Cache-Control', 'no-store');
    return new StreamableFile(file.stream);
  }

  #refuseOverLimit(limiter: PublicRateLimiter, req: OtpIpRequest): void {
    if (!limiter.allow(this.clientIp.identity(req))) {
      throw new HttpException('Too Many Requests', HttpStatus.TOO_MANY_REQUESTS);
    }
  }

  #principal(request: AuthenticatedRequest): AuthPrincipal {
    if (request.auth === undefined) {
      throw new AppError('SESSION_INVALID');
    }
    return request.auth;
  }
}
