import { randomUUID } from 'node:crypto';
import { Body, Controller, Get, Headers, HttpCode, Param, Post, Query, Req, UseGuards } from '@nestjs/common';
import { AuthenticatedRequest, AuthPrincipal } from '../../accounts/auth/auth-principal';
import { SessionAuthGuard } from '../../accounts/auth/session-auth.guard';
import { AppError } from '../../platform/common/app-errors';
import { rejectBodyAndQuery } from '../../accounts/customer-profile/customer-profile-validation';
import { TopupRequestService } from './topup-request-service';
import { parseCancelTopupRequest, parseCreateTopupRequest, parseReportTopupRequest, parseRequestIdParam, parseTopupListQuery } from './topup-request-validation';

type Key = string | string[] | undefined;

function requestIdOf(request: { requestId?: string }): string {
  return request.requestId ?? randomUUID();
}

@UseGuards(SessionAuthGuard)
@Controller('driver/wallet')
export class WalletTopupController {
  constructor(private readonly topups: TopupRequestService) {}

  @Get('topup-receiving-accounts')
  async receivingAccounts(@Req() request: AuthenticatedRequest, @Query() query: unknown) {
    rejectBodyAndQuery(request, query);
    return { data: await this.topups.receivingAccounts(this.#principal(request)) };
  }

  @Get('topup-requests')
  async list(@Req() request: AuthenticatedRequest, @Query() query: unknown) {
    const parsed = parseTopupListQuery(query);
    rejectBodyAndQuery(request, {});
    return { data: await this.topups.list(this.#principal(request), parsed) };
  }

  @Post('topup-requests')
  @HttpCode(201)
  async create(@Body() body: unknown, @Headers('idempotency-key') key: Key, @Req() request: AuthenticatedRequest) {
    const parsed = parseCreateTopupRequest(body);
    return { data: await this.topups.create(this.#principal(request), parsed.amountVnd, parsed.invoiceBuyer, key, requestIdOf(request)) };
  }

  @Get('topup-requests/:request_id')
  async read(@Param('request_id') id: string, @Req() request: AuthenticatedRequest, @Query() query: unknown) {
    rejectBodyAndQuery(request, query);
    return { data: await this.topups.read(this.#principal(request), parseRequestIdParam(id)) };
  }

  @Post('topup-requests/:request_id/cancel')
  @HttpCode(200)
  async cancel(@Param('request_id') id: string, @Body() body: unknown, @Headers('idempotency-key') key: Key, @Req() request: AuthenticatedRequest) {
    return { data: await this.topups.cancel(this.#principal(request), parseRequestIdParam(id), parseCancelTopupRequest(body).expectedVersion, key, requestIdOf(request)) };
  }

  @Post('topup-requests/:request_id/report')
  @HttpCode(200)
  async report(@Param('request_id') id: string, @Body() body: unknown, @Headers('idempotency-key') key: Key, @Req() request: AuthenticatedRequest) {
    parseReportTopupRequest(body);
    return { data: await this.topups.report(this.#principal(request), parseRequestIdParam(id), key, requestIdOf(request)) };
  }

  #principal(request: AuthenticatedRequest): AuthPrincipal {
    if (request.auth === undefined) {
      throw new AppError('SESSION_INVALID');
    }
    return request.auth;
  }
}
