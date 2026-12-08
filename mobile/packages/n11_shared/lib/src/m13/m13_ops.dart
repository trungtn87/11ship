import 'dart:async';
import 'dart:convert';

import 'package:flutter/foundation.dart';
import 'package:flutter/widgets.dart';

import '../account/api_client.dart';
import '../account/models.dart';
import '../account/native_auth.dart';
import '../account/session_controller.dart';
import '../config.dart';
import 'm13_log_queue.dart';
import 'm13_update.dart';

class OpsClient {
  OpsClient({
    required this.app,
    required this.config,
    required this.session,
    required this.updates,
    required this.queue,
    this.flushInterval = const Duration(minutes: 10),
  });

  final ClientApp app;
  final AppConfig config;
  final SessionController session;
  final AppUpdateController updates;
  final ClientLogQueue queue;
  final Duration flushInterval;

  static OpsClient? _current;

  Timer? _timer;
  String? _reportedFor;
  bool _flushing = false;
  late final _OpsLifecycle _lifecycle = _OpsLifecycle(this);

  String get component => app.label;

  void start() {
    _current = this;
    session.addListener(_onSession);
    WidgetsBinding.instance.addObserver(_lifecycle);
    unawaited(queue.load());
    unawaited(updates.check());
    _timer = Timer.periodic(flushInterval, (Timer _) => unawaited(tick()));
  }

  void dispose() {
    if (identical(_current, this)) {
      _current = null;
    }
    _timer?.cancel();
    WidgetsBinding.instance.removeObserver(_lifecycle);
    session.removeListener(_onSession);
  }

  Future<void> tick() async {
    await updates.check();
    await flush();
  }

  void _onSession() {
    if (session.identity != null) {
      unawaited(flush());
    }
  }

  Future<void> record({required String kind, required String code, String? message, String? deliveryCode}) async {
    final bool queued = await queue.add(kind: kind, code: code, appVersion: _versionName(), message: message, deliveryCode: deliveryCode);
    if (queued) {
      unawaited(flush());
    }
  }

  static void report({required String kind, required String code, String? message, String? deliveryCode}) {
    final OpsClient? client = _current;
    if (client == null || !clientLogKinds.contains(kind)) {
      return;
    }
    try {
      unawaited(client.record(kind: kind, code: normalizeLogCode(code), message: message, deliveryCode: deliveryCode).catchError((Object _) {}));
    // ignore: empty_catches
    } on Object {
    }
  }

  static void reportActionFailure(String method, String path, {required String reason}) {
    report(kind: 'ACTION_ERROR', code: opsActionCode(method, path), message: '${method.toUpperCase()} ${_stablePath(path)}: $reason');
  }

  static void reportRouteError(String code, {String? message}) {
    report(kind: 'ROUTE_ERROR', code: code, message: message);
  }

  @visibleForTesting
  static void attachForTest(OpsClient? client) {
    _current = client;
  }

  void recordCrash(Object error, StackTrace? stack) {
    unawaited(record(kind: 'CRASH', code: normalizeLogCode(error.runtimeType.toString()), message: error.toString()));
  }

  void installCrashHooks() {
    final FlutterExceptionHandler? previous = FlutterError.onError;
    FlutterError.onError = (FlutterErrorDetails details) {
      recordCrash(details.exception, details.stack);
      if (previous != null) {
        previous(details);
      } else {
        FlutterError.presentError(details);
      }
    };
    final bool Function(Object, StackTrace)? previousDispatcher = PlatformDispatcher.instance.onError;
    PlatformDispatcher.instance.onError = (Object error, StackTrace stack) {
      recordCrash(error, stack);
      return previousDispatcher?.call(error, stack) ?? false;
    };
  }

  String _versionName() {
    final String name = config.versionName;
    return RegExp(r'^[0-9A-Za-z][0-9A-Za-z.+_-]{0,31}$').hasMatch(name) ? name : '0.0.0';
  }

  Future<void> flush() async {
    if (_flushing || session.identity == null) {
      return;
    }
    _flushing = true;
    try {
      await _reportVersion();
      await queue.flush(_send);
    // ignore: empty_catches
    } on Object {
    } finally {
      _flushing = false;
    }
  }

  Future<void> _reportVersion() async {
    final String? userId = session.identity?.userId;
    final int code = int.tryParse(config.buildNumber) ?? 0;
    if (userId == null || _reportedFor == userId || code <= 0) {
      return;
    }
    try {
      final ApiResponse response = await session.protectedCall(
        'POST',
        '/v1/ops/client/version',
        body: jsonEncode(<String, Object?>{'component': component, 'version_name': _versionName(), 'version_code': code}),
      );
      if (response.status == 200) {
        _reportedFor = userId;
      }
    // ignore: empty_catches
    } on Object {
    }
  }

  Future<DeliveryOutcome> _send(List<Map<String, Object?>> batch) async {
    if (session.identity == null) {
      return DeliveryOutcome.signedOut;
    }
    try {
      final ApiResponse response = await session.protectedCall('POST', '/v1/ops/client/logs', body: jsonEncode(<String, Object?>{'entries': batch}));
      if (response.status == 200) {
        return DeliveryOutcome.accepted;
      }
      if (response.status == 401 || response.status == 403) {
        return DeliveryOutcome.signedOut;
      }
      if (response.status == 400) {
        return DeliveryOutcome.rejected;
      }
      return DeliveryOutcome.retry;
    } on AuthFailure catch (error) {
      return error.kind == AuthFailureKind.sessionEnded ? DeliveryOutcome.signedOut : DeliveryOutcome.retry;
    }
  }
}

class _OpsLifecycle with WidgetsBindingObserver {
  _OpsLifecycle(this.client);

  final OpsClient client;

  @override
  void didChangeAppLifecycleState(AppLifecycleState state) {
    if (state == AppLifecycleState.resumed) {
      unawaited(client.tick());
    }
  }
}

OpsClient? createOpsClient(ClientApp app, SessionController session, AppConfig config, {UpdatePlatform platform = const MethodChannelUpdatePlatform()}) {
  final Uri? base = config.apiUri;
  if (base == null) {
    return null;
  }
  final int code = int.tryParse(config.buildNumber) ?? 0;
  final AppUpdateController updates = AppUpdateController(
    component: app.label,
    installedVersionCode: code,
    installedVersionName: config.versionName,
    transport: HttpApiTransport(base: base),
    platform: platform,
    enabled: code > 0,
  );
  final ClientLogQueue queue = ClientLogQueue(store: FileLogQueueStore(() async => '${await platform.dataDirectory()}/ops-log-queue.json'));
  return OpsClient(app: app, config: config, session: session, updates: updates, queue: queue);
}

final RegExp _uuidSegment = RegExp(r'^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$');
final RegExp _numberSegment = RegExp(r'^[0-9]+$');

String _stablePath(String path) {
  final List<String> parts = <String>[
    for (final String segment in path.split('?').first.split('/'))
      if (segment.isNotEmpty && segment != 'v1') (_uuidSegment.hasMatch(segment) || _numberSegment.hasMatch(segment)) ? ':id' : segment,
  ];
  return '/${parts.join('/')}';
}

String opsActionCode(String method, String path) {
  final List<String> fixed = _stablePath(path).split('/').where((String s) => s.isNotEmpty && s != ':id').toList();
  final List<String> tail = fixed.length > 2 ? fixed.sublist(fixed.length - 2) : fixed;
  return normalizeLogCode('${method.toUpperCase()}_${tail.join('_')}');
}
