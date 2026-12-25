export interface CartLine {
  readonly itemId: string;
  readonly name: string;
  readonly priceVnd: number;
  readonly quantity: number;
}

export interface Cart {
  readonly shopId: string;
  readonly shopName: string;
  readonly lines: readonly CartLine[];
}

export const CART_KEY = 'zalo-food-cart-v1';
export const MAX_LINE_QUANTITY = 20;
export const MAX_LINES = 30;

export interface Store {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

function isLine(value: unknown): value is CartLine {
  if (typeof value !== 'object' || value === null) {
    return false;
  }
  const line = value as Record<string, unknown>;
  return (
    typeof line.itemId === 'string' &&
    typeof line.name === 'string' &&
    Number.isSafeInteger(line.priceVnd) &&
    (line.priceVnd as number) >= 0 &&
    Number.isSafeInteger(line.quantity) &&
    (line.quantity as number) >= 1 &&
    (line.quantity as number) <= MAX_LINE_QUANTITY
  );
}

export function loadCart(store: Store): Cart | undefined {
  try {
    const raw = store.getItem(CART_KEY);
    if (raw === null) {
      return undefined;
    }
    const value: unknown = JSON.parse(raw);
    if (typeof value !== 'object' || value === null) {
      return undefined;
    }
    const cart = value as Record<string, unknown>;
    if (typeof cart.shopId !== 'string' || typeof cart.shopName !== 'string' || !Array.isArray(cart.lines)) {
      return undefined;
    }
    const lines = cart.lines.filter(isLine).slice(0, MAX_LINES);
    return lines.length === 0 ? undefined : { shopId: cart.shopId, shopName: cart.shopName, lines };
  } catch {
    return undefined;
  }
}

function persist(store: Store, cart: Cart | undefined): Cart | undefined {
  try {
    if (cart === undefined || cart.lines.length === 0) {
      store.removeItem(CART_KEY);
      return undefined;
    }
    store.setItem(CART_KEY, JSON.stringify(cart));
  } catch {
    return cart;
  }
  return cart;
}

export type AddOutcome = { readonly kind: 'ok'; readonly cart: Cart } | { readonly kind: 'other-shop' } | { readonly kind: 'limit' };

export function addItem(store: Store, shop: { readonly shopId: string; readonly shopName: string }, line: Omit<CartLine, 'quantity'>): AddOutcome {
  const current = loadCart(store);
  if (current !== undefined && current.shopId !== shop.shopId) {
    return { kind: 'other-shop' };
  }
  const lines = [...(current?.lines ?? [])];
  const index = lines.findIndex((entry) => entry.itemId === line.itemId);
  if (index >= 0) {
    if (lines[index].quantity >= MAX_LINE_QUANTITY) {
      return { kind: 'limit' };
    }
    lines[index] = { ...lines[index], quantity: lines[index].quantity + 1 };
  } else {
    if (lines.length >= MAX_LINES) {
      return { kind: 'limit' };
    }
    lines.push({ ...line, quantity: 1 });
  }
  const next: Cart = { shopId: shop.shopId, shopName: shop.shopName, lines };
  persist(store, next);
  return { kind: 'ok', cart: next };
}

export function changeQuantity(store: Store, itemId: string, delta: number): Cart | undefined {
  const current = loadCart(store);
  if (current === undefined) {
    return undefined;
  }
  const lines = current.lines
    .map((line) => (line.itemId === itemId ? { ...line, quantity: Math.min(MAX_LINE_QUANTITY, line.quantity + delta) } : line))
    .filter((line) => line.quantity > 0);
  return persist(store, { ...current, lines });
}

export function clearCart(store: Store): void {
  persist(store, undefined);
}

export function itemCount(cart: Cart | undefined): number {
  return cart === undefined ? 0 : cart.lines.reduce((sum, line) => sum + line.quantity, 0);
}

export function subtotalVnd(cart: Cart | undefined): number {
  return cart === undefined ? 0 : cart.lines.reduce((sum, line) => sum + line.priceVnd * line.quantity, 0);
}

export function formatVnd(value: number): string {
  return `${value.toLocaleString('vi-VN')}đ`;
}
