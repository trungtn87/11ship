import 'm10_models.dart';

enum OrderStepState {
  done,

  current,

  waiting,

  pending,

  stalled,
}

const List<String> kCustomerProgressLabels = <String>['Xác nhận', 'Chuẩn bị', 'Giao hàng'];

class CustomerOrderProgress {
  const CustomerOrderProgress(this.steps);

  final List<OrderStepState> steps;

  String get semanticsLabel {
    String word(OrderStepState s) => switch (s) {
          OrderStepState.done => 'đã xong',
          OrderStepState.current => 'đang thực hiện',
          OrderStepState.waiting => 'đang chờ',
          OrderStepState.pending => 'chưa đến',
          OrderStepState.stalled => 'đang bị dừng',
        };
    return <String>[for (int i = 0; i < 3; i++) '${kCustomerProgressLabels[i]}: ${word(steps[i])}'].join('; ');
  }
}

CustomerOrderProgress? customerProgressOf(DisplayStatus status) => switch (status) {
      DisplayStatus.awaitingShop => const CustomerOrderProgress(<OrderStepState>[OrderStepState.waiting, OrderStepState.pending, OrderStepState.pending]),
      DisplayStatus.preparing => const CustomerOrderProgress(<OrderStepState>[OrderStepState.done, OrderStepState.current, OrderStepState.pending]),
      DisplayStatus.searchingShipper || DisplayStatus.shipperComing || DisplayStatus.delivering =>
        const CustomerOrderProgress(<OrderStepState>[OrderStepState.done, OrderStepState.done, OrderStepState.current]),
      DisplayStatus.searchStopped || DisplayStatus.deliveryFailed =>
        const CustomerOrderProgress(<OrderStepState>[OrderStepState.done, OrderStepState.done, OrderStepState.stalled]),
      DisplayStatus.completed => const CustomerOrderProgress(<OrderStepState>[OrderStepState.done, OrderStepState.done, OrderStepState.done]),
      DisplayStatus.cancelledByCustomer ||
      DisplayStatus.cancelledByShop ||
      DisplayStatus.cancelledBySystem ||
      DisplayStatus.rejected ||
      DisplayStatus.notCompleted =>
        null,
    };
