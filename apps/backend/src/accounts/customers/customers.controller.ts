import { randomUUID } from 'node:crypto';
import { BadRequestException, Body, Controller, Delete, Get, Headers, HttpCode, Param, Patch, Post, Put, Query, Req, Res, UseGuards } from '@nestjs/common';
import { AuthenticatedRequest, AuthPrincipal } from '../auth/auth-principal';
import { SessionAuthGuard } from '../auth/session-auth.guard';
import { AppError } from '../../platform/common/app-errors';
import { CustomersService } from './customers-service';
import { parseAddressCreateBody, parseAddressDefaultKind, parseAddressId, parseAddressUpdateBody, rejectBodyAndQuery, rejectQuery } from './customers-validation';
import { parsePlaceQuery, PlaceSearchService } from './place-search';

type Key = string | string[] | undefined;
type StatusSetter = { status(code: number): unknown };

@Controller('customers/me')
@UseGuards(SessionAuthGuard)
export class CustomersController {
  constructor(private readonly customers: CustomersService, private readonly places: PlaceSearchService) {}

  @Get()
  async me(@Req() request: AuthenticatedRequest, @Query() query: unknown) {
    rejectBodyAndQuery(request, query);
    return { data: await this.customers.readCustomer(this.#principal(request), requestIdOf(request)) };
  }

  @Get('addresses')
  async list(@Req() request: AuthenticatedRequest, @Query() query: unknown) {
    rejectBodyAndQuery(request, query);
    return { data: await this.customers.listAddresses(this.#principal(request)) };
  }

  @Post('addresses')
  async create(
    @Body() body: unknown,
    @Query() query: unknown,
    @Headers('idempotency-key') key: Key,
    @Req() request: AuthenticatedRequest,
    @Res({ passthrough: true }) response: StatusSetter,
  ) {
    rejectQuery(query);
    const input = parseAddressCreateBody(body);
    const outcome = await this.customers.createAddress(this.#principal(request), input, key, requestIdOf(request));
    response.status(outcome.status);
    return { data: outcome.payload };
  }

  @Patch('addresses/:addressId')
  async update(
    @Param('addressId') addressId: string,
    @Body() body: unknown,
    @Query() query: unknown,
    @Headers('idempotency-key') key: Key,
    @Req() request: AuthenticatedRequest,
  ) {
    rejectQuery(query);
    const id = parseAddressId(addressId);
    const input = parseAddressUpdateBody(body);
    const outcome = await this.customers.updateAddress(this.#principal(request), id, input, key, requestIdOf(request));
    return { data: outcome.payload };
  }

  @Delete('addresses/:addressId')
  @HttpCode(200)
  async remove(
    @Param('addressId') addressId: string,
    @Query() query: unknown,
    @Headers('idempotency-key') key: Key,
    @Req() request: AuthenticatedRequest,
  ) {
    rejectBodyAndQuery(request, query);
    const id = parseAddressId(addressId);
    const outcome = await this.customers.deleteAddress(this.#principal(request), id, key, requestIdOf(request));
    return { data: outcome.payload };
  }

  @Put('addresses/:addressId/default')
  async setDefault(
    @Param('addressId') addressId: string,
    @Query() query: unknown,
    @Headers('idempotency-key') key: Key,
    @Req() request: AuthenticatedRequest,
  ) {
    rejectBodyAndQuery(request, query);
    const id = parseAddressId(addressId);
    const outcome = await this.customers.setDefaultAddress(this.#principal(request), id, key, requestIdOf(request));
    return { data: outcome.payload };
  }

  @Get('places')
  async searchPlaces(@Req() request: AuthenticatedRequest, @Query() query: Record<string, unknown>) {
    if (Object.keys(query).some((key) => key !== 'query')) throw new BadRequestException();
    return { data: { places: await this.places.search(parsePlaceQuery(query.query)) } };
  }

  @Put('addresses/:addressId/defaults/:kind')
  async setDefaultKind(
    @Param('addressId') addressId: string,
    @Param('kind') kindValue: string,
    @Query() query: unknown,
    @Headers('idempotency-key') key: Key,
    @Req() request: AuthenticatedRequest,
  ) {
    rejectBodyAndQuery(request, query);
    const outcome = await this.customers.setAddressDefault(
      this.#principal(request), parseAddressId(addressId), parseAddressDefaultKind(kindValue), true, key, requestIdOf(request),
    );
    return { data: outcome.payload };
  }

  @Delete('addresses/:addressId/defaults/:kind')
  async clearDefaultKind(
    @Param('addressId') addressId: string,
    @Param('kind') kindValue: string,
    @Query() query: unknown,
    @Headers('idempotency-key') key: Key,
    @Req() request: AuthenticatedRequest,
  ) {
    rejectBodyAndQuery(request, query);
    const outcome = await this.customers.setAddressDefault(
      this.#principal(request), parseAddressId(addressId), parseAddressDefaultKind(kindValue), false, key, requestIdOf(request),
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

function requestIdOf(request: { requestId?: string }): string {
  return request.requestId ?? randomUUID();
}
