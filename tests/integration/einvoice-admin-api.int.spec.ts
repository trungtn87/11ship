import { randomBytes, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from '@jest/globals';
import { encodeCursor } from '../../apps/backend/src/finance/wallet-topup/topup-request-validation';
import { EinvoiceRepository } from '../../apps/backend/src/integrations/einvoice/einvoice-repository';
import { TransactionManager } from '../../apps/backend/src/platform/transaction/transaction-manager';
import { EinvoiceAttentionNotifier } from '../../apps/backend/src/integrations/einvoice/einvoice-attention-notifier';
import { ADMIN_SESSION_COOKIE } from '../../apps/backend/src/admin/admin-auth/admin-auth-constants';
import { ADMIN_PASSWORD, AdminApp, adminData, adminErrorCode, AdminResponse, cookieFrom, loginStep, preauthCookies, rewindAcceptedStep, sessionCookies, startAdminApp, totpNow } from './support/admin-fixtures';
import { begin, ok, post } from './support/activation-fixtures';
import { Phone, randomPhone } from './support/auth-fixtures';
import { REPO_ROOT } from './support/test-helpers';
import { createInvitation, createPayload, systemSession, SystemSession } from './support/provisioning-fixtures';

const tag = randomBytes(3).toString('hex').toUpperCase();
const PATH = '/finance/einvoices';
const iso = (offsetMinutes: number): string => new Date(Date.UTC(2026, 11, 20, 3, 0) + offsetMinutes * 60_000).toISOString();

interface Login {
  readonly cookie: string;
  readonly csrf: string;
}

describe('E-invoice list and detail for the Web Admin', () => {
  let admin: AdminApp;
  let system: SystemSession;
  let plain: Login;
  const ids: string[] = [];

  beforeAll(async () => {
    admin = await startAdminApp({ activationDisabledTest: true });
    system = await systemSession(admin);
    plain = await plainAdmin();
    await admin.pool.query('DELETE FROM app.einvoice_jobs');
    const rows: Array<[string, string, string, number, string | null, string | null, string | null]> = [
      ['PENDING', 'SHIPPER_TOPUP', iso(0), 100000, null, null, null],
      ['SENDING', 'SHOP_TOPUP', iso(10), 200000, null, null, null],
      ['SUBMITTED', 'SHIPPER_TOPUP', iso(20), 300000, null, null, null],
      ['ISSUED', 'SHOP_TOPUP', iso(30), 400000, '00000123', 'https://example.test/pdf/123', null],
      ['FAILED', 'SHIPPER_TOPUP', iso(40), 500000, null, null, 'BUYER_REJECTED'],
      ['MANUAL', 'SHOP_TOPUP', iso(50), 600000, null, null, 'RESULT_UNCONFIRMED'],
    ];
    for (const [state, kind, paidAt, amount, number, pdf, error] of rows) {
      const topupId = randomUUID();
      ids.push(topupId);
      await admin.pool.query(
        `INSERT INTO app.einvoice_jobs (environment, topup_id, provider_account_id, source_kind, amount_vnd, paid_at, state, sent_at, tracking_code, invoice_number, pdf_url, last_error)
         VALUES ('SANDBOX', $1::uuid, 'acct', $2, $3, $4::timestamptz, $5::text, CASE WHEN $5::text IN ('SENDING', 'SUBMITTED') THEN now() END, CASE WHEN $5::text = 'SUBMITTED' THEN 'track-1' END, $6, $7, $8)`,
        [topupId, kind, amount, paidAt, state, number, pdf, error],
      );
    }
    await admin.pool.query(
      `INSERT INTO app.einvoice_jobs (environment, topup_id, provider_account_id, source_kind, amount_vnd, paid_at, state, invoice_number)
       VALUES ('PRODUCTION', $1::uuid, 'acct', 'SHOP_TOPUP', 700000, $2::timestamptz, 'ISSUED', '99999999')`,
      [randomUUID(), iso(60)],
    );
  });

  afterAll(async () => {
    try {
      await admin.pool.query('DELETE FROM app.einvoice_jobs');
    } finally {
      await admin.close();
    }
  });

  async function plainAdmin(): Promise<Login> {
    const phone: Phone = randomPhone();
    admin.track(phone.normalized);
    const invitation = await createInvitation(admin, system, createPayload(phone.local, { full_name: `Admin thường ${tag}`, permissions: [{ app: 'DRIVER', can_view: true, can_review_profile: true, can_lock: true }] }));
    const token = invitation.link.split('#t=')[1] as string;
    const session = await begin(admin, { invitationId: invitation.invitationId, token, phone });
    ok(await post(admin, '/password', session, { password: ADMIN_PASSWORD }));
    const secret = String(adminData(ok(await post(admin, '/totp/enrollment', session))).secret);
    ok(await post(admin, '/complete', session, { code: totpNow(secret) }));
    const userId = ((await admin.pool.query<{ user_id: string }>('SELECT user_id FROM app.users WHERE phone_normalized = $1', [phone.normalized])).rows[0] as { user_id: string }).user_id;
    const preauth = await loginStep(admin, { phone, password: ADMIN_PASSWORD, userId });
    await rewindAcceptedStep(admin, userId);
    const verified = await admin.call('POST', '/totp/verify', { body: { code: totpNow(secret) }, cookies: preauthCookies(preauth), csrf: preauth.csrf });
    return { cookie: String(cookieFrom(verified, ADMIN_SESSION_COOKIE)), csrf: String(adminData(verified).csrf_token) };
  }

  const get = (path: string, who: Login | null = system.login): Promise<AdminResponse> =>
    admin.call('GET', path, { basePath: '/v1/admin', ...(who === null ? {} : { cookies: sessionCookies(who) }) });
  const items = (response: AdminResponse): Array<Record<string, unknown>> => adminData(response).items as Array<Record<string, unknown>>;
  const states = (response: AdminResponse): unknown[] => items(response).map((item) => item.state);

  it('lists the configured environment only, newest first, with the count that needs a hand', async () => {
    const response = await get(PATH);
    expect(response.status).toBe(200);
    expect(adminData(response)).toMatchObject({ environment: 'SANDBOX', needs_attention_count: 2, next_cursor: null });
    expect(states(response)).toEqual(['MANUAL', 'FAILED', 'ISSUED', 'SUBMITTED', 'SENDING', 'PENDING']);
    expect(items(response)[2]).toEqual({ topup_id: ids[3], kind: 'shop', owner_name: null, amount_vnd: 400000, paid_at: iso(30), state: 'ISSUED', invoice_number: '00000123', pdf_url: 'https://example.test/pdf/123', error_code: null, buyer_type: 'consumer' });
  });

  it('filters by status (sending covers submitted), kind, date range and search, and an empty result is an empty page', async () => {
    expect(states(await get(`${PATH}?status=SENDING`))).toEqual(['SUBMITTED', 'SENDING']);
    expect(states(await get(`${PATH}?status=FAILED&kind=shipper`))).toEqual(['FAILED']);
    expect(states(await get(`${PATH}?kind=shop`))).toEqual(['MANUAL', 'ISSUED', 'SENDING']);
    expect(states(await get(`${PATH}?from=2026-12-20&to=2026-12-20`))).toHaveLength(6);
    expect(states(await get(`${PATH}?from=2026-12-21`))).toEqual([]);
    expect(states(await get(`${PATH}?to=2026-12-19`))).toEqual([]);
    expect(states(await get(`${PATH}?q=00000123`))).toEqual(['ISSUED']);
    expect(states(await get(`${PATH}?q=${ids[0]}`))).toEqual(['PENDING']);
    const none = await get(`${PATH}?q=${randomUUID()}`);
    expect(adminData(none)).toMatchObject({ items: [], next_cursor: null });
  });

  it('pages by cursor without gaps or repeats, and a broken cursor or a bad filter is refused', async () => {
    const first = await get(`${PATH}?limit=4`);
    expect(states(first)).toEqual(['MANUAL', 'FAILED', 'ISSUED', 'SUBMITTED']);
    const cursor = String(adminData(first).next_cursor);
    const second = await get(`${PATH}?limit=4&cursor=${cursor}`);
    expect(states(second)).toEqual(['SENDING', 'PENDING']);
    expect(adminData(second).next_cursor).toBeNull();
    for (const bad of ['cursor=zzz', 'cursor=', 'status=DONE', 'kind=other', 'from=2026-13-01', 'from=2026-12-21&to=2026-12-20', 'q=abc', 'limit=0', 'limit=1000', 'extra=1', 'status=constructor', 'kind=toString', `cursor=${encodeCursor(8640000000000001, '11111111-1111-4111-8111-111111111111')}`]) {
      const refused = await get(`${PATH}?${bad}`);
      expect({ bad, status: refused.status, code: adminErrorCode(refused) }).toEqual({ bad, status: 400, code: 'ADMIN_INPUT_INVALID' });
    }
  });

  it('shows one job in detail, hides another environment, and answers not found for an unknown id', async () => {
    const detail = adminData(await get(`${PATH}/${ids[4]}`));
    expect(detail).toMatchObject({ topup_id: ids[4], state: 'FAILED', error_code: 'BUYER_REJECTED', attempts: 0, buyer: null, tracking_code: null });
    const missing = await get(`${PATH}/${randomUUID()}`);
    expect({ status: missing.status, code: adminErrorCode(missing) }).toEqual({ status: 404, code: 'EINVOICE_JOB_NOT_FOUND' });
    const production = (await admin.pool.query<{ topup_id: string }>("SELECT topup_id FROM app.einvoice_jobs WHERE environment = 'PRODUCTION'")).rows[0] as { topup_id: string };
    expect(adminErrorCode(await get(`${PATH}/${production.topup_id}`))).toBe('EINVOICE_JOB_NOT_FOUND');
    expect((await get(`${PATH}/${ids[4]}?x=1`)).status).toBe(400);
  });

  it('refuses a visitor with no session and an ADMIN without the finance read right', async () => {
    const anonymous = await get(PATH, null);
    expect(anonymous.status).toBe(401);
    const plainRead = await get(PATH, plain);
    expect({ status: plainRead.status, code: adminErrorCode(plainRead) }).toEqual({ status: 403, code: 'ADMIN_FORBIDDEN' });
    expect((await get(`${PATH}/${ids[0]}`, plain)).status).toBe(403);
  });

  describe('Discord notice for jobs that fall into FAILED or MANUAL', () => {
    const notices = async (): Promise<Array<{ dedupe_key: string; content: Record<string, string> }>> =>
      (await admin.pool.query("SELECT dedupe_key, content FROM app.ops_notifications WHERE kind = 'EINVOICE_ALERT' ORDER BY created_at")).rows;
    const notifier = (): EinvoiceAttentionNotifier => admin.running.app.get(EinvoiceAttentionNotifier, { strict: false });

    it('queues one notice grouped by reason, repeats nothing for the same jobs, and carries no personal data', async () => {
      await admin.pool.query("DELETE FROM app.ops_notifications WHERE kind = 'EINVOICE_ALERT'");
      const jobs = [{ code: 'RESULT_UNCONFIRMED', topupId: ids[5] as string, attempts: 1 }, { code: 'BUYER_REJECTED', topupId: ids[4] as string, attempts: 1 }, { code: 'BUYER_REJECTED', topupId: randomUUID(), attempts: 1 }];
      await notifier().notify(jobs);
      await notifier().notify([...jobs].reverse());
      const queued = await notices();
      expect(queued).toHaveLength(1);
      expect(queued[0]?.content).toMatchObject({ title: 'Hóa đơn điện tử cần xử lý: 3', detail: 'BUYER_REJECTED: 2; Chưa xác nhận được kết quả: 1' });
      expect(JSON.stringify(queued[0])).not.toContain(ids[5] as string);
      await notifier().notify([{ code: 'ISSUE_DATE_PASSED', topupId: randomUUID(), attempts: 1 }]);
      expect(await notices()).toHaveLength(2);
      await notifier().notify([]);
      expect(await notices()).toHaveLength(2);
      await admin.pool.query("DELETE FROM app.ops_notifications WHERE kind = 'EINVOICE_ALERT'");
    });

    it('migration Down refuses while such a notice exists and restores the old CHECK once none does', async () => {
      const down = readFileSync(join(REPO_ROOT, 'database', 'migrations', '1801612800000_einvoice-attention-notice.sql'), 'utf8').split('-- Down Migration')[1] as string;
      await notifier().notify([{ code: 'FAILED', topupId: randomUUID(), attempts: 1 }]);
      const client = await admin.pool.connect();
      try {
        await client.query('BEGIN');
        await expect(client.query(down)).rejects.toThrow('EINVOICE_ALERT_NOTICES_EXIST');
        await client.query('ROLLBACK');
        await admin.pool.query("DELETE FROM app.ops_notifications WHERE kind = 'EINVOICE_ALERT'");
        await client.query('BEGIN');
        await client.query(down);
        await expect(client.query("UPDATE app.ops_notifications SET kind = 'EINVOICE_ALERT' WHERE false")).resolves.toBeDefined();
        await expect(client.query("INSERT INTO app.ops_notifications (notification_id, kind, severity, content, dedupe_key, status) VALUES (gen_random_uuid(), 'EINVOICE_ALERT', 'INFO', '{}'::jsonb, 'x', 'SKIPPED')")).rejects.toThrow();
      } finally {
        await client.query('ROLLBACK').catch(() => undefined);
        client.release();
      }
    });
  });

  describe('jobs stuck in PENDING', () => {
    const insert = (values: { attempts: number; error: string | null; createdAgo: string; paidAgo: string }): Promise<unknown> =>
      admin.pool.query(
        `INSERT INTO app.einvoice_jobs (environment, topup_id, provider_account_id, source_kind, amount_vnd, paid_at, state, attempts, last_error, created_at)
         VALUES ('SANDBOX', $1::uuid, 'acct', 'SHIPPER_TOPUP', 100000, now() - $2::interval, 'PENDING', $3, $4, now() - $5::interval)`,
        [randomUUID(), values.paidAgo, values.attempts, values.error, values.createdAgo],
      ).then(() => undefined);

    it('counts only today, still failing after 30 minutes, and not because the switch is off', async () => {
      await admin.pool.query("DELETE FROM app.einvoice_jobs WHERE state = 'PENDING'");
      const reasons = (): Promise<string[]> => admin.running.app.get(TransactionManager, { strict: false }).withTransaction((context) => admin.running.app.get(EinvoiceRepository, { strict: false }).stuckReasons(context, 'SANDBOX'));
      await insert({ attempts: 3, error: 'SERIES_NOT_FOUND', createdAgo: '29 minutes', paidAgo: '1 second' });
      await insert({ attempts: 0, error: 'SERIES_NOT_FOUND', createdAgo: '2 hours', paidAgo: '1 second' });
      await insert({ attempts: 2, error: null, createdAgo: '2 hours', paidAgo: '1 second' });
      await insert({ attempts: 2, error: 'SWITCH_OFF', createdAgo: '2 hours', paidAgo: '1 second' });
      await insert({ attempts: 2, error: 'SERIES_NOT_FOUND', createdAgo: '2 days', paidAgo: '2 days' });
      expect(await reasons()).toEqual([]);
      await insert({ attempts: 2, error: 'TOKEN_HTTP_401', createdAgo: '31 minutes', paidAgo: '1 second' });
      await insert({ attempts: 5, error: 'TOKEN_HTTP_401', createdAgo: '3 hours', paidAgo: '1 second' });
      expect(await reasons()).toEqual(['TOKEN_HTTP_401', 'TOKEN_HTTP_401']);
      await admin.pool.query("DELETE FROM app.einvoice_jobs WHERE state = 'PENDING'");
    });
  });

  describe('jobs still open for the repeating reminder', () => {
    const add = (environment: string, state: string, error: string | null, paidAgo: string): Promise<unknown> =>
      admin.pool.query(
        `INSERT INTO app.einvoice_jobs (environment, topup_id, provider_account_id, source_kind, amount_vnd, paid_at, state, last_error)
         VALUES ($1, $2::uuid, 'acct', 'SHIPPER_TOPUP', 100000, now() - $3::interval, $4, $5)`,
        [environment, randomUUID(), paidAgo, state, error],
      ).then(() => undefined);
    const repo = <T>(work: (jobs: EinvoiceRepository, context: Parameters<Parameters<TransactionManager['withTransaction']>[0]>[0]) => Promise<T>): Promise<T> =>
      admin.running.app.get(TransactionManager, { strict: false }).withTransaction((context) => work(admin.running.app.get(EinvoiceRepository, { strict: false }), context));

    it('lists FAILED, MANUAL and PENDING of an earlier day for the configured environment only; hasOpen looks at that environment only', async () => {
      await admin.pool.query('DELETE FROM app.einvoice_jobs');
      await add('SANDBOX', 'FAILED', 'BUYER_REJECTED', '1 second');
      await add('SANDBOX', 'MANUAL', null, '1 second');
      await add('SANDBOX', 'PENDING', 'SERIES_NOT_FOUND', '3 days');
      await add('SANDBOX', 'PENDING', null, '1 second');
      await add('PRODUCTION', 'FAILED', 'OTHER_ENV', '1 second');
      expect((await repo((jobs, context) => jobs.unresolvedReasons(context, 'SANDBOX'))).sort()).toEqual(['BUYER_REJECTED', 'ISSUE_DATE_PASSED', 'MANUAL']);
      expect(await repo((jobs, context) => jobs.unresolvedReasons(context, 'PRODUCTION'))).toEqual(['OTHER_ENV']);
      expect(await repo((jobs, context) => jobs.hasOpen(context, 'PRODUCTION'))).toBe(false);
      expect(await repo((jobs, context) => jobs.hasOpen(context, 'SANDBOX'))).toBe(true);
      await admin.pool.query('DELETE FROM app.einvoice_jobs');
    });

    it('an update of a job another worker already moved on writes no row and says so', async () => {
      await admin.pool.query('DELETE FROM app.einvoice_jobs');
      const stale = { environment: 'SANDBOX', topupId: randomUUID(), providerAccountId: 'acct', amountVnd: 1, sourceKind: 'SHIPPER_TOPUP', paidAtMs: 0, sentAtMs: null, state: 'PENDING', attempts: 1, trackingCode: null } as never;
      expect(await repo((jobs, context) => jobs.finish(context, stale, { state: 'FAILED', error: 'X' }))).toBe(false);
      await admin.pool.query('DELETE FROM app.einvoice_jobs');
    });
  });
});
