import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:n11_shared/n11_shared.dart';

// The Shipper's Orders hub opens on "Đang thực hiện" by default. A request (openOffersRequest set to true) makes it show "Có thể nhận", whether the
// hub is already mounted or is built later (its tab is built on first use). The hub takes the request (resets it to false), so a later request works
// again after the Shipper went back to "Đang thực hiện" by hand.

Future<void> _mount(WidgetTester tester, ValueNotifier<bool>? request) async {
  tester.view.physicalSize = const Size(1080, 7200);
  tester.view.devicePixelRatio = 3;
  addTearDown(tester.view.reset);
  await tester.pumpWidget(MaterialApp(
    theme: buildN11Theme(),
    home: Scaffold(body: SingleChildScrollView(child: ShipperDeliveryHub(source: SampleShipperSource(), openOffersRequest: request))),
  ));
  await _settle(tester);
}

Future<void> _settle(WidgetTester tester) async {
  for (int i = 0; i < 6; i++) {
    await tester.pump(const Duration(milliseconds: 30));
  }
}

// Sample "mine" deliveries carry G-200…, sample offers carry G-300….
Finder _mineShown() => find.textContaining('G-200001');
Finder _offersShown() => find.textContaining('G-300001');

void main() {
  testWidgets('without a request the hub opens on "Đang thực hiện"', (WidgetTester tester) async {
    await _mount(tester, null);
    expect(_mineShown(), findsWidgets);
    expect(_offersShown(), findsNothing);
    await tester.pumpWidget(const SizedBox());
  });

  testWidgets('a request opens "Có thể nhận" on a mounted hub, and is taken', (WidgetTester tester) async {
    final ValueNotifier<bool> request = ValueNotifier<bool>(false);
    await _mount(tester, request);
    expect(_mineShown(), findsWidgets);

    request.value = true;
    await _settle(tester);
    expect(_offersShown(), findsWidgets);
    expect(_mineShown(), findsNothing);
    expect(request.value, isFalse, reason: 'the hub takes the request');

    // The Shipper goes back to "Đang thực hiện" by hand; the next request opens offers again.
    await tester.tap(find.byKey(const Key('m07-ship-tab-mine')));
    await _settle(tester);
    expect(_mineShown(), findsWidgets);
    request.value = true;
    await _settle(tester);
    expect(_offersShown(), findsWidgets);
    expect(_mineShown(), findsNothing);

    await tester.pumpWidget(const SizedBox());
    request.dispose();
  });

  testWidgets('a request made before the hub is built is taken on build', (WidgetTester tester) async {
    final ValueNotifier<bool> request = ValueNotifier<bool>(true);
    await _mount(tester, request);
    expect(_offersShown(), findsWidgets);
    expect(_mineShown(), findsNothing);
    expect(request.value, isFalse);

    await tester.pumpWidget(const SizedBox());
    request.dispose();
  });

  testWidgets('a replaced request source is listened to, the old one is not', (WidgetTester tester) async {
    final ValueNotifier<bool> first = ValueNotifier<bool>(false);
    final ValueNotifier<bool> second = ValueNotifier<bool>(false);
    await _mount(tester, first);
    // Same root, new source: the hub keeps its state and switches to the new notifier.
    await _mount(tester, second);

    first.value = true;
    await _settle(tester);
    expect(_mineShown(), findsWidgets, reason: 'the old source no longer drives the hub');
    expect(first.value, isTrue, reason: 'the hub did not take the old request');

    second.value = true;
    await _settle(tester);
    expect(_offersShown(), findsWidgets);

    await tester.pumpWidget(const SizedBox());
    first.dispose();
    second.dispose();
  });
}
