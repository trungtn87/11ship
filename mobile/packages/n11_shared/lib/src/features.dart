// Which business actions of the phone apps are connected to a real backend. This is the single place the UI reads to decide
// "button enabled" vs "button disabled with its reason" (03-ui-catalog C10). Nothing here is fake: an action that is not wired is
// NOT simulated, it is disabled and says why. Same wording as apps/client-shared/src/features.ts.
//
// The wallet also requires a positive server flag, distributed by FeatureScope after the public startup check.

import 'package:flutter/material.dart';

enum FeatureId { authRegister, authLogin, authProfile, shopManage, driverProfile, passwordReset, receiveOrders, wallet }

class FeatureStatus {
  const FeatureStatus({required this.wired, required this.reason, required this.package});

  final bool wired;

  /// Visible reason shown next to the disabled control. Vietnamese, says what is missing, never "error".
  final String reason;

  /// Design-set work package that delivers the missing backend/contract piece.
  final String package;
}

/// What an action says while it is not available in this build.
/// Wording stays neutral: no build, module or platform names.
const String kUnavailableReason = 'Chưa dùng được lúc này.';

const Map<FeatureId, FeatureStatus> _staticFeatures = <FeatureId, FeatureStatus>{
  // M01-ANDROID: register, login, own profile and logout are connected to the real server (device-bound session).
  FeatureId.authRegister: FeatureStatus(wired: true, reason: '', package: 'M01-ANDROID'),
  FeatureId.authLogin: FeatureStatus(wired: true, reason: '', package: 'M01-ANDROID'),
  FeatureId.authProfile: FeatureStatus(wired: true, reason: '', package: 'M01-ANDROID'),
  // M01-ANDROID remaining flows: shop profile + location + context, driver profile, test password reset.
  FeatureId.shopManage: FeatureStatus(wired: true, reason: '', package: 'M01-QUAN'),
  FeatureId.driverProfile: FeatureStatus(wired: true, reason: '', package: 'M01-XE'),
  FeatureId.passwordReset: FeatureStatus(wired: true, reason: '', package: 'M01-RESET'),
  FeatureId.receiveOrders: FeatureStatus(wired: false, reason: kUnavailableReason, package: 'M01-XE'),
};

/// Carries the latest public startup response above all app navigators.
class FeatureScope extends InheritedWidget {
  const FeatureScope({super.key, required this.walletUiEnabled, required super.child});

  final bool walletUiEnabled;

  @override
  bool updateShouldNotify(FeatureScope oldWidget) => walletUiEnabled != oldWidget.walletUiEnabled;
}

FeatureStatus featureStatus(FeatureId id, [BuildContext? context]) {
  if (id == FeatureId.wallet) {
    final enabled = context?.dependOnInheritedWidgetOfExactType<FeatureScope>()?.walletUiEnabled ?? false;
    return FeatureStatus(wired: enabled, reason: enabled ? '' : FrameReasons.soon, package: 'M04');
  }
  return _staticFeatures[id]!;
}

String featureReason(FeatureId id, [BuildContext? context]) => featureStatus(id, context).reason;

bool isWired(FeatureId id, [BuildContext? context]) => featureStatus(id, context).wired;

/// If the flag changes inside a wallet flow, dismiss its detail screens and dialogs too.
class WalletRouteGuard extends StatefulWidget {
  const WalletRouteGuard({super.key, required this.child});
  final Widget child;

  @override
  State<WalletRouteGuard> createState() => _WalletRouteGuardState();
}

class _WalletRouteGuardState extends State<WalletRouteGuard> {
  bool _enabled = false;

  @override
  void didChangeDependencies() {
    super.didChangeDependencies();
    final wasEnabled = _enabled;
    _enabled = isWired(FeatureId.wallet, context);
    if (!wasEnabled || _enabled) return;
    final route = ModalRoute.of(context);
    if (route == null || route.isCurrent) return;
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (mounted && !_enabled && route.isActive) {
        route.navigator?.popUntil((entry) => entry == route);
      }
    });
  }

  @override
  Widget build(BuildContext context) => _enabled
      ? widget.child
      : Scaffold(appBar: AppBar(), body: const Center(child: Text(FrameReasons.soon)));
}

/// Reasons for the screens that are only frames in this test build (no data source exists for them yet).
abstract final class FrameReasons {
  static const String soon = 'Sắp có';
  static const String empty = 'Chưa có dữ liệu để hiển thị.';
}
