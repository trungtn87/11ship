import { afterEach, describe, expect, it, jest } from '@jest/globals';
import { TransactionManager } from '../../platform/transaction/transaction-manager';
import { AdminRightsReader } from '../admin-m12/admin-rights';
import { AdminSystemActor } from '../admin-provisioning/admin-system-actor';
import { ProjectGitHub } from './project-github';

function setup() {
  const requireRight = jest.fn<(key: string) => void>();
  const actor = { precheck: jest.fn(async () => ({})) };
  const rights = { read: async () => ({ require: requireRight }) };
  const tx = { withTransaction: (callback: () => Promise<void>) => callback() };
  const service = new ProjectGitHub(tx as unknown as TransactionManager, actor as unknown as AdminSystemActor, rights as unknown as AdminRightsReader);
  return { service, requireRight };
}

afterEach(() => { jest.restoreAllMocks(); jest.useRealTimers(); });

describe('project GitHub snapshot', () => {
  it('coalesces searches and rechecks report access before returning cached work', async () => {
    const { service, requireRight } = setup();
    const request = jest.spyOn(global, 'fetch').mockImplementation(async input => {
      const url = new URL(String(input));
      if (url.pathname.endsWith('/milestones')) return Response.json([]);
      if (url.pathname.endsWith('/labels/blocked')) return new Response(null, { status: 404 });
      const q = url.searchParams.get('q');
      return Response.json({ total_count: q?.endsWith('is:pr') ? 2 : 7, incomplete_results: false, items: [] });
    });
    const [first, second] = await Promise.all([service.read('session'), service.read('session')]);
    expect(first.snapshot?.issues.count).toBe(7);
    expect(first.snapshot?.pulls.count).toBe(2);
    expect(second).toEqual(first);
    expect(first.snapshot?.milestones).toEqual({ complete: true, items: [] });
    expect(first.snapshot?.blocked).toBeNull();
    expect(requireRight).toHaveBeenCalledWith('report.read');
    requireRight.mockImplementation(() => { throw new Error('forbidden'); });
    await expect(service.read('session')).rejects.toThrow('forbidden');
    expect(request).toHaveBeenCalledTimes(5);
  });

  it('distinguishes provider failure from zero work and dates a stale snapshot', async () => {
    jest.useFakeTimers();
    const { service } = setup();
    const request = jest.spyOn(global, 'fetch').mockRejectedValue(new Error('offline'));
    expect(await service.read('session')).toEqual({ snapshot: null, stale: true });
    await service.read('session');
    expect(request).toHaveBeenCalledTimes(5);
    jest.advanceTimersByTime(120_001);
    request.mockImplementation(async () => Response.json({ total_count: 0, incomplete_results: false, items: [] }));
    const good = await service.read('session');
    expect(good.stale).toBe(false);
    expect(good.snapshot?.issues.count).toBe(0);
    jest.advanceTimersByTime(600_001);
    request.mockImplementation(async () => Response.json({ total_count: 0, incomplete_results: true, items: [] }));
    expect(await service.read('session')).toEqual({ snapshot: good.snapshot, stale: true });
  });
});
