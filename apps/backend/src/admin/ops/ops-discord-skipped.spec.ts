import { describe, expect, it } from '@jest/globals';
import { OpsDiscordDispatcher } from './ops-discord';
import { OpsIncidentRepository } from './ops-incident-repository';

const row = (id: string) => ({ notificationId: id, incidentId: null, kind: 'OPEN', severity: 'INFO', content: { title: 'x' }, attempts: 0, createdAtMs: Date.now() });

function rig(pending: Record<string, boolean>, post: (url: string) => Promise<unknown>, applied = true, incidentId: string | null = null) {
  const logged: string[] = [];
  const posted: string[] = [];
  const marks: string[] = [];
  const incidents = {
    skipAllPending: async () => 0,
    claimDue: async () => [{ ...row('a'), incidentId }, { ...row('b'), incidentId }],
    stillPending: async (_c: unknown, id: string) => pending[id] === true,
    markSent: async (_c: unknown, id: string) => (marks.push(`sent:${id}`), applied),
    markAttemptFailed: async (_c: unknown, id: string) => (marks.push(`failed:${id}`), applied),
    markSkipped: async () => undefined,
  };
  const settings = {
    load: async () => ({ discordEnabled: true, row: {}, settings: { 'alert.discord_max_per_run': 10, 'alert.discord_retry_max': 3, 'alert.discord_retry_base_seconds': 30 } }),
    webhookUrl: () => 'https://discord.com/api/webhooks/1/x',
  };
  const transactions = { withTransaction: async (work: (c: unknown) => unknown) => work({}) };
  const client = { post: async (url: string) => (posted.push(url), post(url)) };
  const dispatcher = new OpsDiscordDispatcher(transactions as never, incidents as never, { logIncident: async (_c: unknown, _i: string, _l: string, code: string) => void logged.push(code), observe: async () => undefined } as never, settings as never, client as never, { appEnv: 'test' } as never);
  return { dispatcher, posted, marks, logged };
}

describe('OpsDiscordDispatcher does not send a notification that was skipped after the claim', () => {
  it('posts only the rows that are still pending when their turn comes', async () => {
    const { dispatcher, posted, marks } = rig({ a: true, b: false }, async () => ({ ok: true, status: 204 }));
    const summary = await dispatcher.runOnce();
    expect(posted).toHaveLength(1);
    expect(marks).toEqual(['sent:a']);
    expect(summary.sent).toBe(1);
  });

  it('sends nothing at all when every claimed row was skipped meanwhile', async () => {
    const { dispatcher, posted } = rig({ a: false, b: false }, async () => ({ ok: true, status: 204 }));
    await dispatcher.runOnce();
    expect(posted).toEqual([]);
  });
});

describe('a send that succeeds for a notification that was skipped during the post', () => {
  it('logs no incident and counts no sent row when the row is no longer pending', async () => {
    const { dispatcher, logged } = rig({ a: true, b: true }, async () => ({ ok: true, status: 204 }), false, 'inc');
    const summary = await dispatcher.runOnce();
    expect(logged).toEqual([]);
    expect(summary.sent).toBe(0);
  });

  it('logs and counts the sent row while it is pending', async () => {
    const { dispatcher, logged } = rig({ a: true, b: true }, async () => ({ ok: true, status: 204 }), true, 'inc');
    const summary = await dispatcher.runOnce();
    expect(logged).toEqual(['DISCORD_SENT', 'DISCORD_SENT']);
    expect(summary.sent).toBe(2);
  });
});

describe('a failed send for a notification that was skipped meanwhile', () => {
  const failing = async () => ({ ok: false, status: 500, code: 'HTTP_500', permanent: false });

  it('does not log a retry or count it when the row is no longer pending', async () => {
    const { dispatcher, logged } = rig({ a: true, b: true }, failing, false, 'inc');
    const summary = await dispatcher.runOnce();
    expect(logged).toEqual([]);
    expect(summary.retried).toBe(0);
    expect(summary.failed).toBe(0);
  });

  it('still logs and counts a retry for a row that is pending', async () => {
    const { dispatcher, logged } = rig({ a: true, b: true }, failing, true, 'inc');
    const summary = await dispatcher.runOnce();
    expect(logged).toEqual(['DISCORD_RETRY', 'DISCORD_RETRY']);
    expect(summary.retried).toBe(2);
  });
});

describe('OpsIncidentRepository.markAttemptFailed', () => {
  it('only touches a row that is still PENDING, so a skipped row is not put back in the queue', async () => {
    const calls: string[] = [];
    const context = { query: async (sql: string) => (calls.push(sql), { rows: [], rowCount: 0 }) };
    await OpsIncidentRepository.prototype.markAttemptFailed.call({}, context as never, 'id', { errorCode: 'X', httpStatus: 500, giveUp: false, delaySeconds: 5, countAttempt: true });
    expect(calls[0]).toMatch(/WHERE notification_id = \$1::uuid AND status = 'PENDING'/);
  });

  it('stillPending asks for a share lock on a PENDING row', async () => {
    const calls: string[] = [];
    const context = { query: async (sql: string) => (calls.push(sql), { rows: [], rowCount: 1 }) };
    expect(await OpsIncidentRepository.prototype.stillPending.call({}, context as never, 'id')).toBe(true);
    expect(calls[0]).toMatch(/status = 'PENDING' FOR SHARE/);
  });
});
