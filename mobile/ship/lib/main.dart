import 'package:flutter/material.dart';
import 'package:n11_shared/n11_shared.dart';

import 'image_picker_adapter.dart';
import 'ship_online.dart';
import 'ship_tabs.dart';

void main() {
  WidgetsFlutterBinding.ensureInitialized();
  final AppConfig config = AppConfig.fromEnvironment();
  final SessionController session = createSessionController(ClientApp.ship, config);
  final AppFlows flows = createFlows(ClientApp.ship, session, config, picker: DeviceImagePicker(), pushPort: MethodChannelPushPort());
  session.start();
  shipOnlineFor(session, driver: flows.driver).attach();
  final OpsClient? ops = createOpsClient(ClientApp.ship, session, config);
  ops?.installCrashHooks();
  ops?.start();
  runApp(ListenableBuilder(listenable: session, builder: (BuildContext context, Widget? child) {
    final openOffers = ValueNotifier<bool>(false);
    return N11App(
      navigationIdentity: session.identity?.userId,
      brand: shipBrand,
      tabs: buildShipTabs(session, flows: flows, openOffersRequest: openOffers),
      config: config,
      updates: ops?.updates,
      session: session,
      notifications: NotificationShell(controller: flows.notifications!, router: shipNotificationRouter(session, flows, openOffers), push: flows.push),
    );
  }));
}
