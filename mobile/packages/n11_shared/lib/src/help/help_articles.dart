/// Help-center articles for 11Food and 11Ship (Trợ giúp).
///
/// Each step was checked against the screen it names (account_views.dart, m10 order screens, m07 delivery screens, wallet_views.dart,
/// driver_views.dart, shop screens). An article that could not be confirmed from the code is not here. Keep the wording plain: no
/// technical terms, no internal fees or commissions (OD-17: the commission stays hidden from shippers).
library;

/// Which app shows the article.
enum HelpApp { food, ship }

/// Who is reading. Food: guest (not signed in), customer, shopOwner (active role SHOP_OWNER). Ship: shipper.
enum HelpRole { guest, customer, shopOwner, shipper }

class HelpArticle {
  const HelpArticle({
    required this.id,
    required this.title,
    required this.group,
    required this.keywords,
    required this.steps,
    required this.apps,
    required this.roles,
    this.note,
  });

  /// Stable slug, used for keys and tests.
  final String id;
  final String title;

  /// Section heading on the list screen, e.g. "Tài khoản".
  final String group;

  /// Extra words a person may type to find the article (with or without Vietnamese accents).
  final List<String> keywords;

  /// One action per step, in order. Shown numbered.
  final List<String> steps;

  /// Optional closing remark shown after the steps.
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
  // ---- Tài khoản ----
  HelpArticle(
    id: 'register',
    title: 'Tạo tài khoản',
    group: 'Tài khoản',
    keywords: <String>['đăng ký', 'tạo tài khoản', 'mở tài khoản', 'register', 'đăng ký shipper'],
    apps: _bothApps,
    roles: _everyone,
    steps: <String>[
      'Mở tab Tài khoản và bấm "Tạo tài khoản" (11Food) hoặc "Đăng ký làm shipper" (11Ship).',
      'Nhập họ và tên, mật khẩu từ 8 đến 128 ký tự, rồi nhập lại mật khẩu.',
      'Nhập số điện thoại và bấm "Gửi mã xác minh".',
      'Nhập 6 số của mã gửi qua tin nhắn SMS, rồi bấm "Xác nhận mã".',
      'Khi có thông báo "Đăng ký thành công", đăng nhập bằng số điện thoại và mật khẩu vừa tạo.',
    ],
    note: 'Không chia sẻ mã OTP cho bất kỳ ai, kể cả người tự xưng là nhân viên hỗ trợ.',
  ),
  HelpArticle(
    id: 'login',
    title: 'Đăng nhập',
    group: 'Tài khoản',
    keywords: <String>['đăng nhập', 'login', 'vào tài khoản', 'số điện thoại'],
    apps: _bothApps,
    roles: _everyone,
    steps: <String>[
      'Mở tab Tài khoản và bấm "Đăng nhập".',
      'Nhập số điện thoại đã đăng ký và mật khẩu.',
      'Bấm "Đăng nhập".',
    ],
    note: 'Nếu tab Tài khoản báo "Chưa kiểm tra được phiên đăng nhập", bấm "Thử lại".',
  ),
  HelpArticle(
    id: 'forgot-password',
    title: 'Quên mật khẩu',
    group: 'Tài khoản',
    keywords: <String>['quên mật khẩu', 'đặt lại mật khẩu', 'mất mật khẩu', 'reset', 'đổi mật khẩu'],
    apps: _bothApps,
    roles: _everyone,
    steps: <String>[
      'Ở màn hình Đăng nhập, bấm "Quên mật khẩu?".',
      'Nhập số điện thoại đã đăng ký, rồi bấm "Gửi mã xác minh".',
      'Nhập 6 số của mã SMS, rồi bấm "Xác nhận mã".',
      'Nhập mật khẩu mới hai lần, rồi bấm "Đặt lại mật khẩu".',
      'Bấm "Đăng nhập" và đăng nhập bằng mật khẩu mới. Ứng dụng không tự đăng nhập giúp bạn.',
    ],
    note: 'Đã đăng nhập và muốn đổi mật khẩu: vào tab Tài khoản, chọn "Đổi mật khẩu", rồi nhập mật khẩu hiện tại và mật khẩu mới.',
  ),

  // ---- Đặt món (11Food) ----
  HelpArticle(
    id: 'order-food',
    title: 'Đặt món',
    group: 'Đặt món',
    keywords: <String>['đặt món', 'đặt hàng', 'giỏ hàng', 'mua món', 'thêm vào giỏ', 'gửi đơn'],
    apps: _foodOnly,
    roles: _foodBuyers,
    steps: <String>[
      'Ở tab Trang chủ, chọn quán bạn muốn đặt.',
      'Chọn món và bấm "Thêm vào giỏ". Có thể đổi số lượng ngay trong giỏ hàng.',
      'Bấm thanh "Xem giỏ hàng" ở phía dưới.',
      'Chọn địa chỉ giao, kiểm tra tên và số điện thoại người nhận, rồi bấm "Gửi đơn".',
      'Theo dõi đơn ở tab Đơn hàng.',
    ],
    note: 'Bạn cần đăng nhập để gửi đơn. Mỗi giỏ chỉ đặt từ một quán: nếu giỏ đang có món của quán khác, ứng dụng sẽ hỏi có xóa giỏ cũ không. Chọn "Giữ giỏ cũ" nếu muốn giữ lại.',
  ),
  HelpArticle(
    id: 'view-cancel-order',
    title: 'Xem và hủy đơn',
    group: 'Đặt món',
    keywords: <String>['hủy đơn', 'huỷ đơn', 'xem đơn', 'sửa đơn', 'đơn hàng', 'theo dõi đơn'],
    apps: _foodOnly,
    roles: _foodSignedIn,
    steps: <String>[
      'Mở tab Đơn hàng để xem đơn và trạng thái.',
      'Khi quán chưa xác nhận, bấm "Sửa đơn" nếu muốn đổi món hoặc thông tin giao.',
      'Để hủy khi quán chưa xác nhận, bấm "Hủy đơn" rồi bấm "Hủy đơn" trong hộp xác nhận.',
      'Sau khi quán đã xác nhận, bạn không tự hủy được. Hãy liên hệ quán.',
      'Khi shipper đã lấy món, chỉ người đặt đơn hủy được bằng nút "Hủy đơn (shipper đã lấy hàng)". Bạn phải nhập lý do.',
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
    steps: <String>[
      'Nếu mạng yếu hoặc mất khi bấm "Gửi đơn", ứng dụng có thể báo "Chưa biết đơn đã gửi chưa".',
      'Đừng bấm gửi lại ngay. Bấm "Kiểm tra kết quả" để xem đơn đã được tạo chưa.',
      'Nếu đơn chưa được tạo, bấm "Gửi lại" khi mạng đã ổn định.',
    ],
    note: 'Đơn có thể đã được tạo trước khi mất mạng. Kiểm tra trước khi gửi lại để không đặt hai lần.',
  ),
  HelpArticle(
    id: 'call-shipper-food',
    title: 'Gọi shipper giao hàng',
    group: 'Gọi ship',
    keywords: <String>['gọi ship', 'gọi shipper', 'giao hàng', 'gửi đồ', 'chuyến giao', 'hủy chuyến'],
    apps: _foodOnly,
    roles: _foodSignedIn,
    steps: <String>[
      'Mở tab Gọi ship.',
      'Nhập thông tin người nhận, chọn điểm lấy hàng và điểm giao.',
      'Bấm "Gọi shipper", kiểm tra hộp "Xác nhận gọi shipper?", rồi bấm "Gọi shipper ngay".',
      'Muốn hủy chuyến khi còn có nút "Hủy chuyến giao", bấm nút đó, nhập lý do, rồi bấm "Xác nhận hủy".',
    ],
    note: 'Tab Gọi ship chỉ dùng được khi bạn đã đăng nhập.',
  ),

  // ---- Quán (11Food) ----
  HelpArticle(
    id: 'open-shop-menu',
    title: 'Mở quán và thực đơn',
    group: 'Quán',
    keywords: <String>['mở quán', 'tạo quán', 'đăng ký quán', 'thực đơn', 'thêm món', 'hồ sơ cửa hàng'],
    apps: _foodOnly,
    roles: _foodBuyers,
    steps: <String>[
      'Mở tab Tài khoản và bấm thẻ "Quản lý quán".',
      'Bấm "Tạo hồ sơ cửa hàng". Nếu đã tạo dở, bấm "Tiếp tục hồ sơ".',
      'Nhập tên quán, số điện thoại liên hệ và chọn vị trí lấy hàng trên bản đồ.',
      'Bấm "Hoàn tất hồ sơ". Khi hoàn tất, tài khoản có thêm vai trò Chủ quán.',
      'Ở "Cửa hàng của tôi", bấm "Vào quản lý cửa hàng", mở "Thực đơn" và bấm "Thêm món".',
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
    steps: <String>[
      'Vào chế độ quản lý quán (mục Quản lý quán ở tab Tài khoản), rồi mở tab Đơn hàng.',
      'Mở đơn ở mục "Chờ xác nhận", kiểm tra món và địa chỉ, rồi bấm "Xác nhận đơn".',
      'Nếu khách vừa sửa đơn, xem lại món trước khi xác nhận. Khi đổi món hoặc tăng tiền, bạn phải ghi lý do.',
      'Nếu không nhận đơn được, bấm "Từ chối đơn", ghi lý do. Khách sẽ thấy lý do này.',
      'Khi món đã chuẩn bị xong, bấm "Gọi shipper" và chọn "Khách trả phí" hoặc "Quán trả phí".',
    ],
    note: 'Gọi shipper nghĩa là món đã chuẩn bị xong, sẵn sàng để shipper đến lấy.',
  ),

  // ---- Nhận đơn và giao hàng (11Ship) ----
  HelpArticle(
    id: 'shipper-go-online',
    title: 'Bật nhận đơn',
    group: 'Nhận đơn',
    keywords: <String>['bật nhận đơn', 'online', 'gps', 'vị trí', 'bật online', 'nhận đơn'],
    apps: _shipOnly,
    roles: _shipperOnly,
    steps: <String>[
      'Mở tab Tài khoản, chọn "Thông tin & Hồ sơ", rồi chọn "Hồ sơ shipper".',
      'Bấm "Nhận đơn và ngừng hoạt động".',
      'Bật công tắc "Nhận đơn".',
      'Bật GPS trên điện thoại và cho phép ứng dụng dùng vị trí chính xác. Khi đang nhận đơn, vị trí của bạn được chia sẻ.',
    ],
    note: 'Bật được khi tài khoản đang hoạt động và ví đủ điều kiện nhận đơn. Nếu không bật được, xem mục "Không nhận được đơn". Tắt công tắc không hủy các đơn đã nhận.',
  ),
  HelpArticle(
    id: 'shipper-accept-deliver',
    title: 'Nhận và giao đơn',
    group: 'Nhận đơn',
    keywords: <String>['nhận đơn', 'giao hàng', 'đã nhận hàng', 'giao thành công', 'hủy nhận đơn', 'đơn đang thực hiện'],
    apps: _shipOnly,
    roles: _shipperOnly,
    steps: <String>[
      'Mở tab Đơn hàng và chọn "Có thể nhận".',
      'Bấm "Nhận đơn" ở đơn bạn muốn nhận. Nếu nút bị mờ, xem mục "Không nhận được đơn".',
      'Mở đơn ở "Đang thực hiện". Nếu app báo cần nhập mức phí, bấm "Nhập phí đã thỏa thuận" và nhập đúng mức đã thống nhất.',
      'Khi đã lấy hàng, bấm "Đã nhận hàng".',
      'Khi đã giao xong, bấm "Giao thành công".',
    ],
    note: 'Nếu không giao được, gọi quán để thống nhất; chỉ người tạo đơn mới hủy được đơn đã lấy hàng. Muốn trả đơn trước khi lấy hàng, bấm "Hủy nhận đơn" và xác nhận; hệ thống sẽ tìm shipper khác.',
  ),
  HelpArticle(
    id: 'shipper-not-receiving',
    title: 'Không nhận được đơn',
    group: 'Nhận đơn',
    keywords: <String>['không nhận được đơn', 'không có đơn', 'tạm dừng nhận đơn', 'không bật được', 'gps', 'công tắc'],
    apps: _shipOnly,
    roles: _shipperOnly,
    steps: <String>[
      'Mở "Nhận đơn và ngừng hoạt động" và xem công tắc "Nhận đơn" đã bật chưa.',
      'Nếu dòng trạng thái ghi "Tạm dừng nhận đơn", bật GPS, cho phép vị trí chính xác và kiểm tra kết nối mạng.',
      'Kiểm tra hai mục trên màn hình: "Tài khoản hợp lệ" và "Ví đủ điều kiện nhận đơn".',
      'Nếu vẫn không bật được, bấm "Hướng dẫn xử lý khi không thể bật online, rút tiền hoặc đóng hoạt động" để xem từng lý do.',
    ],
    note: 'Đơn bạn đã nhận vẫn giữ nguyên dù bạn bật hay tắt nhận đơn.',
  ),

  // ---- Ví (11Ship) ----
  HelpArticle(
    id: 'shipper-top-up',
    title: 'Nạp tiền vào ví',
    group: 'Ví',
    keywords: <String>['nạp tiền', 'nạp ví', 'chuyển khoản', 'ví tiền', 'mã nạp', 'xác nhận đã chuyển tiền'],
    apps: _shipOnly,
    roles: _shipperOnly,
    steps: <String>[
      'Mở tab Tài khoản, chọn "Ví tiền", rồi bấm "Nạp tiền".',
      'Nhập số tiền cần nạp, rồi bấm "Tạo yêu cầu nạp".',
      'Chuyển khoản đúng số tiền và nội dung hiển thị trên màn hình. Có thể bấm để sao chép từng dòng.',
      'Sau khi chuyển, bấm "Xác nhận đã chuyển tiền".',
    ],
    note: 'Tiền được cộng khi hệ thống nhận được khoản chuyển khớp nội dung, hoặc khi quản trị xác nhận. Nếu yêu cầu còn hủy được, bạn có nút "Hủy yêu cầu". Khi tài khoản đang đóng hoạt động, không tạo được yêu cầu nạp mới.',
  ),
  HelpArticle(
    id: 'shipper-stop-withdraw',
    title: 'Dừng hoạt động và rút tiền',
    group: 'Ví',
    keywords: <String>['dừng hoạt động', 'ngừng hoạt động', 'rút tiền', 'rút toàn bộ', 'đóng tài khoản', 'ngân hàng'],
    apps: _shipOnly,
    roles: _shipperOnly,
    steps: <String>[
      'Mở "Nhận đơn và ngừng hoạt động", rồi kéo xuống mục "Dừng hoạt động / Rút tiền".',
      'Hoàn tất các đơn đang giao trước khi gửi yêu cầu.',
      'Nhập ghi chú nếu cần, rồi bấm "Gửi yêu cầu ngừng hoạt động". Sau khi gửi, bạn không nhận đơn mới.',
      'Bấm "Nhập ngân hàng nhận hoàn tiền", nhập tài khoản ngân hàng rồi nhập mã xác nhận gửi tới số điện thoại đăng ký. Nếu tên chủ tài khoản khác họ tên hồ sơ, chờ quản trị xác minh.',
      'Khi ngân hàng đã được xác minh, bấm "Rút toàn bộ số dư ví".',
    ],
    note: 'Chỉ rút được toàn bộ số dư, không rút từng phần. Muốn hủy yêu cầu ngừng hoạt động, bấm "Hủy yêu cầu ngừng hoạt động" khi còn cho phép. Nếu tài khoản đã bị khóa vì yêu cầu xóa tài khoản, bạn vẫn gửi yêu cầu rút toàn bộ số dư trong mục Ví.',
  ),
];
