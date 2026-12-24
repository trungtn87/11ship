import { Body, Controller, HttpCode, Post, Req } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { OtpClientIp, OtpIpRequest } from '../auth/otp-client-ip';
import { AuthenticatedRequest } from '../auth/auth-principal';
import { parseZaloLoginBody } from './zalo-auth-validation';
import { ZaloAuthService } from './zalo-auth-service';

@Controller('zalo/auth')
export class ZaloAuthController {
  constructor(private readonly service: ZaloAuthService, private readonly clientIp: OtpClientIp) {}

  @Post('login')
  @HttpCode(200)
  async login(@Body() body: unknown, @Req() request: AuthenticatedRequest & OtpIpRequest) {
    const input = parseZaloLoginBody(body);
    const result = await this.service.login(input, request.requestId ?? randomUUID(), this.clientIp.identity(request));
    return {
      data: { access_token: result.accessToken, expires_at: new Date(result.expiresAtMs).toISOString(), account: result.account },
    };
  }
}
