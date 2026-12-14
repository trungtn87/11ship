import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:n11_shared/n11_shared.dart';
import 'package:n11_shared/testing.dart';

FakeDiscoveryApi day() => FakeDiscoveryApi(
      shops: <FakeShopEntry>[
        FakeShopEntry('s1', 'Ốc 11', dishes: const <FakeDishEntry>[FakeDishEntry('d1', 'Ốc hương hấp', 120000, 'c1')]),
      ],
    )..soldToday = <String, int>{'d1': 3};

Future<List<bool>> pumpTab(WidgetTester tester, FakeDiscoveryApi api, DateTime Function() now) async {
  tester.view.physicalSize = const Size(390 * 3, 800 * 3);
  tester.view.devicePixelRatio = 3;
  addTearDown(tester.view.reset);
  final DiscoveryController discovery = DiscoveryController(api: api);
  addTearDown(discovery.dispose);
  await discovery.start();
  final List<bool> reported = <bool>[];
  await tester.pumpWidget(MaterialApp(
    home: Scaffold(
      body: DayRankingTab(
        discovery: discovery,
        publicApi: FakePublicShopApi(null),
        openPage: (Widget page) async {},
        onAvailability: (int round, bool enabled) => reported.add(enabled),
        now: now,
      ),
    ),
  ));
  await tester.pumpAndSettle();
  return reported;
}

void main() {
  final DateTime beforeMidnight = DateTime.utc(2026, 12, 8, 16, 59);
  final DateTime afterMidnight = DateTime.utc(2026, 12, 8, 17, 0, 10);

  testWidgets('an open list reloads when Vietnam midnight passes, same area', (WidgetTester tester) async {
    DateTime clock = beforeMidnight;
    final FakeDiscoveryApi api = day();
    await pumpTab(tester, api, () => clock);
    expect(find.text('3 lượt mua'), findsOneWidget);
    final int requests = api.rankingRequests.length;

    await tester.pump(const Duration(seconds: 30));
    expect(api.rankingRequests.length, requests);

    api.soldToday = <String, int>{};
    clock = afterMidnight;
    await tester.pump(const Duration(seconds: 45));
    await tester.pumpAndSettle();

    expect(api.rankingRequests.length, requests + 1);
    expect(api.rankingRequests.last, (areaId: 'a1', limit: 5));
    expect(find.text('3 lượt mua'), findsNothing);
    expect(find.text('Chưa có dữ liệu'), findsOneWidget);
  });

  testWidgets('the next midnight is armed again after the first one', (WidgetTester tester) async {
    DateTime clock = beforeMidnight;
    final FakeDiscoveryApi api = day();
    await pumpTab(tester, api, () => clock);
    clock = afterMidnight;
    await tester.pump(const Duration(minutes: 2));
    await tester.pumpAndSettle();
    final int requests = api.rankingRequests.length;

    clock = afterMidnight.add(const Duration(days: 1));
    await tester.pump(const Duration(days: 1));
    await tester.pumpAndSettle();

    expect(api.rankingRequests.length, requests + 1);
  });

  testWidgets('after midnight a failed reload does not leave yesterday on screen', (WidgetTester tester) async {
    DateTime clock = beforeMidnight;
    final FakeDiscoveryApi api = day();
    final List<bool> reported = await pumpTab(tester, api, () => clock);

    api.rankingFails = true;
    clock = afterMidnight;
    await tester.pump(const Duration(minutes: 2));
    await tester.pumpAndSettle();

    expect(find.text('3 lượt mua'), findsNothing);
    expect(reported.last, isFalse);
  });

  testWidgets('two open lists crossing Vietnam midnight report in one refresh, also when their timers fire apart', (WidgetTester tester) async {
    DateTime clock = beforeMidnight;
    final DiscoveryController discovery = DiscoveryController(api: day());
    addTearDown(discovery.dispose);
    await discovery.start();
    final Map<int, int> rounds = <int, int>{};
    Widget list(int limit) => DayRankingList(
          discovery: discovery,
          publicApi: FakePublicShopApi(null),
          limit: limit,
          now: () => clock,
          onAvailability: (int round, bool enabled) => rounds[limit] = round,
        );
    await tester.pumpWidget(MaterialApp(home: Scaffold(body: ListView(children: <Widget>[list(5)]))));
    await tester.pump(const Duration(seconds: 2));
    await tester.pumpWidget(MaterialApp(home: Scaffold(body: ListView(children: <Widget>[list(5), list(30)]))));
    await tester.pumpAndSettle();
    final int before = rounds[30]!;

    clock = afterMidnight;
    await tester.pump(const Duration(minutes: 2));
    await tester.pumpAndSettle();

    expect(rounds[5], greaterThan(before));
    expect(rounds[30], rounds[5]);
  });

  testWidgets('every load reports whether the ranking is on', (WidgetTester tester) async {
    final FakeDiscoveryApi api = day();
    final List<bool> reported = await pumpTab(tester, api, () => beforeMidnight);

    expect(reported, <bool>[true]);
  });
}
