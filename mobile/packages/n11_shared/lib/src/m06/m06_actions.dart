import 'm06_models.dart';

abstract class ShopFeeActions {
  Future<void> useStandard(FeePayer payer);

  Future<void> propose({required FeePayer payer, required FeeReason reason, String? note, required int amountVnd});

  Future<void> acceptCounter();
  Future<void> rejectCounter();
}

abstract class ShipperFeeActions {
  Future<void> agree();
  Future<void> skip();
  Future<void> counter(int amountVnd);
}
