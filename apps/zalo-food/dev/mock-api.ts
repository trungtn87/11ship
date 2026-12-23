import type { Plugin } from 'vite';

const AREA = { service_area_id: '00000000-0000-4000-8000-000000000001', name: 'Khu thử nghiệm' };
const CATEGORIES = [
  { category_id: '00000000-0000-4000-8000-0000000000c1', name: 'Món nước' },
  { category_id: '00000000-0000-4000-8000-0000000000c2', name: 'Món khô' },
];
const SHOPS = [1, 2, 3].map((n) => ({
  shop_id: `00000000-0000-4000-8000-00000000010${n}`,
  name: `Quán thử ${n}`,
  address_text: `${n} Đường thử, khu thử nghiệm`,
  pickup_lat: 22.67,
  pickup_lng: 106.26,
  rating: { count: 10 * n, average: 4.5 },
  availability: n === 3 ? { online: false, reason: 'OUTSIDE_BUSINESS_HOURS' } : { online: true, reason: 'ONLINE' },
}));
const ITEMS = [
  { item_id: '00000000-0000-4000-8000-000000000201', name: 'Món thử A', description: 'Mô tả món thử A', price_vnd: 45000, sold_count: 12, image_id: null },
  { item_id: '00000000-0000-4000-8000-000000000202', name: 'Món thử B', description: null, price_vnd: 60000, sold_count: 5, image_id: null },
];
const dishOf = (shop: (typeof SHOPS)[number], item: (typeof ITEMS)[number]) => ({ ...item, shop });

function answer(path: string, query: URLSearchParams): unknown {
  const term = (query.get('q') ?? '').toLowerCase();
  if (path === '/v1/service-areas') return [AREA];
  if (path === '/v1/service-areas/resolve') return Number(query.get('latitude')) > 22.5 ? AREA : null;
  if (path === '/v1/menu-categories') return CATEGORIES;
  if (path === '/v1/discovery/shops') return { shops: SHOPS.filter((s) => s.name.toLowerCase().includes(term)), next_refresh_ms: 60000, has_more: false };
  if (path === '/v1/discovery/dishes') return { dishes: SHOPS.slice(0, 2).flatMap((s) => ITEMS.map((i) => dishOf(s, i))).filter((d) => d.name.toLowerCase().includes(term)), next_refresh_ms: 60000, has_more: false };
  if (path === '/v1/discovery/rankings') return { enabled: true, dishes: ITEMS.map((i) => ({ ...dishOf(SHOPS[0], i), sold_today: i.sold_count })), next_refresh_ms: 60000 };
  const shop = SHOPS.find((s) => path === `/v1/shops/${s.shop_id}`);
  if (shop === undefined) return undefined;
  return { ...shop, categories: CATEGORIES.map((c) => ({ ...c, items: ITEMS })) };
}

export function mockApi(): Plugin {
  return {
    name: 'zalo-food-mock-api',
    configureServer(server) {
      server.middlewares.use('/v1', (request, response) => {
        const url = new URL(request.url ?? '/', 'http://local');
        const data = request.method === 'GET' ? answer(`/v1${url.pathname}`, url.searchParams) : undefined;
        response.statusCode = data === undefined ? 404 : 200;
        response.setHeader('content-type', 'application/json');
        response.end(JSON.stringify(data === undefined ? { error: 'NOT_FOUND' } : { data }));
      });
    },
  };
}
