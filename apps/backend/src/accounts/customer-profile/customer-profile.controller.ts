import { randomUUID } from 'node:crypto';
import { Body, Controller, Get, Headers, Put, Query, Req, UseGuards } from '@nestjs/common';
import { AuthenticatedRequest, AuthPrincipal } from '../auth/auth-principal';
import { SessionAuthGuard } from '../auth/session-auth.guard';
import { AppError } from '../../platform/common/app-errors';
import { CustomerProfileService } from './customer-profile-service';
import { parseCustomerProfileUpdateBody, rejectBodyAndQuery, rejectQuery } from './customer-profile-validation';

@Controller('customer/me/profile')
@UseGuards(SessionAuthGuard)
export class CustomerProfileController {
  constructor(private readonly profiles: CustomerProfileService) {}

  @Get()
  async read(@Req() request: AuthenticatedRequest, @Query() query: unknown) {
    rejectBodyAndQuery(request, query);
    return { data: await this.profiles.read(this.#principal(request)) };
  }

  @Put()
  async update(
    @Body() body: unknown,
    @Query() query: unknown,
    @Headers('idempotency-key') idempotencyKey: string | string[] | undefined,
    @Req() request: AuthenticatedRequest,
  ) {
    rejectQuery(query);
    const input = parseCustomerProfileUpdateBody(body);
    const data = await this.profiles.update(this.#principal(request), input, idempotencyKey, request.requestId ?? randomUUID());
    return { data };
  }

  #principal(request: AuthenticatedRequest): AuthPrincipal {
    if (request.auth === undefined) {
      throw new AppError('SESSION_INVALID');
    }
    return request.auth;
  }
}
