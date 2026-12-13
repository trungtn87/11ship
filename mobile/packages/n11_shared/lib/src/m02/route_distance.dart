import 'dart:async';

import 'package:flutter/foundation.dart';

import '../flows/location.dart';
import '../m13/m13_ops.dart' show OpsClient;
import 'discovery_models.dart';

enum RouteDistanceKind { noPosition, loading, route, unavailable }

@immutable
class RouteDistance {
  const RouteDistance._(this.kind, this.meters);

  static const RouteDistance noPosition = RouteDistance._(RouteDistanceKind.noPosition, null);
  static const RouteDistance loading = RouteDistance._(RouteDistanceKind.loading, null);
  static const RouteDistance unavailable = RouteDistance._(RouteDistanceKind.unavailable, null);
  const RouteDistance.route(int this.meters) : kind = RouteDistanceKind.route;

  final RouteDistanceKind kind;
  final int? meters;

  static String text(int meters) {
    if (meters < 100) return '$meters m';
    return '${(meters / 1000).toStringAsFixed(1).replaceAll('.', ',')} km';
  }
}

class _Entry {
  _Entry(this.meters, this.at);

  final int? meters;
  final DateTime at;
}

class RouteDistanceController extends ChangeNotifier {
  RouteDistanceController({
    required this.api,
    this.ttl = const Duration(minutes: 10),
    this.failureBackoff = const Duration(minutes: 1),
    this.maxPerRequest = 20,
    this.maxShops = 60,
    DateTime Function()? clock,
  }) : _clock = clock ?? DateTime.now;

  final DiscoveryApi api;
  final Duration ttl;
  final Duration failureBackoff;
  final int maxPerRequest;
  final int maxShops;
  final DateTime Function() _clock;

  final Map<String, _Entry> _known = <String, _Entry>{};
  final Set<String> _inFlight = <String>{};
  int _epoch = 0;
  bool _disposed = false;
  Future<void>? _running;
  int requests = 0;

  static String originKey(LocationFix fix) => '${fix.latitude.toStringAsFixed(3)},${fix.longitude.toStringAsFixed(3)}';

  String _key(ShopCardData shop, LocationFix fix) => '${shop.shopId}|${shop.latitude},${shop.longitude}|${originKey(fix)}';

  RouteDistance of(ShopCardData shop, LocationFix? fix) {
    if (fix == null) return RouteDistance.noPosition;
    if (shop.latitude == null || shop.longitude == null) return RouteDistance.unavailable;
    final String key = _key(shop, fix);
    final _Entry? entry = _known[key];
    if (entry != null && _fresh(entry)) {
      return entry.meters == null ? RouteDistance.unavailable : RouteDistance.route(entry.meters!);
    }
    return RouteDistance.loading;
  }

  bool _fresh(_Entry entry) => _clock().difference(entry.at) < (entry.meters == null ? failureBackoff : ttl);

  void reset() {
    _epoch++;
    _known.clear();
    _inFlight.clear();
    _notify();
  }

  Future<void> want(Iterable<ShopCardData> shops, LocationFix? fix) {
    if (fix == null || _disposed) return Future<void>.value();
    final List<ShopCardData> missing = <ShopCardData>[];
    for (final ShopCardData shop in shops.take(maxShops)) {
      if (shop.latitude == null || shop.longitude == null) continue;
      final String key = _key(shop, fix);
      final _Entry? entry = _known[key];
      if ((entry != null && _fresh(entry)) || _inFlight.contains(key) || missing.any((ShopCardData m) => m.shopId == shop.shopId)) continue;
      missing.add(shop);
    }
    _known.removeWhere((String _, _Entry entry) => !_fresh(entry));
    if (missing.isEmpty) return _running ?? Future<void>.value();
    final int epoch = _epoch;
    for (final ShopCardData shop in missing) {
      _inFlight.add(_key(shop, fix));
    }
    final Future<void> previous = _running ?? Future<void>.value();
    final Future<void> next = previous.then((_) => _fetch(missing, fix, epoch));
    _running = next;
    return next;
  }

  Future<void> _fetch(List<ShopCardData> shops, LocationFix fix, int epoch) async {
    for (int start = 0; start < shops.length; start += maxPerRequest) {
      final List<ShopCardData> batch = shops.sublist(start, (start + maxPerRequest).clamp(0, shops.length));
      if (epoch != _epoch || _disposed) return;
      Map<String, int?> answer = const <String, int?>{};
      requests++;
      try {
        answer = await api.routeDistances(fix.latitude, fix.longitude, <String>[for (final ShopCardData s in batch) s.shopId]);
      } on Object {
        answer = const <String, int?>{};
        OpsClient.reportRouteError('ROUTE_DISTANCE_FAILED', message: 'Road distances for the shop cards could not be calculated');
      }
      if (epoch != _epoch || _disposed) return;
      final DateTime now = _clock();
      for (final ShopCardData shop in batch) {
        final String key = _key(shop, fix);
        _inFlight.remove(key);
        _known[key] = _Entry(answer[shop.shopId], now);
      }
      _notify();
    }
  }

  void _notify() {
    if (!_disposed) notifyListeners();
  }

  @override
  void dispose() {
    _disposed = true;
    super.dispose();
  }
}
