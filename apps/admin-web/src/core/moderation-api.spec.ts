import { describe, expect, it } from '@jest/globals';
import { Transport, TransportRequest, TransportResponse } from './api';
import { canOpenRoute, grantsFromPermissions, visibleMenu } from './menu';
import { lineError, normalizeLine, TERM_MAX } from './moderation';
import { AdminModerationApi, createModerationSource, parsePending, parseTerms } from './moderation-api';
import { formatRoute, parseRoute } from './routes';

const ID = '11111111-1111-4111-8111-111111111111';
const reply = (status: number, body: unknown): TransportResponse => ({ status, header: () => null, json: () => Promise.resolve(body) });
const failure = (status: number, code: string) => reply(status, { error: { code, message: 'x', request_id: 'r', details: {} } });
const live = { name: 'Ốc luộc', description: null, image_id: ID, price_vnd: 50000, category_id: 'a', category_name: 'Ốc' };
const entry = (over: Record<string, unknown> = {}) => ({
  item_id: ID, shop_name: 'Quán A', name: 'Ốc rượu', description: 'Cay', image_id: null, price_vnd: 90000, category_id: 'a', category_name: 'Ốc',
  proposed_category_id: 'a', proposed_category_name: 'Ốc', suspect_reason: 'Từ cần xem', item_version: 4, created_at: '2026-12-20T03:00:00.000Z', live, ...over,
});

function scripted(...answers: TransportResponse[]) {
  const requests: TransportRequest[] = [];
  const transport: Transport = (request) => {
    requests.push(request);
    const next = answers.shift();
    return next === undefined ? Promise.reject(new Error('down')) : Promise.resolve(next);
  };
  const source = createModerationSource(new AdminModerationApi(transport), { csrf: () => 'csrf-1', refresh: () => Promise.resolve(true) });
  return { source, requests };
}

describe('admin web menu moderation', () => {
  it('maps the proposed and the selling version, a new dish and a category that cannot be applied', () => {
    expect(parsePending({ items: [entry()], total: 1 })?.items[0]).toMatchObject({
      version: 4, categoryNote: null, proposed: { priceVnd: 90000, imageUrl: null }, live: { name: 'Ốc luộc', imageUrl: `/v1/menu-images/${ID}` },
    });
    expect(parsePending({ items: [entry({ live: null })], total: 1 })?.items[0]?.live).toBeNull();
    expect(parsePending({ items: [entry({ proposed_category_id: 'b', proposed_category_name: 'Lẩu' })], total: 1 })?.items[0]?.categoryNote).toContain('Lẩu');
    for (const bad of [{ live: undefined }, { live: { name: 'x' } }, { item_version: '4' }, { price_vnd: -1 }]) {
      expect(parsePending({ items: [entry(bad)], total: 1 })).toBeUndefined();
    }
    expect(parseTerms({ terms: [{ term_id: ID, kind: 'WATCH', term: 'rượu' }] })?.terms).toHaveLength(1);
    expect(parseTerms({ terms: [{ term_id: ID, kind: 'OTHER', term: 'x' }] })).toBeUndefined();
  });

  it('sends the version, the idempotency key and the csrf token on every command', async () => {
    const { source, requests } = scripted(...[1, 2, 3, 4].map(() => reply(200, { data: { created: true } })));
    await source.command({ name: 'approve', itemId: ID, version: 4, key: 'k1' });
    await source.command({ name: 'reject', itemId: ID, version: 4, reason: 'Ảnh mờ', key: 'k2' });
    await source.command({ name: 'add-term', kind: 'BANNED', term: 'cần sa', key: 'k3' });
    await source.command({ name: 'remove-term', termId: ID, key: 'k4' });
    expect(requests.map((request) => [request.path, request.body, request.idempotencyKey, request.csrf])).toEqual([
      [`/admin/menu-moderation/items/${ID}/approve`, { expected_version: 4 }, 'k1', 'csrf-1'],
      [`/admin/menu-moderation/items/${ID}/reject`, { expected_version: 4, reason: 'Ảnh mờ' }, 'k2', 'csrf-1'],
      ['/admin/menu-moderation/terms', { kind: 'BANNED', term: 'cần sa' }, 'k3', 'csrf-1'],
      [`/admin/menu-moderation/terms/${ID}/remove`, {}, 'k4', 'csrf-1'],
    ]);
  });

  it('tells apart a conflict, a full shop, a missing right, a duplicate term and a lost answer', async () => {
    const { source } = scripted(failure(409, 'VERSION_CONFLICT'), failure(409, 'MENU_VISIBLE_LIMIT_REACHED'), failure(403, 'ADMIN_FORBIDDEN'), reply(200, { data: { created: false } }));
    const approve = { name: 'approve', itemId: ID, version: 4, key: 'k' } as const;
    expect(await source.command(approve)).toEqual({ kind: 'conflict' });
    expect(await source.command(approve)).toEqual({ kind: 'refused', code: 'MENU_VISIBLE_LIMIT_REACHED' });
    expect(await source.command(approve)).toEqual({ kind: 'forbidden' });
    expect(await source.command({ name: 'add-term', kind: 'WATCH', term: 'x', key: 'k' })).toEqual({ kind: 'duplicate' });
    expect(await source.command(approve)).toEqual({ kind: 'unknown' });
  });

  it('asks for a page and reports a refused read', async () => {
    const { source, requests } = scripted(failure(403, 'ADMIN_FORBIDDEN'));
    expect(await source.pending(2)).toEqual({ kind: 'failed', failure: 'forbidden' });
    expect(requests[0]?.path).toBe('/admin/menu-moderation/pending?limit=20&offset=20');
  });

  it('checks the required and too long single line inputs', () => {
    expect(normalizeLine('  cần \n  sa ')).toBe('cần sa');
    expect(lineError('   ', TERM_MAX, 'từ khóa')).toBe('Nhập từ khóa.');
    expect(lineError('a'.repeat(TERM_MAX + 1), TERM_MAX, 'từ khóa')).toContain(String(TERM_MAX));
    expect(lineError('a'.repeat(TERM_MAX), TERM_MAX, 'từ khóa')).toBeNull();
  });

  it('is offered only with the shop catalog right, like the API', () => {
    const row = { app: 'SHOP', canView: true, canReviewProfile: false, canLock: false } as const;
    const labels = (groups: ReturnType<typeof visibleMenu>) => groups.flatMap((group) => group.items.flatMap((item) => (item.children ?? []).map((child) => child.label)));
    expect(labels(visibleMenu('ADMIN', grantsFromPermissions([{ ...row, canManageCatalog: true }])))).toContain('Duyệt món');
    expect(labels(visibleMenu('SYSTEM'))).toContain('Duyệt món');
    expect(labels(visibleMenu('ADMIN', grantsFromPermissions([row])))).not.toContain('Duyệt món');
    expect(canOpenRoute('ADMIN', grantsFromPermissions([row]), { name: 'moderation' })).toBe(false);
    expect(parseRoute(formatRoute({ name: 'moderation' }))).toEqual({ name: 'moderation' });
  });
});
