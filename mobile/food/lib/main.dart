import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:n11_shared/n11_shared.dart';

import 'food_m14.dart';
import 'food_tabs.dart';
import 'image_picker_adapter.dart';
import 'ranking_gate.dart';
import 'market/market_api.dart';

void main() {
  WidgetsFlutterBinding.ensureInitialized();
  SystemChrome.setEnabledSystemUIMode(SystemUiMode.edgeToEdge);
  SystemChrome.setSystemUIOverlayStyle(const SystemUiOverlayStyle(
    statusBarColor: Colors.transparent,
    statusBarIconBrightness: Brightness.dark,
    statusBarBrightness: Brightness.light,
    systemStatusBarContrastEnforced: false,
    systemNavigationBarColor: N11Colors.white,
    systemNavigationBarIconBrightness: Brightness.dark,
  ));
  final AppConfig config = AppConfig.fromEnvironment();
  final SessionController session = createSessionController(ClientApp.food, config);
  final AppFlows flows = createFlows(ClientApp.food, session, config, picker: DeviceImagePicker(), pushPort: MethodChannelPushPort(), orderMapBuilder: foodMapBuilder(), orderPinPicker: foodPinPicker());
  session.start();
  final OpsClient? ops = createOpsClient(ClientApp.food, session, config);
  ops?.installCrashHooks();
  ops?.start();
  final RankingGate ranking = RankingGate(flows.m02!.discovery)..start();
  final market = MarketGate(MarketApi(flows))..start();
  runApp(foodApp(session: session, market: market, flows: flows, ranking: ranking, app: (List<TabSpec> tabs) => N11App(navigationIdentity: session.identity?.userId, brand: foodBrand, tabs: tabs, config: config, updates: ops?.updates, session: session, notifications: NotificationShell(controller: flows.notifications!, router: foodNotificationRouter(flows), push: flows.push), keepBottomNavOnChildRoutes: true)));
}
