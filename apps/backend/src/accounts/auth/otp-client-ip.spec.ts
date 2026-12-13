import { describe, expect, it } from '@jest/globals';
import { registerSubnetOf } from './otp-client-ip';

describe('registerSubnetOf', () => {
  it('groups an IPv4 identity by its /24 and keeps an IPv6 /64 identity as is', () => {
    expect(registerSubnetOf('203.0.113.7')).toBe('203.0.113.0/24');
    expect(registerSubnetOf('203.0.113.250')).toBe('203.0.113.0/24');
    expect(registerSubnetOf('203.0.114.7')).toBe('203.0.114.0/24');
    expect(registerSubnetOf('2001:0db8:0001:0002::/64')).toBe('2001:0db8:0001:0002::/64');
  });
});
