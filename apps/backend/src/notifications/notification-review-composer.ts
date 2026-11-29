import { NotificationApp, NotificationKind, PUSH_TTL_MS } from './notification-constants';

// M11 -> M08. Pure: a rating change becomes zero or more notification drafts. Only a NEW rating is told (the three create operations): a moderation
// (hide / restore) and a shop's reply tell nobody. The text carries the star count only: never the comment, the reviewer's name or a code of the person.
// The rater is never told about their own rating: a shop's rating of a Shipper is not told to the shop, and a customer's rating is not told to the customer.

/** The operations that create a rating (review-service: #insert). Anything else on `review.changed.v1` is not a new rating. */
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
  /** An existing M11 kind: the vocabulary has no rating-received kind and a new one needs a migration, which is not part of this change. */
  readonly kind: NotificationKind;
  readonly title: string;
  readonly body: string;
  /** One rating is one notice per recipient. */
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
    // A customer rated the shop: the shop's owner is told.
    case 'SHOP_BY_CUSTOMER':
      return p.shopId === null ? [] : [draft('SHOP')];
    // A customer or the shop rated the Shipper: the Shipper is told (the shop, when it is the rater, is not).
    case 'SHIPPER_BY_CUSTOMER':
    case 'SHIPPER_BY_SHOP':
      return p.driverId === null ? [] : [draft('DRIVER')];
    default:
      return [];
  }
}
