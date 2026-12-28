import { Inject, Injectable } from '@nestjs/common';
import { BACKUP_POLICY } from '../admin-operations/admin-operations-service';
import { AdminRightsReader } from '../admin-m12/admin-rights';
import { setBusinessLockTimeout } from '../admin-provisioning/admin-provisioning-locks';
import { AdminSystemActor } from '../admin-provisioning/admin-system-actor';
import { APP_CONFIG, AppConfig } from '../../platform/config/app-config';
import { SEARCH_MINUTES } from '../../orders-delivery/delivery/delivery-constants';
import { LOCATION_LIVE_SECONDS, LOCATION_MAX_ACCURACY_M, LOCATION_STALE_SECONDS } from '../../orders-delivery/delivery/delivery-constants';
import { CommissionPolicyRepository } from '../../finance/wallet/commission-policy-repository';
import { FEE_ANSWER_MINUTES_KEY, OrderParametersRepository } from '../../orders-delivery/shipping-policy/fee-answer-parameter';
import { ShipperWalletParametersRepository } from '../../orders-delivery/driver/shipper-wallet-parameters';
import { JsonObject } from '../../platform/idempotency/idempotency-executor';
import { NotificationRepository } from '../../notifications/notification-repository';
import { SHIPPER_SEARCH_RADIUS_M } from '../../orders-delivery/shipping-policy/shipping-eligibility';
import { EligibilityParametersRepository } from '../../orders-delivery/shipping-policy/eligibility-parameters-repository';
import { ShippingFeePolicyRepository } from '../../orders-delivery/shipping-policy/shipping-fee-policy-repository';
import { OtpPolicyRepository } from '../../accounts/auth/otp-policy-repository';
import { EINVOICE_KEYS, MENU_MODERATION_KEYS, MARKET_KEYS, RANKING_KEYS, REMEMBER_PHONE_KEYS, ZALO_ORDERING_KEYS } from '../system-settings/system-settings-constants';
import { SystemSettingsRepository } from '../system-settings/system-settings-repository';
import { TransactionManager } from '../../platform/transaction/transaction-manager';
import { AdminConfigRepository, CONFIG_AUDIT_ACTIONS, ConfigGroupKey } from './admin-config-repository';

const iso = (ms: number | null): string | null => (ms === null ? null : new Date(ms).toISOString());

interface Value {
  readonly key: string;
  readonly label: string;
  readonly value: number | boolean | string;
  readonly unit?: string;
}

@Injectable()
export class AdminConfigService {
  readonly #lockTimeoutMs: number;

  constructor(
    private readonly transactions: TransactionManager,
    private readonly actor: AdminSystemActor,
    private readonly rights: AdminRightsReader,
    private readonly settings: SystemSettingsRepository,
    private readonly otpPolicy: OtpPolicyRepository,
    private readonly wallet: ShipperWalletParametersRepository,
    private readonly commissionPolicy: CommissionPolicyRepository,
    private readonly eligibility: EligibilityParametersRepository,
    private readonly fees: ShippingFeePolicyRepository,
    private readonly orderParameters: OrderParametersRepository,
    private readonly notifications: NotificationRepository,
    private readonly history: AdminConfigRepository,
    @Inject(APP_CONFIG) private readonly appConfig: AppConfig,
  ) {
    this.#lockTimeoutMs = appConfig.idempotency.businessLockTimeoutMs;
  }

  async groups(sessionToken: string | undefined): Promise<JsonObject> {
    const known = await this.actor.precheck(sessionToken, { required: false });
    return this.transactions.withTransaction(async (context): Promise<JsonObject> => {
      await setBusinessLockTimeout(context, this.#lockTimeoutMs);
      const rights = await this.rights.read(context, known);
      const settings = await this.settings.readAll(context);
      const market = await this.settings.readAll(context, MARKET_KEYS);
      const ranking = await this.settings.readAll(context, RANKING_KEYS);
      const rememberPhone = await this.settings.readAll(context, REMEMBER_PHONE_KEYS);
      const menuModeration = await this.settings.readAll(context, MENU_MODERATION_KEYS);
      const zaloOrdering = await this.settings.readAll(context, ZALO_ORDERING_KEYS);
      const einvoice = await this.settings.readAll(context, EINVOICE_KEYS);
      const otpPolicy = await this.otpPolicy.read(context);
      const walletRows = await this.wallet.readAll(context);
      const eligibility = await this.eligibility.read(context);
      const fee = await this.fees.active(context);
      const orderRows = await this.orderParameters.readAll(context);
      const commission = await this.commissionPolicy.current(context);
      const notification = await this.notifications.readConfig(context);
      const maxMs = (values: ReadonlyArray<number | null>): number | null => values.reduce<number | null>((best, value) => (value === null ? best : best === null || value > best ? value : best), null);
      const group = (key: ConfigGroupKey | 'map_gps' | 'storage_backup', title: string, owner: string, version: number | null, updatedAtMs: number | null, values: readonly Value[], fixed: readonly Value[], edit: JsonObject | null): JsonObject => ({
        key,
        title,
        owner,
        version,
        updated_at: iso(updatedAtMs),
        values: values.map((value) => ({ ...value })),
        fixed_rules: fixed.map((value) => ({ ...value })),
        edit,
      });
      const groups: JsonObject[] = [
        group(
          'security',
          'Bảo mật, OTP và chống spam',
          'M01',
          settings.reduce((sum, row) => sum + row.version, 0),
          maxMs(settings.map((row) => row.updatedAtMs)),
          [
            ...settings.map((row): Value => ({ key: row.key, label: row.key === 'otp_registration_enabled' ? 'OTP khi đăng ký' : 'OTP khi quên mật khẩu', value: row.value })),
            { key: 'cooldown_seconds', label: 'Chờ gửi lại mã OTP (chung mọi luồng và hai app)', value: otpPolicy.values.cooldown_seconds, unit: 'giây' },
            { key: 'max_wrong_attempts', label: 'Số lần nhập sai trước khi hủy luồng OTP', value: otpPolicy.values.max_wrong_attempts, unit: 'lần' },
            { key: 'phone_per_hour', label: 'Yêu cầu OTP mỗi số điện thoại / 1 giờ', value: otpPolicy.values.phone_per_hour, unit: 'lần' },
            { key: 'phone_per_day', label: 'Yêu cầu OTP mỗi số điện thoại / 24 giờ', value: otpPolicy.values.phone_per_day, unit: 'lần' },
            { key: 'ip_per_hour', label: 'Yêu cầu OTP mỗi địa chỉ IP / 1 giờ', value: otpPolicy.values.ip_per_hour, unit: 'lần' },
            { key: 'global_per_day', label: 'Tổng SMS toàn Gateway / 24 giờ', value: otpPolicy.values.global_per_day, unit: 'SMS' },
          ],
          [],
          { kind: 'OTP', system_only: true, path: '/v1/admin/system-settings/phone-verification', note: 'Hai công tắc OTP sửa ở đây. Sáu giới hạn gửi SMS OTP sửa ở Hệ thống › SMS & OTP (có hiệu lực ngay).' },
        ),
        group(
          'shipper_wallet',
          'Shipper, phí dịch vụ và phí nền tảng',
          'M03/M04',
          walletRows.reduce((sum, row) => sum + row.version, 0),
          maxMs(walletRows.map((row) => row.updatedAtMs)),
          walletRows.map((row) => ({ key: row.key, label: row.key === 'topup_min_vnd' ? 'Nạp tối thiểu mỗi yêu cầu' : 'Yêu cầu hoàn tối thiểu (tham số lịch sử, không áp dụng khi đóng hoạt động)', value: row.valueVnd, unit: 'đ' })),
          [
            { key: 'commission_vnd', label: `Phí nền tảng mỗi đơn giao thành công (chính sách phiên bản ${String(commission.version)}, sửa ở Tài chính; chốt theo từng lần nhận)`, value: Number(commission.amountVnd), unit: 'đ' },
          ],
          { kind: 'WALLET', system_only: true, path: '/v1/admin/system-settings/shipper-wallet', note: 'Mức mới áp dụng cho yêu cầu mới; yêu cầu đang xử lý giữ điều kiện đã ghi nhận.' },
        ),
        group(
          'delivery_policy',
          'Phí và điều kiện nhận / ghép đơn',
          'M06',
          eligibility.version,
          eligibility.updatedAtMs,
          [
            { key: 'external_max_deliveries', label: 'Số đơn tối đa shipper ngoài giữ cùng lúc', value: eligibility.externalMaxDeliveries, unit: 'đơn' },
            { key: 'batch_max_delay_seconds', label: 'Chậm tối đa khi ghép đơn', value: eligibility.batchMaxDelaySeconds, unit: 'giây' },
            { key: 'pickup_service_seconds', label: 'Thời gian phục vụ lấy hàng', value: eligibility.pickupServiceSeconds, unit: 'giây' },
            { key: 'handoff_service_seconds', label: 'Thời gian phục vụ giao hàng', value: eligibility.handoffServiceSeconds, unit: 'giây' },
            { key: 'fee_table_version', label: 'Bảng giá đang áp dụng', value: fee === undefined ? 'Chưa có bảng giá' : `Phiên bản ${String(fee.versionNo)}` },
          ],
          [
            { key: 'search_radius_m', label: 'Bán kính tìm shipper', value: SHIPPER_SEARCH_RADIUS_M, unit: 'm' },
            { key: 'search_window_minutes', label: 'Thời gian tìm shipper', value: SEARCH_MINUTES, unit: 'phút' },
          ],
          { kind: 'ELIGIBILITY', system_only: true, path: '/v1/admin/shipping-eligibility-policy', note: 'Bảng giá mới không đổi phí đã chốt của các delivery cũ (bảng giá có trang riêng).' },
        ),
        group(
          'orders',
          'Đơn hàng',
          'M07',
          orderRows.reduce((sum, row) => sum + row.version, 0),
          maxMs(orderRows.map((row) => row.updatedAtMs)),
          orderRows.map((row) => ({ key: row.key, label: row.key === FEE_ANSWER_MINUTES_KEY ? 'Thời gian trả lời đề xuất phí' : row.key, value: row.value, unit: 'phút' })),
          [
            { key: 'search_window_minutes', label: 'Thời gian tìm shipper (thời gian trả lời không bao giờ vượt quá mốc này)', value: SEARCH_MINUTES, unit: 'phút' },
          ],
          {
            kind: 'ORDER',
            system_only: true,
            path: '/v1/admin/system-settings/order-parameters',
            note: 'Mức mới chỉ áp dụng cho đề xuất phí tạo sau khi lưu; đề xuất đang chờ giữ hạn đã ghi nhận. Hết hạn thì bỏ đề xuất, giữ mức phí trước đó và tiếp tục tìm shipper.',
          },
        ),
        group(
          'notifications',
          'Thông báo',
          'M08',
          notification.version,
          notification.updatedAtMs,
          [
            { key: 'push_enabled', label: 'Bật thông báo đẩy', value: notification.pushEnabled },
            { key: 'default_sound', label: 'Âm thanh mặc định', value: notification.defaultSound },
            { key: 'visible_days', label: 'Số ngày hiển thị trong hộp thư', value: notification.visibleDays, unit: 'ngày' },
            { key: 'purge_days', label: 'Số ngày giữ trước khi dọn', value: notification.purgeDays, unit: 'ngày' },
            { key: 'retry_max_attempts', label: 'Số lần thử gửi lại tối đa', value: notification.retryMaxAttempts, unit: 'lần' },
            { key: 'retry_base_seconds', label: 'Chờ giữa các lần thử', value: notification.retryBaseSeconds, unit: 'giây' },
          ],
          [
            { key: 'shop_reminder_minutes', label: 'Nhắc quán chưa có shipper', value: '5 và 15', unit: 'phút' },
            { key: 'pickup_reminder_minutes', label: 'Nhắc shipper chưa lấy hàng', value: 5, unit: 'phút' },
          ],
          { kind: 'NOTIFICATION', system_only: true, path: '/v1/admin/notifications/config' },
        ),
        group(
          'market',
          'Chợ cá nhân 11Food',
          '11Food',
          market.reduce((sum, row) => sum + row.version, 0),
          maxMs(market.map((row) => row.updatedAtMs)),
          market.map((row): Value => ({ key: row.key, label: row.key === 'market_enabled' ? 'Chợ cá nhân 11Food' : 'Duyệt tin trước khi đăng', value: row.value })),
          [],
          { kind: 'MARKET', system_only: true, path: '/v1/admin/system-settings/market', note: 'Bật để cho phép đăng tin và đặt hàng trên Chợ. Tắt để ngừng nhận tin và đơn mới. Đơn đã đặt vẫn được xử lý.' },
        ),
        group(
          'ranking',
          'Bảng xếp hạng (BXH) 11Food',
          'M02',
          ranking.reduce((sum, row) => sum + row.version, 0),
          maxMs(ranking.map((row) => row.updatedAtMs)),
          ranking.map((row): Value => ({ key: row.key, label: 'Bảng xếp hạng (BXH) 11Food', value: row.value })),
          [],
          { kind: 'RANKING', system_only: true, path: '/v1/admin/system-settings/ranking', note: 'Bật: app 11Food hiện tab BXH khi mở lại. Tắt: ẩn hẳn tab.' },
        ),
        group(
          'remember_phone',
          'Ghi nhớ số điện thoại đăng nhập',
          'M01',
          rememberPhone.reduce((sum, row) => sum + row.version, 0),
          maxMs(rememberPhone.map((row) => row.updatedAtMs)),
          rememberPhone.map((row): Value => ({ key: row.key, label: 'Ghi nhớ số điện thoại đăng nhập', value: row.value })),
          [],
          { kind: 'REMEMBER_PHONE', system_only: true, path: '/v1/admin/system-settings/remember-phone', note: 'Bật: app 11Food và 11Ship nhớ số điện thoại đã đăng nhập thành công và điền sẵn ở lần mở sau. Tắt: như cũ.' },
        ),
        group(
          'menu_moderation',
          'Kiểm duyệt món trước khi hiển thị',
          'M03',
          menuModeration.reduce((sum, row) => sum + row.version, 0),
          maxMs(menuModeration.map((row) => row.updatedAtMs)),
          menuModeration.map((row): Value => ({ key: row.key, label: 'Kiểm duyệt món trước khi hiển thị', value: row.value })),
          [],
          { kind: 'MENU_MODERATION', system_only: true, path: '/v1/admin/system-settings/menu-moderation', note: 'Bật: món mới và món sửa tên, ảnh, mô tả được lọc từ cấm, tự duyệt hoặc chờ Admin duyệt. Tắt: món hiện ngay như cũ; món đang chờ duyệt vẫn không hiện cho đến khi Admin xử lý.' },
        ),
        group(
          'zalo_ordering',
          'Đặt hàng qua Zalo Mini App',
          'M10',
          zaloOrdering.reduce((sum, row) => sum + row.version, 0),
          maxMs(zaloOrdering.map((row) => row.updatedAtMs)),
          zaloOrdering.map((row): Value => ({ key: row.key, label: 'Đặt hàng qua Zalo Mini App', value: row.value })),
          [],
          { kind: 'ZALO_ORDERING', system_only: true, path: '/v1/admin/system-settings/zalo-ordering', note: 'Bật: Mini App 11Food trên Zalo cho khách đăng nhập và đặt đơn COD. Tắt: Mini App chỉ cho xem quán và món; đơn đang có vẫn xử lý bình thường.' },
        ),
        group(
          'einvoice',
          'Tự xuất hóa đơn khi nạp tiền',
          'M04',
          einvoice.reduce((sum, row) => sum + row.version, 0),
          maxMs(einvoice.map((row) => row.updatedAtMs)),
          einvoice.map((row): Value => ({ key: row.key, label: 'Tự xuất hóa đơn khi nạp tiền', value: row.value })),
          [],
          { kind: 'EINVOICE', system_only: true, path: '/v1/admin/system-settings/einvoice', note: 'Bật: lần nạp tiền từ lúc bật được tự xuất hóa đơn điện tử qua SePay; chỉ bật được khi kết nối SePay, ký hiệu năm hiện tại và hạn mức đạt. Tắt: không tạo và không gửi hóa đơn mới; hóa đơn đã gửi vẫn được theo dõi đến khi có kết quả. Lần nạp trong lúc tắt không được xuất.' },
        ),
        group(
          'map_gps',
          'Bản đồ và GPS',
          'M14',
          null,
          null,
          [],
          [
            { key: 'location_live_seconds', label: 'Vị trí được coi là trực tiếp', value: LOCATION_LIVE_SECONDS, unit: 'giây' },
            { key: 'location_stale_seconds', label: 'Vị trí cũ trước khi coi là mất kết nối', value: LOCATION_STALE_SECONDS, unit: 'giây' },
            { key: 'location_max_accuracy_m', label: 'Sai số tối đa chấp nhận', value: LOCATION_MAX_ACCURACY_M, unit: 'm' },
          ],
          null,
        ),
        group(
          'storage_backup',
          'Lưu trữ và sao lưu',
          'M12-F',
          null,
          null,
          [],
          [
            { key: 'backup_daily', label: 'Chu kỳ sao lưu', value: 'Hằng ngày' },
            { key: 'backup_keep_daily', label: 'Giữ bản ngày', value: BACKUP_POLICY.keep_daily, unit: 'bản' },
            { key: 'backup_keep_weekly', label: 'Giữ bản tuần', value: BACKUP_POLICY.keep_weekly, unit: 'bản' },
            { key: 'backup_pre_migration', label: 'Bản trước migration hoặc thay đổi lớn', value: 'Có' },
            { key: 'backup_offsite', label: 'Bản sao ngoài VPS, mã hóa, giới hạn truy cập', value: 'Bắt buộc' },
            { key: 'backup_verified', label: 'Chỉ coi là thành công khi đã khôi phục thử và kiểm tra', value: 'Có' },
          ],
          null,
        ),
      ];
      return { generated_at: iso(rights.nowMs), editable: rights.isSystem, shipper_fee_enabled: this.appConfig.shipperFeeEnabled === true, shop_fee_enabled: this.appConfig.shopFeeEnabled === true, groups };
    });
  }

  async changeHistory(sessionToken: string | undefined, group: ConfigGroupKey | null, limit: number): Promise<JsonObject> {
    const known = await this.actor.precheck(sessionToken, { required: false });
    return this.transactions.withTransaction(async (context): Promise<JsonObject> => {
      await setBusinessLockTimeout(context, this.#lockTimeoutMs);
      const rights = await this.rights.read(context, known);
      const actions = group === null ? Object.keys(CONFIG_AUDIT_ACTIONS) : Object.entries(CONFIG_AUDIT_ACTIONS).filter(([, value]) => value === group).map(([action]) => action);
      const rows = await this.history.recent(context, actions, limit);
      return {
        generated_at: iso(rights.nowMs),
        items: rows.map((row) => ({ at: iso(row.atMs), group: CONFIG_AUDIT_ACTIONS[row.action], action: row.action, actor_name: row.actorName, resource_version: row.resourceVersion, metadata: row.metadata })),
      };
    });
  }
}
