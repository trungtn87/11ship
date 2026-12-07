import 'm06_models.dart';

const String kM06NotReadyReason =
    'Cần M07 (gọi ship, nhận đơn) và M14 (tuyến đường, vị trí) để có dữ liệu thật.';

sealed class M06Load<T> {
  const M06Load();
}

class M06Loading<T> extends M06Load<T> {
  const M06Loading();
}

class M06NotReady<T> extends M06Load<T> {
  const M06NotReady(this.reason);
  final String reason;
}

class M06Failed<T> extends M06Load<T> {
  const M06Failed(this.message);
  final String message;
}

class M06Ready<T> extends M06Load<T> {
  const M06Ready(this.value);
  final T value;
}

abstract class ShippingFeeSource {
  bool get isSample;
  Future<M06Load<ShippingFeeView>> fee();
}

abstract class OrderOfferSource {
  bool get isSample;
  Future<M06Load<OrderOfferView>> offer();
}

abstract class BatchEvaluationSource {
  bool get isSample;
  Future<M06Load<BatchEvaluationView>> evaluation();
}

class NotReadySource
    implements ShippingFeeSource, OrderOfferSource, BatchEvaluationSource {
  const NotReadySource([this.reason = kM06NotReadyReason]);

  final String reason;

  @override
  bool get isSample => false;

  @override
  Future<M06Load<ShippingFeeView>> fee() async =>
      M06NotReady<ShippingFeeView>(reason);

  @override
  Future<M06Load<OrderOfferView>> offer() async =>
      M06NotReady<OrderOfferView>(reason);

  @override
  Future<M06Load<BatchEvaluationView>> evaluation() async =>
      M06NotReady<BatchEvaluationView>(reason);
}
