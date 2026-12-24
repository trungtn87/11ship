import { describe, expect, it, jest } from '@jest/globals';
import { EinvoiceClient, HttpEinvoiceClient } from './einvoice-client';
import { EINVOICE_SANDBOX_URL, readEinvoiceConfig } from './einvoice-config';
import { buildInvoiceRequest, splitTax, vietnamDateTime } from './einvoice-payload';
import { EinvoiceJob, EinvoiceJobUpdate, EinvoiceRepository } from './einvoice-repository';
import { EinvoiceService } from './einvoice.service';

const ENV = {
  EINVOICE_ENABLED_FROM: '2026-12-01T00:00:00+07:00',
  EINVOICE_CLIENT_ID: 'unit-client',
  EINVOICE_CLIENT_SECRET: 'unit-secret',
  EINVOICE_PROVIDER_ACCOUNT_ID: 'unit-provider',
  EINVOICE_SERIES: 'C26TXX',
} as NodeJS.ProcessEnv;
const NOW = Date.parse('2026-12-24T10:00:00+07:00');

function job(overrides: Partial<EinvoiceJob> = {}): EinvoiceJob {
  return { topupId: 'topup-1', amountVnd: 100000, buyerName: 'Nguyễn A', buyerPhone: '+84900000000', paidAtMs: NOW - 60_000, state: 'PENDING', attempts: 0, trackingCode: null, ...overrides };
}

function run(due: EinvoiceJob, client: Partial<EinvoiceClient>): Promise<EinvoiceJobUpdate | undefined> {
  let saved: EinvoiceJobUpdate | undefined;
  const repository = {
    due: async () => [due],
    update: async (_context: unknown, _job: EinvoiceJob, update: EinvoiceJobUpdate) => {
      saved = update;
    },
  } as unknown as EinvoiceRepository;
  const transactions = { withTransaction: (work: (context: unknown) => Promise<unknown>) => work({}) };
  return new EinvoiceService(transactions as never, repository, { enqueue: async () => undefined } as never, client as EinvoiceClient).runOnce(ENV, NOW).then(() => saved);
}

describe('e-invoice settings and amounts', () => {
  it('is off unless a start time is set, refuses incomplete settings and defaults to the sandbox', () => {
    expect(readEinvoiceConfig({}).kind).toBe('OFF');
    expect(readEinvoiceConfig({ ...ENV, EINVOICE_SERIES: ' ' })).toEqual({ kind: 'MISCONFIGURED', reason: 'EINVOICE_SERIES' });
    expect(readEinvoiceConfig({ ...ENV, EINVOICE_BASE_URL: 'https://example.invalid' }).kind).toBe('MISCONFIGURED');
    expect(readEinvoiceConfig({ ...ENV, EINVOICE_TAX_RATE: '7' }).kind).toBe('MISCONFIGURED');
    expect(readEinvoiceConfig(ENV)).toMatchObject({ kind: 'ON', config: { baseUrl: EINVOICE_SANDBOX_URL, taxRate: 10, templateCode: '1' } });
  });

  it('keeps the invoice total equal to the amount topped up, including very large amounts', () => {
    for (const amount of [1, 10000, 100000, 123457, 9007199254]) {
      const { beforeTaxVnd, taxVnd } = splitTax(amount, 10);
      expect(beforeTaxVnd + taxVnd).toBe(amount);
    }
    const settings = readEinvoiceConfig(ENV);
    if (settings.kind !== 'ON') {
      throw new Error('expected ON');
    }
    expect(buildInvoiceRequest(settings.config, job())).toMatchObject({ total_amount: 100000, reference_code: 'topup-1', is_draft: false, issued_date: '2026-12-24 09:59:00', items: [{ unit_price: 90909, tax_amount: 9091 }] });
    expect(vietnamDateTime(Date.parse('2026-12-31T18:00:00Z'))).toBe('2027-01-01 01:00:00');
  });
});

describe('e-invoice job steps', () => {
  it('submits a new top-up and later records the issued invoice', async () => {
    const create = jest.fn<EinvoiceClient['create']>().mockResolvedValue({ kind: 'ACCEPTED', trackingCode: 'T1' });
    expect(await run(job(), { create })).toMatchObject({ state: 'SUBMITTED', trackingCode: 'T1' });
    const checkCreation = jest.fn<EinvoiceClient['checkCreation']>().mockResolvedValue({ kind: 'ISSUED', invoiceNumber: '7', pdfUrl: 'https://pdf' });
    expect(await run(job({ state: 'SUBMITTED', trackingCode: 'T1' }), { checkCreation })).toEqual({ state: 'ISSUED', invoiceNumber: '7', pdfUrl: 'https://pdf' });
  });

  it('retries after a lost connection without changing the step, and does not create a second invoice on the retry', async () => {
    const create = jest.fn<EinvoiceClient['create']>().mockRejectedValue(new Error('network'));
    expect(await run(job(), { create })).toMatchObject({ state: 'PENDING', delaySeconds: 60 });
    create.mockClear();
    const findByReference = jest.fn<EinvoiceClient['findByReference']>().mockResolvedValue({ invoiceNumber: '8', pdfUrl: null });
    expect(await run(job({ attempts: 1 }), { create, findByReference })).toMatchObject({ state: 'ISSUED', invoiceNumber: '8' });
    expect(create).not.toHaveBeenCalled();
  });

  it('waits when the reference already exists but is not issued yet', async () => {
    const create = jest.fn<EinvoiceClient['create']>().mockResolvedValue({ kind: 'EXISTS' });
    const findByReference = jest.fn<EinvoiceClient['findByReference']>().mockResolvedValue(null);
    expect(await run(job(), { create, findByReference })).toMatchObject({ state: 'PENDING', error: 'REFERENCE_EXISTS' });
  });

  it('stops for manual handling once the payment day has passed', async () => {
    const create = jest.fn<EinvoiceClient['create']>();
    const findByReference = jest.fn<EinvoiceClient['findByReference']>().mockResolvedValue(null);
    expect(await run(job({ paidAtMs: NOW - 24 * 3_600_000 }), { create, findByReference })).toEqual({ state: 'MANUAL', error: 'ISSUE_DATE_PASSED' });
    expect(create).not.toHaveBeenCalled();
  });

  it('does not retry a refusal such as an exhausted quota', async () => {
    const create = jest.fn<EinvoiceClient['create']>().mockResolvedValue({ kind: 'REJECTED', code: 'QUOTA_HAS_BEEN_USERD_UP' });
    expect(await run(job(), { create })).toEqual({ state: 'FAILED', error: 'QUOTA_HAS_BEEN_USERD_UP' });
  });
});

describe('SePay eInvoice responses', () => {
  const settings = readEinvoiceConfig(ENV);
  const config = settings.kind === 'ON' ? settings.config : (undefined as never);
  const reply = (status: number, body: unknown) => async (): Promise<Response> => new Response(JSON.stringify(body), { status });

  it('reuses one token and maps quota, duplicate and server errors', async () => {
    const fetchMock = jest.spyOn(globalThis, 'fetch');
    try {
      fetchMock
        .mockImplementationOnce(reply(200, { success: true, data: { access_token: 't', expires_in: 86400 } }))
        .mockImplementationOnce(reply(500, { success: false, error: { code: 'QUOTA_HAS_BEEN_USERD_UP' } }))
        .mockImplementationOnce(reply(409, { success: false }))
        .mockImplementationOnce(reply(502, {}));
      const client = new HttpEinvoiceClient();
      expect(await client.create(config, {})).toEqual({ kind: 'REJECTED', code: 'QUOTA_HAS_BEEN_USERD_UP' });
      expect(await client.create(config, {})).toEqual({ kind: 'EXISTS' });
      expect(await client.create(config, {})).toEqual({ kind: 'RETRY', code: 'HTTP_502' });
      expect(fetchMock).toHaveBeenCalledTimes(4);
    } finally {
      fetchMock.mockRestore();
    }
  });
});
