import { Body, Controller, Get, HttpCode, Inject, Param, Post, Req } from '@nestjs/common';
import { CLIENT_AUTH_SETTINGS, ClientAuthSettings, webRequiresProof } from '../client-auth/client-auth-policy';
import { AuthenticatedRequest } from './auth-principal';
import { parseOtpRequestBody, parseOtpVerifyBody, parseVerificationId } from './auth-validation';
import { OtpClientIp, OtpIpRequest } from './otp-client-ip';
import { VerificationService } from './verification-service';
import { randomUUID } from 'node:crypto';

function requestIdOf(request: { requestId?: string }): string {
  return request.requestId ?? randomUUID();
}

@Controller('auth')
export class AuthController {
  constructor(
    private readonly verification: VerificationService,
    private readonly clientIp: OtpClientIp,
    @Inject(CLIENT_AUTH_SETTINGS) private readonly settings: ClientAuthSettings,
  ) {}

  @Post('phone-verifications')
  @HttpCode(201)
  async requestOtp(@Body() body: unknown, @Req() request: OtpIpRequest) {
    const input = parseOtpRequestBody(body);
    return {
      data: await this.verification.requestOtp(input.phoneNormalized, input.purpose, this.clientIp.identity(request), input.platform === 'WEB' && webRequiresProof(this.settings)),
    };
  }

  @Get('phone-verifications/:verificationId')
  async deliveryStatus(@Param('verificationId') verificationId: string) {
    return { data: await this.verification.getDelivery(parseVerificationId(verificationId)) };
  }

  @Post('phone-verifications/:verificationId/verify')
  @HttpCode(200)
  async verifyOtp(
    @Param('verificationId') verificationId: string,
    @Body() body: unknown,
    @Req() request: AuthenticatedRequest,
  ) {
    const id = parseVerificationId(verificationId);
    const input = parseOtpVerifyBody(body);
    return { data: await this.verification.verifyOtp(id, input.otp, requestIdOf(request)) };
  }
}
