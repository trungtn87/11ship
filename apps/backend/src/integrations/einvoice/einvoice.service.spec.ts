import { describe, expect, it, jest } from '@jest/globals';
import { InvoiceBuyer } from '../../finance/invoice-buyer/invoice-buyer';
import { AccountResult, CreateResult, EinvoiceClient, FoundInvoice, HttpEinvoiceClient, LookupResult, StatusResult } from './einvoice-client';
import { EinvoiceAccountSource } from './einvoice-account';
import { EINVOICE_SANDBOX_URL, einvoiceEnvironmentOf, readEinvoiceConfig } from './einvoice-config';
import { buildInvoiceRequest, splitTax, vietnamDateTime } from './einvoice-payload';
import { EinvoiceJob, EinvoiceJobUpdate, EinvoiceRepository } from './einvoice-repository';
import { EinvoiceRunResult, EinvoiceService, GIVE_UP_AFTER_MS, SEND_WINDOW_MS, SEPAY_SETTLED_AFTER_MS } from './einvoice.service';

const ENV = {
  EINVOICE_CLIENT_ID: 'unit-client',
  EINVOICE_CLIENT_SECRET: 'unit-secret',
  EINVOICE_PROVIDER_ACCOUNT_ID: 'unit-provider',
} as NodeJS.ProcessEnv;
const NOW = Date.parse('2026-12-24T10:00:00+07:00');

const HOUR = 3_600_000;
const ENABLED_AT = Date.parse('2026-12-01T00:00:00+07:00');
const ACCOUNT: AccountResult = {
  kind: 'OK',
  account: { active: true, taxApprovedDate: '2026-04-20', templates: [{ templateCode: '1', invoiceSeries: 'C26TSE' }, { templateCode: '2', invoiceSeries: 'C26TSE' }] },
};
const FOUND: FoundInvoice = { status: 'issued', referenceCode: 'topup-1', invoiceNumber: '7', totalVnd: 100000, pdfUrl: 'https://pdf' };

function job(overrides: Partial<EinvoiceJob> = {}): EinvoiceJob {
  return {
    environment: 'SANDBOX', topupId: 'topup-1', providerAccountId: 'unit-provider', amountVnd: 100000, sourceKind: 'SHIPPER_TOPUP',
    paidAtMs: NOW - 60_000, sentAtMs: null, state: 'PENDING', attempts: 1, trackingCode: null, asConsumer: false, ...overrides,
  };
}

const sending = (sentAgoMs: number, overrides: Partial<EinvoiceJob> = {}): EinvoiceJob => job({ state: 'SENDING', sentAtMs: NOW - sentAgoMs, paidAtMs: NOW - sentAgoMs, ...overrides });
const submitted = (sentAgoMs = 60_000): EinvoiceJob => sending(sentAgoMs, { state: 'SUBMITTED', trackingCode: 'T1' });

interface Script {
  readonly authorize?: string | null;
  readonly create?: CreateResult | Error;
  readonly check?: StatusResult | Error;
  readonly lookup?: LookupResult | Error;
  readonly beforeSend?: () => void;
  readonly duringLookup?: () => void;
  readonly marked?: boolean;
  readonly now?: () => number;
  readonly enabled?: boolean;
  readonly enabledAtSend?: () => boolean;
  readonly account?: AccountResult | Error;
  readonly env?: NodeJS.ProcessEnv;
  readonly buyer?: InvoiceBuyer;
  readonly openJobs?: boolean;
  readonly unresolved?: readonly string[];
  readonly finishWrites?: boolean;
  readonly finishFails?: boolean;
  readonly stuckFails?: boolean;
  readonly unresolvedFails?: boolean;
  readonly onHasOpen?: (environment: string) => void;
  readonly stuck?: readonly string[];
}

interface Outcome {
  readonly update: EinvoiceJobUpdate | undefined;
  readonly posts: number;
  readonly body: Record<string, unknown> | undefined;
  readonly includePending: boolean | undefined;
  readonly enqueuedSince: string | undefined;
  readonly result: EinvoiceRunResult;
}

async function run(due: EinvoiceJob, script: Script): Promise<Outcome> {
  let update: EinvoiceJobUpdate | undefined;
  let posts = 0;
  let body: Record<string, unknown> | undefined;
  let includePending: boolean | undefined;
  let enqueuedSince: string | undefined;
  const waiting = [due];
  const repository = {
    claimNext: async (_context: unknown, _environment: string, pending: boolean) => {
      includePending = pending;
      return waiting.shift() ?? null;
    },
    hasOpen: async (_context: unknown, environment: string) => {
      script.onHasOpen?.(environment);
      return script.openJobs ?? false;
    },
    stuckReasons: async () => {
      if (script.stuckFails) {
        throw new Error('stuck down');
      }
      return [...(script.stuck ?? [])];
    },
    unresolvedReasons: async () => {
      if (script.unresolvedFails) {
        throw new Error('unresolved down');
      }
      return [...(script.unresolved ?? [])];
    },
    markSending: async () => script.marked ?? true,
    finish: async (_context: unknown, _job: EinvoiceJob, value: EinvoiceJobUpdate) => {
      if (script.finishFails) {
        throw new Error('finish down');
      }
      update = value;
      return script.finishWrites ?? true;
    },
  } as unknown as EinvoiceRepository;
  const client: EinvoiceClient = {
    authorize: async () => script.authorize ?? null,
    account: async () => {
      if (script.account instanceof Error) {
        throw script.account;
      }
      return script.account ?? ACCOUNT;
    },
    usage: async () => ({ kind: 'OK', quotaRemaining: 5 }),
    create: async (_config, sent, maySend) => {
      script.beforeSend?.();
      if (!maySend()) {
        return { kind: 'NOT_SENT' };
      }
      posts += 1;
      body = sent;
      if (script.create instanceof Error || script.create === undefined) {
        throw script.create ?? new Error('unexpected create');
      }
      return script.create;
    },
    checkCreation: async () => {
      if (script.check instanceof Error) {
        throw script.check;
      }
      return script.check ?? { kind: 'UNKNOWN', code: 'HTTP_404' };
    },
    lookup: async () => {
      script.duringLookup?.();
      if (script.lookup instanceof Error) {
        throw script.lookup;
      }
      return script.lookup ?? { kind: 'UNKNOWN', code: 'HTTP_503' };
    },
  };
  const transactions = { withTransaction: (work: (context: unknown) => Promise<unknown>) => work({}) };
  const enabled = script.enabled ?? true;
  let sharedReads = 0;
  const settings = {
    stateIn: async () => ({ key: 'einvoice_enabled', value: enabled, version: 1, updatedAtMs: ENABLED_AT, updatedBy: null }),
    sharedStateIn: async () => {
      sharedReads += 1;
      return { key: 'einvoice_enabled', value: sharedReads === 1 ? enabled : (script.enabledAtSend ?? (() => enabled))(), version: 1, updatedAtMs: ENABLED_AT, updatedBy: null };
    },
  };
  const queue = {
    enqueue: async (_context: unknown, _config: unknown, since: string) => {
      enqueuedSince = since;
    },
  };
  const result = await new EinvoiceService(transactions as never, repository, queue as never, client, settings as never, new EinvoiceAccountSource(client), { buyerOf: async () => script.buyer } as never).runOnce(script.env ?? ENV, script.now ?? (() => NOW));
  return { update, posts, body, includePending, enqueuedSince, result };
}

describe('e-invoice settings and amounts', () => {
  it('refuses incomplete settings, needs no start time or series and defaults to the sandbox', () => {
    expect(readEinvoiceConfig({})).toEqual({ kind: 'MISCONFIGURED', reason: 'EINVOICE_CLIENT_ID' });
    expect(readEinvoiceConfig({ ...ENV, EINVOICE_CLIENT_SECRET: ' ' })).toEqual({ kind: 'MISCONFIGURED', reason: 'EINVOICE_CLIENT_SECRET' });
    expect(readEinvoiceConfig({ ...ENV, EINVOICE_BASE_URL: 'https://example.invalid' }).kind).toBe('MISCONFIGURED');
    expect(readEinvoiceConfig({ ...ENV, EINVOICE_TAX_RATE: '7' }).kind).toBe('MISCONFIGURED');
    expect(readEinvoiceConfig({ ...ENV, EINVOICE_TEMPLATE_CODE: '3' }).kind).toBe('MISCONFIGURED');
    expect(readEinvoiceConfig(ENV)).toMatchObject({ kind: 'READY', config: { environment: 'SANDBOX', baseUrl: EINVOICE_SANDBOX_URL, taxRate: 10, templateCode: '1' } });
    expect(readEinvoiceConfig({ ...ENV, EINVOICE_BASE_URL: 'https://einvoice-api.sepay.vn' })).toMatchObject({ config: { environment: 'PRODUCTION' } });
    expect(Object.keys((readEinvoiceConfig(ENV) as { config: object }).config)).not.toContain('series');
  });

  it('keeps the invoice total equal to the amount topped up, exact up to the database limit', () => {
    for (const amount of [1, 10000, 100000, 123457, 9007199254740986, 9007199254740991]) {
      const { beforeTaxVnd, taxVnd } = splitTax(amount, 10);
      expect(beforeTaxVnd + taxVnd).toBe(amount);
    }
    expect(splitTax(9007199254740986, 10).beforeTaxVnd).toBe(8188362958855442);
    expect(vietnamDateTime(Date.parse('2026-12-31T18:00:00Z'))).toBe('2027-01-01 01:00:00');
  });

  it('splits tax inside the total for a VAT invoice and sends the full amount without tax fields for a sales invoice', () => {
    const request = (env: NodeJS.ProcessEnv) => {
      const settings = readEinvoiceConfig(env);
      if (settings.kind !== 'READY') {
        throw new Error('expected READY');
      }
      return buildInvoiceRequest(settings.config, job(), 'C26TSE');
    };
    expect(request(ENV)).toMatchObject({ invoice_series: 'C26TSE', total_amount: 100000, reference_code: 'topup-1', is_draft: false, issued_date: '2026-12-24 09:59:00', items: [{ unit_price: 90909, tax_amount: 9091 }] });
    expect(request({ ...ENV, EINVOICE_TEMPLATE_CODE: '2' })).toMatchObject({
      total_amount: 100000,
      items: [{ line_number: 1, line_type: 1, item_code: 'PDV11SHIP', item_name: 'Phí dịch vụ nền tảng 11Ship', unit: 'Lần', quantity: 1, unit_price: 100000 }],
    });
    expect(JSON.stringify(request({ ...ENV, EINVOICE_TEMPLATE_CODE: '2' }))).not.toContain('tax_');
  });
});

describe('sending an e-invoice', () => {
  it.each<[string, Script, Partial<EinvoiceJobUpdate>, number]>([
    ['accepted', { create: { kind: 'ACCEPTED', trackingCode: 'T1' } }, { state: 'SUBMITTED', trackingCode: 'T1' }, 1],
    ['refused by the account state', { create: { kind: 'REFUSED', code: 'QUOTA_HAS_BEEN_USERD_UP' } }, { state: 'FAILED', error: 'QUOTA_HAS_BEEN_USERD_UP' }, 1],
    ['certainly not created', { create: { kind: 'NOT_CREATED', code: 'HTTP_429' } }, { state: 'PENDING', error: 'HTTP_429' }, 1],
    ['conflict or server error', { create: { kind: 'UNCERTAIN', code: 'EINVOICE_DOCUMENT_EXISTED' } }, { state: 'SENDING' }, 1],
    ['connection lost', { create: new Error('network') }, { state: 'SENDING', error: 'UNKNOWN' }, 1],
    ['token refused', { authorize: 'TOKEN_HTTP_401' }, { state: 'PENDING', error: 'TOKEN_HTTP_401' }, 0],
  ])('%s', async (_name, script, expected, posts) => {
    const result = await run(job(), script);
    expect(result.update).toMatchObject(expected);
    expect(result.posts).toBe(posts);
  });

  it('does not send when another worker took the job over', async () => {
    expect(await run(job(), { marked: false })).toMatchObject({ update: undefined, posts: 0 });
  });

  it('stops for manual handling once the payment day has passed, even when midnight comes just before the request leaves', async () => {
    expect(await run(job({ paidAtMs: NOW - 24 * HOUR }), {})).toMatchObject({ update: { state: 'MANUAL', error: 'ISSUE_DATE_PASSED' }, posts: 0 });
    const midnight = Date.parse('2026-12-25T00:00:00+07:00');
    let clock = midnight - 1000;
    const late = await run(job(), { now: () => clock, beforeSend: () => (clock = midnight + 100) });
    expect(late).toMatchObject({ update: { state: 'MANUAL', error: 'ISSUE_DATE_PASSED' }, posts: 0 });
  });

  it('a worker paused until its claim ran out does not send', async () => {
    let clock = NOW;
    const paused = await run(job(), { now: () => clock, beforeSend: () => (clock = NOW + SEND_WINDOW_MS) });
    expect(paused).toMatchObject({ update: { state: 'PENDING', error: 'CLAIM_EXPIRED' }, posts: 0 });
  });

  it('hands over a job of another SePay account', async () => {
    expect((await run(job({ providerAccountId: 'old' }), {})).update).toEqual({ state: 'MANUAL', error: 'PROVIDER_ACCOUNT_CHANGED' });
  });
});

describe('settling an e-invoice that may have been sent', () => {
  it.each<[string, EinvoiceJob, Script, Partial<EinvoiceJobUpdate>]>([
    ['issued', submitted(), { check: { kind: 'SUCCESS', invoice: FOUND } }, { state: 'ISSUED', invoiceNumber: '7', pdfUrl: 'https://pdf' }],
    ['still pending', submitted(), { check: { kind: 'PENDING' } }, { state: 'SUBMITTED' }],
    ['success but only a draft', submitted(), { check: { kind: 'SUCCESS', invoice: { ...FOUND, status: 'draft', invoiceNumber: '0' } } }, { state: 'SUBMITTED' }],
    ['issued with another total', submitted(), { check: { kind: 'SUCCESS', invoice: { ...FOUND, totalVnd: 1 } } }, { state: 'MANUAL', error: 'INVOICE_MISMATCH' }],
    ['failed but the invoice exists', submitted(), { check: { kind: 'FAILED', unconfirmed: true }, lookup: { kind: 'FOUND', invoice: FOUND } }, { state: 'ISSUED' }],
    ['failed without confirmation', submitted(), { check: { kind: 'FAILED', unconfirmed: true }, lookup: { kind: 'NOT_FOUND' } }, { state: 'MANUAL', error: 'RESULT_UNCONFIRMED' }],
    ['failed without confirmation and the lookup breaks', submitted(), { check: { kind: 'FAILED', unconfirmed: true }, lookup: new Error('network') }, { state: 'MANUAL', error: 'RESULT_UNCONFIRMED' }],
    ['status check breaks, found by reference', submitted(), { check: new Error('timeout'), lookup: { kind: 'FOUND', invoice: FOUND } }, { state: 'ISSUED' }],
    ['pending for a day, found by reference', submitted(GIVE_UP_AFTER_MS), { check: { kind: 'PENDING' }, lookup: { kind: 'FOUND', invoice: FOUND } }, { state: 'ISSUED' }],
    ['pending for a day, still nothing', submitted(GIVE_UP_AFTER_MS), { check: { kind: 'PENDING' }, lookup: { kind: 'NOT_FOUND' } }, { state: 'MANUAL', error: 'RESULT_UNCONFIRMED' }],
    ['failed and nothing recorded', submitted(), { check: { kind: 'FAILED', unconfirmed: false }, lookup: { kind: 'NOT_FOUND' } }, { state: 'FAILED', error: 'CREATION_FAILED' }],
    ['failed and the lookup is down', submitted(), { check: { kind: 'FAILED', unconfirmed: false } }, { state: 'SUBMITTED', error: 'HTTP_503' }],
    ['tracking code lost, found by reference', submitted(), { lookup: { kind: 'FOUND', invoice: FOUND } }, { state: 'ISSUED' }],
    ['tracking code lost for a day', submitted(GIVE_UP_AFTER_MS), { lookup: { kind: 'NOT_FOUND' } }, { state: 'MANUAL', error: 'RESULT_UNCONFIRMED' }],
    ['unknown send, found by reference', sending(60_000), { lookup: { kind: 'FOUND', invoice: FOUND } }, { state: 'ISSUED' }],
    ['unknown send, cancelled invoice', sending(60_000), { lookup: { kind: 'FOUND', invoice: { ...FOUND, status: 'cancelled' } } }, { state: 'MANUAL', error: 'INVOICE_CANCELLED' }],
    ['unknown send, nothing recorded yet', sending(HOUR), { lookup: { kind: 'NOT_FOUND' } }, { state: 'SENDING' }],
    ['unknown send, lookup down past the SePay window', sending(SEPAY_SETTLED_AFTER_MS), {}, { state: 'SENDING', error: 'HTTP_503' }],
    ['unknown send, nothing recorded after the SePay window', sending(SEPAY_SETTLED_AFTER_MS), { lookup: { kind: 'NOT_FOUND' } }, { state: 'PENDING', error: 'NOT_RECORDED' }],
    ['same but the day has passed', sending(SEPAY_SETTLED_AFTER_MS, { paidAtMs: NOW - 11 * HOUR }), { lookup: { kind: 'NOT_FOUND' } }, { state: 'MANUAL', error: 'ISSUE_DATE_PASSED' }],
  ])('%s', async (_name, due, script, expected) => {
    const result = await run(due, script);
    expect(result.update).toMatchObject(expected);
    expect(result.posts).toBe(0);
  });
});

describe('the SePay window before a second send', () => {
  it('a lookup that started before the window closed does not allow a second send', async () => {
    let clock = NOW;
    const due = sending(SEPAY_SETTLED_AFTER_MS - 3000);
    const result = await run(due, { now: () => clock, lookup: { kind: 'NOT_FOUND' }, duringLookup: () => (clock = NOW + 5000) });
    expect(result).toMatchObject({ update: { state: 'SENDING' }, posts: 0 });
  });
});

describe('SePay eInvoice responses', () => {
  const settings = readEinvoiceConfig(ENV);
  const config = settings.kind === 'READY' ? settings.config : (undefined as never);
  const token: [number, unknown] = [200, { success: true, data: { access_token: 't', expires_in: 86400 } }];

  async function replies(list: readonly [number, unknown][], work: (client: HttpEinvoiceClient) => Promise<void>): Promise<number> {
    const fetchMock = jest.spyOn(globalThis, 'fetch');
    try {
      for (const [status, body] of list) {
        fetchMock.mockImplementationOnce(async () => new Response(JSON.stringify(body), { status }));
      }
      await work(new HttpEinvoiceClient());
      return fetchMock.mock.calls.length;
    } finally {
      fetchMock.mockRestore();
    }
  }

  it('reuses one token and tells a refusal from an uncertain result', async () => {
    const calls = await replies(
      [
        token,
        [500, { error: { code: 'QUOTA_HAS_BEEN_USERD_UP' } }],
        [500, { error: { code: 'BILLING_IS_UNPAID' } }],
        [400, { error: { code: 'VALIDATION_ERROR' } }],
        [409, { error: { code: 'EINVOICE_DOCUMENT_EXISTED' } }],
        [502, {}],
        [429, {}],
        [200, {}],
      ],
      async (client) => {
        expect(await client.create(config, {}, () => true)).toEqual({ kind: 'REFUSED', code: 'QUOTA_HAS_BEEN_USERD_UP' });
        expect(await client.create(config, {}, () => true)).toEqual({ kind: 'REFUSED', code: 'BILLING_IS_UNPAID' });
        expect(await client.create(config, {}, () => true)).toEqual({ kind: 'REFUSED', code: 'VALIDATION_ERROR' });
        expect(await client.create(config, {}, () => true)).toEqual({ kind: 'UNCERTAIN', code: 'EINVOICE_DOCUMENT_EXISTED' });
        expect(await client.create(config, {}, () => true)).toEqual({ kind: 'UNCERTAIN', code: 'HTTP_502' });
        expect(await client.create(config, {}, () => true)).toEqual({ kind: 'NOT_CREATED', code: 'HTTP_429' });
        expect(await client.create(config, {}, () => true)).toEqual({ kind: 'UNCERTAIN', code: 'HTTP_200' });
      },
    );
    expect(calls).toBe(8);
  });

  it('accepts both 200 and 202 with a tracking code as accepted, and a 202 without one as uncertain', async () => {
    const accepted = { success: true, data: { tracking_code: 'trk-1' } };
    await replies([token, [202, accepted], [200, accepted], [202, { success: true, data: {} }], [202, { success: false, data: { tracking_code: 'trk-1' } }]], async (client) => {
      expect(await client.create(config, {}, () => true)).toEqual({ kind: 'ACCEPTED', trackingCode: 'trk-1' });
      expect(await client.create(config, {}, () => true)).toEqual({ kind: 'ACCEPTED', trackingCode: 'trk-1' });
      expect(await client.create(config, {}, () => true)).toEqual({ kind: 'UNCERTAIN', code: 'HTTP_202' });
      expect(await client.create(config, {}, () => true)).toEqual({ kind: 'UNCERTAIN', code: 'HTTP_202' });
    });
  });

  it('fetches a new token after an expired one and reports a refused login without the credentials', async () => {
    await replies([token, [401, { error: { code: 'TOKEN_EXPIRED' } }], token, [404, { success: false, error: { code: 'EINVOICE_DOCUMENT_NOT_FOUND' } }], [404, { success: false, error: { code: 'NOT_FOUND' } }], [404, {}], [401, {}]], async (client) => {
      expect(await client.create(config, {}, () => true)).toEqual({ kind: 'NOT_CREATED', code: 'TOKEN_EXPIRED' });
      expect(await client.lookup(config, 'topup-1')).toEqual({ kind: 'NOT_FOUND' });
      expect(await client.lookup(config, 'topup-1')).toEqual({ kind: 'UNKNOWN', code: 'NOT_FOUND' });
      expect(await client.lookup(config, 'topup-1')).toEqual({ kind: 'UNKNOWN', code: 'HTTP_404' });
      expect(await new HttpEinvoiceClient().authorize(config)).toBe('TOKEN_HTTP_401');
    });
  });

  it('checks the permission to send after the token was fetched', async () => {
    const calls = await replies([token], async (client) => {
      expect(await client.create(config, {}, () => false)).toEqual({ kind: 'NOT_SENT' });
    });
    expect(calls).toBe(1);
  });

  it('only a 404 means there is no invoice, and only the documented message means unconfirmed', async () => {
    await replies(
      [
        token,
        [503, {}],
        [200, { data: { status: 'issued', reference_code: 'topup-1', invoice_number: '7', total_amount: 100000, pdf_url: 'https://pdf' } }],
        [200, { data: { status: 'Failed', message: 'Hệ thống chưa xác nhận được kết quả phát hành với nhà cung cấp hóa đơn' } }],
        [200, { data: { status: 'Failed', message: 'Sai ký hiệu' } }],
        [200, {}],
      ],
      async (client) => {
        expect(await client.lookup(config, 'topup-1')).toEqual({ kind: 'UNKNOWN', code: 'HTTP_503' });
        expect(await client.lookup(config, 'topup-1')).toEqual({ kind: 'FOUND', invoice: FOUND });
        expect(await client.checkCreation(config, 'T1')).toEqual({ kind: 'FAILED', unconfirmed: true });
        expect(await client.checkCreation(config, 'T1')).toEqual({ kind: 'FAILED', unconfirmed: false });
        expect(await client.checkCreation(config, 'T1')).toEqual({ kind: 'UNKNOWN', code: 'HTTP_200' });
      },
    );
  });
});

describe('the switch, the series and the buyer when sending', () => {
  const sent = { create: { kind: 'ACCEPTED' as const, trackingCode: 'T1' } };
  const account = (...series: [string, string][]): AccountResult => ({ kind: 'OK', account: { active: true, taxApprovedDate: '2026-04-20', templates: series.map(([templateCode, invoiceSeries]) => ({ templateCode, invoiceSeries })) } });

  it('queues only the top-ups since the switch was turned on and picks up new jobs', async () => {
    const result = await run(job(), sent);
    expect(result).toMatchObject({ enqueuedSince: new Date(ENABLED_AT).toISOString(), includePending: true, posts: 1 });
  });

  it('when off, creates no job, sends no PENDING job and still settles SENDING and SUBMITTED jobs', async () => {
    const off = await run(submitted(), { enabled: false, check: { kind: 'SUCCESS', invoice: FOUND } });
    expect(off).toMatchObject({ enqueuedSince: undefined, includePending: false, posts: 0, update: { state: 'ISSUED' } });
    const unknown = await run(sending(60_000), { enabled: false, lookup: { kind: 'FOUND', invoice: FOUND } });
    expect(unknown).toMatchObject({ includePending: false, posts: 0, update: { state: 'ISSUED' } });
  });

  it('turned off just before the send: nothing is posted and the job stays PENDING', async () => {
    expect(await run(job(), { ...sent, enabledAtSend: () => false })).toMatchObject({ posts: 0, update: { state: 'PENDING', error: 'SWITCH_OFF' } });
  });

  it('turned off after the send was stored: the sent job is still followed up', async () => {
    let on = true;
    const result = await run(job(), { ...sent, enabledAtSend: () => on, beforeSend: () => (on = false) });
    expect(result).toMatchObject({ posts: 1, update: { state: 'SUBMITTED' } });
  });

  it('is silent when off and not configured, and reports the problem when on and not configured', async () => {
    expect((await run(job(), { enabled: false, env: {} })).result).toEqual({ outcome: 'OFF' });
    expect((await run(job(), { env: {} })).result).toEqual({ outcome: 'MISCONFIGURED', reason: 'EINVOICE_CLIENT_ID' });
  });

  it('still reports the missing setting while the switch is off but jobs are waiting, and stays silent when none are', async () => {
    expect((await run(job(), { enabled: false, env: {}, openJobs: true })).result).toEqual({ outcome: 'MISCONFIGURED', reason: 'EINVOICE_CLIENT_ID' });
    expect((await run(job(), { enabled: false, env: {}, openJobs: false })).result).toEqual({ outcome: 'OFF' });
  });

  it('hands every job that ends FAILED or MANUAL, with its top-up id, to the Discord notice', async () => {
    const due = job();
    const result = await run(due, { ...sent, create: { kind: 'REFUSED', code: 'BUYER_REJECTED' } });
    expect(result.result).toEqual({ outcome: 'OK', needsAttention: ['BUYER_REJECTED'], attention: [{ code: 'BUYER_REJECTED', topupId: due.topupId, attempts: due.attempts }], stuck: [], queueIssues: [], unresolved: [] });
  });

  it('a job whose update wrote no row (another worker took it over) is not reported as failed', async () => {
    const result = await run(job(), { ...sent, create: { kind: 'REFUSED', code: 'BUYER_REJECTED' }, finishWrites: false });
    expect(result.result).toMatchObject({ outcome: 'OK', needsAttention: [], attention: [] });
  });

  it('a failing later step keeps the alerts already collected in the run', async () => {
    const lost = await run(job(), { ...sent, create: { kind: 'REFUSED', code: 'BUYER_REJECTED' }, stuckFails: true, unresolvedFails: true });
    expect(lost.result).toMatchObject({ outcome: 'OK', attention: [{ code: 'BUYER_REJECTED' }], stuck: [], unresolved: [] });
    expect((lost.result as unknown as { queueIssues: string[] }).queueIssues.length).toBe(2);
    const broken = await run(job(), { ...sent, finishFails: true });
    expect(broken.result).toMatchObject({ outcome: 'OK' });
    expect((broken.result as unknown as { queueIssues: string[] }).queueIssues.length).toBe(1);
  });

  it('lists the unresolved jobs of the run, also while the switch is off', async () => {
    expect((await run(job(), { ...sent, unresolved: ['MANUAL', 'FAILED'] })).result).toMatchObject({ outcome: 'OK', unresolved: ['MANUAL', 'FAILED'] });
    expect((await run(job(), { ...sent, enabled: false, unresolved: ['MANUAL'] })).result).toMatchObject({ outcome: 'OK', unresolved: ['MANUAL'] });
  });

  it('a wrong base URL has no environment: only the configured environment is searched, and none when it is unknown', async () => {
    const seen: string[] = [];
    await run(job(), { enabled: false, env: { EINVOICE_BASE_URL: 'https://einvoice-api.sepay.vn' }, onHasOpen: (e) => void seen.push(e) });
    await run(job(), { enabled: false, env: { EINVOICE_BASE_URL: 'https://wrong.example' }, openJobs: true, onHasOpen: (e) => void seen.push(e) });
    expect(seen).toEqual(['PRODUCTION']);
    expect(einvoiceEnvironmentOf({ EINVOICE_BASE_URL: 'https://wrong.example' })).toBeNull();
    expect(einvoiceEnvironmentOf({})).toBe('SANDBOX');
    expect(einvoiceEnvironmentOf({ EINVOICE_BASE_URL: ' https://einvoice-api.sepay.vn ' })).toBe('PRODUCTION');
  });


  it('reports the reasons of jobs stuck in PENDING only while the switch is on', async () => {
    expect((await run(job(), { ...sent, stuck: ['SERIES_NOT_FOUND'] })).result).toMatchObject({ outcome: 'OK', stuck: ['SERIES_NOT_FOUND'] });
    expect((await run(job(), { ...sent, enabled: false, stuck: ['SERIES_NOT_FOUND'] })).result).toMatchObject({ outcome: 'OK', stuck: [] });
  });

  it('sends the series of the year from the account, for the template code in use', async () => {
    const result = await run(job(), { ...sent, account: account(['2', 'C26TAB'], ['1', 'C26TSE']) });
    expect(result.body).toMatchObject({ invoice_series: 'C26TSE', template_code: '1' });
  });

  it.each<[string, Script, string]>([
    ['the account lists no template', { account: account() }, 'SERIES_NOT_FOUND'],
    ['the account has no series for the year', { account: account(['1', 'C25TSE']) }, 'SERIES_NOT_FOUND'],
    ['the account has two series for the year', { account: account(['1', 'C26TSE'], ['1', 'C26TAB']) }, 'SERIES_AMBIGUOUS'],
    ['the account cannot be read', { account: { kind: 'UNKNOWN', code: 'HTTP_503' } }, 'ACCOUNT_HTTP_503'],
    ['the account call breaks', { account: new Error('network') }, 'ACCOUNT_UNKNOWN'],
    ['the account is inactive', { account: { kind: 'OK', account: { active: false, taxApprovedDate: null, templates: [] } } }, 'ACCOUNT_INACTIVE'],
  ])('does not send when %s and tries again later', async (_name, script, error) => {
    const result = await run(job(), { ...sent, ...script });
    expect(result).toMatchObject({ posts: 0, update: { state: 'PENDING', error, delaySeconds: 30 } });
  });

  it('uses C26 at the last second of 2026 and C27 right after midnight in Vietnam', async () => {
    const both = account(['1', 'C26TSE'], ['1', 'C27TSE']);
    const before = Date.parse('2026-12-31T23:59:59+07:00');
    const after = Date.parse('2027-01-01T00:00:30+07:00');
    expect((await run(job({ paidAtMs: before - 5000 }), { ...sent, account: both, now: () => before })).body).toMatchObject({ invoice_series: 'C26TSE' });
    expect((await run(job({ paidAtMs: after - 5000 }), { ...sent, account: both, now: () => after })).body).toMatchObject({ invoice_series: 'C27TSE' });
    const old = account(['1', 'C26TSE']);
    expect(await run(job({ paidAtMs: after - 5000 }), { ...sent, account: old, now: () => after })).toMatchObject({ posts: 0, update: { error: 'SERIES_NOT_FOUND' } });
  });

  it('sends the generic consumer buyer when the top-up carries no buyer, and never a phone', async () => {
    const { body } = await run(job(), sent);
    expect(body?.buyer).toEqual({ type: 'personal', name: 'Bán cho người tiêu dùng' });
    expect(JSON.stringify(body)).not.toMatch(/phone/);
    expect(body).toMatchObject({ total_amount: 100000 });
  });

  it('sends the buyer details of a personal buyer with the national id and an optional email', async () => {
    const buyer: InvoiceBuyer = { type: 'personal', name: 'Nguyễn Văn A', nationalId: '012345678901', address: '1 Lê Lợi', email: null };
    expect((await run(job(), { ...sent, buyer })).body?.buyer).toEqual({ type: 'personal', name: 'Nguyễn Văn A', national_id: '012345678901', address: '1 Lê Lợi' });
    expect((await run(job(), { ...sent, buyer: { ...buyer, email: 'a@example.test' } })).body?.buyer).toMatchObject({ email: 'a@example.test' });
  });

  it('sends a company buyer with the tax code and the legal name', async () => {
    const buyer: InvoiceBuyer = { type: 'company', name: 'Công ty ABC', taxCode: '0101234567-001', address: '2 Hai Bà Trưng', email: null };
    expect((await run(job(), { ...sent, buyer })).body?.buyer).toEqual({ type: 'company', name: 'Công ty ABC', legal_name: 'Công ty ABC', tax_code: '0101234567-001', address: '2 Hai Bà Trưng' });
  });
});

describe('SePay account and quota responses', () => {
  const settings = readEinvoiceConfig(ENV);
  const config = settings.kind === 'READY' ? settings.config : (undefined as never);
  const token = [200, { success: true, data: { access_token: 't', expires_in: 86400 } }] as const;

  async function replies(list: readonly (readonly [number, unknown])[], work: (client: HttpEinvoiceClient) => Promise<void>): Promise<void> {
    const fetchMock = jest.spyOn(globalThis, 'fetch');
    try {
      for (const [status, body] of list) {
        fetchMock.mockImplementationOnce(async () => new Response(JSON.stringify(body), { status }));
      }
      await work(new HttpEinvoiceClient());
    } finally {
      fetchMock.mockRestore();
    }
  }

  it('reads the account, keeps only well formed templates and the approval date', async () => {
    await replies(
      [
        token,
        [200, { success: true, data: { id: 'p', active: true, tax_authority_approved_date: '2026-04-20', templates: [{ template_code: '1', invoice_series: 'C26TSE', invoice_label: 'x' }, { template_code: 1 }, 'junk', { invoice_series: 'C26TSE' }] } }],
        [200, { data: { active: false, tax_authority_approved_date: null, templates: 'none' } }],
        [200, { data: { id: 'p' } }],
        [404, { success: false, error: { code: 'NOT_FOUND' } }],
      ],
      async (client) => {
        expect(await client.account(config)).toEqual({ kind: 'OK', account: { active: true, taxApprovedDate: '2026-04-20', templates: [{ templateCode: '1', invoiceSeries: 'C26TSE' }] } });
        expect(await client.account(config)).toEqual({ kind: 'OK', account: { active: false, taxApprovedDate: null, templates: [] } });
        expect(await client.account(config)).toEqual({ kind: 'UNKNOWN', code: 'HTTP_200' });
        expect(await client.account(config)).toEqual({ kind: 'UNKNOWN', code: 'NOT_FOUND' });
      },
    );
  });

  it('reads the quota left and refuses an unreadable value or a refused login', async () => {
    const cases: [unknown, number | null][] = [[999, 999], [0, 0], [-1, null], [1.5, null], [null, null], ['534', 534], ['-3', null], ['1.5', null], ['abc', null], [Number.MAX_SAFE_INTEGER + 2, null]];
    await replies([token, ...cases.map(([quota]): [number, unknown] => [200, { data: { quota_remaining: quota } }]), [200, {}], [401, {}]], async (client) => {
      for (const [, expected] of cases) {
        expect(await client.usage(config)).toEqual(expected === null ? { kind: 'UNKNOWN', code: 'QUOTA_INVALID' } : { kind: 'OK', quotaRemaining: expected });
      }
      expect(await client.usage(config)).toEqual({ kind: 'UNKNOWN', code: 'QUOTA_INVALID' });
      expect(await client.usage(config)).toEqual({ kind: 'UNKNOWN', code: 'HTTP_401' });
    });
  });

  it('a refused login surfaces a short code and never the credentials', async () => {
    await replies([[401, { error: { code: 'INVALID_CLIENT' } }]], async (client) => {
      const result = await client.account(config);
      expect(result).toEqual({ kind: 'UNKNOWN', code: 'TOKEN_INVALID_CLIENT' });
      expect(JSON.stringify(result)).not.toContain('unit-secret');
    });
  });
});
