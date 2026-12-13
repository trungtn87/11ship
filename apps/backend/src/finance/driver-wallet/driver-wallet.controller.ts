import { randomUUID } from 'node:crypto';
import { Body, Controller, Get, Headers, HttpCode, Param, Post, Query, Req, UseGuards } from '@nestjs/common';
import { AllowLockedDriver } from '../../accounts/auth/allow-locked-driver';
import { AuthenticatedRequest, AuthPrincipal } from '../../accounts/auth/auth-principal';
import { SessionAuthGuard } from '../../accounts/auth/session-auth.guard';
import { AppError } from '../../platform/common/app-errors';
import { rejectBodyAndQuery } from '../../accounts/customer-profile/customer-profile-validation';
import { DriverWalletService } from './driver-wallet-service';
import { parseCancelWithdrawal, parseCreateWithdrawal, parseFeedQuery, parseHoldsQuery, parseWithdrawalIdParam, parseWithdrawalListQuery } from './driver-wallet-validation';
import { DriverWithdrawalService } from './driver-withdrawal-service';

type Key = string | string[] | undefined;

function requestIdOf(request: { requestId?: string }): string {
  return request.requestId ?? randomUUID();
}

@AllowLockedDriver()
@UseGuards(SessionAuthGuard)
@Controller('driver/wallet')
export class DriverWalletController {
  constructor(
    private readonly wallet: DriverWalletService,
    private readonly withdrawals: DriverWithdrawalService,
  ) {}

  @Get()
  async summary(@Req() request: AuthenticatedRequest, @Query() query: unknown) {
    rejectBodyAndQuery(request, query);
    return { data: await this.wallet.summary(this.#principal(request)) };
  }

  @Get('holds')
  async holds(@Req() request: AuthenticatedRequest, @Query() query: unknown) {
    const parsed = parseHoldsQuery(query);
    rejectBodyAndQuery(request, {});
    return { data: await this.wallet.holds(this.#principal(request), parsed.status) };
  }

  @Get('transactions')
  async history(@Req() request: AuthenticatedRequest, @Query() query: unknown) {
    const parsed = parseFeedQuery(query);
    rejectBodyAndQuery(request, {});
    return { data: await this.wallet.history(this.#principal(request), parsed) };
  }

  @Get('withdrawal-account')
  async account(@Req() request: AuthenticatedRequest, @Query() query: unknown) {
    rejectBodyAndQuery(request, query);
    return { data: await this.wallet.withdrawalAccount(this.#principal(request)) };
  }

  @Get('withdrawals')
  async list(@Req() request: AuthenticatedRequest, @Query() query: unknown) {
    const parsed = parseWithdrawalListQuery(query);
    rejectBodyAndQuery(request, {});
    return { data: await this.withdrawals.list(this.#principal(request), parsed) };
  }

  @Post('withdrawals')
  @HttpCode(201)
  async create(@Body() body: unknown, @Headers('idempotency-key') key: Key, @Req() request: AuthenticatedRequest) {
    return { data: await this.withdrawals.create(this.#principal(request), parseCreateWithdrawal(body).amountVnd, key, requestIdOf(request)) };
  }

  @Get('withdrawals/:withdrawal_id')
  async read(@Param('withdrawal_id') id: string, @Req() request: AuthenticatedRequest, @Query() query: unknown) {
    rejectBodyAndQuery(request, query);
    return { data: await this.withdrawals.read(this.#principal(request), parseWithdrawalIdParam(id)) };
  }

  @Post('withdrawals/:withdrawal_id/cancel')
  @HttpCode(200)
  async cancel(@Param('withdrawal_id') id: string, @Body() body: unknown, @Headers('idempotency-key') key: Key, @Req() request: AuthenticatedRequest) {
    return { data: await this.withdrawals.cancel(this.#principal(request), parseWithdrawalIdParam(id), parseCancelWithdrawal(body).expectedVersion, key, requestIdOf(request)) };
  }

  #principal(request: AuthenticatedRequest): AuthPrincipal {
    if (request.auth === undefined) {
      throw new AppError('SESSION_INVALID');
    }
    return request.auth;
  }
}
