import { NotificationApp, NotificationKind, PUSH_TTL_MS, TargetType } from './notification-constants';

export type Audience = 'SHOP' | 'DRIVER' | 'DRIVER_OF_AGREEMENT' | 'CUSTOMER' | 'ACCOUNT';

export interface DraftBase {
  readonly audience: Audience;
  readonly app: NotificationApp;
  readonly kind: NotificationKind;
  readonly title: string;
  readonly body: string;
  readonly targetType: TargetType;
  readonly targetId: string | null;
  readonly targetVersion: number;
  readonly dedupeKey: string;
  readonly validForMs: number | null;
  readonly pushTtlMs: number;
}

export type Draft = { readonly type: 'NOTIFY'; readonly draft: DraftBase } | { readonly type: 'OFFER_ROUND'; readonly deliveryId: string; readonly roundVersion: number } | { readonly type: 'REMINDER'; readonly reminder: 'SEARCH_5' | 'SEARCH_15' | 'PICKUP'; readonly deliveryId: string; readonly assignmentId: string | null };

export interface DeliveryChangePayload {
  readonly deliveryId: string;
  readonly code: string;
  readonly shopId: string | null;
  readonly change: string;
  readonly state: string;
  readonly version: number;
  readonly assignmentId: string | null;
  readonly driverId: string | null;
  readonly commissionVnd?: number | null;
  readonly orderId?: string | null;
  readonly feePayer?: 'CUSTOMER' | 'SHOP' | null;
  readonly source?: 'ORDER' | 'DIRECT' | 'CUSTOMER' | null;
  readonly agreementStatus?: string | null;
}

const customerDecidesFee = (p: DeliveryChangePayload): boolean => p.source === 'ORDER' && p.feePayer === 'CUSTOMER' && p.orderId !== undefined && p.orderId !== null;

const delivery = (p: DeliveryChangePayload, audience: Audience, kind: NotificationKind, title: string, body: string, pushTtlMs: number = PUSH_TTL_MS.result): Draft => ({
  type: 'NOTIFY',
  draft: {
    audience,
    app: audience === 'SHOP' || audience === 'CUSTOMER' ? 'FOOD' : 'SHIP',
    kind,
    title,
    body,
    targetType: audience === 'SHOP' && p.orderId != null ? 'ORDER' : 'DELIVERY',
    targetId: audience === 'SHOP' && p.orderId != null ? p.orderId : p.deliveryId,
    targetVersion: p.version,
    dedupeKey: `delivery:${p.deliveryId}:${p.change}:${String(p.version)}`,
    validForMs: null,
    pushTtlMs,
  },
});

function reviewReminder(p: DeliveryChangePayload): Draft {
  const base = delivery(p, 'SHOP', 'REVIEW_REMINDER', 'Đánh giá shipper', `Đơn ${p.code}: bạn có thể đánh giá shipper đã giao.`);
  return base.type === 'NOTIFY' ? { type: 'NOTIFY', draft: { ...base.draft, dedupeKey: `review-reminder:${p.deliveryId}` } } : base;
}

export function composeDeliveryChange(p: DeliveryChangePayload): Draft[] {
  return [...composeForShopAndShipper(p), ...composeForCustomer(p)];
}

function composeForRequester(p: DeliveryChangePayload): Draft[] {
  const notify = (kind: NotificationKind, title: string, body: string): Draft[] => [delivery(p, 'CUSTOMER', kind, title, body)];
  switch (p.change) {
    case 'cancelled_by_system':
      return notify('DELIVERY_CANCELLED', 'Hệ thống đã hủy yêu cầu gọi shipper', `Yêu cầu ${p.code} đã bị hủy vì quá thời gian chờ shipper nhận. Bạn có thể gọi lại.`);
    case 'accepted':
      return notify('DELIVERY_ACCEPTED', 'Shipper đã nhận yêu cầu của bạn', `Yêu cầu ${p.code}: shipper đã nhận và đang đến lấy hàng.`);
    case 'picked_up':
      return notify('DELIVERY_PICKED_UP', 'Shipper đã lấy hàng', `Yêu cầu ${p.code}: shipper đã lấy hàng và đang đi giao.`);
    case 'completed':
      return notify('DELIVERY_COMPLETED', 'Giao hàng thành công', `Yêu cầu ${p.code} đã giao thành công.`);
    case 'failed':
      return notify('DELIVERY_FAILED', 'Giao hàng không thành công', `Yêu cầu ${p.code} giao không thành công. Mở ứng dụng để xem.`);
    case 'fee_countered':
      return notify('FEE_COUNTERED', 'Shipper đề xuất phí khác', `Yêu cầu ${p.code}: shipper muốn lấy phí giao khác. Mở ứng dụng để đồng ý hoặc từ chối.`);
    case 'released_by_shipper':
    case 'released_by_admin':
      return p.state === 'search_stopped'
        ? notify('SEARCH_STOPPED', 'Chưa có shipper nhận yêu cầu', `Yêu cầu ${p.code}: tìm shipper đã dừng. Bạn có thể gọi lại.`)
        : notify('DELIVERY_RELEASED', 'Shipper không còn nhận yêu cầu', `Yêu cầu ${p.code}: shipper đã bỏ nhận. Hệ thống đang tìm shipper khác.`);
    case 'search_stopped':
      return notify('SEARCH_STOPPED', 'Chưa có shipper nhận yêu cầu', `Yêu cầu ${p.code}: tìm shipper đã dừng. Bạn có thể gọi lại.`);
    case 'pickup_timeout_warning':
      return notify('PICKUP_TIMEOUT_WARNING', 'Shipper chưa lấy hàng', `Yêu cầu ${p.code}: shipper chưa lấy hàng trong thời hạn cảnh báo.`);
    case 'fee_counter_rejected_released':
    case 'fee_answer_expired_released':
      return p.state === 'search_stopped'
        ? notify('SEARCH_STOPPED', 'Chưa có shipper nhận yêu cầu', `Yêu cầu ${p.code}: tìm shipper đã dừng. Bạn có thể gọi lại.`)
        : notify('FEE_UPDATED', 'Đang tìm shipper khác', `Yêu cầu ${p.code}: shipper không còn nhận. Hệ thống đang tìm shipper khác.`);
    default:
      return [];
  }
}

function composeForCustomer(p: DeliveryChangePayload): Draft[] {
  if (p.orderId === undefined || p.orderId === null) {
    return p.source === 'CUSTOMER' ? composeForRequester(p) : [];
  }
  const orderId = p.orderId;
  const notify = (kind: NotificationKind, title: string, body: string): Draft => ({
    type: 'NOTIFY',
    draft: { audience: 'CUSTOMER', app: 'FOOD', kind, title, body, targetType: 'ORDER', targetId: orderId, targetVersion: p.version, dedupeKey: `order-delivery:${orderId}:${p.deliveryId}:${p.change}:${String(p.version)}`, validForMs: null, pushTtlMs: PUSH_TTL_MS.result },
  });
  switch (p.change) {
    case 'search_stopped':
      return [notify('SEARCH_STOPPED','Chưa có shipper nhận đơn',`Đơn ${p.code}: tìm shipper đã dừng. Quán đang xử lý.`)];
    case 'pickup_timeout_warning':
      return [notify('PICKUP_TIMEOUT_WARNING','Shipper chưa lấy hàng',`Đơn ${p.code}: shipper chưa lấy hàng trong thời hạn cảnh báo.`)];
    case 'accepted':
      return [notify('ORDER_SHIPPER_ACCEPTED', 'Shipper đã nhận đơn của bạn', `Đơn ${p.code}: shipper đang đến quán lấy món.`)];
    case 'picked_up':
      return [notify('ORDER_DELIVERING', 'Đơn của bạn đang được giao', `Đơn ${p.code}: shipper đã lấy món và đang giao.`)];
    case 'fee_countered':
      return customerDecidesFee(p) ? [notify('FEE_COUNTERED', 'Shipper đề xuất phí khác', `Đơn ${p.code}: shipper muốn lấy phí giao khác. Bạn là người trả phí, mở ứng dụng để đồng ý hoặc từ chối.`)] : [];
    case 'fee_agreed':
      return customerDecidesFee(p) && p.agreementStatus === 'AWAITING_CUSTOMER' ? [notify('FEE_COUNTERED', 'Cần bạn xác nhận phí giao', `Đơn ${p.code}: shipper đồng ý nhận đơn với phí quán đề xuất. Bạn là người trả phí, mở ứng dụng để xác nhận.`)] : [];
    case 'fee_counter_accepted':
    case 'fee_counter_rejected':
    case 'fee_answer_expired':
    case 'fee_customer_confirmed':
      return [];
    case 'fee_counter_rejected_released':
    case 'fee_answer_expired_released':
      return p.state === 'search_stopped'
        ? [notify('SEARCH_STOPPED', 'Chưa có shipper nhận đơn', `Đơn ${p.code}: tìm shipper đã dừng. Quán đang xử lý.`)]
        : [notify('FEE_UPDATED', 'Đơn đang tìm shipper khác', `Đơn ${p.code}: shipper không còn nhận đơn. Hệ thống đang tìm shipper khác, đơn của bạn không bị hủy.`)];
    case 'failed':
      return [notify('ORDER_DELIVERY_FAILED', 'Giao hàng chưa thành công', `Đơn ${p.code}: giao chưa thành công, quán đang xử lý. Mở ứng dụng để xem.`)];
    default:
      return [];
  }
}

function composeForShopAndShipper(p: DeliveryChangePayload): Draft[] {
  const code = p.code;
  switch (p.change) {
    case 'created':
    case 'recalled':
      return p.state === 'waiting_driver' ? [{ type: 'OFFER_ROUND', deliveryId: p.deliveryId, roundVersion: p.version }] : [];
    case 'accepted':
      return [delivery(p, 'SHOP', 'DELIVERY_ACCEPTED', 'Shipper đã nhận đơn', `Đơn ${code}: shipper đã nhận và đang đến lấy hàng.`)];
    case 'released_by_shipper':
    case 'released_by_admin': {
      const out: Draft[] = [delivery(p, 'SHOP', 'DELIVERY_RELEASED', 'Shipper không còn nhận đơn', `Đơn ${code}: shipper đã hủy nhận. Mở ứng dụng để xem trạng thái.`)];
      if (p.change === 'released_by_admin' && p.driverId !== null) {
        out.push(delivery(p, 'DRIVER', 'ASSIGNMENT_RELEASED_BY_ADMIN', 'Đơn đã được gỡ khỏi bạn', `Đơn ${code} đã được quản trị viên gỡ khỏi bạn.`));
      }
      if (p.state === 'waiting_driver') {
        out.push({ type: 'OFFER_ROUND', deliveryId: p.deliveryId, roundVersion: p.version });
      }
      return out;
    }
    case 'picked_up':
      return [delivery(p, 'SHOP', 'DELIVERY_PICKED_UP', 'Shipper đã lấy hàng', `Đơn ${code}: shipper đã lấy hàng và đang đi giao.`)];
    case 'completed':
      return [delivery(p, 'SHOP', 'DELIVERY_COMPLETED', 'Giao hàng thành công', `Đơn ${code} đã giao thành công.`), reviewReminder(p)];
    case 'failed':
      return [delivery(p, 'SHOP', 'DELIVERY_FAILED', 'Giao hàng không thành công', `Đơn ${code} giao không thành công. Cần bạn xử lý hàng.`), reviewReminder(p)];
    case 'cancelled_by_system': {
      const out: Draft[] = [];
      if (p.driverId !== null) {
        out.push(delivery(p, 'DRIVER', 'DELIVERY_CANCELLED', 'Hệ thống đã hủy đơn quá hạn', `Đơn ${code} đã bị hủy trước khi lấy hàng.${(p.commissionVnd ?? 0) > 0 ? ' Khoản giữ phí nền tảng đã được giải phóng.' : ''}`));
      }
      if (p.source === 'DIRECT') {
        out.push(delivery(p, 'SHOP', 'DELIVERY_CANCELLED', 'Hệ thống đã hủy đơn quá hạn', `Đơn ${code} đã bị hủy vì quá thời gian chờ shipper. Bạn có thể gọi lại.`));
      }
      return out;
    }
    case 'pickup_timeout_warning':
      return [delivery(p,'SHOP','PICKUP_TIMEOUT_WARNING','Shipper chưa lấy hàng',`Đơn ${code}: shipper chưa lấy hàng trong thời hạn cảnh báo.`),...(p.driverId===null?[]:[delivery(p,'DRIVER','PICKUP_TIMEOUT_WARNING','Vui lòng lấy hàng',`Đơn ${code}: bạn chưa lấy hàng trong thời hạn cảnh báo.`)])];
    case 'cancelled_by_shop':
      return p.driverId === null ? [] : [delivery(p, 'DRIVER', 'DELIVERY_CANCELLED', 'Quán đã hủy đơn', `Đơn ${code} đã bị quán hủy. Bạn không cần giao đơn này.`)];
    case 'cancelled_by_customer':
      return p.assignmentId === null || p.driverId === null ? [] : [delivery(p, 'DRIVER', 'DELIVERY_CANCELLED', 'Khách đã hủy đơn', `Đơn ${code} đã bị khách hủy. Bạn không cần giao đơn này.`)];
    case 'search_stopped':
      return [delivery(p, 'SHOP', 'SEARCH_STOPPED', 'Chưa có shipper nhận đơn', `Đơn ${code} đã hết thời gian tìm. Hãy gọi lại hoặc hủy.`)];
    case 'search_reminder_5':
      return [{ type: 'REMINDER', reminder: 'SEARCH_5', deliveryId: p.deliveryId, assignmentId: null }];
    case 'search_reminder_15':
      return [{ type: 'REMINDER', reminder: 'SEARCH_15', deliveryId: p.deliveryId, assignmentId: null }];
    case 'pickup_reminder':
      return p.driverId === null ? [] : [{ type: 'REMINDER', reminder: 'PICKUP', deliveryId: p.deliveryId, assignmentId: p.assignmentId }];
    case 'fee_countered':
      return customerDecidesFee(p)
        ? [delivery(p, 'SHOP', 'FEE_COUNTERED', 'Shipper đề xuất phí khác', `Đơn ${code}: shipper đề xuất phí khác, đang chờ khách (người trả phí) quyết định.`)]
        : [delivery(p, 'SHOP', 'FEE_COUNTERED', 'Shipper đề xuất phí khác', `Đơn ${code}: shipper đề xuất mức phí khác. Mở ứng dụng để phản hồi.`)];
    case 'fee_counter_accepted':
    case 'fee_customer_confirmed':
      return [
        delivery(
          p,
          'DRIVER_OF_AGREEMENT',
          'FEE_UPDATED',
          'Phí giao hàng đã được đồng ý',
          p.state === 'accepted' || p.state === 'location_confirmed' ? `Đơn ${code}: mức phí mới đã được đồng ý. Bạn có thể đến lấy hàng.` : `Đơn ${code}: mức phí đã được đồng ý. Bạn có thể nhận đơn.`,
        ),
        ...(customerDecidesFee(p) ? [delivery(p, 'SHOP', 'FEE_UPDATED', 'Khách đã đồng ý phí giao', `Đơn ${code}: khách đã đồng ý mức phí giao do shipper đề xuất.`)] : []),
      ];
    case 'fee_answer_expired':
      return [
        delivery(p, 'DRIVER_OF_AGREEMENT', 'FEE_UPDATED', 'Đề xuất phí đã hết hạn', `Đơn ${code}: đề xuất phí của bạn chưa được trả lời nên đã hết hạn, đơn vẫn giữ mức phí cũ.`),
        delivery(p, 'SHOP', 'FEE_UPDATED', 'Đề xuất phí đã hết hạn', `Đơn ${code}: đề xuất phí của shipper chưa được trả lời nên đã hết hạn. Đơn giữ mức phí cũ và vẫn đang tìm shipper.`),
      ];
    case 'fee_counter_rejected':
      return [
        delivery(p, 'DRIVER_OF_AGREEMENT', 'FEE_UPDATED', 'Đề xuất phí không được đồng ý', `Đơn ${code}: đề xuất phí của bạn không được đồng ý, đơn vẫn giữ mức phí cũ.`),
        ...(customerDecidesFee(p) ? [delivery(p, 'SHOP', 'FEE_UPDATED', 'Khách không đồng ý phí', `Đơn ${code}: khách không đồng ý phí shipper đề xuất. Đơn vẫn đang tìm shipper khác.`)] : []),
      ];
    case 'fee_counter_rejected_released':
    case 'fee_answer_expired_released': {
      const expired = p.change === 'fee_answer_expired_released';
      const why = expired ? 'chưa được trả lời nên đã hết hạn' : 'không được đồng ý';
      const out: Draft[] = [
        delivery(p, 'DRIVER_OF_AGREEMENT', 'FEE_UPDATED', expired ? 'Đề xuất phí đã hết hạn' : 'Đề xuất phí không được đồng ý', `Đơn ${code}: đề xuất phí của bạn ${why} nên lượt nhận đơn đã kết thúc. Đơn giữ mức phí cũ.`),
      ];
      if (expired || customerDecidesFee(p)) {
        out.push(
          delivery(
            p,
            'SHOP',
            'FEE_UPDATED',
            expired ? 'Đề xuất phí đã hết hạn' : 'Khách không đồng ý phí',
            `Đơn ${code}: đề xuất phí của shipper ${why}, shipper không còn nhận đơn. ${p.state === 'search_stopped' ? 'Đã hết thời gian tìm, hãy gọi lại hoặc hủy.' : 'Đơn giữ mức phí cũ và đang tìm shipper khác.'}`,
          ),
        );
      }
      if (p.state === 'waiting_driver') {
        out.push({ type: 'OFFER_ROUND', deliveryId: p.deliveryId, roundVersion: p.version });
      } else if (p.state === 'search_stopped') {
        out.push(delivery(p, 'SHOP', 'SEARCH_STOPPED', 'Chưa có shipper nhận đơn', `Đơn ${code} đã hết thời gian tìm. Hãy gọi lại hoặc hủy.`));
      }
      return out;
    }
    case 'cancelled_after_pickup':
      return [
        ...(p.driverId === null ? [] : [delivery(p, 'DRIVER', 'DELIVERY_CANCELLED', 'Đơn đã bị hủy', `Đơn ${code} đã bị hủy sau khi bạn lấy hàng. Hãy gọi quán để thống nhất việc trả lại hàng.`)]),
        ...(p.source === 'ORDER' ? [delivery(p, 'SHOP', 'DELIVERY_CANCELLED', 'Khách đã hủy đơn đang giao', `Đơn ${code}: khách đã hủy sau khi shipper lấy hàng. Hàng đang ở shipper, hãy liên hệ và xác nhận khi nhận lại.`)] : []),
      ];
    case 'goods_returned':
    case 'goods_handled':
      return p.driverId === null ? [] : [delivery(p, 'DRIVER', 'GOODS_SETTLED', 'Quán đã xử lý hàng', `Đơn ${code}: quán đã xác nhận xử lý hàng.`)];
    default:
      return [];
  }
}

export interface ReminderCopy {
  readonly kind: NotificationKind;
  readonly title: string;
  readonly body: string;
}

export function reminderCopy(reminder: 'SEARCH_5' | 'SEARCH_15' | 'PICKUP', count: number, codes: readonly string[]): ReminderCopy {
  if (reminder === 'PICKUP') {
    return count === 1
      ? { kind: 'PICKUP_REMINDER', title: 'Bạn còn đơn chưa lấy hàng', body: `Đơn ${codes[0] ?? ''} đang chờ bạn đến lấy hàng.` }
      : { kind: 'PICKUP_REMINDER', title: `Bạn còn ${String(count)} đơn chưa lấy hàng`, body: 'Chạm để xem đơn cần lấy.' };
  }
  const minutes = reminder === 'SEARCH_5' ? '5' : '15';
  return count === 1
    ? { kind: 'SEARCH_REMINDER', title: 'Đơn vẫn đang tìm shipper', body: `Đơn ${codes[0] ?? ''} đã tìm ${minutes} phút, chưa có shipper nhận.` }
    : { kind: 'SEARCH_REMINDER', title: 'Đơn vẫn đang tìm shipper', body: `Có ${String(count)} đơn đã tìm ${minutes} phút, chưa có shipper nhận.` };
}

export const NEW_OFFERS_COPY = { kind: 'NEW_OFFERS' as const, title: 'Có đơn giao hàng mới', body: 'Xem danh sách đơn có thể nhận.' };

export const WITHDRAWAL_COPY = {
  PENDING: { kind: 'WITHDRAWAL_REQUESTED' as const, title: 'Đã nhận yêu cầu hoàn', body: 'Yêu cầu hoàn của bạn đang chờ xử lý. Chưa có khoản tiền nào được chuyển. Mở phí dịch vụ để xem chi tiết.' },
  PROCESSING: { kind: 'WITHDRAWAL_PROCESSING' as const, title: 'Yêu cầu hoàn đang được xử lý', body: 'Quản trị viên đang xử lý yêu cầu hoàn của bạn. Chưa xác nhận đã chuyển tiền. Mở phí dịch vụ để xem chi tiết.' },
  RECONCILIATION: { kind: 'WITHDRAWAL_RECONCILING' as const, title: 'Yêu cầu hoàn cần đối soát', body: 'Yêu cầu hoàn của bạn cần được đối soát trước khi có kết quả. Chưa xác nhận đã chuyển tiền. Mở phí dịch vụ để xem chi tiết.' },
  PAID: { kind: 'WITHDRAWAL_PAID' as const, title: 'Đã xác nhận chuyển tiền hoàn', body: 'Quản trị viên đã xác nhận chuyển khoản cho yêu cầu hoàn của bạn. Mở phí dịch vụ để xem chi tiết.' },
  CANCELLED: { kind: 'WITHDRAWAL_CANCELLED' as const, title: 'Yêu cầu hoàn đã kết thúc không chuyển tiền', body: 'Yêu cầu hoàn của bạn đã được hủy, không có khoản tiền nào được chuyển. Mở phí dịch vụ để xem chi tiết.' },
};

export const TOPUP_COPY = {
  CONFIRMED: { kind: 'TOPUP_CONFIRMED' as const, title: 'Nạp tiền thành công', body: 'Yêu cầu nạp tiền của bạn đã được xác nhận. Mở phí dịch vụ để xem số dư.' },
  REJECTED: { kind: 'TOPUP_REJECTED' as const, title: 'Yêu cầu nạp tiền bị từ chối', body: 'Yêu cầu nạp tiền của bạn chưa được chấp nhận. Mở phí dịch vụ để xem chi tiết.' },
};

export const TOPUP_HELD_COPY = { kind: 'TOPUP_HELD' as const, title: 'Đã nhận khoản chuyển, đang chờ xử lý', body: 'Ngân hàng đã nhận khoản chuyển cho yêu cầu nạp của bạn nhưng chưa khớp tự động. Quản trị viên sẽ xử lý, bạn không cần chuyển lại. Mở phí dịch vụ để xem chi tiết.' };

export function formatVnd(amountVnd: bigint): string {
  return `${amountVnd.toString().replace(/\B(?=(\d{3})+(?!\d))/g, '.')}đ`;
}

export interface ShopDebtReminderFacts {
  readonly kind: 'LEVEL' | 'SETTLEMENT';
  readonly amountVnd: bigint;
  readonly blocked: boolean;
}

export function composeShopDebtReminder(facts: ShopDebtReminderFacts): { readonly kind: NotificationKind; readonly title: string; readonly body: string } {
  const amount = formatVnd(facts.amountVnd);
  if (facts.kind === 'SETTLEMENT') {
    const blocked = facts.blocked ? ' Nợ phí dịch vụ đã chạm trần nên quán bị chặn nhận đơn mới.' : '';
    return { kind: 'SHOP_DEBT_REMINDER', title: 'Quán còn nợ phí dịch vụ', body: `Sau khi chốt tháng, quán còn nợ phí dịch vụ ${amount}. Nạp ${amount} để thanh toán.${blocked}` };
  }
  if (facts.blocked) {
    return { kind: 'SHOP_DEBT_REMINDER', title: 'Quán bị chặn nhận đơn mới', body: `Nợ phí dịch vụ của quán đã chạm trần nên quán bị chặn nhận đơn mới. Nạp ${amount} để tiếp tục nhận đơn.` };
  }
  return { kind: 'SHOP_DEBT_REMINDER', title: 'Nhắc nạp phí dịch vụ', body: `Quán có ${amount} phí dịch vụ chưa có tiền đỡ. Nạp ${amount} để thanh toán.` };
}

export function composeTopupCopy(state: 'CONFIRMED' | 'REJECTED', actualAmountVnd: bigint | null = null): { readonly kind: NotificationKind; readonly title: string; readonly body: string } {
  if (state === 'REJECTED') {
    return TOPUP_COPY.REJECTED;
  }
  if (actualAmountVnd !== null && actualAmountVnd > 0n) {
    return { ...TOPUP_COPY.CONFIRMED, body: `Đã nạp ${formatVnd(actualAmountVnd)} vào phí dịch vụ` };
  }
  return TOPUP_COPY.CONFIRMED;
}

export const PROFILE_COPY: Readonly<Record<string, { kind: NotificationKind; title: string; body: string } | undefined>> = {
  approved: { kind: 'PROFILE_APPROVED', title: 'Hồ sơ shipper đã được duyệt', body: 'Hồ sơ của bạn đã được duyệt. Mở ứng dụng để bắt đầu.' },
  rejected: { kind: 'PROFILE_REJECTED', title: 'Hồ sơ shipper chưa được duyệt', body: 'Hồ sơ của bạn chưa được duyệt. Mở ứng dụng để xem lý do và bổ sung.' },
  suspended: { kind: 'PROFILE_SUSPENDED', title: 'Tài khoản shipper bị tạm khóa', body: 'Tài khoản của bạn đang bị tạm khóa. Mở ứng dụng để xem chi tiết.' },
  reopened: { kind: 'PROFILE_REOPENED', title: 'Tài khoản shipper đã được mở lại', body: 'Tài khoản của bạn đã được mở lại.' },
};

export interface OrderChangePayload {
  readonly orderId: string;
  readonly code: string;
  readonly shopId: string;
  readonly customerUserId: string;
  readonly change: string;
  readonly status: string;
  readonly version: number;
  readonly priceChanged?: boolean;
  readonly unshipped?: boolean;
  readonly feeUnpriced?: boolean;
  readonly targetActor?: 'SHOP' | 'SHIPPER';
  readonly changeRequestId?: string;
}

const order = (p: OrderChangePayload, audience: 'SHOP' | 'CUSTOMER', kind: NotificationKind, title: string, body: string, pushTtlMs: number = PUSH_TTL_MS.result): Draft => ({
  type: 'NOTIFY',
  draft: {
    audience,
    app: 'FOOD',
    kind,
    title,
    body,
    targetType: 'ORDER',
    targetId: p.orderId,
    targetVersion: p.version,
    dedupeKey: `order:${p.orderId}:${p.change}:${p.changeRequestId ?? String(p.version)}`,
    validForMs: null,
    pushTtlMs,
  },
});

const orderReviewReminder = (p: OrderChangePayload): Draft => ({
  type: 'NOTIFY',
  draft: {
    audience: 'CUSTOMER',
    app: 'FOOD',
    kind: 'REVIEW_REMINDER',
    title: 'Đánh giá đơn hàng',
    body: `Đơn ${p.code} đã giao xong. Bạn có thể đánh giá quán và shipper.`,
    targetType: 'ORDER',
    targetId: p.orderId,
    targetVersion: p.version,
    dedupeKey: `review-reminder:order:${p.orderId}`,
    validForMs: null,
    pushTtlMs: PUSH_TTL_MS.result,
  },
});

export function composeOrderChange(p: OrderChangePayload): Draft[] {
  const code = p.code;
  switch (p.change) {
    case 'confirmation_reminder':
      return [order(p,'SHOP','ORDER_CONFIRMATION_REMINDER','Vui lòng xác nhận đơn',`Đơn ${code} vẫn đang chờ quán xác nhận.`,PUSH_TTL_MS.reminder)];
    case 'confirmation_timeout':
      return [order(p,'CUSTOMER','ORDER_TIMEOUT','Đơn quá hạn chờ quán',`Đơn ${code} đã được hệ thống hủy. Bạn có thể đặt lại trong lịch sử.`)];
    case 'delivery_timeout':
      return [order(p,'CUSTOMER','ORDER_TIMEOUT','Hệ thống đã hủy đơn quá hạn',`Đơn ${code} đã bị hủy trước khi lấy hàng. Bạn có thể đặt lại trong lịch sử.`),order(p,'SHOP','ORDER_TIMEOUT','Hệ thống đã hủy đơn quá hạn',`Đơn ${code} đã bị hủy trước khi lấy hàng.`)];
    case 'placed':
      return [order(p, 'SHOP', 'ORDER_PLACED', 'Có đơn món mới', `Đơn ${code} đang chờ bạn xác nhận.`, PUSH_TTL_MS.offer)];
    case 'cancelled_by_customer':
      return [order(p, 'SHOP', 'ORDER_CANCELLED_BY_CUSTOMER', 'Khách đã hủy đơn món', p.unshipped === true ? `Đơn ${code}: khách đã hủy vì đơn chưa được gọi shipper quá 40 phút.` : `Đơn ${code} đã được khách hủy trước khi bạn xác nhận.`)];
    case 'cancelled_by_customer_after_pickup':
      return [order(p, 'SHOP', 'ORDER_CANCELLED_BY_CUSTOMER', 'Khách đã hủy đơn món', `Đơn ${code}: khách đã hủy khi shipper đang giao. Hàng đang ở shipper.`)];
    case 'schedule_reminder':
      return [order(p, 'SHOP', 'ORDER_SCHEDULE_REMINDER', 'Sắp đến giờ hẹn', `Đơn hẹn ${code} sắp đến giờ nhận món. Hãy chuẩn bị và gọi shipper.`, PUSH_TTL_MS.reminder)];
    case 'dispatch_reminder':
      return [order(p, 'SHOP', 'ORDER_DISPATCH_REMINDER', 'Chưa gọi shipper', `Đơn ${code} chưa được gọi shipper. Hãy bấm "Gọi shipper" cho đơn.`, PUSH_TTL_MS.reminder)];
    case 'address_change_requested':
      return p.targetActor === 'SHIPPER' ? [] : [order(p, 'SHOP', 'ORDER_EDITED_BY_CUSTOMER', 'Khách xin đổi địa chỉ giao', `Đơn ${code}: khách xin đổi địa chỉ giao hàng. Mở đơn để duyệt hoặc từ chối trước khi yêu cầu hết hạn.${p.feeUnpriced === true ? ' Địa chỉ mới chưa ghim bản đồ nên cước chưa tính lại, đơn vẫn giữ cước cũ.' : ''}`)];
    case 'address_change_accepted':
      return [order(p, 'CUSTOMER', 'FEE_UPDATED', 'Địa chỉ giao đã được cập nhật', `Đơn ${code}: yêu cầu đổi địa chỉ giao hàng đã được chấp nhận.`)];
    case 'address_change_rejected':
      return [order(p, 'CUSTOMER', 'FEE_UPDATED', 'Yêu cầu đổi địa chỉ không được chấp nhận', `Đơn ${code}: yêu cầu đổi địa chỉ giao hàng chưa được chấp nhận, đơn giữ địa chỉ cũ.`)];
    case 'customer_edited':
      return [order(p, 'SHOP', 'ORDER_EDITED_BY_CUSTOMER', 'Khách cập nhật đơn hàng', `Đơn ${code}: khách vừa cập nhật nội dung đơn. Mở đơn để xem bản mới trước khi xác nhận.`)];
    case 'confirmed':
      return [
        p.priceChanged === true
          ? order(p, 'CUSTOMER', 'ORDER_CONFIRMED', 'Quán đã xác nhận đơn với giá trị cập nhật', `Đơn ${code} đang được chuẩn bị với giá trị món đã được quán cập nhật. Mở ứng dụng để xem giá gốc, giá mới và lý do.`)
          : order(p, 'CUSTOMER', 'ORDER_CONFIRMED', 'Quán đã xác nhận đơn', `Đơn ${code} đang được chuẩn bị.`),
      ];
    case 'rejected':
      return [order(p, 'CUSTOMER', 'ORDER_REJECTED', 'Quán không nhận đơn', `Đơn ${code} chưa được quán nhận. Mở ứng dụng để xem lý do.`)];
    case 'cancelled_by_shop':
      return [order(p, 'CUSTOMER', 'ORDER_CANCELLED_BY_SHOP', 'Quán đã hủy đơn', `Đơn ${code} đã bị quán hủy. Mở ứng dụng để xem lý do.`)];
    case 'cancelled_by_admin':
      return [order(p, 'CUSTOMER', 'ORDER_CANCELLED_BY_SHOP', 'Đơn của bạn đã bị hủy', `Đơn ${code} đã được hủy. Mở ứng dụng để xem lý do.`), order(p, 'SHOP', 'ORDER_CANCELLED_BY_ADMIN', 'Quản trị viên đã hủy đơn', `Đơn ${code} đã được quản trị viên hủy.`)];
    case 'ready':
      return [order(p, 'CUSTOMER', 'ORDER_READY', 'Món đã sẵn sàng', `Món của đơn ${code} đã sẵn sàng.`)];
    case 'completed':
      return [order(p, 'CUSTOMER', 'ORDER_COMPLETED', 'Đơn đã hoàn thành', `Đơn ${code} đã giao thành công.`), orderReviewReminder(p)];
    case 'not_completed':
    case 'not_completed_by_admin':
      return [order(p, 'CUSTOMER', 'ORDER_NOT_COMPLETED', 'Đơn không hoàn tất', `Đơn ${code} không hoàn tất. Mở ứng dụng để xem lý do.`)];
    default:
      return [];
  }
}
