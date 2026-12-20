export const TERMS_PAGE_PATH = 'dieu-khoan-su-dung';
export const TERMS_PAGE_VERSION = 'terms-20261216-v4';
type TermsSection = { readonly id: string; readonly title: string; readonly paragraphs: readonly string[] };

const sections: readonly TermsSection[] = [
  {
    "id": "pham-vi",
    "title": "1. Phạm vi áp dụng và đơn vị vận hành",
    "paragraphs": [
      "Điều khoản này áp dụng cho khách hàng, chủ quán và người giao hàng (shipper). 11Food giúp khách đặt món tại các quán. 11Ship kết nối người cần giao hàng với shipper.",
      "Chủ quán tự đặt giá, xác nhận đơn và chịu trách nhiệm về món bán. Shipper tự chọn nhận hoặc từ chối đơn và chịu trách nhiệm giao nhận đối với đơn đã nhận.",
      "Đơn vị vận hành 11Food và 11Ship cung cấp dịch vụ kết nối, ghi nhận thông tin đơn và hỗ trợ giải quyết khiếu nại. Đơn vị vận hành chỉ thu phí dịch vụ nền tảng từ quán và shipper theo mục 7 và mục 8. Mỗi bên vẫn phải thực hiện các nghĩa vụ của mình theo pháp luật."
    ]
  },
  {
    "id": "tai-khoan",
    "title": "2. Tài khoản, OTP và vai trò",
    "paragraphs": [
      "Người dùng cần cung cấp thông tin đúng sự thật, dùng số điện thoại thuộc quyền sử dụng hợp pháp và giữ bí mật mật khẩu, mã OTP. Một số điện thoại gắn với một tài khoản; tài khoản có thể được cấp nhiều vai trò theo các điều kiện vận hành.",
      "Đăng ký, khôi phục tài khoản hoặc một số thao tác nhạy cảm có thể yêu cầu xác minh bằng SMS OTP. Không chia sẻ OTP cho bất kỳ ai, kể cả người tự xưng là nhân viên hỗ trợ.",
      "Việc lập tài khoản không tự động cấp quyền mở quán hoặc nhận đơn giao hàng. Chủ quán và shipper chỉ được sử dụng vai trò tương ứng khi đáp ứng điều kiện và được hệ thống cấp quyền."
    ]
  },
  {
    "id": "khach-hang",
    "title": "3. Quyền và trách nhiệm của khách hàng",
    "paragraphs": [
      "Khách hàng có quyền xem thông tin cửa hàng, món ăn, giá, phí vận chuyển và các khoản thanh toán trước khi xác nhận đơn; theo dõi trạng thái đơn và gửi yêu cầu hỗ trợ khi giao dịch phát sinh sai sót.",
      "Khách hàng có trách nhiệm kiểm tra món, số lượng, địa chỉ, số điện thoại nhận hàng và thông tin thanh toán; phối hợp nhận hàng theo thời gian được thông báo. Không cố ý đặt đơn giả, yêu cầu giao hàng trái pháp luật hoặc đưa thông tin gây nhầm lẫn.",
      "Khi món ăn không đúng thông tin đã xác nhận, thiếu hàng, giao nhầm hoặc có vấn đề khác, khách hàng có quyền khiếu nại và yêu cầu phương án khắc phục theo pháp luật và chứng cứ giao dịch."
    ]
  },
  {
    "id": "chu-quan",
    "title": "4. Quyền và trách nhiệm của chủ quán",
    "paragraphs": [
      "Chủ quán phải công bố chính xác tên, địa chỉ, thông tin liên hệ, thực đơn, giá, tình trạng bán hàng, thành phần/cảnh báo cần thiết và các thông tin pháp luật yêu cầu. Chủ quán chịu trách nhiệm về nguồn gốc, chất lượng và an toàn thực phẩm của món ăn mình cung cấp.",
      "Chủ quán tiếp nhận, xác nhận, chuẩn bị và bàn giao đơn theo trạng thái được ghi nhận; thông báo kịp thời khi hết món, chậm chuẩn bị hoặc không thể phục vụ. Không quảng cáo sai, tăng giá ngoài đơn được xác nhận hoặc lợi dụng dữ liệu khách để sử dụng trái mục đích.",
      "Chủ quán được xem các giao dịch thuộc phạm vi quản lý, đối soát tiền hàng và phí có liên quan, phản hồi khiếu nại và yêu cầu xem xét quyết định hạn chế quyền quản lý.",
      "Món mới và nội dung chỉnh sửa của món (tên, ảnh, mô tả) phải qua bước kiểm duyệt của 11Food trước khi hiển thị công khai. Việc kiểm duyệt có thể thực hiện tự động theo danh sách từ khóa và/hoặc do 11Food xem xét trực tiếp. 11Food lưu thời điểm duyệt và nội dung từng phiên bản đã đăng.",
      "11Food có quyền từ chối hoặc gỡ món vi phạm pháp luật, thuộc nhóm hàng cấm, có nội dung sai sự thật hoặc gây hiểu nhầm, kèm thông báo lý do cho chủ quán. Chủ quán có thể chỉnh sửa và gửi lại để được xem xét.",
      "Chủ quán có quyền yêu cầu xuất dữ liệu giao dịch của quán (đơn hàng, đối soát, phí dịch vụ) bằng cách gửi yêu cầu qua 11foodship@gmail.com hoặc Zalo 0819 111 247. 11Local cung cấp bản xuất dữ liệu trong vòng 5 ngày làm việc kể từ khi nhận đủ yêu cầu."
    ]
  },
  {
    "id": "shipper",
    "title": "5. Quyền và trách nhiệm của shipper",
    "paragraphs": [
      "Shipper có quyền quyết định bật/tắt nhận đơn và tiếp nhận đơn trong phạm vi điều kiện tài khoản. Khi đã nhận đơn, shipper cần thực hiện đúng điểm lấy/giao, xác nhận trạng thái trung thực, bảo quản hàng phù hợp và tuân thủ quy định giao thông.",
      "Shipper không được tự ý thêm phí, giữ hàng, thu vượt số tiền đã được xác nhận, trao đổi thông tin cá nhân của khách/quán ngoài mục đích giao hàng hoặc giả mạo trạng thái hoàn thành.",
      "Khi không liên lạc được người nhận, xảy ra tai nạn, thất lạc, hư hại hoặc có tranh chấp thanh toán, shipper phải thông báo và phối hợp theo quy trình hỗ trợ của hệ thống; có quyền cung cấp bằng chứng và khiếu nại quyết định xử lý."
    ]
  },
  {
    "id": "don-hang",
    "title": "6. Tạo đơn và thực hiện giao hàng",
    "paragraphs": [
      "Đơn hàng hoặc yêu cầu giao trực tiếp được hình thành trên cơ sở thông tin và các bước xác nhận hiển thị trong ứng dụng. Tình trạng nhận đơn của quán, khả năng có shipper và phạm vi phục vụ có thể ảnh hưởng đến việc thực hiện đơn.",
      "Khách, chủ quán và shipper được thông báo các trạng thái liên quan đến vai trò của mình. Thời hạn xử lý và trường hợp đơn hết hiệu lực hoặc bị hủy theo các mốc thời gian được hiển thị trong ứng dụng tại thời điểm giao dịch.",
      "Các bên có trách nhiệm kiểm tra thông tin trước khi xác nhận; bằng chứng trạng thái, thời gian và trao đổi về đơn được dùng để phục vụ đối soát và xử lý tranh chấp theo pháp luật."
    ]
  },
  {
    "id": "gia-phi",
    "title": "7. Giá bán, phí giao hàng và tiền tip",
    "paragraphs": [
      "Giá món ăn do chủ quán công bố. Phí giao hàng được tính theo chính sách đang áp dụng và hiển thị trước khi người dùng xác nhận nghĩa vụ thanh toán; trường hợp chưa có báo giá phải thể hiện rõ trạng thái chưa xác định, không được hiểu là miễn phí.",
      "Tiền tip là khoản tự nguyện nếu tính năng được cung cấp. Mọi khoản điều chỉnh giá, phí hoặc nội dung đơn sau khi xác nhận cần có căn cứ và sự chấp thuận phù hợp của bên có nghĩa vụ trả tiền.",
      "Phí nền tảng áp dụng cho quán và shipper theo biểu phí được công bố cho từng bên. Bạn có thể kiểm tra khoản phí đã trừ trong lịch sử giao dịch. Phí nền tảng này tách riêng với giá món, cước giao hàng và tiền tip.",
      "Phí nền tảng chỉ được thu kể từ thời điểm nền tảng công bố; trước đó dịch vụ được miễn phí nền tảng."
    ]
  },
  {
    "id": "vi-thu-ho",
    "title": "8. Số dư phí dịch vụ, tiền hàng và tiền thu hộ (COD)",
    "paragraphs": [
      "Khách trả tiền hàng và cước giao hàng trực tiếp cho bên nhận tiền theo thỏa thuận của đơn. Nếu shipper nhận tiền thu hộ (COD), shipper có trách nhiệm đối chiếu và giao lại tiền cho quán hoặc người gửi theo thỏa thuận. 11Food và 11Ship không nhận, giữ hoặc chuyển các khoản này thay các bên.",
      "Số tiền hiển thị trên đơn giúp người giao và người nhận kiểm tra số tiền cần thanh toán. Hãy kiểm tra người nhận tiền và lưu chứng từ khi thanh toán. Trạng thái đơn chỉ phản ánh tiến trình giao nhận.",
      "Mục Phí dịch vụ của quán và shipper ghi nhận số dư trả trước để trừ phí nền tảng; đây không phải ví điện tử. Mỗi tài khoản chỉ dùng số dư để trả phí nền tảng của chính mình. Bạn không thể chuyển số dư sang tài khoản khác, mua hàng, trả tiền hàng hoặc trả cước giao hàng bằng số dư này.",
      "Khoản nạp được ghi nhận sau khi đối chiếu giao dịch. Phí nền tảng của quán được ghi theo từng đơn hoàn tất và tất toán theo kỳ tháng; shipper trả phí nền tảng từ số dư đã nạp trước. Phí, khoản tạm giữ, khoản nợ phí (nếu có) và điều chỉnh được thể hiện theo điều kiện áp dụng cho từng vai trò. Khi đơn bị hủy hoặc phí bị trừ sai, hãy gửi mã đơn hoặc mã giao dịch để kiểm tra và điều chỉnh nếu có sai lệch.",
      "Quán có thể có khoản nợ phí nền tảng phát sinh theo từng đơn hoàn tất và tất toán theo kỳ tháng. Nền tảng có thể đặt mức nợ phí tối đa; khi khoản nợ chưa tất toán vượt mức đó, quán có thể tạm thời không nhận thêm đơn cho đến khi nạp phí dịch vụ hoặc tất toán xong. Khi nền tảng áp dụng thu phí, khoản nạp của quán được trừ vào khoản nợ phí tồn trước, phần còn lại ghi vào Số dư phí dịch vụ.",
      "Chức năng Yêu cầu hoàn dùng để yêu cầu hoàn lại số dư chưa dùng đủ điều kiện. Quán có thể yêu cầu hoàn phần còn khả dụng sau khi tính phí và các yêu cầu đang chờ. Số dư khuyến mãi của quán không được quy đổi thành tiền. Shipper có thể yêu cầu hoàn số dư khi dừng hoạt động, sau khi hoàn tất các đơn và khoản đang chờ xử lý. Các quyền hoàn trả theo pháp luật vẫn được bảo đảm."
    ]
  },
  {
    "id": "huy-hoan",
    "title": "9. Hủy đơn, hoàn tiền và bồi thường",
    "paragraphs": [
      "Quyền hủy đơn phụ thuộc vào trạng thái thực hiện, việc quán đã chuẩn bị hàng, shipper đã nhận việc, nguyên nhân hủy và pháp luật áp dụng. Chi phí hợp lệ có thể phát sinh phải được công khai trước khi người dùng xác nhận hủy, khi việc công khai đó là cần thiết.",
      "Với đơn sai, thiếu, không giao được, thất lạc hoặc hư hại, nền tảng tiếp nhận phản ánh và phối hợp các bên xác minh. Hoàn tiền, giao bù hoặc bồi thường được xác định theo trách nhiệm, chứng cứ, thỏa thuận hợp pháp và quy định bảo vệ người tiêu dùng.",
      "Không điều khoản nào được hiểu là miễn trừ trách nhiệm bắt buộc hoặc hạn chế các quyền khiếu nại, yêu cầu bồi thường được pháp luật bảo vệ."
    ]
  },
  {
    "id": "vi-tri",
    "title": "10. Vị trí, theo dõi đơn và trao đổi",
    "paragraphs": [
      "Ứng dụng có thể sử dụng vị trí khi người dùng chủ động cấp quyền để tìm địa điểm, ghim địa chỉ, ghép đơn, định tuyến hoặc thực hiện giao nhận. Việc thu thập và chia sẻ vị trí cần phù hợp mục đích, trạng thái hoạt động và Chính sách quyền riêng tư.",
      "Liên kết theo dõi đơn nếu được tạo có thể cho người sở hữu liên kết xem thông tin tiến trình và phần vị trí được chia sẻ theo lựa chọn/thiết lập của hệ thống. Người dùng cần bảo vệ liên kết và hạn chế chia sẻ với người không liên quan.",
      "Tin nhắn, ảnh, nhận xét và thông báo về đơn chỉ được sử dụng cho mục đích giao dịch và hỗ trợ; nghiêm cấm quấy rối, lừa đảo, đăng nội dung trái pháp luật hoặc tiết lộ dữ liệu của người khác."
    ]
  },
  {
    "id": "danh-gia",
    "title": "11. Đánh giá, phản ánh và khiếu nại",
    "paragraphs": [
      "Người dùng có thể đánh giá hoặc phản ánh chất lượng dịch vụ theo điều kiện của từng giao dịch. Đánh giá cần dựa trên trải nghiệm thực tế; hệ thống có quyền xử lý nội dung giả mạo, xúc phạm hoặc vi phạm pháp luật.",
      "Để báo sự cố, chọn Gửi phản ánh trong đơn nếu có hoặc nhắn riêng qua mục Góp ý. Nêu mã đơn, thời điểm, vấn đề và cách bạn muốn được hỗ trợ. Nền tảng tiếp nhận, đối chiếu với các bên liên quan và phản hồi theo quy định. Bạn có thể bổ sung chứng cứ hoặc yêu cầu xem xét lại kết quả."
    ]
  },
  {
    "id": "vi-pham",
    "title": "12. Hành vi bị cấm và biện pháp xử lý",
    "paragraphs": [
      "Cấm gian lận đơn hàng, giả mạo danh tính, tạo nhiều tài khoản nhằm trục lợi, thao túng đánh giá, sử dụng ứng dụng để kinh doanh hàng cấm, tấn công hệ thống, khai thác dữ liệu trái phép hoặc xâm phạm quyền lợi bên khác.",
      "Khi có căn cứ vi phạm hoặc rủi ro bảo mật, hệ thống có thể cảnh báo, tạm hạn chế tính năng, khóa quyền vai trò hoặc tài khoản ở mức độ phù hợp. Người bị xử lý có quyền biết lý do trong phạm vi pháp luật cho phép và gửi yêu cầu xem xét.",
      "Khi tạm khóa hoặc hạn chế tài khoản, 11Local không khóa im lặng: 11Local thông báo cho chủ tài khoản qua kênh liên hệ đã đăng ký (ứng dụng, số điện thoại hoặc email nếu có), nêu rõ lý do, điều khoản bị vi phạm và hướng dẫn cách phản hồi hoặc khắc phục để xem xét mở lại tài khoản. Trường hợp pháp luật hoặc cơ quan có thẩm quyền yêu cầu không được thông báo thì thực hiện theo yêu cầu đó.",
      "Việc xử lý tài khoản không xóa nghĩa vụ đối soát, hoàn trả tiền, giao hàng hoặc cung cấp thông tin theo yêu cầu hợp pháp của cơ quan có thẩm quyền."
    ]
  },
  {
    "id": "du-lieu",
    "title": "13. Dữ liệu cá nhân và bảo mật",
    "paragraphs": [
      "Việc thu thập và xử lý số điện thoại, thông tin hồ sơ, địa chỉ, vị trí, lịch sử đơn, số dư phí dịch vụ, dữ liệu nạp và hoàn phí, tài khoản ngân hàng và dữ liệu cần thiết khác được giải thích trong Chính sách quyền riêng tư công bố riêng.",
      "Nền tảng phải áp dụng các biện pháp bảo vệ phù hợp, thông báo các nội dung bắt buộc và thực hiện quyền của chủ thể dữ liệu theo pháp luật Việt Nam. Những mục đích xử lý cần sự đồng ý riêng không mặc nhiên được chấp thuận chỉ bằng cách đồng ý Điều khoản sử dụng.",
      "Người dùng không được sử dụng dữ liệu cá nhân thấy trong đơn hàng để quảng cáo, quấy rối hoặc thực hiện hoạt động ngoài phạm vi giao dịch được phép."
    ]
  },
  {
    "id": "xoa-tai-khoan",
    "title": "14. Khóa, khôi phục và yêu cầu xóa tài khoản",
    "paragraphs": [
      "Để yêu cầu xóa tài khoản và dữ liệu, hãy làm theo quy trình xác minh bằng mã OTP trong ứng dụng. Xác nhận bằng mật khẩu trên trang xóa tài khoản chỉ khóa đăng nhập và đăng xuất các thiết bị. Thao tác này không xóa dữ liệu.",
      "Hồ sơ đơn hàng, đối soát, hóa đơn/chứng từ và thông tin phục vụ tranh chấp có thể cần được lưu theo thời hạn pháp luật yêu cầu; các dữ liệu không còn căn cứ xử lý phải được xử lý theo quyền của người dùng và pháp luật áp dụng.",
      "Tài khoản đang còn đơn hoặc tiền chưa đối soát được giải quyết theo quy trình công bố; yêu cầu xóa không làm mất quyền nhận tiền hoặc nghĩa vụ thanh toán của các bên.",
      "Khi tài khoản bị khóa hoặc chấm dứt hợp tác, chủ quán và shipper vẫn có quyền yêu cầu 11Local gửi lại bản sao điều khoản đã đồng ý, hóa đơn hoặc chứng từ phí dịch vụ và biên bản đối soát công nợ, bằng cách gửi yêu cầu qua 11foodship@gmail.com hoặc Zalo 0819 111 247. 11Local phản hồi trong vòng 5 ngày làm việc."
    ]
  },
  {
    "id": "cap-nhat",
    "title": "15. Cập nhật và hiệu lực điều khoản",
    "paragraphs": [
      "Mỗi phiên bản có mã và ngày cập nhật riêng. Khi thay đổi nội dung quan trọng, nền tảng sẽ công bố phiên bản mới, thông báo thời điểm áp dụng và xin lại sự đồng ý khi cần thiết theo pháp luật.",
      "Việc đồng ý được ghi nhận theo phiên bản và thời điểm trên hệ thống; giao dịch đã phát sinh được xử lý theo điều kiện áp dụng tại thời điểm giao dịch và các quy định pháp luật bắt buộc.",
      "Bản đang hiển thị có hiệu lực đối với người dùng chấp thuận phiên bản này; các phiên bản đã đồng ý trước đó được lưu để đối chiếu lịch sử."
    ]
  },
  {
    "id": "tranh-chap",
    "title": "16. Giải quyết tranh chấp và liên hệ",
    "paragraphs": [
      "Khi có tranh chấp, các bên ưu tiên cung cấp thông tin và đối thoại qua kênh hỗ trợ chính thức; trường hợp không giải quyết được có quyền sử dụng các phương thức theo pháp luật Việt Nam và yêu cầu cơ quan có thẩm quyền xử lý.",
      "Bạn có thể nhắn riêng qua mục Góp ý trong ứng dụng. Nếu chưa có tài khoản hoặc không thể đăng nhập, hãy liên hệ qua Zalo 0819 111 247 hoặc Messenger m.me/11foodship. Không đăng công khai thông tin đơn hàng hoặc thông tin ngân hàng. Quyền khiếu nại và yêu cầu bồi thường của bạn được bảo đảm theo pháp luật."
    ]
  }
];

function escapeHtml(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

const nav = sections.map(({ id, title }) => `<a href="#${escapeHtml(id)}">${escapeHtml(title)}</a>`).join('');
const body = sections.map(({ id, title, paragraphs }) =>
  `<section id="${escapeHtml(id)}"><h2>${escapeHtml(title)}</h2>${paragraphs.map((p) => `<p>${escapeHtml(p)}</p>`).join('')}</section>`
).join('');

export const TERMS_PAGE_HTML = `<!doctype html>
<html lang="vi">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="index,follow,max-image-preview:large">
<meta name="color-scheme" content="light">
<title>Điều khoản sử dụng — 11Food &amp; 11Ship</title>
<style>
:root{font-family:system-ui,-apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif;color:#1c2927;background:#f4f8f5;font-size:16px}
*{box-sizing:border-box}html{scroll-behavior:smooth}body{margin:0}header{background:#fff;border-bottom:1px solid #dce6df}
.wrap{max-width:1040px;margin:0 auto;padding:22px 20px}header .wrap{display:flex;align-items:center;justify-content:space-between;gap:16px}
.brand{font-weight:800;color:#166b53;font-size:1.18rem;letter-spacing:-.03em}.version{font-size:.76rem;color:#586860}
main{max-width:1040px;margin:0 auto;padding:32px 20px 70px}.intro{padding:22px 24px;background:white;border:1px solid #dce6df;border-radius:16px;margin-bottom:24px}
h1{font-size:clamp(1.55rem,4vw,2.35rem);letter-spacing:-.04em;margin:0 0 10px}h2{font-size:1.13rem;letter-spacing:-.015em;margin:0 0 14px}p{line-height:1.72;margin:0 0 13px}
.notice{padding:12px 15px;background:#fff2df;border-left:4px solid #bc730c;border-radius:6px;margin:14px 0;color:#633f08;font-weight:600}
.meta{font-size:.87rem;color:#586860}.layout{display:grid;grid-template-columns:240px minmax(0,1fr);gap:24px;align-items:start}
nav{position:sticky;top:16px;max-height:calc(100vh - 32px);overflow:auto;border:1px solid #dce6df;border-radius:14px;background:white;padding:15px}
nav strong{display:block;font-size:.85rem;margin-bottom:10px}nav a{display:block;font-size:.81rem;line-height:1.5;padding:7px 4px;color:#1b6751;text-decoration:none}
nav a:hover,nav a:focus-visible{text-decoration:underline}
article{background:white;border:1px solid #dce6df;border-radius:16px;padding:28px 32px}
section{scroll-margin-top:18px;padding:0 0 15px;margin-bottom:22px;border-bottom:1px solid #e4eee7}
section:last-child{border:0;padding:0;margin:0}section p:last-child{margin:0}
footer{text-align:center;font-size:.85rem;color:#66766b;margin-top:30px}
@media(max-width:720px){.layout{display:block}nav{position:static;max-height:190px;margin-bottom:18px}article{padding:22px 18px}.intro{padding:20px 18px}header .wrap{padding:16px 20px}}
</style>
</head>
<body>
<header><div class="wrap"><span class="brand">11Food <span aria-hidden="true">·</span> 11Ship</span><span class="version">Phiên bản: ${TERMS_PAGE_VERSION}</span></div></header>
<main>
<div class="intro">
<h1>Điều khoản sử dụng</h1>
<p>Áp dụng cho khách hàng, chủ quán và người giao hàng trong hệ sinh thái 11Food &amp; 11Ship.</p>

<p class="meta">Cập nhật ngày 16/12/2026 · Phiên bản: ${TERMS_PAGE_VERSION}</p>
<p class="meta"><a href="/chinh-sach-quyen-rieng-tu">Xem Chính sách quyền riêng tư</a></p>
</div>
<div class="layout"><nav aria-label="Mục lục điều khoản"><strong>Nội dung</strong>${nav}</nav><article>${body}</article></div>
<footer>11Food &amp; 11Ship · Điều khoản sử dụng</footer>
</main>
</body></html>`;
