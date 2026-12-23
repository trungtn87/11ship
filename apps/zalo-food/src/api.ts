import { createTransport } from '../../client-shared/src/auth/transport.js';

declare const __API_BASE__: string;

export interface Area {
  readonly service_area_id: string;
  readonly name: string;
}

export interface Availability {
  readonly online: boolean;
  readonly reason: string;
}

export interface ShopSummary {
  readonly shop_id: string;
  readonly logo_url?: string;
  readonly name: string;
  readonly address_text: string;
  readonly rating: { readonly count: number; readonly average: number | null };
  readonly availability: Availability;
}

export interface Dish {
  readonly item_id: string;
  readonly name: string;
  readonly price_vnd: number;
  readonly image_id: string | null;
  readonly shop: ShopSummary;
}

export interface MenuItem {
  readonly item_id: string;
  readonly name: string;
  readonly description: string | null;
  readonly price_vnd: number;
  readonly image_id: string | null;
}

export interface ShopMenu {
  readonly shop_id: string;
  readonly name: string;
  readonly address_text: string;
  readonly availability: Availability;
  readonly categories: readonly { readonly category_id: string; readonly name: string; readonly items: readonly MenuItem[] }[];
}

export interface Page<T> {
  readonly items: readonly T[];
  readonly hasMore: boolean;
}

export type ApiFailure = 'network' | 'timeout' | 'not-found' | 'unavailable' | 'invalid';

export class ApiError extends Error {
  constructor(readonly failure: ApiFailure) {
    super(failure);
  }
}

export const PAGE_SIZE = 20;

const transport = createTransport({ fetch: (input, init) => globalThis.fetch(input, init), baseUrl: __API_BASE__ });

async function get(path: string): Promise<unknown> {
  const result = await transport.send({ method: 'GET', path });
  if (result.kind === 'timeout') {
    throw new ApiError('timeout');
  }
  if (result.kind !== 'response') {
    throw new ApiError('network');
  }
  if (result.status === 404) {
    throw new ApiError('not-found');
  }
  if (result.status === 409 || result.status >= 500) {
    throw new ApiError('unavailable');
  }
  const body = result.body as { data?: unknown } | undefined;
  if (result.status !== 200 || typeof body !== 'object' || body === null || typeof body.data !== 'object' || body.data === null) {
    throw new ApiError('invalid');
  }
  return body.data;
}

export async function listAreas(): Promise<readonly Area[]> {
  const data = await get('/v1/service-areas');
  if (!Array.isArray(data)) {
    throw new ApiError('invalid');
  }
  return data as Area[];
}

async function paged<T>(path: string, key: string, areaId: string, term: string, offset: number): Promise<Page<T>> {
  const query = new URLSearchParams({ area_id: areaId, limit: String(PAGE_SIZE), offset: String(offset) });
  if (term !== '') {
    query.set('q', term);
  }
  const data = (await get(`${path}?${query.toString()}`)) as Record<string, unknown>;
  const items = data[key];
  if (!Array.isArray(items)) {
    throw new ApiError('invalid');
  }
  return { items: items as T[], hasMore: data.has_more === true };
}

export const listShops = (areaId: string, term: string, offset: number): Promise<Page<ShopSummary>> => paged('/v1/discovery/shops', 'shops', areaId, term, offset);

export const listDishes = (areaId: string, term: string, offset: number): Promise<Page<Dish>> => paged('/v1/discovery/dishes', 'dishes', areaId, term, offset);

export async function readShop(shopId: string): Promise<ShopMenu> {
  return (await get(`/v1/shops/${encodeURIComponent(shopId)}`)) as ShopMenu;
}

export const imageUrl = (imageId: string): string => `${__API_BASE__}/v1/menu-images/${encodeURIComponent(imageId)}`;

export const assetUrl = (path: string): string => `${__API_BASE__}${path}`;
