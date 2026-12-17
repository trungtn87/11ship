
import 'package:flutter/material.dart';

enum FeatureId { authRegister, authLogin, authProfile, shopManage, driverProfile, passwordReset, receiveOrders, wallet }

class FeatureStatus {
  const FeatureStatus({required this.wired, required this.reason, required this.package});

  final bool wired;

  final String reason;

  final String package;
}

const String kUnavailableReason = 'Chưa dùng được lúc này.';

const Map<FeatureId, FeatureStatus> _staticFeatures = <FeatureId, FeatureStatus>{
  FeatureId.authRegister: FeatureStatus(wired: true, reason: '', package: 'M01-ANDROID'),
  FeatureId.authLogin: FeatureStatus(wired: true, reason: '', package: 'M01-ANDROID'),
  FeatureId.authProfile: FeatureStatus(wired: true, reason: '', package: 'M01-ANDROID'),
  FeatureId.shopManage: FeatureStatus(wired: true, reason: '', package: 'M01-QUAN'),
  FeatureId.driverProfile: FeatureStatus(wired: true, reason: '', package: 'M01-XE'),
  FeatureId.passwordReset: FeatureStatus(wired: true, reason: '', package: 'M01-RESET'),
  FeatureId.receiveOrders: FeatureStatus(wired: false, reason: kUnavailableReason, package: 'M01-XE'),
};

class FeatureScope extends InheritedWidget {
  const FeatureScope({super.key, required this.walletUiEnabled, this.rememberPhoneEnabled = false, required super.child});

  final bool walletUiEnabled;
  final bool rememberPhoneEnabled;

  static bool rememberPhoneOf(BuildContext context) => context.dependOnInheritedWidgetOfExactType<FeatureScope>()?.rememberPhoneEnabled ?? false;

  @override
  bool updateShouldNotify(FeatureScope oldWidget) => walletUiEnabled != oldWidget.walletUiEnabled || rememberPhoneEnabled != oldWidget.rememberPhoneEnabled;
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

abstract final class FrameReasons {
  static const String soon = 'Sắp có';
  static const String empty = 'Chưa có dữ liệu để hiển thị.';
}
