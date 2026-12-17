# Lịch nghĩa vụ và nhắc hạn Hành chính

[Phạm vi #635](https://github.com/trungtn87/11ship/issues/635) tiếp nối [hồ sơ pháp nhân](admin-compliance.md). Một công ty dùng chung 11Food và 11Ship. Các mốc chỉ hỗ trợ chuẩn bị hồ sơ. Không ký, gửi cơ quan nhà nước, thu tiền, ghi ledger hoặc thay đổi ví.

## Owner sử dụng

1. Mở **Hành chính → Quy tắc**, tìm theo tên, số thông tư hay điều khoản. Mở từng dòng để xem hướng dẫn và liên kết gốc. Chọn ngày dự kiến rồi **Mô phỏng lịch**. Danh sách lấy các kỳ bắt đầu hoặc kết thúc trong năm thành lập, kể cả khi hạn rơi vào năm tiếp theo. Mục chưa đủ điều kiện chỉ để đối chiếu. Các sự kiện chưa biết ngày không được tự gán ngày thành lập.
2. Đối chiếu rồi nhập ngày cấp, MST và mã tham chiếu giấy chứng nhận trong **Hồ sơ doanh nghiệp**. Lịch chính thức cần đủ cả ba và trạng thái đã đăng ký, hoạt động hoặc tạm ngừng. Hệ thống không tra cứu hộ tại cơ quan đăng ký. Chỉ chọn góp vốn thông thường sau khi kiểm tra loại hình và các khoảng thời gian loại trừ. Nếu chưa biết, để trống.
3. Điền hạn chữ ký số, tên miền, hợp đồng hoặc giấy phép để tạo lịch gia hạn. Trong **Quy tắc**, mở việc nội bộ theo sự kiện để thêm ngày xử lý. Một loại sự kiện chỉ có một việc mỗi ngày. Thay đổi ngày hết hạn tạo kỳ mới và dừng nhắc kỳ cũ. Việc đang mở không còn đủ điều kiện được giữ trong lịch sử dữ liệu, ẩn khỏi lịch chính thức và không cho xử lý. Sửa ngày cấp sẽ tạo phiên bản mới của việc góp vốn đang mở. Việc đã xử lý chuyển sang chờ xác minh, việc đã khóa vẫn giữ nguyên. Khi quay về kế hoạch, lịch và thông báo chính thức bị ẩn, API chặn xử lý cho đến khi đủ điều kiện trở lại.
4. Mở **Lịch nghĩa vụ** để xem việc đến hạn, quá hạn, sắp tới, chờ duyệt, bổ sung, xác minh, giấy tờ, thanh toán và tiến độ. Chọn danh sách, tháng hoặc năm và lọc theo nhóm, trạng thái, người phụ trách, kỳ hay từ khóa. Bấm ô ngày hoặc tháng có số việc để xem chi tiết. Các chỉ số dựa trên hạn nội bộ, riêng giấy tờ dùng ngày hết hạn. Ngày hôm nay tách khỏi 7 và 30 ngày tiếp theo.
5. **Mở việc** từ nhắc hạn hoặc mở từng dòng. Chọn phiên bản từ [Kho tài liệu](admin-compliance-documents.md), hoàn thành checklist, chọn trạng thái rồi cập nhật. Từ chối, yêu cầu bổ sung, miễn, không áp dụng và mở lại cần lý do. Chỉ chuyển từ đã chấp nhận sang hoàn thành khi đủ checklist và bằng chứng bắt buộc. Nếu cần thanh toán, phải có trạng thái đã trả đủ từ chứng từ đã duyệt. **Đã đọc** chỉ tắt mốc hiện tại cho tài khoản này.
6. Cấu hình từng loại ở **Quy tắc**. Mặc định nhắc trước 30, 14, 7, 3, 1 ngày, đúng ngày và khi quá hạn. Dùng dấu phẩy để nhập các mốc, 0 là đúng hạn. Bỏ trống và tắt nhắc quá hạn để ngừng nhắc. Khi bắt đầu muộn, chỉ hiện mốc gần nhất đã tới. Lịch nhắc mới áp dụng cho việc mở. Người phụ trách và khoảng chuẩn bị mới áp dụng cho việc tạo sau đó.

## Quyền và API

SYSTEM có toàn quyền qua AdminRightsReader. ADMIN cần cấp riêng từng quyền. Mọi đường dẫn dưới /v1/admin/compliance đều dùng phiên quản trị và no-store. Mọi lệnh POST cần CSRF, Idempotency-Key và phiên bản kỳ vọng, kiểm lại quyền cả khi phát lại. Nội dung hồ sơ, ghi chú, mã chứng từ không vào audit metadata. Hạn chế người được xem hồ sơ chung. Tên phụ trách dùng để theo dõi, chưa phải quyền cấp riêng cho từng hồ sơ. Chưa cấp quyền này cho kế toán bên ngoài chỉ được xem việc được giao.

| Đường dẫn | Quyền bổ sung ngoài compliance.read |
| --- | --- |
| GET /calendar, tùy chọn ?simulation=YYYY-MM-DD | Lọc từng quy tắc và việc theo compliance.hr.read, compliance.finance.read hoặc cả hai |
| GET /reminders | Cùng phạm vi, chỉ trả số chưa đọc và số quá hạn chưa đọc |
| POST /calendar, read | Xác nhận riêng mốc của người đang đăng nhập |
| POST /calendar, event | compliance.manage |
| POST /calendar, configure | compliance.rules.manage |
| POST /calendar, transition | compliance.manage cho chuẩn bị, trình duyệt, tiếp nhận, xác minh. compliance.approve cho duyệt gửi, chấp nhận, trả lại, yêu cầu bổ sung, miễn, không áp dụng, đóng, mở lại |

## Dữ liệu và vận hành

- company_profile_history → compliance_tasks (khóa việc, phiên bản) → compliance_reminders (khóa việc, ngày, mốc) → compliance_receipts (thêm tài khoản). compliance_rules lưu từng bản cấu hình sau bản gốc trong mã. Task giữ nguyên bản chụp quy tắc, hồ sơ tham chiếu, hạn gốc, hạn điều chỉnh, hạn nội bộ, ngày hoàn thành và lịch sử. Mỗi lần xử lý chỉ ghi thêm. Tranh chấp phiên bản trả 409. Số tiền chỉ lưu tại chứng từ thanh toán.
- CalendarRunner chạy khi khởi động và mỗi 5 phút ngoài môi trường test. Lưu hồ sơ và đổi cấu hình cũng cập nhật lịch trong giao dịch. Tính theo Asia/Ho_Chi_Minh. Lịch định kỳ xét năm hiện tại và năm tiếp theo. Việc một lần và ngày hết hạn xét năm của mốc gốc. Tạm ngừng cần xác minh lại nghĩa vụ pháp lý. Không tự xóa lịch sử khi sửa hồ sơ.
- Hộp nhắc chỉ có trong Admin, tải số lượng khi mở và định kỳ 5 phút. Không dùng đường phát push cho khách, quán hay tài xế. Không đưa tên, số tiền hay dữ liệu cá nhân vào nội dung nhắc. Kiểm quyền khi đọc, ngừng hiển thị mốc cũ khi đến mốc sau hoặc đã đóng. Đã đọc ở một mốc thì mở lại cùng hạn và mốc không gửi trùng.
- Migration 1799971200000_compliance-calendar sau 1799884800000_company-profile-history. Chỉ thêm bốn bảng trống, FK, index, cấp SELECT và INSERT cho ship11_app nếu tồn tại. Chỉ áp dụng remote khi Owner duyệt riêng. Sao lưu, dừng phiên bản có runner và quay lại bản trước nếu cần. Giữ dữ liệu. Down chặn khi đã có quy tắc lưu hoặc việc, khi đó cần migration tiến đã duyệt.
- Đổi luật trong calendar-catalog.ts và calendar-sources.ts sau khi kiểm văn bản gốc, sửa đổi, đính chính, chuyển tiếp, hiệu lực và đối tượng. Xác nhận cùng Lead trước khi bật. Tách mã hoặc kỳ nếu điều kiện thay đổi, bổ sung ca biên rồi kiểm mô phỏng và dữ liệu đã khóa. Thay đổi nguồn và công thức cần review mã. Cấu hình trên web không thể tự bật bản nháp. Ngày nghỉ, ngày làm bù và gia hạn chỉ áp dụng khi có dữ liệu riêng của quy tắc. Không cài sẵn lịch nghỉ 2027 hay tự dời tất cả hạn.

## Căn cứ theo nghĩa vụ

Đối chiếu đến 16/12/2026. Ngày bắt đầu của quy tắc là giới hạn mô phỏng hoặc áp dụng của cấu hình, có thể khác ngày hiệu lực của văn bản. Xem thêm [bảng nguồn và mốc hiệu lực](admin-compliance.md). Thông tư về biểu mẫu và hướng dẫn hồ sơ có thể khác văn bản quy định thời hạn. Khi chưa xác định được thông tư riêng, chỉ ghi văn bản trực tiếp. Bản nháp cần kiểm tra tiếp điều kiện thực tế, phụ lục, chuyển tiếp và hướng dẫn địa phương. Không tạo nghĩa vụ môn bài. Không suy ra kỳ thuế từ kỳ kế toán hay tự miễn khi chưa đủ dữ liệu.

| Nghĩa vụ | Chế độ | Nguồn đối chiếu |
| --- | --- | --- |
| Góp vốn điều lệ | Cần xác nhận trường hợp thông thường | [Luật Doanh nghiệp 59/2020/QH14 · Khoản 2 Điều 75 · Hạn góp vốn](https://vanban.chinhphu.vn/?classid=1&docid=200447&pageid=27160&typegroupid=3) · [TT 68/2025/TT-BTC, sửa bởi TT 121/2026/TT-BTC · Phụ lục I, Mẫu 2 · Đối chiếu vốn đăng ký](https://xaydungchinhsach.chinhphu.vn/toan-van-thong-tu-ban-hanh-bieu-mau-su-dung-trong-dang-ky-doanh-nghiep-dang-ky-ho-kinh-doanh-119260910084200046.htm) |
| Khai GTGT tháng | Bản nháp | [TT 89/2026/TT-BTC · Điều 19](https://vanban.chinhphu.vn/?classid=1&docid=218974&orggroupid=4&pageid=27160) · [NĐ 252/2026/NĐ-CP · Điều 10](https://vanban.chinhphu.vn/?docid=218690&orggroupid=2&pageid=27160) |
| Khai GTGT quý | Bản nháp | [TT 89/2026/TT-BTC · Điều 19](https://vanban.chinhphu.vn/?classid=1&docid=218974&orggroupid=4&pageid=27160) · [NĐ 252/2026/NĐ-CP · Điều 10](https://vanban.chinhphu.vn/?docid=218690&orggroupid=2&pageid=27160) |
| Khai TNCN từ tiền lương | Bản nháp | [TT 89/2026/TT-BTC · Điều 22](https://vanban.chinhphu.vn/?classid=1&docid=218974&orggroupid=4&pageid=27160) · [NĐ 252/2026/NĐ-CP · Điều 10](https://vanban.chinhphu.vn/?docid=218690&orggroupid=2&pageid=27160) |
| Tạm nộp TNDN | Bản nháp | [NĐ 252/2026/NĐ-CP · Điều 24](https://vanban.chinhphu.vn/?docid=218690&orggroupid=2&pageid=27160) · [TT 89/2026/TT-BTC · Điều 21 · Hồ sơ khai TNDN](https://vanban.chinhphu.vn/?classid=1&docid=218974&orggroupid=4&pageid=27160) |
| Quyết toán TNDN | Bản nháp | [TT 89/2026/TT-BTC · Điều 21](https://vanban.chinhphu.vn/?classid=1&docid=218974&orggroupid=4&pageid=27160) · [NĐ 252/2026/NĐ-CP · Điều 10](https://vanban.chinhphu.vn/?docid=218690&orggroupid=2&pageid=27160) |
| Quyết toán TNCN | Bản nháp | [TT 89/2026/TT-BTC · Điều 22](https://vanban.chinhphu.vn/?classid=1&docid=218974&orggroupid=4&pageid=27160) · [NĐ 252/2026/NĐ-CP · Điều 10](https://vanban.chinhphu.vn/?docid=218690&orggroupid=2&pageid=27160) |
| Báo cáo tài chính năm | Bản nháp | [Luật Kế toán 88/2015/QH13 · Khoản 3 Điều 29](https://vanban.chinhphu.vn/?docid=183198&lang=vi&pageid=27160) · [TT 58/2026/TT-BTC · Điều 10, khoản 1 Điều 12](https://congbao.chinhphu.vn/van-ban/thong-tu-so-58-2026-tt-btc-469663.htm) |
| Hóa đơn điện tử | Bản nháp | [TT 91/2026/TT-BTC · Điều 4](https://vanban.chinhphu.vn/?docid=219006&pageid=27160) |
| Kiểm kê cuối năm | Bản nháp | [Luật Kế toán 88/2015/QH13 · Điều 40](https://vanban.chinhphu.vn/?docid=183198&lang=vi&pageid=27160) · [TT 58/2026/TT-BTC · Điều 10 · Báo cáo tài chính](https://congbao.chinhphu.vn/van-ban/thong-tu-so-58-2026-tt-btc-469663.htm) |
| Rà ưu đãi doanh nghiệp mới | Bản nháp | [Luật 28/2026/QH16 · Điều 4](https://xaydungchinhsach.chinhphu.vn/toan-van-luat-phat-trien-doanh-nghiep-nho-va-vua-so-28-2026-qh16-119261216162250569.htm) · [NQ 198/2025/QH15 · Điều 10](https://vanban.chinhphu.vn/?classid=1&docid=213695&pageid=27160) · [TT 89/2026/TT-BTC · Điều 21 · Khai TNDN](https://vanban.chinhphu.vn/?classid=1&docid=218974&orggroupid=4&pageid=27160) |
| Rà nghĩa vụ thuế khác | Bản nháp | [NĐ 252/2026/NĐ-CP · Điều 10](https://vanban.chinhphu.vn/?docid=218690&orggroupid=2&pageid=27160) |
| Tình hình sử dụng lao động | Bản nháp | [NĐ 145/2020/NĐ-CP · Khoản 2 Điều 4](https://vanban.chinhphu.vn/default.aspx?docid=201967&pageid=27160) |
| Báo cáo tai nạn lao động | Bản nháp | [NĐ 39/2016/NĐ-CP · Khoản 1 Điều 24 · Phụ lục XII](https://vanban.chinhphu.vn/?docid=185028&pageid=27160) |
| An toàn, vệ sinh lao động | Bản nháp | [TT 07/2016/TT-BLĐTBXH · Điều 10 · Phụ lục II](https://vanban.chinhphu.vn/default.aspx?docid=186084&pageid=27160) |
| Y tế lao động | Bản nháp | [TT 58/2026/TT-BYT · Khoản 2 Điều 17, Điều 19–20](https://vanban.chinhphu.vn/?docid=220470&pageid=27160&typegroupid=6) |
| Đăng ký và thay đổi BHXH | Bản nháp | [Luật BHXH 41/2024/QH15 · Điều 2, 28](https://vanban.chinhphu.vn/?classid=1&docid=211199&pageid=27160) · [TT 12/2025/TT-BNV · Điều 2 · Đối tượng áp dụng](https://xaydungchinhsach.chinhphu.vn/toan-van-thong-tu-12-2025-tt-bnv-quy-dinh-chi-tiet-mot-so-dieu-cua-luat-bhxh-ve-bhxh-bat-buoc-11925070415595016.htm) |
| BHXH của người quản lý | Bản nháp | [Luật BHXH 41/2024/QH15 · Điểm n khoản 1 Điều 2](https://vanban.chinhphu.vn/?classid=1&docid=211199&pageid=27160) · [TT 12/2025/TT-BNV · Điều 2 · Phạm vi đối tượng](https://xaydungchinhsach.chinhphu.vn/toan-van-thong-tu-12-2025-tt-bnv-quy-dinh-chi-tiet-mot-so-dieu-cua-luat-bhxh-ve-bhxh-bat-buoc-11925070415595016.htm) |
| Hợp đồng lao động | Bản nháp | [TT 10/2020/TT-BLĐTBXH · Điều 3 · Nội dung hợp đồng](https://vbpl.vn/FileData/TW/Lists/vbpq/Attachments/146696/VanBanGoc_TT%2010%202020%20BL%C4%90TBXH.pdf#page=1) |
| Hồ sơ tiền lương | Bản nháp | [TT 10/2020/TT-BLĐTBXH · Điều 3 · Nội dung hợp đồng](https://vbpl.vn/FileData/TW/Lists/vbpq/Attachments/146696/VanBanGoc_TT%2010%202020%20BL%C4%90TBXH.pdf#page=1) · [TT 89/2026/TT-BTC · Điều 22 · Khai TNCN](https://vanban.chinhphu.vn/?classid=1&docid=218974&orggroupid=4&pageid=27160) |
| 11Food · Đăng ký hoặc thông báo | Bản nháp | [Luật TMĐT 122/2025/QH15 · Điều 14](https://vanban.chinhphu.vn/?docid=216503&pageid=27160) |
| 11Food · Báo cáo TMĐT | Bản nháp | [NĐ 248/2026/NĐ-CP · Điều 22](https://vanban.chinhphu.vn/?docid=218747&pageid=27160&typegroupid=4) |
| 11Food · Cung cấp thông tin | Bản nháp | [NĐ 252/2026/NĐ-CP · Khoản 7–8 Điều 60](https://vanban.chinhphu.vn/?docid=218690&orggroupid=2&pageid=27160) |
| 11Food · Thuế thay đối tác | Bản nháp | [TT 89/2026/TT-BTC · Điều 33](https://vanban.chinhphu.vn/?classid=1&docid=218974&orggroupid=4&pageid=27160) · [NĐ 252/2026/NĐ-CP · Điều 43–45](https://vanban.chinhphu.vn/?docid=218690&orggroupid=2&pageid=27160) |
| 11Food · Hồ sơ đối tác | Bản nháp | [Luật TMĐT 122/2025/QH15 · Điều 15, 17](https://vanban.chinhphu.vn/?docid=216503&pageid=27160) |
| 11Food · Quy chế hoạt động | Bản nháp | [Luật TMĐT 122/2025/QH15 · Điều 15, 17](https://vanban.chinhphu.vn/?docid=216503&pageid=27160) |
| 11Food · Chính sách bảo vệ dữ liệu | Bản nháp | [Luật TMĐT 122/2025/QH15 · Điều 15, 17](https://vanban.chinhphu.vn/?docid=216503&pageid=27160) |
| 11Food · Xử lý khiếu nại | Bản nháp | [Luật TMĐT 122/2025/QH15 · Điều 15, 17](https://vanban.chinhphu.vn/?docid=216503&pageid=27160) |
| 11Ship · Đăng ký hoặc thông báo | Bản nháp | [Luật TMĐT 122/2025/QH15 · Điều 14](https://vanban.chinhphu.vn/?docid=216503&pageid=27160) |
| 11Ship · Báo cáo TMĐT | Bản nháp | [NĐ 248/2026/NĐ-CP · Điều 22](https://vanban.chinhphu.vn/?docid=218747&pageid=27160&typegroupid=4) |
| 11Ship · Cung cấp thông tin | Bản nháp | [NĐ 252/2026/NĐ-CP · Khoản 7–8 Điều 60](https://vanban.chinhphu.vn/?docid=218690&orggroupid=2&pageid=27160) |
| 11Ship · Thuế thay đối tác | Bản nháp | [TT 89/2026/TT-BTC · Điều 33](https://vanban.chinhphu.vn/?classid=1&docid=218974&orggroupid=4&pageid=27160) · [NĐ 252/2026/NĐ-CP · Điều 43–45](https://vanban.chinhphu.vn/?docid=218690&orggroupid=2&pageid=27160) |
| 11Ship · Hồ sơ đối tác | Bản nháp | [Luật TMĐT 122/2025/QH15 · Điều 15, 17](https://vanban.chinhphu.vn/?docid=216503&pageid=27160) |
| 11Ship · Quy chế hoạt động | Bản nháp | [Luật TMĐT 122/2025/QH15 · Điều 15, 17](https://vanban.chinhphu.vn/?docid=216503&pageid=27160) |
| 11Ship · Chính sách bảo vệ dữ liệu | Bản nháp | [Luật TMĐT 122/2025/QH15 · Điều 15, 17](https://vanban.chinhphu.vn/?docid=216503&pageid=27160) |
| 11Ship · Xử lý khiếu nại | Bản nháp | [Luật TMĐT 122/2025/QH15 · Điều 15, 17](https://vanban.chinhphu.vn/?docid=216503&pageid=27160) |
| Gia hạn chữ ký số | Nội bộ | Hồ sơ nội bộ |
| Gia hạn tên miền | Nội bộ | Hồ sơ nội bộ |
| Gia hạn hợp đồng | Nội bộ | Hồ sơ nội bộ |
| Theo dõi giấy phép | Nội bộ | Hồ sơ nội bộ |
| Quyết định chủ sở hữu | Nội bộ | Hồ sơ nội bộ |
| Kiểm kê tài sản nội bộ | Nội bộ | Hồ sơ nội bộ |
| Công văn đến và đi | Nội bộ | Hồ sơ nội bộ |

## Bằng chứng và giới hạn

- Các ca unit kiểm 365 ngày đăng ký năm 2027, ngày nghỉ và năm nhuận, kỳ ngắn, trạng thái chưa rõ, BHXH quản lý, lịch trả lương, mốc nhắc, điều kiện đóng việc và thanh toán. API kiểm quyền, phát lại, thay đổi cấu hình không sửa việc khóa, không nhân đôi và xác nhận nhắc theo từng tài khoản.
- Browser test dùng phiên SYSTEM thật trong DB test, tìm thông tư, xem dự kiến, lưu hồ sơ, đọc thông báo và kiểm tra ở 1440, 768, 390 và 320 px. Ảnh cục bộ trong .test-results/compliance. Xem kết quả và SHA tại PR liên kết từ #635.
- Đã bật bảy loại việc nội bộ và một việc góp vốn với điều kiện rõ ràng. 35 mục còn lại chỉ để đối chiếu. Chưa tự động xác minh pháp nhân hoặc đưa hồ sơ ra ngoài Admin. Xem [phạm vi chứng từ và quyền xem riêng](admin-compliance-documents.md). Xem thêm [báo cáo quản trị và đối chiếu tài chính](admin-compliance-reports.md).
