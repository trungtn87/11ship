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
        'MARKET_UNAVAILABLE' =>
          'Tin đã thay đổi, hết hàng hoặc hết thời hạn. Hãy tải lại.',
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
  int _round = 0;
  String? _user;
  Timer? _timer;
  bool _active = true;
  bool get showOrders => enabled || history;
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
      history = false;
      unawaited(refresh());
    }
  }

  Future<void> refresh() async {
    final round = ++_round;
    bool next = false;
    bool keep = history;
    try {
      final result = await api.request('config', guest: true);
      next = result['enabled'] == true;
      if (!next &&
          api.signed &&
          round == _round &&
          result['enabled'] == false &&
          !keep) {
        keep = (await api.request('history'))['exists'] == true;
      }
    } on Object {
      next = false;
    }
    if (round != _round) return;
    if (next != enabled || keep != history) {
      enabled = next;
      history = keep;
      notifyListeners();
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
