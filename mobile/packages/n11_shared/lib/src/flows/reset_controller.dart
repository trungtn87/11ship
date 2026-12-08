import 'dart:convert';

import 'package:flutter/foundation.dart';

import '../account/api_client.dart';
import '../account/models.dart';
import '../account/session_controller.dart';
import '../account/vn_mobile.dart';

enum ResetMode { unknown, smsOtp, closed }

@immutable
class ResetEndpoints {
  const ResetEndpoints({required this.config, required this.otp, required this.submit});

  final String config;
  final String otp;
  final String submit;

  static const ResetEndpoints reset = ResetEndpoints(config: '/v1/account-recovery/config', otp: '/v1/account-recovery/otp', submit: '/v1/account-recovery/reset');
  static const ResetEndpoints recover = ResetEndpoints(config: '/v1/account-recovery/locked/config', otp: '/v1/account-recovery/locked/otp', submit: '/v1/account-recovery/locked/recover');
}

enum ResetOtpStep { idle, requesting, requested, verifying, verified }

class ResetController extends ChangeNotifier {
  ResetController({required this.transport, required this.session, this.endpoints = ResetEndpoints.reset});

  final ApiTransport transport;

  final ResetEndpoints endpoints;

  final SessionController session;

  ResetMode _mode = ResetMode.unknown;
  bool _busy = false;
  bool _done = false;
  AuthFailure? _failure;
  String? _pendingKey;
  String? _pendingBody;
  String? _pendingPath;
  int _epoch = 0;
  bool _disposed = false;

  ResetOtpStep _otpStep = ResetOtpStep.idle;
  String? _verificationId;
  String? _otpPhone;
  String? _proof;
  DateTime? _resendAt;
  bool _lockedOut = false;

  ResetMode get mode => _mode;
  bool get busy => _busy;
  bool get done => _done;
  AuthFailure? get failure => _failure;
  bool get hasPendingWrite => _pendingKey != null;
  ResetOtpStep get otpStep => _otpStep;
  bool get otpVerified => _otpStep == ResetOtpStep.verified;

  String? get otpPhone => _otpPhone;

  bool get lockedOut => _lockedOut;

  int? get attemptsRemaining => _failure?.kind == AuthFailureKind.otpInvalid ? _failure?.attemptsRemaining : null;
  DateTime get _now => DateTime.now();

  int get resendSeconds {
    final DateTime? at = _resendAt;
    if (at == null) return 0;
    final int millis = at.difference(_now).inMilliseconds;
    return millis <= 0 ? 0 : (millis + 999) ~/ 1000;
  }

  bool get canResend => _otpStep != ResetOtpStep.requesting && _otpStep != ResetOtpStep.verifying && _otpStep != ResetOtpStep.verified && (_resendAt == null || !_now.isBefore(_resendAt!));

  String _bodyFor(String phone, String password) => jsonEncode(<String, Object?>{'verification_token': _proof, 'password': password});

  bool pendingMatches({required String phone, required String password}) => _pendingKey != null && _pendingBody == _bodyFor(phone, password);

  @override
  void dispose() {
    _disposed = true;
    super.dispose();
  }

  void _notify() {
    if (!_disposed) {
      notifyListeners();
    }
  }

  Future<void> loadConfig() async {
    final int epoch = ++_epoch;
    try {
      final ApiResponse response = await transport.send('GET', endpoints.config);
      if (epoch != _epoch) {
        return;
      }
      final Object? data = response.status == 200 ? response.data : null;
      final Object? mode = data is Map<String, Object?> ? data['mode'] : null;
      _mode = mode == 'SMS_OTP'
          ? ResetMode.smsOtp
          : mode == 'UNAVAILABLE'
              ? ResetMode.closed
              : ResetMode.unknown;
    } on AuthFailure catch (failure) {
      if (epoch != _epoch) {
        return;
      }
      _mode = ResetMode.unknown;
      _failure = failure;
    }
    _notify();
  }

  void begin() {
    _discardIntent();
  }

  void abandon() {
    _discardIntent();
  }

  void _discardIntent() {
    _epoch++;
    _busy = false;
    _done = false;
    _failure = null;
    _pendingKey = null;
    _pendingBody = null;
    _pendingPath = null;
    _clearOtp();
  }

  void _clearOtp() {
    _lockedOut = false;
    _otpStep = ResetOtpStep.idle;
    _verificationId = null;
    _otpPhone = null;
    _proof = null;
    _resendAt = null;
  }

  void phoneEdited(String phone) {
    if (_otpPhone != null && _otpPhone != phone.trim()) {
      _epoch++;
      _clearOtp();
      _failure = null;
      _busy = false;
      _notify();
    }
  }

  Future<bool> requestOtp(String phone) async {
    if (_busy || _mode != ResetMode.smsOtp || !canResend) {
      return false;
    }
    if (otpPhoneError(phone) != null) {
      _failure = const AuthFailure(AuthFailureKind.invalidPhone);
      _notify();
      return false;
    }
    final int epoch = ++_epoch;
    _lockedOut = false;
    _busy = true;
    _otpStep = ResetOtpStep.requesting;
    _failure = null;
    _notify();
    try {
      final ApiResponse response = await transport.send('POST', endpoints.otp, body: utf8.encode(jsonEncode(<String, Object?>{'phone': phone.trim()})));
      if (epoch != _epoch) {
        return false;
      }
      final Object? raw = response.status == 200 ? response.data : null;
      final Map<String, Object?>? data = raw is Map<String, Object?> ? raw : null;
      final Object? id = data?['verification_id'];
      if (data == null || id is! String) {
        throw failureOf(response);
      }
      final Object? resend = data['resend_after_seconds'];
      _verificationId = id;
      _otpPhone = phone.trim();
      _resendAt = _now.add(Duration(seconds: resend is int ? resend : 60));
      _otpStep = ResetOtpStep.requested;
      _busy = false;
      _notify();
      return true;
    } on AuthFailure catch (failure) {
      if (epoch != _epoch) {
        return false;
      }
      _otpStep = ResetOtpStep.idle;
      _failure = failure;
      final int? wait = failure.kind == AuthFailureKind.rateLimited ? failure.retryAfterSeconds : null;
      if (wait != null) {
        _resendAt = _now.add(Duration(seconds: wait));
      }
      _busy = false;
      _notify();
      return false;
    }
  }

  Future<bool> verifyOtp(String otp) async {
    final String? id = _verificationId;
    if (_busy || id == null || _otpStep != ResetOtpStep.requested) {
      return false;
    }
    final int epoch = ++_epoch;
    _busy = true;
    _otpStep = ResetOtpStep.verifying;
    _failure = null;
    _notify();
    try {
      final ApiResponse response = await transport.send('POST', '${endpoints.otp}/$id/verify', body: utf8.encode(jsonEncode(<String, Object?>{'otp': otp.trim()})));
      if (epoch != _epoch) {
        return false;
      }
      final Object? data = response.status == 200 ? response.data : null;
      final Object? token = data is Map<String, Object?> ? data['verification_token'] : null;
      if (token is! String) {
        throw failureOf(response);
      }
      _proof = token;
      _otpStep = ResetOtpStep.verified;
      _busy = false;
      _notify();
      return true;
    } on AuthFailure catch (failure) {
      if (epoch != _epoch) {
        return false;
      }
      if (failure.kind == AuthFailureKind.otpLocked) {
        _otpStep = ResetOtpStep.idle;
        _verificationId = null;
        _otpPhone = null;
        _proof = null;
        _lockedOut = true;
        _failure = failure;
        _busy = false;
        _notify();
        return false;
      }
      _otpStep = failure.kind == AuthFailureKind.otpInvalid || failure.outcomeUnknown ? ResetOtpStep.requested : ResetOtpStep.idle;
      if (_otpStep == ResetOtpStep.idle) {
        _resendAt = null;
        _verificationId = null;
      }
      _failure = failure;
      _busy = false;
      _notify();
      return false;
    }
  }

  Future<bool> submit({required String phone, required String password}) async {
    final bool smsReady = _mode == ResetMode.smsOtp && _proof != null && _otpStep == ResetOtpStep.verified;
    if (_busy || !smsReady) {
      return false;
    }
    final String body = _bodyFor(phone, password);
    final String key = _pendingBody == body && _pendingKey != null ? _pendingKey! : newIdempotencyKey();
    return _send(body, key, endpoints.submit);
  }

  Future<bool> retryPending() async {
    final String? body = _pendingBody;
    final String? key = _pendingKey;
    final String? path = _pendingPath;
    if (_busy || body == null || key == null || path == null) {
      return false;
    }
    return _send(body, key, path);
  }

  Future<bool> _send(String body, String key, String path) async {
    final int epoch = ++_epoch;
    _busy = true;
    _failure = null;
    _pendingBody = body;
    _pendingKey = key;
    _pendingPath = path;
    _notify();
    try {
      final ApiResponse response = await transport.send('POST', path, headers: <String, String>{'idempotency-key': key}, body: utf8.encode(body));
      if (epoch != _epoch) {
        return false;
      }
      final Object? data = response.status == 200 ? response.data : null;
      if (data is! Map<String, Object?> || data['next'] != 'LOGIN') {
        throw failureOf(response);
      }
      _pendingBody = null;
      _pendingKey = null;
      _pendingPath = null;
      _clearOtp();
      _done = true;
      _busy = false;
      _notify();
      if (session.status == SessionStatus.signedIn) {
        await session.revalidate();
      }
      return true;
    } on AuthFailure catch (failure) {
      if (epoch != _epoch) {
        return false;
      }
      final bool unknown = failure.outcomeUnknown;
      if (!unknown) {
        _pendingBody = null;
        _pendingKey = null;
        _pendingPath = null;
        if (failure.kind == AuthFailureKind.proofInvalid || failure.kind == AuthFailureKind.otpAlreadyUsed) {
          _clearOtp();
        }
      }
      _failure = failure;
      _busy = false;
      _notify();
      return false;
    }
  }
}
