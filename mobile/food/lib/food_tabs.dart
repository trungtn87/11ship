import 'package:flutter/material.dart';
import 'package:n11_shared/n11_shared.dart';
import 'food_m14.dart';
import 'ranking_gate.dart';
import 'market/market_api.dart';
import 'market/market_views.dart';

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

      final bool shopSide = outcome.audience != null
          ? outcome.audience == NotificationAudience.shop
          : flows.session.identity?.activeRole == 'SHOP_OWNER';

      switch (target.type) {
        case TargetType.financeRequest:
          if (target.id == null) break;
          if (!await _enterShopMode(context, flows.session)) break;
          await openInTab(
              'account',
              FinanceRequestsScreen(
                  session: flows.session,
                  shopPayments: true,
                  requestId: target.id));
        case TargetType.delivery:
          final ShopDeliverySource? source = flows.shopDeliveries;
          final CustomerDeliverySource? customerSource = flows.customerDeliveries;
          if (shopSide && source != null && target.id != null) {
            if (!await _enterShopMode(context, flows.session)) break;
            final String? orderId = await _orderOfDelivery(source, target.id!);
            if (orderId != null && flows.orders != null) {
              await openInTab('orders', _orderPage(flows, orderId, shop: true));
            } else {
              await openInTab(
                  'orders',
                  ShopDeliveryDetailScreen(
                      source: source,
                      deliveryId: target.id!,
                      feedbackSlot: _feedbackSlot(flows)));
            }
          } else if (!shopSide && customerSource != null && target.id != null) {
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
            if (shopSide && !await _enterShopMode(context, flows.session)) break;
            await openInTab(
                'orders',
                complaintRoute(
                    source: feedback,
                    role: shopSide ? M11Role.shop : M11Role.customer,
                    complaintId: target.id!,
                    picker: flows.picker));
          }
        case TargetType.order:
          final OrderRuntime? orders = flows.orders;
          if (orders != null && target.id != null) {
            if (shopSide && !await _enterShopMode(context, flows.session)) break;
            await openInTab('orders', _orderPage(flows, target.id!, shop: shopSide));
          } else {
            actions.goTab('orders');
          }
        case TargetType.none:
          if (target.marketOrderId != null && flows.session.identity?.customerAccess == true) {
            await openInTab('orders', MarketOrdersPage(
                api: MarketApi(flows),
                orderId: target.marketOrderId,
                sell: target.marketSide == 'sell'));
          }
        case TargetType.walletTxn:
          break;
      }
    };

Future<bool> _enterShopMode(
    BuildContext context, SessionController session) async {
  if (session.identity?.activeRole == 'SHOP_OWNER') {
    return true;
  }
  if (!context.mounted) {
    return false;
  }
  final ScaffoldMessengerState messenger = ScaffoldMessenger.of(context);
  if (session.identity?.availableRoles.contains('SHOP_OWNER') != true) {
    messenger.showSnackBar(const SnackBar(
        content: Text('Tài khoản không có quyền quản lý quán.')));
    return false;
  }
  final String? choice = await showDecision(
    context,
    title: 'Thông báo của quán',
    text: 'Nội dung này thuộc quán của bạn. Chuyển sang chế độ chủ quán để xem?',
    actions: const <DialogAction>[
      DialogAction('Để sau', 'keep', key: Key('notice-shop-keep')),
      DialogAction('Chuyển và xem', 'switch',
          kind: ButtonKind.primary, key: Key('notice-shop-switch')),
    ],
  );
  if (choice != 'switch') {
    return false;
  }
  try {
    await session.selectContext('SHOP_OWNER');
  } on Object {
    messenger.showSnackBar(const SnackBar(
        content:
            Text('Không thể chuyển sang vai trò Quán. Vui lòng thử lại.')));
    return false;
  }
  return context.mounted && session.identity?.activeRole == 'SHOP_OWNER';
}

Widget _orderPage(AppFlows flows, String orderId, {required bool shop}) {
  return shop
      ? ShopOrderDetailScreen(
          runtime: flows.orders!,
          orderId: orderId,
          deliveries: flows.shopDeliveries)
      : CustomerOrderDetailScreen(runtime: flows.orders!, orderId: orderId);
}

Future<String?> _orderOfDelivery(
    ShopDeliverySource source, String deliveryId) async {
  try {
    final DeliveryView d = await source.get(deliveryId);
    return d.source == 'ORDER' ? d.orderId : null;
  } on Object {
    return null;
  }
}

M07FeedbackSlot? _feedbackSlot(AppFlows? flows) => flows?.feedback == null
    ? null
    : shopDeliveryFeedbackSlot(source: flows!.feedback!, picker: flows.picker);

M07FeedbackSlot? _customerFeedbackSlot(AppFlows? flows) => flows?.feedback == null
    ? null
    : customerDeliveryFeedbackSlot(source: flows!.feedback!, picker: flows.picker);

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

Widget foodApp({
  required SessionController session,
  required RankingGate ranking,
  MarketGate? market,
  required Widget Function(List<TabSpec> tabs) app,
  AppFlows? flows,
}) =>
    ListenableBuilder(
        listenable: Listenable.merge(<Listenable>[session, ranking, if (market != null) market]),
        builder: (BuildContext context, Widget? child) => app(buildFoodTabs(
            session,
            flows: flows,
            market: market,
            showRanking: ranking.enabled,
            onRanking: ranking.report)));

List<TabSpec> buildFoodTabs(SessionController session,
    {AppFlows? flows, MarketGate? market, bool showRanking = false, RankingAvailability? onRanking}) {
  return <TabSpec>[
    TabSpec(
        id: 'home',
        label: 'Trang chủ',
        icon: Icons.home_outlined,
        title: 'Trang chủ',
        showAppBar: false,
        fullBleed: true,
        body: (BuildContext context, ShellActions actions) =>
            _home(session, actions, flows, market)),
    TabSpec(
        id: 'orders',
        label: 'Đơn hàng',
        icon: Icons.receipt_long_outlined,
        title: 'Đơn hàng',
        fullBleed: session.status != SessionStatus.signedIn,
        body: (BuildContext context, ShellActions actions) =>
            ListenableBuilder(
              listenable: session,
              builder: (BuildContext context, Widget? child) => _orders(session, flows, market),
            )),
    TabSpec(
        id: 'call',
        label: 'Gọi ship',
        icon: Icons.two_wheeler_outlined,
        title: 'Gọi shipper giao hàng',
        fullBleed: true,
        body: (BuildContext context, ShellActions actions) =>
            _callShip(session, flows)),
    if (showRanking)
      TabSpec(
        id: 'ranking',
        label: 'BXH',
        icon: Icons.emoji_events_outlined,
        title: 'Top ngày',
        showAppBar: false,
        fullBleed: true,
        body: (BuildContext context, ShellActions actions) =>
            _ranking(context, actions, flows, onRanking)),
    TabSpec(
        id: 'account',
        label: 'Tài khoản',
        icon: Icons.person_outline,
        title: 'Tài khoản',
        fullBleed: true,
        body: (BuildContext context, ShellActions actions) =>
            _account(session, actions, flows, market)),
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

Widget _home(SessionController session, ShellActions actions, AppFlows? flows, MarketGate? market) {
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
  Widget discovery(Widget? mode) => Builder(
      builder: (BuildContext context) => DiscoveryHome(
          modeSwitch: mode,
          controller: m02.discovery,
          publicApi: m02.publicApi,
          autoLocate: Theme.of(context).platform != TargetPlatform.android,
          addresses: flows?.addresses,
          ratings: flows?.feedback,
          bell: _bell(context, flows, actions),
          onNotifyWhenShops: _notifyWhenShopsAction(context, session, flows)));
  if (market == null) return discovery(null);
  return Builder(builder: (context) => MarketHome(
      gate: market, food: discovery, bell: _bell(context, flows, actions)));
}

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
                      openOrder: (String orderId) => Navigator.of(context).push(
                          n11Route(_orderPage(flows!, orderId,
                              shop: session.identity?.activeRole ==
                                  'SHOP_OWNER'))),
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

Widget _ranking(BuildContext context, ShellActions actions, AppFlows? flows, RankingAvailability? onRanking) {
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
    onAvailability: onRanking,
    openPage: (Widget page) async {
      if (actions.push != null) {
        await actions.push!.call<dynamic>(n11Route(page));
      } else if (context.mounted) {
        await Navigator.of(context).push(n11Route(page));
      }
    },
  );
}

Widget _orders(SessionController session, AppFlows? flows, MarketGate? market) {
  final ShopDeliverySource? deliveries = flows?.shopDeliveries;
  final OrderRuntime? orders = flows?.orders;
  final bool signedIn = session.status == SessionStatus.signedIn;
  final bool owner = signedIn &&
      session.identity?.availableRoles.contains('SHOP_OWNER') == true;
  final bool shopHat = owner && session.identity?.activeRole != 'CUSTOMER';
  final Widget? personalOrders =
      signedIn && orders != null && session.identity?.customerAccess == true
          ? CustomerOrdersTab(
              market: market != null && market.showOrders
                  ? MarketOrders(key: ValueKey(session.identity?.userId), api: market.api)
                  : null,
              runtime: orders,
              deliveries: flows?.customerDeliveries,
              mapBuilder: foodMapBuilder(),
              pinPicker: foodPinPickScreen(),
              feedbackSlot: _customerFeedbackSlot(flows))
          : null;
  if (shopHat && orders != null) {
    final Widget shopOrders = ShopOrdersTab(
        runtime: orders,
        deliveries: deliveries,
        deliveriesBuilder: (ShopDeliverySource source) => ShopDeliveryHub(
            source: source,
            mapBuilder: foodMapBuilder(),
            pinPicker: foodPinPicker(),
            feedbackSlot: _feedbackSlot(flows)));
    return personalOrders == null
        ? shopOrders
        : _OwnerOrders(shop: shopOrders, personal: personalOrders);
  }
  if (shopHat && deliveries != null) {
    return ShopDeliveryHub(
        source: deliveries,
        mapBuilder: foodMapBuilder(),
        pinPicker: foodPinPicker(),
        feedbackSlot: _feedbackSlot(flows));
  }
  if (personalOrders != null) {
    return personalOrders;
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

class _OwnerOrders extends StatefulWidget {
  const _OwnerOrders({required this.shop, required this.personal});

  final Widget shop;
  final Widget personal;

  @override
  State<_OwnerOrders> createState() => _OwnerOrdersState();
}

class _OwnerOrdersState extends State<_OwnerOrders> {
  bool _mine = false;

  Widget _choice(String key, String label, bool mine) => Expanded(
        child: N11Button(
          key: Key(key),
          label: label,
          kind: _mine == mine ? ButtonKind.primary : ButtonKind.secondary,
          onPressed: () => setState(() => _mine = mine),
        ),
      );

  @override
  Widget build(BuildContext context) {
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: <Widget>[
        Row(children: <Widget>[
          _choice('owner-orders-shop', 'Đơn quán', false),
          const SizedBox(width: N11Space.gap2),
          _choice('owner-orders-mine', 'Đơn của tôi', true),
        ]),
        const SizedBox(height: N11Space.gap3),
        if (_mine) widget.personal else widget.shop,
      ],
    );
  }
}

const bool kShopFinanceEntryVisible = false;

Widget _account(
    SessionController session, ShellActions actions, AppFlows? flows, MarketGate? market) {
  final ShopController? shop = flows?.shop;
  return Builder(
      builder: (BuildContext context) => GuideLanding(
          onLand: () {
            if (session.identity?.activeRole == 'SHOP_OWNER' &&
                session.identity?.availableRoles.contains('SHOP_OWNER') ==
                    true) {
              Navigator.of(context)
                  .push(n11Route(_shopManageScreen(session, flows)));
            }
          },
          child: AccountTab(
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
              if (market != null && market.enabled && session.identity?.customerAccess == true)
                N11ListItem(
                    icon: Icons.shopping_bag_outlined,
                    title: 'Tin của tôi',
                    sub: 'Quản lý tin đăng trên Chợ',
                    onTap: () => Navigator.of(context).push(
                        n11Route(MarketMine(api: market.api)))),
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
            guestEntries: <Widget>[
              helpCenterEntry(context, session: session, app: HelpApp.food),
              contactUsEntry(context),
            ],
            entries: <Widget>[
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
          )));
}
