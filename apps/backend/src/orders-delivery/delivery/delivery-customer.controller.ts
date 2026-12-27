import { randomUUID } from 'node:crypto';
import { Body, Controller, Get, Headers, HttpCode, Param, Post, Query, Req, UseGuards } from '@nestjs/common';
import { AuthenticatedRequest, AuthPrincipal } from '../../accounts/auth/auth-principal';
import { SessionAuthGuard } from '../../accounts/auth/session-auth.guard';
import { AppError } from '../../platform/common/app-errors';
import { rejectBodyAndQuery } from '../../accounts/customer-profile/customer-profile-validation';
import { DeliveryCustomerService } from './delivery-customer-service';
import { parseCustomerCreateBody, parseDeliveryId, parseFeeAnswerBody, parseReasonBody, parseScopeQuery, parseToggleLocationBody } from './delivery-validation';
import { AddressChangeService } from '../address-change/address-change-service';
import { parseCancelAddressChangeBody, parseCreateAddressChangeBody } from '../address-change/address-change-validation';

type Key = string | string[] | undefined;

function requestIdOf(request: { requestId?: string }): string {
  return request.requestId ?? randomUUID();
}

export function canonicalBaseUrl(request: AuthenticatedRequest): string {
  const envUrl = process.env.APP_URL || process.env.CANONICAL_URL;
  if (envUrl) {
    return envUrl.replace(/\/+$/, '');
  }
  const rawHost = request.headers['x-forwarded-host'] || request.headers.host;
  const host = (Array.isArray(rawHost) ? rawHost[0] : rawHost)?.trim().toLowerCase();
  const trustedHosts = ['11ship.app', 'api.11ship.app', 'staging.11ship.app', 'localhost', '127.0.0.1'];
  if (host && (trustedHosts.includes(host) || host.endsWith('.11ship.app') || host.startsWith('127.0.0.1:') || host.startsWith('localhost:'))) {
    const isLocal = host.startsWith('localhost') || host.startsWith('127.0.0.1');
    const proto = isLocal ? 'http' : 'https';
    return `${proto}://${host}`;
  }
  return '';
}

@UseGuards(SessionAuthGuard)
@Controller('customers/me')
export class DeliveryCustomerController {
  constructor(
    private readonly customer: DeliveryCustomerService,
    private readonly addressChange: AddressChangeService,
  ) {}

  @Get('deliveries')
  async list(@Req() request: AuthenticatedRequest, @Query() query: unknown) {
    const scope = parseScopeQuery(query);
    rejectBodyAndQuery(request, {});
    return { data: await this.customer.list(this.#principal(request), { scope }) };
  }

  @Post('deliveries')
  @HttpCode(201)
  async create(@Body() body: unknown, @Headers('idempotency-key') key: Key, @Req() request: AuthenticatedRequest) {
    const outcome = await this.customer.create(this.#principal(request), parseCustomerCreateBody(body), key, requestIdOf(request));
    return { data: outcome.payload };
  }

  @Get('deliveries/:delivery_id')
  async read(@Param('delivery_id') id: string, @Req() request: AuthenticatedRequest, @Query() query: unknown) {
    rejectBodyAndQuery(request, query);
    return { data: await this.customer.read(this.#principal(request), parseDeliveryId(id)) };
  }

  @Post('deliveries/:delivery_id/cancel')
  @HttpCode(200)
  async cancel(@Param('delivery_id') id: string, @Body() body: unknown, @Headers('idempotency-key') key: Key, @Req() request: AuthenticatedRequest) {
    const outcome = await this.customer.cancel(this.#principal(request), parseDeliveryId(id), parseReasonBody(body), key, requestIdOf(request));
    return { data: outcome.payload };
  }

  @Post('deliveries/:delivery_id/cancel-after-pickup')
  @HttpCode(200)
  async cancelAfterPickup(@Param('delivery_id') id: string, @Body() body: unknown, @Headers('idempotency-key') key: Key, @Req() request: AuthenticatedRequest) {
    const outcome = await this.customer.cancelAfterPickup(this.#principal(request), parseDeliveryId(id), parseReasonBody(body), key, requestIdOf(request));
    return { data: outcome.payload };
  }

  @Post('deliveries/:delivery_id/fee/counter-accept')
  @HttpCode(200)
  async counterAccept(@Param('delivery_id') id: string, @Body() body: unknown, @Headers('idempotency-key') key: Key, @Req() request: AuthenticatedRequest) {
    const outcome = await this.customer.counterAccept(this.#principal(request), parseDeliveryId(id), parseFeeAnswerBody(body), key, requestIdOf(request));
    return { data: outcome.payload };
  }

  @Post('deliveries/:delivery_id/fee/counter-reject')
  @HttpCode(200)
  async counterReject(@Param('delivery_id') id: string, @Body() body: unknown, @Headers('idempotency-key') key: Key, @Req() request: AuthenticatedRequest) {
    const outcome = await this.customer.counterReject(this.#principal(request), parseDeliveryId(id), parseFeeAnswerBody(body), key, requestIdOf(request));
    return { data: outcome.payload };
  }

  @Post('deliveries/:delivery_id/tracking-link')
  @HttpCode(201)
  async createTrackingLink(@Param('delivery_id') id: string, @Headers('idempotency-key') key: Key, @Req() request: AuthenticatedRequest) {
    const baseUrl = canonicalBaseUrl(request);
    const outcome = await this.customer.createTrackingLink(this.#principal(request), parseDeliveryId(id), key, baseUrl);
    return { data: outcome.payload };
  }

  @Get('deliveries/:delivery_id/tracking-link')
  async getTrackingLink(@Param('delivery_id') id: string, @Req() request: AuthenticatedRequest, @Query() query: unknown) {
    rejectBodyAndQuery(request, query);
    return { data: await this.customer.getTrackingLinkStatus(this.#principal(request), parseDeliveryId(id)) };
  }

  @Post('deliveries/:delivery_id/tracking-link/toggle-location')
  @HttpCode(200)
  async toggleLocation(@Param('delivery_id') id: string, @Body() body: unknown, @Req() request: AuthenticatedRequest) {
    const parsed = parseToggleLocationBody(body);
    return { data: await this.customer.toggleTrackingLocation(this.#principal(request), parseDeliveryId(id), parsed.shareLocation) };
  }

  @Post('deliveries/:delivery_id/tracking-link/revoke')
  @HttpCode(200)
  async revokeTrackingLink(@Param('delivery_id') id: string, @Req() request: AuthenticatedRequest) {
    return { data: await this.customer.revokeTrackingLink(this.#principal(request), parseDeliveryId(id)) };
  }

  @Post('deliveries/:delivery_id/address-change-request/preview')
  @HttpCode(200)
  async previewAddressChange(@Param('delivery_id') id: string, @Body() body: unknown, @Req() request: AuthenticatedRequest) {
    return { data: await this.addressChange.previewDeliveryChange(this.#principal(request), parseDeliveryId(id), parseCreateAddressChangeBody(body)) };
  }

  @Post('deliveries/:delivery_id/address-change-request')
  @HttpCode(200)
  async requestAddressChange(
    @Param('delivery_id') id: string,
    @Body() body: unknown,
    @Headers('idempotency-key') key: Key,
    @Req() request: AuthenticatedRequest,
  ) {
    const outcome = await this.addressChange.requestDeliveryChange(
      this.#principal(request),
      parseDeliveryId(id),
      parseCreateAddressChangeBody(body),
      key,
      requestIdOf(request),
    );
    return { data: outcome.payload };
  }

  @Post('deliveries/:delivery_id/address-change-request/cancel')
  @HttpCode(200)
  async cancelAddressChange(
    @Param('delivery_id') id: string,
    @Body() body: unknown,
    @Headers('idempotency-key') key: Key,
    @Req() request: AuthenticatedRequest,
  ) {
    const outcome = await this.addressChange.cancelDeliveryChange(
      this.#principal(request),
      parseDeliveryId(id),
      parseCancelAddressChangeBody(body),
      key,
      requestIdOf(request),
    );
    return { data: outcome.payload };
  }

  #principal(request: AuthenticatedRequest): AuthPrincipal {
    if (request.auth === undefined) {
      throw new AppError('SESSION_INVALID');
    }
    return request.auth;
  }
}
