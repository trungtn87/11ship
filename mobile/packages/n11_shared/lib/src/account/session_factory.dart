import 'dart:async';

import '../addresses/address_controller.dart';
import '../addresses/address_models.dart';
import '../addresses/http_address_api.dart';
import '../config.dart';
import '../flows/driver_controller.dart';
import '../flows/location.dart';
import '../flows/reset_controller.dart';
import '../flows/shop_controller.dart';
import '../m02/m02_flows.dart';
import '../m02/discovery_models.dart';
import '../m02/http_m02_api.dart';
import '../m02/menu_models.dart';
import '../m07/m07_http.dart';
import '../m11/m11_http.dart';
import '../m11/m11_source.dart';
import '../m07/m07_sample.dart';
import '../m07/m07_source.dart';
import '../m07/m07_widgets.dart';
import '../m10/m10_cart.dart';
import '../m10/own_shop.dart';
import '../m10/m10_http.dart';
import '../m10/m10_sample.dart';
import '../m10/m10_source.dart';
import '../m08/m08_controller.dart';
import '../m08/m08_http.dart';
import '../m08/m08_push.dart';
import '../m08/m08_source.dart';
import 'api_client.dart';
import 'device_bridge.dart';
import 'native_auth.dart';
import 'saved_phone_store.dart';
import 'session_controller.dart';

SessionController createSessionController(ClientApp app, AppConfig config, {ApiTransport? transport, DeviceBridge? bridge, SavedPhoneStore? phoneStore, DateTime Function()? now}) {
  final Uri? base = config.apiUri;
  final bool ready = base != null;
  final DeviceBridge deviceBridge = bridge ?? MethodChannelDeviceBridge(environment: config.deviceEnvironment);
  final ApiTransport http = transport ?? HttpApiTransport(base: base ?? Uri.parse('https://invalid.invalid'));
  return SessionController(
    api: NativeAuthApi(app: app, transport: http, bridge: deviceBridge, environment: config.deviceEnvironment),
    bridge: deviceBridge,
    ready: ready,
    phoneStore: phoneStore,
    now: now,
  );
}

class AppFlows {
  AppFlows({required this.session, required this.reset, this.shop, this.driver, this.m02, this.addresses, this.shopDeliveries, this.shipperDeliveries, this.customerDeliveries, this.orders, this.notifications, this.notificationSource, this.push, this.feedback, this.picker = const NoImagePicker()});

  final SessionController session;
  final ResetController reset;
  final ShopController? shop;
  final DriverController? driver;

  final M02Flows? m02;

  final AddressBookController? addresses;

  final ShopDeliverySource? shopDeliveries;

  final ShipperDeliverySource? shipperDeliveries;

  final CustomerDeliverySource? customerDeliveries;

  final OrderRuntime? orders;

  final NotificationController? notifications;
  final NotificationSource? notificationSource;
  final PushSync? push;

  final M11Source? feedback;

  final ImagePickerPort picker;
}

AppFlows createFlows(
  ClientApp app,
  SessionController session,
  AppConfig config, {
  ApiTransport? transport,
  LocationProvider? location,
  MenuApi? menuApi,
  PublicShopApi? publicApi,
  DiscoveryApi? discoveryApi,
  ImagePickerPort picker = const NoImagePicker(),
  AddressApi? addressApi,
  NotificationSource? notificationSource,
  PushPort pushPort = const NoPushPort(),
  M11Source? feedbackSource,
  CustomerDeliverySource? customerDeliveries,
  OrderRuntime? orderRuntime,
  M07MapBuilder? orderMapBuilder,
  M07PinPickerBuilder? orderPinPicker,
}) {
  final ApiTransport http = transport ?? HttpApiTransport(base: config.apiUri ?? Uri.parse('https://invalid.invalid'));
  final LocationProvider where = location ?? MethodChannelLocationProvider();
  final Uri base = config.apiUri ?? Uri.parse('https://invalid.invalid');
  final ShopController? shop = app == ClientApp.food ? ShopController(session: session, location: where, picker: picker) : null;
  final NotificationSource inbox = notificationSource ?? HttpNotificationSource(session: session);
  final NotificationController inboxController = NotificationController(session: session, source: inbox);
  inboxController.onUnreadChanged = (int unread) => unawaited(pushPort.setBadge(unread));
  final AddressBookController? book = app == ClientApp.food ? AddressBookController(api: addressApi ?? HttpAddressApi(session: session), session: session) : null;
  final M11Source feedback = feedbackSource ?? HttpM11Source(session: session);
  final OrderRuntime? orders = app == ClientApp.food ? (orderRuntime ?? _orderRuntime(session, book, where, orderMapBuilder, orderPinPicker, feedback, picker)) : null;
  OrderRuntime.current = orders;
  return AppFlows(
    orders: orders,
    notificationSource: inbox,
    feedback: feedback,
    picker: picker,
    notifications: inboxController,
    push: PushSync(session: session, source: inbox, port: pushPort, onTap: inboxController.requestOpen),
    session: session,
    reset: ResetController(transport: http, session: session),
    shop: shop,
    driver: app == ClientApp.ship ? DriverController(session: session) : null,
    addresses: book,
    shopDeliveries: app == ClientApp.food ? (kM07UiPreview ? SampleShopSource() : HttpShopDeliverySource(session: session)) : null,
    shipperDeliveries: app == ClientApp.ship ? (kM07UiPreview ? SampleShipperSource() : HttpShipperDeliverySource(session: session)) : null,
    customerDeliveries: customerDeliveries ?? (app == ClientApp.food ? (kM07UiPreview ? SampleCustomerDeliverySource() : HttpCustomerDeliverySource(session: session)) : null),
    m02: app == ClientApp.food
        ? createM02Flows(
            session: session,
            location: where,
            onboarding: shop,
            menuApi: menuApi ?? HttpMenuApi(session: session, base: base),
            publicApi: publicApi ?? HttpPublicShopApi(transport: http, base: base),
            discoveryApi: discoveryApi ?? HttpDiscoveryApi(transport: http, base: base),
            picker: picker,
            feedback: feedback,
          )
        : null,
  );
}

OrderRuntime _orderRuntime(SessionController session, AddressBookController? book, LocationProvider location, M07MapBuilder? mapBuilder, M07PinPickerBuilder? pinPicker, M11Source feedback, ImagePickerPort picker) {
  final SampleOrderStore? store = kM10UiPreview ? SampleOrderStore() : null;
  final CustomerOrderSource customer = store != null ? SampleCustomerOrders(store) : HttpCustomerOrderSource(session: session);
  final ShopOrderSource shop = store != null ? SampleShopOrders(store) : HttpShopOrderSource(session: session);
  final CartController cart = CartController(source: customer, isOwnShop: OwnShopLookup(session).owns);
  SessionStatus last = session.status;
  session.addListener(() {
    final SessionStatus now = session.status;
    if (now == last) {
      return;
    }
    last = now;
    if (now == SessionStatus.signedIn) {
      cart.load();
    } else if (now == SessionStatus.guest) {
      cart.adopt(null);
    }
  });
  if (session.status == SessionStatus.signedIn) {
    cart.load();
  }
  return OrderRuntime(
    customer: customer,
    shop: shop,
    cart: cart,
    addresses: book,
    session: session,
    location: location,
    feedback: feedback,
    picker: picker,
    mapBuilder: mapBuilder,
    pinPicker: pinPicker,
    canOrder: () => session.status == SessionStatus.signedIn && (session.identity?.customerAccess ?? false),
  );
}
