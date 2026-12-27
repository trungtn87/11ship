import { BadRequestException, Body, Controller, Get, Headers, HttpCode, Param, Post, Query, Req, UseGuards } from '@nestjs/common';
import { InvoiceBuyer, parseTopupAmountBody } from '../invoice-buyer/invoice-buyer';
import { AuthenticatedRequest, AuthPrincipal } from '../../accounts/auth/auth-principal';
import { SessionAuthGuard } from '../../accounts/auth/session-auth.guard';
import { rejectBodyAndQuery } from '../../accounts/customer-profile/customer-profile-validation';
import { AppError } from '../../platform/common/app-errors';
import { ShopWalletApiService } from './shop-wallet-api-service';
import { parseFeeAccrualListQuery } from './shop-fee-accrual-validation';

type Key = string | string[] | undefined;

export function parseCreateShopTopupBody(body: unknown): { readonly amountVnd: number; readonly invoiceBuyer: InvoiceBuyer | undefined } {
  return parseTopupAmountBody(body, () => {
    throw new BadRequestException();
  });
}

@UseGuards(SessionAuthGuard)
@Controller('shop/me/wallet')
export class ShopWalletController {
  constructor(private readonly service: ShopWalletApiService) {}

  @Get()
  async overview(@Req() request: AuthenticatedRequest, @Query() query: unknown) {
    rejectBodyAndQuery(request, query);
    return { data: await this.service.overview(this.#principal(request)) };
  }

  @Get('fee-accruals')
  async feeAccruals(@Req() request: AuthenticatedRequest, @Query() query: unknown) {
    return { data: await this.service.feeAccruals(this.#principal(request), parseFeeAccrualListQuery(query)) };
  }

  @Get('topup-receiving-accounts')
  async receivingAccounts(@Req() request: AuthenticatedRequest, @Query() query: unknown) {
    rejectBodyAndQuery(request, query);
    return { data: await this.service.receivingAccounts(this.#principal(request)) };
  }

  @Get('topup-requests')
  async list(@Req() request: AuthenticatedRequest, @Query() query: unknown) {
    rejectBodyAndQuery(request, query);
    return { data: await this.service.listRequests(this.#principal(request)) };
  }

  @Post('topup-requests')
  @HttpCode(201)
  async create(@Body() body: unknown, @Headers('idempotency-key') key: Key, @Req() request: AuthenticatedRequest) {
    const parsed = parseCreateShopTopupBody(body);
    return { data: await this.service.createRequest(this.#principal(request), parsed.amountVnd, parsed.invoiceBuyer, key) };
  }

  @Get('topup-requests/:request_id')
  async read(@Param('request_id') id: string, @Req() request: AuthenticatedRequest, @Query() query: unknown) {
    rejectBodyAndQuery(request, query);
    return { data: await this.service.readRequest(this.#principal(request), id) };
  }

  #principal(request: AuthenticatedRequest): AuthPrincipal {
    if (request.auth === undefined) {
      throw new AppError('SESSION_INVALID');
    }
    return request.auth;
  }
}
