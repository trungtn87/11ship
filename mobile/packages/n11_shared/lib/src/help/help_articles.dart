library;

enum HelpApp { food, ship }

enum HelpRole { guest, customer, shopOwner, shipper }

class HelpStep {
  const HelpStep(this.head, [this.rest = '']);

  final String head;
  final String rest;
}

class HelpArticle {
  const HelpArticle({
    required this.id,
    required this.title,
    required this.group,
    required this.keywords,
    required this.intro,
    required this.steps,
    required this.apps,
    required this.roles,
    this.note,
  });

  final String id;
  final String title;

  final String group;

  final List<String> keywords;

  final String intro;

  final List<HelpStep> steps;

  final String? note;

  final Set<HelpApp> apps;
  final Set<HelpRole> roles;
}

const Set<HelpApp> _bothApps = <HelpApp>{HelpApp.food, HelpApp.ship};
const Set<HelpRole> _everyone = <HelpRole>{HelpRole.guest, HelpRole.customer, HelpRole.shopOwner, HelpRole.shipper};
const Set<HelpRole> _foodBuyers = <HelpRole>{HelpRole.guest, HelpRole.customer, HelpRole.shopOwner};
const Set<HelpRole> _foodSignedIn = <HelpRole>{HelpRole.customer, HelpRole.shopOwner};
const Set<HelpRole> _shopSide = <HelpRole>{HelpRole.shopOwner};
const Set<HelpRole> _shipperOnly = <HelpRole>{HelpRole.shipper};
const Set<HelpApp> _foodOnly = <HelpApp>{HelpApp.food};
const Set<HelpApp> _shipOnly = <HelpApp>{HelpApp.ship};

const List<HelpArticle> kHelpArticles = <HelpArticle>[
  HelpArticle(
    id: 'register',
    title: 'Tạo tài khoản',
    group: 'Tài khoản',
    keywords: <String>['đăng ký', 'tạo tài khoản', 'mở tài khoản', 'register', 'đăng ký shipper'],
    apps: _bothApps,
    roles: _everyone,
    intro: 'Mình chỉ bạn tạo tài khoản nhé, chỉ vài bước là xong thôi.',
    steps: <HelpStep>[
      HelpStep('Mở tab Tài khoản', ' rồi bấm "Tạo tài khoản" (11Food) hoặc "Đăng ký làm shipper" (11Ship).'),
      HelpStep('Nhập họ tên và mật khẩu.', ' Mật khẩu từ 8 đến 128 ký tự, bạn nhập lại một lần nữa cho chắc.'),
      HelpStep('Nhập số điện thoại', ' rồi bấm "Gửi mã xác minh".'),
      HelpStep('Nhập 6 số trong tin nhắn SMS', ' rồi bấm "Xác nhận mã".'),
      HelpStep('Đợi thông báo "Đăng ký thành công",', ' rồi đăng nhập bằng số điện thoại và mật khẩu vừa tạo.'),
    ],
    note: 'Bạn đừng chia sẻ mã OTP cho ai nhé, kể cả người tự xưng là nhân viên hỗ trợ.',
  ),
  HelpArticle(
    id: 'login',
    title: 'Đăng nhập',
    group: 'Tài khoản',
    keywords: <String>['đăng nhập', 'login', 'vào tài khoản', 'số điện thoại'],
    apps: _bothApps,
    roles: _everyone,
    intro: 'Đăng nhập rất nhanh, bạn làm theo mình nhé.',
    steps: <HelpStep>[
      HelpStep('Mở tab Tài khoản', ' rồi bấm "Đăng nhập".'),
      HelpStep('Nhập số điện thoại đã đăng ký', ' và mật khẩu của bạn.'),
      HelpStep('Bấm "Đăng nhập".'),
    ],
    note: 'Nếu tab Tài khoản báo "Chưa kiểm tra được phiên đăng nhập", bạn bấm "Thử lại" là được.',
  ),
  HelpArticle(
    id: 'forgot-password',
    title: 'Quên mật khẩu',
    group: 'Tài khoản',
    keywords: <String>['quên mật khẩu', 'đặt lại mật khẩu', 'mất mật khẩu', 'reset', 'đổi mật khẩu'],
    apps: _bothApps,
    roles: _everyone,
    intro: 'Quên mật khẩu cũng không sao, mình giúp bạn đặt lại nè.',
    steps: <HelpStep>[
      HelpStep('Ở màn hình Đăng nhập,', ' bấm "Quên mật khẩu?".'),
      HelpStep('Nhập số điện thoại đã đăng ký', ' rồi bấm "Gửi mã xác minh".'),
      HelpStep('Nhập 6 số trong tin nhắn SMS', ' rồi bấm "Xác nhận mã".'),
      HelpStep('Nhập mật khẩu mới hai lần', ' rồi bấm "Đặt lại mật khẩu".'),
      HelpStep('Bấm "Đăng nhập"', ' và dùng mật khẩu mới. Ứng dụng không tự đăng nhập giúp bạn.'),
    ],
    note: 'Nếu bạn đã đăng nhập và chỉ muốn đổi mật khẩu: vào tab Tài khoản, chọn "Đổi mật khẩu", rồi nhập mật khẩu hiện tại và mật khẩu mới.',
  ),
  HelpArticle(
    id: 'order-food',
    title: 'Đặt món',
    group: 'Đặt món',
    keywords: <String>['đặt món', 'đặt hàng', 'giỏ hàng', 'mua món', 'thêm vào giỏ', 'gửi đơn'],
    apps: _foodOnly,
    roles: _foodBuyers,
    intro: 'Đói rồi đúng không? Mình dẫn bạn đặt món nhé.',
    steps: <HelpStep>[
      HelpStep('Chọn quán', ' ở tab Trang chủ.'),
      HelpStep('Chọn món và bấm "Thêm vào giỏ".', ' Bạn đổi số lượng ngay trong giỏ hàng cũng được.'),
      HelpStep('Bấm thanh "Xem giỏ hàng"', ' ở phía dưới.'),
      HelpStep('Chọn địa chỉ giao', ', kiểm tra tên và số điện thoại người nhận, rồi bấm "Gửi đơn".'),
      HelpStep('Theo dõi đơn', ' ở tab Đơn hàng.'),
    ],
    note: 'Bạn cần đăng nhập để gửi đơn. Mỗi giỏ chỉ đặt từ một quán: nếu giỏ đang có món của quán khác, ứng dụng sẽ hỏi có xóa giỏ cũ không. Bạn chọn "Giữ giỏ cũ" nếu muốn giữ lại.',
  ),
  HelpArticle(
    id: 'view-cancel-order',
    title: 'Xem và hủy đơn',
    group: 'Đặt món',
    keywords: <String>['hủy đơn', 'huỷ đơn', 'xem đơn', 'sửa đơn', 'đơn hàng', 'theo dõi đơn'],
    apps: _foodOnly,
    roles: _foodSignedIn,
    intro: 'Cần xem hoặc hủy đơn à? Mình chỉ bạn từng trường hợp nhé.',
    steps: <HelpStep>[
      HelpStep('Mở tab Đơn hàng', ' để xem đơn và trạng thái.'),
      HelpStep('Quán chưa xác nhận:', ' bấm "Sửa đơn" nếu muốn đổi món hoặc thông tin giao.'),
      HelpStep('Muốn hủy khi quán chưa xác nhận:', ' bấm "Hủy đơn" rồi bấm "Hủy đơn" lần nữa trong hộp xác nhận.'),
      HelpStep('Quán đã xác nhận:', ' bạn chưa tự hủy được. Nếu quán xác nhận quá 40 phút mà vẫn chưa gọi shipper, nút "Hủy đơn" sẽ hiện lại để bạn hủy. Nếu chưa tới 40 phút, bạn liên hệ quán nhé.'),
      HelpStep('Shipper đã lấy món:', ' chỉ người đặt đơn hủy được, bằng nút "Hủy đơn (shipper đã lấy hàng)" và phải nhập lý do.'),
    ],
    note: 'Hủy khi shipper đã lấy món: đơn kết thúc và shipper sẽ gọi quán để trả lại món. Ứng dụng không tự hoàn tiền hay bồi thường.',
  ),
  HelpArticle(
    id: 'network-loss-order',
    title: 'Mất mạng khi gửi đơn',
    group: 'Đặt món',
    keywords: <String>['mất mạng', 'mất kết nối', 'gửi đơn', 'đặt hai lần', 'đặt 2 lần', 'chưa biết đơn'],
    apps: _foodOnly,
    roles: _foodSignedIn,
    intro: 'Mạng chập chờn lúc gửi đơn hả? Đừng lo, bạn làm theo mình nhé.',
    steps: <HelpStep>[
      HelpStep('Đọc thông báo.', ' Nếu mạng yếu hoặc mất khi bấm "Gửi đơn", ứng dụng có thể báo "Chưa biết đơn đã gửi chưa".'),
      HelpStep('Đừng bấm gửi lại ngay.', ' Bấm "Kiểm tra kết quả" để xem đơn đã được tạo chưa.'),
      HelpStep('Nếu đơn chưa được tạo,', ' bấm "Gửi lại" khi mạng đã ổn định.'),
    ],
    note: 'Đơn có thể đã được tạo trước khi mất mạng. Bạn kiểm tra trước khi gửi lại để không đặt hai lần nhé.',
  ),
  HelpArticle(
    id: 'call-shipper-food',
    title: 'Gọi shipper giao hàng',
    group: 'Gọi ship',
    keywords: <String>['gọi ship', 'gọi shipper', 'giao hàng', 'gửi đồ', 'chuyến giao', 'hủy chuyến'],
    apps: _foodOnly,
    roles: _foodSignedIn,
    intro: 'Cần gửi đồ hay nhờ giao hàng? Mình chỉ bạn gọi shipper nhé.',
    steps: <HelpStep>[
      HelpStep('Mở tab Gọi ship.'),
      HelpStep('Nhập thông tin người nhận', ', chọn điểm lấy hàng và điểm giao.'),
      HelpStep('Bấm "Gọi shipper",', ' xem lại hộp "Xác nhận gọi shipper?" rồi bấm "Gọi shipper ngay".'),
      HelpStep('Muốn hủy chuyến:', ' khi còn nút "Hủy chuyến giao", bạn bấm nút đó, nhập lý do rồi bấm "Xác nhận hủy".'),
    ],
    note: 'Tab Gọi ship chỉ dùng được khi bạn đã đăng nhập.',
  ),
  HelpArticle(
    id: 'open-shop-menu',
    title: 'Mở quán và thực đơn',
    group: 'Quán',
    keywords: <String>['mở quán', 'tạo quán', 'đăng ký quán', 'thực đơn', 'thêm món', 'hồ sơ cửa hàng'],
    apps: _foodOnly,
    roles: _foodBuyers,
    intro: 'Muốn bán hàng cùng 11Food? Mình giúp bạn mở quán nhé.',
    steps: <HelpStep>[
      HelpStep('Mở tab Tài khoản', ' và bấm thẻ "Quản lý quán".'),
      HelpStep('Bấm "Tạo hồ sơ cửa hàng".', ' Nếu đã tạo dở, bạn bấm "Tiếp tục hồ sơ".'),
      HelpStep('Nhập tên quán, số điện thoại liên hệ', ' và chọn vị trí lấy hàng trên bản đồ.'),
      HelpStep('Bấm "Hoàn tất hồ sơ".', ' Xong là tài khoản của bạn có thêm vai trò Chủ quán.'),
      HelpStep('Lên thực đơn:', ' ở "Cửa hàng của tôi", bấm "Vào quản lý cửa hàng", mở "Thực đơn" rồi bấm "Thêm món".'),
    ],
    note: 'Hồ sơ cần đủ thông tin và địa chỉ lấy hàng đã ghim vị trí trên bản đồ.',
  ),
  HelpArticle(
    id: 'shop-confirm-order',
    title: 'Xác nhận đơn và gọi shipper',
    group: 'Quán',
    keywords: <String>['xác nhận đơn', 'từ chối đơn', 'gọi shipper', 'chủ quán', 'đơn món'],
    apps: _foodOnly,
    roles: _shopSide,
    intro: 'Có đơn mới rồi! Mình chỉ bạn xử lý đơn cho gọn nhé.',
    steps: <HelpStep>[
      HelpStep('Vào chế độ quản lý quán', ' (mục Quản lý quán ở tab Tài khoản), rồi mở tab Đơn hàng.'),
      HelpStep('Mở đơn ở mục "Chờ xác nhận",', ' kiểm tra món và địa chỉ, rồi bấm "Xác nhận đơn".'),
      HelpStep('Nếu khách vừa sửa đơn,', ' bạn xem lại món trước khi xác nhận. Khi đổi món hoặc tăng tiền, bạn cần ghi lý do.'),
      HelpStep('Không nhận được đơn?', ' Bấm "Từ chối đơn" và ghi lý do. Khách sẽ thấy lý do này.'),
      HelpStep('Món chuẩn bị xong,', ' bấm "Gọi shipper" và chọn "Khách trả phí" hoặc "Quán trả phí".'),
    ],
    note: 'Gọi shipper nghĩa là món đã chuẩn bị xong, sẵn sàng để shipper đến lấy. Nếu quán xác nhận quá 40 phút mà chưa gọi shipper, khách có thể tự hủy đơn.',
  ),
  HelpArticle(
    id: 'shipper-go-online',
    title: 'Bật nhận đơn',
    group: 'Nhận đơn',
    keywords: <String>['bật nhận đơn', 'online', 'gps', 'vị trí', 'bật online', 'nhận đơn'],
    apps: _shipOnly,
    roles: _shipperOnly,
    intro: 'Sẵn sàng chạy đơn chưa? Mình chỉ bạn bật nhận đơn nhé.',
    steps: <HelpStep>[
      HelpStep('Mở tab Trang chủ', ' và bấm nút tròn ở khung trạng thái (dòng chữ Offline) để bật online.'),
      HelpStep('Bật GPS trên điện thoại', ' và cho phép ứng dụng dùng vị trí chính xác. Khi đang nhận đơn, vị trí của bạn được chia sẻ.'),
      HelpStep('Khi dòng trạng thái đổi thành Online,', ' đơn có thể nhận sẽ hiện ngay bên dưới. Muốn nghỉ thì bấm lại nút tròn để tắt online.'),
      HelpStep('Nút tròn bị mờ?', ' Mở tab Tài khoản, chọn "Thông tin & Hồ sơ", rồi chọn "Hồ sơ shipper" để xem lý do.'),
    ],
    note: 'Bật được khi tài khoản đang hoạt động. Khi nền tảng áp dụng thu phí, phí dịch vụ cũng cần đủ điều kiện nhận đơn. Khi nền tảng đang miễn phí phí nền tảng, bạn chưa cần nạp tiền. Nếu không bật được, xem mục "Không nhận được đơn". Tắt công tắc không hủy các đơn đã nhận.',
  ),
  HelpArticle(
    id: 'shipper-accept-deliver',
    title: 'Nhận và giao đơn',
    group: 'Nhận đơn',
    keywords: <String>['nhận đơn', 'giao hàng', 'đã nhận hàng', 'giao thành công', 'hủy nhận đơn', 'đơn đang thực hiện'],
    apps: _shipOnly,
    roles: _shipperOnly,
    intro: 'Có đơn rồi! Mình dẫn bạn đi từ nhận đơn đến giao xong nhé.',
    steps: <HelpStep>[
      HelpStep('Mở tab Đơn hàng', ' và chọn "Có thể nhận".'),
      HelpStep('Bấm "Nhận đơn"', ' ở đơn bạn muốn nhận. Nếu nút bị mờ, xem mục "Không nhận được đơn".'),
      HelpStep('Mở đơn ở "Đang thực hiện".', ' Nếu app báo cần nhập mức phí, bấm "Nhập phí đã thỏa thuận" và nhập đúng mức đã thống nhất.'),
      HelpStep('Lấy hàng xong,', ' bấm "Đã nhận hàng".'),
      HelpStep('Giao xong,', ' bấm "Giao thành công".'),
    ],
    note: 'Nếu không giao được, bạn gọi quán để thống nhất; chỉ người tạo đơn mới hủy được đơn đã lấy hàng. Muốn trả đơn trước khi lấy hàng, bấm "Hủy nhận đơn" và xác nhận; hệ thống sẽ tìm shipper khác.',
  ),
  HelpArticle(
    id: 'shipper-not-receiving',
    title: 'Không nhận được đơn',
    group: 'Nhận đơn',
    keywords: <String>['không nhận được đơn', 'không có đơn', 'tạm dừng nhận đơn', 'không bật được', 'gps', 'công tắc'],
    apps: _shipOnly,
    roles: _shipperOnly,
    intro: 'Chưa thấy đơn nào hả? Mình cùng kiểm tra từng chỗ nhé.',
    steps: <HelpStep>[
      HelpStep('Xem khung trạng thái ở tab Trang chủ.', ' Nếu đang Offline, bấm nút tròn để bật online.'),
      HelpStep('Nếu thấy "Tạm dừng nhận đơn",', ' bạn bật GPS, cho phép vị trí chính xác và kiểm tra kết nối mạng.'),
      HelpStep('Kiểm tra các mục trên màn hình,', ' gồm "Tài khoản hợp lệ" và, khi nền tảng áp dụng thu phí, phí dịch vụ đủ điều kiện nhận đơn.'),
      HelpStep('Vẫn chưa bật được?', ' Bấm "Hướng dẫn xử lý khi không thể bật online, yêu cầu hoàn hoặc đóng hoạt động" để xem từng lý do.'),
    ],
    note: 'Đơn bạn đã nhận vẫn giữ nguyên dù bạn bật hay tắt nhận đơn. Khi nền tảng đang miễn phí phí nền tảng, bạn chưa cần nạp tiền.',
  ),
  HelpArticle(
    id: 'shipper-top-up',
    title: 'Nạp tiền vào phí dịch vụ',
    group: 'Phí dịch vụ',
    keywords: <String>['nạp tiền', 'nạp phí dịch vụ', 'chuyển khoản', 'phí dịch vụ', 'mã nạp', 'xác nhận đã chuyển tiền'],
    apps: _shipOnly,
    roles: _shipperOnly,
    intro: 'Cần nạp phí dịch vụ? Mình chỉ bạn từng bước nhé.',
    steps: <HelpStep>[
      HelpStep('Mở tab Tài khoản,', ' chọn "Phí dịch vụ", rồi bấm "Nạp tiền".'),
      HelpStep('Nhập số tiền cần nạp', ' rồi bấm "Tạo yêu cầu nạp".'),
      HelpStep('Chuyển khoản đúng số tiền và nội dung', ' hiển thị trên màn hình. Bạn bấm vào từng dòng để sao chép cho tiện.'),
      HelpStep('Chuyển xong,', ' bấm "Xác nhận đã chuyển tiền".'),
    ],
    note: 'Khi nền tảng đang miễn phí phí nền tảng, bạn chưa cần nạp tiền. Tiền được cộng khi hệ thống nhận được khoản chuyển khớp nội dung, hoặc khi quản trị xác nhận. Nếu yêu cầu còn hủy được, bạn có nút "Hủy yêu cầu". Khi tài khoản đang đóng hoạt động, không tạo được yêu cầu nạp mới.',
  ),
  HelpArticle(
    id: 'shipper-stop-withdraw',
    title: 'Dừng hoạt động và yêu cầu hoàn',
    group: 'Phí dịch vụ',
    keywords: <String>['dừng hoạt động', 'ngừng hoạt động', 'yêu cầu hoàn', 'yêu cầu hoàn số dư', 'đóng tài khoản', 'ngân hàng'],
    apps: _shipOnly,
    roles: _shipperOnly,
    intro: 'Bạn muốn nghỉ chạy? Mình chỉ cách dừng hoạt động và nhận lại số dư nhé.',
    steps: <HelpStep>[
      HelpStep('Mở "Nhận đơn và ngừng hoạt động"', ' rồi kéo xuống mục "Dừng hoạt động / Yêu cầu hoàn".'),
      HelpStep('Hoàn tất các đơn đang giao', ' trước khi gửi yêu cầu.'),
      HelpStep('Ghi chú nếu cần,', ' rồi bấm "Gửi yêu cầu ngừng hoạt động". Sau khi gửi, bạn sẽ không nhận đơn mới.'),
      HelpStep('Bấm "Nhập ngân hàng nhận hoàn tiền",', ' nhập tài khoản ngân hàng rồi nhập mã xác nhận gửi tới số điện thoại đăng ký. Nếu tên chủ tài khoản khác họ tên hồ sơ, bạn chờ quản trị xác minh.'),
      HelpStep('Ngân hàng được xác minh xong,', ' bấm "Yêu cầu hoàn số dư phí dịch vụ".'),
    ],
    note: 'Khi nền tảng đang miễn phí phí nền tảng, bạn chưa cần nạp tiền. Chỉ hoàn được toàn bộ số dư, không hoàn từng phần. Muốn hủy yêu cầu ngừng hoạt động, bấm "Hủy yêu cầu ngừng hoạt động" khi còn cho phép. Nếu tài khoản đã bị khóa vì yêu cầu xóa tài khoản, bạn vẫn gửi yêu cầu hoàn toàn bộ số dư trong mục Phí dịch vụ.',
  ),
];

const Map<HelpApp, Map<HelpRole, List<String>>> kHelpPopular = <HelpApp, Map<HelpRole, List<String>>>{
  HelpApp.food: <HelpRole, List<String>>{
    HelpRole.guest: <String>['order-food', 'register', 'login', 'forgot-password'],
    HelpRole.customer: <String>['order-food', 'view-cancel-order', 'call-shipper-food', 'forgot-password'],
    HelpRole.shopOwner: <String>['shop-confirm-order', 'open-shop-menu', 'view-cancel-order', 'forgot-password'],
  },
  HelpApp.ship: <HelpRole, List<String>>{
    HelpRole.guest: <String>['login', 'register', 'forgot-password'],
    HelpRole.shipper: <String>['shipper-go-online', 'shipper-accept-deliver', 'shipper-not-receiving', 'shipper-top-up'],
  },
};
