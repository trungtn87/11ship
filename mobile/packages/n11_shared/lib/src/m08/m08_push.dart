import 'dart:async';

import 'package:flutter/services.dart';

import '../account/session_controller.dart';
import '../m13/m13_ops.dart' show OpsClient;
import 'm08_source.dart';

enum PushPermission { granted, denied, unknown }

class PushState {
  const PushState({required this.supported, required this.permission, this.token});

  final bool supported;
  final PushPermission permission;
  final String? token;

  static const PushState unsupported = PushState(supported: false, permission: PushPermission.unknown);
}

abstract class PushPort {
  Future<PushState> state();

  Future<PushPermission> requestPermission();

  Future<void> openSystemSettings();

  Future<void> deleteToken();

  Future<void> setBadge(int count);

  Stream<String> get tokenRefreshes;

  Stream<String> get taps;
}

class NoPushPort implements PushPort {
  const NoPushPort();

  @override
  Future<PushState> state() async => PushState.unsupported;

  @override
  Future<PushPermission> requestPermission() async => PushPermission.unknown;

  @override
  Future<void> openSystemSettings() async {}

  @override
  Future<void> deleteToken() async {}

  @override
  Future<void> setBadge(int count) async {}

  @override
  Stream<String> get tokenRefreshes => const Stream<String>.empty();

  @override
  Stream<String> get taps => const Stream<String>.empty();
}

class MethodChannelPushPort implements PushPort {
  MethodChannelPushPort({MethodChannel? channel}) : _channel = channel ?? const MethodChannel('vn.eleven.n11/push') {
    _channel.setMethodCallHandler(_incoming);
  }

  final MethodChannel _channel;
  final StreamController<String> _tokens = StreamController<String>.broadcast();
  final StreamController<String> _taps = StreamController<String>.broadcast();
  String? _pendingTap;
  final Set<String> _reportedFailures = <String>{};

  static const Set<String> _failureCodes = <String>{'PUSH_IOS_APNS_FAILED', 'PUSH_IOS_FCM_TOKEN_FAILED'};

  Future<Object?> _incoming(MethodCall call) async {
    final Object? args = call.arguments;
    if (call.method == 'token' && args is String) {
      _tokens.add(args);
    } else if (call.method == 'tap' && args is String) {
      _taps.add(args);
    } else if (call.method == 'failure' && args is Map<Object?, Object?>) {
      final Object? code = args['code'];
      final Object? detail = args['detail'];
      if (code is String && _failureCodes.contains(code) && _reportedFailures.add(code)) {
        OpsClient.report(kind: 'PUSH_ERROR', code: code, message: detail is String ? detail : null);
      }
    }
    return null;
  }

  PushPermission _permission(Object? value) => switch (value) {
        'granted' => PushPermission.granted,
        'denied' => PushPermission.denied,
        _ => PushPermission.unknown,
      };

  @override
  Future<PushState> state() async {
    try {
      final Object? raw = await _channel.invokeMethod<Object?>('state');
      if (raw is! Map<Object?, Object?> || raw['supported'] != true) {
        return PushState.unsupported;
      }
      final Object? token = raw['token'];
      final Object? tap = raw['launch_notification_id'];
      if (tap is String && tap != _pendingTap) {
        _pendingTap = tap;
        scheduleMicrotask(() => _taps.add(tap));
      }
      return PushState(supported: true, permission: _permission(raw['permission']), token: token is String && token.isNotEmpty ? token : null);
    } on MissingPluginException {
      return PushState.unsupported;
    } on PlatformException {
      return PushState.unsupported;
    }
  }

  @override
  Future<PushPermission> requestPermission() async {
    try {
      return _permission(await _channel.invokeMethod<Object?>('requestPermission'));
    } on Object {
      return PushPermission.unknown;
    }
  }

  @override
  Future<void> openSystemSettings() async {
    try {
      await _channel.invokeMethod<void>('openSettings');
    // ignore: empty_catches
    } on Object {
    }
  }

  @override
  Future<void> deleteToken() async {
    try {
      await _channel.invokeMethod<void>('deleteToken');
    // ignore: empty_catches
    } on Object {
    }
  }

  @override
  Future<void> setBadge(int count) async {
    try {
      await _channel.invokeMethod<void>('setBadge', count < 0 ? 0 : count);
    // ignore: empty_catches
    } on Object {
    }
  }

  @override
  Stream<String> get tokenRefreshes => _tokens.stream;

  @override
  Stream<String> get taps => _taps.stream;
}

class PushSync {
  PushSync({required this.session, required this.source, required this.port, this.onTap}) {
    session.addListener(_onSession);
    _tokenSub = port.tokenRefreshes.listen((String token) => unawaited(_register(token)));
    _tapSub = port.taps.listen((String id) => onTap?.call(id));
    _onSession();
  }

  final SessionController session;
  final NotificationSource source;
  final PushPort port;

  final void Function(String notificationId)? onTap;

  StreamSubscription<String>? _tokenSub;
  StreamSubscription<String>? _tapSub;
  SessionStatus? _last;
  String? _boundUser;
  String? _registered;
  bool _disposed = false;

  PushPermission _permission = PushPermission.unknown;
  bool _supported = false;
  bool _asked = false;

  bool get supported => _supported;
  PushPermission get permission => _permission;

  void _onSession() {
    final SessionStatus status = session.status;
    final String? user = session.identity?.userId;
    final bool wasIn = _last == SessionStatus.signedIn;
    _last = status;
    if (status == SessionStatus.signedIn) {
      if (_boundUser != user) {
        _boundUser = user;
        _registered = null;
      }
      unawaited(resync());
    } else if (wasIn || status == SessionStatus.guest) {
      if (_boundUser != null) {
        _boundUser = null;
        _registered = null;
        unawaited(port.deleteToken());
      }
    }
  }

  Future<void> resync() async {
    if (_disposed || session.status != SessionStatus.signedIn) {
      return;
    }
    final PushState state = await port.state();
    _supported = state.supported;
    _permission = state.permission;
    if (!state.supported) {
      return;
    }
    String? token = state.token;
    if (state.permission == PushPermission.unknown && !_asked) {
      _asked = true;
      _permission = await port.requestPermission();
      if (_disposed || session.status != SessionStatus.signedIn) {
        return;
      }
      if (_permission != PushPermission.denied) {
        final PushState again = await port.state();
        _permission = again.permission;
        token = again.permission == PushPermission.granted ? again.token : null;
      }
    }
    if (_permission == PushPermission.denied) {
      _registered = null;
      try {
        await source.reportPushPermissionDenied();
      // ignore: empty_catches
      } on NotificationFailure {
      }
      return;
    }
    if (token != null) {
      await _register(token);
    }
  }

  Future<void> _register(String token) async {
    if (_disposed || session.status != SessionStatus.signedIn || _permission == PushPermission.denied || _registered == token) {
      return;
    }
    try {
      await source.registerPushToken(token);
      if (_permission != PushPermission.denied) {
        _registered = token;
      }
    } on NotificationFailure catch (error) {
      if (error.kind == NotificationFailureKind.server) {
        OpsClient.report(kind: 'PUSH_ERROR', code: 'PUSH_REGISTER_${error.kind.name.toUpperCase()}', message: 'Push token could not be registered');
      }
    }
  }

  Future<PushPermission> askPermission() async {
    _permission = await port.requestPermission();
    await resync();
    return _permission;
  }

  void dispose() {
    _disposed = true;
    session.removeListener(_onSession);
    unawaited(_tokenSub?.cancel());
    unawaited(_tapSub?.cancel());
  }
}
