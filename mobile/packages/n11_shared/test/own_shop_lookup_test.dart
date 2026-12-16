import 'package:flutter_test/flutter_test.dart';
import 'package:n11_shared/n11_shared.dart';
import 'package:n11_shared/testing.dart';

const AppConfig config = AppConfig(apiBaseUrl: 'https://api.example.test', deviceEnvironment: 'fixture-env');

Future<OwnShopLookup> lookup(FakeApiTransport api, ApiResponse Function() profile) async {
  installAccountRoutes(api);
  api.routes['GET /v1/client-auth/me'] = (_, __, ___, ____) async => json(200, <String, Object?>{
        'data': <String, Object?>{...identityJson(active: 'SHOP_OWNER'), 'available_roles': <String>['CUSTOMER', 'SHOP_OWNER']},
      });
  api.routes['GET /v1/onboarding/shop/profile'] = (_, __, ___, ____) async => profile();
  final SessionController session = createSessionController(ClientApp.food, config, transport: api, bridge: FakeDeviceBridge());
  addTearDown(session.dispose);
  await session.start();
  await session.login(phone: '0901234567', password: 'Correct-Horse-9');
  await session.refreshIdentity();
  return OwnShopLookup(session);
}

void main() {
  test('a failed profile read is unknown and never counted as another shop', () async {
    final OwnShopLookup own = await lookup(FakeApiTransport(), () => apiError(503, 'UNAVAILABLE'));
    expect(await own.verdict('shop-1'), OwnShopVerdict.unknown);
    expect(await own.owns('shop-1'), isFalse);
  });

  test('a successful read with another id is another shop', () async {
    final OwnShopLookup own = await lookup(FakeApiTransport(), () => json(200, <String, Object?>{'data': <String, Object?>{'shop_id': 'shop-mine'}}));
    expect(await own.verdict('shop-other'), OwnShopVerdict.other);
  });

  test('a successful read with the same id is the own shop', () async {
    final OwnShopLookup own = await lookup(FakeApiTransport(), () => json(200, <String, Object?>{'data': <String, Object?>{'shop_id': 'shop-mine'}}));
    expect(await own.verdict('shop-mine'), OwnShopVerdict.own);
    expect(await own.owns('shop-mine'), isTrue);
  });

  test('a failed read is retried and not cached', () async {
    bool fail = true;
    final OwnShopLookup own = await lookup(
      FakeApiTransport(),
      () => fail ? apiError(500, 'INTERNAL') : json(200, <String, Object?>{'data': <String, Object?>{'shop_id': 'shop-mine'}}),
    );
    expect(await own.verdict('shop-mine'), OwnShopVerdict.unknown);
    fail = false;
    expect(await own.verdict('shop-mine'), OwnShopVerdict.own);
  });
}
