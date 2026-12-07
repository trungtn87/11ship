import { BadRequestException, Body, Controller, Get, Headers, HttpCode, Param, Post, Query, Req, UseGuards } from '@nestjs/common';
import { exactObject } from '../../accounts/auth/auth-validation';
import { AuthenticatedRequest, AuthPrincipal } from '../../accounts/auth/auth-principal';
import { SessionAuthGuard } from '../../accounts/auth/session-auth.guard';
import { rejectBodyAndQuery } from '../../accounts/customer-profile/customer-profile-validation';
import { AppError } from '../../platform/common/app-errors';
import { ShopWalletApiService } from './shop-wallet-api-service';

type Key = string | string[] | undefined;

/** POST body: exact {amount_vnd}, a safe integer >= 1 (the minimum is a database parameter, checked in the service). */
export function parseCreateShopTopupBody(body: unknown): number {
  const amount = exactObject(body, ['amount_vnd']).amount_vnd;
  if (typeof amount !== 'number' || !Number.isSafeInteger(amount) || amount < 1) {
    throw new BadRequestException();
  }
  return amount;
}

/**
 * The shop's wallet under /v1/shop/me/wallet, behind the client session guard. Identity is the principal only: the only identifier in a path is a top-up
 * request, resolved against the caller's OWN shop, so another shop's request reads as not found. No route changes a balance: money arrives only through the
 * bank transfer matched to a request's code. There is no withdrawal route (Owner 2026-12-06: not in this release).
 */
@UseGuards(SessionAuthGuard)
@Controller('shop/me/wallet')
export class ShopWalletController {
  constructor(private readonly service: ShopWalletApiService) {}

  @Get()
  async overview(@Req() request: AuthenticatedRequest, @Query() query: unknown) {
    rejectBodyAndQuery(request, query);
    return { data: await this.service.overview(this.#principal(request)) };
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
    return { data: await this.service.createRequest(this.#principal(request), parseCreateShopTopupBody(body), key) };
  }

  @Get('topup-requests/:request_id')
  async read(@Param('request_id') id: string, @Req() request: AuthenticatedRequest, @Query() query: unknown) {
    rejectBodyAndQuery(request, query);
    return { data: await this.service.readRequest(this.#principal(request), id) };
  }

  #principal(request: AuthenticatedRequest): AuthPrincipal {
    if (request.auth === undefined) {
      // Unreachable behind the guard; fail closed rather than act without an identity.
      throw new AppError('SESSION_INVALID');
    }
    return request.auth;
  }
}
