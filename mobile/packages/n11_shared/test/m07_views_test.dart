import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:n11_shared/n11_shared.dart';
import 'package:n11_shared/src/address_change/address_change_models.dart';
import 'package:n11_shared/src/m07/tracking_link_share.dart';

Future<void> mount(WidgetTester tester, Widget screen) async {
  tester.view.physicalSize = const Size(1080, 7200);
  tester.view.devicePixelRatio = 3;
  addTearDown(tester.view.reset);
  await tester.pumpWidget(MaterialApp(theme: buildN11Theme(), home: screen));
  await settle(tester);
}

Future<void> settle(WidgetTester tester) async {
  for (int i = 0; i < 6; i++) {
    await tester.pump(const Duration(milliseconds: 30));
  }
}

Future<void> unmount(WidgetTester tester) async {
  await tester.pumpWidget(const SizedBox());
  await tester.pump(const Duration(milliseconds: 10));
}

Future<void> tap(WidgetTester tester, Finder finder) async {
  await tester.ensureVisible(finder);
  await tester.tap(finder);
  await settle(tester);
}

Finder key(String value) => find.byKey(Key(value));
Finder containing(String value) => find.textContaining(value);

DeliveryView _delivery(String id, DeliveryState state, {Set<String> can = const <String>{}, int version = 1}) {
  final DateTime now = DateTime.utc(2026, 10, 18, 9);
  return DeliveryView(
    deliveryId: id,
    code: 'G-$id',
    source: 'DIRECT',
    state: state,
    version: version,
    pickup: const PickupView(shopName: 'Quán Mẫu', phone: '0900000001', addressText: 'Số 1 Phố Mẫu', lat: 22.665, lng: 106.257),
    recipient: const RecipientView(name: 'Người nhận', phone: '0900000002', addressText: 'Số 9 Phố Mẫu'),
    goods: const GoodsView(description: 'Hộp bánh', valueVnd: 150000, paidVnd: 100000),
    fee: const FeeView(mode: 'PICKUP_AGREEMENT', payer: 'CUSTOMER', status: 'UNKNOWN'),
    search: SearchView(startedAt: now.subtract(const Duration(minutes: 3)), expiresAt: now.add(const Duration(minutes: 27)), serverNow: now),
    can: can,
  );
}

void main() {
  group('models', () {
    test('a delivery parses from the wire and an unknown fee stays null', () {
      final DeliveryView d = DeliveryView.fromJson(<String, Object?>{
        'delivery_id': 'd1',
        'code': 'G-1',
        'source': 'DIRECT',
        'state': 'waiting_driver',
        'version': 3,
        'pickup': <String, Object?>{'shop_name': 'Quán'},
        'recipient': <String, Object?>{'name': 'A', 'phone': '0900000000', 'address_text': 'x', 'lat': null, 'lng': null},
        'goods': <String, Object?>{'description': 'g', 'value_vnd': 1000, 'paid_vnd': 0},
        'fee': <String, Object?>{'mode': 'STANDARD', 'payer': 'SHOP', 'amount_vnd': null, 'status': 'UNKNOWN', 'distance_m': null, 'agreement': null, 'decider': 'SHOP', 'basis': null},
        'search': <String, Object?>{'started_at': '2026-10-18T09:00:00Z', 'expires_at': '2026-10-18T09:30:00Z', 'server_now': '2026-10-18T09:05:00Z', 'stopped_at': null},
        'dropoff_note': 'Cổng xanh, gọi bảo vệ',
        'can': <String, Object?>{'cancel': true, 'recall': false, 'confirm_fee': true},
      });
      expect(d.state, DeliveryState.waitingDriver);
      expect(d.fee.amountVnd, isNull);
      expect(d.recipient.hasPoint, isFalse);
      expect(d.needsFee, isTrue);
      expect(d.fee.decider, 'SHOP');
      expect(d.allows('cancel'), isTrue);
      expect(d.allows('recall'), isFalse);
      expect(d.search.elapsedMinutes, 5);
      expect(d.goods.unpaidVnd, 1000);
      expect(d.dropoffNote, 'Cổng xanh, gọi bảo vệ');
    });

    test('a body that is not the contract is refused, not half filled', () {
      expect(() => DeliveryView.fromJson(<String, Object?>{'delivery_id': 1}), throwsFormatException);
      expect(() => deliveryStateOf('on_the_moon'), throwsFormatException);
    });

    test('only waiting / accepted / confirmed / stopped are before pickup', () {
      expect(DeliveryState.waitingDriver.beforePickup, isTrue);
      expect(DeliveryState.accepted.beforePickup, isTrue);
      expect(DeliveryState.delivering.beforePickup, isFalse);
      expect(DeliveryState.completed.beforePickup, isFalse);
      expect(DeliveryState.failed.isActive, isFalse);
    });
  });

  group('11Food — shop', () {
    testWidgets('Q01 defaults to all deliveries, flags what needs attention, filters completed', (WidgetTester tester) async {
      final SampleShopSource source = SampleShopSource();
      await mount(tester, Scaffold(body: SingleChildScrollView(child: ShopDeliveryHub(source: source))));
      expect(key('m07-sample-banner'), findsOneWidget);
      expect(key('m07-card-d-wait'), findsOneWidget);
      expect(key('m07-card-d-done'), findsOneWidget);
      expect(containing('Cần xử lý'), findsWidgets);
      await tap(tester, key('m07-filter'));
      await tap(tester, key('order-filter-completed'));
      await tap(tester, key('order-filter-apply'));
      expect(key('m07-card-d-done'), findsOneWidget);
      expect(key('m07-card-d-wait'), findsNothing);
      await unmount(tester);
    });

    testWidgets('Q01 empty search reports no matching delivery', (WidgetTester tester) async {
      final SampleShopSource source = SampleShopSource();
      await mount(tester, Scaffold(body: SingleChildScrollView(child: ShopDeliveryHub(source: source))));
      await tester.enterText(key('m07-search').first, 'không có mã này');
      await tester.pump(const Duration(milliseconds: 400));
      await settle(tester);
      expect(key('m07-list-empty'), findsOneWidget);
      await unmount(tester);
    });

    testWidgets('shop detail: the send button creates the link for this delivery and hands the full link to the share sheet; ended deliveries have no button', (WidgetTester tester) async {
      final List<String> sent = <String>[];
      final TrackingLinkSender saved = trackingLinkSender;
      trackingLinkSender = (String text, String subject) async => sent.add(text);
      addTearDown(() => trackingLinkSender = saved);
      await mount(tester, ShopDeliveryDetailScreen(source: SampleShopSource(), deliveryId: 'd-acc'));
      await tap(tester, key('m07-send-tracking'));
      expect(sent, hasLength(1));
      expect(sent.single, trackingShareText('https://11ship.app/t/sample-shop-d-acc'));
      await unmount(tester);
      await mount(tester, ShopDeliveryDetailScreen(source: SampleShopSource(), deliveryId: 'd-done'));
      expect(key('m07-send-tracking'), findsNothing);
      await unmount(tester);
    });

    testWidgets('Q03 searching: server timer, marks, cancel needs a reason and does not touch the order', (WidgetTester tester) async {
      final SampleShopSource source = SampleShopSource();
      await mount(tester, ShopDeliveryDetailScreen(source: source, deliveryId: 'd-wait'));
      expect(key('m07-countdown'), findsOneWidget);
      expect(find.text('5 phút'), findsOneWidget);
      expect(key('m07-cancel'), findsOneWidget);
      await tap(tester, key('m07-cancel'));
      expect(containing('Không tự hủy đơn món'), findsOneWidget);
      expect(find.text('Quay lại'), findsOneWidget);
      expect(find.text('Hủy'), findsNothing);
      await tap(tester, key('m07-reason-confirm'));
      expect(key('m07-reason-dialog'), findsOneWidget);
      expect(tester.widgetList<Text>(find.byType(Text)).any((Text text) => (text.data ?? '').startsWith('Nhập ')), isTrue);
      await tester.enterText(key('m07-reason-field').first, 'Khách đổi ý');
      await settle(tester);
      expect(tester.widget<TextButton>(key('m07-reason-confirm')).onPressed, isNotNull);
      await tap(tester, key('m07-reason-confirm'));
      expect((await source.get('d-wait')).state, DeliveryState.cancelledByMerchant);
      expect(containing('Đã hủy yêu cầu giao'), findsWidgets);
      expect(key('m07-cancel'), findsNothing);
      await unmount(tester);
    });

    testWidgets('Q05 delivering a DIRECT call: status only (no Shipper route); the creating shop alone may cancel, with a clear warning', (WidgetTester tester) async {
      final SampleShopSource source = SampleShopSource();
      await mount(tester, ShopDeliveryDetailScreen(source: source, deliveryId: 'd-run'));
      expect(key('m07-location-card'), findsNothing);
      expect(containing('Trực tiếp'), findsNothing);
      expect(containing('phí không sửa được'), findsOneWidget);
      expect(containing('Hủy giao (shipper đã lấy hàng)'), findsOneWidget);
      await tap(tester, key('m07-cancel'));
      expect(containing('hàng vẫn ở shipper'), findsOneWidget);
      await tester.enterText(key('m07-reason-field').first, 'Khách không nhận nữa');
      await settle(tester);
      await tap(tester, key('m07-reason-confirm'));
      final DeliveryView after = await source.get('d-run');
      expect(after.state, DeliveryState.cancelledByMerchant);
      expect(after.incident?.isOpen, isTrue);
      expect(key('m07-incident'), findsOneWidget);
      expect(key('m07-recall'), findsNothing);
      await unmount(tester);
    });

    testWidgets('Q05 delivering a customer\'s order: the shop cannot cancel (the customer does) and sees the Shipper\'s position', (WidgetTester tester) async {
      final SampleShopSource source = SampleShopSource();
      final DeliveryView base = await source.get('d-run');
      final _OrderShop orderShop = _OrderShop(base.copyWith(can: const <String>{}, location: LocationView(lat: 22.666, lng: 106.258, recordedAt: DateTime.utc(2026, 10, 18, 8, 59), ageSeconds: 60, freshness: Freshness.live)));
      await mount(tester, ShopDeliveryDetailScreen(source: orderShop, deliveryId: 'd-run'));
      expect(key('m07-cancel'), findsNothing);
      expect(containing('chỉ khách mới hủy được'), findsOneWidget);
      expect(key('m07-location-card'), findsOneWidget);
      await unmount(tester);
    });

    testWidgets('Q04 accepted: shipper card, no Shipper route for a DIRECT call, cancel allowed before pickup', (WidgetTester tester) async {
      await mount(tester, ShopDeliveryDetailScreen(source: SampleShopSource(), deliveryId: 'd-acc'));
      expect(key('m07-shipper-card'), findsOneWidget);
      expect(containing('Trực tiếp'), findsNothing);
      expect(key('m07-cancel'), findsOneWidget);
      await unmount(tester);
    });

    testWidgets('Q06 search stopped: call again or cancel, the order is not cancelled', (WidgetTester tester) async {
      final SampleShopSource source = SampleShopSource();
      await mount(tester, ShopDeliveryDetailScreen(source: source, deliveryId: 'd-stop'));
      expect(key('m07-stopped'), findsOneWidget);
      expect(key('m07-recall'), findsOneWidget);
      expect(key('m07-cancel'), findsOneWidget);
      await tap(tester, key('m07-recall'));
      final List<DeliveryView> active = await source.list(history: false);
      expect(active.first.previousDeliveryId, 'd-stop');
      expect(active.first.state, DeliveryState.waitingDriver);
      await unmount(tester);
    });

    testWidgets('Q08 failed delivery: goods stay with the Shipper until the shop confirms they are back', (WidgetTester tester) async {
      final SampleShopSource source = SampleShopSource();
      await mount(tester, ShopDeliveryDetailScreen(source: source, deliveryId: 'd-fail'));
      expect(key('m07-incident'), findsOneWidget);
      expect(containing('Hàng đang ở shipper hoặc chưa rõ'), findsOneWidget);
      expect(key('m07-recall'), findsNothing);
      await tap(tester, key('m07-custody-returned'));
      await tap(tester, key('m07-confirm-yes'));
      expect(containing('Hàng đã về quán'), findsWidgets);
      expect(key('m07-recall'), findsOneWidget);
      await unmount(tester);
    });

    testWidgets('a conflict reloads and says the record changed', (WidgetTester tester) async {
      final _ConflictShop source = _ConflictShop();
      await mount(tester, ShopDeliveryDetailScreen(source: source, deliveryId: 'd-wait'));
      await tap(tester, key('m07-cancel'));
      await tester.enterText(key('m07-reason-field').first, 'x');
      await settle(tester);
      await tap(tester, key('m07-reason-confirm'));
      expect(key('m07-action-failed'), findsOneWidget);
      expect(containing('vừa thay đổi'), findsWidgets);
      expect(source.gets, greaterThan(1), reason: 'the screen reloads after a conflict');
      await unmount(tester);
    });

  });

  group('11Ship — shipper', () {
    testWidgets('S01 offer shows only what is allowed before accepting', (WidgetTester tester) async {
      final SampleShipperSource source = SampleShipperSource();
      await mount(tester, Scaffold(body: SingleChildScrollView(child: ShipperDeliveryHub(source: source))));
      await tap(tester, key('m07-ship-tab-offers'));
      expect(key('m07-offer-o-1'), findsOneWidget);
      expect(containing('0900000002'), findsNothing);
      expect(containing('Số 9'), findsNothing);
      expect(find.byType(CustomPaint).evaluate().where((e) => e.widget.key == const Key('m07-ship-map')), isEmpty);
      expect(containing('Chưa xác định phí'), findsOneWidget);
      expect(tester.widget<N11Button>(key('m07-accept-o-2')).onPressed, isNull);
      expect(containing('3 km'), findsWidgets);
      await unmount(tester);
    });

    testWidgets('S01 accepting moves the order to "đang thực hiện"', (WidgetTester tester) async {
      final SampleShipperSource source = SampleShipperSource();
      await mount(tester, Scaffold(body: SingleChildScrollView(child: ShipperDeliveryHub(source: source))));
      await tap(tester, key('m07-ship-tab-offers'));
      await tap(tester, key('m07-accept-o-1'));
      expect((await source.mine(history: false)).map((DeliveryView d) => d.deliveryId), contains('o-1'));
      await unmount(tester);
    });

    testWidgets('#514 Shipper finds a committed acceptance after reconnecting', (WidgetTester tester) async {
      final _LostAcceptShipper source = _LostAcceptShipper();
      await mount(tester, Scaffold(body: SingleChildScrollView(child: ShipperDeliveryHub(source: source))));
      await tap(tester, key('m07-ship-tab-offers'));
      await tap(tester, key('m07-accept-o-1'));
      expect(key('m07-accept-pending'), findsOneWidget);

      source.offline = false;
      await tester.pump(const Duration(seconds: 15));
      await settle(tester);
      expect(key('m07-mine-o-1'), findsOneWidget);
      expect(key('m07-accept-pending'), findsNothing);
      expect(source.accepts, 1);
      await unmount(tester);
    });

    testWidgets('#514 Shipper keeps the offer available if acceptance never reached the server', (WidgetTester tester) async {
      final _LostAcceptShipper source = _LostAcceptShipper(commits: false);
      await mount(tester, Scaffold(body: SingleChildScrollView(child: ShipperDeliveryHub(source: source))));
      await tap(tester, key('m07-ship-tab-offers'));
      await tap(tester, key('m07-accept-o-1'));
      source.offline = false;
      await tester.pump(const Duration(seconds: 15));
      await settle(tester);
      expect(key('m07-mine-o-1'), findsNothing);
      expect(key('m07-accept-not-found'), findsOneWidget);
      expect(tester.widget<N11Button>(key('m07-accept-o-1')).onPressed, isNotNull);
      expect(source.accepts, 1);
      await unmount(tester);
    });

    testWidgets('accepted courier shows COD, fee and the amount to collect', (WidgetTester tester) async {
      final goods = GoodsView.fromJson(<String, Object?>{
        'description': 'Hàng', 'value_vnd': 0, 'paid_vnd': 0, 'cod_vnd': 50000, 'recipient_pays_vnd': 65000,
      });
      await mount(tester, Scaffold(body: MoneySummary(
        goods: goods, fee: const FeeView(mode: 'STANDARD', status: 'FINAL', payer: 'RECIPIENT', amountVnd: 15000),
      )));
      for (final text in ['Thu hộ (COD)', '50.000đ', 'Phí giao', '15.000đ', 'Tổng cần thu', '65.000đ']) {
        expect(find.text(text), findsOneWidget);
      }
      expect(find.text('Giá trị hàng'), findsNothing);
      await unmount(tester);
    });

    testWidgets('S02/S03 before pickup: a fee never settled blocks pickup and asks for the agreed amount only; release needs a reason', (WidgetTester tester) async {
      final SampleShipperSource source = SampleShipperSource();
      await mount(tester, ShipperDeliveryDetailScreen(source: source, deliveryId: 'm-acc'));
      expect(key('m07-missing-banner'), findsOneWidget);
      expect(containing('Phí giao chưa được chốt'), findsWidgets);
      expect(key('m07-pickup'), findsNothing);
      expect(key('m07-confirm-fee'), findsOneWidget);
      expect(containing('Điểm giao'), findsNothing);
      expect(containing('ghim'), findsNothing);
      expect(key('m07-release'), findsOneWidget);
      expect(containing('Hủy nhận đơn'), findsWidgets);
      await tap(tester, key('m07-release'));
      expect(containing('tìm shipper khác'), findsOneWidget);
      await tap(tester, key('m07-reason-confirm'));
      expect(key('m07-reason-dialog'), findsOneWidget);
      expect(tester.widgetList<Text>(find.byType(Text)).any((Text text) => (text.data ?? '').startsWith('Nhập ')), isTrue);
      await unmount(tester);
    });

    testWidgets('S04 asks only for the agreed fee, no map; a bad amount is explained and nothing is sent', (WidgetTester tester) async {
      final SampleShipperSource source = SampleShipperSource();
      final DeliveryView d = await source.get('m-acc');
      await mount(tester, ConfirmFeeScreen(source: source, delivery: d));
      expect(key('m07-no-map'), findsNothing);
      await tap(tester, key('m07-fee-submit'));
      expect(find.text('Nhập phí là số nguyên từ 0 đến 10.000.000đ.'), findsOneWidget);
      expect((await source.get('m-acc')).version, d.version);
      await unmount(tester);
    });

    testWidgets('S04 with an agreed fee the Shipper can pick up in one more step', (WidgetTester tester) async {
      final SampleShipperSource source = SampleShipperSource();
      final DeliveryView d = await source.get('m-acc');
      await mount(tester, ConfirmFeeScreen(source: source, delivery: d));
      await tester.enterText(key('m07-agreed-fee').first, '20000');
      await settle(tester);
      await tap(tester, key('m07-fee-submit'));
      final DeliveryView after = await source.get('m-acc');
      expect(after.state, DeliveryState.locationConfirmed);
      expect(after.fee.amountVnd, 20000);
      expect(after.allows('pickup'), isTrue);
      expect(after.needsFee, isFalse);
      await unmount(tester);
    });

    testWidgets('S06 delivering: no release, no cancel and NO "Giao thất bại" — only complete, with a note to call the shop', (WidgetTester tester) async {
      await mount(tester, ShipperDeliveryDetailScreen(source: SampleShipperSource(), deliveryId: 'm-run'));
      expect(key('m07-release'), findsNothing);
      expect(key('m07-pickup'), findsNothing);
      expect(key('m07-fail'), findsNothing);
      expect(containing('Giao thất bại'), findsNothing);
      expect(key('m07-complete'), findsOneWidget);
      expect(key('m07-after-pickup-note'), findsOneWidget);
      expect(containing('gọi quán để thống nhất'), findsWidgets);
      await unmount(tester);
    });

    testWidgets('S06 a fee that is settled shows one "Đã nhận hàng" step and no fee screen', (WidgetTester tester) async {
      final SampleShipperSource source = SampleShipperSource();
      await source.accept('o-1', key: 'k');
      await mount(tester, ShipperDeliveryDetailScreen(source: source, deliveryId: 'o-1'));
      expect(key('m07-pickup'), findsOneWidget);
      expect(key('m07-confirm-fee'), findsNothing);
      expect(key('m07-missing-banner'), findsNothing);
      expect(containing('Còn phải thu'), findsNothing);
      expect(containing('Đã thanh toán'), findsNothing);
      await tap(tester, key('m07-pickup'));
      expect(containing('Xác nhận đã nhận hàng?'), findsOneWidget);
      await tap(tester, key('m07-confirm-yes'));
      expect((await source.get('o-1')).state, DeliveryState.delivering);
      await unmount(tester);
    });

    testWidgets('S06 completing asks first, then shows the result', (WidgetTester tester) async {
      final SampleShipperSource source = SampleShipperSource();
      await mount(tester, ShipperDeliveryDetailScreen(source: source, deliveryId: 'm-run'));
      await tap(tester, key('m07-complete'));
      expect(containing('Giao thành công?'), findsOneWidget);
      await tap(tester, key('m07-confirm-yes'));
      expect((await source.get('m-run')).state, DeliveryState.completed);
      expect(key('m07-result'), findsOneWidget);
      expect(key('m07-complete'), findsNothing);
      await unmount(tester);
    });

    testWidgets('S01 a fee in force can be questioned BEFORE taking (a table fee has no agreement): the button sends the amount; with a proposal waiting the offer cannot be taken', (WidgetTester tester) async {
      final _TableOfferShipper source = _TableOfferShipper();
      await mount(tester, Scaffold(body: SingleChildScrollView(child: ShipperDeliveryHub(source: source))));
      await tap(tester, key('m07-ship-tab-offers'));
      expect(key('m07-fee-counter'), findsOneWidget);
      expect(key('m07-fee-agree'), findsNothing);
      await tap(tester, key('m07-fee-counter'));
      await tester.enterText(find.descendant(of: key('m07-counter-amount'), matching: find.byType(EditableText)), '20000');
      await tap(tester, key('m07-counter-send'));
      expect(source.proposed, <int>[20000]);
      expect(key('m07-offer-waiting'), findsOneWidget);
      expect(containing('đang chờ quán (người trả phí) trả lời'), findsOneWidget);
      expect(tester.widget<N11Button>(key('m07-accept-t-1')).onPressed, isNull);
      expect(key('m07-fee-counter'), findsNothing);
      await unmount(tester);
    });

    testWidgets('S06 after taking and before the pickup: the Shipper may propose another fee, then pickup closes until the payer answers; nothing offers a failed delivery', (WidgetTester tester) async {
      final _HeldShipper source = _HeldShipper();
      await mount(tester, ShipperDeliveryDetailScreen(source: source, deliveryId: 'h-1'));
      expect(key('m07-propose-fee'), findsOneWidget);
      expect(key('m07-pickup'), findsOneWidget);
      expect(key('m07-release'), findsOneWidget);
      expect(key('m07-fee-waiting-banner'), findsNothing);
      await tap(tester, key('m07-propose-fee'));
      await tester.enterText(find.descendant(of: key('m07-counter-amount'), matching: find.byType(EditableText)), '18000');
      await tap(tester, key('m07-counter-send'));
      expect(source.proposed, <int>[18000]);
      expect(key('m07-fee-waiting-banner'), findsOneWidget);
      expect(containing('Chưa nhận hàng được cho đến khi khách đồng ý'), findsOneWidget);
      expect(key('m07-pickup'), findsNothing);
      expect(key('m07-propose-fee'), findsNothing);
      expect(key('m07-release'), findsOneWidget);
      expect(key('m07-fail'), findsNothing);
      await unmount(tester);
    });

    testWidgets('S06 once picked up there is no way to change the fee: no proposal button at all', (WidgetTester tester) async {
      await mount(tester, ShipperDeliveryDetailScreen(source: SampleShipperSource(), deliveryId: 'm-run'));
      expect(key('m07-propose-fee'), findsNothing);
      expect(key('m07-fee-waiting-banner'), findsNothing);
      await unmount(tester);
    });

    testWidgets('S08 a turn that ended because the proposed fee was not agreed says so in the history', (WidgetTester tester) async {
      final DeliveryView ended = _held(ownOutcome: 'fee_not_agreed', state: DeliveryState.cancelledByMerchant, can: const <String>{});
      await mount(tester, Scaffold(body: SingleChildScrollView(child: ShipperDeliveryHub(source: _FixedMine(<DeliveryView>[ended])))));
      await tap(tester, key('m07-ship-tab-history'));
      expect(containing('Phí không được đồng ý'), findsOneWidget);
      await unmount(tester);
    });
  });

  group('failure texts', () {
    test('every failure kind has a Vietnamese sentence and never a raw code', () {
      for (final M07FailureKind kind in M07FailureKind.values) {
        final String text = M07Failure(kind).message;
        expect(text, isNotEmpty);
        expect(RegExp(r'[A-Z]{3,}_[A-Z]{3,}').hasMatch(text), isFalse);
      }
      expect(const M07Failure(M07FailureKind.refused, code: 'AFTER_PICKUP_NO_CANCEL').message, contains('không hủy'));
    });
  });

  group('11Food — shop: a Shipper\'s other fee', () {
    testWidgets('Q09 the shop pays: it answers Đồng ý / Từ chối, also after the Shipper took the delivery', (WidgetTester tester) async {
      final _NegotiationShop source = _NegotiationShop(decider: 'SHOP', can: const <String>{'cancel', 'decide_fee'});
      await mount(tester, ShopDeliveryDetailScreen(source: source, deliveryId: 'n-1'));
      expect(key('m07-fee-negotiation'), findsOneWidget);
      expect(containing('Phí hiện tại'), findsWidgets);
      expect(key('m07-wait-customer-fee'), findsNothing);
      await tap(tester, key('m07-counter-reject'));
      expect(source.answers, <bool>[false]);
      await unmount(tester);
      final _NegotiationShop accepting = _NegotiationShop(decider: 'SHOP', can: const <String>{'cancel', 'decide_fee'});
      await mount(tester, ShopDeliveryDetailScreen(source: accepting, deliveryId: 'n-1'));
      await tap(tester, key('m07-counter-accept'));
      expect(accepting.answers, <bool>[true]);
      await unmount(tester);
    });

    testWidgets('Q09 an order the CUSTOMER pays: the shop only waits (the customer decides in 11Food) and has no buttons', (WidgetTester tester) async {
      final _NegotiationShop source = _NegotiationShop(decider: 'CUSTOMER', can: const <String>{'cancel', 'wait_customer_fee'});
      await mount(tester, ShopDeliveryDetailScreen(source: source, deliveryId: 'n-1'));
      expect(key('m07-fee-negotiation'), findsOneWidget);
      expect(key('m07-wait-customer-fee'), findsOneWidget);
      expect(key('m07-counter-accept'), findsNothing);
      expect(key('m07-counter-reject'), findsNothing);
      await unmount(tester);
    });

    testWidgets('Q09 a DIRECT call the customer pays: the shop answers for the customer and the screen says that is how it is recorded', (WidgetTester tester) async {
      final _NegotiationShop source = _NegotiationShop(decider: 'SHOP', payer: 'CUSTOMER', can: const <String>{'cancel', 'decide_fee'});
      await mount(tester, ShopDeliveryDetailScreen(source: source, deliveryId: 'n-1'));
      expect(containing('xác nhận thay khách'), findsOneWidget);
      expect(key('m07-counter-accept'), findsOneWidget);
      await unmount(tester);
    });
  });

  group('wire: the proposal that waits for the payer', () {
    test('the fee and the offer carry it; an older server (no field) still lets an agreed proposal be countered, as before', () {
      final FeeView fee = FeeView.fromJson(<String, Object?>{
        'mode': 'STANDARD',
        'payer': 'CUSTOMER',
        'status': 'FINAL',
        'amount_vnd': 15000,
        'negotiation': <String, Object?>{'state': 'WAITING', 'current_vnd': 15000, 'offered_vnd': 20000, 'decider': 'CUSTOMER', 'by_me': true, 'answer_expires_at': '2026-10-24T10:05:00Z'},
      });
      expect(fee.negotiation?.offeredVnd, 20000);
      expect(fee.negotiation?.currentVnd, 15000);
      expect(fee.negotiation?.deciderText, 'khách');
      expect(fee.negotiation?.byMe, isTrue);
      expect(fee.negotiation?.answerExpiresAt, isNotNull);
      expect(FeeView.fromJson(<String, Object?>{'mode': 'STANDARD', 'payer': 'SHOP', 'status': 'FINAL', 'amount_vnd': 1}).negotiation, isNull);
      final Map<String, Object?> offer = <String, Object?>{
        'delivery_id': 'o',
        'code': 'G-1',
        'shop': <String, Object?>{'name': 'Quán'},
        'destination_known': false,
        'goods_value_vnd': 1000,
        'unpaid_vnd': 0,
        'fee_status': 'FINAL',
        'fee_payer': 'SHOP',
        'search_expires_at': '2026-10-24T10:30:00Z',
        'server_now': '2026-10-24T10:00:00Z',
        'eligible': true,
      };
      expect(OfferView.fromJson(<String, Object?>{...offer, 'fee_counter_allowed': true}).canCounter, isTrue);
      expect(OfferView.fromJson(<String, Object?>{...offer, 'fee_counter_allowed': false}).canCounter, isFalse);
      expect(OfferView.fromJson(offer).canCounter, isFalse);
      expect(
        OfferView.fromJson(<String, Object?>{...offer, 'agreement': <String, Object?>{'state': 'PROPOSED', 'proposed_vnd': 1, 'reason_code': 'URGENT', 'expires_at': '2026-10-24T10:30:00Z'}}).canCounter,
        isTrue,
      );
    });
  });

  group('PR #231: customer courier and COD', () {
    testWidgets('Issue #212: OfferCard has no skip button, shows only the drop-off area, and displays COD and recipient pays', (WidgetTester tester) async {
      final OfferView offer = OfferView(
        deliveryId: 'o-cod',
        code: 'G-COD01',
        shopName: 'Điểm gửi',
        distanceToShopM: 1000,
        dropoffAreaText: 'Khu vực bí mật',
        destinationKnown: true,
        goodsValueVnd: 0,
        unpaidVnd: 0,
        codVnd: 200000,
        recipientPaysVnd: 220000,
        feeVnd: 20000,
        feeStatus: 'FINAL',
        feePayer: 'RECIPIENT',
        expiresAt: DateTime.utc(2026, 10, 30, 10),
        serverNow: DateTime.utc(2026, 10, 30, 9),
        eligible: true,
      );
      await mount(
        tester,
        Scaffold(
          body: OfferCard(
            offer: offer,
            busy: false,
            onAccept: () {},
            onAgree: () {},
            onSkip: () {},
            onCounter: () {},
          ),
        ),
      );
      expect(key('m07-fee-skip'), findsNothing);
      expect(find.text('Bỏ qua'), findsNothing);
      expect(find.text('Giao: Khu vực bí mật'), findsOneWidget);
      expect(find.text('Khu vực giao'), findsNothing);
      expect(find.text('Thu hộ (COD)'), findsOneWidget);
      expect(find.text('200.000đ'), findsOneWidget);
      expect(find.text('Người nhận trả'), findsOneWidget);
      expect(find.text('220.000đ'), findsOneWidget);
      await unmount(tester);
    });

    testWidgets('Issue #212: askFeeProposal dialog renders compact layout, displays subtitle, and returns amount', (WidgetTester tester) async {
      int? proposed;
      await mount(
        tester,
        Builder(
          builder: (BuildContext context) => ElevatedButton(
            key: const Key('open-dialog'),
            onPressed: () async {
              proposed = await askFeeProposal(context, currentFeeVnd: 15000, proposedFeeVnd: 20000, deciderText: 'khách');
            },
            child: const Text('Open'),
          ),
        ),
      );
      await tap(tester, key('open-dialog'));
      expect(find.text('Đề xuất mức phí'), findsOneWidget);
      expect(find.text('Phí hiện tại: 15.000đ · Đang đề xuất: 20.000đ'), findsOneWidget);
      await tester.enterText(key('m07-counter-amount'), '25000');
      await tap(tester, key('m07-counter-send'));
      expect(proposed, 25000);
      await unmount(tester);
    });

    testWidgets('CustomerCallScreen: creates delivery without GPS and calculates recipient total', (WidgetTester tester) async {
      final SampleCustomerDeliverySource source = SampleCustomerDeliverySource();
      await mount(tester, CustomerCallScreen(source: source));
      expect(key('m07-c-pickup-pinned'), findsNothing);
      expect(key('m07-c-dropoff-pinned'), findsNothing);
      await tap(tester, key('m07-c-sender-edit'));
      await tester.enterText(key('m07-c-sender-phone'), '0901234567');
      await tap(tester, find.text('Xong'));
      await tapSharedAddress(tester, 'm07-c-pickup-addr', 'Số 1 Phố Huế');
      await tap(tester, key('m07-c-dropoff-row'));
      await tester.enterText(key('m07-c-recip-name'), 'Người nhận A');
      await tester.enterText(key('m07-c-recip-phone'), '0987654321');
      await tapSharedAddress(tester, 'm07-c-dropoff-addr', 'Số 10 Phố Trúc');
      await tap(tester, find.text('Xong'));
      await tester.enterText(key('m07-c-goods'), 'Hộp quà');
      await tap(tester, find.text('Thu hộ tiền hàng (COD)'));
      await tester.enterText(key('m07-c-cod-amount'), '200000');
      await tap(tester, find.text('Người nhận trả'));
      await tester.enterText(key('m07-c-fee-amount'), '25000');
      await settle(tester);
      expect(find.textContaining('225.000đ (200.000đ COD + 25.000đ ship)'), findsOneWidget);
      await tap(tester, key('m07-c-submit'));
      expect(find.text('Xác nhận gọi shipper?'), findsOneWidget);
      await tap(tester, find.text('Gọi shipper ngay'));
      await settle(tester);
      final List<DeliveryView> active = await source.list(history: false);
      expect(active.first.goods.codVnd, 200000);
      expect(active.first.fee.agreement?.proposedVnd, 25000);
      await unmount(tester);
    });

    testWidgets('call confirm box: SENDER pays and proposes a fee, shows the proposal and the sender total', (WidgetTester tester) async {
      await mount(tester, CustomerCallScreen(source: SampleCustomerDeliverySource()));
      await fillCallForm(tester, payer: 'Người gửi trả', fee: '10000000', cod: '200000');
      await tap(tester, key('m07-c-submit'));
      expect(find.text('Xác nhận gọi shipper?'), findsOneWidget);
      expect(find.text('Bên trả phí: Người gửi'), findsOneWidget);
      expect(find.text('Bạn đề xuất cước ship: 10.000.000đ (tài xế có thể đồng ý hoặc đề xuất mức khác)'), findsOneWidget);
      expect(find.text('Tổng người nhận trả: 200.000đ (Người gửi trả: 10.000.000đ ship)'), findsOneWidget);
      await unmount(tester);
    });

    testWidgets('call confirm box: RECIPIENT pays and proposes a fee, shows the proposal and keeps the recipient total', (WidgetTester tester) async {
      await mount(tester, CustomerCallScreen(source: SampleCustomerDeliverySource()));
      await fillCallForm(tester, payer: 'Người nhận trả', fee: '25000', cod: '200000');
      await tap(tester, key('m07-c-submit'));
      expect(find.text('Bên trả phí: Người nhận'), findsOneWidget);
      expect(find.text('Bạn đề xuất cước ship: 25.000đ (tài xế có thể đồng ý hoặc đề xuất mức khác)'), findsOneWidget);
      expect(find.text('Tổng người nhận trả: 225.000đ (200.000đ COD + 25.000đ ship)'), findsOneWidget);
      await unmount(tester);
    });

    testWidgets('call confirm box: with both pins and no proposed fee it says the fee comes from the price list', (WidgetTester tester) async {
      final AddressBookController book = AddressBookController(api: _StaticCallAddressApi(const <DeliveryAddress>[_pinnedPickup, _pinnedDropoff]));
      addTearDown(book.dispose);
      await book.load();
      await mount(tester, CustomerCallScreen(source: SampleCustomerDeliverySource(), addresses: book));
      await tap(tester, key('m07-c-sender-edit'));
      await tester.enterText(key('m07-c-sender-phone'), '0901234567');
      await tap(tester, find.text('Xong'));
      await tester.ensureVisible(key('m07-c-pickup-addr'));
      await tester.tap(key('m07-c-pickup-addr'));
      await tester.pumpAndSettle();
      await tester.tap(key('pick-saved-call-pickup'));
      await tester.pumpAndSettle();
      await tap(tester, key('m07-c-dropoff-row'));
      await tester.enterText(key('m07-c-recip-name'), 'Người nhận A');
      await tester.enterText(key('m07-c-recip-phone'), '0987654321');
      await tester.ensureVisible(key('m07-c-dropoff-addr'));
      await tester.tap(key('m07-c-dropoff-addr'));
      await tester.pumpAndSettle();
      await tester.tap(key('pick-saved-call-dropoff'));
      await tester.pumpAndSettle();
      await tap(tester, find.text('Xong'));
      await tester.enterText(key('m07-c-goods'), 'Hộp quà');
      await tap(tester, key('m07-c-submit'));
      expect(find.text('Xác nhận gọi shipper?'), findsOneWidget);
      expect(find.text('Cước ship: tính theo bảng giá, hiện sau khi tạo chuyến'), findsOneWidget);
      expect(find.textContaining('thỏa thuận'), findsNothing);
      expect(find.textContaining('Bạn đề xuất cước ship'), findsNothing);
      await unmount(tester);
    });

    testWidgets('CustomerCallScreen: maps goods chips to goodsDescription and note', (WidgetTester tester) async {
      final _RecordingCustomerSource source = _RecordingCustomerSource();
      await mount(tester, CustomerCallScreen(source: source));
      await tap(tester, key('m07-c-sender-edit'));
      await tester.enterText(key('m07-c-sender-phone'), '0901234567');
      await tap(tester, find.text('Xong'));
      await tapSharedAddress(tester, 'm07-c-pickup-addr', 'Số 1 Phố Huế');
      await tap(tester, key('m07-c-dropoff-row'));
      await tester.enterText(key('m07-c-recip-name'), 'Người nhận B');
      await tester.enterText(key('m07-c-recip-phone'), '0987654321');
      await tapSharedAddress(tester, 'm07-c-dropoff-addr', 'Số 10 Phố Trúc');
      await tap(tester, find.text('Xong'));
      await tester.enterText(key('m07-c-fee-amount'), '20000');

      await tap(tester, key('m07-c-chip-Đồ ăn'));
      await tap(tester, key('m07-c-chip-Giao gấp'));
      await tap(tester, key('m07-c-submit'));
      expect(find.text('Hàng hóa: Đồ ăn, Giao gấp'), findsOneWidget);
      await tap(tester, find.text('Gọi shipper ngay'));
      await settle(tester);
      expect(source.lastInput?.goodsDescription, 'Đồ ăn, Giao gấp');
      expect(source.lastInput?.note, 'Đồ ăn, Giao gấp');
      await unmount(tester);

      final _RecordingCustomerSource source2 = _RecordingCustomerSource();
      await mount(tester, CustomerCallScreen(source: source2));
      await tap(tester, key('m07-c-sender-edit'));
      await tester.enterText(key('m07-c-sender-phone'), '0901234567');
      await tap(tester, find.text('Xong'));
      await tapSharedAddress(tester, 'm07-c-pickup-addr', 'Số 1 Phố Huế');
      await tap(tester, key('m07-c-dropoff-row'));
      await tester.enterText(key('m07-c-recip-name'), 'Người nhận B');
      await tester.enterText(key('m07-c-recip-phone'), '0987654321');
      await tapSharedAddress(tester, 'm07-c-dropoff-addr', 'Số 10 Phố Trúc');
      await tap(tester, find.text('Xong'));
      await tester.enterText(key('m07-c-fee-amount'), '20000');
      await tester.enterText(key('m07-c-goods'), 'Cơm gà');
      await tap(tester, key('m07-c-chip-Đồ ăn'));
      await tap(tester, key('m07-c-chip-Dễ vỡ'));
      await tap(tester, key('m07-c-submit'));
      expect(find.text('Hàng hóa: Cơm gà'), findsOneWidget);
      await tap(tester, find.text('Gọi shipper ngay'));
      await settle(tester);
      expect(source2.lastInput?.goodsDescription, 'Cơm gà');
      expect(source2.lastInput?.note, 'Đồ ăn, Dễ vỡ');
      await unmount(tester);
    });

    testWidgets('#514 retrying a pending call from the other tab sends the original payload and key', (WidgetTester tester) async {
      final _LostCallCustomer source = _LostCallCustomer();
      await mount(tester, Scaffold(body: CustomerDeliveryHub(source: source)));
      await tap(tester, key('m07-customer-call-shipper'));
      await tap(tester, key('m07-c-sender-edit'));
      await tester.enterText(key('m07-c-sender-phone'), '0901234567');
      await tap(tester, find.text('Xong'));
      await tapSharedAddress(tester, 'm07-c-pickup-addr', 'Số 1 Phố Huế');
      await tap(tester, key('m07-c-dropoff-row'));
      await tester.enterText(key('m07-c-recip-name'), 'Người nhận');
      await tester.enterText(key('m07-c-recip-phone'), '0987654321');
      await tapSharedAddress(tester, 'm07-c-dropoff-addr', 'Số 10 Phố Trúc');
      await tap(tester, find.text('Xong'));
      await tester.enterText(key('m07-c-goods'), 'Hộp quà');
      await tester.enterText(key('m07-c-fee-amount'), '20000');
      await tap(tester, key('m07-c-submit'));
      await tap(tester, find.text('Gọi shipper ngay'));
      expect(source.keys, hasLength(1));
      expect(source.created, hasLength(1));

      await unmount(tester);
      await mount(tester, CustomerCallTab(source: source));
      expect(find.text('Chưa rõ kết quả gọi shipper'), findsOneWidget);
      await tap(tester, key('m07-c-submit'));
      expect(source.keys, hasLength(2));
      expect(source.keys.last, source.keys.first);
      expect(source.inputs.last, same(source.inputs.first));
      expect(source.created, hasLength(1));
      expect(find.text('Chưa rõ kết quả gọi shipper'), findsNothing);
      await unmount(tester);
    });

    testWidgets('CustomerDeliveryDetailScreen: shows COD, tracking link management, and no map when GPS missing', (WidgetTester tester) async {
      final SampleCustomerDeliverySource source = SampleCustomerDeliverySource();
      await mount(tester, CustomerDeliveryDetailScreen(source: source, deliveryId: 'cd-wait'));
      expect(find.text('Thu hộ (COD)'), findsOneWidget);
      expect(find.text('200.000đ'), findsWidgets);
      expect(find.text('Theo dõi & Chia sẻ công khai'), findsOneWidget);
      await tap(tester, find.text('Tạo liên kết chia sẻ cho người nhận'));
      expect(find.textContaining('https://11ship.app/track/sample-track-cd-wait'), findsOneWidget);
      await tap(tester, find.text('Thu hồi liên kết chia sẻ'));
      expect(find.text('Tạo liên kết chia sẻ cho người nhận'), findsOneWidget);
      await unmount(tester);
    });

    testWidgets('CustomerDeliveryDetailScreen: the send button hands the full tracking link to the share sheet', (WidgetTester tester) async {
      final List<String> sent = <String>[];
      final TrackingLinkSender saved = trackingLinkSender;
      trackingLinkSender = (String text, String subject) async => sent.add(text);
      addTearDown(() => trackingLinkSender = saved);
      final SampleCustomerDeliverySource source = SampleCustomerDeliverySource();
      await mount(tester, CustomerDeliveryDetailScreen(source: source, deliveryId: 'cd-wait'));
      expect(find.byKey(const ValueKey<String>('m07-c-share-link')), findsNothing);
      await tap(tester, find.text('Tạo liên kết chia sẻ cho người nhận'));
      await tap(tester, find.byKey(const ValueKey<String>('m07-c-share-link')));
      expect(sent, hasLength(1));
      expect(sent.single, trackingShareText('https://11ship.app/track/sample-track-cd-wait'));
      expect(sent.single, contains('https://11ship.app/track/sample-track-cd-wait'));
      await unmount(tester);
    });

    testWidgets('CustomerDeliveryDetailScreen: displays shipper card, chat, and live location toggle when GPS present', (WidgetTester tester) async {
      final SampleCustomerDeliverySource source = SampleCustomerDeliverySource();
      await mount(tester, CustomerDeliveryDetailScreen(source: source, deliveryId: 'cd-run'));
      expect(find.text('Shipper phụ trách'), findsOneWidget);
      expect(find.text('Shipper Mẫu'), findsOneWidget);
      expect(find.text('SĐT: 0900000003'), findsOneWidget);
      expect(find.text('Biển số: 11A-000.00'), findsOneWidget);
      await tap(tester, find.text('Tạo liên kết chia sẻ cho người nhận'));
      await tap(tester, find.text('Chia sẻ vị trí shipper trực tiếp'));
      expect(find.text('Thu hồi liên kết chia sẻ'), findsOneWidget);
      await unmount(tester);
    });

    testWidgets('CustomerDeliveryDetailScreen: a refused counter answer reloads what is on screen', (WidgetTester tester) async {
      final _StaleCounterCustomer source = _StaleCounterCustomer();
      await mount(tester, CustomerDeliveryDetailScreen(source: source, deliveryId: 'cd-counter'));
      final int before = source.gets;
      await tap(tester, find.byKey(const Key('customer-counter-accept')));
      await settle(tester);
      expect(source.sentFee, 30000);
      expect(source.gets, greaterThan(before));
      await unmount(tester);
    });

    testWidgets('CustomerDeliveryDetailScreen: the key of an unanswered cancel is not reused for a newer address change request', (WidgetTester tester) async {
      final _ReplacedAddressCustomer source = _ReplacedAddressCustomer();
      await mount(tester, CustomerDeliveryDetailScreen(source: source, deliveryId: 'cd-counter'));
      Future<void> cancelChange() async {
        await tap(tester, find.text('Hủy yêu cầu đổi địa chỉ'));
        await tap(tester, find.text('Hủy yêu cầu'));
        await settle(tester);
      }

      await cancelChange();
      source.requestId = 'req-b';
      await tap(tester, find.byKey(const Key('customer-counter-accept')));
      await settle(tester);
      await cancelChange();

      expect(source.cancelled.map(((String, String) c) => c.$1), <String>['req-a', 'req-b']);
      expect(source.cancelled[0].$2, isNot(source.cancelled[1].$2));
      await unmount(tester);
    });

    testWidgets('CustomerDeliveryDetailScreen: handles counter fee accept', (WidgetTester tester) async {
      final SampleCustomerDeliverySource source = SampleCustomerDeliverySource();
      await mount(tester, CustomerDeliveryDetailScreen(source: source, deliveryId: 'cd-counter'));
      expect(find.text('Shipper đề xuất phí mới'), findsOneWidget);
      expect(find.text('30.000đ'), findsWidgets);
      expect(find.byKey(const Key('customer-counter-accept')), findsOneWidget);
      expect(find.byKey(const Key('customer-counter-reject')), findsOneWidget);
      await tap(tester, find.byKey(const Key('customer-counter-accept')));
      await settle(tester);
      final DeliveryView updated = await source.get('cd-counter');
      expect(updated.fee.status, 'FINAL');
      expect(updated.fee.amountVnd, 30000);
      await unmount(tester);
    });

    testWidgets('CustomerOrdersTab: switches between food orders and direct delivery calls', (WidgetTester tester) async {
      final SampleCustomerDeliverySource source = SampleCustomerDeliverySource();
      final SampleOrderStore store = SampleOrderStore();
      final SampleCustomerOrders customer = SampleCustomerOrders(store);
      final CartController cart = CartController(source: customer);
      final OrderRuntime runtime = OrderRuntime(
        customer: customer,
        shop: SampleShopOrders(store),
        cart: cart,
      );
      await mount(tester, Scaffold(body: CustomerOrdersTab(runtime: runtime, deliveries: source)));
      expect(find.text('Đơn món'), findsOneWidget);
      expect(find.text('Giao hàng'), findsOneWidget);
      await tap(tester, find.text('Giao hàng'));
      expect(key('m07-customer-call-shipper'), findsOneWidget);
      expect(find.text('Đang xử lý'), findsOneWidget);
      expect(find.text('Lịch sử'), findsOneWidget);
      await unmount(tester);
    });
  });

  test('delivery helper builds a valid view', () {
    expect(_delivery('x', DeliveryState.accepted).state, DeliveryState.accepted);
  });
}

class _OrderShop extends SampleShopSource {
  _OrderShop(this._order);

  final DeliveryView _order;

  @override
  Future<DeliveryView> get(String id) async => DeliveryView(
        deliveryId: _order.deliveryId,
        code: _order.code,
        source: 'ORDER',
        state: _order.state,
        version: _order.version,
        pickup: _order.pickup,
        recipient: _order.recipient,
        goods: _order.goods,
        fee: _order.fee,
        search: _order.search,
        assignment: _order.assignment,
        location: _order.location,
        can: _order.can,
      );
}

class _ConflictShop extends SampleShopSource {
  int gets = 0;

  @override
  Future<DeliveryView> get(String id) {
    gets++;
    return super.get(id);
  }

  @override
  Future<DeliveryView> cancel(String id, {required String reason, required int expectedVersion, required String key}) async =>
      throw const M07Failure(M07FailureKind.conflict, code: 'DELIVERY_STATE_CONFLICT');
}

class _StaleCounterCustomer extends SampleCustomerDeliverySource {
  int gets = 0;
  int? sentFee;

  @override
  Future<DeliveryView> get(String id) {
    gets++;
    return super.get(id);
  }

  @override
  Future<DeliveryView> counterAccept(String id, {required int expectedVersion, int? expectedFeeVnd, required String key}) async {
    sentFee = expectedFeeVnd;
    throw const M07Failure(M07FailureKind.conflict, code: 'VERSION_CONFLICT');
  }
}

class _ReplacedAddressCustomer extends _StaleCounterCustomer {
  String requestId = 'req-a';
  final List<(String, String)> cancelled = <(String, String)>[];

  @override
  Future<DeliveryView> get(String id) async {
    final DeliveryView base = await super.get(id);
    return DeliveryView(
      deliveryId: base.deliveryId,
      code: base.code,
      source: base.source,
      state: base.state,
      version: base.version,
      pickup: base.pickup,
      recipient: base.recipient,
      goods: base.goods,
      fee: base.fee,
      search: base.search,
      can: <String>{...base.can, 'cancel_address_change'},
      addressChange: AddressChangeView.fromJson(<String, Object?>{
        'change_request_id': requestId,
        'status': 'PENDING',
        'is_expired': false,
        'time_remaining_seconds': 120,
        'source': 'CUSTOMER',
        'target_actor': 'SHIPPER',
        'original_recipient': <String, Object?>{'name': 'A', 'phone': '0912345678', 'address_text': 'Cũ'},
        'new_recipient': <String, Object?>{'name': 'B', 'phone': '0987654321', 'address_text': 'Mới'},
        'original_fee_vnd': 20000,
        'new_fee_vnd': 20000,
        'created_at': '2026-12-23T00:00:00.000Z',
        'expires_at': '2026-12-23T00:02:00.000Z',
        'version': 1,
      }),
    );
  }

  @override
  Future<DeliveryView> cancelAddressChange(String id, {required int expectedVersion, String? changeRequestId, required String key}) async {
    cancelled.add((changeRequestId!, key));
    throw const M07Failure(M07FailureKind.offline);
  }
}

DeliveryView _held({String ownOutcome = '', DeliveryState state = DeliveryState.accepted, Set<String> can = const <String>{'release', 'pickup', 'propose_fee'}, FeeNegotiation? negotiation, String decider = 'CUSTOMER', int version = 1}) {
  final DeliveryView base = _delivery('h-1', state, can: can, version: version);
  return DeliveryView(
    deliveryId: base.deliveryId,
    code: base.code,
    source: 'ORDER',
    state: state,
    ownOutcome: ownOutcome.isEmpty ? null : ownOutcome,
    version: version,
    pickup: base.pickup,
    recipient: base.recipient,
    goods: base.goods,
    fee: FeeView(mode: 'STANDARD', payer: 'CUSTOMER', status: 'FINAL', amountVnd: 15000, decider: decider, negotiation: negotiation),
    search: base.search,
    can: can,
  );
}

class _TableOfferShipper extends SampleShipperSource {
  final List<int> proposed = <int>[];
  bool _waiting = false;

  OfferView _offer() => OfferView(
        deliveryId: 't-1',
        code: 'G-T1',
        shopName: 'Quán Mẫu',
        destinationKnown: false,
        goodsValueVnd: 100000,
        unpaidVnd: 0,
        feeVnd: 15000,
        feeStatus: 'FINAL',
        feePayer: 'SHOP',
        expiresAt: DateTime.utc(2026, 10, 24, 10, 20),
        serverNow: DateTime.utc(2026, 10, 24, 10),
        eligible: true,
        feeDecider: 'SHOP',
        feeCounterAllowed: !_waiting,
        negotiation: _waiting ? const FeeNegotiation(currentVnd: 15000, offeredVnd: 20000, decider: 'SHOP', byMe: true) : null,
      );

  @override
  Future<List<OfferView>> offers() async => <OfferView>[_offer()];

  @override
  Future<OfferView> feeCounter(String id, {required int amountVnd, required String key}) async {
    proposed.add(amountVnd);
    _waiting = true;
    return _offer();
  }
}

class _HeldShipper extends SampleShipperSource {
  final List<int> proposed = <int>[];
  DeliveryView _view = _held();

  @override
  Future<DeliveryView> get(String id) async => _view;

  @override
  Future<OfferView> feeCounter(String id, {required int amountVnd, required String key}) async {
    proposed.add(amountVnd);
    _view = _held(
      can: const <String>{'release'},
      version: 2,
      negotiation: FeeNegotiation(currentVnd: 15000, offeredVnd: amountVnd, decider: 'CUSTOMER', byMe: true),
    );
    return super.feeCounter('o-1', amountVnd: amountVnd, key: key);
  }
}

class _FixedMine extends SampleShipperSource {
  _FixedMine(this._items);

  final List<DeliveryView> _items;

  @override
  Future<List<DeliveryView>> mine({required bool history}) async => _items;
}

class _NegotiationShop extends SampleShopSource {
  _NegotiationShop({required this.decider, this.payer = 'SHOP', required this.can});

  final String decider;
  final String payer;
  final Set<String> can;
  final List<bool> answers = <bool>[];

  @override
  Future<DeliveryView> get(String id) async {
    final DeliveryView base = _delivery(id, DeliveryState.accepted, can: can, version: 4);
    return DeliveryView(
      deliveryId: base.deliveryId,
      code: base.code,
      source: decider == 'CUSTOMER' ? 'ORDER' : 'DIRECT',
      state: base.state,
      version: base.version,
      pickup: base.pickup,
      recipient: base.recipient,
      goods: base.goods,
      fee: FeeView(
        mode: 'STANDARD',
        payer: payer,
        status: 'FINAL',
        amountVnd: 15000,
        decider: decider,
        negotiation: FeeNegotiation(currentVnd: 15000, offeredVnd: 20000, decider: decider, byMe: false),
      ),
      search: base.search,
      assignment: AssignmentView(assignmentId: 'a', shipperName: 'Shipper Mẫu', acceptedAt: DateTime.utc(2026, 10, 18, 9), destinationConfirmed: true),
      can: can,
    );
  }

  @override
  Future<DeliveryView> answerCounter(String id, {required bool accept, required int expectedVersion, int? expectedFeeVnd, required String key}) async {
    answers.add(accept);
    return get(id);
  }
}

class _LostCallCustomer extends SampleCustomerDeliverySource {
  final List<String> keys = <String>[];
  final List<NewCustomerDeliveryInput> inputs = <NewCustomerDeliveryInput>[];
  final Map<String, DeliveryView> created = <String, DeliveryView>{};

  @override
  Future<DeliveryView> create(NewCustomerDeliveryInput input, {required String key}) async {
    keys.add(key);
    inputs.add(input);
    final DeliveryView result = created[key] ??= await super.create(input, key: key);
    if (keys.length == 1) throw const M07Failure(M07FailureKind.offline);
    return result;
  }
}

class _LostAcceptShipper extends SampleShipperSource {
  _LostAcceptShipper({this.commits = true});

  final bool commits;
  bool offline = false;
  int accepts = 0;

  @override
  Future<DeliveryView> accept(String id, {int? expectedVersion, required String key}) async {
    accepts++;
    if (commits) await super.accept(id, key: key);
    offline = true;
    throw const M07Failure(M07FailureKind.offline);
  }

  @override
  Future<List<DeliveryView>> mine({required bool history}) async {
    if (offline) throw const M07Failure(M07FailureKind.offline);
    return super.mine(history: history);
  }
}

class _RecordingCustomerSource extends SampleCustomerDeliverySource {
  NewCustomerDeliveryInput? lastInput;

  @override
  Future<DeliveryView> create(NewCustomerDeliveryInput input, {required String key}) async {
    lastInput = input;
    return super.create(input, key: key);
  }
}

Future<void> tapSharedAddress(WidgetTester tester, String fieldKey, String text) async {
  await tester.ensureVisible(find.byKey(Key(fieldKey)));
  await tester.tap(find.byKey(Key(fieldKey)));
  await tester.pumpAndSettle();
  await tester.tap(find.byKey(const Key('pick-add-new')));
  await tester.pumpAndSettle();
  await tester.enterText(find.byKey(const Key('location-address-text')), text);
  await tester.tap(find.byKey(const Key('location-save')));
  await tester.pumpAndSettle();
}

Future<void> fillCallForm(WidgetTester tester, {required String payer, required String fee, required String cod}) async {
  await tap(tester, key('m07-c-sender-edit'));
  await tester.enterText(key('m07-c-sender-phone'), '0901234567');
  await tap(tester, find.text('Xong'));
  await tapSharedAddress(tester, 'm07-c-pickup-addr', 'Số 1 Phố Huế');
  await tap(tester, key('m07-c-dropoff-row'));
  await tester.enterText(key('m07-c-recip-name'), 'Người nhận A');
  await tester.enterText(key('m07-c-recip-phone'), '0987654321');
  await tapSharedAddress(tester, 'm07-c-dropoff-addr', 'Số 10 Phố Trúc');
  await tap(tester, find.text('Xong'));
  await tester.enterText(key('m07-c-goods'), 'Hộp quà');
  await tap(tester, find.text('Thu hộ tiền hàng (COD)'));
  await tester.enterText(key('m07-c-cod-amount'), cod);
  await tap(tester, find.text(payer));
  await tester.enterText(key('m07-c-fee-amount'), fee);
  await settle(tester);
}

const DeliveryAddress _pinnedPickup = DeliveryAddress(
  id: 'call-pickup',
  label: AddressLabel.home,
  recipientName: 'Nguyễn An',
  contactPhone: '+84912345678',
  addressText: '12 Phố Huế',
  deliveryNote: null,
  latitude: 22.67,
  longitude: 106.26,
  version: 1,
);

const DeliveryAddress _pinnedDropoff = DeliveryAddress(
  id: 'call-dropoff',
  label: AddressLabel.office,
  recipientName: 'Trần Bình',
  contactPhone: '+84912345679',
  addressText: '30 Phố Trúc',
  deliveryNote: null,
  latitude: 22.68,
  longitude: 106.27,
  version: 1,
);

class _StaticCallAddressApi implements AddressApi {
  const _StaticCallAddressApi(this.rows);
  final List<DeliveryAddress> rows;

  @override
  Future<List<DeliveryAddress>> list() async => rows;
  @override
  Future<DeliveryAddress> create(AddressInput input, {required String key}) => throw UnsupportedError('read only');
  @override
  Future<DeliveryAddress> update(String id, AddressInput input, {required int expectedVersion, required String key}) => throw UnsupportedError('read only');
  @override
  Future<String?> delete(String id, {required String key}) => throw UnsupportedError('read only');
  @override
  Future<void> setDefault(String id, {required String key}) => throw UnsupportedError('read only');
  @override
  Future<void> setDefaultKind(String id, AddressDefaultKind kind, bool enabled, {required String key}) => throw UnsupportedError('read only');
}
