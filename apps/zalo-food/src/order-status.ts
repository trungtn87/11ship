const LABELS: Readonly<Record<string, string>> = {
  AWAITING_SHOP: 'Chờ quán xác nhận',
  PREPARING: 'Quán đang chuẩn bị',
  SEARCHING_SHIPPER: 'Đang tìm shipper',
  SHIPPER_COMING: 'Shipper đang đến quán',
  DELIVERING: 'Đang giao',
  COMPLETED: 'Đã giao',
  SEARCH_STOPPED: 'Quán đang gọi lại shipper',
  DELIVERY_FAILED: 'Giao chưa thành công',
  CANCELLED_BY_CUSTOMER: 'Bạn đã huỷ đơn',
  CANCELLED_BY_SHOP: 'Quán đã huỷ đơn',
  CANCELLED_BY_SYSTEM: 'Đơn đã bị huỷ',
  REJECTED: 'Quán không nhận đơn',
  NOT_COMPLETED: 'Đơn không hoàn tất',
};

const ENDED = new Set(['COMPLETED', 'CANCELLED_BY_CUSTOMER', 'CANCELLED_BY_SHOP', 'CANCELLED_BY_SYSTEM', 'REJECTED_BY_SHOP', 'NOT_COMPLETED']);
const BAD = new Set(['CANCELLED_BY_CUSTOMER', 'CANCELLED_BY_SHOP', 'CANCELLED_BY_SYSTEM', 'REJECTED_BY_SHOP', 'NOT_COMPLETED']);

export const statusLabel = (displayStatus: string): string => LABELS[displayStatus] ?? 'Đang xử lý';

export const isEnded = (status: string): boolean => ENDED.has(status);

export const isBadEnd = (status: string): boolean => BAD.has(status);
