import 'dart:async';
import 'dart:convert';

import 'package:flutter/foundation.dart';

import 'api_client.dart';
import 'device_bridge.dart';
import 'models.dart';
import 'native_auth.dart';
import 'saved_phone_store.dart';
import 'vn_mobile.dart';

enum SessionStatus {
  starting,
  guest,
  signedIn,

  unverified,
}

enum RegistrationMode { unknown, required, notRequired }

const String kConsentTermsVersion = 'terms-20261216-v4';
const String kConsentPrivacyVersion = 'privacy-20261216-v4';

enum PendingKind { register, login }

class PendingAuth {
  PendingAuth({required this.kind, required this.path, required this.body, required this.idempotencyKey, this.rememberPhone});

  final PendingKind kind;
  final String path;
  final String body;
  final String idempotencyKey;
  final String? rememberPhone;
}

class SessionController extends ChangeNotifier {
  SessionController({required this.api, required this.bridge, required this.ready, SavedPhoneStore? phoneStore, DateTime Function()? now}) : phoneStore = phoneStore ?? const PreferencesSavedPhoneStore(), _now = now ?? DateTime.now;

  static const Duration identityRefreshMinInterval = Duration(seconds: 30);

  final DateTime Function() _now;
  int _identitySeq = 0;
  bool _identityRefreshing = false;
  DateTime? _lastIdentityRefresh;

  final NativeAuthApi api;
  final DeviceBridge bridge;
  final SavedPhoneStore phoneStore;

  final bool ready;

  String? get apiBaseUrl {
    final ApiTransport transport = api.transport;
    return transport is HttpApiTransport ? transport.base.toString() : null;
  }

  SessionStatus _status = SessionStatus.starting;
  Identity? _identity;
  Profile? _profile;
  PendingAuth? _pending;
  AuthFailure? _lastFailure;
  bool _busy = false;
  bool _loggedOutNotice = false;
  bool _sessionEndedNotice = false;
  bool _logoutUnconfirmed = false;
  bool _accountDeletedNotice = false;
  bool _accountDeletedWalletOnly = false;
  RegistrationMode _registrationMode = RegistrationMode.unknown;
  int _epoch = 0;
  int _authAttempt = 0;
  int _storedAttempt = 0;
  int _sessionEnds = 0;
  Future<void> _tokenQueue = Future<void>.value();
  int _tokenPending = 0;
  bool _disposed = false;

  SessionStatus get status => _status;
  Identity? get identity => _identity;
  Profile? get profile => _profile;
  PendingAuth? get pending => _pending;
  AuthFailure? get lastFailure => _lastFailure;
  bool get busy => _busy;
  RegistrationMode get registrationMode => _registrationMode;

  bool get sessionEndedNotice => _sessionEndedNotice;

  bool get logoutUnconfirmed => _logoutUnconfirmed;
  bool get loggedOutNotice => _loggedOutNotice;

  bool get accountDeletedNotice => _accountDeletedNotice;

  bool get accountDeletedWalletOnly => _accountDeletedWalletOnly;

  @override
  void dispose() {
    _disposed = true;
    super.dispose();
  }

  Future<T> _tokenOp<T>(Future<T> Function() operation) {
    final Future<T> result = _tokenPending == 0 ? operation() : _tokenQueue.then((_) => operation());
    _tokenPending++;
    _tokenQueue = result.then<void>((_) {
      _tokenPending--;
    }, onError: (Object _) {
      _tokenPending--;
    });
    return result;
  }

  Future<String?> _readToken() => _tokenOp(() => bridge.readToken());

  Future<String?> _readTokenOrNull() async {
    try {
      return await _readToken();
    } on DeviceBridgeException {
      return null;
    }
  }

  void _notify() {
    if (!_disposed) {
      notifyListeners();
    }
  }

  void _setBusy(bool value) {
    _busy = value;
    _notify();
  }

  Future<void> start() async {
    final int epoch = ++_epoch;
    if (!ready) {
      _status = SessionStatus.guest;
      _notify();
      return;
    }
    String? token;
    try {
      token = await _readToken();
    } on DeviceBridgeException {
      token = null;
    }
    if (epoch != _epoch) {
      return;
    }
    if (token == null) {
      _status = SessionStatus.guest;
      _notify();
      return;
    }
    _status = SessionStatus.starting;
    _notify();
    await _validate(token, epoch);
  }

  Future<void> revalidate() async {
    final int epoch = ++_epoch;
    String? token;
    try {
      token = await _readToken();
    } on DeviceBridgeException {
      token = null;
    }
    if (epoch != _epoch) {
      return;
    }
    if (token == null) {
      _toGuest();
      return;
    }
    _status = SessionStatus.starting;
    _notify();
    await _validate(token, epoch);
  }

  Future<void> _validate(String token, int epoch) async {
    final int seq = _identitySeq;
    try {
      final ApiResponse response = await api.signedCall('GET', '/v1/client-auth/me', token: token);
      if (epoch != _epoch || seq != _identitySeq) {
        return;
      }
      if (response.status == 200) {
        final Identity? identity = Identity.tryParse(response.data);
        if (identity == null) {
          _status = SessionStatus.unverified;
          _lastFailure = const AuthFailure(AuthFailureKind.badResponse);
          _notify();
          return;
        }
        _setIdentity(identity);
        _setProfile(identity.profile);
        _status = SessionStatus.signedIn;
        _lastFailure = null;
        _notify();
        return;
      }
      final AuthFailure failure = failureOf(response);
      if (failure.kind == AuthFailureKind.sessionEnded || failure.kind == AuthFailureKind.deviceProofRefused) {
        await _endSession(epoch, notice: true);
        return;
      }
      _status = SessionStatus.unverified;
      _lastFailure = failure;
      _notify();
    } on AuthFailure catch (failure) {
      if (epoch != _epoch) {
        return;
      }
      _status = SessionStatus.unverified;
      _lastFailure = failure;
      _notify();
    } on DeviceBridgeException {
      if (epoch != _epoch) {
        return;
      }
      _status = SessionStatus.unverified;
      _lastFailure = const AuthFailure(AuthFailureKind.deviceUnsupported);
      _notify();
    }
  }

  Future<void> _endSession(int epoch, {required bool notice}) async {
    try {
      await _tokenOp(() => bridge.clearToken());
    // ignore: empty_catches
    } on DeviceBridgeException {
    }
    if (epoch != _epoch) {
      return;
    }
    _sessionEnds++;
    _toGuest();
    _sessionEndedNotice = notice;
    _notify();
  }

  void _toGuest() {
    _identity = null;
    _identitySeq++;
    _profile = null;
    _pending = null;
    _status = SessionStatus.guest;
    _notify();
  }

  void abandon() {
    if (_status == SessionStatus.signedIn) {
      return;
    }
    _epoch++;
    _busy = false;
    _pending = null;
    _lastFailure = null;
  }

  Future<void> endAfterAccountDeletion({bool walletOnly = false}) async {
    ++_epoch;
    _busy = false;
    _pending = null;
    try {
      await _tokenOp(() => bridge.clearToken());
    // ignore: empty_catches
    } on DeviceBridgeException {
    }
    if (!walletOnly) {
      unawaited(forgetSavedPhone(phoneStore));
    }
    _toGuest();
    _loggedOutNotice = false;
    _logoutUnconfirmed = false;
    _sessionEndedNotice = false;
    _accountDeletedNotice = true;
    _accountDeletedWalletOnly = walletOnly;
    _notify();
  }

  void dismissNotices() {
    _sessionEndedNotice = false;
    _loggedOutNotice = false;
    _accountDeletedNotice = false;
    _accountDeletedWalletOnly = false;
    _logoutUnconfirmed = false;
    _lastFailure = null;
    _notify();
  }

  Future<void> loadRegistrationMode() async {
    if (!ready) {
      return;
    }
    try {
      final ApiResponse response = await api.transport.send('GET', '/v1/client-auth/config');
      final Object? data = response.status == 200 ? response.data : null;
      final Object? mode = data is Map<String, Object?> ? data['registration_verification'] : null;
      _registrationMode = mode == 'REQUIRED'
          ? RegistrationMode.required
          : mode == 'NOT_REQUIRED'
              ? RegistrationMode.notRequired
              : RegistrationMode.unknown;
    } on AuthFailure {
      _registrationMode = RegistrationMode.unknown;
    }
    _notify();
  }

  Future<bool> register({required String phone, required String password, required String fullName, String? verificationToken}) async {
    final bool withProof = _registrationMode == RegistrationMode.required && verificationToken != null;
    final bool withoutProof = _registrationMode == RegistrationMode.notRequired;
    if (!withProof && !withoutProof) {
      return false;
    }
    return _begin(
      PendingKind.register,
      '/v1/client-auth/register',
      (Map<String, Object?> device) => jsonEncode(<String, Object?>{
        'phone': phone.trim(),
        'password': password,
        if (withProof) 'verification_token': verificationToken,
        'device': device,
        'full_name': fullName,
        'consent': <String, Object?>{'terms_version': kConsentTermsVersion, 'privacy_version': kConsentPrivacyVersion},
      }),
    );
  }

  Future<bool> login({required String phone, required String password, bool rememberPhone = false}) async {
    return _begin(
      PendingKind.login,
      '/v1/client-auth/login',
      (Map<String, Object?> device) => jsonEncode(<String, Object?>{'phone': phone.trim(), 'password': password, 'device': device}),
      rememberPhone: rememberPhone ? normalizeVnMobile(phone) : null,
    );
  }

  Future<String?> savedPhone() => readSavedPhone(phoneStore);

  Future<void> forgetPhone() => forgetSavedPhone(phoneStore);

  Future<bool> _begin(PendingKind kind, String path, String Function(Map<String, Object?> device) build, {String? rememberPhone}) async {
    if (!ready || _busy) {
      return false;
    }
    final int epoch = ++_epoch;
    _lastFailure = null;
    _sessionEndedNotice = false;
    _loggedOutNotice = false;
    _accountDeletedNotice = false;
    _accountDeletedWalletOnly = false;
    _setBusy(true);
    try {
      final String deviceBody = build(await api.deviceBlock());
      return await _send(PendingAuth(
        kind: kind, path: path, body: deviceBody, idempotencyKey: newIdempotencyKey(), rememberPhone: rememberPhone,
      ), epoch);
    } on AuthFailure catch (failure) {
      return _fail(failure, epoch);
    } on DeviceBridgeException catch (failure) {
      return _fail(AuthFailure(failure.failure == DeviceBridgeFailure.unsupported ? AuthFailureKind.deviceUnsupported : AuthFailureKind.deviceProofRefused), epoch);
    } finally {
      if (epoch == _epoch) {
        _setBusy(false);
      }
    }
  }

  Future<bool> retryPending() async {
    final PendingAuth? pending = _pending;
    if (pending == null || _busy) {
      return false;
    }
    final int epoch = ++_epoch;
    _lastFailure = null;
    _setBusy(true);
    try {
      return await _send(pending, epoch);
    } on AuthFailure catch (failure) {
      return _fail(failure, epoch);
    } on DeviceBridgeException {
      return _fail(const AuthFailure(AuthFailureKind.deviceProofRefused), epoch);
    } finally {
      if (epoch == _epoch) {
        _setBusy(false);
      }
    }
  }

  void cancelPending() {
    _pending = null;
    _lastFailure = null;
    _notify();
  }

  Future<bool> _send(PendingAuth pending, int epoch) async {
    _pending = pending;
    final int attempt = ++_authAttempt;
    final int seq = _identitySeq;
    final ApiResponse response = await api.authCall(pending.path, pending.body, pending.idempotencyKey);
    if (epoch != _epoch || seq != _identitySeq) {
      return false;
    }
    final bool created = response.status == 201 && pending.kind == PendingKind.register;
    final bool ok = response.status == 200 && pending.kind == PendingKind.login;
    if (!created && !ok) {
      throw failureOf(response, endpoint: pending.path);
    }
    final Object? data = response.data;
    final Identity? identity = Identity.tryParse(data);
    final Object? token = data is Map<String, Object?> ? data['access_token'] : null;
    if (identity == null || token is! String) {
      throw const AuthFailure(AuthFailureKind.badResponse);
    }
    final bool stored = await _tokenOp(() async {
      if (attempt != _authAttempt) {
        return false;
      }
      await bridge.storeToken(token);
      _storedAttempt = attempt;
      return true;
    });
    if (!stored || epoch != _epoch || seq != _identitySeq) {
      if (stored) {
        await _tokenOp(() async {
          if (_storedAttempt <= attempt) {
            try {
              await bridge.clearToken();
            // ignore: empty_catches
            } on DeviceBridgeException {
            }
          }
        });
      }
      return false;
    }
    _sessionEndedNotice = false;
    _loggedOutNotice = false;
    _accountDeletedNotice = false;
    _accountDeletedWalletOnly = false;
    _setIdentity(identity);
    _setProfile(identity.profile);
    _pending = null;
    _status = SessionStatus.signedIn;
    _notify();
    final String? phoneToRemember = pending.rememberPhone;
    if (phoneToRemember != null) {
      await rememberSavedPhone(phoneStore, phoneToRemember);
    }
    return true;
  }

  bool _fail(AuthFailure failure, int epoch) {
    if (epoch != _epoch) {
      return false;
    }
    final bool unknown = failure.outcomeUnknown;
    if (!unknown) {
      _pending = null;
    }
    _lastFailure = failure;
    _notify();
    return false;
  }

  int get sessionEpoch => _epoch;

  Future<ApiResponse> protectedCall(String method, String path, {String? body, String? idempotencyKey, Duration? timeout}) async {
    if (_status != SessionStatus.signedIn) {
      throw const AuthFailure(AuthFailureKind.sessionEnded);
    }
    final int epoch = _epoch;
    String? token;
    try {
      token = await _readToken();
    } on DeviceBridgeException {
      throw const AuthFailure(AuthFailureKind.deviceUnsupported);
    }
    if (token == null) {
      await _endSession(epoch, notice: true);
      throw const AuthFailure(AuthFailureKind.sessionEnded);
    }
    try {
      final ApiResponse response = await api.signedCall(method, path, token: token, body: body, idempotencyKey: idempotencyKey, timeout: timeout);
      if (epoch != _epoch) {
        throw const AuthFailure(AuthFailureKind.sessionEnded);
      }
      if (response.status == 401) {
        await _endSession(epoch, notice: true);
        throw const AuthFailure(AuthFailureKind.sessionEnded);
      }
      return response;
    } on DeviceBridgeException {
      throw const AuthFailure(AuthFailureKind.deviceProofRefused);
    }
  }

  Future<void> refreshIdentity() async {
    final int epoch = _epoch;
    final int seq = _identitySeq;
    final ApiResponse response = await protectedCall('GET', '/v1/client-auth/me');
    if (epoch != _epoch || seq != _identitySeq) {
      return;
    }
    final Identity? identity = response.status == 200 ? Identity.tryParse(response.data) : null;
    if (identity == null) {
      throw response.status == 200 ? const AuthFailure(AuthFailureKind.badResponse) : failureOf(response);
    }
    _setIdentity(identity);
    _setProfile(identity.profile);
    _notify();
  }

  void _setProfile(Profile profile) {
    _profile = profile;
    _identitySeq++;
  }

  void _setIdentity(Identity identity) {
    _identity = identity;
    _identitySeq++;
  }

  Future<void> refreshIdentityIfStale() async {
    final Identity? before = _identity;
    if (_status != SessionStatus.signedIn || before == null || _identityRefreshing || _disposed) {
      return;
    }
    final DateTime now = _now();
    final DateTime? last = _lastIdentityRefresh;
    if (last != null && now.difference(last) < identityRefreshMinInterval) {
      return;
    }
    _lastIdentityRefresh = now;
    _identityRefreshing = true;
    final int epoch = _epoch;
    final int seq = _identitySeq;
    try {
      final ApiResponse response = await protectedCall('GET', '/v1/client-auth/me');
      if (epoch != _epoch || seq != _identitySeq || _disposed || response.status != 200) {
        return;
      }
      final Identity? identity = Identity.tryParse(response.data);
      if (identity == null || identity.userId != before.userId) {
        return;
      }
      _setIdentity(identity);
      _setProfile(identity.profile);
      if (_identityShowsDifferently(before, identity)) {
        _notify();
      }
    // ignore: empty_catches
    } on Object {
    } finally {
      _identityRefreshing = false;
    }
  }

  static bool _identityShowsDifferently(Identity a, Identity b) =>
      a.profile.fullName != b.profile.fullName ||
      a.profile.version != b.profile.version ||
      a.phoneNormalized != b.phoneNormalized ||
      a.lockedWalletOnly != b.lockedWalletOnly ||
      a.deletionLocked != b.deletionLocked ||
      a.activeRole != b.activeRole ||
      !listEquals(a.availableRoles, b.availableRoles) ||
      a.customerAccess != b.customerAccess ||
      a.onboardingRequired != b.onboardingRequired ||
      a.roleSelectionRequired != b.roleSelectionRequired ||
      a.shopOnboarding != b.shopOnboarding ||
      a.driverOnboarding != b.driverOnboarding ||
      a.phoneVerification != b.phoneVerification;

  String? _contextKey;
  String? _contextBody;

  Future<void> selectContext(String context) async {
    final int epoch = _epoch;
    final int seq = _identitySeq;
    final String body = jsonEncode(<String, Object?>{'context': context});
    final String key = _contextBody == body && _contextKey != null ? _contextKey! : newIdempotencyKey();
    _contextBody = body;
    _contextKey = key;
    final ApiResponse response;
    try {
      response = await protectedCall('POST', '/v1/client-auth/context', body: body, idempotencyKey: key);
    } on AuthFailure catch (failure) {
      if (!failure.outcomeUnknown) {
        _contextBody = null;
        _contextKey = null;
      }
      rethrow;
    }
    final AuthFailure? refusal = response.status == 200 ? null : failureOf(response);
    if (refusal == null || !refusal.outcomeUnknown) {
      _contextBody = null;
      _contextKey = null;
    }
    if (epoch != _epoch || seq != _identitySeq) {
      return;
    }
    final Identity? identity = refusal == null ? Identity.tryParse(response.data) : null;
    if (identity == null) {
      throw refusal ?? const AuthFailure(AuthFailureKind.badResponse);
    }
    _setIdentity(identity);
    _setProfile(identity.profile);
    _notify();
  }

  Future<void> logout() async {
    final int epoch = ++_epoch;
    String? token;
    try {
      token = await _readToken();
    } on DeviceBridgeException {
      token = null;
    }
    _busy = false;
    _toGuest();
    _loggedOutNotice = true;
    _logoutUnconfirmed = false;
    try {
      await _tokenOp(() => bridge.clearToken());
    // ignore: empty_catches
    } on DeviceBridgeException {
    }
    _notify();
    if (token == null || !ready) {
      return;
    }
    try {
      final ApiResponse response = await api.signedCall('POST', '/v1/client-auth/logout', token: token, body: '{}');
      if (response.status != 204 && failureOf(response).kind != AuthFailureKind.sessionEnded) {
        _logoutUnconfirmed = true;
      }
    } on AuthFailure {
      _logoutUnconfirmed = true;
    } on DeviceBridgeException {
      _logoutUnconfirmed = true;
    }
    if (epoch == _epoch || _status == SessionStatus.guest) {
      _notify();
    }
  }

  Future<bool> loadProfile() async {
    final int epoch = _epoch;
    final int seq = _identitySeq;
    final String? token = await _readTokenOrNull();
    if (token == null) {
      return false;
    }
    try {
      final ApiResponse response = await api.signedCall('GET', '/v1/customer/me/profile', token: token);
      if (epoch != _epoch || seq != _identitySeq) {
        return false;
      }
      if (response.status != 200) {
        throw failureOf(response);
      }
      final Object? data = response.data;
      if (data is Map<String, Object?> && data['version'] is int) {
        _setProfile(Profile(fullName: data['full_name'] as String?, version: data['version']! as int));
        _lastFailure = null;
        _notify();
        return true;
      }
      throw const AuthFailure(AuthFailureKind.badResponse);
    } on AuthFailure catch (failure) {
      await _handleSessionFailure(failure, epoch);
      return false;
    } on DeviceBridgeException {
      await _handleSessionFailure(const AuthFailure(AuthFailureKind.deviceProofRefused), epoch);
      return false;
    }
  }

  Future<ProfileSave> saveProfile(String fullName, {required int expectedVersion}) async {
    final int version = expectedVersion;
    if (_busy) {
      return ProfileSave.failed;
    }
    final int epoch = _epoch;
    final int sessionEnds = _sessionEnds;
    final String? token = await _readTokenOrNull();
    if (token == null) {
      return ProfileSave.failed;
    }
    final String body = jsonEncode(<String, Object?>{'full_name': fullName, 'expected_version': version});
    final String key = _profileKey != null && _profileBody == body ? _profileKey! : newIdempotencyKey();
    _profileKey = key;
    _profileBody = body;
    _setBusy(true);
    try {
      final ApiResponse response = await api.signedCall('PUT', '/v1/customer/me/profile', token: token, body: body, idempotencyKey: key);
      if (epoch != _epoch || sessionEnds != _sessionEnds) {
        return ProfileSave.failed;
      }
      if (response.status == 200) {
        final Object? data = response.data;
        if (data is Map<String, Object?> && data['version'] is int) {
          final int savedVersion = data['version']! as int;
          final int? appliedVersion = _profile?.version;
          if (appliedVersion == null || appliedVersion <= savedVersion) {
            _setProfile(Profile(fullName: data['full_name'] as String?, version: savedVersion));
            _lastFailure = null;
          }
          _profileKey = null;
          _profileBody = null;
          _notify();
          return ProfileSave.saved;
        }
        throw const AuthFailure(AuthFailureKind.badResponse);
      }
      final AuthFailure failure = failureOf(response);
      if (failure.kind == AuthFailureKind.versionConflict) {
        _profileKey = null;
        _profileBody = null;
        await loadProfile();
        return ProfileSave.conflict;
      }
      throw failure;
    } on AuthFailure catch (failure) {
      await _handleSessionFailure(failure, epoch);
      return failure.outcomeUnknown ? ProfileSave.unknown : ProfileSave.failed;
    } on DeviceBridgeException {
      await _handleSessionFailure(const AuthFailure(AuthFailureKind.deviceProofRefused), epoch);
      return ProfileSave.failed;
    } finally {
      if (epoch == _epoch) {
        _setBusy(false);
      }
    }
  }

  String? _profileKey;
  String? _profileBody;

  Future<void> _handleSessionFailure(AuthFailure failure, int epoch) async {
    if (epoch != _epoch) {
      return;
    }
    if (failure.kind == AuthFailureKind.sessionEnded) {
      await _endSession(epoch, notice: true);
      return;
    }
    _lastFailure = failure;
    _notify();
  }
}

enum ProfileSave { saved, conflict, unknown, failed }
