import { Controller, Get, HttpCode, Post, Req, UseGuards } from '@nestjs/common';
import { AllowZaloSession } from '../auth/allow-zalo-session';
import { AllowZaloWhenOff } from '../auth/allow-zalo-when-off';
import { AuthenticatedRequest, AuthPrincipal } from '../auth/auth-principal';
import { SessionAuthGuard } from '../auth/session-auth.guard';
import { AppError } from '../../platform/common/app-errors';
import { ZaloSessionService } from './zalo-session-service';

function principalOf(request: AuthenticatedRequest): AuthPrincipal {
  if (request.auth === undefined || request.auth.authMethod !== 'ZALO_MINIAPP') {
    throw new AppError('SESSION_INVALID');
  }
  return request.auth;
}

@Controller('zalo/session')
export class ZaloSessionController {
  constructor(private readonly service: ZaloSessionService) {}

  @Get('me')
  @AllowZaloSession()
  @UseGuards(SessionAuthGuard)
  async me(@Req() request: AuthenticatedRequest) {
    const account = await this.service.me(principalOf(request));
    return { data: { user_id: account.userId, phone_normalized: account.phone, full_name: account.fullName } };
  }

  @Post('logout')
  @HttpCode(204)
  @AllowZaloSession()
  @AllowZaloWhenOff()
  @UseGuards(SessionAuthGuard)
  async logout(@Req() request: AuthenticatedRequest): Promise<void> {
    await this.service.logout(principalOf(request));
  }
}
