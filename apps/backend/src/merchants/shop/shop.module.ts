import { Module } from '@nestjs/common';
import { ServiceAreaRepository } from './service-area-repository';
import { ShopAvailabilityReader } from './shop-availability-reader';
import { ShopDiscoveryReader } from './shop-discovery-reader';
import { ShopBusinessHoursRepository } from './shop-business-hours-repository';
import { ShopEligibilityReader } from './shop-eligibility-reader';
import { ShopRepository } from './shop-repository';
import { ShopShortLinkRepository } from './shop-short-link-repository';

@Module({
  providers: [
    ServiceAreaRepository,
    ShopRepository,
    ShopBusinessHoursRepository,
    ShopEligibilityReader,
    ShopAvailabilityReader,
    ShopDiscoveryReader,
    ShopShortLinkRepository,
  ],
  exports: [
    ServiceAreaRepository,
    ShopRepository,
    ShopBusinessHoursRepository,
    ShopEligibilityReader,
    ShopAvailabilityReader,
    ShopDiscoveryReader,
    ShopShortLinkRepository,
  ],
})
export class ShopModule {}
