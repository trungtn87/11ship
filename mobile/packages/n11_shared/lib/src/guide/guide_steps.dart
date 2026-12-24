import '../help/help_articles.dart';

class GuideStep {
  const GuideStep({required this.title, required this.text});

  final String title;
  final String text;
}

const List<GuideStep> _customerSteps = <GuideStep>[
  GuideStep(
      title: 'Xin chào!',
      text:
          'Chào bạn, mình là robot của 11Food. Để mình chỉ bạn vài bước nhanh nhé!'),
  GuideStep(
      title: 'Chọn khu vực',
      text: 'Đầu tiên, bạn chọn khu vực của mình để thấy các quán gần bạn.'),
  GuideStep(
      title: 'Chọn quán và món',
      text: 'Chọn một quán, thêm món bạn thích vào giỏ.'),
  GuideStep(
      title: 'Gửi đơn',
      text: 'Kiểm tra địa chỉ và số điện thoại, rồi bấm "Gửi đơn" là xong.'),
  GuideStep(
      title: 'Theo dõi đơn',
      text: 'Bạn theo dõi đơn ở mục "Đơn hàng". Chúc bạn ngon miệng!'),
];

const List<GuideStep> _shopOwnerSteps = <GuideStep>[
  GuideStep(
      title: 'Chào chủ quán!',
      text: 'Chào chủ quán! Mình cùng bạn làm quen vài việc hằng ngày nhé.'),
  GuideStep(
      title: 'Thực đơn',
      text:
          'Vào "Thực đơn" để thêm món và giá. Món càng rõ, khách càng dễ chọn.'),
  GuideStep(
      title: 'Nhận đơn',
      text:
          'Có đơn mới, bạn kiểm tra rồi bấm "Xác nhận đơn" sớm để khách yên tâm.'),
  GuideStep(
      title: 'Gọi shipper',
      text: 'Món xong rồi thì bấm "Gọi shipper" nhé. Chúc quán đông khách!'),
];

const List<GuideStep> _shipperSteps = <GuideStep>[
  GuideStep(
      title: 'Xin chào!',
      text:
          'Chào bạn, mình là robot của 11Ship. Mình chỉ bạn cách chạy đơn nhé!'),
  GuideStep(
      title: 'Bật nhận đơn',
      text: 'Bật "Nhận đơn" và cho phép vị trí để đơn gần bạn tìm tới.'),
  GuideStep(title: 'Nhận đơn', text: 'Thấy đơn phù hợp thì bấm "Nhận đơn".'),
  GuideStep(
      title: 'Lấy và giao hàng',
      text:
          'Lấy hàng xong bấm "Đã nhận hàng", giao xong bấm "Giao thành công".'),
  GuideStep(
      title: 'Thu nhập',
      text: 'Xem tiền mỗi ngày ở mục "Thu nhập". Chúc bạn chạy an toàn!'),
];

List<GuideStep> guideStepsFor(HelpRole role) => switch (role) {
      HelpRole.customer => _customerSteps,
      HelpRole.shopOwner => _shopOwnerSteps,
      HelpRole.shipper => _shipperSteps,
      HelpRole.guest => const <GuideStep>[],
    };
