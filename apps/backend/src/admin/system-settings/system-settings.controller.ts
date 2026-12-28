import { TimeoutPolicyService } from '../../orders-delivery/order-timeouts/timeout-policy-service';
import { randomUUID } from 'node:crypto';
import { BadRequestException, Body, Controller, Get, Header, Param, ParseUUIDPipe, StreamableFile, Headers, HttpCode, Inject, Post, Query, Req, Res } from '@nestjs/common';
import { ADMIN_AUTH_CONFIG } from '../admin-auth/admin-auth-config.provider';
import { ADMIN_SESSION_COOKIE } from '../admin-auth/admin-auth-constants';
import { isJsonContentType } from '../admin-auth/admin-auth-validation';
import { readCookieToken } from '../admin-auth/admin-cookies';
import { AdminLimiter } from '../admin-auth/admin-limiter';
import { resolveClientIp } from '../admin-auth/client-ip';
import { AppError } from '../../platform/common/app-errors';
import { AdminAuthConfig } from '../../platform/config/admin-auth-config';
import { SystemSettingsService } from './system-settings-service';
import { parseEinvoiceSettingBody, parseMenuModerationSettingBody, parsePhoneVerificationBody, parseMarketReview, parseMarketSettingBody, parseRankingSettingBody, parseRememberPhoneSettingBody, parseZaloOrderingSettingBody } from './system-settings-validation';

interface AdminRequest {
  readonly headers: Readonly<Record<string, string | string[] | undefined>>;
  readonly socket: { readonly remoteAddress?: string };
  readonly requestId?: string;
}

interface StatusResponse {
  status(code: number): unknown;
}

@Controller('admin/system-settings')
export class SystemSettingsController {
  readonly #origins: ReadonlySet<string>;
  readonly #trustedProxies: ReadonlySet<string>;

  constructor(
    private readonly settings: SystemSettingsService,
    private readonly timeouts: TimeoutPolicyService,
    private readonly limiter: AdminLimiter,
    @Inject(ADMIN_AUTH_CONFIG) config: AdminAuthConfig,
  ) {
    this.#origins = new Set(config.allowedOrigins);
    this.#trustedProxies = new Set(config.trustedProxyIps);
  }

  @Get('phone-verification')
  async read(@Query() query: unknown, @Req() request: AdminRequest) {
    if (typeof query === 'object' && query !== null && Object.keys(query).length > 0) {
      throw new BadRequestException();
    }
    const origin = request.headers.origin;
    if (origin !== undefined && (typeof origin !== 'string' || !this.#origins.has(origin))) {
      throw new AppError('ADMIN_CSRF_INVALID');
    }
    const token = readCookieToken(request.headers.cookie, ADMIN_SESSION_COOKIE);
    return { data: await this.settings.readPhoneVerification(token) };
  }

  @Post('phone-verification')
  @HttpCode(200)
  async update(
    @Body() body: unknown,
    @Req() request: AdminRequest,
    @Res({ passthrough: true }) response: StatusResponse,
    @Headers('x-csrf-token') csrf: string | string[] | undefined,
    @Headers('idempotency-key') idempotencyKey: string | string[] | undefined,
  ) {
    await this.#ingress(request);
    const input = parsePhoneVerificationBody(body);
    const token = readCookieToken(request.headers.cookie, ADMIN_SESSION_COOKIE);
    const outcome = await this.settings.updatePhoneVerification(token, csrf, input, idempotencyKey, {
      requestId: request.requestId ?? randomUUID(),
    });
    response.status(outcome.status);
    return { data: outcome.payload };
  }

  @Get('market-reports')
  async marketReports(@Query() query: unknown, @Req() request: AdminRequest) {
    if (typeof query === 'object' && query !== null && Object.keys(query).length > 0) {
      throw new BadRequestException();
    }
    const origin = request.headers.origin;
    if (origin !== undefined && (typeof origin !== 'string' || !this.#origins.has(origin))) {
      throw new AppError('ADMIN_CSRF_INVALID');
    }
    const token = readCookieToken(request.headers.cookie, ADMIN_SESSION_COOKIE);
    return { data: await this.settings.marketReports(token) };
  }

  @Get('market-reports/:id/image')
  @Header('Cache-Control','private, no-store')
  async marketImage(@Param('id', ParseUUIDPipe) id: string, @Req() request: AdminRequest) {
    const origin = request.headers.origin;
    if (origin !== undefined && (typeof origin !== 'string' || !this.#origins.has(origin))) throw new AppError('ADMIN_CSRF_INVALID');
    const token = readCookieToken(request.headers.cookie, ADMIN_SESSION_COOKIE);
    return new StreamableFile(await this.settings.marketImage(token, id), { type: 'image/png' });
  }

  @Post('market-reports')
  @HttpCode(200)
  async reviewMarket(
    @Body() body: unknown,
    @Req() request: AdminRequest,
    @Res({ passthrough: true }) response: StatusResponse,
    @Headers('x-csrf-token') csrf: string | string[] | undefined,
    @Headers('idempotency-key') idempotencyKey: string | string[] | undefined,
  ) {
    await this.#ingress(request);
    const input = parseMarketReview(body);
    const token = readCookieToken(request.headers.cookie, ADMIN_SESSION_COOKIE);
    const outcome = await this.settings.reviewMarket(token, csrf, input, idempotencyKey, request.requestId ?? randomUUID());
    response.status(outcome.status);
    return { data: outcome.payload };
  }

  @Post('market')
  @HttpCode(200)
  async updateMarket(
    @Body() body: unknown,
    @Req() request: AdminRequest,
    @Res({ passthrough: true }) response: StatusResponse,
    @Headers('x-csrf-token') csrf: string | string[] | undefined,
    @Headers('idempotency-key') idempotencyKey: string | string[] | undefined,
  ) {
    await this.#ingress(request);
    const input = parseMarketSettingBody(body);
    const token = readCookieToken(request.headers.cookie, ADMIN_SESSION_COOKIE);
    const outcome = await this.settings.updateMarket(token, csrf, input, idempotencyKey, {
      requestId: request.requestId ?? randomUUID(),
    });
    response.status(outcome.status);
    return { data: outcome.payload };
  }

  @Post('ranking')
  @HttpCode(200)
  async updateRanking(
    @Body() body: unknown,
    @Req() request: AdminRequest,
    @Res({ passthrough: true }) response: StatusResponse,
    @Headers('x-csrf-token') csrf: string | string[] | undefined,
    @Headers('idempotency-key') idempotencyKey: string | string[] | undefined,
  ) {
    await this.#ingress(request);
    const input = parseRankingSettingBody(body);
    const token = readCookieToken(request.headers.cookie, ADMIN_SESSION_COOKIE);
    const outcome = await this.settings.updateRanking(token, csrf, input, idempotencyKey, {
      requestId: request.requestId ?? randomUUID(),
    });
    response.status(outcome.status);
    return { data: outcome.payload };
  }

  @Post('zalo-ordering')
  @HttpCode(200)
  async updateZaloOrdering(
    @Body() body: unknown,
    @Req() request: AdminRequest,
    @Res({ passthrough: true }) response: StatusResponse,
    @Headers('x-csrf-token') csrf: string | string[] | undefined,
    @Headers('idempotency-key') idempotencyKey: string | string[] | undefined,
  ) {
    await this.#ingress(request);
    const input = parseZaloOrderingSettingBody(body);
    const token = readCookieToken(request.headers.cookie, ADMIN_SESSION_COOKIE);
    const outcome = await this.settings.updateZaloOrdering(token, csrf, input, idempotencyKey, {
      requestId: request.requestId ?? randomUUID(),
    });
    response.status(outcome.status);
    return { data: outcome.payload };
  }

  @Post('einvoice')
  @HttpCode(200)
  async updateEinvoice(
    @Body() body: unknown,
    @Req() request: AdminRequest,
    @Res({ passthrough: true }) response: StatusResponse,
    @Headers('x-csrf-token') csrf: string | string[] | undefined,
    @Headers('idempotency-key') idempotencyKey: string | string[] | undefined,
  ) {
    await this.#ingress(request);
    const input = parseEinvoiceSettingBody(body);
    const token = readCookieToken(request.headers.cookie, ADMIN_SESSION_COOKIE);
    const outcome = await this.settings.updateEinvoice(token, csrf, input, idempotencyKey, {
      requestId: request.requestId ?? randomUUID(),
    });
    response.status(outcome.status);
    return { data: outcome.payload };
  }

  @Post('einvoice-check')
  @HttpCode(200)
  async checkEinvoice(@Body() body: unknown, @Req() request: AdminRequest, @Headers('x-csrf-token') csrf: string | string[] | undefined) {
    await this.#ingress(request);
    if (typeof body !== 'object' || body === null || Array.isArray(body) || Object.keys(body).length > 0) {
      throw new BadRequestException();
    }
    const token = readCookieToken(request.headers.cookie, ADMIN_SESSION_COOKIE);
    return { data: await this.settings.checkEinvoice(token, csrf) };
  }

  @Post('remember-phone')
  @HttpCode(200)
  async updateRememberPhone(
    @Body() body: unknown,
    @Req() request: AdminRequest,
    @Res({ passthrough: true }) response: StatusResponse,
    @Headers('x-csrf-token') csrf: string | string[] | undefined,
    @Headers('idempotency-key') idempotencyKey: string | string[] | undefined,
  ) {
    await this.#ingress(request);
    const input = parseRememberPhoneSettingBody(body);
    const token = readCookieToken(request.headers.cookie, ADMIN_SESSION_COOKIE);
    const outcome = await this.settings.updateRememberPhone(token, csrf, input, idempotencyKey, {
      requestId: request.requestId ?? randomUUID(),
    });
    response.status(outcome.status);
    return { data: outcome.payload };
  }

  @Post('menu-moderation')
  @HttpCode(200)
  async updateMenuModeration(
    @Body() body: unknown,
    @Req() request: AdminRequest,
    @Res({ passthrough: true }) response: StatusResponse,
    @Headers('x-csrf-token') csrf: string | string[] | undefined,
    @Headers('idempotency-key') idempotencyKey: string | string[] | undefined,
  ) {
    await this.#ingress(request);
    const input = parseMenuModerationSettingBody(body);
    const token = readCookieToken(request.headers.cookie, ADMIN_SESSION_COOKIE);
    const outcome = await this.settings.updateMenuModeration(token, csrf, input, idempotencyKey, {
      requestId: request.requestId ?? randomUUID(),
    });
    response.status(outcome.status);
    return { data: outcome.payload };
  }

  @Get('order-timeouts')
  async readTimeouts(@Req() request: AdminRequest) {
    const origin=request.headers.origin;
    if(origin!==undefined && (typeof origin!=='string'||!this.#origins.has(origin)))throw new AppError('ADMIN_CSRF_INVALID');
    return {data:await this.timeouts.read(readCookieToken(request.headers.cookie,ADMIN_SESSION_COOKIE))};
  }
  @Post('order-timeouts')
  @HttpCode(200)
  async saveTimeouts(@Body() body:unknown,@Req() request:AdminRequest,@Headers('x-csrf-token') csrf:unknown,@Headers('idempotency-key') key:string|string[]|undefined) {
    await this.#ingress(request);
    const result=await this.timeouts.save(readCookieToken(request.headers.cookie,ADMIN_SESSION_COOKIE),csrf,body,key,request.requestId??randomUUID());
    return {data:result.payload};
  }
  async #ingress(request: AdminRequest): Promise<void> {
    const origin = request.headers.origin;
    if (typeof origin !== 'string' || !this.#origins.has(origin)) {
      throw new AppError('ADMIN_CSRF_INVALID');
    }
    if (!isJsonContentType(request.headers['content-type'])) {
      throw new BadRequestException();
    }
    await this.limiter.reserveWriteRequest(
      resolveClientIp(request.socket.remoteAddress, request.headers['x-forwarded-for'], this.#trustedProxies),
    );
  }
}
