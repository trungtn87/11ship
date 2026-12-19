import { describe, expect, it } from '@jest/globals';
import { Transport, TransportRequest, TransportResponse } from './api';
import { AdminReportApi } from './reports-api';
import { ReportKind } from './reports';

const JOB = {
  job_id: '11111111-1111-4111-8111-111111111111', kind: 'shops', format: 'csv', state: 'QUEUED', error_code: null, row_count: null, file_name: null, file_bytes: null,
  created_at: '2026-12-19T09:00:00.000Z', finished_at: null, expires_at: null,
};
const SHOP = '3f0c1b52-8a4e-4c1d-9b7a-2d5e6f708192';

function recorder(): { transport: Transport; requests: TransportRequest[] } {
  const requests: TransportRequest[] = [];
  const response: TransportResponse = { status: 200, header: () => null, json: () => Promise.resolve({ data: JOB }) };
  return { requests, transport: (request) => { requests.push(request); return Promise.resolve(response); } };
}

const query = (kind: ReportKind) => ({ kind, range: 'today' as const, basis: 'created' as const });

describe('report export request body', () => {
  it('sends no account field unless an account id is given, so the aggregate request is unchanged', async () => {
    const calls = recorder();
    await new AdminReportApi(calls.transport).createExport('csrf', { query: query('shops'), format: 'csv', key: 'k1' });
    expect(calls.requests[0]?.body).toEqual({ kind: 'shops', format: 'csv', range: 'today', basis: 'created' });
  });

  it('sends shop_id for the shops report and driver_id for the shippers report', async () => {
    const calls = recorder();
    const api = new AdminReportApi(calls.transport);
    await api.createExport('csrf', { query: query('shops'), format: 'xlsx', key: 'k2', accountId: SHOP });
    await api.createExport('csrf', { query: query('shippers'), format: 'csv', key: 'k3', accountId: SHOP });
    expect(calls.requests[0]?.body).toEqual({ kind: 'shops', format: 'xlsx', range: 'today', basis: 'created', shop_id: SHOP });
    expect(calls.requests[1]?.body).toEqual({ kind: 'shippers', format: 'csv', range: 'today', basis: 'created', driver_id: SHOP });
    expect(calls.requests.map((request) => request.idempotencyKey)).toEqual(['k2', 'k3']);
  });
});
