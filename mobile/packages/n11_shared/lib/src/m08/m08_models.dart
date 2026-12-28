
enum NotificationCategory { orders, reminders, walletProfile, available }

NotificationCategory _category(String value) => switch (value) {
      'ORDERS' => NotificationCategory.orders,
      'REMINDERS' => NotificationCategory.reminders,
      'WALLET_PROFILE' => NotificationCategory.walletProfile,
      'AVAILABLE' => NotificationCategory.available,
      _ => throw const FormatException('category'),
    };

enum TargetType { order, delivery, walletTxn, profile, deliveryList, complaint, financeRequest, none }

TargetType _target(String value) => switch (value) {
      'ORDER' => TargetType.order,
      'DELIVERY' => TargetType.delivery,
      'WALLET_TXN' => TargetType.walletTxn,
      'PROFILE' => TargetType.profile,
      'DELIVERY_LIST' => TargetType.deliveryList,
      'COMPLAINT' => TargetType.complaint,
      'FINANCE_REQUEST' => TargetType.financeRequest,
      'NONE' => TargetType.none,
      _ => throw const FormatException('target'),
    };

enum TargetList { offers, active }

class NotificationTarget {
  const NotificationTarget({required this.type, this.id, this.list, this.marketOrderId, this.marketSide});

  final String? marketOrderId;
  final String? marketSide;

  final TargetType type;
  final String? id;
  final TargetList? list;

  factory NotificationTarget.fromJson(Object? json) {
    if (json is! Map<String, Object?>) {
      throw const FormatException('target');
    }
    final Object? type = json['type'];
    final Object? id = json['id'];
    final Object? list = json['list'];
    if (type is! String || (id != null && id is! String)) {
      throw const FormatException('target');
    }
    return NotificationTarget(
      type: _target(type),
      marketOrderId: json['market_order_id'] as String?,
      marketSide: json['market_side'] as String?,
      id: id as String?,
      list: list == 'OFFERS' ? TargetList.offers : (list == 'ACTIVE' ? TargetList.active : null),
    );
  }
}

DateTime _time(Object? value) {
  if (value is! String) {
    throw const FormatException('time');
  }
  return DateTime.parse(value).toLocal();
}

class NotificationItem {
  const NotificationItem({
    required this.id,
    required this.seq,
    required this.kind,
    required this.category,
    required this.title,
    required this.body,
    required this.target,
    required this.createdAt,
    required this.read,
    required this.expired,
  });

  final String id;

  final int seq;
  final String kind;
  final NotificationCategory category;
  final String title;
  final String body;
  final NotificationTarget target;
  final DateTime createdAt;
  final bool read;

  final bool expired;

  NotificationItem copyWith({bool? read}) => NotificationItem(
        id: id,
        seq: seq,
        kind: kind,
        category: category,
        title: title,
        body: body,
        target: target,
        createdAt: createdAt,
        read: read ?? this.read,
        expired: expired,
      );

  factory NotificationItem.fromJson(Object? json) {
    if (json is! Map<String, Object?>) {
      throw const FormatException('item');
    }
    final Object? id = json['notification_id'];
    final Object? seq = json['seq'];
    final Object? kind = json['kind'];
    final Object? category = json['category'];
    final Object? title = json['title'];
    final Object? body = json['body'];
    final Object? read = json['read'];
    final Object? expired = json['expired'];
    if (id is! String || seq is! int || kind is! String || category is! String || title is! String || body is! String || read is! bool || expired is! bool) {
      throw const FormatException('item');
    }
    return NotificationItem(
      id: id,
      seq: seq,
      kind: kind,
      category: _category(category),
      title: title,
      body: body,
      target: NotificationTarget.fromJson(json['target']),
      createdAt: _time(json['created_at']),
      read: read,
      expired: expired,
    );
  }
}

class NotificationPage {
  const NotificationPage({required this.items, required this.unreadCount, required this.latestSeq, this.nextBefore, required this.serverNow});

  final List<NotificationItem> items;
  final int unreadCount;
  final int latestSeq;
  final int? nextBefore;
  final DateTime serverNow;

  factory NotificationPage.fromJson(Object? json) {
    if (json is! Map<String, Object?>) {
      throw const FormatException('page');
    }
    final Object? items = json['items'];
    final Object? unread = json['unread_count'];
    final Object? latest = json['latest_seq'];
    final Object? next = json['next_before'];
    if (items is! List<Object?> || unread is! int || latest is! int || (next != null && next is! int)) {
      throw const FormatException('page');
    }
    return NotificationPage(
      items: <NotificationItem>[for (final Object? item in items) NotificationItem.fromJson(item)],
      unreadCount: unread,
      latestSeq: latest,
      nextBefore: next as int?,
      serverNow: _time(json['server_now']),
    );
  }
}

enum NotificationAudience { customer, shop }

enum OpenKind {
  ok,

  ended,

  noAccess,
}

class OpenOutcome {
  const OpenOutcome({required this.kind, this.target, this.deliveryState, this.audience, required this.expired});

  final OpenKind kind;
  final NotificationTarget? target;
  final String? deliveryState;
  final NotificationAudience? audience;
  final bool expired;

  factory OpenOutcome.fromJson(Object? json) {
    if (json is! Map<String, Object?>) {
      throw const FormatException('open');
    }
    final Object? outcome = json['outcome'];
    final Object? expired = json['expired'];
    final Object? state = json['delivery_state'];
    if (outcome is! String || expired is! bool || (state != null && state is! String)) {
      throw const FormatException('open');
    }
    final OpenKind kind = switch (outcome) {
      'OK' => OpenKind.ok,
      'ENDED' => OpenKind.ended,
      'NO_ACCESS' => OpenKind.noAccess,
      _ => throw const FormatException('outcome'),
    };
    final Object? target = json['target'];
    final NotificationAudience? audience = switch (json['audience']) {
      'CUSTOMER' => NotificationAudience.customer,
      'SHOP' => NotificationAudience.shop,
      _ => null,
    };
    return OpenOutcome(kind: kind, target: kind == OpenKind.noAccess || target == null ? null : NotificationTarget.fromJson(target), deliveryState: state as String?, audience: audience, expired: expired);
  }
}

class NotificationSettings {
  const NotificationSettings({
    required this.orders,
    required this.reminders,
    required this.walletProfile,
    this.available,
    required this.sound,
    required this.vibrate,
    required this.pushAvailable,
  });

  final bool orders;
  final bool reminders;
  final bool walletProfile;

  final bool? available;
  final bool sound;
  final bool vibrate;

  final bool pushAvailable;

  NotificationSettings copyWith({bool? orders, bool? reminders, bool? walletProfile, bool? available, bool? sound, bool? vibrate}) => NotificationSettings(
        orders: orders ?? this.orders,
        reminders: reminders ?? this.reminders,
        walletProfile: walletProfile ?? this.walletProfile,
        available: available ?? this.available,
        sound: sound ?? this.sound,
        vibrate: vibrate ?? this.vibrate,
        pushAvailable: pushAvailable,
      );

  Map<String, Object?> toJson() => <String, Object?>{
        'orders': orders,
        'reminders': reminders,
        'wallet_profile': walletProfile,
        if (available != null) 'available': available,
        'sound': sound,
        'vibrate': vibrate,
      };

  factory NotificationSettings.fromJson(Object? json) {
    if (json is! Map<String, Object?>) {
      throw const FormatException('settings');
    }
    bool flag(String key) {
      final Object? value = json[key];
      if (value is! bool) {
        throw const FormatException('settings');
      }
      return value;
    }

    final Object? available = json['available'];
    if (available != null && available is! bool) {
      throw const FormatException('settings');
    }
    return NotificationSettings(
      orders: flag('orders'),
      reminders: flag('reminders'),
      walletProfile: flag('wallet_profile'),
      available: available as bool?,
      sound: flag('sound'),
      vibrate: flag('vibrate'),
      pushAvailable: flag('push_available'),
    );
  }
}
