import 'dart:typed_data';

import '../m02/menu_models.dart';
import '../m07/m07_source.dart';
import 'm11_models.dart';

abstract class M11Source {
  const M11Source();

  Future<CustomerOrderReviewState> customerOrder(String orderId);
  Future<void> customerRateShop(String orderId, {required int stars, String? comment, required String key});
  Future<void> customerRateShipper(String orderId, {required int stars, String? comment, required String key});

  Future<CustomerDeliveryReviewState> customerDelivery(String deliveryId) => throw UnimplementedError();
  Future<void> customerRateDeliveryShipper(String deliveryId, {required int stars, String? comment, required String key}) => throw UnimplementedError();

  Future<ShopDeliveryReviewState> shopDelivery(String deliveryId);
  Future<void> shopRateShipper(String deliveryId, {required int stars, String? comment, required String key});

  Future<ShopReviewPage> shopReviews({int? stars});
  Future<void> saveReply(String reviewId, {required String body, int? expectedVersion, required String key});

  Future<ShipperReviewPage> shipperReviews({ReviewSource? source, int? stars});

  Future<ShopReviewPage> publicShopReviews(String shopId, {int? stars});

  Future<String> uploadEvidence(M11Role role, PickedImage image);

  Future<Uint8List> evidencePicture(M11Role role, String attachmentId);
  Future<ComplaintListPage> complaints(M11Role role, {required bool closed});
  Future<ComplaintDetail> complaint(M11Role role, String id);
  Future<ComplaintFiled> fileComplaint(M11Role role, {required ComplaintSubject subject, required ComplaintCategory category, required String body, List<String> attachmentIds = const <String>[], required String key});
  Future<ComplaintDetail> supplement(M11Role role, String id, {String? body, List<String> attachmentIds = const <String>[], required String key});
  Future<ComplaintDetail> reconsider(M11Role role, String id, {required String reason, required String key});
}

M07Failure m11LocalRefusal(String code) => M07Failure(M07FailureKind.refused, code: code);
