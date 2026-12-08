import { BadRequestException } from '@nestjs/common';
import { normalizeIp } from '../../platform/config/admin-auth-config';

export function resolveClientIp(
  remoteAddress: string | undefined,
  forwardedFor: string | string[] | undefined,
  trustedProxyIps: ReadonlySet<string>,
): string {
  const remote = remoteAddress === undefined ? undefined : normalizeIp(remoteAddress);
  if (remote === undefined) {
    throw new BadRequestException();
  }
  if (!trustedProxyIps.has(remote)) {
    return remote;
  }
  if (typeof forwardedFor !== 'string') {
    throw new BadRequestException();
  }
  const forwarded = normalizeIp(forwardedFor.trim());
  if (forwarded === undefined) {
    throw new BadRequestException();
  }
  return forwarded;
}

export function ipLimiterIdentity(ip: string): string {
  if (!ip.includes(':')) {
    return ip;
  }
  const groups = expandIpv6(ip);
  return `${groups.slice(0, 4).join(':')}::/64`;
}

function expandIpv6(ip: string): string[] {
  const [head = '', tail = ''] = ip.split('::');
  const headGroups = head === '' ? [] : head.split(':');
  const tailGroups = ip.includes('::') ? (tail === '' ? [] : tail.split(':')) : [];
  const missing = ip.includes('::') ? 8 - headGroups.length - tailGroups.length : 0;
  const all = ip.includes('::')
    ? [...headGroups, ...Array.from({ length: missing }, () => '0'), ...tailGroups]
    : headGroups;
  return all.map((group) => group.padStart(4, '0'));
}
