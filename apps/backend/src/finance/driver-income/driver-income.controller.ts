import { Controller, Get, Query, Req, UseGuards } from '@nestjs/common';
import { AllowLockedDriver } from '../../accounts/auth/allow-locked-driver';
import { AuthenticatedRequest, AuthPrincipal } from '../../accounts/auth/auth-principal';
import { SessionAuthGuard } from '../../accounts/auth/session-auth.guard';
import { AppError } from '../../platform/common/app-errors';
import { rejectBodyAndQuery } from '../../accounts/customer-profile/customer-profile-validation';
import { DriverIncomeService } from './driver-income.service';
import { parseIncomePeriod } from './driver-income-validation';

@AllowLockedDriver()
@UseGuards(SessionAuthGuard)
@Controller('driver/income')
export class DriverIncomeController {
  constructor(private readonly income: DriverIncomeService) {}

  @Get('summary')
  async summary(@Req() request: AuthenticatedRequest, @Query() query: unknown) {
    const period = parseIncomePeriod(query);
    rejectBodyAndQuery(request, {});
    return { data: await this.income.summary(this.#principal(request), period) };
  }

  #principal(request: AuthenticatedRequest): AuthPrincipal {
    if (request.auth === undefined) {
      throw new AppError('SESSION_INVALID');
    }
    return request.auth;
  }
}
