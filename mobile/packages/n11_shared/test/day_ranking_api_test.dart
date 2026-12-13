import 'package:flutter_test/flutter_test.dart';
import 'package:n11_shared/n11_shared.dart';
import 'package:n11_shared/testing.dart';


final Uri base = Uri.parse('https://api.example.test');

void main() {
  test('rankings asks for the area and the limit, and parses each dish with its count of the day and its shop', () async {
    final FakeApiTransport transport = FakeApiTransport();
    final HttpDiscoveryApi api = HttpDiscoveryApi(transport: transport, base: base);
    transport.routes['GET /v1/discovery/rankings?area_id=a1&limit=5'] = (_, __, ___, ____) async => json(200, <String, Object?>{
          'data': <String, Object?>{
            'enabled': true,
            'dishes': <Object?>[
              <String, Object?>{
                'item_id': 'd2',
                'name': 'Bạch tuộc nướng',
                'price_vnd': 90000,
                'image_id': null,
                'sold_today': 7,
                'shop': <String, Object?>{
                  'shop_id': 's1',
                  'name': 'Ốc 11',
                  'address_text': '12 Phố Kim Đồng',
                  'pickup_lat': 22.66,
                  'pickup_lng': 106.25,
                  'rating': <String, Object?>{'count': 0, 'average': null},
                  'availability': <String, Object?>{'online': true, 'reason': 'ONLINE'},
                },
              },
            ],
            'next_refresh_ms': 60000,
          },
        });
    final DayRanking ranking = await api.rankings(areaId: 'a1');
    expect(ranking.enabled, isTrue);
    final List<DishHit> dishes = ranking.dishes;
    expect(dishes, hasLength(1));
    expect(dishes.single.itemId, 'd2');
    expect(dishes.single.soldToday, 7);
    expect(dishes.single.priceVnd, 90000);
    expect(dishes.single.imageUrl, isNull);
    expect(dishes.single.shop.shopId, 's1');
    expect(dishes.single.shop.open, isTrue);
  });

  test('an empty day is an empty list, not an error', () async {
    final FakeApiTransport transport = FakeApiTransport();
    final HttpDiscoveryApi api = HttpDiscoveryApi(transport: transport, base: base);
    transport.routes['GET /v1/discovery/rankings?area_id=a1&limit=30'] = (_, __, ___, ____) async => json(200, <String, Object?>{
          'data': <String, Object?>{'dishes': <Object?>[], 'next_refresh_ms': null},
        });
    expect((await api.rankings(areaId: 'a1', limit: 30)).dishes, isEmpty);
  });

  test('the ranking is enabled only when the server says so', () async {
    for (final Object? enabled in <Object?>[null, false, 'true', 1]) {
      final FakeApiTransport transport = FakeApiTransport();
      final HttpDiscoveryApi api = HttpDiscoveryApi(transport: transport, base: base);
      transport.routes['GET /v1/discovery/rankings?area_id=a1&limit=1'] = (_, __, ___, ____) async => json(200, <String, Object?>{
            'data': <String, Object?>{if (enabled != null) 'enabled': enabled, 'dishes': <Object?>[]},
          });
      expect((await api.rankings(areaId: 'a1', limit: 1)).enabled, isFalse, reason: '$enabled');
    }
  });
}
