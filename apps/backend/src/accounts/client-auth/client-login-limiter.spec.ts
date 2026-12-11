import { describe, expect, it } from '@jest/globals';
import { LOGIN_IP_FAILURE_RULE, LOGIN_PHONE_FAILURE_RULE, loginLockSeconds } from './client-login-limiter';

describe('login failure lock', () => {
  it('locks a phone 15 minutes after five wrong passwords and doubles each round up to four hours', () => {
    expect(LOGIN_PHONE_FAILURE_RULE.threshold).toBe(5);
    expect([1, 2, 3, 4, 5, 6, 30].map((round) => loginLockSeconds(LOGIN_PHONE_FAILURE_RULE, round))).toEqual([900, 1800, 3600, 7200, 14_400, 14_400, 14_400]);
  });

  it('locks a client address for a fixed 15 minutes after thirty wrong passwords', () => {
    expect(LOGIN_IP_FAILURE_RULE.threshold).toBe(30);
    expect([1, 2, 9].map((round) => loginLockSeconds(LOGIN_IP_FAILURE_RULE, round))).toEqual([900, 900, 900]);
  });
});
