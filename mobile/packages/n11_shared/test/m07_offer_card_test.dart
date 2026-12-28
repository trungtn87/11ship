import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:n11_shared/n11_shared.dart';

Future<void> mountCard(WidgetTester tester, Widget card) async {
  tester.view.physicalSize = const Size(1080, 7200);
  tester.view.devicePixelRatio = 3;
  addTearDown(tester.view.reset);
  await tester.pumpWidget(MaterialApp(theme: buildN11Theme(), home: Scaffold(body: SingleChildScrollView(child: card))));
  for (int i = 0; i < 6; i++) {
    await tester.pump(const Duration(milliseconds: 30));
  }
}

Map<String, Object?> _offerJson({Map<String, Object?> extra = const <String, Object?>{}}) => <String, Object?>{
      'delivery_id': 'd-1',
      'display_code': 'G-OFFER1',
      'shop': <String, Object?>{'name': 'Quán Thử', 'area_text': 'Cầu Giấy, Hà Nội'},
      'distance_to_shop_m': 800,
      'dropoff_area_text': 'Hai Bà Trưng, Hà Nội',
      'destination_known': true,
      'goods_value_vnd': 200000,
      'unpaid_vnd': 200000,
      'fee_vnd': 15000,
      'fee_status': 'FINAL',
      'fee_payer': 'CUSTOMER',
      'search_expires_at': '2026-12-02T03:10:00.000Z',
      'server_now': '2026-12-02T03:00:00.000Z',
      'eligible': true,
      'reasons': <Object?>[],
      'agreement': null,
      ...extra,
    };

OfferView _offer({
  int? distanceToShopM = 800,
  int? routeDistanceM,
  String feePayer = 'CUSTOMER',
  bool destinationKnown = true,
  String? dropoffAreaText = 'Hai Bà Trưng, Hà Nội',
}) =>
    OfferView(
      deliveryId: 'd-1',
      code: 'G-OFFER1',
      shopName: 'Quán Thử',
      shopAreaText: 'Cầu Giấy, Hà Nội',
      distanceToShopM: distanceToShopM,
      routeDistanceM: routeDistanceM,
      dropoffAreaText: dropoffAreaText,
      destinationKnown: destinationKnown,
      goodsValueVnd: 200000,
      unpaidVnd: 200000,
      feeVnd: 15000,
      feeStatus: 'FINAL',
      feePayer: feePayer,
      expiresAt: DateTime.utc(2026, 12, 2, 3, 10),
      serverNow: DateTime.utc(2026, 12, 2, 3),
      eligible: true,
    );

Widget _card(OfferView offer, {VoidCallback? onAccept, VoidCallback? onCounter}) => OfferCard(
      offer: offer,
      busy: false,
      onAccept: onAccept ?? () {},
      onAgree: () {},
      onSkip: () {},
      onCounter: onCounter ?? () {},
    );

void main() {
  testWidgets('market separates the advance from the seller delivery fee before acceptance', (WidgetTester tester) async {
    final offer = OfferView.fromJson(_offerJson(extra: <String, Object?>{
      'advance_vnd': 200000, 'cod_vnd': 200000, 'fee_payer': 'SENDER', 'recipient_pays_vnd': 200000, 'source': 'CUSTOMER',
    }));
    await mountCard(tester, _card(offer));
    expect(offer.advanceVnd, 200000);
    expect(find.text('Ứng cho người bán khi lấy'), findsOneWidget);
    expect(find.text('Thu phí từ người bán'), findsOneWidget);
    expect(find.text('Nhận đơn'), findsOneWidget);
    expect(tester.takeException(), isNull);
  });

  group('OfferView.route_distance_m', () {
    test('reads the shop-to-drop-off metres when the server sends them', () {
      final OfferView offer = OfferView.fromJson(_offerJson(extra: <String, Object?>{'route_distance_m': 2350}));
      expect(offer.routeDistanceM, 2350);
    });

    test('is null when the server sends null (no route yet)', () {
      final OfferView offer = OfferView.fromJson(_offerJson(extra: <String, Object?>{'route_distance_m': null}));
      expect(offer.routeDistanceM, isNull);
    });

    test('is null from an older server that does not send the field at all', () {
      final OfferView offer = OfferView.fromJson(_offerJson());
      expect(offer.routeDistanceM, isNull);
      expect(offer.distanceToShopM, 800);
      expect(offer.dropoffAreaText, 'Hai Bà Trưng, Hà Nội');
    });
  });

  group('OfferCard route block', () {
    testWidgets('shows both distances: pickup from the Shipper, and shop to drop-off', (WidgetTester tester) async {
      await mountCard(tester, _card(_offer(routeDistanceM: 2350)));
      expect(find.byKey(const Key('m07-offer-route')), findsOneWidget);
      expect(find.text('Lấy hàng'), findsOneWidget);
      expect(find.text('Cách bạn 0,8 km'), findsOneWidget);
      expect(find.text('Giao: Hai Bà Trưng, Hà Nội'), findsOneWidget);
      expect(find.text('Quán → nơi giao 2,4 km'), findsOneWidget);
      await tester.pumpWidget(const SizedBox());
    });

    testWidgets('hides the drop-off distance when there is no route, and keeps the area', (WidgetTester tester) async {
      await mountCard(tester, _card(_offer(routeDistanceM: null)));
      expect(find.textContaining('Quán → nơi giao'), findsNothing);
      expect(find.text('Giao: Hai Bà Trưng, Hà Nội'), findsOneWidget);
      expect(find.text('Cách bạn 0,8 km'), findsOneWidget);
      await tester.pumpWidget(const SizedBox());
    });

    testWidgets('hides the pickup line when the shop distance is missing', (WidgetTester tester) async {
      await mountCard(tester, _card(_offer(distanceToShopM: null, routeDistanceM: 2350)));
      expect(find.byKey(const Key('m07-offer-pickup')), findsNothing);
      expect(find.textContaining('Cách bạn'), findsNothing);
      expect(find.text('Quán → nơi giao 2,4 km'), findsOneWidget);
      await tester.pumpWidget(const SizedBox());
    });

    testWidgets('hides the whole route block when the server gave neither distance nor drop-off area', (WidgetTester tester) async {
      await mountCard(tester, _card(_offer(distanceToShopM: null, routeDistanceM: null, dropoffAreaText: null)));
      expect(find.byKey(const Key('m07-offer-route')), findsNothing);
      expect(find.textContaining('Giao'), findsNothing);
      await tester.pumpWidget(const SizedBox());
    });

    testWidgets('an offer whose drop-off point is not pinned still shows the area and the note, never a point', (WidgetTester tester) async {
      await mountCard(tester, _card(_offer(destinationKnown: false, routeDistanceM: null)));
      expect(find.text('Giao: Hai Bà Trưng, Hà Nội'), findsOneWidget);
      expect(find.textContaining('Giao theo địa chỉ mô tả, không cần ghim'), findsOneWidget);
      await tester.pumpWidget(const SizedBox());
    });
  });

  group('OfferCard fee payer', () {
    final Map<String, String> labels = <String, String>{
      'CUSTOMER': 'Khách trả ship',
      'SHOP': 'Quán trả ship',
      'RECIPIENT': 'Người nhận trả ship',
      'SENDER': 'Người gửi trả ship',
    };
    for (final MapEntry<String, String> e in labels.entries) {
      testWidgets('fee_payer ${e.key} is shown once, as a chip beside the fee', (WidgetTester tester) async {
        await mountCard(tester, _card(_offer(feePayer: e.key)));
        expect(find.byKey(const Key('m07-offer-fee-payer')), findsOneWidget);
        expect(find.text(e.value), findsOneWidget);
        expect(find.text('Người trả phí'), findsNothing);
        await tester.pumpWidget(const SizedBox());
      });
    }
  });

  group('OfferCard money of a shop order whose fee is not settled', () {
    OfferView shopOffer({required String? source, required int? recipientPaysVnd}) => OfferView(
          deliveryId: 'd-1',
          code: 'G-OFFER1',
          shopName: 'Quán Thử',
          destinationKnown: true,
          goodsValueVnd: 200000,
          unpaidVnd: 150000,
          feeVnd: null,
          feeStatus: 'PENDING',
          feePayer: 'CUSTOMER',
          source: source,
          recipientPaysVnd: recipientPaysVnd,
          expiresAt: DateTime.utc(2026, 12, 2, 3, 10),
          serverNow: DateTime.utc(2026, 12, 2, 3),
          eligible: true,
        );

    testWidgets('a shop order with an unsettled customer fee shows the remaining goods + fee line, and no total', (WidgetTester tester) async {
      await mountCard(tester, _card(shopOffer(source: 'ORDER', recipientPaysVnd: null)));
      expect(find.text('Tiền hàng còn lại + phí giao chưa chốt'), findsOneWidget);
      expect(find.text(m07Vnd(150000)), findsOneWidget);
      expect(find.text('Người nhận trả'), findsNothing);
    });

    testWidgets('a settled total keeps the "Người nhận trả" line and not the remaining-wording', (WidgetTester tester) async {
      await mountCard(tester, _card(shopOffer(source: 'ORDER', recipientPaysVnd: 165000)));
      expect(find.text('Người nhận trả'), findsOneWidget);
      expect(find.text('Tiền hàng còn lại + phí giao chưa chốt'), findsNothing);
    });
  });

  group('OfferCard actions and keys', () {
    testWidgets('accept is full width, calls back, and the card keys stay in place', (WidgetTester tester) async {
      int accepted = 0;
      await mountCard(tester, _card(_offer(routeDistanceM: 2350), onAccept: () => accepted++));
      expect(find.byKey(const Key('m07-offer-d-1')), findsOneWidget);
      expect(find.byKey(const Key('m07-prescreen-note')), findsOneWidget);
      expect(find.text('Việc ghép với đơn bạn đang giữ được kiểm khi bấm "Nhận đơn". Không ghép được thì đơn không được giữ cho bạn.'), findsOneWidget);
      await tester.ensureVisible(find.byKey(const Key('m07-accept-d-1')));
      await tester.tap(find.byKey(const Key('m07-accept-d-1')));
      await tester.pump();
      expect(accepted, 1);
      await tester.pumpWidget(const SizedBox());
    });

    testWidgets('the counter button is secondary and sits with the actions when the Shipper may counter', (WidgetTester tester) async {
      int countered = 0;
      final OfferView offer = OfferView.fromJson(_offerJson(extra: <String, Object?>{'fee_counter_allowed': true}));
      await mountCard(tester, _card(offer, onCounter: () => countered++));
      expect(find.text('Đề xuất mức phí khác'), findsOneWidget);
      await tester.ensureVisible(find.byKey(const Key('m07-fee-counter')));
      await tester.tap(find.byKey(const Key('m07-fee-counter')));
      await tester.pump();
      expect(countered, 1);
      await tester.pumpWidget(const SizedBox());
    });

    testWidgets('no counter button when the server does not allow one', (WidgetTester tester) async {
      await mountCard(tester, _card(_offer()));
      expect(find.byKey(const Key('m07-fee-counter')), findsNothing);
      await tester.pumpWidget(const SizedBox());
    });
  });
}
