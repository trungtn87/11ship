import { describe, expect, it, jest } from '@jest/globals';
import { CreateResult, EinvoiceClient, FoundInvoice, HttpEinvoiceClient, LookupResult, StatusResult } from './einvoice-client';
import { EINVOICE_SANDBOX_URL, readEinvoiceConfig } from './einvoice-config';
import { buildInvoiceRequest, splitTax, vietnamDateTime } from './einvoice-payload';
import { EinvoiceJob, EinvoiceJobUpdate, EinvoiceRepository } from './einvoice-repository';
import { EinvoiceService, GIVE_UP_AFTER_MS, SEND_WINDOW_MS, SEPAY_SETTLED_AFTER_MS } from './einvoice.service';

const ENV = {
  EINVOICE_ENABLED_FROM: '2026-12-01T00:00:00+07:00',
  EINVOICE_CLIENT_ID: 'unit-client',
  EINVOICE_CLIENT_SECRET: 'unit-secret',
  EINVOICE_PROVIDER_ACCOUNT_ID: 'unit-provider',
  EINVOICE_SERIES: 'C26TXX',
} as NodeJS.ProcessEnv;
const NOW = Date.parse('2026-12-24T10:00:00+07:00');

const HOUR = 3_600_000;
const FOUND: FoundInvoice = { status: 'issued', referenceCode: 'topup-1', invoiceNumber: '7', totalVnd: 100000, pdfUrl: 'https://pdf' };

function job(overrides: Partial<EinvoiceJob> = {}): EinvoiceJob {
  return {
    environment: 'SANDBOX', topupId: 'topup-1', providerAccountId: 'unit-provider', amountVnd: 100000, buyerName: 'Nguyễn A', buyerPhone: '+84900000000',
    paidAtMs: NOW - 60_000, sentAtMs: null, state: 'PENDING', attempts: 1, trackingCode: null, ...overrides,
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
}

async function run(due: EinvoiceJob, script: Script): Promise<{ update: EinvoiceJobUpdate | undefined; posts: number }> {
  let update: EinvoiceJobUpdate | undefined;
  let posts = 0;
  const waiting = [due];
  const repository = {
    claimNext: async () => waiting.shift() ?? null,
    markSending: async () => script.marked ?? true,
    finish: async (_context: unknown, _job: EinvoiceJob, value: EinvoiceJobUpdate) => {
      update = value;
    },
  } as unknown as EinvoiceRepository;
  const client: EinvoiceClient = {
    authorize: async () => script.authorize ?? null,
    create: async (_config, _body, maySend) => {
      script.beforeSend?.();
      if (!maySend()) {
        return { kind: 'NOT_SENT' };
      }
      posts += 1;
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
  await new EinvoiceService(transactions as never, repository, { enqueue: async () => undefined } as never, client).runOnce(ENV, script.now ?? (() => NOW));
  return { update, posts };
}

describe('e-invoice settings and amounts', () => {
  it('is off unless a start time is set, refuses incomplete settings and defaults to the sandbox', () => {
    expect(readEinvoiceConfig({}).kind).toBe('OFF');
    expect(readEinvoiceConfig({ ...ENV, EINVOICE_SERIES: ' ' })).toEqual({ kind: 'MISCONFIGURED', reason: 'EINVOICE_SERIES' });
    expect(readEinvoiceConfig({ ...ENV, EINVOICE_BASE_URL: 'https://example.invalid' }).kind).toBe('MISCONFIGURED');
    expect(readEinvoiceConfig({ ...ENV, EINVOICE_TAX_RATE: '7' }).kind).toBe('MISCONFIGURED');
    expect(readEinvoiceConfig({ ...ENV, EINVOICE_TEMPLATE_CODE: '3' }).kind).toBe('MISCONFIGURED');
    expect(readEinvoiceConfig(ENV)).toMatchObject({ kind: 'ON', config: { environment: 'SANDBOX', baseUrl: EINVOICE_SANDBOX_URL, taxRate: 10, templateCode: '1' } });
    expect(readEinvoiceConfig({ ...ENV, EINVOICE_BASE_URL: 'https://einvoice-api.sepay.vn' })).toMatchObject({ config: { environment: 'PRODUCTION' } });
  });

  it.each(['0', '2026', '2026-12-01', '2026-12-01T00:00:00', '2026-02-30T00:00:00+07:00', 'true'])('refuses the start time %s', (value) => {
    expect(readEinvoiceConfig({ ...ENV, EINVOICE_ENABLED_FROM: value })).toEqual({ kind: 'MISCONFIGURED', reason: 'EINVOICE_ENABLED_FROM' });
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
      if (settings.kind !== 'ON') {
        throw new Error('expected ON');
      }
      return buildInvoiceRequest(settings.config, job());
    };
    expect(request(ENV)).toMatchObject({ total_amount: 100000, reference_code: 'topup-1', is_draft: false, issued_date: '2026-12-24 09:59:00', items: [{ unit_price: 90909, tax_amount: 9091 }] });
    expect(request({ ...ENV, EINVOICE_TEMPLATE_CODE: '2' })).toMatchObject({
      total_amount: 100000,
      items: [{ line_number: 1, line_type: 1, item_name: 'Phí dịch vụ nền tảng 11Ship', quantity: 1, unit_price: 100000 }],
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
    expect(await run(job(), { marked: false })).toEqual({ update: undefined, posts: 0 });
  });

  it('stops for manual handling once the payment day has passed, even when midnight comes just before the request leaves', async () => {
    expect(await run(job({ paidAtMs: NOW - 24 * HOUR }), {})).toEqual({ update: { state: 'MANUAL', error: 'ISSUE_DATE_PASSED' }, posts: 0 });
    const midnight = Date.parse('2026-12-25T00:00:00+07:00');
    let clock = midnight - 1000;
    const late = await run(job(), { now: () => clock, beforeSend: () => (clock = midnight + 100) });
    expect(late).toEqual({ update: { state: 'MANUAL', error: 'ISSUE_DATE_PASSED' }, posts: 0 });
  });

  it('a worker paused until its claim ran out does not send', async () => {
    let clock = NOW;
    const paused = await run(job(), { now: () => clock, beforeSend: () => (clock = NOW + SEND_WINDOW_MS) });
    expect(paused).toEqual({ update: { state: 'PENDING', error: 'CLAIM_EXPIRED' }, posts: 0 });
  });

  it('does nothing before the start time and hands over a job of another SePay account', async () => {
    expect(await run(job(), { now: () => Date.parse('2026-11-30T00:00:00+07:00') })).toEqual({ update: undefined, posts: 0 });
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
  const config = settings.kind === 'ON' ? settings.config : (undefined as never);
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

  it('fetches a new token after an expired one and reports a refused login without the credentials', async () => {
    await replies([token, [401, { error: { code: 'TOKEN_EXPIRED' } }], token, [404, { success: false, error: { code: 'NOT_FOUND' } }], [404, {}], [401, {}]], async (client) => {
      expect(await client.create(config, {}, () => true)).toEqual({ kind: 'NOT_CREATED', code: 'TOKEN_EXPIRED' });
      expect(await client.lookup(config, 'topup-1')).toEqual({ kind: 'NOT_FOUND' });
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
