
export const CHAT_MAX_BODY = 500;
export const CHAT_PAGE_DEFAULT = 30;
export const CHAT_PAGE_MAX = 100;
export const CHAT_RATE_MAX = 12;
export const CHAT_RATE_WINDOW_MS = 60_000;
export const CHAT_EVENT_LIMIT = 300;

export const CHAT_ROOM_ORDER = 'ORDER';
export const CHAT_ROOM_DIRECT = 'DIRECT';
export type ChatRoomType = typeof CHAT_ROOM_ORDER | typeof CHAT_ROOM_DIRECT;
export type ChatRole = 'CUSTOMER' | 'SHOP' | 'SHIPPER' | 'ADMIN' | 'SYSTEM';

export const OUTBOX_ORDER_CHAT_MESSAGE = 'order.chat_message.v1';
export const ORDER_CHAT_EVENT_SCHEMA = 1;
export const ORDER_CHAT_RESOURCE = 'order_chat';
export const ORDER_CHAT_SCOPE_TYPE = 'user';
