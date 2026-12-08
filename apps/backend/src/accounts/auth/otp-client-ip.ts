import { Inject, Injectable } from '@nestjs/common';
import { ipLimiterIdentity, resolveClientIp } from '../../admin/admin-auth/client-ip';
import { APP_CONFIG, AppConfig } from '../../platform/config/app-config';

export interface OtpIpRequest {
  readonly headers: Readonly<Record<string, string | string[] | undefined>>;
  readonly socket: { readonly remoteAddress?: string };
}

@Injectable()
export class OtpClientIp {
  readonly #trustedProxies: ReadonlySet<string>;

  constructor(@Inject(APP_CONFIG) config: AppConfig) {
    this.#trustedProxies = new Set(config.adminAuth?.trustedProxyIps ?? []);
  }

  identity(request: OtpIpRequest): string {
    return ipLimiterIdentity(resolveClientIp(request.socket.remoteAddress, request.headers['x-forwarded-for'], this.#trustedProxies));
  }
}
