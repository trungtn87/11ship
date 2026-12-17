# Kho tài liệu và chứng từ hành chính

[Phạm vi #638](https://github.com/trungtn87/11ship/issues/638) tiếp nối [hồ sơ pháp nhân](admin-compliance.md) và [lịch nghĩa vụ](admin-compliance-calendar.md). Tất cả thao tác trong web Điều hành. Nút duyệt ghi quyết định nội bộ. Việc ký, gửi, thanh toán và xác minh phản hồi với cơ quan nhận vẫn thực hiện bên ngoài.

## Cách sử dụng

1. Chọn **Hành chính → Kho tài liệu → Thêm tài liệu**. Đặt loại chính xác, chọn công việc nếu có, bổ sung phạm vi nhân sự hoặc tài chính nếu tài liệu chứa thông tin nhạy cảm. Chỉ giao đúng UUID tài khoản Admin đã xác minh. Người được giao sẽ thấy tệp gốc và thông tin mô tả công khai cho họ. Ghi chú nội bộ được ẩn.
2. Công văn đến, công văn đi, biên nhận và chứng từ thanh toán cần số, cơ quan và ngày ban hành. Có thể nộp công văn độc lập hoặc liên kết công việc theo sự kiện. Lọc theo loại để tra sổ đến hoặc đi. Tìm theo tên, số, thẻ, cơ quan và lọc bản mới nhất theo trạng thái, ngày hết hạn trong 30 ngày hoặc còn phải trả.
3. Mở hồ sơ để xem người nộp, ngày, SHA-256, quyết định, phiên bản cũ và nhật ký. Chọn duyệt, từ chối hoặc yêu cầu bổ sung. Hai lựa chọn sau cần lý do. Owner có quyền phù hợp có thể tự duyệt. Mỗi phiên bản chỉ có một quyết định. Duyệt hồ sơ không đồng nghĩa cơ quan tiếp nhận đã chấp nhận nghĩa vụ.
4. **Nộp bản mới** để sửa thông tin, bổ sung tệp hoặc đổi người được giao. Phiên bản mới dừng chia sẻ bản cũ ngay cả khi chưa được duyệt. Loại hồ sơ, nhóm bảo mật và công việc giữ nguyên. Muốn dừng toàn bộ quyền đọc của kế toán, thu hồi quyền xem tài liệu. Các bản đã tải về ngoài hệ thống không thu hồi được.
5. Trong **Lịch nghĩa vụ**, chọn tài liệu và biên nhận đã duyệt cho việc tương ứng. Dùng loại **Biên nhận, bằng chứng** cho bằng chứng góp vốn. Bản thay thế phải được duyệt và chọn lại. Kiểm tra đủ checklist, biên nhận bắt buộc và thanh toán trước khi đóng. API ngăn dùng tham chiếu tùy ý hoặc tệp thuộc việc khác. Không sửa việc đã khóa. Nếu phải sửa, người có quyền mở lại kèm lý do.
6. Với **Chứng từ thanh toán**, nhập tổng phải trả và số đã trả lũy kế bằng đồng nguyên, kèm bằng chứng tương ứng. Cập nhật bằng bản mới, không nhập riêng khoản tăng thêm vào ô lũy kế. Một chuỗi chứng từ thanh toán cho mỗi việc. Sau khi duyệt, việc có quy tắc yêu cầu thanh toán được cập nhật chưa trả, một phần hoặc đủ. Không cộng dồn các phiên bản. Bản mới chưa duyệt không thể dùng để đóng việc. Chứng từ độc lập chỉ theo dõi tại kho. Chưa bật quy tắc thuế đang chờ xác minh để tạo giao dịch.

## Quyền và API

SYSTEM dùng quyền ngầm định hiện có. ADMIN mặc định không có quyền mới. Dưới /v1/admin/compliance, mọi API yêu cầu phiên quản trị và trả no-store. POST cần CSRF, Idempotency-Key, phiên bản kỳ vọng (0 khi tạo) và phiên bản công việc khi liên kết. Xung đột trả 409. Gửi lại cùng khóa và cùng nội dung phải qua kiểm quyền lại.

| Thao tác | Điều kiện |
| --- | --- |
| GET /documents và /documents/{id}/{version}/download | compliance.documents.read. Nếu không có compliance.read chỉ thấy bản mới nhất đã duyệt giao cho chính mình |
| GET /documents/{id}/{version}/preview | Cùng điều kiện tải, chỉ PNG, JPEG và XML dưới dạng văn bản |
| GET /documents/{id}/{version}/history | Hai quyền đọc nội bộ, giới hạn theo hồ sơ |
| POST /documents với kind upload | Hai quyền đọc nội bộ và compliance.documents.write |
| POST /documents với kind decision | Hai quyền đọc nội bộ và compliance.approve |
| GET và POST /calendar | Giữ quyền lịch. Tệp được chọn và kiểm lại khi đóng phải thuộc phạm vi đọc tài liệu, cùng việc và cùng phiên bản hồ sơ của việc |

**Kế toán ngoài** chỉ cấp compliance.documents.read cùng nhóm dữ liệu cần thiết. Thêm compliance.read sẽ cho phép xem cả kho thuộc nhóm và hồ sơ pháp nhân. Mọi thao tác còn phải có quyền của công việc và loại tài liệu. Nhân sự cần compliance.hr.read, kế toán và thanh toán cần compliance.finance.read, bảng lương cần cả hai. Có thể tăng mức bảo mật khi nộp công văn. Quyền quản lý đơn hàng không cho xem tệp.

## Dữ liệu và lưu trữ

- company_profile_history → compliance_tasks (task_key, revision) → company_documents (document_id, version) → company_document_decisions. Khóa ngoại đến app.users cho người nộp, người được giao và người duyệt. Tệp riêng bytea trong PostgreSQL, không đường dẫn công khai. Truy vấn danh sách bỏ phần nhị phân. Xác minh SHA-256 khi duyệt, đọc tệp và kiểm bằng chứng khi đóng. Chỉ lưu mã băm của yêu cầu qua cơ chế chống lặp.
- Ghi quyết định, thay đổi lịch và audit trong cùng giao dịch. Nhật ký app.audit_logs ghi thao tác, mã tài liệu, phiên bản, thời điểm, người xử lý. Danh sách ghi một lượt truy cập kho. Xem trước và tải có sự kiện riêng. Không đưa nội dung, tên tệp hoặc số tiền vào metadata nhật ký.
- Giữ mọi phiên bản. Lưu công văn và biên nhận theo việc kể cả khi đóng, giữ chứng từ thuế, lương và thanh toán cho đối chiếu kỳ, tách quyền hồ sơ nhân sự, giữ lịch sử thay đổi giấy tờ chung. Hết hiệu lực không tự hủy. Thời hạn pháp lý của từng nhóm và quy trình hủy cần xác nhận riêng. Không tự đặt số năm. Các nguồn và quy trình cập nhật pháp luật giữ tại [danh mục nghĩa vụ](admin-compliance-calendar.md). Không bổ sung căn cứ tính thuế trong PR này.
- Tối đa 5 MiB mỗi tệp. POST JSON base64 giới hạn 7,5 MiB. Nginx mẫu giới hạn 7696k riêng đường tải. Kiểm MIME, đuôi, cấu trúc và dấu hiệu nội dung chủ động. Dùng saxes cho XML UTF-8, yauzl để đọc DOCX/XLSX có giới hạn 512 mục và 20 MiB giải nén. Không hỗ trợ DOC, XLS, macro, liên kết ngoài trong Office hay một số PDF có đối tượng nén hoặc mã hóa. Không xem trước PDF/Office. Kiểm tra tĩnh không thay thế antivirus hoặc xác thực chữ ký. Không tải tệp chứa mật khẩu, khóa riêng, thông tin đăng nhập kể cả ảnh quét. Chủ tài liệu chịu trách nhiệm phân loại và kiểm nguồn.
- Phù hợp kho nội bộ nhỏ. Danh sách, các phiên bản và nhật ký chưa phân trang. Theo dõi dung lượng PostgreSQL, WAL và bản sao lưu, chỉ cấp quyền cho người được phép. Chưa có dịch vụ quét virus, OCR hay mã hóa riêng từng tệp.

## Migration và kiểm thử

Migration 1800057600000_compliance-documents sau 1799971200000_compliance-calendar thêm hai bảng trống. Chỉ SELECT và INSERT cho ship11_app. Không backfill. Phải được Owner duyệt riêng trước migration remote hoặc thay cấu hình nginx. Khi triển khai theo runbook, kiểm bản sao lưu và phục hồi, áp dụng schema trước mã mới, kiểm quyền runtime và [giới hạn tải](../../ops/runbooks/ubuntu-vinahost-staging.md). Khi quay lui, dừng ghi hồ sơ và chuyển về mã trước, giữ nguyên hai bảng. Down chỉ khi bảng rỗng. Không dùng mã cũ để duyệt hoặc đóng việc đã liên kết chứng từ.

Unit kiểm tệp sai định dạng, mã chủ động, tệp quá lớn, ngày và số tiền. Integration trên PostgreSQL tạm kiểm CSRF, truy cập trực tiếp, thu hồi quyền, tranh chấp phiên bản, thay người nhận, tệp bị thay đổi, biên nhận bị từ chối, số tiền lớn thiếu một đồng và việc đã đóng. Bài kiểm thử thanh toán dùng quy tắc trong DB test. Browser HTTPS với backend thật kiểm nộp, xem XML, duyệt và tìm ở 1440, 768, 390 và 320 px. Kết quả gắn SHA trong PR liên kết ở #638.
