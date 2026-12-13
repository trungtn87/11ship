import 'package:flutter/foundation.dart';

import '../account/api_client.dart' show newIdempotencyKey;

import 'schedule.dart';
import 'shop_contact.dart';

class FeatureNotConnected implements Exception {
  const FeatureNotConnected();
}

@immutable
class MenuCategory {
  const MenuCategory({required this.id, required this.name, required this.active});

  final String id;
  final String name;

  final bool active;
}

@immutable
class MenuItem {
  const MenuItem({required this.id, required this.name, this.description, required this.priceVnd, required this.categoryId, required this.imageRef, required this.imageUrl, required this.hidden, required this.version});

  final String id;
  final String name;
  final String? description;
  final int priceVnd;
  final String categoryId;

  final String? imageRef;

  final String? imageUrl;
  final bool hidden;
  final int version;
}

@immutable
class MenuSnapshot {
  const MenuSnapshot({required this.categories, required this.items, this.visibleLimit, this.expanded = false});

  final int? visibleLimit;
  final bool expanded;

  final List<MenuCategory> categories;

  final List<MenuItem> items;

  MenuCategory? category(String id) {
    for (final MenuCategory c in categories) {
      if (c.id == id) {
        return c;
      }
    }
    return null;
  }

  MenuItem? item(String id) {
    for (final MenuItem i in items) {
      if (i.id == id) {
        return i;
      }
    }
    return null;
  }

  List<MenuCategory> get activeCategories => <MenuCategory>[for (final MenuCategory c in categories) if (c.active) c];
}

@immutable
class PickedImage {
  PickedImage({required this.bytes, required this.contentType, String? idempotencyKey}) : idempotencyKey = idempotencyKey ?? newIdempotencyKey();

  final Uint8List bytes;
  final String contentType;
  final String idempotencyKey;
}

@immutable
class MenuItemInput {
  const MenuItemInput({required this.name, this.description, required this.priceVnd, required this.categoryId, required this.imageRef});

  final String name;
  final String? description;
  final int priceVnd;
  final String categoryId;
  final String? imageRef;
}

abstract class MenuApi {
  Future<MenuSnapshot> load();

  Future<({String ref, String url})> uploadImage(PickedImage image);

  Future<MenuItem> create(MenuItemInput input, {required String key});
  Future<MenuItem> update(String id, MenuItemInput input, {required int expectedVersion, required String key});
  Future<MenuItem> setHidden(String id, bool hidden, {required int expectedVersion, required String key});
  Future<void> delete(String id, {required int expectedVersion, required String key});
}

class UnwiredMenuApi implements MenuApi {
  const UnwiredMenuApi();

  @override
  Future<MenuSnapshot> load() => Future<MenuSnapshot>.error(const FeatureNotConnected());

  @override
  Future<({String ref, String url})> uploadImage(PickedImage image) => Future<({String ref, String url})>.error(const FeatureNotConnected());

  @override
  Future<MenuItem> create(MenuItemInput input, {required String key}) => Future<MenuItem>.error(const FeatureNotConnected());

  @override
  Future<MenuItem> update(String id, MenuItemInput input, {required int expectedVersion, required String key}) => Future<MenuItem>.error(const FeatureNotConnected());

  @override
  Future<MenuItem> setHidden(String id, bool hidden, {required int expectedVersion, required String key}) => Future<MenuItem>.error(const FeatureNotConnected());

  @override
  Future<void> delete(String id, {required int expectedVersion, required String key}) => Future<void>.error(const FeatureNotConnected());
}

abstract class ImagePickerPort {
  Future<PickedImage?> pick();
}

class ImagePickException implements Exception {
  const ImagePickException();
}

class NoImagePicker implements ImagePickerPort {
  const NoImagePicker();

  @override
  Future<PickedImage?> pick() => Future<PickedImage?>.error(const ImagePickException());
}

@immutable
class PublicItem {
  const PublicItem({required this.id, required this.name, this.description, required this.priceVnd, required this.imageUrl, this.soldCount});

  final String id;
  final String name;
  final String? description;
  final int priceVnd;
  final int? soldCount;
  final String? imageUrl;
}

@immutable
class PublicCategory {
  const PublicCategory({required this.name, required this.items});

  final String name;
  final List<PublicItem> items;
}

@immutable
class ShopMenuView {
  const ShopMenuView({required this.name, required this.address, required this.availabilityReason, required this.serverNow, required this.hours, required this.categories, this.logoUrl, this.logoBytes, this.bannerUrl, this.bannerBytes, this.contact = ShopContact.none, this.nextRefreshMs});

  final String name;
  final String address;
  final String? logoUrl;
  final Uint8List? logoBytes;
  final String? bannerUrl;
  final Uint8List? bannerBytes;

  final ShopContact contact;

  final String availabilityReason;

  final DateTime? serverNow;
  final int? nextRefreshMs;
  final WeekSchedule hours;
  final List<PublicCategory> categories;

  bool get hasHours => hours.any((List<HourRange> d) => d.isNotEmpty);
  bool get hasItems => categories.any((PublicCategory c) => c.items.isNotEmpty);
}

abstract class PublicShopApi {
  Future<ShopMenuView> load(String shopId);
}

class UnwiredPublicShopApi implements PublicShopApi {
  const UnwiredPublicShopApi();

  @override
  Future<ShopMenuView> load(String shopId) => Future<ShopMenuView>.error(const FeatureNotConnected());
}

ShopMenuView previewOf({
  required String name,
  required String address,
  required String reason,
  required DateTime? serverNow,
  required WeekSchedule hours,
  required MenuSnapshot menu,
  Uint8List? logoBytes,
  Uint8List? bannerBytes,
}) {
  final List<PublicCategory> categories = <PublicCategory>[];
  for (final MenuCategory category in menu.categories) {
    final List<PublicItem> items = <PublicItem>[
      for (final MenuItem i in menu.items)
        if (i.categoryId == category.id && !i.hidden) PublicItem(id: i.id, name: i.name, priceVnd: i.priceVnd, description: i.description, imageUrl: i.imageUrl),
    ];
    if (items.isNotEmpty) {
      categories.add(PublicCategory(name: category.name, items: items));
    }
  }
  return ShopMenuView(logoBytes: logoBytes, bannerBytes: bannerBytes, name: name, address: address, availabilityReason: reason, serverNow: serverNow, hours: hours, categories: categories);
}
