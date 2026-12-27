import { describe, expect, it } from '@jest/globals';
import { versionScopeOf } from './notification-repository';
import { composeDeliveryChange, composeOrderChange, composeTopupCopy, DeliveryChangePayload, Draft, formatVnd, OrderChangePayload, reminderCopy, TOPUP_COPY } from './notification-composer';

const base: DeliveryChangePayload = { deliveryId: '11111111-1111-4111-8111-111111111111', code: 'DG-1024', shopId: '22222222-2222-4222-8222-222222222222', change: 'accepted', state: 'accepted', version: 3, assignmentId: null, driverId: '33333333-3333-4333-8333-333333333333' };
const notifies = (drafts: Draft[]) => drafts.flatMap((d) => (d.type === 'NOTIFY' ? [d.draft] : []));

describe('M08 composer', () => {
  it('maps each business change to the right audience and target, and nothing for internal steps', () => {
    expect(notifies(composeDeliveryChange(base))).toMatchObject([{ audience: 'SHOP', app: 'FOOD', kind: 'DELIVERY_ACCEPTED', targetType: 'DELIVERY', targetId: base.deliveryId }]);
    expect(notifies(composeDeliveryChange({ ...base, change: 'cancelled_by_shop', state: 'cancelled_by_merchant' }))).toMatchObject([{ audience: 'DRIVER', app: 'SHIP', kind: 'DELIVERY_CANCELLED' }]);
    expect(composeDeliveryChange({ ...base, change: 'cancelled_by_shop', driverId: null })).toEqual([]);
    expect(composeDeliveryChange({ ...base, change: 'destination_confirmed' })).toEqual([]);
    expect(composeDeliveryChange({ ...base, change: 'fee_agreed' })).toEqual([]);
  });

  it('#506 item 7: customer cancellation notifies only the shipper on the assignment', () => {
    const cancelled: DeliveryChangePayload = { ...base, shopId: null, orderId: null, source: 'CUSTOMER', change: 'cancelled_by_customer', state: 'cancelled_by_merchant' };
    expect(notifies(composeDeliveryChange({ ...cancelled, assignmentId: '44444444-4444-4444-8444-444444444444' }))).toMatchObject([
      { audience: 'DRIVER', app: 'SHIP', kind: 'DELIVERY_CANCELLED', targetType: 'DELIVERY', targetId: base.deliveryId },
    ]);
    expect(composeDeliveryChange(cancelled)).toEqual([]);
  });

  it('the shop\'s notices of a delivery that belongs to an Order open the Order by its id; a direct delivery and the Shipper keep the delivery', () => {
    const orderId = '55555555-5555-4555-8555-555555555555';
    for (const change of ['accepted', 'picked_up', 'completed', 'failed', 'search_stopped', 'released_by_shipper', 'pickup_timeout_warning', 'fee_countered']) {
      const shop = notifies(composeDeliveryChange({ ...base, change, state: 'waiting_driver', orderId })).filter((d) => d.audience === 'SHOP');
      expect(shop.length).toBeGreaterThan(0);
      for (const d of shop) {
        expect(d).toMatchObject({ targetType: 'ORDER', targetId: orderId });
      }
    }
    expect(notifies(composeDeliveryChange({ ...base, change: 'accepted', orderId: null }))[0]).toMatchObject({ targetType: 'DELIVERY', targetId: base.deliveryId });
    const driver = notifies(composeDeliveryChange({ ...base, change: 'cancelled_by_system', state: 'cancelled_by_system', orderId }));
    expect(driver).toMatchObject([{ audience: 'DRIVER', targetType: 'DELIVERY', targetId: base.deliveryId }]);
  });

  it('a new search round opens on creation, recall and a give-back that returns to waiting_driver; never when the delivery is not searching', () => {
    expect(composeDeliveryChange({ ...base, change: 'created', state: 'waiting_driver', driverId: null })).toEqual([{ type: 'OFFER_ROUND', deliveryId: base.deliveryId, roundVersion: 3 }]);
    expect(composeDeliveryChange({ ...base, change: 'released_by_shipper', state: 'waiting_driver' }).filter((d) => d.type === 'OFFER_ROUND')).toHaveLength(1);
    expect(composeDeliveryChange({ ...base, change: 'released_by_shipper', state: 'search_stopped' }).filter((d) => d.type === 'OFFER_ROUND')).toHaveLength(0);
  });

  it('reminders are only queued (their timers are M07\'s): a search reminder for the shop, a pickup reminder for the holder', () => {
    expect(composeDeliveryChange({ ...base, change: 'search_reminder_5', state: 'waiting_driver', driverId: null })).toEqual([{ type: 'REMINDER', reminder: 'SEARCH_5', deliveryId: base.deliveryId, assignmentId: null }]);
    expect(composeDeliveryChange({ ...base, change: 'pickup_reminder', assignmentId: '44444444-4444-4444-8444-444444444444' })).toEqual([{ type: 'REMINDER', reminder: 'PICKUP', deliveryId: base.deliveryId, assignmentId: '44444444-4444-4444-8444-444444444444' }]);
  });

  it('lock-screen wording never carries a phone, an address, an OTP or bank data', () => {
    const all: string[] = [];
    for (const change of ['accepted', 'released_by_shipper', 'released_by_admin', 'picked_up', 'completed', 'failed', 'cancelled_by_shop', 'search_stopped', 'fee_countered', 'fee_counter_accepted', 'goods_returned']) {
      for (const d of notifies(composeDeliveryChange({ ...base, change, state: 'waiting_driver' }))) {
        all.push(d.title, d.body);
      }
    }
    for (const copy of [reminderCopy('PICKUP', 1, ['DG-1']), reminderCopy('PICKUP', 2, []), reminderCopy('SEARCH_5', 1, ['DG-1']), reminderCopy('SEARCH_15', 3, [])]) {
      all.push(copy.title, copy.body);
    }
    expect(all.length).toBeGreaterThan(10);
    for (const text of all) {
      expect(text).not.toMatch(/\d{9,}|OTP|mật khẩu|ngân hàng|địa chỉ|\+84|PLATFORM|EXTERNAL/i);
    }
  });

  it('groups: "Bạn còn 2 đơn chưa lấy hàng"', () => {
    expect(reminderCopy('PICKUP', 2, ['A', 'B']).title).toBe('Bạn còn 2 đơn chưa lấy hàng');
    expect(reminderCopy('PICKUP', 1, ['A']).title).toBe('Bạn còn đơn chưa lấy hàng');
  });

  it('a refused or unanswered fee proposal of the Shipper who held the delivery tells the Shipper their turn ended, the payer side what happens next, and offers it to others only while it is searched again', () => {
    const orderId = '55555555-5555-4555-8555-555555555555';
    for (const change of ['fee_counter_rejected_released', 'fee_answer_expired_released']) {
      const waiting = composeDeliveryChange({ ...base, change, state: 'waiting_driver', orderId, source: 'ORDER', feePayer: 'CUSTOMER' });
      expect(notifies(waiting).map((d) => d.audience).sort()).toEqual(['CUSTOMER', 'DRIVER_OF_AGREEMENT', 'SHOP']);
      expect(waiting.some((d) => d.type === 'OFFER_ROUND')).toBe(true);
      expect(notifies(waiting).find((d) => d.audience === 'DRIVER_OF_AGREEMENT')?.body).toContain('lượt nhận đơn đã kết thúc');
      expect(notifies(waiting).find((d) => d.audience === 'CUSTOMER')?.body).toContain('không bị hủy');
      const stopped = composeDeliveryChange({ ...base, change, state: 'search_stopped', orderId, source: 'ORDER', feePayer: 'CUSTOMER' });
      expect(stopped.some((d) => d.type === 'OFFER_ROUND')).toBe(false);
      expect(notifies(stopped).some((d) => d.audience === 'SHOP' && d.kind === 'SEARCH_STOPPED')).toBe(true);
    }
    expect(notifies(composeDeliveryChange({ ...base, change: 'fee_counter_rejected_released', state: 'waiting_driver', source: 'DIRECT', feePayer: 'SHOP' })).map((d) => d.audience)).toEqual(['DRIVER_OF_AGREEMENT']);
    expect(notifies(composeDeliveryChange({ ...base, change: 'fee_answer_expired_released', state: 'waiting_driver', source: 'DIRECT', feePayer: 'SHOP' })).map((d) => d.audience)).toEqual(['DRIVER_OF_AGREEMENT', 'SHOP']);
    const approved = notifies(composeDeliveryChange({ ...base, change: 'fee_counter_accepted', state: 'accepted' })).find((d) => d.audience === 'DRIVER_OF_AGREEMENT');
    expect(approved?.body).toContain('đến lấy hàng');
  });
});

describe('M08 composer — customer cancels an order the shop never sent a shipper for', () => {
  const order: OrderChangePayload = { orderId: '44444444-4444-4444-8444-444444444444', code: 'DH-77', shopId: '22222222-2222-4222-8222-222222222222', customerUserId: '55555555-5555-4555-8555-555555555555', change: 'cancelled_by_customer', status: 'CANCELLED_BY_CUSTOMER', version: 5 };
  it('does not say the order was cancelled before confirmation', () => {
    const before = notifies(composeOrderChange(order));
    const late = notifies(composeOrderChange({ ...order, unshipped: true }));
    expect(before[0]?.body).toContain('trước khi bạn xác nhận');
    expect(late).toMatchObject([{ audience: 'SHOP', kind: 'ORDER_CANCELLED_BY_CUSTOMER', targetType: 'ORDER', targetId: order.orderId }]);
    expect(late[0]?.body).toContain('chưa được gọi shipper quá 40 phút');
    expect(late[0]?.body).not.toContain('trước khi bạn xác nhận');
    expect(late[0]?.dedupeKey).toBe(before[0]?.dedupeKey);
  });
});

describe('M08 composer — order confirmed with an updated dish money (issue #260)', () => {
  const order: OrderChangePayload = { orderId: '44444444-4444-4444-8444-444444444444', code: 'DH-77', shopId: '22222222-2222-4222-8222-222222222222', customerUserId: '55555555-5555-4555-8555-555555555555', change: 'confirmed', status: 'PREPARING', version: 4 };
  it('tells the customer the value was updated only when the shop changed it, never with an amount, and opens the same order either way', () => {
    const plain = notifies(composeOrderChange(order));
    const updated = notifies(composeOrderChange({ ...order, priceChanged: true }));
    expect(plain).toMatchObject([{ audience: 'CUSTOMER', kind: 'ORDER_CONFIRMED', title: 'Quán đã xác nhận đơn', targetType: 'ORDER', targetId: order.orderId }]);
    expect(updated).toMatchObject([{ audience: 'CUSTOMER', kind: 'ORDER_CONFIRMED', title: 'Quán đã xác nhận đơn với giá trị cập nhật', targetType: 'ORDER', targetId: order.orderId }]);
    expect(`${updated[0]?.title} ${updated[0]?.body}`).not.toMatch(/d{3,}/);
    expect(updated[0]?.dedupeKey).toBe(plain[0]?.dedupeKey);
  });
});

describe('M08 composer — timeout cancellation of a call without an Order (issue #414)', () => {
  const cancelled: DeliveryChangePayload = { ...base, change: 'cancelled_by_system', state: 'cancelled_by_system', orderId: null, feePayer: 'CUSTOMER', source: 'DIRECT' };

  it('a DIRECT call: the shop that placed it is told, and the Shipper of the call too', () => {
    const drafts = notifies(composeDeliveryChange(cancelled));
    expect(drafts.map((d) => [d.audience, d.app, d.kind])).toEqual([
      ['DRIVER', 'SHIP', 'DELIVERY_CANCELLED'],
      ['SHOP', 'FOOD', 'DELIVERY_CANCELLED'],
    ]);
    expect(drafts.every((d) => d.targetType === 'DELIVERY' && d.targetId === cancelled.deliveryId)).toBe(true);
  });

  it('a DIRECT call without a Shipper (searching ran out): the shop is told, nobody else', () => {
    const drafts = notifies(composeDeliveryChange({ ...cancelled, driverId: null, assignmentId: null, state: 'cancelled_by_system' }));
    expect(drafts.map((d) => [d.audience, d.kind])).toEqual([['SHOP', 'DELIVERY_CANCELLED']]);
  });

  it('a CUSTOMER courier call (no shop, no Order): the requester is told, and the Shipper if any; the shop audience never appears', () => {
    const customer: DeliveryChangePayload = { ...cancelled, shopId: null, source: 'CUSTOMER' };
    expect(notifies(composeDeliveryChange(customer)).map((d) => [d.audience, d.app, d.kind])).toEqual([
      ['DRIVER', 'SHIP', 'DELIVERY_CANCELLED'],
      ['CUSTOMER', 'FOOD', 'DELIVERY_CANCELLED'],
    ]);
    expect(notifies(composeDeliveryChange({ ...customer, driverId: null, assignmentId: null })).map((d) => d.audience)).toEqual(['CUSTOMER']);
  });

  it('an ORDER delivery keeps its own notices: the Shipper only here (the shop and the customer are told by the Order\'s timeout)', () => {
    const order = { ...cancelled, orderId: '44444444-4444-4444-8444-444444444444', source: 'ORDER' as const };
    expect(notifies(composeDeliveryChange(order)).map((d) => d.audience)).toEqual(['DRIVER']);
  });

  it('a CUSTOMER call does not tell its requester about a cancellation that was not the system timeout', () => {
    const customer = { ...base, shopId: null, source: 'CUSTOMER' as const, orderId: null, change: 'cancelled_by_shop', state: 'cancelled_by_merchant' };
    expect(notifies(composeDeliveryChange(customer)).map((d) => d.audience)).toEqual(['DRIVER']);
  });

  it('the requester\'s notice is one per delivery and version, so a repeated event adds no second card', () => {
    const [first] = notifies(composeDeliveryChange({ ...cancelled, shopId: null, source: 'CUSTOMER' })).filter((d) => d.audience === 'CUSTOMER');
    const [again] = notifies(composeDeliveryChange({ ...cancelled, shopId: null, source: 'CUSTOMER' })).filter((d) => d.audience === 'CUSTOMER');
    expect(first?.dedupeKey).toBe(again?.dedupeKey);
    expect(first?.body).not.toMatch(/[0-9]{9,}|@|\+84/);
  });
});

describe('M08 composer — topup credit notification wording', () => {
  it('formats VND amounts deterministically and includes the credited amount when CONFIRMED', () => {
    expect(formatVnd(100000n)).toBe('100.000đ');
    expect(formatVnd(1500000n)).toBe('1.500.000đ');
    expect(composeTopupCopy('CONFIRMED', 100000n)).toEqual({
      kind: 'TOPUP_CONFIRMED',
      title: 'Nạp tiền thành công',
      body: 'Đã nạp 100.000đ vào phí dịch vụ',
    });
    expect(composeTopupCopy('CONFIRMED', null)).toEqual(TOPUP_COPY.CONFIRMED);
    expect(composeTopupCopy('REJECTED', 100000n)).toEqual(TOPUP_COPY.REJECTED);
  });
});

describe('M08 composer — review invitation after a completed Order (M11)', () => {
  const completed: OrderChangePayload = { orderId: '66666666-6666-4666-8666-666666666666', code: 'DH-88', shopId: '22222222-2222-4222-8222-222222222222', customerUserId: '55555555-5555-4555-8555-555555555555', change: 'completed', status: 'COMPLETED', version: 9 };

  it('the customer gets the order-completed notice and exactly one review invitation, with the fixed wording and no rating or name', () => {
    const drafts = notifies(composeOrderChange(completed));
    expect(drafts).toHaveLength(2);
    expect(drafts[0]).toMatchObject({ audience: 'CUSTOMER', kind: 'ORDER_COMPLETED' });
    expect(drafts[1]).toMatchObject({ audience: 'CUSTOMER', app: 'FOOD', kind: 'REVIEW_REMINDER', title: 'Đánh giá đơn hàng', body: 'Đơn DH-88 đã giao xong. Bạn có thể đánh giá quán và shipper.', targetType: 'ORDER', targetId: completed.orderId, validForMs: null });
  });

  it('the invitation has one dedupe key per Order: a later version or another change of the same Order does not make a second one', () => {
    const first = notifies(composeOrderChange(completed))[1];
    const again = notifies(composeOrderChange({ ...completed, version: 10 }))[1];
    expect(first?.dedupeKey).toBe(`review-reminder:order:${completed.orderId}`);
    expect(again?.dedupeKey).toBe(first?.dedupeKey);
    expect(notifies(composeOrderChange({ ...completed, orderId: '77777777-7777-4777-8777-777777777777' }))[1]?.dedupeKey).not.toBe(first?.dedupeKey);
  });

  it('no other order change invites to rate', () => {
    for (const change of ['ready', 'confirmed', 'rejected', 'cancelled_by_shop', 'not_completed']) {
      expect(notifies(composeOrderChange({ ...completed, change })).map((d) => d.kind)).not.toContain('REVIEW_REMINDER');
    }
  });
});

describe('system cancellation of an assigned delivery: the hold sentence', () => {
  const sentence = 'Khoản giữ phí nền tảng đã được giải phóng';
  const bodyFor = (extra: Partial<DeliveryChangePayload>): string | undefined =>
    notifies(composeDeliveryChange({ ...base, change: 'cancelled_by_system', state: 'cancelled_by_system', assignmentId: '44444444-4444-4444-8444-444444444444', ...extra })).find((d) => d.audience === 'DRIVER')?.body;

  it('is added only when the order really had a commission above zero', () => {
    expect(bodyFor({ commissionVnd: 1000 })).toContain(sentence);
    expect(bodyFor({ commissionVnd: 0 })).not.toContain(sentence);
    expect(bodyFor({ commissionVnd: null })).not.toContain(sentence);
    expect(bodyFor({})).not.toContain(sentence);
  });

  it('keeps the rest of the message identical with or without the sentence', () => {
    expect(bodyFor({ commissionVnd: 1000 })).toBe(`${bodyFor({ commissionVnd: 0 })} ${sentence}.`);
  });
});

describe('fee agreement and courier notices that used to be dropped', () => {
  const orderCall: DeliveryChangePayload = { ...base, orderId: '44444444-4444-4444-8444-444444444444', feePayer: 'CUSTOMER', source: 'ORDER', change: 'fee_agreed', state: 'waiting_driver', agreementStatus: 'AWAITING_CUSTOMER' };
  const courier: DeliveryChangePayload = { ...base, shopId: null, orderId: null, feePayer: 'CUSTOMER', source: 'CUSTOMER', state: 'waiting_driver' };

  it('tells the paying customer when the shipper agreed to a fee that waits for the customer', () => {
    expect(notifies(composeDeliveryChange(orderCall))).toMatchObject([{ audience: 'CUSTOMER', app: 'FOOD', kind: 'FEE_COUNTERED', targetType: 'ORDER', targetId: orderCall.orderId }]);
  });

  it('stays quiet when the agreement did not wait for the customer or the shop pays', () => {
    expect(notifies(composeDeliveryChange({ ...orderCall, agreementStatus: 'ACCEPTED' }))).toEqual([]);
    expect(notifies(composeDeliveryChange({ ...orderCall, feePayer: 'SHOP' }))).toEqual([]);
  });

  it.each(['fee_countered', 'released_by_shipper', 'released_by_admin', 'search_stopped', 'pickup_timeout_warning', 'fee_counter_rejected_released', 'fee_answer_expired_released'])('tells the customer who booked a courier themself about %s', (change) => {
    const out = notifies(composeDeliveryChange({ ...courier, change }));
    expect(out.some((d) => d.audience === 'CUSTOMER' && d.targetType === 'DELIVERY' && d.targetId === courier.deliveryId)).toBe(true);
  });
});

describe('versionScopeOf', () => {
  const d1 = '11111111-1111-4111-8111-111111111111';
  const o1 = '44444444-4444-4444-8444-444444444444';
  it('keeps notices of one delivery together and apart from the order and other deliveries', () => {
    expect(versionScopeOf(`delivery:${d1}:accepted:3`)).toBe(versionScopeOf(`order-delivery:${o1}:${d1}:picked_up:5`));
    expect(versionScopeOf(`review-reminder:${d1}`)).toBe(versionScopeOf(`delivery:${d1}:completed:4`));
    expect(versionScopeOf(`order:${o1}:completed:4`)).toBe(versionScopeOf(`review-reminder:order:${o1}`));
    expect(versionScopeOf(`order:${o1}:completed:4`)).not.toBe(versionScopeOf(`order-delivery:${o1}:${d1}:picked_up:5`));
    expect(versionScopeOf('wallet:abc:paid:2')).toBe(versionScopeOf('wallet:abc:cancelled:3'));
    expect(versionScopeOf(`delivery:${d1}:accepted:3`)).not.toBe(versionScopeOf(`delivery:55555555-5555-4555-8555-555555555555:accepted:3`));
  });
});

describe('address change notices', () => {
  const order = { orderId: '44444444-4444-4444-8444-444444444444', code: 'DH-1', shopId: '22222222-2222-4222-8222-222222222222', customerUserId: '55555555-5555-4555-8555-555555555555', change: 'address_change_requested', status: 'PREPARING', version: 4 };

  it('tells the shop to decide a request that targets the shop', () => {
    expect(notifies(composeOrderChange(order))).toMatchObject([{ audience: 'SHOP', app: 'FOOD', targetType: 'ORDER', targetId: order.orderId }]);
    expect(notifies(composeOrderChange({ ...order, targetActor: 'SHOP' }))).toHaveLength(1);
  });

  it('warns the shop when the new address has no map pin, so the fee was not recalculated', () => {
    const body = (extra: object): string => String((notifies(composeOrderChange({ ...order, ...extra }))[0] as { body?: string }).body);
    expect(body({ feeUnpriced: true })).toContain('cước chưa tính lại');
    expect(body({})).not.toContain('cước chưa tính lại');
    expect(body({ feeUnpriced: false })).not.toContain('cước chưa tính lại');
  });

  it('does not tell the shop about a request the Shipper decides', () => {
    expect(composeOrderChange({ ...order, targetActor: 'SHIPPER' })).toEqual([]);
  });

  it('keys every request on its own id, so a second request after a decision still notifies', () => {
    const keys = (id: string): string[] => notifies(composeOrderChange({ ...order, changeRequestId: id })).map((draft) => draft.dedupeKey);
    expect(keys('r1')).not.toEqual(keys('r2'));
    expect(notifies(composeOrderChange({ ...order })).map((draft) => draft.dedupeKey)).toEqual([`order:${order.orderId}:address_change_requested:4`]);
  });

  it('tells the customer the outcome', () => {
    expect(notifies(composeOrderChange({ ...order, change: 'address_change_accepted' }))).toMatchObject([{ audience: 'CUSTOMER' }]);
    expect(notifies(composeOrderChange({ ...order, change: 'address_change_rejected' }))).toMatchObject([{ audience: 'CUSTOMER' }]);
  });
});
