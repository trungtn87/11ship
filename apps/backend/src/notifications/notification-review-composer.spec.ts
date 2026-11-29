import { describe, expect, it } from '@jest/globals';
import { composeReviewChange, ReviewChangePayload } from './notification-review-composer';

// M11 -> M08: a new rating is told to the shop's owner (a customer rated the shop) or to the Shipper (rated by the customer or by the shop). Only the star
// count is written; hide, restore and a shop's reply tell nobody; the rater is never told about their own rating.
const REVIEW = '88888888-8888-4888-8888-888888888888';
const SHOP = '22222222-2222-4222-8222-222222222222';
const DRIVER = '33333333-3333-4333-8333-333333333333';
const create: ReviewChangePayload = { reviewId: REVIEW, action: 'review.shop.create.v1', kind: 'SHOP_BY_CUSTOMER', shopId: SHOP, driverId: null, stars: 4 };

describe('M11 review composer', () => {
  it('a customer rating of the shop tells the shop, once, with the star count only', () => {
    const drafts = composeReviewChange(create);
    expect(drafts).toMatchObject([{ audience: 'SHOP', app: 'FOOD', kind: 'REVIEW_REMINDER', title: 'Có đánh giá mới', body: 'Bạn vừa nhận được một đánh giá 4 sao. Mở ứng dụng để xem.', dedupeKey: `review:${REVIEW}` }]);
    expect(drafts).toHaveLength(1);
    expect(`${drafts[0]?.title} ${drafts[0]?.body}`).not.toMatch(/comment|nhận xét|reviewer/i);
  });

  it('a rating of the Shipper, by the customer or by the shop, tells the Shipper in 11Ship; the shop is not told when it is the rater', () => {
    const byCustomer = composeReviewChange({ ...create, action: 'review.shipper.customer.create.v1', kind: 'SHIPPER_BY_CUSTOMER', shopId: null, driverId: DRIVER, stars: 5 });
    expect(byCustomer).toMatchObject([{ audience: 'DRIVER', app: 'SHIP', dedupeKey: `review:${REVIEW}` }]);
    const byShop = composeReviewChange({ ...create, action: 'review.shipper.shop.create.v1', kind: 'SHIPPER_BY_SHOP', driverId: DRIVER, stars: 3 });
    expect(byShop.map((d) => d.audience)).toEqual(['DRIVER']);
  });

  it('a hide, a restore or a shop reply (any action but a creation) tells nobody', () => {
    expect(composeReviewChange({ ...create, action: 'admin.feedback.action.v1' })).toEqual([]);
    expect(composeReviewChange({ ...create, action: 'review.reply.save.v1' })).toEqual([]);
  });

  it('nothing is told when the recipient of the kind is missing or the star count is not a valid rating', () => {
    expect(composeReviewChange({ ...create, shopId: null })).toEqual([]);
    expect(composeReviewChange({ ...create, action: 'review.shipper.shop.create.v1', kind: 'SHIPPER_BY_SHOP', shopId: SHOP, driverId: null })).toEqual([]);
    expect(composeReviewChange({ ...create, stars: 0 })).toEqual([]);
    expect(composeReviewChange({ ...create, stars: 4.5 })).toEqual([]);
  });
});
