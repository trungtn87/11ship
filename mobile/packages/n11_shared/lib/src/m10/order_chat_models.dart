
enum ChatDoor { customerOrder, customerDelivery, shopOrder, shopDirect, shipperDelivery }

class ChatRoomRef {
  const ChatRoomRef(this.door, this.id);

  final ChatDoor door;
  final String id;

  @override
  bool operator ==(Object other) => other is ChatRoomRef && other.door == door && other.id == id;

  @override
  int get hashCode => Object.hash(door, id);
}

Map<String, Object?> _obj(Object? v) => v is Map<String, Object?> ? v : throw const FormatException('object');
List<Object?> _list(Object? v) => v is List<Object?> ? v : throw const FormatException('list');
String _str(Object? v) => v is String ? v : throw const FormatException('string');
bool _bool(Object? v) => v is bool ? v : throw const FormatException('bool');

class ChatRoom {
  const ChatRoom({required this.id, required this.open, required this.canSend, this.retentionDays, this.expired = false});

  factory ChatRoom.fromJson(Object? raw) {
    final Map<String, Object?> m = _obj(raw);
    final Object? days = m['retention_days'];
    return ChatRoom(id: _str(m['id']), open: _bool(m['open']), canSend: _bool(m['can_send']), retentionDays: days is int ? days : null, expired: m['expired'] == true);
  }

  final int? retentionDays;

  final bool expired;

  final String id;

  final bool open;

  final bool canSend;
}

enum ChatRole { customer, shop, shipper, admin }

extension ChatRoleText on ChatRole {
  String get label => switch (this) {
        ChatRole.customer => 'Khách',
        ChatRole.shop => 'Quán',
        ChatRole.shipper => 'Shipper',
        ChatRole.admin => 'Quản trị',
      };
}

ChatRole _role(Object? v) => switch (_str(v)) {
      'CUSTOMER' => ChatRole.customer,
      'SHOP' => ChatRole.shop,
      'SHIPPER' => ChatRole.shipper,
      'ADMIN' || 'SYSTEM' => ChatRole.admin,
      _ => throw const FormatException('role'),
    };

sealed class ChatItem {
  const ChatItem({required this.id, required this.at});

  factory ChatItem.fromJson(Object? raw) {
    final Map<String, Object?> m = _obj(raw);
    final DateTime at = DateTime.parse(_str(m['at']));
    switch (_str(m['type'])) {
      case 'message':
        final Map<String, Object?> sender = _obj(m['sender']);
        return ChatMessage(id: _str(m['id']), at: at, role: _role(sender['role']), senderName: _str(sender['name']), mine: _bool(sender['mine']), body: _str(m['body']));
      case 'system':
        return ChatMilestone(id: _str(m['id']), at: at, text: _str(m['text']));
    }
    throw const FormatException('chat item');
  }

  final String id;
  final DateTime at;
}

class ChatMessage extends ChatItem {
  const ChatMessage({required super.id, required super.at, required this.role, required this.senderName, required this.mine, required this.body});

  final ChatRole role;
  final String senderName;
  final bool mine;
  final String body;
}

class ChatMilestone extends ChatItem {
  const ChatMilestone({required super.id, required super.at, required this.text});

  final String text;
}

class ChatFeed {
  const ChatFeed({required this.room, required this.items, required this.hasMore, required this.nextBefore});

  factory ChatFeed.fromJson(Object? raw) {
    final Map<String, Object?> m = _obj(raw);
    final Object? next = m['next_before'];
    return ChatFeed(
      room: ChatRoom.fromJson(m['room']),
      items: <ChatItem>[for (final Object? i in _list(m['items'])) ChatItem.fromJson(i)],
      hasMore: _bool(m['has_more']),
      nextBefore: next == null ? null : _str(next),
    );
  }

  final ChatRoom room;
  final List<ChatItem> items;
  final bool hasMore;
  final String? nextBefore;
}

class ChatSent {
  const ChatSent({required this.message, required this.room});

  factory ChatSent.fromJson(Object? raw) {
    final Map<String, Object?> m = _obj(raw);
    final ChatItem message = ChatItem.fromJson(m['message']);
    if (message is! ChatMessage) {
      throw const FormatException('sent message');
    }
    return ChatSent(message: message, room: ChatRoom.fromJson(m['room']));
  }

  final ChatMessage message;
  final ChatRoom room;
}

abstract class OrderChatApi {
  const OrderChatApi();

  bool get isSample;

  Future<ChatFeed> read(ChatRoomRef room, {String? before, int limit = 30});
  Future<ChatSent> send(ChatRoomRef room, {required String body, required String key});
}
