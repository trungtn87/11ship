import { Injectable } from '@nestjs/common';
import { AdminRights } from '../admin-m12/admin-rights';
import { Period } from '../admin-m12/vietnam-time';
import { DeliveryReportReader, ReportBasis } from '../../orders-delivery/delivery/delivery-report-reader';
import { DriverRepository } from '../../orders-delivery/driver/driver-repository';
import { FeedbackReportReader } from '../../orders-delivery/feedback/feedback-report-reader';
import { OrderReportReader } from '../../orders-delivery/orders/order-report-reader';
import { FINANCE_PERMISSION_READ, PERMISSION_REPORT_READ } from '../../finance/finance-access/finance-access-constants';
import { AppError } from '../../platform/common/app-errors';
import { TransactionContext } from '../../platform/transaction/transaction-context';
import { DriverLedgerLine, DriverLedgerSums, WalletReportReader } from '../../finance/wallet/wallet-report-reader';
import { ShopAvailabilityReader } from '../../merchants/shop/shop-availability-reader';
import { AccountReportReader, ShipperAssignmentLine, ShipperTotals, ShopOrderLine, ShopOrderTotals } from './account-report-reader';

export const REPORT_KINDS = ['deliveries', 'shops', 'shippers', 'quality', 'money'] as const;
export type ReportKind = (typeof REPORT_KINDS)[number];

export type Format = 'count' | 'vnd' | 'signed-vnd' | 'percent' | 'seconds' | 'text';
export interface Column {
  readonly key: string;
  readonly label: string;
  readonly format: Format;
}
export interface SummaryItem {
  readonly key: string;
  readonly label: string;
  readonly value: number | string | null;
  readonly format: Format;
  readonly note?: string;
  readonly link?: Readonly<Record<string, string>>;
}
export interface ReportRow {
  readonly cells: ReadonlyArray<number | string | null>;
  readonly link?: Readonly<Record<string, string>>;
}
export interface ReportTable {
  readonly title: string;
  readonly columns: readonly Column[];
  readonly rows: readonly ReportRow[];
}
export type ReportAccount = { readonly type: 'shop' | 'driver'; readonly id: string };
export interface Report {
  readonly kind: ReportKind;
  readonly title: string;
  readonly basisLabel: string;
  readonly summary: readonly SummaryItem[];
  readonly columns: readonly Column[];
  readonly rows: readonly ReportRow[];
  readonly truncated: boolean;
  readonly notes: readonly string[];
  readonly extra?: ReportTable;
  readonly accountLabel?: string;
  readonly accountToken?: string;
}

export const REPORT_TITLE: Record<ReportKind, string> = {
  deliveries: 'Báo cáo giao hàng (delivery)',
  shops: 'Báo cáo theo quán',
  shippers: 'Báo cáo theo shipper',
  quality: 'Báo cáo chất lượng',
  money: 'Báo cáo tiền và đối soát',
};

const LEDGER_KIND_LABEL: Record<string, string> = {
  TOPUP: 'Nạp phí dịch vụ',
  WITHDRAWAL_DEBIT: 'Hoàn (rút)',
  COMMISSION_DEBIT: 'Phí nền tảng',
  ADJUSTMENT_CREDIT: 'Điều chỉnh tăng',
  ADJUSTMENT_DEBIT: 'Điều chỉnh giảm',
};

const shopTotalsOf = (orders: readonly ShopOrderLine[]): ShopOrderTotals => ({
  orders: orders.length,
  completed: orders.filter((o) => o.status === 'COMPLETED').length,
  completedItemsVnd: orders.reduce((sum, o) => sum + (o.status === 'COMPLETED' ? o.itemsVnd : 0), 0),
  platformFeeVnd: orders.reduce((sum, o) => sum + (o.platformFeeVnd ?? 0), 0),
});

const shipperTotalsOf = (lines: readonly ShipperAssignmentLine[]): ShipperTotals => ({
  accepted: lines.length,
  completed: lines.filter((l) => l.status === 'COMPLETED').length,
  completedFeeVnd: lines.reduce((sum, l) => sum + (l.status === 'COMPLETED' ? (l.feeVnd ?? 0) : 0), 0),
});

const ledgerSumsOf = (ledger: readonly DriverLedgerLine[]): DriverLedgerSums => {
  const sum = (...kinds: string[]): number => ledger.reduce((total, e) => total + (kinds.includes(e.kind) ? e.deltaVnd : 0), 0);
  return { topupVnd: sum('TOPUP'), commissionVnd: -sum('COMMISSION_DEBIT'), withdrawalVnd: -sum('WITHDRAWAL_DEBIT'), adjustmentNetVnd: sum('ADJUSTMENT_CREDIT', 'ADJUSTMENT_DEBIT') };
};

const percent = (numerator: number, denominator: number): number | null => (denominator === 0 ? null : Math.round((numerator / denominator) * 1000) / 10);

export function requiredRights(kind: ReportKind, account?: ReportAccount): readonly string[] {
  return kind === 'money' || account?.type === 'driver' ? [PERMISSION_REPORT_READ, FINANCE_PERMISSION_READ] : [PERMISSION_REPORT_READ];
}

const REPORT_APPS: Record<ReportKind, readonly ('SHOP' | 'DRIVER')[]> = {
  deliveries: ['SHOP', 'DRIVER'],
  shops: ['SHOP'],
  shippers: ['DRIVER'],
  quality: ['SHOP', 'DRIVER'],
  money: ['DRIVER'],
};

export function mayReadReportData(kind: ReportKind, rights: AdminRights): boolean {
  return REPORT_APPS[kind].every((app) => rights.canViewApp(app));
}

@Injectable()
export class ReportBuilder {
  constructor(
    private readonly deliveries: DeliveryReportReader,
    private readonly wallets: WalletReportReader,
    private readonly drivers: DriverRepository,
    private readonly orders: OrderReportReader,
    private readonly feedback: FeedbackReportReader,
    private readonly accounts: AccountReportReader,
    private readonly shops: ShopAvailabilityReader,
  ) {}

  async accountExists(context: TransactionContext, account: ReportAccount): Promise<boolean> {
    return account.type === 'shop' ? (await this.shops.snapshotOfShop(context, account.id)) !== undefined : (await this.drivers.identitiesOf(context, [account.id])).has(account.id);
  }

  async buildAccount(context: TransactionContext, account: ReportAccount, period: Period, basis: ReportBasis, rights: AdminRights, limit: number): Promise<Report> {
    const kind: ReportKind = account.type === 'shop' ? 'shops' : 'shippers';
    for (const key of requiredRights(kind, account)) {
      rights.require(key);
    }
    if (!mayReadReportData(kind, rights)) {
      throw new AppError('ADMIN_FORBIDDEN');
    }
    return account.type === 'shop' ? this.#shopAccount(context, account.id, period, basis, limit) : this.#shipperAccount(context, account.id, period, limit);
  }

  async build(context: TransactionContext, kind: ReportKind, period: Period, basis: ReportBasis, rights: AdminRights, limit: number): Promise<Report> {
    for (const key of requiredRights(kind)) {
      rights.require(key);
    }
    if (!mayReadReportData(kind, rights)) {
      throw new AppError('ADMIN_FORBIDDEN');
    }
    switch (kind) {
      case 'deliveries':
        return this.#deliveries(context, period, basis, limit);
      case 'shops':
        return this.#shops(context, period, basis, limit);
      case 'shippers':
        return this.#shippers(context, period, rights, limit);
      case 'quality':
        return this.#quality(context, period, rights);
      case 'money':
        return this.#money(context, period, limit);
      default:
        throw new AppError('ADMIN_INPUT_INVALID');
    }
  }

  async #deliveries(context: TransactionContext, period: Period, basis: ReportBasis, limit: number): Promise<Report> {
    const s = await this.deliveries.summary(context, basis, period.fromMs, period.toMs);
    const days = await this.deliveries.perDay(context, basis, period.fromMs, period.toMs);
    const link = (extra: Record<string, string> = {}): Record<string, string> => ({ from: period.fromDay, to: period.toDay, basis, ...extra });
    const finished = s.completed + s.failed;
    const orderCount = (await this.orders.summary(context, basis, period.fromMs, period.toMs)).total;
    const orderNote = 'Order (M10) tính riêng với delivery: gọi lại shipper tạo delivery mới, không tạo Order mới';
    return {
      kind: 'deliveries',
      title: REPORT_TITLE.deliveries,
      basisLabel: basis === 'created' ? 'Theo ngày tạo delivery' : 'Theo ngày kết thúc delivery (thành công, thất bại, quán hủy, hệ thống hủy, ngừng tìm)',
      summary: [
        { key: 'orders', label: 'Order trong kỳ', value: orderCount, format: 'count', note: orderNote },
        { key: 'total', label: 'Delivery', value: s.total, format: 'count', link: link() },
        { key: 'completed', label: 'Giao thành công', value: s.completed, format: 'count', link: link({ state: 'completed' }) },
        { key: 'failed', label: 'Giao thất bại', value: s.failed, format: 'count', link: link({ state: 'failed' }) },
        { key: 'cancelled', label: 'Quán hủy', value: s.cancelled, format: 'count', link: link({ state: 'cancelled_by_merchant' }) },
        { key: 'cancelled_by_system', label: 'Hệ thống hủy', value: s.cancelledBySystem, format: 'count', link: link({ state: 'cancelled_by_system' }) },
        { key: 'stopped', label: 'Ngừng tìm shipper', value: s.stopped, format: 'count', link: link({ state: 'search_stopped' }) },
        { key: 'active', label: 'Đang xử lý', value: s.active, format: 'count' },
        { key: 'success_rate', label: 'Tỷ lệ giao thành công', value: percent(s.completed, finished), format: 'percent', note: `${String(s.completed)} thành công / ${String(finished)} đã giao xong (thành công + thất bại)` },
        { key: 'direct', label: 'Quán gọi trực tiếp', value: s.direct, format: 'count' },
        { key: 'from_order', label: 'Từ Order', value: s.fromOrder, format: 'count' },
        { key: 'recalls', label: 'Gọi lại (delivery mới, không tăng số Order)', value: s.recalls, format: 'count' },
        { key: 'goods', label: 'Tổng tiền hàng', value: s.goodsValueVnd, format: 'vnd', note: 'Tiền giữa các bên, không phải doanh thu nền tảng' },
        { key: 'fees', label: 'Tổng phí ship delivery thành công', value: s.completedFeeVnd, format: 'vnd', note: 'Tiền giữa các bên, không phải doanh thu nền tảng' },
      ],
      columns: [
        { key: 'day', label: 'Ngày', format: 'text' },
        { key: 'total', label: 'Delivery', format: 'count' },
        { key: 'completed', label: 'Thành công', format: 'count' },
        { key: 'failed', label: 'Thất bại', format: 'count' },
        { key: 'cancelled', label: 'Quán hủy', format: 'count' },
        { key: 'cancelled_by_system', label: 'Hệ thống hủy', format: 'count' },
        { key: 'stopped', label: 'Ngừng tìm', format: 'count' },
        { key: 'active', label: 'Đang xử lý', format: 'count' },
      ],
      rows: days.slice(0, limit).map((d) => ({ cells: [d.day, d.total, d.completed, d.failed, d.cancelled, d.cancelledBySystem, d.stopped, d.active], link: { from: d.day, to: d.day, basis } })),
      truncated: days.length > limit,
      notes: ['Mốc thời gian theo giờ Việt Nam (Asia/Ho_Chi_Minh).', 'Số tổng mở được danh sách delivery cấu thành với cùng bộ lọc.'],
    };
  }

  async #shops(context: TransactionContext, period: Period, basis: ReportBasis, limit: number): Promise<Report> {
    const rows = await this.deliveries.perShop(context, basis, period.fromMs, period.toMs, limit + 1);
    return {
      kind: 'shops',
      title: REPORT_TITLE.shops,
      basisLabel: basis === 'created' ? 'Theo ngày tạo delivery' : 'Theo ngày kết thúc delivery',
      summary: [{ key: 'shops', label: 'Số quán có delivery trong kỳ', value: rows.length > limit ? `${String(limit)}+` : rows.length, format: 'text' }],
      columns: [
        { key: 'shop', label: 'Quán', format: 'text' },
        { key: 'total', label: 'Delivery', format: 'count' },
        { key: 'completed', label: 'Thành công', format: 'count' },
        { key: 'failed', label: 'Thất bại', format: 'count' },
        { key: 'cancelled', label: 'Quán hủy', format: 'count' },
        { key: 'stopped', label: 'Ngừng tìm', format: 'count' },
        { key: 'rate', label: 'Tỷ lệ thành công (thành công / (thành công + thất bại))', format: 'percent' },
      ],
      rows: rows.slice(0, limit).map((r) => ({ cells: [r.shopName, r.total, r.completed, r.failed, r.cancelled, r.stopped, percent(r.completed, r.completed + r.failed)], link: { from: period.fromDay, to: period.toDay, basis, shop_id: r.shopId } })),
      truncated: rows.length > limit,
      notes: ['Mỗi dòng mở được danh sách delivery của quán trong kỳ.'],
    };
  }

  async #shippers(context: TransactionContext, period: Period, rights: AdminRights, limit: number): Promise<Report> {
    const rows = await this.deliveries.perShipper(context, period.fromMs, period.toMs, limit + 1);
    const identities = await this.drivers.identitiesOf(context, rows.map((row) => row.driverId));
    const named = rights.canReviewShippers;
    return {
      kind: 'shippers',
      title: REPORT_TITLE.shippers,
      basisLabel: 'Theo ngày shipper nhận đơn',
      summary: [{ key: 'shippers', label: 'Số shipper nhận đơn trong kỳ', value: rows.length > limit ? `${String(limit)}+` : rows.length, format: 'text' }],
      columns: [
        { key: 'code', label: 'Mã shipper', format: 'text' },
        ...(named ? [{ key: 'name', label: 'Tên shipper', format: 'text' as const }] : []),
        { key: 'accepted', label: 'Lần nhận', format: 'count' },
        { key: 'completed', label: 'Thành công', format: 'count' },
        { key: 'failed', label: 'Thất bại', format: 'count' },
        { key: 'by_shipper', label: 'Shipper trả đơn', format: 'count' },
        { key: 'by_admin', label: 'Admin giải phóng', format: 'count' },
        { key: 'by_shop', label: 'Quán hủy', format: 'count' },
      ],
      rows: rows.slice(0, limit).map((r) => ({ cells: [identities.get(r.driverId)?.shipperCode ?? '—', ...(named ? [identities.get(r.driverId)?.fullName ?? '—'] : []), r.accepted, r.completed, r.failed, r.cancelledByShipper, r.releasedByAdmin, r.cancelledByShop] })),
      truncated: rows.length > limit,
      notes: ['Một delivery có thể có nhiều lần nhận (giao lại sau khi shipper trả đơn).', named ? 'Tên shipper hiển thị vì tài khoản có quyền duyệt shipper.' : 'Tên shipper ẩn: tài khoản không có quyền duyệt shipper.'],
    };
  }

  async #shopAccount(context: TransactionContext, shopId: string, period: Period, basis: ReportBasis, limit: number): Promise<Report> {
    const shop = await this.shops.snapshotOfShop(context, shopId);
    if (shop === undefined) {
      throw new AppError('SHOP_NOT_FOUND');
    }
    const orders = await this.accounts.shopOrders(context, shopId, basis, period.fromMs, period.toMs, limit + 1);
    const totals = orders.length <= limit ? shopTotalsOf(orders) : await this.accounts.shopOrderTotals(context, shopId, basis, period.fromMs, period.toMs);
    const arrearsVnd = await this.accounts.shopArrears(context, shopId);
    const settlements = await this.accounts.shopSettlements(context, shopId, period.fromMs, period.toMs, limit + 1);
    return {
      kind: 'shops',
      title: `${REPORT_TITLE.shops}: ${shop.name}`,
      basisLabel: basis === 'created' ? 'Theo ngày tạo đơn (khác ended_at của app quán)' : 'Theo ngày kết thúc đơn',
      accountLabel: `Quán ${shop.name} (${shopId})`,
      accountToken: shopId.slice(0, 8),
      summary: [
        { key: 'orders', label: 'Số đơn trong kỳ', value: totals.orders, format: 'count' },
        { key: 'completed', label: 'Đơn hoàn tất', value: totals.completed, format: 'count' },
        { key: 'received', label: 'Tiền quán nhận (tiền hàng đơn hoàn tất)', value: totals.completedItemsVnd, format: 'vnd', note: 'Cùng cách tính với doanh thu quán trong app quán' },
        { key: 'platform_fee', label: 'Phí nền tảng của các đơn trong kỳ', value: totals.platformFeeVnd, format: 'vnd', note: 'Từ bảng phí phát sinh theo đơn của ví quán' },
        { key: 'arrears', label: 'Công nợ phí nền tảng hiện tại', value: arrearsVnd, format: 'vnd', note: arrearsVnd === null ? 'Quán chưa có ví phí' : 'Trạng thái hiện tại, không theo kỳ' },
      ],
      columns: [
        { key: 'code', label: 'Mã đơn', format: 'text' },
        { key: 'created', label: 'Tạo lúc (giờ Việt Nam)', format: 'text' },
        { key: 'ended', label: 'Kết thúc lúc (giờ Việt Nam)', format: 'text' },
        { key: 'status', label: 'Trạng thái', format: 'text' },
        { key: 'items', label: 'Tiền hàng', format: 'vnd' },
        { key: 'ship_fee', label: 'Phí ship (delivery hoàn tất)', format: 'vnd' },
        { key: 'platform_fee', label: 'Phí nền tảng', format: 'vnd' },
        { key: 'received', label: 'Tiền quán nhận', format: 'vnd' },
      ],
      rows: orders.slice(0, limit).map((o) => ({ cells: [o.code, o.createdAt, o.endedAt, o.status, o.itemsVnd, o.shipFeeVnd, o.platformFeeVnd, o.status === 'COMPLETED' ? o.itemsVnd : null] })),
      extra: {
        title: 'Đối soát công nợ phí nền tảng theo tháng chốt',
        columns: [
          { key: 'month', label: 'Tháng phí', format: 'text' },
          { key: 'accrued', label: 'Phí phát sinh', format: 'vnd' },
          { key: 'arrears_in', label: 'Nợ kỳ trước chuyển sang', format: 'vnd' },
          { key: 'from_main', label: 'Trừ từ ví chính', format: 'vnd' },
          { key: 'from_promo', label: 'Trừ từ khuyến mãi', format: 'vnd' },
          { key: 'arrears_out', label: 'Nợ chuyển sang kỳ sau', format: 'vnd' },
          { key: 'settled', label: 'Chốt lúc (giờ Việt Nam)', format: 'text' },
        ],
        rows: settlements.slice(0, limit).map((s) => ({ cells: [s.month, s.accruedVnd, s.arrearsInVnd, s.fromMainVnd, s.fromPromoVnd, s.arrearsOutVnd, s.settledAt] })),
      },
      truncated: orders.length + settlements.length > limit,
      notes: ['Chỉ gồm dữ liệu của đúng một quán.', 'Mốc thời gian của cột "Tiền quán nhận" theo ngày tạo đơn (khi chọn mốc tạo), khác với ended_at mà app quán dùng cho doanh thu.', 'Tiền hàng lấy từ đơn; phí ship từ delivery hoàn tất của đơn; phí nền tảng từ phí phát sinh theo đơn; bảng đối soát lấy các lần chốt phí trong kỳ.'],
    };
  }

  async #shipperAccount(context: TransactionContext, driverId: string, period: Period, limit: number): Promise<Report> {
    const identity = (await this.drivers.identitiesOf(context, [driverId])).get(driverId);
    if (identity === undefined) {
      throw new AppError('DRIVER_NOT_FOUND');
    }
    const lines = await this.accounts.shipperAssignments(context, driverId, period.fromMs, period.toMs, limit + 1);
    const ledger = await this.wallets.driverLedger(context, driverId, period.fromMs, period.toMs, limit + 1);
    const totals = lines.length <= limit ? shipperTotalsOf(lines) : await this.accounts.shipperTotals(context, driverId, period.fromMs, period.toMs);
    const sums = ledger.length <= limit ? ledgerSumsOf(ledger) : await this.wallets.driverLedgerSums(context, driverId, period.fromMs, period.toMs);
    const commissions = await this.wallets.commissionDebits(context, lines.slice(0, limit).map((line) => line.assignmentId));
    return {
      kind: 'shippers',
      title: `${REPORT_TITLE.shippers}: ${identity.shipperCode}`,
      basisLabel: 'Theo ngày shipper nhận đơn; sổ cái theo ngày ghi sổ',
      accountLabel: `Shipper ${identity.shipperCode}`,
      accountToken: identity.shipperCode,
      summary: [
        { key: 'accepted', label: 'Lần nhận đơn trong kỳ', value: totals.accepted, format: 'count' },
        { key: 'completed', label: 'Giao thành công', value: totals.completed, format: 'count' },
        { key: 'fees', label: 'Phí ship các chuyến thành công', value: totals.completedFeeVnd, format: 'vnd' },
        { key: 'commission', label: 'Phí nền tảng đã thu (sổ cái trong kỳ)', value: sums.commissionVnd, format: 'vnd', note: 'Theo ngày ghi sổ, không phải theo ngày nhận đơn' },
        { key: 'topup', label: 'Nạp phí dịch vụ', value: sums.topupVnd, format: 'vnd' },
        { key: 'withdrawal', label: 'Hoàn (rút) đã xong', value: sums.withdrawalVnd, format: 'vnd' },
        { key: 'adjustment', label: 'Điều chỉnh (ròng)', value: sums.adjustmentNetVnd, format: 'signed-vnd' },
      ],
      columns: [
        { key: 'code', label: 'Mã delivery', format: 'text' },
        { key: 'accepted', label: 'Nhận lúc (giờ Việt Nam)', format: 'text' },
        { key: 'ended', label: 'Kết thúc lúc (giờ Việt Nam)', format: 'text' },
        { key: 'status', label: 'Trạng thái', format: 'text' },
        { key: 'fee', label: 'Phí ship', format: 'vnd' },
        { key: 'commission', label: 'Phí nền tảng đã thu', format: 'vnd' },
      ],
      rows: lines.slice(0, limit).map((l) => ({ cells: [l.deliveryCode, l.acceptedAt, l.endedAt, l.status, l.feeVnd, commissions.get(l.assignmentId) ?? null] })),
      extra: {
        title: 'Sổ cái phí dịch vụ (nạp, hoàn, phí nền tảng, điều chỉnh)',
        columns: [
          { key: 'at', label: 'Ghi sổ lúc (giờ Việt Nam)', format: 'text' },
          { key: 'kind', label: 'Loại', format: 'text' },
          { key: 'delta', label: 'Số tiền', format: 'signed-vnd' },
          { key: 'balance', label: 'Số dư sau', format: 'vnd' },
        ],
        rows: ledger.slice(0, limit).map((e) => ({ cells: [e.createdAt, LEDGER_KIND_LABEL[e.kind] ?? e.kind, e.deltaVnd, e.balanceAfterVnd] })),
      },
      truncated: lines.length + ledger.length > limit,
      notes: ['Chỉ gồm dữ liệu của đúng một shipper.', 'Không có họ tên shipper trong báo cáo theo tài khoản.', 'Phí ship từ delivery; phí nền tảng, nạp, hoàn và điều chỉnh từ sổ cái phí dịch vụ.'],
    };
  }

  async #quality(context: TransactionContext, period: Period, rights: AdminRights): Promise<Report> {
    const q = await this.deliveries.quality(context, period.fromMs, period.toMs);
    const complaints = await this.feedback.unhandledComplaints(context, rights.feedbackViewScope);
    return {
      kind: 'quality',
      title: REPORT_TITLE.quality,
      basisLabel: 'Hồ sơ hàng theo ngày mở; delivery theo ngày tạo; lần nhận theo ngày nhận; phản ánh chưa xử lý là trạng thái hiện tại',
      summary: [
        { key: 'custody_open', label: 'Giao thất bại còn xử lý hàng', value: q.custodyOpen, format: 'count', link: { from: period.fromDay, to: period.toDay, group: 'custody_open' } },
        { key: 'stopped', label: 'Ngừng tìm, chưa gọi lại', value: q.stoppedNotRecalled, format: 'count', link: { from: period.fromDay, to: period.toDay, group: 'stopped' } },
        { key: 'accepted', label: 'Lần nhận đơn', value: q.assignmentsAccepted, format: 'count' },
        { key: 'shipper_releases', label: 'Shipper trả đơn', value: q.shipperReleases, format: 'count' },
        { key: 'admin_releases', label: 'Admin giải phóng shipper', value: q.adminReleases, format: 'count' },
        { key: 'avg_accept', label: 'Thời gian trung bình đến khi có shipper nhận', value: q.avgSecondsToAccept, format: 'seconds', note: q.avgSecondsToAccept === null ? 'Chưa có delivery nào được nhận trong kỳ' : `Trên ${String(q.acceptedDeliveries)} delivery đã có shipper nhận` },
        { key: 'complaints', label: 'Phản ánh chưa xử lý (hiện tại)', value: complaints, format: 'count', },
      ],
      columns: [
        { key: 'reason', label: 'Lý do giao thất bại', format: 'text' },
        { key: 'count', label: 'Số hồ sơ', format: 'count' },
      ],
      rows: q.failureReasons.map((r) => ({ cells: [r.reason, r.count] })),
      truncated: false,
      notes: ['Chỉ tính những gì hệ thống đã ghi; không suy ra chất lượng từ trạng thái giao hàng.'],
    };
  }

  async #money(context: TransactionContext, period: Period, limit: number): Promise<Report> {
    const ledger = await this.wallets.ledgerPeriod(context, period.fromMs, period.toMs);
    const days = await this.wallets.ledgerByDay(context, period.fromMs, period.toMs);
    const totals = await this.wallets.totals(context);
    const pending = await this.wallets.pendingTopups(context);
    const recon = await this.wallets.reconciliation(context);
    const withdrawals = await this.wallets.openWithdrawals(context);
    return {
      kind: 'money',
      title: REPORT_TITLE.money,
      basisLabel: 'Theo ngày ghi sổ cái (ledger M04); số dư và yêu cầu chờ là trạng thái hiện tại',
      summary: [
        { key: 'topup', label: 'Nạp phí dịch vụ đã duyệt', value: ledger.topupVnd, format: 'vnd', note: 'Tiền nạp là tiền ký quỹ của shipper, không phải doanh thu' },
        { key: 'commission', label: 'Phí nền tảng đã thu', value: ledger.commissionVnd, format: 'vnd', note: `${String(ledger.commissionEntries)} dòng sổ cái` },
        { key: 'adjustment', label: 'Điều chỉnh / hoàn (ròng)', value: ledger.adjustmentNetVnd, format: 'signed-vnd', note: `${String(ledger.adjustmentEntries)} dòng sổ cái` },
        { key: 'withdrawal', label: 'Yêu cầu hoàn đã xong', value: ledger.withdrawalVnd, format: 'vnd', note: `${String(ledger.withdrawalEntries)} dòng sổ cái` },
        { key: 'withdrawal_pending', label: 'Yêu cầu hoàn chờ xử lý', value: withdrawals.pending, format: 'count', note: `${String(withdrawals.processing)} đang chuyển khoản` },
        { key: 'withdrawal_unknown', label: 'Yêu cầu hoàn chưa rõ kết quả', value: withdrawals.unknownOutcome, format: 'count', note: `${withdrawals.unknownOutcomeVnd.toLocaleString('vi-VN')} đ: không tính là đã chi cũng không tính là chưa chi` },
        { key: 'balance', label: 'Tổng số dư phí dịch vụ (hiện tại)', value: totals.balanceVnd, format: 'vnd' },
        { key: 'held', label: 'Đang giữ (hold)', value: totals.heldVnd, format: 'vnd' },
        { key: 'available', label: 'Khả dụng', value: totals.availableVnd, format: 'vnd' },
        { key: 'pending_topups', label: 'Yêu cầu nạp chờ xử lý', value: pending.count, format: 'count', note: `${pending.requestedVnd.toLocaleString('vi-VN')} đ đã yêu cầu` },
        { key: 'recon_ledger', label: 'Đối soát: tổng sổ cái (mọi thời điểm)', value: recon.ledgerSumVnd, format: 'vnd' },
        { key: 'recon_wallets', label: 'Đối soát: tổng số dư phí dịch vụ', value: recon.walletBalanceVnd, format: 'vnd' },
        { key: 'recon_diff', label: 'Đối soát: chênh lệch (phải bằng 0)', value: recon.differenceVnd, format: 'signed-vnd', note: recon.differenceVnd === 0 ? 'Khớp' : 'KHÔNG KHỚP: cần kiểm tra ngay' },
      ],
      columns: [
        { key: 'day', label: 'Ngày ghi sổ', format: 'text' },
        { key: 'topup', label: 'Nạp phí dịch vụ', format: 'vnd' },
        { key: 'commission', label: 'Phí nền tảng', format: 'vnd' },
        { key: 'adjustment', label: 'Điều chỉnh (ròng)', format: 'signed-vnd' },
        { key: 'withdrawal', label: 'Yêu cầu hoàn', format: 'vnd' },
      ],
      rows: days.slice(0, limit).map((d) => ({ cells: [d.day, d.topupVnd, d.commissionVnd, d.adjustmentNetVnd, d.withdrawalVnd] })),
      truncated: days.length > limit,
      notes: [
        'Phí nền tảng, hoàn và điều chỉnh lấy từ sổ cái phí dịch vụ M04; không suy ra tiền đã thu từ trạng thái giao hàng.',
        'Tiền hàng và phí ship giữa các bên không phải doanh thu nền tảng; nạp phí dịch vụ không phải doanh thu.',
      ],
    };
  }
}
