import 'dart:convert';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:n11_shared/n11_shared.dart';
import 'package:n11_shared/src/address_change/address_change_models.dart' show AddressFeePreview;
import 'package:n11_shared/testing.dart';

import 'm07_views_test.dart' show mount, tap, unmount;

const AppConfig config = AppConfig(apiBaseUrl: 'https://api.example.test', deviceEnvironment: 'fixture-env');

Map<String, Object?> deliveryJson({String id = 'd1', String state = 'waiting_driver', int version = 1}) => <String, Object?>{
      'delivery_id': id,
      'code': 'G-1',
      'source': 'DIRECT',
      'state': state,
      'version': version,
      'pickup': <String, Object?>{'shop_name': 'Quán', 'lat': 22.6, 'lng': 106.2},
      'recipient': <String, Object?>{'name': 'A', 'phone': '0900000000', 'address_text': 'x', 'lat': null, 'lng': null},
      'goods': <String, Object?>{'description': 'g', 'value_vnd': 1000, 'paid_vnd': 0},
      'fee': <String, Object?>{'mode': 'PICKUP_AGREEMENT', 'payer': 'CUSTOMER', 'amount_vnd': null, 'status': 'UNKNOWN', 'distance_m': null, 'agreement': null},
      'search': <String, Object?>{'started_at': '2026-10-18T09:00:00Z', 'expires_at': '2026-10-18T09:30:00Z', 'server_now': '2026-10-18T09:01:00Z', 'stopped_at': null},
      'can': <String, Object?>{'cancel': true},
    };

Future<({SessionController session, FakeApiTransport api})> signedIn() async {
  final FakeApiTransport api = FakeApiTransport();
  installAccountRoutes(api);
  final SessionController session = createSessionController(ClientApp.food, config, transport: api, bridge: FakeDeviceBridge());
  await session.start();
  await session.login(phone: '0901234567', password: 'Correct-Horse-9');
  return (session: session, api: api);
}

const NewDeliveryInput input = NewDeliveryInput(
  recipientName: 'Lan',
  recipientPhone: '0912345678',
  addressText: 'Số 5',
  goodsDescription: 'Bánh',
  goodsValueVnd: 120000,
  paidVnd: 20000,
  feePayer: 'CUSTOMER',
);

void main() {
  testWidgets('the customer delivery screen reloads by itself every 10 seconds and shows what the shipper did meanwhile', (tester) async {
    final t = await signedIn();
    final source = HttpCustomerDeliverySource(session: t.session);
    const path = '/v1/customers/me/deliveries';
    int reads = 0;
    String state = 'waiting_driver';
    t.api.routes['GET $path/d1'] = (m, p, h, b) async {
      reads++;
      return json(200, {'data': {...deliveryJson(), 'source': 'CUSTOMER', 'assignment': null, 'state': state}});
    };
    t.api.routes['GET $path/d1/tracking-link'] = (m, p, h, b) async => json(200, {'data': {'has_active_link': false, 'share_location': false}});
    await mount(tester, CustomerDeliveryDetailScreen(source: source, deliveryId: 'd1'));
    final int first = reads;
    expect(first, greaterThan(0));
    state = 'cancelled_by_merchant';
    await tester.pump(const Duration(seconds: 11));
    await tester.pump(const Duration(milliseconds: 100));
    expect(reads, greaterThan(first));
    await unmount(tester);
  });

  testWidgets('customer can open and answer a fee proposal before assignment and keep a tracking link after toggling GPS', (tester) async {
    final t = await signedIn();
    final source = HttpCustomerDeliverySource(session: t.session);
    const path = '/v1/customers/me/deliveries';
    final row = <String, Object?>{
      ...deliveryJson(), 'source': 'CUSTOMER', 'assignment': null, 'shipper': {'name': 'Minh'},
      'recipient': {'name': 'Lan', 'lat': 22.62, 'lng': 106.22},
      'fee': {'mode': 'STANDARD', 'payer': 'RECIPIENT', 'amount_vnd': 15000, 'status': 'AWAITING_CUSTOMER',
        'negotiation': {'state': 'WAITING', 'current_vnd': 15000, 'offered_vnd': 18000, 'decider': 'CUSTOMER',
          'answer_expires_at': '2026-10-18T09:30:00Z', 'by_me': false}},
      'cod_vnd': 50000, 'recipient_pays_vnd': 65000, 'can': {'decide_fee': true},
    };
    t.api.routes['GET $path?scope=active'] = (m, p, h, b) async => json(200, {'data': {'deliveries': [row]}});
    t.api.routes['GET $path/d1'] = (m, p, h, b) async => json(200, {'data': row});
    for (final d in [(await source.list(history: false)).single, await source.get('d1')]) {
      expect(d.assignment, isNull);
      expect(d.feeProposerName, 'Minh');
      expect(d.allows('decide_fee'), isTrue);
      expect(d.goods.codVnd, 50000);
      expect(d.goods.recipientPaysVnd, 65000);
    }
    t.api.routes['GET $path/d1/tracking-link'] = (m, p, h, b) async => json(200, {'data': {'has_active_link': true, 'share_location': false}});
    t.api.routes['POST $path/d1/tracking-link/toggle-location'] = (m, p, h, b) async => json(200, {'data': {'has_active_link': true, 'share_location': true}});
    await mount(tester, CustomerDeliveryDetailScreen(source: source, deliveryId: 'd1'));
    expect(find.text('Minh'), findsOneWidget);
    expect(find.text('18.000đ'), findsOneWidget);
    expect(find.byKey(const Key('customer-counter-accept')), findsOneWidget);
    expect(find.byKey(const Key('customer-counter-reject')), findsOneWidget);
    expect(find.text('Shipper phụ trách'), findsNothing);
    await tap(tester, find.text('Chia sẻ vị trí shipper trực tiếp'));
    expect(t.api.to('POST', '$path/d1/tracking-link/toggle-location'), hasLength(1));
    expect(find.text('Thu hồi liên kết chia sẻ'), findsOneWidget);
    await unmount(tester);

    row['assignment'] = {'assignment_id': null, 'shipper': row['shipper']};
    expect((await source.get('d1')).assignment, isNull);
  });

  test('shop: list asks the right scope and query, and parses the deliveries', () async {
    final t = await signedIn();
    t.api.routes['GET /v1/shop/me/deliveries?scope=history&q=G-1'] = (String m, String p, Map<String, String> h, String b) async =>
        json(200, <String, Object?>{'data': <String, Object?>{'deliveries': <Object?>[deliveryJson(state: 'completed')]}});
    final List<DeliveryView> list = await HttpShopDeliverySource(session: t.session).list(history: true, query: ' G-1 ');
    expect(list.single.state, DeliveryState.completed);
    expect(list.single.fee.amountVnd, isNull);
  });

  test('shop: create sends the contract body with the key, no coordinates when not pinned', () async {
    final t = await signedIn();
    t.api.routes['POST /v1/shop/me/deliveries'] = (String m, String p, Map<String, String> h, String b) async => json(201, <String, Object?>{'data': <String, Object?>{'delivery': deliveryJson()}});
    final DeliveryView made = await HttpShopDeliverySource(session: t.session).create(input, key: '11111111-1111-4111-8111-111111111111');
    expect(made.code, 'G-1');
    final RecordedRequest sent = t.api.to('POST', '/v1/shop/me/deliveries').single;
    expect(sent.headers['idempotency-key'], '11111111-1111-4111-8111-111111111111');
    final Map<String, Object?> body = jsonDecode(sent.body) as Map<String, Object?>;
    expect(body['recipient_name'], 'Lan');
    expect(body['goods_value_vnd'], 120000);
    expect(body['paid_vnd'], 20000);
    expect(body.containsKey('dropoff_lat'), isFalse);
    expect(body.containsKey('agreed_fee'), isFalse);
  });

  test('shop: an agreed fee is sent as the M06 proposal', () async {
    const NewDeliveryInput agreed = NewDeliveryInput(
        recipientName: 'Lan', recipientPhone: '0912345678', addressText: 'x', goodsDescription: 'g', goodsValueVnd: 1, paidVnd: 0, feePayer: 'SHOP', agreedReasonCode: 'BULKY', agreedReasonNote: 'To', agreedAmountVnd: 30000);
    expect(agreed.toJson()['agreed_fee'], <String, Object?>{'reason_code': 'BULKY', 'reason_note': 'To', 'amount_vnd': 30000});
  });

  test('shop: a fee band is an estimate sent only for an address with no map point and never with an agreed fee', () async {
    const NewDeliveryInput banded = NewDeliveryInput(recipientName: 'Lan', recipientPhone: '0912345678', addressText: 'x', goodsDescription: 'g', goodsValueVnd: 1, paidVnd: 0, feePayer: 'SHOP', feeBand: 1);
    expect(banded.toJson()['fee_band'], 1);
    const NewDeliveryInput pinned = NewDeliveryInput(recipientName: 'Lan', recipientPhone: '0912345678', addressText: 'x', lat: 22.6, lng: 106.2, goodsDescription: 'g', goodsValueVnd: 1, paidVnd: 0, feePayer: 'SHOP', feeBand: 1);
    expect(pinned.toJson().containsKey('fee_band'), isFalse);
    const NewDeliveryInput agreed = NewDeliveryInput(recipientName: 'Lan', recipientPhone: '0912345678', addressText: 'x', goodsDescription: 'g', goodsValueVnd: 1, paidVnd: 0, feePayer: 'SHOP', feeBand: 1, agreedAmountVnd: 5000, agreedReasonCode: 'URGENT');
    expect(agreed.toJson().containsKey('fee_band'), isFalse);
  });

  test('a lost answer is offline (outcome unknown) and the retry carries the same key', () async {
    final t = await signedIn();
    t.api.routes['POST /v1/shop/me/deliveries'] = (String m, String p, Map<String, String> h, String b) async => json(201, <String, Object?>{'data': <String, Object?>{'delivery': deliveryJson()}});
    final HttpShopDeliverySource source = HttpShopDeliverySource(session: t.session);
    t.api.failNext = const AuthFailure(AuthFailureKind.unknownOutcome);
    await expectLater(source.create(input, key: '22222222-2222-4222-8222-222222222222'), throwsA(isA<M07Failure>().having((M07Failure f) => f.kind, 'kind', M07FailureKind.offline)));
    await source.create(input, key: '22222222-2222-4222-8222-222222222222');
    final List<RecordedRequest> posts = t.api.to('POST', '/v1/shop/me/deliveries');
    expect(posts.length, 2);
    expect(posts[0].headers['idempotency-key'], posts[1].headers['idempotency-key']);
  });

  test('refusals map to closed failures: conflict, not ready, refused, server', () async {
    final t = await signedIn();
    final HttpShopDeliverySource source = HttpShopDeliverySource(session: t.session);
    Future<M07Failure> fail(int status, String code) async {
      t.api.routes['POST /v1/shop/me/deliveries/d1/cancel'] = (String m, String p, Map<String, String> h, String b) async => apiError(status, code);
      try {
        await source.cancel('d1', reason: 'x', expectedVersion: 1, key: '33333333-3333-4333-8333-333333333333');
      } on M07Failure catch (failure) {
        return failure;
      }
      throw StateError('no failure');
    }

    expect((await fail(409, 'DELIVERY_STATE_CONFLICT')).kind, M07FailureKind.conflict);
    expect((await fail(409, 'VERSION_CONFLICT')).kind, M07FailureKind.conflict);
    expect((await fail(409, 'AFTER_PICKUP_NO_CANCEL')).kind, M07FailureKind.refused);
    expect((await fail(409, 'AFTER_PICKUP_NO_CANCEL')).message, contains('không hủy'));
    expect((await fail(403, 'SHIPPER_FAIL_NOT_ALLOWED')).message, contains('gọi quán'));
    expect((await fail(400, 'FEE_REQUIRED')).message, contains('mức phí'));
    expect((await fail(503, 'ORDER_MODULE_NOT_READY')).kind, M07FailureKind.notReady);
    expect((await fail(500, 'INTERNAL')).kind, M07FailureKind.refused);
  });

  test('#514 a call keeps its key through uncertain HTTP replies until a definitive refusal', () async {
    final t = await signedIn();
    final HttpCustomerDeliverySource source = HttpCustomerDeliverySource(session: t.session);
    const String path = '/v1/customers/me/deliveries';
    const NewCustomerDeliveryInput call = NewCustomerDeliveryInput(
      senderPhone: '0901234567',
      pickupAddressText: 'Số 1',
      recipientName: 'Lan',
      recipientPhone: '0912345678',
      dropoffAddressText: 'Số 5',
      goodsDescription: 'Bánh',
    );
    ApiResponse response = apiError(409, 'IDEMPOTENCY_BUSY');
    t.api.routes['POST $path'] = (String m, String p, Map<String, String> h, String b) async => response;

    await expectLater(source.callAttempt.send(input: call), throwsA(isA<M07Failure>()));
    expect(source.callAttempt.hasPending, isTrue);
    response = apiError(504, 'TRANSACTION_OUTCOME_UNKNOWN');
    await expectLater(source.callAttempt.send(), throwsA(isA<M07Failure>()));
    expect(source.callAttempt.hasPending, isTrue);
    response = json(201, <String, Object?>{'data': null});
    await expectLater(source.callAttempt.send(), throwsA(isA<M07Failure>()));
    expect(source.callAttempt.hasPending, isTrue);
    response = apiError(422, 'FEE_REQUIRED');
    await expectLater(source.callAttempt.send(), throwsA(isA<M07Failure>()));
    expect(source.callAttempt.hasPending, isFalse);
    response = json(201, <String, Object?>{'data': deliveryJson()});
    expect((await source.callAttempt.send(input: call))?.deliveryId, 'd1');
    expect(source.callAttempt.hasPending, isFalse);

    final List<RecordedRequest> posts = t.api.to('POST', path);
    expect(posts.take(4).map((RecordedRequest post) => post.headers['idempotency-key']).toSet(), hasLength(1));
    expect(posts.map((RecordedRequest post) => post.body).toSet(), hasLength(1));
    expect(posts.last.headers['idempotency-key'], isNot(posts.first.headers['idempotency-key']));
  });

  test('a body that is not the contract is a server failure, never a half-filled delivery', () async {
    final t = await signedIn();
    t.api.routes['GET /v1/shop/me/deliveries/d1'] = (String m, String p, Map<String, String> h, String b) async => json(200, <String, Object?>{'data': <String, Object?>{'delivery_id': 'd1'}});
    await expectLater(HttpShopDeliverySource(session: t.session).get('d1'), throwsA(isA<M07Failure>().having((M07Failure f) => f.kind, 'kind', M07FailureKind.server)));
  });

  test('shipper: the commands use the contract paths and bodies', () async {
    final t = await signedIn();
    final HttpShipperDeliverySource source = HttpShipperDeliverySource(session: t.session);
    for (final String tail in <String>['accept', 'release', 'destination', 'pickup', 'complete']) {
      t.api.routes['POST /v1/driver/deliveries/d1/$tail'] = (String m, String p, Map<String, String> h, String b) async => json(200, <String, Object?>{'data': <String, Object?>{'delivery': deliveryJson(state: 'accepted')}});
    }
    const String k = '44444444-4444-4444-8444-444444444444';
    await source.accept('d1', key: k);
    await source.release('d1', reason: 'xe hỏng', expectedVersion: 2, key: k);
    await source.confirmFee('d1', feeVnd: 20000, expectedVersion: 2, key: k);
    await source.pickup('d1', expectedVersion: 3, key: k);
    await source.complete('d1', expectedVersion: 4, key: k);
    Map<String, Object?> bodyOf(String tail) => jsonDecode(t.api.to('POST', '/v1/driver/deliveries/d1/$tail').single.body) as Map<String, Object?>;
    expect(bodyOf('release'), <String, Object?>{'reason': 'xe hỏng', 'expected_version': 2});
    expect(bodyOf('destination'), <String, Object?>{'fee_vnd': 20000, 'expected_version': 2});
    expect(bodyOf('pickup'), <String, Object?>{'expected_version': 3});
    expect(t.api.to('POST', '/v1/driver/deliveries/d1/fail'), isEmpty);
  });

  test('every answer names what was on screen: the offered fee, the offer version and the address change request', () async {
    final t = await signedIn();
    final List<String> paths = <String>[
      '/v1/driver/deliveries/d1/accept',
      '/v1/driver/deliveries/d1/address-change-request/decide',
      '/v1/customers/me/deliveries/d1/fee/counter-accept',
      '/v1/customers/me/deliveries/d1/address-change-request/cancel',
      '/v1/shop/me/deliveries/d1/fee/counter-reject',
      '/v1/shop/me/deliveries/d1/fee/customer-confirm',
    ];
    for (final String path in paths) {
      t.api.routes['POST $path'] = (String m, String p, Map<String, String> h, String b) async => json(200, <String, Object?>{'data': <String, Object?>{'delivery': deliveryJson(state: 'accepted')}});
    }
    const String k = '44444444-4444-4444-8444-444444444444';
    final HttpShipperDeliverySource shipper = HttpShipperDeliverySource(session: t.session);
    final HttpCustomerDeliverySource customer = HttpCustomerDeliverySource(session: t.session);
    await shipper.accept('d1', expectedVersion: 7, key: k);
    await shipper.decideAddressChange('d1', accept: true, expectedVersion: 1, changeRequestId: 'c1', key: k);
    await customer.counterAccept('d1', expectedVersion: 3, expectedFeeVnd: 28000, key: k);
    await customer.cancelAddressChange('d1', expectedVersion: 1, changeRequestId: 'c1', key: k);
    await HttpShopDeliverySource(session: t.session).answerCounter('d1', accept: false, expectedVersion: 3, expectedFeeVnd: 17000, key: k);
    await HttpShopDeliverySource(session: t.session).confirmCustomerFee('d1', expectedVersion: 3, expectedFeeVnd: 25000, key: k);
    Map<String, Object?> bodyOf(String path) => jsonDecode(t.api.to('POST', path).single.body) as Map<String, Object?>;
    expect(bodyOf(paths[5]), <String, Object?>{'expected_version': 3, 'expected_fee_vnd': 25000});
    expect(bodyOf(paths[0]), <String, Object?>{'expected_version': 7});
    expect(bodyOf(paths[1]), <String, Object?>{'accept': true, 'expected_version': 1, 'change_request_id': 'c1'});
    expect(bodyOf(paths[2]), <String, Object?>{'expected_version': 3, 'expected_fee_vnd': 28000});
    expect(bodyOf(paths[3]), <String, Object?>{'expected_version': 1, 'change_request_id': 'c1'});
    expect(bodyOf(paths[4]), <String, Object?>{'expected_version': 3, 'expected_fee_vnd': 17000});
  });

  test('customer: the address change preview and the request carry the fee the customer saw', () async {
    final t = await signedIn();
    t.api.routes['POST /v1/customers/me/deliveries/d1/address-change-request/preview'] = (String m, String p, Map<String, String> h, String b) async => json(200, <String, Object?>{'data': <String, Object?>{'original_fee_vnd': 25000, 'new_fee_vnd': 35000, 'fee_difference_vnd': 10000, 'fee_recalculated': true}});
    t.api.routes['POST /v1/customers/me/deliveries/d1/address-change-request'] = (String m, String p, Map<String, String> h, String b) async => json(200, <String, Object?>{'data': <String, Object?>{'delivery': deliveryJson(state: 'accepted')}});
    final HttpCustomerDeliverySource customer = HttpCustomerDeliverySource(session: t.session);
    final AddressFeePreview? preview = await customer.previewAddressChange('d1', recipientName: 'A', recipientPhone: '0911111111', addressText: 'B', lat: 21.0, lng: 105.8, expectedVersion: 2);
    expect(preview?.newFeeVnd, 35000);
    expect(preview?.changesFee, isTrue);
    await customer.requestAddressChange('d1', recipientName: 'A', recipientPhone: '0911111111', addressText: 'B', lat: 21.0, lng: 105.8, seenFeeVnd: 35000, expectedVersion: 2, key: '44444444-4444-4444-8444-444444444444');
    await customer.requestAddressChange('d1', recipientName: 'A', recipientPhone: '0911111111', addressText: 'B', expectedVersion: 2, key: '55555555-5555-4555-8555-555555555555');
    Map<String, Object?> bodyAt(String path, int n) => jsonDecode(t.api.to('POST', path)[n].body) as Map<String, Object?>;
    expect(bodyAt('/v1/customers/me/deliveries/d1/address-change-request/preview', 0), <String, Object?>{'recipient_name': 'A', 'recipient_phone': '0911111111', 'dropoff_address_text': 'B', 'dropoff_lat': 21.0, 'dropoff_lng': 105.8, 'expected_version': 2});
    expect(bodyAt('/v1/customers/me/deliveries/d1/address-change-request', 0)['seen_fee_vnd'], 35000);
    expect(bodyAt('/v1/customers/me/deliveries/d1/address-change-request', 1).containsKey('seen_fee_vnd'), isFalse);
  });

  test('the offered fee on screen is the amount the server compares, in every state that asks for an answer', () {
    Map<String, Object?> fee(Map<String, Object?> extra) => <String, Object?>{'mode': 'AGREED', 'payer': 'CUSTOMER', 'status': 'PENDING', ...extra};
    Map<String, Object?> agreement(String state, {int? counter, int? pending}) => <String, Object?>{
          'state': state,
          'proposed_vnd': 14000,
          'counter_vnd': counter,
          if (pending != null) 'pending_vnd': pending,
          'reason_code': 'URGENT',
          'expires_at': '2026-10-18T09:30:00Z',
        };
    int? shown(Map<String, Object?> extra) => FeeView.fromJson(fee(extra)).shownOfferVnd;
    expect(shown(<String, Object?>{'agreement': agreement('COUNTERED', counter: 17000)}), 17000);
    expect(shown(<String, Object?>{'agreement': agreement('AWAITING_CUSTOMER', pending: 16000)}), 16000);
    expect(shown(<String, Object?>{'agreement': agreement('ACCEPTED'), 'negotiation': <String, Object?>{'current_vnd': 14000, 'offered_vnd': 19000, 'decider': 'CUSTOMER', 'by_me': false}}), 19000);
    expect(shown(<String, Object?>{'agreement': agreement('PROPOSED')}), isNull);
  });

  test('shipper: an offer parses with no field for a phone, a street address or a drop-off position', () async {
    final t = await signedIn();
    t.api.routes['GET /v1/driver/deliveries/offers'] = (String m, String p, Map<String, String> h, String b) async => json(200, <String, Object?>{
          'data': <String, Object?>{
            'offers': <Object?>[
              <String, Object?>{
                'delivery_id': 'o1',
                'code': 'G-9',
                'shop': <String, Object?>{'name': 'Quán', 'area_text': 'Phường A'},
                'distance_to_shop_m': 1500,
                'dropoff_area_text': null,
                'destination_known': false,
                'goods_value_vnd': 50000,
                'unpaid_vnd': 0,
                'fee_vnd': null,
                'fee_status': 'UNKNOWN',
                'fee_payer': 'SHOP',
                'search_expires_at': '2026-10-18T09:30:00Z',
                'server_now': '2026-10-18T09:10:00Z',
                'eligible': false,
                'reasons': <String>['OUT_OF_SEARCH_RADIUS'],
                'agreement': null,
              },
            ],
          },
        });
    final List<OfferView> offers = await HttpShipperDeliverySource(session: t.session).offers();
    expect(offers.single.feeVnd, isNull);
    expect(offers.single.remaining, const Duration(minutes: 20));
    expect(offers.single.reasons, <String>['OUT_OF_SEARCH_RADIUS']);
  });
}
