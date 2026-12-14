import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:food/food_tabs.dart';
import 'package:food/ranking_gate.dart';
import 'package:n11_shared/n11_shared.dart';
import 'package:n11_shared/testing.dart';

const AppConfig config = AppConfig(apiBaseUrl: 'https://api.example.test', deviceEnvironment: 'fixture-env');

HealthTransport healthy() => (Uri uri, Duration t) async => RawHealthResponse(status: 200, body: uri.path == kLivePath ? '{"data":{"status":"ok"}}' : '{"data":{"status":"ready"}}');

Future<FakeDiscoveryApi> pumpFood(WidgetTester tester, FakeDiscoveryApi discovery) async {
  tester.view.physicalSize = const Size(390 * 3, 800 * 3);
  tester.view.devicePixelRatio = 3;
  addTearDown(tester.view.reset);
  final FakeApiTransport api = FakeApiTransport();
  installAccountRoutes(api);
  installResetRoutes(api);
  final SessionController session = createSessionController(ClientApp.food, config, transport: api, bridge: FakeDeviceBridge());
  final AppFlows flows = createFlows(ClientApp.food, session, config, transport: api, location: FakeLocationProvider(), menuApi: FakeMenuApi(), discoveryApi: discovery, publicApi: FakePublicShopApi(null));
  await session.start();
  final RankingGate ranking = RankingGate(flows.m02!.discovery)..start();
  addTearDown(ranking.dispose);
  await tester.pumpWidget(foodApp(
      session: session,
      flows: flows,
      ranking: ranking,
      app: (List<TabSpec> tabs) => N11App(brand: foodBrand, tabs: tabs, config: config, transport: healthy(), pollInterval: Duration.zero, keepBottomNavOnChildRoutes: true)));
  await tester.pumpAndSettle();
  return discovery;
}

FakeDiscoveryApi withDay({Map<String, int> sold = const <String, int>{}, bool enabled = true}) => FakeDiscoveryApi(
      shops: <FakeShopEntry>[
        FakeShopEntry('s1', 'Ốc 11', dishes: const <FakeDishEntry>[
          FakeDishEntry('d1', 'Ốc hương hấp', 120000, 'c1'),
          FakeDishEntry('d2', 'Bạch tuộc nướng', 90000, 'c1'),
          FakeDishEntry('d3', 'Cua rang', 250000, 'c2'),
        ]),
      ],
    )
  ..soldToday = sold
  ..rankingEnabled = enabled;

class _ListBreaks extends FakeDiscoveryApi {
  _ListBreaks(this.breakIt)
      : super(shops: <FakeShopEntry>[
          FakeShopEntry('s1', 'Ốc 11', dishes: const <FakeDishEntry>[FakeDishEntry('d1', 'Ốc hương hấp', 120000, 'c1')]),
        ]);

  final void Function(FakeDiscoveryApi api) breakIt;

  @override
  Future<DayRanking> rankings({required String areaId, int limit = 5}) {
    if (limit == 5) breakIt(this);
    return super.rankings(areaId: areaId, limit: limit);
  }
}

class HeldRankings extends FakeDiscoveryApi {
  HeldRankings()
      : super(shops: <FakeShopEntry>[
          FakeShopEntry('s1', 'Ốc 11', dishes: const <FakeDishEntry>[FakeDishEntry('d1', 'Ốc hương hấp', 120000, 'c1')]),
        ]);

  bool hold = false;
  final List<({int limit, Completer<DayRanking> reply})> held = <({int limit, Completer<DayRanking> reply})>[];

  @override
  Future<DayRanking> rankings({required String areaId, int limit = 5}) {
    if (!hold) return super.rankings(areaId: areaId, limit: limit);
    final Completer<DayRanking> reply = Completer<DayRanking>();
    held.add((limit: limit, reply: reply));
    return reply.future;
  }
}

enum Reply { on, off, error }

Future<void> answer(WidgetTester tester, Completer<DayRanking> reply, Reply kind) async {
  if (kind == Reply.error) {
    reply.completeError(const AuthFailure(AuthFailureKind.unknownOutcome));
  } else {
    reply.complete(DayRanking(enabled: kind == Reply.on, dishes: const <DishHit>[]));
  }
  await tester.idle();
}

Future<HeldRankings> pumpAllScreen(WidgetTester tester) async {
  final HeldRankings discovery = HeldRankings()..soldToday = <String, int>{'d1': 3};
  await pumpFood(tester, discovery);
  await tester.tap(find.byKey(const Key('tab-ranking')));
  await tester.pumpAndSettle();
  await tester.tap(find.byKey(const Key('day-ranking-see-all')));
  await tester.pumpAndSettle();
  discovery.hold = true;
  return discovery;
}

Future<Map<int, Completer<DayRanking>>> resumeRound(WidgetTester tester, HeldRankings discovery) async {
  discovery.held.clear();
  await returnToForeground(tester);
  expect(discovery.held.map((({int limit, Completer<DayRanking> reply}) r) => r.limit).toList()..sort(), <int>[1, 5, 30]);
  return <int, Completer<DayRanking>>{for (final ({int limit, Completer<DayRanking> reply}) r in discovery.held) r.limit: r.reply};
}

Future<void> returnToForeground(WidgetTester tester) async {
  tester.binding.handleAppLifecycleStateChanged(AppLifecycleState.inactive);
  tester.binding.handleAppLifecycleStateChanged(AppLifecycleState.resumed);
  await tester.pumpAndSettle();
}

List<String> labels(WidgetTester tester) => <String>[for (final NavItem item in tester.widget<N11BottomNav>(find.byType(N11BottomNav)).items) item.label];

const List<String> fourTabs = <String>['Trang chủ', 'Đơn hàng', 'Gọi ship', 'Tài khoản'];
const List<String> fiveTabs = <String>['Trang chủ', 'Đơn hàng', 'Gọi ship', 'BXH', 'Tài khoản'];

void main() {
  testWidgets('BXH off on the server: four tabs, and the question is a small one', (WidgetTester tester) async {
    final FakeDiscoveryApi discovery = await pumpFood(tester, withDay(enabled: false, sold: <String, int>{'d1': 3}));

    expect(labels(tester), fourTabs);
    expect(find.byKey(const Key('tab-ranking')), findsNothing);
    expect(discovery.rankingRequests, <({String areaId, int limit})>[(areaId: 'a1', limit: 1)]);
  });

  testWidgets('a failing ranking request keeps the tab hidden', (WidgetTester tester) async {
    await pumpFood(tester, withDay()..rankingFails = true);

    expect(labels(tester), fourTabs);
  });

  testWidgets('every return to the foreground asks again: the tab appears, and disappears on "off" or on an error', (WidgetTester tester) async {
    final FakeDiscoveryApi discovery = await pumpFood(tester, withDay(enabled: false));
    expect(labels(tester), fourTabs);

    discovery.rankingEnabled = true;
    await returnToForeground(tester);
    expect(labels(tester), fiveTabs);

    await tester.tap(find.byKey(const Key('tab-ranking')));
    await tester.pumpAndSettle();
    discovery.rankingEnabled = false;
    await returnToForeground(tester);
    expect(labels(tester), fourTabs);
    expect(tester.widget<N11BottomNav>(find.byType(N11BottomNav)).activeIndex, 0);

    discovery.rankingEnabled = true;
    await returnToForeground(tester);
    discovery.rankingFails = true;
    await returnToForeground(tester);
    expect(labels(tester), fourTabs);
  });

  for (final (String label, void Function(FakeDiscoveryApi api) breakIt) in <(String, void Function(FakeDiscoveryApi))>[
    ('the server says off', (FakeDiscoveryApi api) => api.rankingEnabled = false),
    ('the request fails', (FakeDiscoveryApi api) => api.rankingFails = true),
  ]) {
    testWidgets('the list of 5 hides the tab when $label', (WidgetTester tester) async {
      final _ListBreaks discovery = _ListBreaks(breakIt)
        ..soldToday = <String, int>{'d1': 3};
      await pumpFood(tester, discovery);

      expect(discovery.rankingRequests, contains((areaId: 'a1', limit: 5)));
      expect(labels(tester), fourTabs);
      expect(find.byKey(const Key('tab-ranking')), findsNothing);
    });

    testWidgets('the list of 30 hides the tab and closes with it when $label', (WidgetTester tester) async {
      final FakeDiscoveryApi discovery = await pumpFood(tester, withDay(sold: <String, int>{'d1': 3}));
      await tester.tap(find.byKey(const Key('tab-ranking')));
      await tester.pumpAndSettle();

      breakIt(discovery);
      await tester.tap(find.byKey(const Key('day-ranking-see-all')));
      await tester.pumpAndSettle();

      expect(discovery.rankingRequests.last, (areaId: 'a1', limit: 30));
      expect(labels(tester), fourTabs);
      expect(find.byType(DayRankingAllScreen), findsNothing);
    });
  }

  testWidgets('returning to the foreground with the switch still on reloads the open list', (WidgetTester tester) async {
    final FakeDiscoveryApi discovery = await pumpFood(tester, withDay(sold: <String, int>{'d1': 3}));
    await tester.tap(find.byKey(const Key('tab-ranking')));
    await tester.pumpAndSettle();
    expect(find.text('3 lượt mua'), findsOneWidget);

    discovery.soldToday = <String, int>{'d1': 9};
    await returnToForeground(tester);

    expect(labels(tester), fiveTabs);
    expect(find.text('9 lượt mua'), findsOneWidget);
    expect(find.text('3 lượt mua'), findsNothing);
  });

  for (final Reply bad in <Reply>[Reply.off, Reply.error]) {
    for (final int badLimit in <int>[1, 5, 30]) {
      for (final bool badFirst in <bool>[true, false]) {
        testWidgets('one refresh: ${bad.name} from the request of $badLimit arriving ${badFirst ? 'before' : 'after'} the "on" answers hides the tab', (WidgetTester tester) async {
          final HeldRankings discovery = await pumpAllScreen(tester);
          final Map<int, Completer<DayRanking>> round = await resumeRound(tester, discovery);
          final List<int> others = <int>[1, 5, 30]..remove(badLimit);

          if (badFirst) await answer(tester, round[badLimit]!, bad);
          for (final int limit in others) {
            await answer(tester, round[limit]!, Reply.on);
          }
          if (!badFirst) await answer(tester, round[badLimit]!, bad);
          await tester.pumpAndSettle();

          expect(labels(tester), fourTabs);
          expect(find.byType(DayRankingAllScreen), findsNothing);
        });
      }
    }

    testWidgets('a late ${bad.name} from the previous refresh does not hide what the newer one showed', (WidgetTester tester) async {
      final HeldRankings discovery = await pumpAllScreen(tester);
      final Map<int, Completer<DayRanking>> older = await resumeRound(tester, discovery);
      final Map<int, Completer<DayRanking>> newer = await resumeRound(tester, discovery);

      for (final Completer<DayRanking> reply in newer.values) {
        await answer(tester, reply, Reply.on);
      }
      for (final Completer<DayRanking> reply in older.values) {
        await answer(tester, reply, bad);
      }
      await tester.pumpAndSettle();

      expect(labels(tester), fiveTabs);
      expect(find.byType(DayRankingAllScreen), findsOneWidget);
    });

    testWidgets('a late "on" from the previous refresh does not undo ${bad.name} of the newer one', (WidgetTester tester) async {
      final HeldRankings discovery = await pumpAllScreen(tester);
      final Map<int, Completer<DayRanking>> older = await resumeRound(tester, discovery);
      final Map<int, Completer<DayRanking>> newer = await resumeRound(tester, discovery);

      await answer(tester, newer[30]!, bad);
      for (final Completer<DayRanking> reply in older.values) {
        await answer(tester, reply, Reply.on);
      }
      await tester.pumpAndSettle();

      expect(labels(tester), fourTabs);
    });

    testWidgets('${bad.name} from the list of 30 still hides the tab after the person has left that screen', (WidgetTester tester) async {
      final HeldRankings discovery = await pumpAllScreen(tester);
      final Map<int, Completer<DayRanking>> round = await resumeRound(tester, discovery);

      await answer(tester, round[1]!, Reply.on);
      await answer(tester, round[5]!, Reply.on);
      Navigator.of(tester.element(find.byType(DayRankingAllScreen))).pop();
      await tester.pumpAndSettle();
      await answer(tester, round[30]!, bad);
      await tester.pumpAndSettle();

      expect(labels(tester), fourTabs);
    });
  }

  testWidgets('BXH tab: the dishes bought most today in order, with place and count; a dish with no sale is not shown', (WidgetTester tester) async {
    final FakeDiscoveryApi discovery = await pumpFood(tester, withDay(sold: <String, int>{'d1': 3, 'd2': 7}));
    await tester.tap(find.byKey(const Key('tab-ranking')));
    await tester.pumpAndSettle();

    expect(find.text('Top ngày'), findsWidgets);
    expect(find.text('Món được mua nhiều nhất hôm nay'), findsOneWidget);
    expect(discovery.rankingRequests.last, (areaId: 'a1', limit: 5));
    expect(find.text('Bạch tuộc nướng'), findsOneWidget);
    expect(find.text('7 lượt mua'), findsOneWidget);
    expect(find.byKey(const Key('day-ranking-d3')), findsNothing);
    expect(find.descendant(of: find.byKey(const Key('day-ranking-d2')), matching: find.text('1')), findsOneWidget);
    expect(find.descendant(of: find.byKey(const Key('day-ranking-d1')), matching: find.text('2')), findsOneWidget);
    expect(find.byKey(const Key('day-ranking-see-all')), findsOneWidget);
  });

  testWidgets('BXH tab with no sale today says "Chưa có dữ liệu" and hides "Xem tất cả"', (WidgetTester tester) async {
    await pumpFood(tester, withDay());
    await tester.tap(find.byKey(const Key('tab-ranking')));
    await tester.pumpAndSettle();

    expect(find.text('Chưa có dữ liệu'), findsOneWidget);
    expect(find.byKey(const Key('day-ranking-see-all')), findsNothing);
  });

  testWidgets('"Xem tất cả" opens the longer list (up to 30) inside the tab', (WidgetTester tester) async {
    final FakeDiscoveryApi discovery = await pumpFood(tester, withDay(sold: <String, int>{'d1': 3, 'd2': 7}));
    await tester.tap(find.byKey(const Key('tab-ranking')));
    await tester.pumpAndSettle();
    await tester.tap(find.byKey(const Key('day-ranking-see-all')));
    await tester.pumpAndSettle();

    expect(discovery.rankingRequests.last, (areaId: 'a1', limit: 30));
    expect(find.text('Top ngày'), findsWidgets);
    expect(find.byKey(const Key('day-ranking-d1')), findsOneWidget);
  });
}
