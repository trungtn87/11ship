import 'dart:async';

import 'package:flutter/foundation.dart';
import 'package:flutter/services.dart';

import '../account/api_client.dart';

@immutable
class AppUpdateNotice {
  const AppUpdateNotice({required this.versionName, required this.versionCode});

  final String versionName;
  final int versionCode;

  static AppUpdateNotice? fromCheck(Object? data) {
    if (data is! Map<String, Object?>) {
      throw const FormatException('update');
    }
    if (data['update_available'] != true) {
      return null;
    }
    final Object? release = data['release'];
    if (release is! Map<String, Object?>) {
      throw const FormatException('release');
    }
    final Object? name = release['version_name'];
    final Object? code = release['version_code'];
    if (name is! String || name.isEmpty || name.length > 32 || code is! int || code <= 0) {
      throw const FormatException('release');
    }
    return AppUpdateNotice(versionName: name, versionCode: code);
  }
}

abstract class UpdatePlatform {
  Future<String> dataDirectory();
}

class MethodChannelUpdatePlatform implements UpdatePlatform {
  const MethodChannelUpdatePlatform();

  static const MethodChannel _channel = MethodChannel('vn.eleven.n11/update');

  @override
  Future<String> dataDirectory() async {
    try {
      final String? path = await _channel.invokeMethod<String>('dataDirectory');
      if (path == null || path.isEmpty) {
        throw StateError('NO_DIRECTORY');
      }
      return path;
    } on PlatformException {
      throw StateError('NO_DIRECTORY');
    } on MissingPluginException {
      throw StateError('NO_DIRECTORY');
    }
  }
}

enum AppUpdatePhase { idle, checking, upToDate, available, failed }

class AppUpdateController extends ChangeNotifier {
  AppUpdateController({
    required this.component,
    required this.installedVersionCode,
    required this.installedVersionName,
    required this.transport,
    required this.platform,
    this.minInterval = const Duration(minutes: 30),
    this.failureRetryInterval = const Duration(minutes: 2),
    this.enabled = true,
    DateTime Function()? now,
  }) : _now = now ?? DateTime.now;

  final String component;
  final int installedVersionCode;
  final String installedVersionName;
  final ApiTransport transport;
  final UpdatePlatform platform;
  final Duration minInterval;

  final Duration failureRetryInterval;

  final bool enabled;
  final DateTime Function() _now;

  AppUpdatePhase _phase = AppUpdatePhase.idle;
  AppUpdateNotice? _notice;
  DateTime? _lastCheck;
  bool _lastCheckFailed = false;
  bool _walletUiEnabled = false;

  bool get walletUiEnabled => _walletUiEnabled;
  bool _rememberPhoneEnabled = false;

  bool get rememberPhoneEnabled => _rememberPhoneEnabled;
  int? _dismissedCode;

  AppUpdatePhase get phase => _phase;
  AppUpdateNotice? get notice => _notice;

  bool get lastCheckFailed => _lastCheckFailed;

  bool get showNotice => _notice != null && _dismissedCode != _notice!.versionCode;

  void dismiss() {
    if (_notice != null) {
      _dismissedCode = _notice!.versionCode;
      notifyListeners();
    }
  }

  Future<void> check({bool force = false}) async {
    if (_phase == AppUpdatePhase.checking) {
      return;
    }
    final DateTime now = _now();
    if (!force && _lastCheck != null && now.difference(_lastCheck!) < (_lastCheckFailed ? failureRetryInterval : minInterval)) {
      return;
    }
    _lastCheck = now;
    final AppUpdatePhase before = _phase;
    _phase = AppUpdatePhase.checking;
    notifyListeners();
    try {
      final versionQuery = enabled ? '&version_code=$installedVersionCode' : '';
      final ApiResponse response = await transport.send('GET', '/v1/app-updates/check?component=$component$versionQuery');
      if (response.status != 200) {
        throw const FormatException('status');
      }
      final data = response.data;
      final AppUpdateNotice? found = AppUpdateNotice.fromCheck(data);
      _walletUiEnabled = data is Map<String, Object?> && data['wallet_ui_enabled'] == true;
      _rememberPhoneEnabled = data is Map<String, Object?> && data['remember_phone_enabled'] == true;
      if (enabled && found != null && found.versionCode > installedVersionCode) {
        _notice = found;
        _phase = AppUpdatePhase.available;
      } else {
        _notice = null;
        _phase = AppUpdatePhase.upToDate;
      }
      _lastCheckFailed = false;
    } on Object {
      _walletUiEnabled = false;
      _rememberPhoneEnabled = false;
      _lastCheckFailed = true;
      _phase = _notice != null ? AppUpdatePhase.available : (before == AppUpdatePhase.upToDate ? AppUpdatePhase.upToDate : AppUpdatePhase.failed);
    }
    notifyListeners();
  }
}
