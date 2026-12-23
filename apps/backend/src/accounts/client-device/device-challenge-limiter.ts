import { Injectable } from '@nestjs/common';
import { PublicRateLimiter, RateDecision } from '../../orders-delivery/delivery/public-rate-limiter';

export const DEVICE_CHALLENGES_PER_IP_PER_MINUTE = 60;

@Injectable()
export class DeviceChallengeLimiter {
  readonly #limiter = new PublicRateLimiter(Date.now, DEVICE_CHALLENGES_PER_IP_PER_MINUTE);

  take(identity: string): RateDecision {
    return this.#limiter.take(identity);
  }
}
