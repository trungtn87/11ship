import 'dart:io';
import 'dart:ui' as ui;

import 'package:flutter/material.dart';
import 'package:flutter/rendering.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:food/food_tabs.dart';
import 'package:n11_shared/n11_shared.dart';
import 'package:n11_shared/testing.dart';
import 'package:n11_shared/src/wallet/shop_wallet_screen.dart';
import 'package:n11_shared/src/wallet/shop_withdrawal_screen.dart';

const AppConfig config = AppConfig(apiBaseUrl: 'https://api.example.test', deviceEnvironment: 'fixture-env');

void main() {
  final String? out = Platform.environment['N11_SCREENSHOTS'];

  setUpAll(() async {
    if (out == null) {
      return;
    }
    final FontLoader loader = FontLoader('packages/n11_shared/PlusJakartaSans');
    for (final String w in <String>['Regular', 'Medium', 'SemiBold', 'Bold', 'ExtraBold']) {
      final Uint8List bytes = File('../packages/n11_shared/assets/fonts/PlusJakartaSans-$w.ttf').readAsBytesSync();
      loader.addFont(Future<ByteData>.value(ByteData.sublistView(bytes)));
    }
    await loader.load();
    final FontLoader icons = FontLoader('MaterialIcons');
    icons.addFont(rootBundle.load('fonts/MaterialIcons-Regular.otf'));
    await icons.load();
  });

  final GlobalKey boundary = GlobalKey();

  Future<void> shot(WidgetTester tester, String name) async {
    final RenderRepaintBoundary object = tester.renderObject(find.byKey(boundary));
    final ui.Image image = (await tester.runAsync(() => object.toImage(pixelRatio: 2)))!;
    final ByteData? data = await tester.runAsync<ByteData?>(() => image.toByteData(format: ui.ImageByteFormat.png));
    Directory(out!).createSync(recursive: true);
    File('$out/$name.png').writeAsBytesSync(data!.buffer.asUint8List());
  }

  testWidgets('M02 screenshots', skip: out == null, (WidgetTester tester) async {
    final FakeApiTransport api = FakeApiTransport();
    installAccountRoutes(api);
    final FakeShopOpsServer server = FakeShopOpsServer(api)
      ..reason = 'ONLINE'
      ..hours = <Map<String, Object?>>[
        for (int d = 1; d <= 6; d++) <String, Object?>{'weekday': d, 'start_minute': 1020, 'end_minute': 1380, 'end_day_offset': 0},
        <String, Object?>{'weekday': 7, 'start_minute': 1320, 'end_minute': 120, 'end_day_offset': 1},
      ];
    final SessionController session = createSessionController(ClientApp.food, config, transport: api, bridge: FakeDeviceBridge());
    await session.start();
    await session.login(phone: '0901234567', password: 'Correct-Horse-9');
    final FakeMenuApi menu = FakeMenuApi(
      items: <MenuItem>[
        FakeMenuApi.item('a', 'Ốc hương hấp', 120000, 'c1'),
        FakeMenuApi.item('b', 'Ngao hấp', 60000, 'c2'),
        FakeMenuApi.item('c', 'Ốc móng tay xào tỏi', 135000, 'c1', hidden: true),
        FakeMenuApi.item('d', 'Sò điệp nướng mỡ hành phô mai đặc biệt phần lớn ăn kèm bánh tráng và rau thơm các loại', 180000, 'c2'),
      ],
    );
    final M02Flows flows = createM02Flows(
      session: session,
      location: FakeLocationProvider(),
      menuApi: menu,
      picker: FakeImagePicker(),
      pollEvery: Duration.zero,
    );
    addTearDown(flows.dispose);

    Future<void> screen(Widget widget, String name, {double width = 390, double height = 800, bool walletEnabled = false}) async {
      tester.view.physicalSize = Size(width * 2, height * 2);
      tester.view.devicePixelRatio = 2;
      await tester.pumpWidget(const SizedBox());
      await tester.pumpWidget(
        RepaintBoundary(
          key: boundary,
          child: FeatureScope(walletUiEnabled: walletEnabled, child: MaterialApp(debugShowCheckedModeBanner: false, theme: buildN11Theme(), home: widget)),
        ),
      );
      await tester.pumpAndSettle();
      await shot(tester, name);
    }

    addTearDown(tester.view.reset);
    await screen(ShopManageScreen(flows: flows), 'q01-manage');
    await tester.ensureVisible(find.byKey(const Key('manage-revenue')));
    await tester.pumpAndSettle();
    await shot(tester, 'food-wallet-off');
    await screen(ShopManageScreen(flows: flows), 'q01-manage-wallet-enabled', walletEnabled: true);
    await tester.ensureVisible(find.byKey(const Key('manage-revenue')));
    await tester.pumpAndSettle();
    await shot(tester, 'shop-management-wallet-entry');
    const walletPath = '/v1/shop/me/wallet';
    api.routes['GET $walletPath'] = (m, p, h, b) async => json(200, {'data': {
      'balance_vnd': 35000, 'month_fees_vnd': 92000, 'arrears_vnd': 12000,
      'promo_remaining_vnd': 30000, 'month': '2026-12-01', 'can_accept_orders': false, 'topup_min_vnd': 150000,
    }});
    api.routes['GET $walletPath/topup-requests'] = (m, p, h, b) async => json(200, {'data': {'requests': [
      {'request_id': '11111111-1111-4111-8111-000000000001', 'amount_vnd': 180000, 'transfer_code': 'NAP1111111111',
       'version': 1, 'state': 'PENDING', 'created_at': '2026-12-07T02:30:00Z'},
    ]}});
    await screen(ShopWalletScreen(source: HttpShopWalletSource(session)), 'shop-wallet');
    api.routes['GET /v1/driver/banks'] = (m,p,h,b) async => json(200, {'data':{'banks':[{'code':'VCB','name':'Vietcombank'}]}});
    final bank = {'bank_name': 'Vietcombank', 'bank_code':'VCB', 'account_number_masked':'****1098', 'account_holder':'NGUYEN THI AN', 'verification_state':'VERIFIED'};
    api.routes['GET $walletPath/bank'] = (m,p,h,b) async => json(200, {'data':{'bank':bank}});
    api.routes['GET $walletPath/withdrawal-options'] = (m,p,h,b) async => json(200, {'data':{'bank':bank,'min_withdrawal_vnd':10000,'max_withdrawable_vnd':480000,'can_withdraw':true}});
    api.routes['GET $walletPath/withdrawals'] = (m,p,h,b) async => json(200, {'data':{'next_cursor':null,'items':[
      for (final (i,state) in ['PENDING','PAID','RECONCILIATION'].indexed)
        {'withdrawal_id':'sample-$i','request_code':'RT000${i+1}', 'amount_vnd':125000*(i+1), 'created_at':'2026-12-07T03:05:00Z','state':state,'version':1,'account':bank}
    ]}});
    for (final page in [ShopWalletPage.bank, ShopWalletPage.withdraw, ShopWalletPage.history]) {
      for (final enabled in [true,false]) {
        await screen(ShopWithdrawalScreen(source:HttpShopWalletSource(session),page:page),
            'shop-${page.name}-${enabled ? 'on' : 'off'}',walletEnabled:enabled);
      }
    }
    await screen(HoursScreen(flows: flows), 'q03-hours');
    await screen(ShopProfileScreen(flows: flows), 'q02-profile');
    await screen(ShopProfileScreen(flows: flows, startEditing: true), 'q02-profile-edit');
    await screen(HourEditorScreen(flows: flows, day: 6), 'q04-editor-sunday');
    await screen(HourEditorScreen(flows: flows, day: null), 'q04-editor-all');
    await screen(MenuListScreen(flows: flows), 'q05-menu');
    await screen(MenuListScreen(flows: flows), 'q05-menu-360', width: 360);
    menu.items.isNotEmpty;
    flows.menu.startEdit('d');
    await screen(DishFormScreen(flows: flows), 'q06-dish-edit');
    await screen(DishFormScreen(flows: flows), 'q06-dish-edit-360', width: 360);
    flows.menu.closeForm();
    flows.menu.startNew();
    await screen(DishFormScreen(flows: flows), 'q06-dish-new');
    flows.menu.closeForm();
    await screen(PreviewScreen(flows: flows), 'q07-preview');
    final ShopMenuView view = ShopMenuView(
      name: 'Ốc 11',
      address: '12 Phố Kim Đồng',
      availabilityReason: 'ONLINE',
      serverNow: DateTime.utc(2026, 10, 14, 11, 30),
      hours: scheduleFromWire(server.hours)!,
      categories: const <PublicCategory>[
        PublicCategory(
          name: 'Ốc',
          items: <PublicItem>[PublicItem(id: 'a', name: 'Ốc hương hấp', priceVnd: 120000, imageUrl: null)],
        ),
        PublicCategory(
          name: 'Hải sản',
          items: <PublicItem>[PublicItem(id: 'b', name: 'Ngao hấp', priceVnd: 60000, imageUrl: null)],
        ),
      ],
    );
    await screen(ShopPublicScreen(api: FakePublicShopApi(view), shopId: 's'), 'k01-shop');
    await screen(PublicHoursScreen(view: view), 'k02-hours');
    await screen(
      MenuListScreen(
        flows: createM02Flows(session: session, location: FakeLocationProvider(), pollEvery: Duration.zero),
      ),
      'q05-not-connected',
    );

    final FakeDiscoveryApi discovery = FakeDiscoveryApi(
      shops: <FakeShopEntry>[
        FakeShopEntry('s1', 'Ốc 11', dishes: const <FakeDishEntry>[FakeDishEntry('d1', 'Ốc hương hấp', 120000, 'c1')]),
        FakeShopEntry('s2', 'Hải Sản Phố Cổ', reason: 'OUTSIDE_BUSINESS_HOURS', dishes: const <FakeDishEntry>[FakeDishEntry('d2', 'Ngao hấp', 60000, 'c2')]),
        FakeShopEntry(
          's3',
          'Quán Ăn Chưa Có Lịch Hoạt Động Tên Rất Dài Để Thử Bố Cục',
          reason: 'NO_BUSINESS_HOURS',
          dishes: const <FakeDishEntry>[FakeDishEntry('d3', 'Mực nướng', 150000, 'c2')],
        ),
      ],
    );
    final DiscoveryController home = DiscoveryController(api: discovery);
    await screen(
      Scaffold(
        body: DiscoveryHome(controller: home, publicApi: FakePublicShopApi(view)),
      ),
      'kp01-home',
    );
    await screen(
      Scaffold(
        body: DiscoveryHome(controller: home, publicApi: FakePublicShopApi(view)),
      ),
      'kp01-home-360',
      width: 360,
    );
    await screen(
      Scaffold(
        body: DiscoveryHome(controller: home, publicApi: FakePublicShopApi(view)),
      ),
      'kp01-home-320',
      width: 320,
    );
    await screen(
      Scaffold(
        body: DiscoveryHome(controller: home, publicApi: FakePublicShopApi(view)),
      ),
      'kp01-home-600',
      width: 600,
    );
    await screen(SearchScreen(api: discovery, publicApi: FakePublicShopApi(view), areaId: 'a1', debounce: Duration.zero), 'kp02-search-empty');
    await screen(
      Scaffold(
        body: Builder(builder: (BuildContext context) => FilterSheet(controller: home)),
      ),
      'kp03-filter',
    );

    Future<void> ranking(String name, {required bool enabled, Map<String, int> sold = const <String, int>{}}) async {
      discovery.soldToday = sold;
      final AppFlows app = createFlows(ClientApp.food, session, config, transport: api, location: FakeLocationProvider(), menuApi: menu, discoveryApi: discovery, publicApi: FakePublicShopApi(view));
      app.m02!.discovery.areaId = 'a1';
      await screen(
        N11Shell(
          brand: foodBrand,
          config: config,
          tabs: buildFoodTabs(session, flows: app, showRanking: enabled),
          transport: (Uri uri, Duration t) async => RawHealthResponse(status: 200, body: uri.path == kLivePath ? '{"data":{"status":"ok"}}' : '{"data":{"status":"ready"}}'),
          pollInterval: Duration.zero,
        ),
        '$name-home',
      );
      if (enabled) {
        await tester.tap(find.byKey(const Key('tab-ranking')));
        await tester.pumpAndSettle();
        await shot(tester, name);
      }
    }

    await ranking('bxh-on', enabled: true, sold: <String, int>{'d1': 7, 'd2': 4, 'd3': 2});
    await ranking('bxh-empty', enabled: true);
    await ranking('bxh-off', enabled: false);
  });
}
