import { Inject, Injectable, OnApplicationBootstrap } from '@nestjs/common';
import { AdminAuthConfig } from '../../platform/config/admin-auth-config';
import { StartupConfigError } from '../../platform/config/startup-config-error';
import { ADMIN_AUTH_CONFIG } from './admin-auth-config.provider';
import { AdminLimitConfigService } from './admin-limit-config-service';

@Injectable()
export class AdminLimitConfigVerifier implements OnApplicationBootstrap {
  constructor(
    private readonly service: AdminLimitConfigService,
    @Inject(ADMIN_AUTH_CONFIG) private readonly config: AdminAuthConfig,
  ) {}

  async onApplicationBootstrap(): Promise<void> {
    let state: Awaited<ReturnType<AdminLimitConfigService['check']>>;
    try {
      state = await this.service.check(this.config.limiter);
    } catch {
      throw new StartupConfigError(['ADMIN_RATE_LIMIT_HMAC_KEY', 'ADMIN_RATE_LIMIT_KEY_ID']);
    }
    if (state !== 'MATCHES') {
      throw new StartupConfigError(['ADMIN_RATE_LIMIT_HMAC_KEY', 'ADMIN_RATE_LIMIT_KEY_ID']);
    }
  }
}
