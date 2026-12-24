enum GuideStepKind { tap, view }

class GuideStep {
  const GuideStep(
      {required this.anchor,
      required this.text,
      this.kind = GuideStepKind.tap});

  final String anchor;
  final String text;
  final GuideStepKind kind;
}

const List<GuideStep> customerGuideSteps = <GuideStep>[
  GuideStep(
      anchor: 'home-area',
      text:
          'Chào bạn, mình là robot 11Food! Bạn chọn khu vực ở đây để thấy quán gần mình nhé.'),
  GuideStep(anchor: 'shop-card', text: 'Bạn bấm vào một quán để xem món nha.'),
  GuideStep(
      anchor: 'dish-add',
      text: 'Thích món nào, bạn bấm vào đây để thêm vào giỏ.'),
  GuideStep(
      anchor: 'cart-bar', text: 'Món đã vào giỏ rồi. Bấm đây để xem lại nhé.'),
  GuideStep(
      anchor: 'cart-continue',
      text: 'Kiểm tra món và số lượng xong thì bấm đây để đi tiếp.'),
  GuideStep(
      anchor: 'checkout-address',
      kind: GuideStepKind.view,
      text:
          'Bạn chọn nơi giao, rồi xem lại tên và số điện thoại giúp mình nha.'),
  GuideStep(
      anchor: 'checkout-summary',
      kind: GuideStepKind.view,
      text: 'Đây là tiền món và phí giao, bạn xem qua trước khi đặt nhé.'),
  GuideStep(
      anchor: 'checkout-send',
      text:
          'Mọi thứ ổn rồi thì bấm đây để gửi đơn. Chưa muốn đặt thì cứ để đó, không sao cả!'),
  GuideStep(
      anchor: 'order-sent',
      kind: GuideStepKind.view,
      text:
          'Đơn đã gửi tới quán. Bạn theo dõi ở đây nhé, chúc bạn ngon miệng!'),
];
