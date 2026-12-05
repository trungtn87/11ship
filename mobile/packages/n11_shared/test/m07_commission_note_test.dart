import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:n11_shared/n11_shared.dart';

// Contract (additive): forShipper may send commission_vnd = the commission this Shipper's assignment locked. Missing = null (older server).
// On a completed delivery: 0 says the trip was free of commission; >0 or null keeps the old sentence.

const String _freeText = 'Chuyến này miễn hoa hồng';
const String _oldText = 'Hoa hồng đã được thu theo quy định ví';

DeliveryView _completed({int? commissionVnd}) => DeliveryView(
      deliveryId: 'r-commission',
      code: 'G-COMM01',
      source: 'SHOP',
      state: DeliveryState.completed,
      version: 3,
      pickup: const PickupView(shopName: 'Quán Mẫu', phone: '0900000001', addressText: 'Số 1 Phố Mẫu', lat: 22.66, lng: 106.25),
      recipient: const RecipientView(name: 'Người nhận Mẫu', phone: '0900000002', addressText: 'Số 9 Phố Mẫu', lat: 22.67, lng: 106.26),
      goods: const GoodsView(description: 'Hộp bánh', valueVnd: 150000, paidVnd: 0),
      fee: const FeeView(mode: 'STANDARD', payer: 'CUSTOMER', status: 'AGREED', amountVnd: 15000),
      search: SearchView(startedAt: DateTime.utc(2026, 12, 3, 1), expiresAt: DateTime.utc(2026, 12, 3, 1, 30), serverNow: DateTime.utc(2026, 12, 3, 2)),
      result: ResultView(outcome: 'completed', at: DateTime.utc(2026, 12, 3, 2)),
      commissionVnd: commissionVnd,
    );

class _Holding extends SampleShipperSource {
  _Holding(this._view);

  final DeliveryView _view;

  @override
  Future<DeliveryView> get(String id) async => _view;
}

Future<void> _mount(WidgetTester tester, DeliveryView view) async {
  tester.view.physicalSize = const Size(1080, 2400);
  tester.view.devicePixelRatio = 3;
  addTearDown(tester.view.reset);
  await tester.pumpWidget(MaterialApp(
    theme: buildN11Theme(),
    home: ShipperDeliveryDetailScreen(source: _Holding(view), deliveryId: view.deliveryId),
  ));
  for (int i = 0; i < 6; i++) {
    await tester.pump(const Duration(milliseconds: 30));
  }
}

void main() {
  group('DeliveryView.commissionVnd', () {
    Map<String, Object?> json(Map<String, Object?> extra) => <String, Object?>{
          'delivery_id': 'r-json',
          'display_code': 'G-JSON01',
          'source': 'SHOP',
          'state': 'completed',
          'version': 1,
          'pickup': <String, Object?>{'shop_name': 'Quán', 'address_text': 'A'},
          'recipient': <String, Object?>{'name': 'B', 'address_text': 'B'},
          'goods': <String, Object?>{'description': 'x', 'value_vnd': 1, 'paid_vnd': 0},
          'fee': <String, Object?>{'mode': 'STANDARD', 'payer': 'CUSTOMER', 'status': 'AGREED'},
          'search': <String, Object?>{'started_at': '2026-12-03T01:00:00Z', 'expires_at': '2026-12-03T01:30:00Z', 'server_now': '2026-12-03T02:00:00Z'},
          ...extra,
        };

    test('reads 0 as a free-commission trip', () {
      expect(DeliveryView.fromJson(json(<String, Object?>{'commission_vnd': 0})).commissionVnd, 0);
    });

    test('reads a positive commission', () {
      expect(DeliveryView.fromJson(json(<String, Object?>{'commission_vnd': 4500})).commissionVnd, 4500);
    });

    test('a missing key is null, not an error (older server)', () {
      expect(DeliveryView.fromJson(json(<String, Object?>{})).commissionVnd, isNull);
    });

    test('copyWith keeps the commission', () {
      expect(_completed(commissionVnd: 0).copyWith(version: 4).commissionVnd, 0);
    });
  });

  group('completed delivery commission note', () {
    testWidgets('commission 0 shows the free-trip sentence', (WidgetTester tester) async {
      await _mount(tester, _completed(commissionVnd: 0));
      expect(find.textContaining(_freeText), findsOneWidget);
      expect(find.textContaining(_oldText), findsNothing);
      expect(tester.takeException(), isNull);
    });

    testWidgets('commission above 0 keeps the old sentence', (WidgetTester tester) async {
      await _mount(tester, _completed(commissionVnd: 4500));
      expect(find.textContaining(_oldText), findsOneWidget);
      expect(find.textContaining(_freeText), findsNothing);
      expect(tester.takeException(), isNull);
    });

    testWidgets('a missing commission (null) keeps the old sentence', (WidgetTester tester) async {
      await _mount(tester, _completed());
      expect(find.textContaining(_oldText), findsOneWidget);
      expect(find.textContaining(_freeText), findsNothing);
      expect(tester.takeException(), isNull);
    });
  });
}
