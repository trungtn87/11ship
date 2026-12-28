import 'dart:async';
import 'dart:convert';
import 'package:flutter/widgets.dart';
import 'package:n11_shared/n11_shared.dart';

typedef MarketData = Map<String, dynamic>;

class MarketFailure implements Exception {
  const MarketFailure(this.code);
  final String? code;
  @override
  String toString() => switch (code) {
        'MARKET_CLOSED' => 'Chợ đang tạm đóng. Đơn đã đặt vẫn được xử lý.',
        'MARKET_STORAGE_UNAVAILABLE' =>
          'Dữ liệu Chợ tạm thời chưa sẵn sàng. Vui lòng thử lại sau.',
        'MARKET_UNAVAILABLE' =>
          'Tin đã thay đổi, hết hàng hoặc hết thời hạn. Hãy tải lại.',
        'MARKET_BANNED_TERM' => 'Tin có từ bị cấm. Hãy kiểm tra nội dung.',
        'MARKET_BLOCKED' => 'Tin đã bị quản trị viên gỡ.',
        'ORDER_OPEN_LIMIT_REACHED' =>
          'Bạn đang có 3 đơn Chợ mở. Hãy chờ xử lý trước khi đặt thêm.',
        'ORDER_RATE_LIMITED' => 'Bạn đã đạt giới hạn đặt đơn trong một giờ.',
        'AFTER_PICKUP_NO_CANCEL' =>
          'Shipper đã lấy hàng. Hãy kiểm tra lại trước khi hủy.',
        'MARKET_LIMIT' => 'Bạn đã đạt giới hạn tin đăng trong ngày.',
        'MARKET_USE_BY' =>
          'Chọn thời gian đăng ngắn hơn. Hạn dùng cần dài hơn hạn tin ít nhất 1 giờ.',
        'MARKET_ADDRESS' => 'Cần địa chỉ có ghim bản đồ trong vùng phục vụ.',
        'VERSION_CONFLICT' ||
        'DELIVERY_STATE_CONFLICT' =>
          'Thông tin đã thay đổi. Vui lòng tải lại và kiểm tra.',
        'ROUTE_UNAVAILABLE' ||
        'POLICY_NOT_CONFIGURED' ||
        'OUT_OF_PRICE_RANGE' =>
          'Chưa tính được phí giao. Vui lòng kiểm tra địa chỉ.',
        'BAD_REQUEST' =>
          'Kiểm tra lại thông tin đã nhập và giới hạn thu hộ 10 triệu đồng.',
        'INVALID_MENU_IMAGE' => 'Ảnh quá lớn hoặc không đúng định dạng.',
        'SESSION_INVALID' => 'Vui lòng đăng nhập lại.',
        _ => 'Chưa nhận được kết quả. Vui lòng thử lại hoặc kiểm tra Đơn hàng.',
      };
}

class MarketApi {
  MarketApi(this.flows);
  final AppFlows flows;
  SessionController get session => flows.session;
  bool get signed => session.status == SessionStatus.signedIn;
  String photo(String id) => Uri.parse(session.apiBaseUrl ?? '')
      .resolve('/v1/market/images/$id')
      .toString();

  Future<void> answerFee(
      String deliveryId, bool accept, MarketData body, String key) async {
    final answer = accept ? 'counter-accept' : 'counter-reject';
    final result = await session.protectedCall(
        'POST', '/v1/customers/me/deliveries/$deliveryId/fee/$answer',
        body: jsonEncode(body), idempotencyKey: key);
    if (result.status != 200) throw MarketFailure(result.errorCode);
  }

  Future<MarketData> request(String tail,
      {MarketData? body, String? key, bool guest = false}) async {
    final path = '/v1/market/$tail';
    try {
      final result = guest
          ? await session.api.transport.send('GET', path)
          : await session.protectedCall(body == null ? 'GET' : 'POST', path,
              body: body == null ? null : jsonEncode(body),
              idempotencyKey: key);
      if (result.status != 200 || result.data is! MarketData) {
        throw MarketFailure(result.errorCode);
      }
      return result.data! as MarketData;
    } on AuthFailure catch (e) {
      throw MarketFailure(e.code);
    }
  }
}

class MarketGate extends ChangeNotifier with WidgetsBindingObserver {
  MarketGate(this.api);
  final MarketApi api;
  bool enabled = false;
  bool history = false;
  bool _pendingHistory = false;
  int _round = 0;
  String? _user;
  Timer? _timer;
  bool _active = true;
  bool get showOrders => enabled || history || _pendingHistory;
  void start() {
    WidgetsBinding.instance.addObserver(this);
    api.session.addListener(_changed);
    _user = api.session.identity?.userId;
    unawaited(refresh());
    _timer = Timer.periodic(const Duration(minutes: 2), (_) {
      if (_active) unawaited(refresh());
    });
  }

  void _changed() {
    final user = api.session.identity?.userId;
    if (user != _user) {
      _user = user;
      final visible = showOrders;
      history = false;
      _pendingHistory = false;
      if (visible != showOrders) notifyListeners();
      unawaited(refresh());
    }
  }

  Future<void> refresh() async {
    final round = ++_round;
    bool next;
    try {
      next = (await api.request('config', guest: true))['enabled'] == true;
    } on Object {
      next = false;
    }
    if (round != _round) return;
    final checkHistory = !next && api.signed && !history;
    final pending = checkHistory && showOrders;
    if (next != enabled || pending != _pendingHistory) {
      enabled = next;
      _pendingHistory = pending;
      notifyListeners();
    }
    if (!checkHistory || round != _round) return;
    try {
      final exists = (await api.request('history'))['exists'];
      if (round != _round || exists is! bool) return;
      if (history != exists || _pendingHistory) {
        history = exists;
        _pendingHistory = false;
        notifyListeners();
      }
    } on Object {
      return;
    }
  }

  @override
  void didChangeAppLifecycleState(AppLifecycleState state) {
    _active = state == AppLifecycleState.resumed;
    if (_active) unawaited(refresh());
  }

  @override
  void dispose() {
    _round++;
    _timer?.cancel();
    WidgetsBinding.instance.removeObserver(this);
    api.session.removeListener(_changed);
    super.dispose();
  }
}
