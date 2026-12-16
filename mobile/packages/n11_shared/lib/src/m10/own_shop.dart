import '../account/api_client.dart';
import '../account/session_controller.dart';

const String kOwnShopText = 'Đây là quán của bạn nên không đặt món được. Bạn vẫn đặt được món ở quán khác.';

enum OwnShopVerdict { own, other, unknown }

class OwnShopLookup {
  OwnShopLookup(this.session);

  final SessionController session;
  String? _userId;
  String? _shopId;

  Future<bool> owns(String shopId) async => await verdict(shopId) == OwnShopVerdict.own;

  Future<OwnShopVerdict> verdict(String shopId) async {
    final String? userId = session.identity?.userId;
    if (session.status != SessionStatus.signedIn || userId == null || session.identity?.availableRoles.contains('SHOP_OWNER') != true) {
      return OwnShopVerdict.other;
    }
    if (_userId != userId) {
      try {
        final ApiResponse response = await session.protectedCall('GET', '/v1/onboarding/shop/profile');
        final Object? data = response.status == 200 ? response.data : null;
        final Object? id = data is Map<String, Object?> ? data['shop_id'] : null;
        if (id is! String) {
          return OwnShopVerdict.unknown;
        }
        _userId = userId;
        _shopId = id;
      } on Exception {
        return OwnShopVerdict.unknown;
      }
    }
    return _shopId == shopId ? OwnShopVerdict.own : OwnShopVerdict.other;
  }
}
