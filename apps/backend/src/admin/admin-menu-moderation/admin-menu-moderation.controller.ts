import { randomUUID } from 'node:crypto';
import { BadRequestException, Body, Controller, Get, Headers, HttpCode, Inject, Param, Post, Query, Req, Res } from '@nestjs/common';
import { ADMIN_AUTH_CONFIG } from '../admin-auth/admin-auth-config.provider';
import { ADMIN_SESSION_COOKIE } from '../admin-auth/admin-auth-constants';
import { isJsonContentType } from '../admin-auth/admin-auth-validation';
import { readCookieToken } from '../admin-auth/admin-cookies';
import { AdminLimiter } from '../admin-auth/admin-limiter';
import { resolveClientIp } from '../admin-auth/client-ip';
import { AppError } from '../../platform/common/app-errors';
import { AdminAuthConfig } from '../../platform/config/admin-auth-config';
import { AdminMenuModerationService } from './admin-menu-moderation-service';
import { parseDecisionBody, parseId, parsePendingListQuery, parseTermBody } from './admin-menu-moderation-validation';

interface AdminRequest {
  readonly headers: Readonly<Record<string, string | string[] | undefined>>;
  readonly socket: { readonly remoteAddress?: string };
  readonly requestId?: string;
}

interface StatusResponse {
  status(code: number): unknown;
}

type Key = string | string[] | undefined;

@Controller('admin/menu-moderation')
export class AdminMenuModerationController {
  readonly #origins: ReadonlySet<string>;
  readonly #trustedProxies: ReadonlySet<string>;

  constructor(
    private readonly moderation: AdminMenuModerationService,
    private readonly limiter: AdminLimiter,
    @Inject(ADMIN_AUTH_CONFIG) config: AdminAuthConfig,
  ) {
    this.#origins = new Set(config.allowedOrigins);
    this.#trustedProxies = new Set(config.trustedProxyIps);
  }

  @Get('pending')
  async pending(@Query() query: unknown, @Req() request: AdminRequest) {
    this.#readOrigin(request);
    const parsed = parsePendingListQuery(query);
    return { data: await this.moderation.listPending(readCookieToken(request.headers.cookie, ADMIN_SESSION_COOKIE), parsed) };
  }

  @Get('terms')
  async terms(@Req() request: AdminRequest) {
    this.#readOrigin(request);
    return { data: await this.moderation.listTerms(readCookieToken(request.headers.cookie, ADMIN_SESSION_COOKIE)) };
  }

  @Post('items/:item_id/approve')
  @HttpCode(200)
  async approve(@Param('item_id') itemId: string, @Body() body: unknown, @Req() request: AdminRequest, @Res({ passthrough: true }) response: StatusResponse, @Headers('x-csrf-token') csrf: Key, @Headers('idempotency-key') key: Key) {
    await this.#ingress(request);
    const outcome = await this.moderation.decide(readCookieToken(request.headers.cookie, ADMIN_SESSION_COOKIE), csrf, 'approve', parseId(itemId), parseDecisionBody(body, false), key, { requestId: request.requestId ?? randomUUID() });
    response.status(outcome.status);
    return { data: outcome.payload };
  }

  @Post('items/:item_id/reject')
  @HttpCode(200)
  async reject(@Param('item_id') itemId: string, @Body() body: unknown, @Req() request: AdminRequest, @Res({ passthrough: true }) response: StatusResponse, @Headers('x-csrf-token') csrf: Key, @Headers('idempotency-key') key: Key) {
    await this.#ingress(request);
    const outcome = await this.moderation.decide(readCookieToken(request.headers.cookie, ADMIN_SESSION_COOKIE), csrf, 'reject', parseId(itemId), parseDecisionBody(body, true), key, { requestId: request.requestId ?? randomUUID() });
    response.status(outcome.status);
    return { data: outcome.payload };
  }

  @Post('terms')
  @HttpCode(200)
  async addTerm(@Body() body: unknown, @Req() request: AdminRequest, @Res({ passthrough: true }) response: StatusResponse, @Headers('x-csrf-token') csrf: Key, @Headers('idempotency-key') key: Key) {
    await this.#ingress(request);
    const outcome = await this.moderation.addTerm(readCookieToken(request.headers.cookie, ADMIN_SESSION_COOKIE), csrf, parseTermBody(body), key, { requestId: request.requestId ?? randomUUID() });
    response.status(outcome.status);
    return { data: outcome.payload };
  }

  @Post('terms/:term_id/remove')
  @HttpCode(200)
  async removeTerm(@Param('term_id') termId: string, @Req() request: AdminRequest, @Res({ passthrough: true }) response: StatusResponse, @Headers('x-csrf-token') csrf: Key, @Headers('idempotency-key') key: Key) {
    await this.#ingress(request);
    const outcome = await this.moderation.removeTerm(readCookieToken(request.headers.cookie, ADMIN_SESSION_COOKIE), csrf, parseId(termId), key, { requestId: request.requestId ?? randomUUID() });
    response.status(outcome.status);
    return { data: outcome.payload };
  }

  #readOrigin(request: AdminRequest): void {
    const origin = request.headers.origin;
    if (origin !== undefined && (typeof origin !== 'string' || !this.#origins.has(origin))) {
      throw new AppError('ADMIN_CSRF_INVALID');
    }
  }

  async #ingress(request: AdminRequest): Promise<void> {
    const origin = request.headers.origin;
    if (typeof origin !== 'string' || !this.#origins.has(origin)) {
      throw new AppError('ADMIN_CSRF_INVALID');
    }
    if (!isJsonContentType(request.headers['content-type'])) {
      throw new BadRequestException();
    }
    await this.limiter.reserveWriteRequest(resolveClientIp(request.socket.remoteAddress, request.headers['x-forwarded-for'], this.#trustedProxies));
  }
}
