import 'package:flutter/foundation.dart';

import '../account/models.dart';
import 'menu_models.dart';
import 'availability_refresh.dart';

enum PublicLoad { idle, loading, ready, notFound, unavailable, failed, notConnected }

class PublicShopController extends ChangeNotifier {
  PublicShopController({required this.api, required this.shopId});

  late final AvailabilityRefresh freshness = AvailabilityRefresh(refresh: load, invalidate: () {
    _stale = true;
    _notify();
  });
  final PublicShopApi api;
  final String shopId;

  PublicLoad _state = PublicLoad.idle;
  ShopMenuView? _view;
  bool _stale = false;
  bool _disposed = false;
  bool _loading = false;

  PublicLoad get state => _state;
  ShopMenuView? get view => _view;

  bool get stale => _stale;

  Future<void> load() async {
    if (_loading) {
      return;
    }
    _loading = true;
    if (_view == null) {
      _state = PublicLoad.loading;
      _notify();
    }
    try {
      _view = await api.load(shopId);
      _state = PublicLoad.ready;
      _stale = false;
      freshness.arm(_view!.nextRefreshMs);
    } on FeatureNotConnected {
      _stale = _view != null;
      freshness.failed();
      _state = _view == null ? PublicLoad.notConnected : _state;
    } on AuthFailure catch (failure) {
      freshness.failed();
      if (failure.code == 'SHOP_NOT_FOUND') {
        _view = null;
        _state = PublicLoad.notFound;
      } else if (failure.code == 'SHOP_UNAVAILABLE') {
        _view = null;
        _state = PublicLoad.unavailable;
      } else if (_view != null) {
        _stale = true;
      } else {
        _state = PublicLoad.failed;
      }
    } finally {
      _loading = false;
      _notify();
    }
  }

  @override
  void dispose() {
    _disposed = true;
    freshness.dispose();
    super.dispose();
  }

  void _notify() {
    if (!_disposed) {
      notifyListeners();
    }
  }
}
