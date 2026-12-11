import { Inject, Injectable } from '@nestjs/common';
import { ipLimiterIdentity, resolveClientIp } from '../../admin/admin-auth/client-ip';
import { APP_CONFIG, AppConfig } from '../../platform/config/app-config';

const IPV4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.\d{1,3}$/;

export function registerSubnetOf(identity: string): string {
  const match = IPV4.exec(identity);
  return match === null ? identity : `${match[1]}.${match[2]}.${match[3]}.0/24`;
}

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
