import { Body, Controller, HttpCode, Post, Req, Res } from '@nestjs/common';
import { OtpClientIp, OtpIpRequest } from '../../accounts/auth/otp-client-ip';
import { PublicRateLimitedError } from '../../platform/http/public-rate-limited-error';
import { PublicRateLimiter } from '../delivery/public-rate-limiter';
import { DiscoveryRouteService } from './discovery-route-service';
import { parseRouteDistancesBody } from './discovery-route-validation';

export const ROUTE_DISTANCES_LIMIT_PER_MINUTE = 120;

@Controller('discovery')
export class DiscoveryRouteController {
  private readonly limiter = new PublicRateLimiter(Date.now, ROUTE_DISTANCES_LIMIT_PER_MINUTE);

  constructor(
    private readonly routes: DiscoveryRouteService,
    private readonly clientIp: OtpClientIp,
  ) {}

  @Post('route-distances')
  @HttpCode(200)
  async distances(@Body() body: unknown, @Req() req: OtpIpRequest, @Res({ passthrough: true }) response: { setHeader(name: string, value: string): unknown }) {
    const decision = this.limiter.take(this.clientIp.identity(req));
    if (!decision.allowed) {
      throw new PublicRateLimitedError(decision.retryAfterSeconds);
    }
    const input = parseRouteDistancesBody(body);
    response.setHeader('Cache-Control', 'no-store');
    return { data: await this.routes.distances(input) };
  }
}
