import 'dart:convert';

import 'package:flutter_test/flutter_test.dart';
import 'package:n11_shared/n11_shared.dart';
import 'package:n11_shared/testing.dart';

const AppConfig config = AppConfig(apiBaseUrl: 'https://api.example.test', deviceEnvironment: 'fixture-env');

const CheckoutDraft draft = CheckoutDraft(
  shopId: 'shop-1',
  shopName: 'Quán',
  lines: <DraftLine>[DraftLine(itemId: 'item-1', name: 'Bánh', quantity: 1, priceVnd: 20000)],
  note: null,
  recipientName: 'Lan',
  recipientPhone: '0912345678',
  address: DraftAddress.typed('Số 5'),
  scheduledFor: null,
);

const CheckoutPreview preview = CheckoutPreview(
  ok: true,
  blockers: <String>[],
  lines: <Never>[],
  itemsVnd: 20000,
  feeEstimateVnd: null,
  feeDistanceM: null,
  expectedTotalVnd: null,
);

Future<M07Failure> placeFailure(int status, String code) async {
  final FakeApiTransport api = FakeApiTransport();
  installAccountRoutes(api);
  final SessionController session = createSessionController(ClientApp.food, config, transport: api, bridge: FakeDeviceBridge());
  await session.start();
  await session.login(phone: '0901234567', password: 'Correct-Horse-9');
  api.routes['POST /v1/customers/me/orders'] = (m, p, h, b) async => apiError(status, code);
  try {
    await HttpCustomerOrderSource(session: session).place(draft, preview: preview, clientRef: 'ref-1', key: 'key-1');
  } on M07Failure catch (failure) {
    return failure;
  }
  throw StateError('place did not fail');
}

void main() {
  test('order answers name the offered fee and the address change request that were on screen', () async {
    final FakeApiTransport api = FakeApiTransport();
    installAccountRoutes(api);
    final SessionController session = createSessionController(ClientApp.food, config, transport: api, bridge: FakeDeviceBridge());
    await session.start();
    await session.login(phone: '0901234567', password: 'Correct-Horse-9');
    const List<String> paths = <String>[
      '/v1/customers/me/orders/o1/delivery/fee',
      '/v1/customers/me/orders/o1/address-change-request/cancel',
      '/v1/shop/me/orders/o1/address-change-request/decide',
    ];
    for (final String path in paths) {
      api.routes['POST $path'] = (m, p, h, b) async => apiError(409, 'VERSION_CONFLICT');
    }
    final HttpCustomerOrderSource customer = HttpCustomerOrderSource(session: session);
    await expectLater(customer.decideFee('o1', accept: true, deliveryVersion: 3, expectedFeeVnd: 14000, deliveryId: 'd1', key: 'k1'), throwsA(isA<M07Failure>()));
    await expectLater(customer.cancelAddressChange('o1', expectedVersion: 1, changeRequestId: 'c1', key: 'k2'), throwsA(isA<M07Failure>()));
    await expectLater(HttpShopOrderSource(session: session).decideAddressChange('o1', accept: true, expectedVersion: 1, changeRequestId: 'c1', key: 'k3'), throwsA(isA<M07Failure>()));
    Object? bodyOf(String path) => jsonDecode(api.to('POST', path).single.body);
    expect(bodyOf(paths[0]), <String, Object?>{'decision': 'ACCEPT', 'expected_version': 3, 'expected_fee_vnd': 14000, 'expected_delivery_id': 'd1'});
    expect(bodyOf(paths[1]), <String, Object?>{'expected_version': 1, 'change_request_id': 'c1'});
    expect(bodyOf(paths[2]), <String, Object?>{'accept': true, 'expected_version': 1, 'change_request_id': 'c1'});
  });

  test('open order limit explains that current orders must finish first', () async {
    final M07Failure failure = await placeFailure(429, 'ORDER_OPEN_LIMIT_REACHED');
    expect(failure.kind, M07FailureKind.refused);
    expect(m10FailureText(failure), 'Bạn đang có nhiều đơn chưa hoàn tất. Vui lòng chờ các đơn hiện tại xong rồi đặt thêm.');
  });

  test('order rate limit asks the customer to retry in a few minutes', () async {
    final M07Failure failure = await placeFailure(429, 'ORDER_RATE_LIMITED');
    expect(failure.kind, M07FailureKind.refused);
    expect(m10FailureText(failure), 'Bạn đặt đơn quá nhanh. Vui lòng thử lại sau ít phút.');
  });

  test('other order codes keep their own message', () async {
    final M07Failure failure = await placeFailure(409, 'ORDER_SHOP_NOT_OPEN');
    expect(m10FailureText(failure), 'Quán chưa nhận đơn lúc này. Hãy chọn giờ hẹn hoặc quay lại sau.');
  });

  test('an unknown code still shows the general message', () async {
    final M07Failure failure = await placeFailure(429, 'ORDER_SOMETHING_NEW');
    expect(m10FailureText(failure), 'Máy chủ không chấp nhận thao tác này.');
  });
}
