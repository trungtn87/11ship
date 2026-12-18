
enum FeePayer { customer, shop }

class ShippingFeeView {
  const ShippingFeeView(
      {required this.pickupConfirmed,
      required this.dropoffChosen,
      this.distanceMeters,
      this.feeVnd,
      this.outOfPriceRange = false,
      this.agreement});

  final bool pickupConfirmed;

  final bool dropoffChosen;

  final int? distanceMeters;

  final int? feeVnd;

  final bool outOfPriceRange;

  final FeeAgreementView? agreement;

  bool get feeKnown => feeVnd != null && distanceMeters != null;
}

const int kAgreedFeeMax = 10000000;

enum FeeMode { standard, agreed }

enum FeeReason { urgent, bulky, badWeather, outsideTable, other }

String feeReasonText(FeeReason reason) => switch (reason) {
      FeeReason.urgent => 'Gấp',
      FeeReason.bulky => 'Cồng kềnh',
      FeeReason.badWeather => 'Thời tiết xấu',
      FeeReason.outsideTable => 'Ngoài bảng giá',
      FeeReason.other => 'Khác',
    };

enum AgreementState { proposed, countered, awaitingCustomer, accepted, declined, expired, locked }

class FeeAgreementView {
  const FeeAgreementView({
    required this.mode,
    required this.state,
    required this.payer,
    this.baseFeeVnd,
    this.reason,
    this.reasonNote,
    this.proposedFeeVnd,
    this.counterFeeVnd,
    this.finalFeeVnd,
    this.expiresAt,
  });

  final FeeMode mode;
  final AgreementState state;
  final FeePayer payer;
  final int? baseFeeVnd;
  final FeeReason? reason;
  final String? reasonNote;
  final int? proposedFeeVnd;
  final int? counterFeeVnd;

  final int? finalFeeVnd;
  final DateTime? expiresAt;
}

class EligibilityView {
  const EligibilityView(
      {required this.eligible, this.reasonCodes = const <String>[]});

  final bool eligible;
  final List<String> reasonCodes;
}

class OrderOfferView {
  const OrderOfferView({
    required this.orderRef,
    required this.shopName,
    required this.pickupArea,
    required this.dropoffArea,
    required this.eligibility,
    this.distanceToShopMeters,
    this.goodsVnd,
    this.shipFeeVnd,
    this.agreement,
  });

  final String orderRef;
  final String shopName;

  final String pickupArea;
  final String dropoffArea;
  final int? distanceToShopMeters;
  final int? goodsVnd;

  final int? shipFeeVnd;
  final EligibilityView eligibility;

  final FeeAgreementView? agreement;
}

class BatchAttempt {
  const BatchAttempt(
      {required this.label,
      required this.ok,
      this.etaAfter,
      this.addedDelaySeconds,
      this.reasonCode});

  final String label;
  final bool ok;

  final DateTime? etaAfter;

  final int? addedDelaySeconds;
  final String? reasonCode;
}

class BatchEvaluationView {
  const BatchEvaluationView(
      {required this.orderRef,
      required this.originalEta,
      required this.maxDelaySeconds,
      required this.attempts});

  final String orderRef;
  final DateTime originalEta;
  final int maxDelaySeconds;
  final List<BatchAttempt> attempts;
}

String m06ReasonText(String code) => switch (code) {
      'DRIVER_NOT_ACTIVE' => 'Hồ sơ shipper chưa được duyệt hoặc đang bị khóa.',
      'DRIVER_NOT_ACCEPTING' => 'Bạn đang tắt nhận đơn.',
      'DRIVER_BANK_NOT_VERIFIED' => 'Tài khoản ngân hàng chưa được xác minh.',
      'DELIVERY_NOT_AVAILABLE' =>
        'Đơn này đã có người nhận hoặc không còn tìm shipper.',
      'DELIVERY_SEARCH_EXPIRED' => 'Đơn đã hết thời gian tìm shipper.',
      'LOCATION_UNAVAILABLE' => 'Chưa có vị trí hợp lệ của bạn.',
      'LOCATION_STALE' => 'Vị trí của bạn đã cũ. Hãy bật định vị và thử lại.',
      'SHOP_LOCATION_MISSING' => 'Chưa có vị trí quán để tính khoảng cách.',
      'OUT_OF_SEARCH_RADIUS' => 'Bạn ở ngoài bán kính nhận đơn (3 km).',
      'ACTIVE_LIMIT_REACHED' =>
        'Bạn đã đạt số đơn tối đa được phép nhận cùng lúc.',
      'WALLET_UNAVAILABLE' => 'Chưa đọc được số dư phí dịch vụ.',
      'BALANCE_TOO_LOW' => 'Số dư phí dịch vụ khả dụng chưa đủ để nhận đơn này.',
      'DEPENDENCY_NOT_READY' => 'Hệ thống nhận đơn chưa sẵn sàng.',
      'ROUTE_DATA_UNAVAILABLE' =>
        'Chưa tính được tuyến đường, nên chưa thể ghép đơn.',
      'ROUTE_STALE' => 'Dữ liệu tuyến đã cũ. Hãy kiểm tra lại.',
      'BATCH_ORDER_DATA_MISSING' =>
        'Thiếu tọa độ hoặc ETA của đơn, nên không ghép được.',
      'BATCH_DELAY_EXCEEDED' =>
        'Ghép đơn này sẽ làm đơn đang giao chậm quá giới hạn cho phép.',
      'BATCH_BUDGET_EXCEEDED' =>
        'Chưa đánh giá xong việc ghép đơn. Hãy thử lại.',
      _ => 'Chưa đủ điều kiện nhận đơn này.',
    };
