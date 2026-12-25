enum GuideStepKind { tap, view }

enum GuideAudience { anyone, guest, member }

class GuideStep {
  const GuideStep(
      {required this.anchor,
      required this.text,
      this.kind = GuideStepKind.tap,
      this.group = 0,
      this.counted = true,
      this.closing = false,
      this.canAdvance = false,
      this.roomBelow = 0,
      this.audience = GuideAudience.anyone});

  final String anchor;
  final String text;
  final GuideStepKind kind;
  final int group;
  final bool counted;
  final bool closing;
  final bool canAdvance;
  final double roomBelow;
  final GuideAudience audience;
}

const List<GuideStep> customerGuideSteps = <GuideStep>[
  GuideStep(
      anchor: 'home-area',
      text:
          'Chào bạn, mình là robot 11Food! Bạn chọn khu vực ở đây để thấy quán gần bạn nhé.'),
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
      counted: false,
      closing: true,
      text:
          'Đơn đã gửi tới quán. Bạn theo dõi ở đây nhé, chúc bạn ngon miệng!'),
];

const int shipIntroGroup = 0;
const int shipOrderGroup = 1;

const List<GuideStep> shipperGuideSteps = <GuideStep>[
  GuideStep(
      anchor: 'guest-login',
      counted: false,
      audience: GuideAudience.guest,
      text:
          'Chào bạn, mình là robot 11Ship! Bạn đăng nhập hoặc đăng ký shipper ở đây nhé.'),
  GuideStep(
      anchor: 'online-button',
      canAdvance: true,
      audience: GuideAudience.member,
      text:
          'Muốn nhận đơn thì bấm nút này để bật online. Bạn nhớ cho phép vị trí để thấy đơn gần mình nha.'),
  GuideStep(
      anchor: 'home-offers',
      kind: GuideStepKind.view,
      audience: GuideAudience.member,
      text: 'Đơn gần bạn sẽ hiện ở đây. Bật online là bạn thấy đơn mới.'),
  GuideStep(
      anchor: 'tab-orders',
      kind: GuideStepKind.view,
      audience: GuideAudience.member,
      text: 'Đơn đang giao và lịch sử của bạn nằm ở mục này.'),
  GuideStep(
      anchor: 'tab-income',
      kind: GuideStepKind.view,
      counted: false,
      closing: true,
      audience: GuideAudience.member,
      text: 'Tiền kiếm được mỗi ngày bạn xem ở đây. Chúc bạn chạy an toàn!'),
  GuideStep(
      anchor: 'offer-accept',
      group: shipOrderGroup,
      counted: false,
      roomBelow: 190,
      audience: GuideAudience.member,
      text:
          'Có đơn rồi! Bạn xem điểm lấy, điểm giao và phí, thấy hợp thì bấm đây để nhận nhé.'),
  GuideStep(
      anchor: 'm07-pickup',
      kind: GuideStepKind.view,
      group: shipOrderGroup,
      counted: false,
      audience: GuideAudience.member,
      text: 'Khi đã cầm hàng trong tay, bạn bấm nút này để báo quán nhé.'),
  GuideStep(
      anchor: 'm07-complete',
      kind: GuideStepKind.view,
      group: shipOrderGroup,
      counted: false,
      audience: GuideAudience.member,
      text: 'Giao tận tay khách xong, bạn mới bấm nút này nha.'),
];

const int ownerIntroGroup = 0;
const int ownerOrderGroup = 1;

const List<GuideStep> ownerGuideSteps = <GuideStep>[
  GuideStep(
      anchor: 'status-card',
      kind: GuideStepKind.view,
      text:
          'Chào chủ quán, mình là robot 11Food! Ở đây bạn xem quán đang mở hay đóng cửa nhé.'),
  GuideStep(
      anchor: 'manage-hours',
      kind: GuideStepKind.view,
      text: 'Bạn đặt giờ mở cửa ở đây, quán sẽ tự mở và đóng theo giờ đó.'),
  GuideStep(
      anchor: 'manage-menu',
      text: 'Giờ mình lên thực đơn nha. Bạn bấm vào đây.'),
  GuideStep(
      anchor: 'menu-add',
      text:
          'Bấm đây để thêm món. Món có ảnh và giá rõ thì khách dễ chọn hơn đó!'),
  GuideStep(
      anchor: 'order-confirm',
      kind: GuideStepKind.view,
      group: ownerOrderGroup,
      counted: false,
      text:
          'Có đơn mới! Bạn xem món và địa chỉ, làm được thì bấm nút này để khách yên tâm nhé.'),
  GuideStep(
      anchor: 'order-call',
      kind: GuideStepKind.view,
      group: ownerOrderGroup,
      counted: false,
      text:
          'Món xong rồi thì bấm nút này để gọi shipper tới lấy. Bạn gọi sớm nhé, quá 40 phút khách có thể hủy đơn.'),
];
