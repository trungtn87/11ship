import { describe, expect, it, jest } from '@jest/globals';
import { AdminLimiterKey } from '../../platform/config/admin-auth-config';
import { AdminLimiter } from './admin-limiter';

function build() {
  const reserved: Array<{ bucketKey: string; kind: string; limit: number }> = [];
  const limits = {
    reserveRequest: jest.fn(async (_context: unknown, input: { bucketKey: string; kind: string; limit: number }) => {
      reserved.push(input);
      return { allowed: true, retryAfterSeconds: 0 };
    }),
  };
  const transactions = { withTransaction: async (work: (context: unknown) => Promise<unknown>) => work({}) };
  const limiter = new AdminLimiter(transactions as never, limits as never, new AdminLimiterKey(Buffer.alloc(32, 7)));
  return { limiter, reserved };
}

describe('AdminLimiter write bucket', () => {
  it('keeps admin write requests apart from the TOTP step bucket of the same IP', async () => {
    const { limiter, reserved } = build();
    await limiter.reserveTotpRequest('203.0.113.9');
    await limiter.reserveWriteRequest('203.0.113.9');
    await limiter.reserveWriteRequest('203.0.113.9');
    expect(reserved).toHaveLength(3);
    expect(reserved[0].bucketKey).not.toBe(reserved[1].bucketKey);
    expect(reserved[1].bucketKey).toBe(reserved[2].bucketKey);
    expect(reserved.every((entry) => entry.kind === 'TOTP_REQUEST_IP')).toBe(true);
  });

  it('gives each IP its own write bucket', async () => {
    const { limiter, reserved } = build();
    await limiter.reserveWriteRequest('203.0.113.9');
    await limiter.reserveWriteRequest('203.0.113.10');
    expect(reserved[0].bucketKey).not.toBe(reserved[1].bucketKey);
  });
});
