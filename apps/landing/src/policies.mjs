const PENDING = '[Đang cập nhật]';

const section = (id, title, paragraphs) => ({ id, title, paragraphs });

export const policyPages = ({ email, phone }) => [
  {
    path: '/quy-che-hoat-dong/',
    key: 'rules',
    label: 'Quy chế hoạt động',
    title: 'Quy chế hoạt động',
    heading: 'Quyền và nghĩa vụ các bên / Quy chế hoạt động',
    desc: 'Quy chế hoạt động, quyền và nghĩa vụ của khách hàng, chủ quán, shipper và đơn vị vận hành 11Food, 11Ship.',
    sections: [
      section('pham-vi', '1. Phạm vi áp dụng và đơn vị vận hành', [
        'Quy chế này áp dụng cho khách hàng, chủ quán và người giao hàng (shipper). 11Food giúp khách đặt món tại các quán. 11Ship kết nối người cần giao hàng với shipper.',
        'Chủ quán tự đặt giá, xác nhận đơn và chịu trách nhiệm về món bán. Shipper tự chọn nhận hoặc từ chối đơn và chịu trách nhiệm giao nhận đối với đơn đã nhận.',
        'Đơn vị vận hành 11Food và 11Ship cung cấp dịch vụ kết nối, ghi nhận thông tin đơn và hỗ trợ giải quyết khiếu nại. Đơn vị vận hành chỉ thu phí dịch vụ nền tảng từ quán và shipper theo Chính sách về giá. Mỗi bên vẫn phải thực hiện các nghĩa vụ của mình theo pháp luật.',
      ]),
      section('khach-hang', '2. Quyền và trách nhiệm của khách hàng', [
        'Khách hàng có quyền xem thông tin cửa hàng, món ăn, giá, phí vận chuyển và các khoản thanh toán trước khi xác nhận đơn; theo dõi trạng thái đơn và gửi yêu cầu hỗ trợ khi giao dịch phát sinh sai sót.',
        'Khách hàng có trách nhiệm kiểm tra món, số lượng, địa chỉ, số điện thoại nhận hàng và thông tin thanh toán; phối hợp nhận hàng theo thời gian được thông báo. Không cố ý đặt đơn giả, yêu cầu giao hàng trái pháp luật hoặc đưa thông tin gây nhầm lẫn.',
        'Khi món ăn không đúng thông tin đã xác nhận, thiếu hàng, giao nhầm hoặc có vấn đề khác, khách hàng có quyền khiếu nại và yêu cầu phương án khắc phục theo pháp luật và chứng cứ giao dịch.',
      ]),
      section('chu-quan', '3. Quyền và trách nhiệm của chủ quán', [
        'Chủ quán phải công bố chính xác tên, địa chỉ, thông tin liên hệ, thực đơn, giá, tình trạng bán hàng, thành phần/cảnh báo cần thiết và các thông tin pháp luật yêu cầu. Chủ quán chịu trách nhiệm về nguồn gốc, chất lượng và an toàn thực phẩm của món ăn mình cung cấp.',
        'Chủ quán tiếp nhận, xác nhận, chuẩn bị và bàn giao đơn theo trạng thái được ghi nhận; thông báo kịp thời khi hết món, chậm chuẩn bị hoặc không thể phục vụ. Không quảng cáo sai, tăng giá ngoài đơn được xác nhận hoặc lợi dụng dữ liệu khách để sử dụng trái mục đích.',
        'Chủ quán được xem các giao dịch thuộc phạm vi quản lý, đối soát tiền hàng và phí có liên quan, phản hồi khiếu nại và yêu cầu xem xét quyết định hạn chế quyền quản lý.',
        `Chủ quán có quyền yêu cầu xuất dữ liệu giao dịch của quán (đơn hàng, đối soát, phí dịch vụ) bằng cách gửi yêu cầu qua ${email} hoặc Zalo ${phone}. 11Local cung cấp bản xuất dữ liệu trong vòng 5 ngày làm việc kể từ khi nhận đủ yêu cầu.`,
      ]),
      section('shipper', '4. Quyền và trách nhiệm của shipper', [
        'Shipper có quyền quyết định bật/tắt nhận đơn và tiếp nhận đơn trong phạm vi điều kiện tài khoản. Khi đã nhận đơn, shipper cần thực hiện đúng điểm lấy/giao, xác nhận trạng thái trung thực, bảo quản hàng phù hợp và tuân thủ quy định giao thông.',
        'Shipper không được tự ý thêm phí, giữ hàng, thu vượt số tiền đã được xác nhận, trao đổi thông tin cá nhân của khách/quán ngoài mục đích giao hàng hoặc giả mạo trạng thái hoàn thành.',
        'Khi không liên lạc được người nhận, xảy ra tai nạn, thất lạc, hư hại hoặc có tranh chấp thanh toán, shipper phải thông báo và phối hợp theo quy trình hỗ trợ của hệ thống; có quyền cung cấp bằng chứng và khiếu nại quyết định xử lý.',
      ]),
      section('du-lieu', '5. Vị trí, trao đổi và dữ liệu cá nhân', [
        'Ứng dụng có thể sử dụng vị trí khi người dùng chủ động cấp quyền để tìm địa điểm, ghim địa chỉ, ghép đơn, định tuyến hoặc thực hiện giao nhận. Việc thu thập và chia sẻ vị trí cần phù hợp mục đích, trạng thái hoạt động và Chính sách quyền riêng tư.',
        'Tin nhắn, ảnh, nhận xét và thông báo về đơn chỉ được sử dụng cho mục đích giao dịch và hỗ trợ; nghiêm cấm quấy rối, lừa đảo, đăng nội dung trái pháp luật hoặc tiết lộ dữ liệu của người khác.',
        'Người dùng không được sử dụng dữ liệu cá nhân thấy trong đơn hàng để quảng cáo, quấy rối hoặc thực hiện hoạt động ngoài phạm vi giao dịch được phép.',
      ]),
      section('cap-nhat', '6. Cập nhật và giải quyết tranh chấp', [
        'Khi thay đổi nội dung quan trọng, nền tảng sẽ công bố phiên bản mới, thông báo thời điểm áp dụng và xin lại sự đồng ý khi cần thiết theo pháp luật.',
        'Khi có tranh chấp, các bên ưu tiên cung cấp thông tin và đối thoại qua kênh hỗ trợ chính thức; trường hợp không giải quyết được có quyền sử dụng các phương thức theo pháp luật Việt Nam và yêu cầu cơ quan có thẩm quyền xử lý.',
      ]),
    ],
  },
  {
    path: '/giai-quyet-khieu-nai/',
    key: 'complaint',
    label: 'Giải quyết khiếu nại',
    title: 'Giải quyết khiếu nại',
    heading: 'Tiếp nhận và giải quyết khiếu nại',
    desc: 'Cách gửi phản ánh, khiếu nại và thời hạn phản hồi của 11Food, 11Ship.',
    sections: [
      section('cach-gui', '1. Cách gửi phản ánh', [
        'Để báo sự cố, chọn Gửi phản ánh trong đơn nếu có hoặc nhắn riêng qua mục Góp ý. Nêu mã đơn, thời điểm, vấn đề và cách bạn muốn được hỗ trợ.',
        `Nếu chưa có tài khoản hoặc không thể đăng nhập, hãy liên hệ qua hotline ${phone}, Zalo ${phone}, Messenger m.me/11foodship hoặc email ${email}.`,
        'Không đăng công khai thông tin đơn hàng hoặc thông tin ngân hàng. Không gửi mật khẩu, OTP, mã PIN hoặc ảnh chứng từ chưa che thông tin không liên quan.',
      ]),
      section('thoi-han', '2. Tiếp nhận và thời hạn phản hồi', [
        'Nền tảng tiếp nhận, đối chiếu với các bên liên quan và phản hồi trong vòng 5 ngày làm việc. Bạn có thể bổ sung chứng cứ hoặc yêu cầu xem xét lại kết quả.',
        'Mọi phản ánh do nhân viên xử lý.',
      ]),
      section('phuong-an', '3. Phương án khắc phục', [
        'Với đơn sai, thiếu, không giao được, thất lạc hoặc hư hại, nền tảng tiếp nhận phản ánh và phối hợp các bên xác minh. Hoàn tiền, giao bù hoặc bồi thường được xác định theo trách nhiệm, chứng cứ, thỏa thuận hợp pháp và quy định bảo vệ người tiêu dùng.',
        'Không điều khoản nào được hiểu là miễn trừ trách nhiệm bắt buộc hoặc hạn chế các quyền khiếu nại, yêu cầu bồi thường được pháp luật bảo vệ.',
      ]),
      section('tranh-chap', '4. Khi chưa giải quyết được', [
        'Các bên ưu tiên cung cấp thông tin và đối thoại qua kênh hỗ trợ chính thức; trường hợp không giải quyết được có quyền sử dụng các phương thức theo pháp luật Việt Nam và yêu cầu cơ quan có thẩm quyền xử lý.',
      ]),
    ],
  },
  {
    path: '/chinh-sach-gia/',
    key: 'price',
    label: 'Chính sách về giá',
    title: 'Chính sách về giá',
    heading: 'Chính sách về giá',
    desc: 'Giá món, phí giao hàng, thuế, phí dịch vụ và phí nền tảng trên 11Food, 11Ship.',
    sections: [
      section('hien-trang', '1. Hiện trạng thu phí', [
        'Hiện nền tảng chưa thu Phí nền tảng của quán và shipper.',
        'Phí nền tảng chỉ được thu kể từ thời điểm nền tảng công bố; trước đó dịch vụ được miễn phí nền tảng.',
        `Ngày bắt đầu thu phí: ${PENDING}`,
      ]),
      section('gia-ban', '2. Giá bán, phí giao hàng và tiền tip', [
        'Giá món ăn do chủ quán công bố. Phí giao hàng được tính theo chính sách đang áp dụng và hiển thị trước khi người dùng xác nhận nghĩa vụ thanh toán; trường hợp chưa có báo giá phải thể hiện rõ trạng thái chưa xác định, không được hiểu là miễn phí.',
        'Tiền tip là khoản tự nguyện nếu tính năng được cung cấp. Mọi khoản điều chỉnh giá, phí hoặc nội dung đơn sau khi xác nhận cần có căn cứ và sự chấp thuận phù hợp của bên có nghĩa vụ trả tiền.',
      ]),
      section('thue', '3. Thuế', [
        `Thông tin về thuế áp dụng cho giá và phí: ${PENDING}`,
      ]),
      section('phi-nen-tang', '4. Phí nền tảng', [
        'Phí nền tảng áp dụng cho quán và shipper theo biểu phí được công bố cho từng bên. Bạn có thể kiểm tra khoản phí đã trừ trong lịch sử giao dịch. Phí nền tảng này tách riêng với giá món, cước giao hàng và tiền tip.',
        `Biểu phí: ${PENDING}`,
      ]),
      section('phi-dich-vu', '5. Phí dịch vụ', [
        'Mục Phí dịch vụ của quán và shipper ghi nhận số dư trả trước để trừ phí nền tảng; đây không phải ví điện tử. Mỗi tài khoản chỉ dùng số dư để trả phí nền tảng của chính mình. Bạn không thể chuyển số dư sang tài khoản khác, mua hàng, trả tiền hàng hoặc trả cước giao hàng bằng số dư này.',
      ]),
    ],
  },
  {
    path: '/thanh-toan-hoan-tien/',
    key: 'payment',
    label: 'Thanh toán và hoàn tiền',
    title: 'Thanh toán và hoàn tiền',
    heading: 'Chính sách thanh toán và hoàn tiền',
    desc: 'Cách thanh toán đơn, tiền thu hộ, Phí dịch vụ, Yêu cầu hoàn và hoàn tiền trên 11Food, 11Ship.',
    sections: [
      section('thanh-toan', '1. Thanh toán đơn và tiền thu hộ (COD)', [
        'Khách trả tiền hàng và cước giao hàng trực tiếp cho bên nhận tiền theo thỏa thuận của đơn. Nếu shipper nhận tiền thu hộ (COD), shipper có trách nhiệm đối chiếu và giao lại tiền cho quán hoặc người gửi theo thỏa thuận. 11Food và 11Ship không nhận, giữ hoặc chuyển các khoản này thay các bên.',
        'Số tiền hiển thị trên đơn giúp người giao và người nhận kiểm tra số tiền cần thanh toán. Hãy kiểm tra người nhận tiền và lưu chứng từ khi thanh toán. Trạng thái đơn chỉ phản ánh tiến trình giao nhận.',
      ]),
      section('phi-dich-vu', '2. Phí dịch vụ và Phí nền tảng', [
        'Hiện nền tảng chưa thu Phí nền tảng.',
        'Khoản nạp được ghi nhận sau khi đối chiếu giao dịch. Phí nền tảng của quán được ghi theo từng đơn hoàn tất và tất toán theo kỳ tháng; shipper trả phí nền tảng từ số dư đã nạp trước. Phí, khoản tạm giữ, khoản nợ phí (nếu có) và điều chỉnh được thể hiện theo điều kiện áp dụng cho từng vai trò. Khi đơn bị hủy hoặc phí bị trừ sai, hãy gửi mã đơn hoặc mã giao dịch để kiểm tra và điều chỉnh nếu có sai lệch.',
        'Quán có thể có khoản nợ phí nền tảng phát sinh theo từng đơn hoàn tất và tất toán theo kỳ tháng. Nền tảng có thể đặt mức nợ phí tối đa; khi khoản nợ chưa tất toán vượt mức đó, quán có thể tạm thời không nhận thêm đơn cho đến khi nạp phí dịch vụ hoặc tất toán xong. Khi nền tảng áp dụng thu phí, khoản nạp của quán được trừ vào khoản nợ phí tồn trước, phần còn lại ghi vào Số dư phí dịch vụ.',
      ]),
      section('yeu-cau-hoan', '3. Yêu cầu hoàn số dư', [
        'Chức năng Yêu cầu hoàn dùng để yêu cầu hoàn lại số dư chưa dùng đủ điều kiện. Quán có thể yêu cầu hoàn phần còn khả dụng sau khi tính phí và các yêu cầu đang chờ. Số dư khuyến mãi của quán không được quy đổi thành tiền. Shipper có thể yêu cầu hoàn số dư khi dừng hoạt động, sau khi hoàn tất các đơn và khoản đang chờ xử lý. Các quyền hoàn trả theo pháp luật vẫn được bảo đảm.',
        `Thời hạn xử lý Yêu cầu hoàn: ${PENDING}`,
      ]),
      section('huy-hoan', '4. Hủy đơn, hoàn tiền và bồi thường', [
        'Quyền hủy đơn phụ thuộc vào trạng thái thực hiện, việc quán đã chuẩn bị hàng, shipper đã nhận việc, nguyên nhân hủy và pháp luật áp dụng. Chi phí hợp lệ có thể phát sinh phải được công khai trước khi người dùng xác nhận hủy, khi việc công khai đó là cần thiết.',
        'Với đơn sai, thiếu, không giao được, thất lạc hoặc hư hại, nền tảng tiếp nhận phản ánh và phối hợp các bên xác minh. Hoàn tiền, giao bù hoặc bồi thường được xác định theo trách nhiệm, chứng cứ, thỏa thuận hợp pháp và quy định bảo vệ người tiêu dùng.',
      ]),
    ],
  },
  {
    path: '/dieu-kien-han-che-dich-vu/',
    key: 'limits',
    label: 'Điều kiện và hạn chế',
    title: 'Điều kiện và hạn chế dịch vụ',
    heading: 'Điều kiện và hạn chế cung cấp dịch vụ',
    desc: 'Điều kiện sử dụng, phạm vi phục vụ, hành vi bị cấm và biện pháp hạn chế trên 11Food, 11Ship.',
    sections: [
      section('pham-vi', '1. Phạm vi phục vụ', [
        '11 tập trung cung cấp dịch vụ tại Cao Bằng. Phạm vi phục vụ và khả năng nhận đơn được xác định theo vị trí thực tế, hiển thị trực tiếp trên ứng dụng.',
        'Tình trạng nhận đơn của quán, khả năng có shipper và phạm vi phục vụ có thể ảnh hưởng đến việc thực hiện đơn.',
      ]),
      section('tai-khoan', '2. Điều kiện tài khoản và vai trò', [
        'Người dùng cần cung cấp thông tin đúng sự thật, dùng số điện thoại thuộc quyền sử dụng hợp pháp và giữ bí mật mật khẩu, mã OTP. Một số điện thoại gắn với một tài khoản; tài khoản có thể được cấp nhiều vai trò theo các điều kiện vận hành.',
        'Đăng ký, khôi phục tài khoản hoặc một số thao tác nhạy cảm có thể yêu cầu xác minh bằng SMS OTP. Không chia sẻ OTP cho bất kỳ ai, kể cả người tự xưng là nhân viên hỗ trợ.',
        'Việc lập tài khoản không tự động cấp quyền mở quán hoặc nhận đơn giao hàng. Chủ quán và shipper chỉ được sử dụng vai trò tương ứng khi đáp ứng điều kiện và được hệ thống cấp quyền.',
      ]),
      section('kiem-duyet', '3. Kiểm duyệt món', [
        'Món mới và nội dung chỉnh sửa của món (tên, ảnh, mô tả) phải qua bước kiểm duyệt của 11Food trước khi hiển thị công khai. Việc kiểm duyệt có thể thực hiện tự động theo danh sách từ khóa và/hoặc do 11Food xem xét trực tiếp.',
        '11Food có quyền từ chối hoặc gỡ món vi phạm pháp luật, thuộc nhóm hàng cấm, có nội dung sai sự thật hoặc gây hiểu nhầm, kèm thông báo lý do cho chủ quán. Chủ quán có thể chỉnh sửa và gửi lại để được xem xét.',
      ]),
      section('vi-pham', '4. Hành vi bị cấm và biện pháp xử lý', [
        'Cấm gian lận đơn hàng, giả mạo danh tính, tạo nhiều tài khoản nhằm trục lợi, thao túng đánh giá, sử dụng ứng dụng để kinh doanh hàng cấm, tấn công hệ thống, khai thác dữ liệu trái phép hoặc xâm phạm quyền lợi bên khác.',
        'Khi có căn cứ vi phạm hoặc rủi ro bảo mật, hệ thống có thể cảnh báo, tạm hạn chế tính năng, khóa quyền vai trò hoặc tài khoản ở mức độ phù hợp. Người bị xử lý có quyền biết lý do trong phạm vi pháp luật cho phép và gửi yêu cầu xem xét.',
        'Khi tạm khóa hoặc hạn chế tài khoản, 11Local không khóa im lặng: 11Local thông báo cho chủ tài khoản qua kênh liên hệ đã đăng ký (ứng dụng, số điện thoại hoặc email nếu có), nêu rõ lý do, điều khoản bị vi phạm và hướng dẫn cách phản hồi hoặc khắc phục để xem xét mở lại tài khoản. Trường hợp pháp luật hoặc cơ quan có thẩm quyền yêu cầu không được thông báo thì thực hiện theo yêu cầu đó.',
      ]),
    ],
  },
  {
    path: '/giao-hang-cham-dut-dich-vu/',
    key: 'delivery',
    label: 'Giao hàng và chấm dứt',
    title: 'Giao hàng và chấm dứt dịch vụ',
    heading: 'Chính sách giao hàng/cung cấp và chấm dứt dịch vụ',
    desc: 'Quy trình giao hàng, cung cấp dịch vụ, khóa và chấm dứt tài khoản trên 11Food, 11Ship.',
    sections: [
      section('tao-don', '1. Tạo đơn và thực hiện giao hàng', [
        'Đơn hàng hoặc yêu cầu giao trực tiếp được hình thành trên cơ sở thông tin và các bước xác nhận hiển thị trong ứng dụng. Tình trạng nhận đơn của quán, khả năng có shipper và phạm vi phục vụ có thể ảnh hưởng đến việc thực hiện đơn.',
        'Khách, chủ quán và shipper được thông báo các trạng thái liên quan đến vai trò của mình. Thời hạn xử lý và trường hợp đơn hết hiệu lực hoặc bị hủy theo các mốc thời gian được hiển thị trong ứng dụng tại thời điểm giao dịch.',
        'Các bên có trách nhiệm kiểm tra thông tin trước khi xác nhận; bằng chứng trạng thái, thời gian và trao đổi về đơn được dùng để phục vụ đối soát và xử lý tranh chấp theo pháp luật.',
      ]),
      section('khoa-xoa', '2. Khóa và xóa tài khoản', [
        'Để yêu cầu xóa tài khoản và dữ liệu, hãy làm theo quy trình xác minh bằng mã OTP trong ứng dụng. Xác nhận bằng mật khẩu trên trang xóa tài khoản chỉ khóa đăng nhập và đăng xuất các thiết bị. Thao tác này không xóa dữ liệu.',
        'Hồ sơ đơn hàng, đối soát, hóa đơn/chứng từ và thông tin phục vụ tranh chấp có thể cần được lưu theo thời hạn pháp luật yêu cầu; các dữ liệu không còn căn cứ xử lý phải được xử lý theo quyền của người dùng và pháp luật áp dụng.',
        'Tài khoản đang còn đơn hoặc tiền chưa đối soát được giải quyết theo quy trình công bố; yêu cầu xóa không làm mất quyền nhận tiền hoặc nghĩa vụ thanh toán của các bên.',
      ]),
      section('cham-dut', '3. Chấm dứt hợp tác', [
        `Khi tài khoản bị khóa hoặc chấm dứt hợp tác, chủ quán và shipper vẫn có quyền yêu cầu 11Local gửi lại bản sao điều khoản đã đồng ý, hóa đơn hoặc chứng từ phí dịch vụ và biên bản đối soát công nợ, bằng cách gửi yêu cầu qua ${email} hoặc Zalo ${phone}. 11Local phản hồi trong vòng 5 ngày làm việc.`,
        'Việc xử lý tài khoản không xóa nghĩa vụ đối soát, hoàn trả tiền, giao hàng hoặc cung cấp thông tin theo yêu cầu hợp pháp của cơ quan có thẩm quyền.',
      ]),
    ],
  },
  {
    path: '/uu-tien-hien-thi/',
    key: 'ranking',
    label: 'Ưu tiên hiển thị',
    title: 'Chính sách ưu tiên hiển thị',
    heading: 'Chính sách ưu tiên hiển thị',
    desc: 'Cách 11Food sắp xếp quán và món: mục Nổi bật, Gần bạn, tìm kiếm và bảng xếp hạng.',
    sections: [
      section('chung', '1. Nguyên tắc chung', [
        'Quán đang trong giờ nhận đơn được xếp trước quán ngoài giờ.',
        'Ứng dụng hiện không có vị trí hiển thị trả phí.',
      ]),
      section('noi-bat', '2. Mục Nổi bật', [
        'Quán có từ 5 lượt đánh giá và điểm trung bình từ 4,0 sao được xếp trước, theo điểm trung bình, sau đó theo số lượt đánh giá và tên quán.',
        'Các quán còn lại được xếp theo thời điểm tạo quán, quán mới hơn đứng trước.',
      ]),
      section('gan-ban', '3. Mục Gần bạn', [
        'Quán được xếp theo quãng đường từ vị trí của bạn, gần hơn đứng trước. Quán chưa tính được quãng đường đứng sau.',
      ]),
      section('tim-kiem', '4. Danh sách tìm kiếm', [
        'Kết quả tìm kiếm ưu tiên quán đang trong giờ nhận đơn, sau đó theo tên quán.',
      ]),
      section('bxh', '5. Bảng xếp hạng (BXH)', [
        'BXH xếp món theo số lượng đã bán trong các đơn hoàn tất trong ngày (giờ Việt Nam). Món bằng số lượng được xếp theo tên.',
        'Bảng xếp hạng có thể được bật hoặc tắt trên ứng dụng.',
      ]),
    ],
  },
];
