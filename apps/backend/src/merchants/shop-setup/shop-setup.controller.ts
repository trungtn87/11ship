import { randomUUID } from 'node:crypto';
import { Controller, Get, Req, UseGuards } from '@nestjs/common';
import { actorOf, AuthenticatedRequest } from '../../accounts/auth/auth-principal';
import { SessionAuthGuard } from '../../accounts/auth/session-auth.guard';
import { AppError } from '../../platform/common/app-errors';
import { ShopSetupQueryService } from './shop-setup-query-service';

@Controller('onboarding/shop')
@UseGuards(SessionAuthGuard)
export class ShopSetupController {
  constructor(private readonly setup: ShopSetupQueryService) {}

  @Get('setup')
  async read(@Req() request: AuthenticatedRequest) {
    if (request.auth === undefined) {
      throw new AppError('SESSION_INVALID');
    }
    return { data: await this.setup.read(actorOf(request.auth), (request as { requestId?: string }).requestId ?? randomUUID()) };
  }
}
