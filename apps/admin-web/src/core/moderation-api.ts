import { CsrfPort, failureOf } from './accounts-api.js';
import { ApiClient, ApiResult, record, str } from './api.js';
import { commandResultOf } from './commands.js';
import { DishContent, ModerationCommand, ModerationResult, ModerationSource, PendingDish, PENDING_PAGE_SIZE, Term } from './moderation.js';

const whole = (value: unknown): value is number => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
const nullableStr = (value: unknown): string | null | undefined => (value === null ? null : typeof value === 'string' ? value : undefined);
const imageUrlOf = (imageId: string | null): string | null => (imageId === null ? null : `/v1/menu-images/${encodeURIComponent(imageId)}`);

function parseContent(raw: Record<string, unknown>): DishContent | undefined {
  const name = str(raw.name);
  const description = nullableStr(raw.description);
  const imageId = nullableStr(raw.image_id);
  const categoryName = str(raw.category_name);
  if (name === undefined || description === undefined || imageId === undefined || categoryName === undefined || !whole(raw.price_vnd)) {
    return undefined;
  }
  return { name, description, imageUrl: imageUrlOf(imageId), priceVnd: raw.price_vnd, categoryName };
}

function parseDish(value: unknown): PendingDish | undefined {
  const raw = record(value);
  const proposed = raw === undefined ? undefined : parseContent(raw);
  const liveRaw = record(raw?.live);
  const live = raw?.live === null ? null : liveRaw === undefined ? undefined : parseContent(liveRaw);
  const itemId = str(raw?.item_id);
  const createdAt = str(raw?.created_at);
  const suspectReason = nullableStr(raw?.suspect_reason);
  if (raw === undefined || proposed === undefined || live === undefined || itemId === undefined || createdAt === undefined || suspectReason === undefined || typeof raw.shop_name !== 'string' || !whole(raw.item_version)) {
    return undefined;
  }
  const wanted = str(raw.proposed_category_name);
  const categoryNote = wanted === undefined || raw.proposed_category_id === raw.category_id ? null : `Quán đề xuất nhóm “${wanted}” nhưng nhóm này không áp dụng được; khi duyệt giữ “${proposed.categoryName}”.`;
  return { itemId, shopName: raw.shop_name, version: raw.item_version, suspectReason, createdAt, proposed, categoryNote, live };
}

export function parsePending(data: Record<string, unknown>): { items: PendingDish[]; total: number } | undefined {
  if (!Array.isArray(data.items) || !whole(data.total)) {
    return undefined;
  }
  const items = data.items.map(parseDish);
  return items.every((item): item is PendingDish => item !== undefined) ? { items, total: data.total } : undefined;
}

function parseTerm(value: unknown): Term | undefined {
  const raw = record(value);
  const id = str(raw?.term_id);
  const term = str(raw?.term);
  return raw === undefined || id === undefined || term === undefined || (raw.kind !== 'BANNED' && raw.kind !== 'WATCH') ? undefined : { id, kind: raw.kind, term };
}

export function parseTerms(data: Record<string, unknown>): { terms: Term[] } | undefined {
  if (!Array.isArray(data.terms)) {
    return undefined;
  }
  const terms = data.terms.map(parseTerm);
  return terms.every((term): term is Term => term !== undefined) ? { terms } : undefined;
}

const ROOT = '/admin/menu-moderation';

function requestOf(command: ModerationCommand): { path: string; body: Record<string, unknown> } {
  switch (command.name) {
    case 'approve':
      return { path: `${ROOT}/items/${encodeURIComponent(command.itemId)}/approve`, body: { expected_version: command.version } };
    case 'reject':
      return { path: `${ROOT}/items/${encodeURIComponent(command.itemId)}/reject`, body: { expected_version: command.version, reason: command.reason } };
    case 'add-term':
      return { path: `${ROOT}/terms`, body: { kind: command.kind, term: command.term } };
    case 'remove-term':
      return { path: `${ROOT}/terms/${encodeURIComponent(command.termId)}/remove`, body: {} };
  }
}

export class AdminModerationApi extends ApiClient {
  pending(page: number): Promise<ApiResult<{ items: PendingDish[]; total: number }>> {
    const offset = (Math.max(page, 1) - 1) * PENDING_PAGE_SIZE;
    return this.call({ method: 'GET', path: `${ROOT}/pending?limit=${String(PENDING_PAGE_SIZE)}&offset=${String(offset)}` }, parsePending);
  }

  terms(): Promise<ApiResult<{ terms: Term[] }>> {
    return this.call({ method: 'GET', path: `${ROOT}/terms` }, parseTerms);
  }

  command(csrf: string, command: ModerationCommand): Promise<ApiResult<Record<string, unknown>>> {
    const { path, body } = requestOf(command);
    return this.call({ method: 'POST', path, body, csrf, idempotencyKey: command.key }, (data) => data);
  }
}

export function createModerationSource(api: AdminModerationApi, session?: CsrfPort): ModerationSource {
  return {
    async pending(page) {
      const result = await api.pending(page);
      return result.kind === 'ok' ? { kind: 'ready', ...result.data } : failureOf(result);
    },
    async terms() {
      const result = await api.terms();
      return result.kind === 'ok' ? { kind: 'ready', ...result.data } : failureOf(result);
    },
    async command(command): Promise<ModerationResult> {
      if (session === undefined) {
        return { kind: 'not-wired' };
      }
      const csrf = session.csrf();
      if (csrf === undefined) {
        return { kind: 'session-expired' };
      }
      const result = await api.command(csrf, command);
      if (command.name === 'add-term' && result.kind === 'ok' && result.data.created === false) {
        return { kind: 'duplicate' };
      }
      return commandResultOf(result, session);
    },
  };
}
