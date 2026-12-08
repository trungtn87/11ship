import 'package:flutter/material.dart';
import 'package:n11_shared/n11_shared.dart';
import 'food_m14.dart';

// 11Food screens of the app (catalog F01-F04). Same layout, wording and rules as apps/food-web/src/screens.ts: nobody is
// signed in and every business action is unavailable with a visible reason. No screen invents shops, dishes, orders, balances or
// activity: an empty screen says "no data yet".

/// How an opened notification reaches its object in 11Food: a delivery opens its detail (which loads the CURRENT state and decides the right again), a list
/// opens the Orders tab, the shop profile opens the shop tab. Nothing here decides a right.
NotificationRouter foodNotificationRouter(AppFlows flows) =>
    (BuildContext context, NotificationItem? item, OpenOutcome outcome,
        ShellActions actions) async {
      final NotificationTarget? target = outcome.target;
      if (target == null) {
        return;
      }
      Future<void> openInTab(String tab, Widget page) async {
        actions.goTab(tab);
        await WidgetsBinding.instance.endOfFrame;
        if (actions.push != null) {
          await actions.push!.call<dynamic>(n11Route(page));
        } else if (context.mounted) {
          await Navigator.of(context).push(n11Route(page));
        }
      }

      switch (target.type) {
        case TargetType.financeRequest:
          // A notification can be tapped while a shop owner is using the Customer context.
          // Switch context on that explicit action; never open shop finance under a customer session.
          if (target.id == null) break;
          if (flows.session.identity?.activeRole != 'SHOP_OWNER') {
            if (flows.session.identity?.availableRoles.contains('SHOP_OWNER') !=
                true) {
              if (context.mounted) {
                ScaffoldMessenger.of(context).showSnackBar(const SnackBar(
                    content: Text('Tài khoản không có quyền quản lý quán.')));
              }
              break;
            }
            try {
              await flows.session.selectContext('SHOP_OWNER');
            } on Object {
              if (context.mounted) {
                ScaffoldMessenger.of(context).showSnackBar(const SnackBar(
                    content: Text(
                        'Không thể chuyển sang vai trò Quán. Vui lòng thử lại.')));
              }
              break;
            }
            if (!context.mounted ||
                flows.session.identity?.activeRole != 'SHOP_OWNER') {
              break;
            }
          }
          await openInTab(
              'account',
              FinanceRequestsScreen(
                  session: flows.session,
                  shopPayments: true,
                  requestId: target.id));
        case TargetType.delivery:
          final ShopDeliverySource? source = flows.shopDeliveries;
          final CustomerDeliverySource? customerSource = flows.customerDeliveries;
          final bool shopHat = flows.session.identity?.activeRole == 'SHOP_OWNER';
          if (shopHat && source != null && target.id != null) {
            // One page per food order: a delivery that belongs to an order opens that order (the server already answers with the order for such a notice; this
            // keeps any other way in from showing a second page). The delivery's own link decides, never a code. A direct delivery opens as itself.
            final String? orderId = await _orderOfDelivery(source, target.id!);
            if (orderId != null && flows.orders != null) {
              await openInTab('orders', _orderPage(flows, orderId));
            } else {
              await openInTab(
                  'orders',
                  ShopDeliveryDetailScreen(
                      source: source,
                      deliveryId: target.id!,
                      feedbackSlot: _feedbackSlot(flows)));
            }
          } else if (!shopHat && customerSource != null && target.id != null) {
            await openInTab(
                'orders',
                CustomerDeliveryDetailScreen(
                    source: customerSource,
                    deliveryId: target.id!,
                    mapBuilder: foodMapBuilder(),
                    feedbackSlot: _customerFeedbackSlot(flows)));
          } else {
            actions.goTab('orders');
          }
        case TargetType.deliveryList:
          actions.goTab('orders');
        case TargetType.profile:
          await openInTab('account', _shopManageScreen(flows.session, flows));
        case TargetType.complaint:
          final M11Source? feedback = flows.feedback;
          if (feedback != null && target.id != null) {
            await openInTab(
                'orders',
                complaintRoute(
                    source: feedback,
                    role: m11RoleOf(flows.session, shipApp: false),
                    complaintId: target.id!,
                    picker: flows.picker));
          }
        case TargetType.order:
          final OrderRuntime? orders = flows.orders;
          if (orders != null && target.id != null) {
            await openInTab('orders', _orderPage(flows, target.id!));
          } else {
            actions.goTab('orders');
          }
        case TargetType.walletTxn || TargetType.none:
          break;
      }
    };

/// The detail of a food order. It loads the CURRENT order and decides the right again: the shop's hat opens the shop's view, the customer's the customer's.
Widget _orderPage(AppFlows flows, String orderId) {
  final bool shopHat = flows.session.identity?.activeRole == 'SHOP_OWNER';
  return shopHat
      ? ShopOrderDetailScreen(
          runtime: flows.orders!,
          orderId: orderId,
          deliveries: flows.shopDeliveries)
      : CustomerOrderDetailScreen(runtime: flows.orders!, orderId: orderId);
}

/// The order a delivery belongs to (its own `order_id`), or null for a direct delivery or when it cannot be read: then the delivery page opens and shows the
/// server's answer (not found / no right) instead of another order.
Future<String?> _orderOfDelivery(
    ShopDeliverySource source, String deliveryId) async {
  try {
    final DeliveryView d = await source.get(deliveryId);
    return d.source == 'ORDER' ? d.orderId : null;
  } on Object {
    return null;
  }
}

/// M11: rating and complaint entries under a finished delivery. Null while the app has no M11 source.
M07FeedbackSlot? _feedbackSlot(AppFlows? flows) => flows?.feedback == null
    ? null
    : shopDeliveryFeedbackSlot(source: flows!.feedback!, picker: flows.picker);

M07FeedbackSlot? _customerFeedbackSlot(AppFlows? flows) => flows?.feedback == null
    ? null
    : customerDeliveryFeedbackSlot(source: flows!.feedback!, picker: flows.picker);

/// The bell at the top of the Food home and the page it opens (no new bottom tab).
Widget? _bell(BuildContext context, AppFlows? flows, ShellActions actions) {
  final NotificationController? inbox = flows?.notifications;
  final NotificationSource? source = flows?.notificationSource;
  final PushSync? push = flows?.push;
  if (inbox == null || source == null || push == null) {
    return null;
  }
  return NotificationBell(
    controller: inbox,
    onPressed: () =>
        Navigator.of(context).push(n11Route(NotificationInboxScreen(
      controller: inbox,
      router: foodNotificationRouter(flows!),
      actions: actions,
      settingsBuilder: (BuildContext context) => NotificationSettingsScreen(
          source: source, push: push, shipper: false),
    ))),
  );
}

List<TabSpec> buildFoodTabs(SessionController session, {AppFlows? flows}) {
  return <TabSpec>[
    TabSpec(
        id: 'home',
        label: 'Trang chủ',
        icon: Icons.home_outlined,
        title: 'Trang chủ',
        showAppBar: false,
        fullBleed: true,
        body: (BuildContext context, ShellActions actions) =>
            _home(session, actions, flows)),
    TabSpec(
        id: 'orders',
        label: 'Đơn hàng',
        icon: Icons.receipt_long_outlined,
        title: 'Đơn hàng',
        fullBleed: session.status != SessionStatus.signedIn,
        body: (BuildContext context, ShellActions actions) =>
            _orders(session, flows)),
    TabSpec(
        id: 'call',
        label: 'Gọi ship',
        icon: Icons.two_wheeler_outlined,
        title: 'Gọi shipper giao hàng',
        fullBleed: true,
        body: (BuildContext context, ShellActions actions) =>
            _callShip(session, flows)),
    TabSpec(
        id: 'ranking',
        label: 'BXH',
        icon: Icons.emoji_events_outlined,
        title: 'Top ngày',
        showAppBar: false,
        fullBleed: true,
        body: (BuildContext context, ShellActions actions) =>
            _ranking(context, actions, flows)),
    TabSpec(
        id: 'account',
        label: 'Tài khoản',
        icon: Icons.person_outline,
        title: 'Tài khoản',
        fullBleed: true,
        body: (BuildContext context, ShellActions actions) =>
            _account(session, actions, flows)),
  ];
}

Widget _authRequiredCard(
  SessionController session,
  AppFlows? flows, {
  Key? key,
  required IconData icon,
  required String title,
  required String description,
}) =>
    AuthRequiredCard(
      key: key,
      session: session,
      brand: foodBrand,
      icon: icon,
      title: title,
      description: description,
      reset: flows?.reset,
      shop: flows?.shop,
    );

Widget _guestPrompt(SessionController session, String text,
        [AppFlows? flows]) =>
    GuestPrompt(
        session: session,
        brand: foodBrand,
        text: text,
        reset: flows?.reset,
        shop: flows?.shop);

// ---- F01: home -------------------------------------------------------------------------------------------------------

Widget _home(SessionController session, ShellActions actions, AppFlows? flows) {
  final M02Flows? m02 = flows?.m02;
  if (m02 == null) {
    return Padding(
      padding: const EdgeInsets.fromLTRB(
          N11Space.pad, N11Space.gap4, N11Space.pad, N11Space.gap4),
      child: Column(children: <Widget>[
        Align(
            alignment: Alignment.centerLeft,
            child: BrandLogo(brand: foodBrand)),
        const SizedBox(height: N11Space.gap4),
        const EmptyState(
            icon: Icons.restaurant,
            title: 'Danh sách quán chưa sẵn sàng',
            text: 'Bản này chưa nối danh sách quán.'),
      ]),
    );
  }
  return Builder(
      builder: (BuildContext context) => DiscoveryHome(
          controller: m02.discovery,
          publicApi: m02.publicApi,
          autoLocate: Theme.of(context).platform != TargetPlatform.android,
          addresses: flows?.addresses,
          ratings: flows?.feedback,
          bell: _bell(context, flows, actions),
          onNotifyWhenShops: _notifyWhenShopsAction(context, session, flows)));
}

/// "Nhận tin khi có quán": navigation only. Guest -> sign in; signed in -> notification settings. Null when neither is possible.
VoidCallback? _notifyWhenShopsAction(
    BuildContext context, SessionController session, AppFlows? flows) {
  if (session.status != SessionStatus.signedIn) {
    return () => Navigator.of(context).push(n11Route(LoginScreen(
        session: session,
        brand: foodBrand,
        reset: flows?.reset,
        shop: flows?.shop)));
  }
  final NotificationSource? source = flows?.notificationSource;
  final PushSync? push = flows?.push;
  if (source == null || push == null) return null;
  return () => Navigator.of(context).push(n11Route(
      NotificationSettingsScreen(source: source, push: push, shipper: false)));
}

// ---- Gọi ship tab (customer mode) -------------------------------------------------------------------------------------

Widget _callShip(SessionController session, AppFlows? flows) {
  final CustomerDeliverySource? source = flows?.customerDeliveries;
  if (session.status == SessionStatus.signedIn &&
      session.identity?.customerAccess == true &&
      source != null) {
    return CustomerCallTab(
        source: source,
        addresses: flows?.addresses,
        mapBuilder: foodMapBuilder(),
        pinPicker: foodPinPickScreen(),
        feedbackSlot: _customerFeedbackSlot(flows));
  }
  if (session.status == SessionStatus.signedIn) {
    return const SingleChildScrollView(
      padding: EdgeInsets.fromLTRB(
          N11Space.pad, N11Space.gap4, N11Space.pad, N11Space.gap8),
      child: EmptyState(
          icon: Icons.two_wheeler_outlined,
          title: 'Chưa gọi ship được',
          text: 'Tài khoản này chưa dùng được chức năng gọi shipper.'),
    );
  }
  return _authRequiredCard(
    session,
    flows,
    icon: Icons.two_wheeler_outlined,
    title: 'Đăng nhập để gọi ship',
    description: 'Đăng nhập tài khoản 11Food để gọi shipper lấy và giao đồ.',
  );
}

Widget _shopManageScreen(SessionController session, AppFlows? flows) {
  return Builder(
    builder: (BuildContext context) {
      final bool hasGradient = N11PageBackground.maybeOf(context) != null;
      return N11PageBackdrop(
        child: Scaffold(
          backgroundColor: hasGradient ? Colors.transparent : N11Colors.bg,
          body: SafeArea(
            bottom: false,
            child: Column(
              children: <Widget>[
                N11AppBar(
                  title: 'Quản lý quán',
                  onBack: () => Navigator.of(context).maybePop(),
                ),
                Expanded(
                  child: SingleChildScrollView(
                    padding: const EdgeInsets.fromLTRB(
                      N11Space.pad,
                      N11Space.gap4,
                      N11Space.pad,
                      N11Space.gap8,
                    ),
                    child: _shop(
                      session,
                      flows,
                      // #391: a revenue row opens the existing order detail (the same page the orders tab uses).
                      openOrder: (String orderId) => Navigator.of(context)
                          .push(n11Route(_orderPage(flows!, orderId))),
                    ),
                  ),
                ),
              ],
            ),
          ),
        ),
      );
    },
  );
}

Widget _shop(SessionController session, AppFlows? flows,
    {Future<void> Function(String orderId)? openOrder}) {
  if (session.status != SessionStatus.signedIn) {
    return SingleChildScrollView(
        padding: const EdgeInsets.fromLTRB(N11Space.pad, N11Space.gap4, N11Space.pad, N11Space.gap8),
        child: _guestPrompt(session, 'Đăng nhập để mở hoặc quản lý quán.', flows));
  }
  if (flows?.m02 == null) {
    return const EmptyState(
        icon: Icons.storefront_outlined,
        title: 'Quán của bạn',
        text: 'Khu vực quản lý quán chưa sẵn sàng trong bản này.');
  }
  return ShopTab(session: session, flows: flows!.m02!, openOrder: openOrder);
}

// ---- BXH: "Top ngày" (the dishes of the area bought most today) ----------------------------------------------------------

Widget _ranking(BuildContext context, ShellActions actions, AppFlows? flows) {
  final M02Flows? m02 = flows?.m02;
  if (m02 == null) {
    return const EmptyState(
        icon: Icons.emoji_events_outlined,
        title: 'Top ngày chưa sẵn sàng',
        text: 'Bản này chưa nối danh sách quán.');
  }
  return DayRankingTab(
    discovery: m02.discovery,
    publicApi: m02.publicApi,
    ratings: flows?.feedback,
    openPage: (Widget page) async {
      if (actions.push != null) {
        await actions.push!.call<dynamic>(n11Route(page));
      } else if (context.mounted) {
        await Navigator.of(context).push(n11Route(page));
      }
    },
  );
}

// ---- F03: orders -----------------------------------------------------------------------------------------------------

Widget _orders(SessionController session, AppFlows? flows) {
  final ShopDeliverySource? deliveries = flows?.shopDeliveries;
  final OrderRuntime? orders = flows?.orders;
  final bool signedIn = session.status == SessionStatus.signedIn;
  final bool owner = signedIn &&
      session.identity?.availableRoles.contains('SHOP_OWNER') == true;
  final bool shopHat = owner && session.identity?.activeRole != 'CUSTOMER';
  if (shopHat && orders != null) {
    // M10 + M07: "Đơn món" (ordered in the app) and "Giao hàng" (calls for a Shipper: from an order or direct).
    return ShopOrdersTab(
        runtime: orders,
        deliveries: deliveries,
        deliveriesBuilder: (ShopDeliverySource source) => ShopDeliveryHub(
            source: source,
            mapBuilder: foodMapBuilder(),
            pinPicker: foodPinPicker(),
            feedbackSlot: _feedbackSlot(flows)));
  }
  if (shopHat && deliveries != null) {
    return ShopDeliveryHub(
        source: deliveries,
        mapBuilder: foodMapBuilder(),
        pinPicker: foodPinPicker(),
        feedbackSlot: _feedbackSlot(flows));
  }
  if (signedIn && orders != null && session.identity?.customerAccess == true) {
    // M10 + PR #231: customer orders ("Đơn món") and direct delivery calls ("Giao hàng").
    return CustomerOrdersTab(
        runtime: orders,
        deliveries: flows?.customerDeliveries,
        mapBuilder: foodMapBuilder(),
        pinPicker: foodPinPickScreen(),
        feedbackSlot: _customerFeedbackSlot(flows));
  }
  if (!signedIn) {
    return _authRequiredCard(
      session,
      flows,
      key: const Key('orders-guest'),
      icon: Icons.receipt_long_outlined,
      title: 'Theo dõi đơn hàng của bạn',
      description:
          'Đăng nhập tài khoản 11Food để xem trạng thái đơn đang giao và lịch sử đặt món.',
    );
  }
  return vstack(<Widget>[
    const EmptyState(
        icon: Icons.receipt_long_outlined,
        title: 'Chưa có đơn hàng',
        text: 'Đơn hàng của bạn sẽ hiện ở đây sau khi bạn đặt món.'),
  ]);
}

/// Issue #390: the shop's "Thanh toán và trao đổi" entry in the Account tab. Hidden (not deleted) until Owner wants it back.
const bool kShopFinanceEntryVisible = false;

// ---- F04: account (guest) --------------------------------------------------------------------------------------------

Widget _account(
    SessionController session, ShellActions actions, AppFlows? flows) {
  final ShopController? shop = flows?.shop;
  return Builder(
      builder: (BuildContext context) => AccountTab(
            session: session,
            brand: foodBrand,
            actions: actions,
            reset: flows?.reset,
            shop: shop,
            onOpenShopManage: () => Navigator.of(context)
                .push(n11Route(_shopManageScreen(session, flows))),
            onOpenShopRegister: shop == null
                ? null
                : () => Navigator.of(context).push(
                    n11Route(ShopStartScreen(controller: shop, m02: flows?.m02))),
            settingsEntries: <Widget>[
              if (flows?.feedback != null)
                ...m11AccountEntries(context,
                    source: flows!.feedback!,
                    picker: flows.picker,
                    role: m11RoleOf(session, shipApp: false)),
              if (flows?.addresses != null)
                addressBookEntry(context, flows!.addresses!),
              if (flows?.notificationSource != null && flows?.push != null)
                N11ListItem(
                  key: const Key('open-notification-settings'),
                  icon: Icons.notifications_outlined,
                  title: 'Cài đặt thông báo',
                  sub: 'Âm thanh, rung và nhóm thông báo',
                  onTap: () => Navigator.of(context).push(n11Route(
                      NotificationSettingsScreen(
                          source: flows!.notificationSource!,
                          push: flows.push!,
                          shipper: false))),
                ),
            ],
            // The guest view shows no tool rows except the help and feedback entries (both open before sign-in).
            guestEntries: <Widget>[
              helpCenterEntry(context, session: session, app: HelpApp.food),
              contactUsEntry(context),
            ],
            entries: <Widget>[
              // Owner (Issue #390): hidden for now, not removed. The screen, API and data stay; set the flag to true to show the entry again.
              if (kShopFinanceEntryVisible &&
                  session.status == SessionStatus.signedIn &&
                  session.identity?.activeRole == 'SHOP_OWNER')
                N11ListItem(
                    icon: Icons.payments_outlined,
                    title: 'Thanh toán và trao đổi',
                    sub: 'Báo đã thanh toán và trao đổi với quản trị',
                    onTap: () => Navigator.of(context).push(n11Route(
                        FinanceRequestsScreen(
                            session: session, shopPayments: true)))),
              helpCenterEntry(context, session: session, app: HelpApp.food),
              contactUsEntry(context),
            ],
          ));
}
