import { randomUUID } from 'node:crypto';
import { Body, Controller, Get, Headers, HttpCode, Param, Post, Query, Req, UseGuards } from '@nestjs/common';
import { AuthenticatedRequest, AuthPrincipal } from '../../accounts/auth/auth-principal';
import { SessionAuthGuard } from '../../accounts/auth/session-auth.guard';
import { AppError } from '../../platform/common/app-errors';
import { rejectBodyAndQuery } from '../../accounts/customer-profile/customer-profile-validation';
import { canonicalBaseUrl } from './delivery-customer.controller';
import { DeliveryShopService } from './delivery-shop-service';
import { parseCustodyBody, parseDeliveryId, parseEmptyBody, parseFeeAnswerBody, parseReasonBody, parseShopListQuery } from './delivery-validation';

type Key = string | string[] | undefined;

function requestIdOf(request: { requestId?: string }): string {
  return request.requestId ?? randomUUID();
}

@UseGuards(SessionAuthGuard)
@Controller('shop/me')
export class DeliveryShopController {
  constructor(private readonly shop: DeliveryShopService) {}

  @Get('deliveries')
  async list(@Req() request: AuthenticatedRequest, @Query() query: unknown) {
    const parsed = parseShopListQuery(query);
    rejectBodyAndQuery(request, {});
    return { data: await this.shop.list(this.#principal(request), parsed) };
  }

  @Post('deliveries')
  @HttpCode(201)
  create(): never {
    throw new AppError('DELIVERY_DIRECT_CREATE_DISABLED');
  }

  @Get('delivery-fee-bands')
  async feeBands(@Req() request: AuthenticatedRequest, @Query() query: unknown) {
    rejectBodyAndQuery(request, query);
    return { data: await this.shop.feeBands(this.#principal(request)) };
  }

  @Get('deliveries/:delivery_id')
  async read(@Param('delivery_id') id: string, @Req() request: AuthenticatedRequest, @Query() query: unknown) {
    rejectBodyAndQuery(request, query);
    return { data: await this.shop.read(this.#principal(request), parseDeliveryId(id)) };
  }

  @Post('deliveries/:delivery_id/tracking-link')
  @HttpCode(201)
  async createTrackingLink(@Param('delivery_id') id: string, @Body() body: unknown, @Headers('idempotency-key') key: Key, @Req() request: AuthenticatedRequest) {
    parseEmptyBody(body);
    const outcome = await this.shop.createTrackingLink(this.#principal(request), parseDeliveryId(id), key, canonicalBaseUrl(request), requestIdOf(request));
    return { data: outcome.payload };
  }

  @Post('deliveries/:delivery_id/tracking-link/revoke')
  @HttpCode(200)
  async revokeTrackingLink(@Param('delivery_id') id: string, @Body() body: unknown, @Req() request: AuthenticatedRequest) {
    parseEmptyBody(body);
    return { data: await this.shop.revokeTrackingLink(this.#principal(request), parseDeliveryId(id), requestIdOf(request)) };
  }

  @Post('deliveries/:delivery_id/cancel')
  @HttpCode(200)
  async cancel(@Param('delivery_id') id: string, @Body() body: unknown, @Headers('idempotency-key') key: Key, @Req() request: AuthenticatedRequest) {
    const outcome = await this.shop.cancel(this.#principal(request), parseDeliveryId(id), parseReasonBody(body), key, requestIdOf(request));
    return { data: outcome.payload };
  }

  @Post('deliveries/:delivery_id/recall')
  @HttpCode(201)
  async recall(@Param('delivery_id') id: string, @Body() body: unknown, @Headers('idempotency-key') key: Key, @Req() request: AuthenticatedRequest) {
    parseEmptyBody(body);
    const outcome = await this.shop.recall(this.#principal(request), parseDeliveryId(id), key, requestIdOf(request));
    return { data: outcome.payload };
  }

  @Post('deliveries/:delivery_id/fee/counter-accept')
  @HttpCode(200)
  async counterAccept(@Param('delivery_id') id: string, @Body() body: unknown, @Headers('idempotency-key') key: Key, @Req() request: AuthenticatedRequest) {
    const outcome = await this.shop.counterAccept(this.#principal(request), parseDeliveryId(id), parseFeeAnswerBody(body), key, requestIdOf(request));
    return { data: outcome.payload };
  }

  @Post('deliveries/:delivery_id/fee/counter-reject')
  @HttpCode(200)
  async counterReject(@Param('delivery_id') id: string, @Body() body: unknown, @Headers('idempotency-key') key: Key, @Req() request: AuthenticatedRequest) {
    const outcome = await this.shop.counterReject(this.#principal(request), parseDeliveryId(id), parseFeeAnswerBody(body), key, requestIdOf(request));
    return { data: outcome.payload };
  }

  @Post('deliveries/:delivery_id/fee/customer-confirm')
  @HttpCode(200)
  async customerConfirm(@Param('delivery_id') id: string, @Body() body: unknown, @Headers('idempotency-key') key: Key, @Req() request: AuthenticatedRequest) {
    const outcome = await this.shop.customerConfirm(this.#principal(request), parseDeliveryId(id), parseFeeAnswerBody(body), key, requestIdOf(request));
    return { data: outcome.payload };
  }

  @Post('deliveries/:delivery_id/custody')
  @HttpCode(200)
  async custody(@Param('delivery_id') id: string, @Body() body: unknown, @Headers('idempotency-key') key: Key, @Req() request: AuthenticatedRequest) {
    const outcome = await this.shop.resolveCustody(this.#principal(request), parseDeliveryId(id), parseCustodyBody(body), key, requestIdOf(request));
    return { data: outcome.payload };
  }

  #principal(request: AuthenticatedRequest): AuthPrincipal {
    if (request.auth === undefined) {
      throw new AppError('SESSION_INVALID');
    }
    return request.auth;
  }
}
