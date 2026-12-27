import '../address_change/address_change_models.dart' show AddressFeePreview;
import '../m07/m07_source.dart';
import 'own_shop.dart';
import 'm10_models.dart';
import 'order_chat_models.dart';

String m10FailureText(M07Failure failure) => _m10FailureText(failure);

String _m10FailureText(M07Failure failure) {
  switch (failure.code) {
    case 'ORDER_NOT_FOUND':
      return 'Không tìm thấy đơn này.';
    case 'ORDER_EDIT_LOCKED':
      return 'Quán đã xác nhận đơn. Bạn vui lòng liên hệ quán để thay đổi.';
    case 'ORDER_STATE_CONFLICT' || 'VERSION_CONFLICT':
      return 'Đơn vừa thay đổi. Đã tải lại, hãy kiểm tra rồi thử lại.';
    case 'ORDER_CART_CHANGED':
      return 'Giá hoặc món đã thay đổi. Hãy kiểm tra lại giỏ rồi gửi lại.';
    case 'ORDER_QUOTE_CHANGED':
      return 'Quãng đường hoặc phí giao vừa thay đổi. Hãy xem báo giá mới rồi xác nhận lại.';
    case 'ORDER_SHOP_NOT_OPEN':
      return 'Quán chưa nhận đơn lúc này. Hãy chọn giờ hẹn hoặc quay lại sau.';
    case 'ORDER_SCHEDULE_INVALID':
      return 'Giờ hẹn chưa phù hợp với lịch hoạt động của quán.';
    case 'ORDER_ADDRESS_INVALID':
      return 'Địa chỉ giao không còn dùng được. Hãy chọn lại địa chỉ.';
    case 'ORDER_OPEN_LIMIT_REACHED':
      return 'Bạn đang có nhiều đơn chưa hoàn tất. Vui lòng chờ các đơn hiện tại xong rồi đặt thêm.';
    case 'ORDER_RATE_LIMITED':
      return 'Bạn đặt đơn quá nhanh. Vui lòng thử lại sau ít phút.';
    case 'ORDER_EMPTY':
      return 'Đơn không còn món nào nên chưa xác nhận được.';
    case 'ORDER_CHANGE_REASON_REQUIRED':
      return 'Đơn đã được chỉnh nên cần ghi lý do khi xác nhận.';
    case 'ORDER_OWN_SHOP':
      return kOwnShopText;
    case 'ORDER_CART_OTHER_SHOP':
      return 'Giỏ đang có món của quán khác.';
    case 'AFTER_PICKUP_NO_CANCEL':
      return 'Shipper đã lấy hàng nên quán không hủy đơn món được nữa. Chỉ khách đặt đơn mới hủy được; hãy gọi khách để thống nhất.';
    case 'CANCEL_NOT_ALLOWED':
      return 'Sau khi shipper lấy hàng, chỉ người tạo đơn mới hủy được.';
    case 'FEE_REQUIRED':
      return 'Chưa tính được phí giao tự động. Hãy nhập mức phí đề xuất cho shipper rồi gọi lại.';
    case 'RECALL_BLOCKED_GOODS_OUT':
      return 'Hàng chưa về quán hoặc chưa được xử lý nên chưa thực hiện được.';
    case 'SHOP_PROFILE_INCOMPLETE':
      return 'Quán chưa có vị trí lấy hàng. Hãy hoàn tất hồ sơ quán.';
    case 'DELIVERY_STATE_CONFLICT':
      return 'Yêu cầu giao vừa thay đổi. Đã tải lại, hãy kiểm tra rồi thử lại.';
    case 'ROLE_NOT_AVAILABLE':
      return 'Tài khoản chưa có quyền dùng chức năng này.';
  }
  return failure.message;
}

enum CustomerScope { processing, scheduled, history }

class AgreedFeeProposal {
  const AgreedFeeProposal({required this.reasonCode, this.reasonNote, required this.amountVnd});

  final String reasonCode;
  final String? reasonNote;
  final int amountVnd;

  Map<String, Object?> toJson() => <String, Object?>{'reason_code': reasonCode, if (reasonNote != null && reasonNote!.trim().isNotEmpty) 'reason_note': reasonNote!.trim(), 'amount_vnd': amountVnd};
}

class LineEdit {
  const LineEdit({required this.lineId, this.quantity, this.priceVnd, this.remove = false});

  final String lineId;
  final int? quantity;
  final int? priceVnd;
  final bool remove;

  Map<String, Object?> toJson() => <String, Object?>{'line_id': lineId, if (remove) 'remove': true, if (!remove && quantity != null) 'quantity': quantity, if (!remove && priceVnd != null) 'unit_price_vnd': priceVnd};
}

abstract class CustomerOrderSource {
  const CustomerOrderSource();

  OrderChatApi? get chat => null;

  bool get isSample;

  Future<CartView?> cart();
  Future<CartView?> saveCart({required String shopId, required List<DraftLine> lines, String? note});
  Future<void> clearCart();
  Future<CheckoutPreview> preview(CheckoutDraft draft);

  Future<OrderView> place(CheckoutDraft draft, {required CheckoutPreview preview, required String clientRef, required String key});

  Future<OrderView?> lookup(String clientRef);
  Future<List<OrderSummary>> list(CustomerScope scope);
  Future<OrderView> get(String id);
  Future<OrderView> cancel(String id, {String? reason, required int expectedVersion, required String key});

  Future<OrderView> editOrder(String id, CheckoutDraft draft, {required CheckoutPreview preview, required int expectedVersion, required String key}) => Future<OrderView>.error(UnsupportedError('editOrder'));

  Future<List<EditDish>> editMenu(String id) async => const <EditDish>[];

  Future<OrderView> cancelAfterPickup(String id, {required String reason, required int expectedVersion, required String key});

  Future<OrderView> decideFee(String id, {required bool accept, required int deliveryVersion, int? expectedFeeVnd, String? deliveryId, required String key});
  Future<ReorderResult> reorder(String id, {required bool replaceCart, required String key});
  Future<OrderView> requestAddressChange(
    String id, {
    required String recipientName,
    required String recipientPhone,
    required String addressText,
    double? lat,
    double? lng,
    String? note,
    int? seenFeeVnd,
    required int expectedVersion,
    required String key,
  }) => throw UnimplementedError();
  Future<AddressFeePreview?> previewAddressChange(
    String id, {
    required String recipientName,
    required String recipientPhone,
    required String addressText,
    required double lat,
    required double lng,
    String? note,
    required int expectedVersion,
  }) async => null;
  Future<OrderView> cancelAddressChange(
    String id, {
    required int expectedVersion,
    required String key,
    String? changeRequestId,
  }) => throw UnimplementedError();
}

abstract class ShopOrderSource {
  const ShopOrderSource();

  OrderChatApi? get chat => null;

  bool get isSample;

  Future<OrderList> list({required String filter, String query = '', DateTime? from, DateTime? to});

  Future<OrderList> listPage({required String filter, String query = '', DateTime? from, DateTime? to, int offset = 0}) => list(filter: filter, query: query, from: from, to: to);
  Future<OrderView> get(String id);
  Future<OrderView> edit(String id, {required List<LineEdit> changes, required int expectedVersion, required String key});
  Future<OrderView> confirm(String id, {String? changeReason, required int expectedVersion, required String key});
  Future<OrderView> reject(String id, {required String reason, required int expectedVersion, required String key});

  Future<OrderView> callShipper(String id, {required String feePayer, AgreedFeeProposal? agreedFee, required int expectedVersion, required String key});
  Future<OrderView> cancel(String id, {required String reason, required int expectedVersion, required String key});
  Future<OrderView> closeNotCompleted(String id, {required String reason, required int expectedVersion, required String key});

  Future<void> resolveCustody(String deliveryId, {required String resolution, String? note, required String key});
  Future<OrderView> decideAddressChange(
    String id, {
    required bool accept,
    String? reason,
    required int expectedVersion,
    required String key,
    String? changeRequestId,
  }) => throw UnimplementedError();
}
