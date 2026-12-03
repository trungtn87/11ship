import { errorCodeOf, isUuid } from '../../client-shared/src/auth/contract.js';
import { SessionStore } from '../../client-shared/src/auth/session.js';
import { createTransport } from '../../client-shared/src/auth/transport.js';
import { IMAGE_HINT, imageBody } from './image.js';

export interface ItemFields {
  name: string;
  price_vnd: number;
  category_id: string;
  image_id: string | null;
  description?: string | null;
}
export interface Dish extends ItemFields {
  item_id: string;
  version: number;
  status: 'VISIBLE' | 'HIDDEN';
}
export interface Category { category_id: string; name: string }
const root = '/v1/shop/me/menu';
const invalid = 'Máy chủ trả về dữ liệu chưa hợp lệ. Vui lòng thử lại.';
const expired = 'Phiên đã hết hạn. Vui lòng đăng nhập lại.';
const errors: Record<string, string> = {
  VERSION_CONFLICT: 'Món vừa được cập nhật. Hãy tải lại menu trước khi sửa.',
  MENU_ITEM_NOT_FOUND: 'Món này đã bị xóa. Hãy tải lại menu.',
  MENU_CATEGORY_NOT_AVAILABLE: 'Danh mục đã ngừng sử dụng. Hãy tải lại menu và chọn danh mục khác.',
  MENU_LIMIT_REACHED: 'Quán đã đạt giới hạn món hoặc ảnh.',
  MENU_VISIBLE_LIMIT_REACHED: 'Quán đã đạt giới hạn món đang hiện.',
  INVALID_MENU_IMAGE: IMAGE_HINT,
  SHOP_DISABLED: 'Quán đang bị khóa.',
  SHOP_PROFILE_INCOMPLETE: 'Hãy hoàn tất hồ sơ quán trước khi quản lý menu.',
  IDEMPOTENCY_REPLAY_EXPIRED: 'Hãy tải lại menu để kiểm tra kết quả yêu cầu trước.',
};
function record(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}
function category(value: unknown): value is Category {
  return record(value) && isUuid(value.category_id) && typeof value.name === 'string';
}
function dish(value: unknown): value is Dish {
  return category(value) && 'item_id' in value && isUuid(value.item_id) &&
    'version' in value && typeof value.version === 'number' && Number.isSafeInteger(value.version) && value.version > 0 &&
    'price_vnd' in value && Number.isSafeInteger(value.price_vnd) &&
    'image_id' in value && (value.image_id === null || isUuid(value.image_id)) &&
    'status' in value && (value.status === 'VISIBLE' || value.status === 'HIDDEN');
}

export function createMenuApi(origin: string, session: SessionStore, fetcher: typeof fetch, resolveImage = (id: string) => origin + '/v1/menu-images/' + encodeURIComponent(id)) {
  // A full owner menu can exceed the small response bound used for authentication.
  const transport = createTransport({ fetch: fetcher, baseUrl: origin, maxResponseChars: 16 * 1024 * 1024 });
  const intents = new Map<string, { body: string; key: string }>();
  let generation = session.ticket().generation;
  session.subscribe(() => {
    const current = session.ticket().generation;
    if (generation !== current) {
      intents.clear();
      generation = current;
    }
  });
  async function request(path: string, method: 'GET' | 'PUT' | 'POST', payload?: unknown): Promise<unknown> {
    const bearer = session.bearer();
    if (!bearer) throw new Error(expired);
    const ticket = session.ticket();
    const body = JSON.stringify(payload);
    const intentId = method + ' ' + path;
    let intent = intents.get(intentId);
    if (body !== undefined && intent?.body !== body) {
      intent = { body, key: crypto.randomUUID() };
      intents.set(intentId, intent);
    }
    const controller = new AbortController();
    const untrack = session.track(controller);
    try {
      const result = await transport.send({ path, method, body, bearer: path === '/v1/menu-categories' ? undefined : bearer,
        idempotencyKey: intent?.key, signal: controller.signal });
      if (!session.isCurrent(ticket)) throw new Error(expired);
      if (result.kind !== 'response') throw new Error('Chưa nhận được phản hồi. Vui lòng thử lại.');
      const code = errorCodeOf(result.body) ?? '';
      if (result.status >= 500 || code === 'IDEMPOTENCY_BUSY') throw new Error('Chưa xác định được kết quả. Vui lòng thử lại.');
      if (result.status === 401) {
        session.clear();
        throw new Error(expired);
      }
      if (result.status < 200 || result.status >= 300) {
        intents.delete(intentId);
        throw new Error((Object.hasOwn(errors, code) ? errors[code] : undefined) ?? (result.status === 403 ? 'Tài khoản chưa có quyền quản lý menu.' : 'Yêu cầu chưa thực hiện được. Vui lòng kiểm tra lại.'));
      }
      if (!record(result.body) || !Object.hasOwn(result.body, 'data')) throw new Error(invalid);
      intents.delete(intentId);
      return result.body.data;
    } finally {
      untrack();
    }
  }
  return {
    async list(): Promise<Dish[]> {
      const data = await request(root, 'GET');
      if (!record(data) || !Array.isArray(data.items) || !data.items.every(dish)) throw new Error(invalid);
      return data.items;
    },
    async categories(): Promise<Category[]> {
      const data = await request('/v1/menu-categories', 'GET');
      if (!Array.isArray(data) || !data.every(category)) throw new Error(invalid);
      return data;
    },
    imageUrl: resolveImage,
    async upload(file: Blob): Promise<string> {
      const data = await request(root + '/images', 'POST', await imageBody(file));
      if (!record(data) || !isUuid(data.image_id)) throw new Error(invalid);
      return data.image_id;
    },
    save(fields: ItemFields, item?: Dish) {
      return item
        ? request(root + '/items/' + item.item_id, 'PUT', { ...fields, expected_version: item.version })
        : request(root + '/items', 'POST', fields);
    },
    change(item: Dish, action: 'show' | 'hide' | 'delete') {
      return request(root + '/items/' + item.item_id + '/' + action, 'POST', { expected_version: item.version });
    },
  };
}
export type MenuApi = ReturnType<typeof createMenuApi>;
