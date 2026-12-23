import { Body, Controller, Headers, HttpCode, Post, Req, Res } from '@nestjs/common';
import { PublicRateLimitedError } from '../../platform/http/public-rate-limited-error';
import { OtpClientIp, OtpIpRequest } from '../auth/otp-client-ip';
import { ClientDeviceService, parseChallengeBody, parseRegistrationBody } from './client-device-service';
import { DeviceChallengeLimiter } from './device-challenge-limiter';

interface StatusSettableResponse {
  status(code: number): unknown;
}

@Controller('client-auth/device')
export class ClientDeviceController {
  constructor(
    private readonly devices: ClientDeviceService,
    private readonly clientIp: OtpClientIp,
    private readonly challengeLimiter: DeviceChallengeLimiter,
  ) {}

  @Post('challenges')
  async challenge(@Body() body: unknown, @Req() req: OtpIpRequest, @Res({ passthrough: true }) response: StatusSettableResponse) {
    const decision = this.challengeLimiter.take(this.clientIp.identity(req));
    if (!decision.allowed) {
      throw new PublicRateLimitedError(decision.retryAfterSeconds);
    }
    const created = await this.devices.createChallenge(parseChallengeBody(body));
    response.status(201);
    return { data: { challenge_id: created.challengeId, nonce: created.nonce, expires_at: created.expiresAt } };
  }

  @Post('registrations')
  @HttpCode(201)
  async register(@Body() body: unknown, @Headers('idempotency-key') idempotencyKey: string | string[] | undefined) {
    const registered = await this.devices.register(parseRegistrationBody(body), idempotencyKey);
    return { data: { device_registration_token: registered.token, key_id: registered.keyId, expires_at: registered.expiresAt } };
  }
}
