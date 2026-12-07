import { randomUUID } from 'node:crypto';
import { Body, Controller, Get, Headers, HttpCode, Param, Post, Put, Query, Req, UseGuards } from '@nestjs/common';
import { AuthenticatedRequest, AuthPrincipal } from '../../accounts/auth/auth-principal';
import { OtpClientIp, OtpIpRequest } from '../../accounts/auth/otp-client-ip';
import { SessionAuthGuard } from '../../accounts/auth/session-auth.guard';
import { rejectBodyAndQuery } from '../../accounts/customer-profile/customer-profile-validation';
import { AppError } from '../../platform/common/app-errors';
import { parseBankOtpVerify } from '../../orders-delivery/shipper-self/shipper-self-validation';
import { parseCancelWithdrawal, parseCreateWithdrawal, parseWithdrawalIdParam, parseWithdrawalListQuery } from '../driver-wallet/driver-wallet-validation';
import { ShopWithdrawalService } from './shop-withdrawal-service';
import { parseShopBankOtpRequest, parseShopBankUpdate } from './shop-withdrawal-validation';

type Key = string | string[] | undefined;

const requestIdOf = (request: { requestId?: string }): string => request.requestId ?? randomUUID();

@UseGuards(SessionAuthGuard)
@Controller('shop/me/wallet')
export class ShopWithdrawalController {
  constructor(
    private readonly service: ShopWithdrawalService,
    private readonly clientIp: OtpClientIp,
  ) {}

  @Get('bank')
  async bank(@Req() request: AuthenticatedRequest, @Query() query: unknown) {
    rejectBodyAndQuery(request, query);
    return { data: await this.service.readBank(this.#principal(request)) };
  }

  @Post('bank/otp')
  @HttpCode(200)
  async requestBankOtp(@Body() body: unknown, @Headers('idempotency-key') key: Key, @Req() request: AuthenticatedRequest & OtpIpRequest) {
    return { data: await this.service.requestBankOtp(this.#principal(request), parseShopBankOtpRequest(body), key, this.clientIp.identity(request)) };
  }

  @Post('bank/otp/verify')
  @HttpCode(200)
  async verifyBankOtp(@Body() body: unknown, @Req() request: AuthenticatedRequest) {
    return { data: await this.service.verifyBankOtp(this.#principal(request), parseBankOtpVerify(body), requestIdOf(request)) };
  }

  @Put('bank')
  async saveBank(@Body() body: unknown, @Headers('idempotency-key') key: Key, @Req() request: AuthenticatedRequest) {
    return { data: await this.service.saveBank(this.#principal(request), parseShopBankUpdate(body), key, requestIdOf(request)) };
  }

  @Get('withdrawal-options')
  async options(@Req() request: AuthenticatedRequest, @Query() query: unknown) {
    rejectBodyAndQuery(request, query);
    return { data: await this.service.options(this.#principal(request)) };
  }

  @Get('withdrawals')
  async list(@Req() request: AuthenticatedRequest, @Query() query: unknown) {
    return { data: await this.service.list(this.#principal(request), parseWithdrawalListQuery(query)) };
  }

  @Post('withdrawals')
  @HttpCode(201)
  async create(@Body() body: unknown, @Headers('idempotency-key') key: Key, @Req() request: AuthenticatedRequest) {
    return { data: await this.service.create(this.#principal(request), parseCreateWithdrawal(body).amountVnd, key, requestIdOf(request)) };
  }

  @Get('withdrawals/:withdrawal_id')
  async read(@Param('withdrawal_id') id: string, @Req() request: AuthenticatedRequest, @Query() query: unknown) {
    rejectBodyAndQuery(request, query);
    return { data: await this.service.read(this.#principal(request), parseWithdrawalIdParam(id)) };
  }

  @Post('withdrawals/:withdrawal_id/cancel')
  @HttpCode(200)
  async cancel(@Param('withdrawal_id') id: string, @Body() body: unknown, @Headers('idempotency-key') key: Key, @Req() request: AuthenticatedRequest) {
    return { data: await this.service.cancel(this.#principal(request), parseWithdrawalIdParam(id), parseCancelWithdrawal(body).expectedVersion, key, requestIdOf(request)) };
  }

  #principal(request: AuthenticatedRequest): AuthPrincipal {
    if (request.auth === undefined) {
      throw new AppError('SESSION_INVALID');
    }
    return request.auth;
  }
}
