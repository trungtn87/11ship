
import { Failure } from './accounts.js';

export const CHAT_BODY_MAX = 500;
export const CHAT_REASON_MIN = 3;
export const CHAT_REASON_MAX = 300;

export type ChatRoomKind = 'ORDER' | 'DIRECT';

export interface ChatRoomRef {
  readonly kind: ChatRoomKind;
  readonly id: string;
}

export type ChatSenderRole = 'CUSTOMER' | 'SHOP' | 'SHIPPER' | 'ADMIN' | 'SYSTEM';

export type ChatItem =
  | { readonly type: 'message'; readonly id: string; readonly at: string; readonly role: ChatSenderRole; readonly name: string; readonly mine: boolean; readonly body: string }
  | { readonly type: 'system'; readonly id: string; readonly at: string; readonly text: string };

export interface ChatRoomState {
  readonly open: boolean;
  readonly canSend: boolean;
  readonly retentionDays: number;
  readonly expiresAt: string | null;
  readonly expired: boolean;
}

export interface ChatPage {
  readonly room: ChatRoomState;
  readonly items: readonly ChatItem[];
  readonly hasMore: boolean;
  readonly nextBefore: string | null;
}

export interface HoldOverview {
  readonly open: boolean;
  readonly closedAt: string | null;
  readonly retentionDays: number;
  readonly expiresAt: string | null;
  readonly expired: boolean;
  readonly complaintHold: boolean;
  readonly manualHold: { readonly reason: string; readonly placedAt: string } | null;
  readonly canPlaceHold: boolean;
  readonly canReleaseHold: boolean;
}

export type ChatReadResult =
  | { readonly kind: 'ready'; readonly page: ChatPage }
  | { readonly kind: 'not-found' }
  | { readonly kind: 'not-wired'; readonly reason: string }
  | { readonly kind: 'failed'; readonly failure: Failure; readonly retryAfterSec?: number };

export type HoldReadResult =
  | { readonly kind: 'ready'; readonly overview: HoldOverview }
  | { readonly kind: 'not-found' }
  | { readonly kind: 'not-wired'; readonly reason: string }
  | { readonly kind: 'failed'; readonly failure: Failure; readonly retryAfterSec?: number };

export interface ChatSendRequest {
  readonly room: ChatRoomRef;
  readonly body: string;
  readonly key: string;
}

export type ChatSendResult =
  | { readonly kind: 'ok'; readonly item: ChatItem; readonly room: ChatRoomState; readonly replayed: boolean }
  | { readonly kind: 'closed' }
  | { readonly kind: 'expired' }
  | { readonly kind: 'not-found' }
  | { readonly kind: 'forbidden' }
  | { readonly kind: 'session-expired' }
  | { readonly kind: 'rate-limited'; readonly retryAfterSec?: number }
  | { readonly kind: 'refused'; readonly code: string }
  | { readonly kind: 'unknown' }
  | { readonly kind: 'not-wired' };

export type HoldAction = 'place' | 'release';

export interface HoldRequest {
  readonly room: ChatRoomRef;
  readonly action: HoldAction;
  readonly reason: string;
  readonly key: string;
}

export type HoldResult =
  | { readonly kind: 'ok' }
  | { readonly kind: 'conflict' }
  | { readonly kind: 'expired' }
  | { readonly kind: 'not-found' }
  | { readonly kind: 'forbidden' }
  | { readonly kind: 'session-expired' }
  | { readonly kind: 'rate-limited'; readonly retryAfterSec?: number }
  | { readonly kind: 'refused'; readonly code: string }
  | { readonly kind: 'unknown' }
  | { readonly kind: 'not-wired' };

export const CHAT_ROLE_LABEL: Record<ChatSenderRole, string> = {
  CUSTOMER: 'Khách',
  SHOP: 'Quán',
  SHIPPER: 'Shipper',
  ADMIN: 'Admin',
  SYSTEM: 'Hệ thống 11Ship',
};

export interface OrderChatSource {
  read(room: ChatRoomRef, before: string | null): Promise<ChatReadResult>;
  holdOverview(room: ChatRoomRef): Promise<HoldReadResult>;
  send(request: ChatSendRequest): Promise<ChatSendResult>;
  hold(request: HoldRequest): Promise<HoldResult>;
}

export const NOT_WIRED_CHAT_REASON = 'Trao đổi đơn hàng chưa được nối với máy chủ. Không có dữ liệu nào được hiển thị.';

export const NOT_WIRED_CHAT: OrderChatSource = {
  read: () => Promise.resolve({ kind: 'not-wired', reason: NOT_WIRED_CHAT_REASON }),
  holdOverview: () => Promise.resolve({ kind: 'not-wired', reason: NOT_WIRED_CHAT_REASON }),
  send: () => Promise.resolve({ kind: 'not-wired' }),
  hold: () => Promise.resolve({ kind: 'not-wired' }),
};
