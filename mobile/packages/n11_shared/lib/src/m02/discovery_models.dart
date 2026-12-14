import 'dart:math' as math;

import '../flows/location.dart';

import 'package:flutter/foundation.dart';

import 'menu_models.dart' show FeatureNotConnected;

export 'menu_models.dart' show FeatureNotConnected;

@immutable
class AreaChoice {
  const AreaChoice({required this.id, required this.name});

  final String id;
  final String name;
}

@immutable
class CategoryChoice {
  const CategoryChoice({required this.id, required this.name});

  final String id;
  final String name;
}

@immutable
class ShopCardData {
  const ShopCardData({
    required this.shopId,
    required this.name,
    required this.address,
    required this.reason,
    this.logoUrl,
    this.ratingAverage,
    this.ratingCount = 0,
    this.latitude,
    this.longitude,
    this.createdAt,
  });

  final double? ratingAverage;
  final int ratingCount;

  final DateTime? createdAt;
  final double? latitude;
  final double? longitude;
  double? straightLineKm(LocationFix? fix) {
    if (fix == null || latitude == null || longitude == null) return null;
    double rad(double n) => n * math.pi / 180;
    final double a =
        math.pow(math.sin(rad(latitude! - fix.latitude) / 2), 2).toDouble() +
        math.cos(rad(fix.latitude)) *
            math.cos(rad(latitude!)) *
            math.pow(math.sin(rad(longitude! - fix.longitude) / 2), 2);
    return 6371 * 2 * math.asin(math.sqrt(a.clamp(0, 1)));
  }

  final String? logoUrl;
  final String shopId;
  final String name;
  final String address;

  final String reason;

  bool get open => reason == 'ONLINE';

  bool get isPublic => reason == 'ONLINE' || reason == 'OUTSIDE_BUSINESS_HOURS';
}

List<ShopCardData> onlyPublic(Iterable<ShopCardData> shops) => <ShopCardData>[for (final ShopCardData s in shops) if (s.isPublic) s];

@immutable
class DishHit {
  const DishHit({
    required this.itemId,
    required this.name,
    required this.priceVnd,
    required this.imageUrl,
    required this.shop,
    this.soldCount,
    this.soldToday,
  });

  final String itemId;
  final String name;
  final int priceVnd;
  final int? soldCount;

  final int? soldToday;
  final String? imageUrl;
  final ShopCardData shop;
}

@immutable
class DiscoveryPage<T> {
  const DiscoveryPage({required this.items, required this.hasMore, this.nextRefreshMs});

  final List<T> items;
  final bool hasMore;
  final int? nextRefreshMs;
}

@immutable
class DiscoveryQuery {
  const DiscoveryQuery({
    required this.areaId,
    this.categoryId,
    this.openOnly = false,
    this.term = '',
    this.offset = 0,
    this.limit = 30,
  });

  final String areaId;
  final String? categoryId;
  final bool openOnly;
  final String term;
  final int offset;
  final int limit;

  DiscoveryQuery next(int newOffset) => DiscoveryQuery(
    areaId: areaId,
    categoryId: categoryId,
    openOnly: openOnly,
    term: term,
    offset: newOffset,
    limit: limit,
  );
}

class DayRanking {
  const DayRanking({required this.enabled, required this.dishes});

  final bool enabled;
  final List<DishHit> dishes;
}

abstract class DiscoveryApi {
  Future<Map<String, int?>> routeDistances(double latitude, double longitude, List<String> shopIds);

  Future<AreaChoice?> resolveArea(double latitude, double longitude);
  Future<List<AreaChoice>> areas();
  Future<List<CategoryChoice>> categories();
  Future<DiscoveryPage<ShopCardData>> shops(DiscoveryQuery query);
  Future<DiscoveryPage<DishHit>> dishes(DiscoveryQuery query);

  Future<DayRanking> rankings({required String areaId, int limit = 5});
}

class UnwiredDiscoveryApi implements DiscoveryApi {
  const UnwiredDiscoveryApi();

  @override
  Future<Map<String, int?>> routeDistances(double latitude, double longitude, List<String> shopIds) =>
      Future<Map<String, int?>>.error(const FeatureNotConnected());

  @override
  Future<AreaChoice?> resolveArea(double latitude, double longitude) =>
      Future<AreaChoice?>.error(const FeatureNotConnected());

  @override
  Future<List<AreaChoice>> areas() =>
      Future<List<AreaChoice>>.error(const FeatureNotConnected());

  @override
  Future<List<CategoryChoice>> categories() =>
      Future<List<CategoryChoice>>.error(const FeatureNotConnected());

  @override
  Future<DiscoveryPage<ShopCardData>> shops(DiscoveryQuery query) =>
      Future<DiscoveryPage<ShopCardData>>.error(const FeatureNotConnected());

  @override
  Future<DiscoveryPage<DishHit>> dishes(DiscoveryQuery query) =>
      Future<DiscoveryPage<DishHit>>.error(const FeatureNotConnected());

  @override
  Future<DayRanking> rankings({required String areaId, int limit = 5}) =>
      Future<DayRanking>.error(const FeatureNotConnected());
}
