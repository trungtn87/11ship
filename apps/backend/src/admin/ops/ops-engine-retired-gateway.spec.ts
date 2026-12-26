import { describe, expect, it } from '@jest/globals';
import { OpsEngine } from './ops-engine';

function build(live: { incidentId: string; checkKey: string }[]) {
  const updates: { incidentId: string; patch: Record<string, unknown> }[] = [];
  const events: unknown[] = [];
  const incidents = {
    listLiveGatewayChecks: async () => live.map((i) => ({ ...i, source: 'GATEWAY', severity: 'WARNING', status: 'NEW', title: 't', codeSeq: 1 })),
    supersedePending: async (_c: unknown, incidentId: string) => {
      superseded.push(incidentId);
      return 0;
    },
    update: async (_c: unknown, incidentId: string, patch: Record<string, unknown>) => {
      updates.push({ incidentId, patch });
      return { incidentId, checkKey: live.find((i) => i.incidentId === incidentId)?.checkKey, source: 'GATEWAY', severity: 'WARNING', status: 'CLOSED', title: 't', codeSeq: 1 };
    },
  };
  const superseded: string[] = [];
  const repo = { insertEvent: async (...args: unknown[]) => void events.push(args) };
  const engine = new OpsEngine(repo as never, incidents as never, {} as never, { appEnv: 'test' } as never);
  return { engine, updates, events, superseded };
}

describe('ops engine: incidents of revoked gateway devices', () => {
  it('closes live incidents whose device is no longer active and leaves the others', async () => {
    const { engine, updates, superseded } = build([
      { incidentId: 'i1', checkKey: 'gateway.dev-old.contact' },
      { incidentId: 'i2', checkKey: 'gateway.dev-live.battery' },
      { incidentId: 'i3', checkKey: 'api' },
      { incidentId: 'i4', checkKey: 'gateway.dev-old.sms_failures' },
    ]);
    const closed = await engine.closeRetiredGateways({} as never, new Set(['dev-live']));
    expect(closed).toBe(2);
    expect(updates.map((u) => u.incidentId)).toEqual(['i1', 'i4']);
    expect(superseded).toEqual(['i1', 'i4']);
    expect(updates[0]?.patch).toMatchObject({ status: 'CLOSED', closedBy: null, closedWhileFailing: false });
  });

  it('is idempotent: with no live incident of a revoked device nothing changes', async () => {
    const { engine, updates } = build([{ incidentId: 'i2', checkKey: 'gateway.dev-live.battery' }]);
    expect(await engine.closeRetiredGateways({} as never, new Set(['dev-live']))).toBe(0);
    expect(updates).toHaveLength(0);
  });
});
