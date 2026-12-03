import { AUTH_PATHS } from '../../../client-shared/src/auth/contract.js';
import type { Dish } from '../menu-api.js';

const id = (n: number) => '10000000-0000-4000-8000-' + String(n).padStart(12, '0');
const area = { service_area_id: id(1), name: 'Thành phố Cao Bằng' };
const category = { category_id: id(2), name: 'Cơm' };

export function previewFetch() {
  const accounts = new Map<string, { full_name: string; driver: boolean }>();
  let role = 'CUSTOMER';
  let phone = '';
  let shop: Record<string, unknown> | null = null;
  let items: Dish[] = [];
  const images = new Map<string, string>();
  const data = (body: unknown, status = 200) => Response.json({ data: body }, { status });
  const fail = (code: string, status: number) => Response.json({ error: { code } }, { status });
  const identity = () => {
    const account = accounts.get(phone);
    const completed = shop?.status === 'ACTIVE';
    return {
      user_id: id(3), phone_normalized: '+84' + phone.slice(-9),
      available_roles: account?.driver ? ['CUSTOMER', 'DRIVER'] : completed ? ['CUSTOMER', 'SHOP_OWNER'] : ['CUSTOMER'],
      active_role: role, profile: { full_name: account?.full_name ?? null, version: 1 },
      capabilities: { customer_access: true, shop_profile_read: shop !== null, shop_manage: completed, driver_profile_read: account?.driver === true },
      onboarding: { shop: completed ? 'COMPLETED' : shop ? 'INCOMPLETE' : 'NOT_STARTED', driver: account?.driver ? 'PENDING_APPROVAL' : 'NOT_STARTED' },
      onboarding_required: false, role_selection_required: false, phone_verification_status: 'VERIFIED',
      session: { expires_at: new Date(Date.now() + 3_600_000).toISOString() },
    };
  };
  const fetcher: typeof fetch = async (input, init) => {
    const path = new URL(String(input)).pathname;
    const method = init?.method;
    const body = typeof init?.body === 'string' ? JSON.parse(init.body) : {};
    if (path === AUTH_PATHS.config) return data({ registration_verification: 'REQUIRED' });
    if (path === AUTH_PATHS.requestOtp) return data({ verification_id: id(4), expires_in_seconds: 300, resend_after_seconds: 30, delivery_status: 'PENDING_DELIVERY' }, 201);
    if (path === AUTH_PATHS.verifyOtp(id(4))) {
      return body.otp === '123456' ? data({ verification_token: id(5), purpose: 'REGISTER', expires_in_seconds: 300 }) : fail('OTP_INVALID', 400);
    }
    if (path === AUTH_PATHS.register || path === AUTH_PATHS.login) {
      phone = body.phone.slice(-9);
      if (path === AUTH_PATHS.register) accounts.set(phone, { full_name: body.full_name, driver: body.device.app === 'SHIP' });
      if (!accounts.has(phone)) return fail('INVALID_CREDENTIALS', 401);
      role = body.device.app === 'SHIP' && accounts.get(phone)?.driver ? 'DRIVER' : 'CUSTOMER';
      return data({ ...identity(), access_token: 'early-preview-session' }, path === AUTH_PATHS.register ? 201 : 200);
    }
    if (path === AUTH_PATHS.me) return data(identity());
    if (path === AUTH_PATHS.logout) return new Response(null, { status: 204 });
    if (path === AUTH_PATHS.context) {
      role = body.context;
      return data(identity());
    }
    if (path === AUTH_PATHS.shopServiceAreas) return data([area]);
    if (path === AUTH_PATHS.shopProfile && method === 'GET') return data(shop);
    if (path === AUTH_PATHS.shopProfile && method === 'PUT') {
      const { name, contact_phone, address_text, pickup_lat, pickup_lng, service_area_id, zalo, facebook } = body;
      const version = Number(shop?.version ?? 0) + 1;
      shop = {
        shop_id: id(6), name, contact_phone: '+84' + contact_phone.slice(-9), address_text, pickup_lat, pickup_lng,
        service_area_id, zalo, facebook, version, status: 'INCOMPLETE', accepting_orders: false,
      };
      return data({ shop_id: id(6), status: shop.status, version, role_granted: false });
    }
    if (path === AUTH_PATHS.shopComplete && shop) {
      shop = { ...shop, status: 'ACTIVE', version: Number(shop.version) + 1 };
      return data({ shop_id: id(6), status: shop.status, version: shop.version, role_granted: true, accepting_orders: false });
    }
    if (path === '/v1/menu-categories') return data([category]);
    if (path === '/v1/shop/me/menu') return data({ items });
    if (path === '/v1/shop/me/menu/images') {
      const imageId = crypto.randomUUID();
      images.set(imageId, 'data:' + body.content_type + ';base64,' + body.data_base64);
      return data({ image_id: imageId }, 201);
    }
    if (path === '/v1/shop/me/menu/items') {
      const item: Dish = { ...body, item_id: crypto.randomUUID(), status: 'VISIBLE', version: 1 };
      items = [...items, item];
      return data({ item }, 201);
    }
    const [, itemId, action] = /\/items\/([^/]+)(?:\/(hide|show|delete))?$/.exec(path) ?? [];
    const item = items.find(dish => dish.item_id === itemId);
    if (item) {
      if (action === 'delete') {
        items = items.filter(dish => dish !== item);
      } else if (action) {
        item.status = action === 'hide' ? 'HIDDEN' : 'VISIBLE';
      } else {
        const { name, category_id, price_vnd, image_id } = body;
        Object.assign(item, { name, category_id, price_vnd, image_id });
      }
      item.version++;
      return data({ item });
    }
    return fail('BAD_REQUEST', 400);
  };
  return { fetcher, imageUrl: (id: string) => images.get(id) ?? '' };
}
