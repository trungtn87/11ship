class LegalPolicySection {
  const LegalPolicySection({required this.title, required this.paragraphs});

  final String title;
  final List<String> paragraphs;
}

const String kTermsPolicyVersion = 'terms-20261216-v4';
const String kPrivacyPolicyVersion = 'privacy-20261216-v4';
const List<LegalPolicySection> kTermsPolicySections = <LegalPolicySection>[
  LegalPolicySection(
    title: "1. Phạm vi áp dụng và đơn vị vận hành",
    paragraphs: <String>[
      "Điều khoản này áp dụng cho khách hàng, chủ quán và người giao hàng (shipper). 11Food giúp khách đặt món tại các quán. 11Ship kết nối người cần giao hàng với shipper.",
      "Chủ quán tự đặt giá, xác nhận đơn và chịu trách nhiệm về món bán. Shipper tự chọn nhận hoặc từ chối đơn và chịu trách nhiệm giao nhận đối với đơn đã nhận.",
      "Đơn vị vận hành 11Food và 11Ship cung cấp dịch vụ kết nối, ghi nhận thông tin đơn và hỗ trợ giải quyết khiếu nại. Đơn vị vận hành chỉ thu phí dịch vụ nền tảng từ quán và shipper theo mục 7 và mục 8. Mỗi bên vẫn phải thực hiện các nghĩa vụ của mình theo pháp luật.",
    ],
  ),
  LegalPolicySection(
    title: "2. Tài khoản, OTP và vai trò",
    paragraphs: <String>[
      "Người dùng cần cung cấp thông tin đúng sự thật, dùng số điện thoại thuộc quyền sử dụng hợp pháp và giữ bí mật mật khẩu, mã OTP. Một số điện thoại gắn với một tài khoản; tài khoản có thể được cấp nhiều vai trò theo các điều kiện vận hành.",
      "Đăng ký, khôi phục tài khoản hoặc một số thao tác nhạy cảm có thể yêu cầu xác minh bằng SMS OTP. Không chia sẻ OTP cho bất kỳ ai, kể cả người tự xưng là nhân viên hỗ trợ.",
      "Việc lập tài khoản không tự động cấp quyền mở quán hoặc nhận đơn giao hàng. Chủ quán và shipper chỉ được sử dụng vai trò tương ứng khi đáp ứng điều kiện và được hệ thống cấp quyền.",
    ],
  ),
  LegalPolicySection(
    title: "3. Quyền và trách nhiệm của khách hàng",
    paragraphs: <String>[
      "Khách hàng có quyền xem thông tin cửa hàng, món ăn, giá, phí vận chuyển và các khoản thanh toán trước khi xác nhận đơn; theo dõi trạng thái đơn và gửi yêu cầu hỗ trợ khi giao dịch phát sinh sai sót.",
      "Khách hàng có trách nhiệm kiểm tra món, số lượng, địa chỉ, số điện thoại nhận hàng và thông tin thanh toán; phối hợp nhận hàng theo thời gian được thông báo. Không cố ý đặt đơn giả, yêu cầu giao hàng trái pháp luật hoặc đưa thông tin gây nhầm lẫn.",
      "Khi món ăn không đúng thông tin đã xác nhận, thiếu hàng, giao nhầm hoặc có vấn đề khác, khách hàng có quyền khiếu nại và yêu cầu phương án khắc phục theo pháp luật và chứng cứ giao dịch.",
    ],
  ),
  LegalPolicySection(
    title: "4. Quyền và trách nhiệm của chủ quán",
    paragraphs: <String>[
      "Chủ quán phải công bố chính xác tên, địa chỉ, thông tin liên hệ, thực đơn, giá, tình trạng bán hàng, thành phần/cảnh báo cần thiết và các thông tin pháp luật yêu cầu. Chủ quán chịu trách nhiệm về nguồn gốc, chất lượng và an toàn thực phẩm của món ăn mình cung cấp.",
      "Chủ quán tiếp nhận, xác nhận, chuẩn bị và bàn giao đơn theo trạng thái được ghi nhận; thông báo kịp thời khi hết món, chậm chuẩn bị hoặc không thể phục vụ. Không quảng cáo sai, tăng giá ngoài đơn được xác nhận hoặc lợi dụng dữ liệu khách để sử dụng trái mục đích.",
      "Chủ quán được xem các giao dịch thuộc phạm vi quản lý, đối soát tiền hàng và phí có liên quan, phản hồi khiếu nại và yêu cầu xem xét quyết định hạn chế quyền quản lý.",
      "Món mới và nội dung chỉnh sửa của món (tên, ảnh, mô tả) phải qua bước kiểm duyệt của 11Food trước khi hiển thị công khai. Việc kiểm duyệt có thể thực hiện tự động theo danh sách từ khóa và/hoặc do 11Food xem xét trực tiếp. 11Food lưu thời điểm duyệt và nội dung từng phiên bản đã đăng.",
      "11Food có quyền từ chối hoặc gỡ món vi phạm pháp luật, thuộc nhóm hàng cấm, có nội dung sai sự thật hoặc gây hiểu nhầm, kèm thông báo lý do cho chủ quán. Chủ quán có thể chỉnh sửa và gửi lại để được xem xét.",
      "Chủ quán có quyền yêu cầu xuất dữ liệu giao dịch của quán (đơn hàng, đối soát, phí dịch vụ) bằng cách gửi yêu cầu qua 11foodship@gmail.com hoặc Zalo 0819 111 247. 11Local cung cấp bản xuất dữ liệu trong vòng 5 ngày làm việc kể từ khi nhận đủ yêu cầu.",
    ],
  ),
  LegalPolicySection(
    title: "5. Quyền và trách nhiệm của shipper",
    paragraphs: <String>[
      "Shipper có quyền quyết định bật/tắt nhận đơn và tiếp nhận đơn trong phạm vi điều kiện tài khoản. Khi đã nhận đơn, shipper cần thực hiện đúng điểm lấy/giao, xác nhận trạng thái trung thực, bảo quản hàng phù hợp và tuân thủ quy định giao thông.",
      "Shipper không được tự ý thêm phí, giữ hàng, thu vượt số tiền đã được xác nhận, trao đổi thông tin cá nhân của khách/quán ngoài mục đích giao hàng hoặc giả mạo trạng thái hoàn thành.",
      "Khi không liên lạc được người nhận, xảy ra tai nạn, thất lạc, hư hại hoặc có tranh chấp thanh toán, shipper phải thông báo và phối hợp theo quy trình hỗ trợ của hệ thống; có quyền cung cấp bằng chứng và khiếu nại quyết định xử lý.",
    ],
  ),
  LegalPolicySection(
    title: "6. Tạo đơn và thực hiện giao hàng",
    paragraphs: <String>[
      "Đơn hàng hoặc yêu cầu giao trực tiếp được hình thành trên cơ sở thông tin và các bước xác nhận hiển thị trong ứng dụng. Tình trạng nhận đơn của quán, khả năng có shipper và phạm vi phục vụ có thể ảnh hưởng đến việc thực hiện đơn.",
      "Khách, chủ quán và shipper được thông báo các trạng thái liên quan đến vai trò của mình. Thời hạn xử lý và trường hợp đơn hết hiệu lực hoặc bị hủy theo các mốc thời gian được hiển thị trong ứng dụng tại thời điểm giao dịch.",
      "Các bên có trách nhiệm kiểm tra thông tin trước khi xác nhận; bằng chứng trạng thái, thời gian và trao đổi về đơn được dùng để phục vụ đối soát và xử lý tranh chấp theo pháp luật.",
    ],
  ),
  LegalPolicySection(
    title: "7. Giá bán, phí giao hàng và tiền tip",
    paragraphs: <String>[
      "Giá món ăn do chủ quán công bố. Phí giao hàng được tính theo chính sách đang áp dụng và hiển thị trước khi người dùng xác nhận nghĩa vụ thanh toán; trường hợp chưa có báo giá phải thể hiện rõ trạng thái chưa xác định, không được hiểu là miễn phí.",
      "Tiền tip là khoản tự nguyện nếu tính năng được cung cấp. Mọi khoản điều chỉnh giá, phí hoặc nội dung đơn sau khi xác nhận cần có căn cứ và sự chấp thuận phù hợp của bên có nghĩa vụ trả tiền.",
      "Phí nền tảng áp dụng cho quán và shipper theo biểu phí được công bố cho từng bên. Bạn có thể kiểm tra khoản phí đã trừ trong lịch sử giao dịch. Phí nền tảng này tách riêng với giá món, cước giao hàng và tiền tip.",
      "Phí nền tảng chỉ được thu kể từ thời điểm nền tảng công bố; trước đó dịch vụ được miễn phí nền tảng.",
    ],
  ),
  LegalPolicySection(
    title: "8. Số dư phí dịch vụ, tiền hàng và tiền thu hộ (COD)",
    paragraphs: <String>[
      "Khách trả tiền hàng và cước giao hàng trực tiếp cho bên nhận tiền theo thỏa thuận của đơn. Nếu shipper nhận tiền thu hộ (COD), shipper có trách nhiệm đối chiếu và giao lại tiền cho quán hoặc người gửi theo thỏa thuận. 11Food và 11Ship không nhận, giữ hoặc chuyển các khoản này thay các bên.",
      "Số tiền hiển thị trên đơn giúp người giao và người nhận kiểm tra số tiền cần thanh toán. Hãy kiểm tra người nhận tiền và lưu chứng từ khi thanh toán. Trạng thái đơn chỉ phản ánh tiến trình giao nhận.",
      "Mục Phí dịch vụ của quán và shipper ghi nhận số dư trả trước để trừ phí nền tảng; đây không phải ví điện tử. Mỗi tài khoản chỉ dùng số dư để trả phí nền tảng của chính mình. Bạn không thể chuyển số dư sang tài khoản khác, mua hàng, trả tiền hàng hoặc trả cước giao hàng bằng số dư này.",
      "Khoản nạp được ghi nhận sau khi đối chiếu giao dịch. Phí nền tảng của quán được ghi theo từng đơn hoàn tất và tất toán theo kỳ tháng; shipper trả phí nền tảng từ số dư đã nạp trước. Phí, khoản tạm giữ, khoản nợ phí (nếu có) và điều chỉnh được thể hiện theo điều kiện áp dụng cho từng vai trò. Khi đơn bị hủy hoặc phí bị trừ sai, hãy gửi mã đơn hoặc mã giao dịch để kiểm tra và điều chỉnh nếu có sai lệch.",
      "Quán có thể có khoản nợ phí nền tảng phát sinh theo từng đơn hoàn tất và tất toán theo kỳ tháng. Nền tảng có thể đặt mức nợ phí tối đa; khi khoản nợ chưa tất toán vượt mức đó, quán có thể tạm thời không nhận thêm đơn cho đến khi nạp phí dịch vụ hoặc tất toán xong. Khi nền tảng áp dụng thu phí, khoản nạp của quán được trừ vào khoản nợ phí tồn trước, phần còn lại ghi vào Số dư phí dịch vụ.",
      "Chức năng Yêu cầu hoàn dùng để yêu cầu hoàn lại số dư chưa dùng đủ điều kiện. Quán có thể yêu cầu hoàn phần còn khả dụng sau khi tính phí và các yêu cầu đang chờ. Số dư khuyến mãi của quán không được quy đổi thành tiền. Shipper có thể yêu cầu hoàn số dư khi dừng hoạt động, sau khi hoàn tất các đơn và khoản đang chờ xử lý. Các quyền hoàn trả theo pháp luật vẫn được bảo đảm.",
    ],
  ),
  LegalPolicySection(
    title: "9. Hủy đơn, hoàn tiền và bồi thường",
    paragraphs: <String>[
      "Quyền hủy đơn phụ thuộc vào trạng thái thực hiện, việc quán đã chuẩn bị hàng, shipper đã nhận việc, nguyên nhân hủy và pháp luật áp dụng. Chi phí hợp lệ có thể phát sinh phải được công khai trước khi người dùng xác nhận hủy, khi việc công khai đó là cần thiết.",
      "Với đơn sai, thiếu, không giao được, thất lạc hoặc hư hại, nền tảng tiếp nhận phản ánh và phối hợp các bên xác minh. Hoàn tiền, giao bù hoặc bồi thường được xác định theo trách nhiệm, chứng cứ, thỏa thuận hợp pháp và quy định bảo vệ người tiêu dùng.",
      "Không điều khoản nào được hiểu là miễn trừ trách nhiệm bắt buộc hoặc hạn chế các quyền khiếu nại, yêu cầu bồi thường được pháp luật bảo vệ.",
    ],
  ),
  LegalPolicySection(
    title: "10. Vị trí, theo dõi đơn và trao đổi",
    paragraphs: <String>[
      "Ứng dụng có thể sử dụng vị trí khi người dùng chủ động cấp quyền để tìm địa điểm, ghim địa chỉ, ghép đơn, định tuyến hoặc thực hiện giao nhận. Việc thu thập và chia sẻ vị trí cần phù hợp mục đích, trạng thái hoạt động và Chính sách quyền riêng tư.",
      "Liên kết theo dõi đơn nếu được tạo có thể cho người sở hữu liên kết xem thông tin tiến trình và phần vị trí được chia sẻ theo lựa chọn/thiết lập của hệ thống. Người dùng cần bảo vệ liên kết và hạn chế chia sẻ với người không liên quan.",
      "Tin nhắn, ảnh, nhận xét và thông báo về đơn chỉ được sử dụng cho mục đích giao dịch và hỗ trợ; nghiêm cấm quấy rối, lừa đảo, đăng nội dung trái pháp luật hoặc tiết lộ dữ liệu của người khác.",
    ],
  ),
  LegalPolicySection(
    title: "11. Đánh giá, phản ánh và khiếu nại",
    paragraphs: <String>[
      "Người dùng có thể đánh giá hoặc phản ánh chất lượng dịch vụ theo điều kiện của từng giao dịch. Đánh giá cần dựa trên trải nghiệm thực tế; hệ thống có quyền xử lý nội dung giả mạo, xúc phạm hoặc vi phạm pháp luật.",
      "Để báo sự cố, chọn Gửi phản ánh trong đơn nếu có hoặc nhắn riêng qua mục Góp ý. Nêu mã đơn, thời điểm, vấn đề và cách bạn muốn được hỗ trợ. Nền tảng tiếp nhận, đối chiếu với các bên liên quan và phản hồi theo quy định. Bạn có thể bổ sung chứng cứ hoặc yêu cầu xem xét lại kết quả.",
    ],
  ),
  LegalPolicySection(
    title: "12. Hành vi bị cấm và biện pháp xử lý",
    paragraphs: <String>[
      "Cấm gian lận đơn hàng, giả mạo danh tính, tạo nhiều tài khoản nhằm trục lợi, thao túng đánh giá, sử dụng ứng dụng để kinh doanh hàng cấm, tấn công hệ thống, khai thác dữ liệu trái phép hoặc xâm phạm quyền lợi bên khác.",
      "Khi có căn cứ vi phạm hoặc rủi ro bảo mật, hệ thống có thể cảnh báo, tạm hạn chế tính năng, khóa quyền vai trò hoặc tài khoản ở mức độ phù hợp. Người bị xử lý có quyền biết lý do trong phạm vi pháp luật cho phép và gửi yêu cầu xem xét.",
      "Khi tạm khóa hoặc hạn chế tài khoản, 11Local không khóa im lặng: 11Local thông báo cho chủ tài khoản qua kênh liên hệ đã đăng ký (ứng dụng, số điện thoại hoặc email nếu có), nêu rõ lý do, điều khoản bị vi phạm và hướng dẫn cách phản hồi hoặc khắc phục để xem xét mở lại tài khoản. Trường hợp pháp luật hoặc cơ quan có thẩm quyền yêu cầu không được thông báo thì thực hiện theo yêu cầu đó.",
      "Việc xử lý tài khoản không xóa nghĩa vụ đối soát, hoàn trả tiền, giao hàng hoặc cung cấp thông tin theo yêu cầu hợp pháp của cơ quan có thẩm quyền.",
    ],
  ),
  LegalPolicySection(
    title: "13. Dữ liệu cá nhân và bảo mật",
    paragraphs: <String>[
      "Việc thu thập và xử lý số điện thoại, thông tin hồ sơ, địa chỉ, vị trí, lịch sử đơn, số dư phí dịch vụ, dữ liệu nạp và hoàn phí, tài khoản ngân hàng và dữ liệu cần thiết khác được giải thích trong Chính sách quyền riêng tư công bố riêng.",
      "Nền tảng phải áp dụng các biện pháp bảo vệ phù hợp, thông báo các nội dung bắt buộc và thực hiện quyền của chủ thể dữ liệu theo pháp luật Việt Nam. Những mục đích xử lý cần sự đồng ý riêng không mặc nhiên được chấp thuận chỉ bằng cách đồng ý Điều khoản sử dụng.",
      "Người dùng không được sử dụng dữ liệu cá nhân thấy trong đơn hàng để quảng cáo, quấy rối hoặc thực hiện hoạt động ngoài phạm vi giao dịch được phép.",
    ],
  ),
  LegalPolicySection(
    title: "14. Khóa, khôi phục và yêu cầu xóa tài khoản",
    paragraphs: <String>[
      "Để yêu cầu xóa tài khoản và dữ liệu, hãy làm theo quy trình xác minh bằng mã OTP trong ứng dụng. Xác nhận bằng mật khẩu trên trang xóa tài khoản chỉ khóa đăng nhập và đăng xuất các thiết bị. Thao tác này không xóa dữ liệu.",
      "Hồ sơ đơn hàng, đối soát, hóa đơn/chứng từ và thông tin phục vụ tranh chấp có thể cần được lưu theo thời hạn pháp luật yêu cầu; các dữ liệu không còn căn cứ xử lý phải được xử lý theo quyền của người dùng và pháp luật áp dụng.",
      "Tài khoản đang còn đơn hoặc tiền chưa đối soát được giải quyết theo quy trình công bố; yêu cầu xóa không làm mất quyền nhận tiền hoặc nghĩa vụ thanh toán của các bên.",
      "Khi tài khoản bị khóa hoặc chấm dứt hợp tác, chủ quán và shipper vẫn có quyền yêu cầu 11Local gửi lại bản sao điều khoản đã đồng ý, hóa đơn hoặc chứng từ phí dịch vụ và biên bản đối soát công nợ, bằng cách gửi yêu cầu qua 11foodship@gmail.com hoặc Zalo 0819 111 247. 11Local phản hồi trong vòng 5 ngày làm việc.",
    ],
  ),
  LegalPolicySection(
    title: "15. Cập nhật và hiệu lực điều khoản",
    paragraphs: <String>[
      "Mỗi phiên bản có mã và ngày cập nhật riêng. Khi thay đổi nội dung quan trọng, nền tảng sẽ công bố phiên bản mới, thông báo thời điểm áp dụng và xin lại sự đồng ý khi cần thiết theo pháp luật.",
      "Việc đồng ý được ghi nhận theo phiên bản và thời điểm trên hệ thống; giao dịch đã phát sinh được xử lý theo điều kiện áp dụng tại thời điểm giao dịch và các quy định pháp luật bắt buộc.",
      "Bản đang hiển thị có hiệu lực đối với người dùng chấp thuận phiên bản này; các phiên bản đã đồng ý trước đó được lưu để đối chiếu lịch sử.",
    ],
  ),
  LegalPolicySection(
    title: "16. Giải quyết tranh chấp và liên hệ",
    paragraphs: <String>[
      "Khi có tranh chấp, các bên ưu tiên cung cấp thông tin và đối thoại qua kênh hỗ trợ chính thức; trường hợp không giải quyết được có quyền sử dụng các phương thức theo pháp luật Việt Nam và yêu cầu cơ quan có thẩm quyền xử lý.",
      "Bạn có thể nhắn riêng qua mục Góp ý trong ứng dụng. Nếu chưa có tài khoản hoặc không thể đăng nhập, hãy liên hệ qua Zalo 0819 111 247 hoặc Messenger m.me/11foodship. Không đăng công khai thông tin đơn hàng hoặc thông tin ngân hàng. Quyền khiếu nại và yêu cầu bồi thường của bạn được bảo đảm theo pháp luật.",
    ],
  ),
];
const List<LegalPolicySection> kPrivacyPolicySections = <LegalPolicySection>[
  LegalPolicySection(
    title: "1. Đơn vị xử lý và phạm vi",
    paragraphs: <String>[
      "Đơn vị vận hành 11Food và 11Ship quyết định mục đích và cách xử lý dữ liệu cá nhân để cung cấp dịch vụ kết nối. Trong chính sách này, “chúng tôi” chỉ đơn vị vận hành đó.",
      "Chính sách này áp dụng khi bạn đăng ký trên web, dùng 11Food để đặt món hoặc quản lý quán, dùng 11Ship để nhận và giao đơn, hoặc liên hệ hỗ trợ. Mục 8 hướng dẫn bạn thực hiện quyền đối với dữ liệu. Mục 12 nêu cách liên hệ kể cả khi bạn chưa có tài khoản.",
    ],
  ),
  LegalPolicySection(
    title: "2. Những dữ liệu có thể được xử lý",
    paragraphs: <String>[
      "Dữ liệu tài khoản có thể gồm họ tên, số điện thoại, email, ảnh đại diện, mật khẩu đã băm, thông tin xác minh OTP, vai trò, trạng thái tài khoản, phiên đăng nhập và thông tin thiết bị cần thiết để bảo mật.",
      "Khách hàng/đơn hàng: tên và số liên lạc của người nhận, địa chỉ, điểm ghim trên bản đồ, món đã chọn, ghi chú, phí, trạng thái, thời điểm, phương thức thanh toán và lịch sử giao nhận.",
      "Chủ quán: thông tin liên hệ, địa chỉ và vị trí quán, thực đơn, hình ảnh, giờ nhận đơn, hồ sơ xét duyệt và dữ liệu phục vụ quản trị đơn. Tên, địa chỉ, hình ảnh, thực đơn và thông tin liên hệ mà quán công khai có thể được người xem trang quán nhìn thấy.",
      "Shipper: hồ sơ cá nhân, biển số xe, trạng thái nhận đơn, địa điểm lấy/giao, vị trí phục vụ ghép đơn và theo dõi giao hàng, thông tin tài khoản ngân hàng khi cần đối soát và thanh toán.",
      "Để kiểm tra phí dịch vụ của quán và shipper, chúng tôi ghi nhận số dư, khoản nạp, phí đã trừ, khoản chờ xử lý và yêu cầu nhận lại số dư. Dữ liệu chuyển khoản có thể gồm mã giao dịch, số tiền, thời điểm, nội dung chuyển khoản và thông tin ngân hàng cần thiết để đối chiếu hoặc hoàn trả.",
      "Khi bạn chọn lấy hóa đơn điện tử khi nạp tiền, chúng tôi lưu tên, địa chỉ, số định danh cá nhân hoặc mã số thuế và email (nếu có) bạn nhập, dùng để xuất hóa đơn và điền sẵn cho lần nạp sau. Các thông tin này được gửi cho nhà cung cấp dịch vụ hóa đơn điện tử (SePay) để xuất hóa đơn. Bản chúng tôi lưu được xóa khi việc xóa tài khoản của bạn hoàn tất; hóa đơn đã xuất ở nhà cung cấp không bị xóa theo.",
      "Dữ liệu hỗ trợ có thể gồm tin nhắn trong đơn, đánh giá, hình ảnh đính kèm phản ánh, thông báo và lịch sử đồng ý theo phiên bản.",
      "An ninh hệ thống: nhật ký thao tác, sự kiện đăng nhập, mã nhận dạng thiết bị và thông tin kỹ thuật cần thiết để phát hiện truy cập trái phép, chống gian lận, kiểm toán và khắc phục sự cố.",
    ],
  ),
  LegalPolicySection(
    title: "3. Mục đích và căn cứ xử lý",
    paragraphs: <String>[
      "Chúng tôi dùng thông tin tài khoản và thiết bị để đăng nhập, xác minh vai trò, bảo vệ tài khoản và phòng chống gian lận. Thông tin đơn hàng giúp các bên báo giá, kết nối, liên lạc, giao nhận và xử lý phản ánh.",
      "Chúng tôi ghi nhận giá trị hàng hóa, cước và số tiền thu hộ (COD) để các bên kiểm tra đơn và giải quyết sai lệch. Những dữ liệu này không xác nhận việc nền tảng nhận tiền. Chúng tôi dùng dữ liệu nạp, trừ và hoàn phí để xác định số dư phí dịch vụ, lập chứng từ và thực hiện nghĩa vụ kế toán, thuế.",
      "Dữ liệu được xử lý khi có sự đồng ý của bạn hoặc trong trường hợp pháp luật cho phép xử lý không cần sự đồng ý, trong phạm vi cần thiết cho mục đích tương ứng.",
      "Những mục đích không cần thiết để cung cấp dịch vụ như tiếp thị, cá nhân hóa tùy chọn hoặc chia sẻ cho quảng cáo phải được thông báo và, khi pháp luật yêu cầu, có lựa chọn đồng ý riêng. Không xem việc tích Điều khoản sử dụng là sự đồng ý cho mọi mục đích xử lý dữ liệu.",
    ],
  ),
  LegalPolicySection(
    title: "4. Dữ liệu vị trí và tính riêng tư khi giao hàng",
    paragraphs: <String>[
      "Khách hàng có thể cấp quyền hoặc tự chọn điểm giao trên bản đồ. Chủ quán có thể ghim vị trí quán. Shipper có thể cấp quyền vị trí khi bật nhận đơn hoặc đang thực hiện giao hàng để nền tảng ghép đơn, tính quãng đường, chỉ đường và cập nhật tiến trình.",
      "Vị trí từ dịch vụ định vị là dữ liệu cá nhân nhạy cảm. Khi shipper bật nhận đơn hoặc đang giao hàng, vị trí có thể tiếp tục được cập nhật khi ứng dụng chạy nền nếu thiết bị và quyền đã cấp cho phép. Bạn có thể đổi quyền trong cài đặt thiết bị. Tắt quyền có thể làm gián đoạn ghép đơn, chỉ đường hoặc cập nhật hành trình.",
      "Người có liên kết theo dõi đơn có thể thấy tiến độ và phần vị trí được chia sẻ. Chỉ gửi liên kết cho người liên quan. Việc lộ liên kết, địa chỉ hoặc số điện thoại có thể khiến bạn bị theo dõi, làm phiền hoặc bị giả mạo liên hệ.",
    ],
  ),
  LegalPolicySection(
    title: "5. Chia sẻ dữ liệu và nhà cung cấp dịch vụ",
    paragraphs: <String>[
      "Trong một đơn hàng, quán, khách và shipper chỉ được tiếp cận những thông tin cần thiết để xác nhận, chuẩn bị, giao, nhận và xử lý sự cố của đơn. Thông tin tài khoản ngân hàng của shipper không được công khai cho khách hàng hoặc quán.",
      "Nhân sự được phân quyền chỉ được tiếp cận dữ liệu cần cho công việc. Các nhà cung cấp dịch vụ kỹ thuật có thể xử lý số điện thoại để gửi OTP, tọa độ để hiển thị bản đồ, mã thiết bị để gửi thông báo hoặc dữ liệu cần thiết để lưu trữ và vận hành hệ thống. Ngân hàng và bên hỗ trợ đối chiếu giao dịch có thể xử lý thông tin chuyển khoản phí dịch vụ.",
      "Khi bạn mở Messenger hoặc Zalo, dịch vụ đó xử lý nội dung bạn gửi theo chính sách riêng. Để hỏi về bên xử lý, nơi lưu trữ hoặc việc chuyển dữ liệu ra nước ngoài, hãy liên hệ theo mục 12. Việc chuyển dữ liệu ra nước ngoài phải tuân thủ pháp luật Việt Nam.",
      "Nền tảng chỉ cung cấp dữ liệu cho cơ quan có thẩm quyền theo yêu cầu hợp pháp. Không sử dụng thông tin nhận từ đơn hàng để bán, phát tán hoặc phục vụ mục đích trái pháp luật.",
    ],
  ),
  LegalPolicySection(
    title: "6. Biện pháp bảo vệ và xử lý sự cố",
    paragraphs: <String>[
      "Áp dụng các biện pháp kỹ thuật và tổ chức phù hợp như giới hạn quyền truy cập, bảo vệ phiên đăng nhập, băm mật khẩu, kiểm soát thao tác tài chính và lưu vết hoạt động quản trị. Biện pháp bảo mật thực tế sẽ được kiểm thử và rà soát theo mức độ rủi ro.",
      "Không có hệ thống nào tuyệt đối không có rủi ro. Khi phát hiện sự cố ảnh hưởng dữ liệu cá nhân, đơn vị vận hành sẽ đánh giá, khắc phục và thông báo cho cá nhân/cơ quan có thẩm quyền theo thời hạn và nội dung pháp luật áp dụng, đặc biệt với dữ liệu vị trí.",
      "Người dùng cần bảo vệ mật khẩu, OTP và thiết bị; thông báo kịp thời nếu nghi ngờ tài khoản bị chiếm dụng.",
    ],
  ),
  LegalPolicySection(
    title: "7. Lưu trữ, thời hạn và xóa dữ liệu",
    paragraphs: <String>[
      "Thông tin hồ sơ được lưu trong thời gian cần để duy trì tài khoản. Dữ liệu đơn, phí dịch vụ và lịch sử đồng ý được giữ để thực hiện giao dịch, xử lý khiếu nại và đáp ứng nghĩa vụ lưu trữ theo luật. Bạn có thể hỏi thời hạn lưu của từng loại dữ liệu qua kênh ở mục 12.",
      "Khi người dùng yêu cầu xóa tài khoản, hệ thống xử lý quyền đăng nhập và dữ liệu không còn căn cứ lưu giữ; hồ sơ đơn, tài chính, khiếu nại hoặc chứng từ có nghĩa vụ bảo lưu sẽ được giữ theo phạm vi/thời hạn pháp luật cho phép và hạn chế truy cập.",
      "Hết thời hạn lưu hoặc mục đích xử lý, dữ liệu phải được xóa, hủy hoặc áp dụng biện pháp khác theo pháp luật. Việc rút lại đồng ý không tự động xóa những dữ liệu vẫn phải lưu trên căn cứ pháp luật độc lập.",
    ],
  ),
  LegalPolicySection(
    title: "8. Quyền của người có dữ liệu",
    paragraphs: <String>[
      "Người dùng có thể yêu cầu biết, truy cập, xem, chỉnh sửa, cung cấp bản sao, rút lại sự đồng ý, phản đối hoặc hạn chế xử lý, yêu cầu xóa dữ liệu và các quyền khác trong phạm vi, điều kiện và thời hạn pháp luật quy định.",
      "Để xem hoặc sửa họ tên hiển thị, mở Tài khoản → Thông tin cá nhân. Với dữ liệu khác, hãy dùng kênh ở mục 12, nêu dữ liệu cần xem hoặc sửa và mã đơn nếu liên quan. Chúng tôi có thể yêu cầu xác minh danh tính trước khi cung cấp hoặc thay đổi dữ liệu.",
      "Để yêu cầu xóa dữ liệu tài khoản, dùng quy trình xác minh OTP trong ứng dụng. Khóa tài khoản bằng mật khẩu trên web chỉ ngăn đăng nhập và kết thúc các phiên đang mở. Nếu không truy cập được tài khoản, bạn vẫn có thể liên hệ theo mục 12.",
    ],
  ),
  LegalPolicySection(
    title: "9. Sự đồng ý và lựa chọn riêng",
    paragraphs: <String>[
      "Khi đăng ký, bạn có thể đọc cả hai văn bản trước khi xác nhận. Việc chấp thuận điều khoản không đồng nghĩa với việc bạn đồng ý cho mọi mục đích sử dụng dữ liệu.",
      "Với hoạt động cần sự đồng ý riêng, chúng tôi sẽ nêu rõ mục đích và xin ý kiến trước khi xử lý. Bạn có thể rút lại sự đồng ý hoặc yêu cầu hạn chế xử lý qua kênh ở mục 12. Hãy nêu rõ mục đích hoặc loại dữ liệu liên quan. Việc rút lại sự đồng ý không ảnh hưởng đến tính hợp pháp của hoạt động xử lý đã diễn ra trước đó.",
      "Bạn vẫn có thể sử dụng các chức năng không phụ thuộc vào dữ liệu mà bạn từ chối cung cấp.",
    ],
  ),
  LegalPolicySection(
    title: "10. Dữ liệu của người chưa thành niên",
    paragraphs: <String>[
      "Việc tạo tài khoản, xử lý dữ liệu của người chưa thành niên và giao dịch liên quan phải đáp ứng yêu cầu về độ tuổi và sự đồng ý của chủ thể hoặc người đại diện theo pháp luật khi cần thiết.",
      "Khi cần xác minh quyền đại diện, chúng tôi sẽ yêu cầu thông tin phù hợp trước khi xử lý yêu cầu liên quan đến trẻ em.",
    ],
  ),
  LegalPolicySection(
    title: "11. Cập nhật chính sách và phiên bản",
    paragraphs: <String>[
      "Khi thay đổi mục đích hoặc cách xử lý dữ liệu quan trọng, hệ thống công khai phiên bản mới, thời điểm áp dụng và gửi thông báo phù hợp; nếu pháp luật yêu cầu, xin lại đồng ý trước khi xử lý theo mục đích mới.",
      "Các lần đồng ý, nếu có, được lưu theo thời điểm và phiên bản chính sách tương ứng. Phiên bản này áp dụng cho người dùng chấp thuận chính sách mới, không xóa lịch sử chấp thuận các phiên bản trước đó.",
    ],
  ),
  LegalPolicySection(
    title: "12. Liên hệ và giải quyết khiếu nại về dữ liệu",
    paragraphs: <String>[
      "Bạn có thể nhắn riêng qua mục Góp ý trong ứng dụng, Zalo 0819 111 247 hoặc Messenger m.me/11foodship. Khi phản ánh việc sử dụng dữ liệu, hãy nêu sự việc, thời điểm và yêu cầu của bạn. Không gửi mật khẩu, OTP, mã PIN hoặc ảnh chứng từ chưa che thông tin không liên quan.",
      "Chúng tôi tiếp nhận yêu cầu, xác minh thông tin cần thiết, kiểm tra việc xử lý dữ liệu và thông báo kết quả hoặc lý do chưa thể đáp ứng trong thời hạn luật định.",
      "Người dùng có quyền khiếu nại hoặc yêu cầu cơ quan nhà nước có thẩm quyền xử lý theo pháp luật Việt Nam nếu cho rằng dữ liệu của mình bị sử dụng trái quy định.",
    ],
  ),
];
