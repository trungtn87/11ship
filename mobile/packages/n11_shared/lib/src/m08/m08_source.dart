import 'm08_models.dart';

enum NotificationFailureKind {
  offline,

  deviceProofRefused,

  sessionEnded,

  notFound,

  server,
}

class NotificationFailure implements Exception {
  const NotificationFailure(this.kind, {this.code});

  final NotificationFailureKind kind;
  final String? code;

  @override
  String toString() => 'NotificationFailure($kind, $code)';
}

abstract class NotificationSource {
  const NotificationSource();

  Future<NotificationPage> list({required bool unreadOnly, int? before, int limit = 30});

  Future<NotificationPage> changes({required int after, Duration wait = Duration.zero});

  Future<int> unreadCount();
  Future<int> markRead(List<String> ids);
  Future<int> markAllRead();

  Future<OpenOutcome> open(String id);

  Future<NotificationSettings> settings();
  Future<NotificationSettings> updateSettings(NotificationSettings next);

  Future<void> registerPushToken(String token);
  Future<void> unregisterPushToken();
  Future<void> reportPushPermissionDenied();
}
