import 'package:flutter/foundation.dart';

@immutable
class Profile {
  const Profile({required this.fullName, required this.version});

  final String? fullName;
  final int? version;
}

@immutable
class Identity {
  const Identity({
    required this.userId,
    required this.phoneNormalized,
    required this.availableRoles,
    required this.activeRole,
    required this.profile,
    required this.customerAccess,
    required this.onboardingRequired,
    required this.roleSelectionRequired,
    required this.sessionExpiresAt,
    this.shopOnboarding = 'NOT_STARTED',
    this.driverOnboarding = 'NOT_STARTED',
    this.lockedWalletOnly = false,
    this.deletionLocked = false,
    this.phoneVerification = 'VERIFIED',
  });

  final String userId;
  final String phoneNormalized;
  final List<String> availableRoles;
  final String? activeRole;
  final Profile profile;
  final bool customerAccess;
  final bool onboardingRequired;
  final bool roleSelectionRequired;
  final DateTime? sessionExpiresAt;

  final String shopOnboarding;
  final String driverOnboarding;

  final bool lockedWalletOnly;

  final bool deletionLocked;

  final String phoneVerification;

  bool get phoneUnverified => phoneVerification != 'VERIFIED';

  static Identity? tryParse(Object? data) {
    if (data is! Map<String, Object?>) {
      return null;
    }
    final Object? userId = data['user_id'];
    final Object? phone = data['phone_normalized'];
    final Object? roles = data['available_roles'];
    final Object? active = data['active_role'];
    final Object? profile = data['profile'];
    final Object? capabilities = data['capabilities'];
    if (userId is! String || phone is! String || roles is! List<Object?> || profile is! Map<String, Object?> || capabilities is! Map<String, Object?>) {
      return null;
    }
    final Object? fullName = profile['full_name'];
    final Object? version = profile['version'];
    final Object? customerAccess = capabilities['customer_access'];
    final Object? onboardingRequired = data['onboarding_required'];
    final Object? roleSelection = data['role_selection_required'];
    if ((fullName != null && fullName is! String) || (version != null && version is! int) || customerAccess is! bool) {
      return null;
    }
    final Object? session = data['session'];
    DateTime? expires;
    if (session is Map<String, Object?> && session['expires_at'] is String) {
      expires = DateTime.tryParse(session['expires_at']! as String);
    }
    final Object? onboarding = data['onboarding'];
    return Identity(
      shopOnboarding: onboarding is Map<String, Object?> && onboarding['shop'] is String ? onboarding['shop']! as String : 'NOT_STARTED',
      driverOnboarding: onboarding is Map<String, Object?> && onboarding['driver'] is String ? onboarding['driver']! as String : 'NOT_STARTED',
      userId: userId,
      phoneNormalized: phone,
      availableRoles: <String>[for (final Object? r in roles) if (r is String) r],
      activeRole: active is String ? active : null,
      profile: Profile(fullName: fullName as String?, version: version as int?),
      customerAccess: customerAccess,
      onboardingRequired: onboardingRequired is bool && onboardingRequired,
      roleSelectionRequired: roleSelection is bool && roleSelection,
      sessionExpiresAt: expires,
      lockedWalletOnly: data['account_status'] == 'LOCKED' && data['limited_access'] == 'WALLET_ONLY',
      deletionLocked: data['account_status'] == 'LOCKED' && data['limited_access'] == 'WALLET_ONLY' && data['deletion_locked'] == true,
      phoneVerification: data['phone_verification_status'] is String ? data['phone_verification_status']! as String : 'VERIFIED',
    );
  }

  String get maskedPhone {
    final String p = phoneNormalized;
    if (p.length < 6) {
      return '••••';
    }
    return '${p.substring(0, p.length - 8)}••• •••${p.substring(p.length - 2)}';
  }
}

String withRequestTrace(String message, String? requestId) => message;

@immutable
class AuthFailure implements Exception {
  const AuthFailure(this.kind, {this.code, this.status, this.endpoint, this.requestId, this.attemptsRemaining, this.retryAfterSeconds, this.reason, this.field});

  final AuthFailureKind kind;
  final String? code;
  final int? status;

  final int? attemptsRemaining;

  final int? retryAfterSeconds;

  final String? reason;

  final String? field;

  final String? endpoint;
  final String? requestId;

  String? get diagnostic => endpoint == null ? null :
      '$endpoint · HTTP ${status ?? "?"} · ${code ?? "UNKNOWN"} · request_id=${requestId ?? "unavailable"}';

  bool get outcomeUnknown =>
      kind == AuthFailureKind.unknownOutcome ||
      (kind == AuthFailureKind.serverUnavailable && (code == 'TRANSACTION_OUTCOME_UNKNOWN' || status == 502 || status == 504));

  @override
  String toString() => 'AuthFailure($kind, $code, $status)';
}

enum AuthFailureKind {
  unknownOutcome,

  tls,

  invalidCredentials,

  sessionEnded,

  deviceUnsupported,

  deviceProofRefused,

  serverUnavailable,

  versionConflict,

  phoneRegistered,

  notReplayable,

  accountDisabled,

  accountRecoverable,

  passwordResetDisabled,

  verificationModeChanged,

  badRequest,

  rateLimited,

  verificationUnsupported,

  badResponse,

  stateConflict,

  invalidServiceArea,

  pickupOutsideArea,

  roleNotAvailable,

  otpInvalid,

  otpExpired,

  otpAlreadyUsed,

  proofInvalid,

  otpLocked,

  invalidPhone,
}
