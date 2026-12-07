import { NotificationApp, NotificationKind, PUSH_TTL_MS } from './notification-constants';

export const REVIEW_CREATE_ACTIONS: ReadonlySet<string> = new Set(['review.shop.create.v1', 'review.shipper.customer.create.v1', 'review.shipper.shop.create.v1']);

export interface ReviewChangePayload {
  readonly reviewId: string;
  readonly action: string;
  readonly kind: string;
  readonly shopId: string | null;
  readonly driverId: string | null;
  readonly stars: number;
}

export type ReviewAudience = 'SHOP' | 'DRIVER';

export interface ReviewDraft {
  readonly audience: ReviewAudience;
  readonly app: NotificationApp;
  readonly kind: NotificationKind;
  readonly title: string;
  readonly body: string;
  readonly dedupeKey: string;
  readonly pushTtlMs: number;
}

export function composeReviewChange(p: ReviewChangePayload): ReviewDraft[] {
  if (!REVIEW_CREATE_ACTIONS.has(p.action) || !Number.isInteger(p.stars) || p.stars < 1 || p.stars > 5) {
    return [];
  }
  const draft = (audience: ReviewAudience): ReviewDraft => ({
    audience,
    app: audience === 'SHOP' ? 'FOOD' : 'SHIP',
    kind: 'REVIEW_REMINDER',
    title: 'Có đánh giá mới',
    body: `Bạn vừa nhận được một đánh giá ${String(p.stars)} sao. Mở ứng dụng để xem.`,
    dedupeKey: `review:${p.reviewId}`,
    pushTtlMs: PUSH_TTL_MS.result,
  });
  switch (p.kind) {
    case 'SHOP_BY_CUSTOMER':
      return p.shopId === null ? [] : [draft('SHOP')];
    case 'SHIPPER_BY_CUSTOMER':
    case 'SHIPPER_BY_SHOP':
      return p.driverId === null ? [] : [draft('DRIVER')];
    default:
      return [];
  }
}
