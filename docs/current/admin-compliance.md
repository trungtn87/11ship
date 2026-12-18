# Hành chính doanh nghiệp · Nền tảng

Xem [lịch nghĩa vụ, nhắc hạn và nguồn theo từng việc của PR 2](admin-compliance-calendar.md) cho hành vi sau khi bổ sung lịch.

Phạm vi PR 1 của [#633](https://github.com/trungtn87/11ship/issues/633). Một pháp nhân dùng chung cho 11Food và 11Ship. Mốc kiểm tra nguồn là 16/12/2026. Đã đối chiếu cả giao diện, mã mô phỏng, phần thiết kế và mục tra cứu của bản HTML Owner gửi. Dữ liệu thử, lịch 2027 và giao diện minh họa của tệp không đi vào bản chạy.

## Hướng dẫn Owner

1. Đăng nhập bằng phiên quản trị hiện có. SYSTEM mở **Tài khoản → Phân quyền** nếu cần giao việc cho ADMIN nội bộ. Chỉ giao cho người được phép xem toàn bộ hồ sơ chung và lịch sử. Chưa dùng các quyền này cho kế toán thuê ngoài chỉ được nhận vài chứng từ.
2. Mở **ĐIỀU HÀNH → Hành chính** ngay sau Phản hồi & thông báo. Đánh dấu từng việc chuẩn bị. Có thể bỏ dấu khi cần bổ sung. Mỗi dấu đã lưu được đọc lại từ máy chủ.
3. Chọn **Hồ sơ doanh nghiệp → Lập hồ sơ**. Ghi riêng tên pháp nhân, chủ sở hữu, địa chỉ và thông tin từng nền tảng. Để trống thông tin chưa biết. Số lao động 0 khác với chưa xác định. Không nhập mật khẩu, khóa ký, tài khoản đăng nhập hoặc dữ liệu sức khỏe.
4. Khi nộp, ghi ngày nộp và mã hồ sơ. Chọn **Đã nộp đăng ký**. Nếu bị trả lại, quay về **Đang chuẩn bị**. Khi được cấp, điền ngày cấp thực tế, mã số và tham chiếu giấy chứng nhận. Chọn trạng thái phù hợp rồi lưu. Xem lại nhóm 10 việc sau đăng ký. Chưa gắn tệp trong PR này.
5. Xem **Lịch sử** để chuyển từng bản. Thời điểm hiệu lực là lúc lưu tại DB, hiển thị giờ Việt Nam. Không sửa bản cũ. Nếu xung đột, tải lại rồi áp dụng lại thay đổi. Nếu mất phản hồi, dùng **Thử lại** để gửi đúng lệnh cũ.

## Trạng thái và giới hạn

- `PLANNED` và `REGISTRATION_SUBMITTED` không có ngày cấp. Chỉ hiển thị 12 việc chuẩn bị. Đánh dấu đã nhận giấy không tự đổi trạng thái. Không có hồ sơ thì trả trạng thái kế hoạch phiên bản 0, không tạo bản ghi.
- `REGISTERED`, `ACTIVE`, `SUSPENDED`, `DISSOLVED` cần ngày cấp không sau hôm nay theo Asia/Ho_Chi_Minh. Checklist sau cấp chỉ ghi nhận tiến độ nội bộ. Ngừng hoặc giải thể vẫn xem được lịch sử. Trạng thái tự khai không xác nhận tính pháp lý.
- Trong riêng PR 1, mọi trạng thái đều chưa sinh nghĩa vụ chính thức, lịch mô phỏng, cảnh báo, thông báo, xuất báo cáo hay tính thuế. Không tự xác định quy mô, giả định hai app có hai nghĩa vụ độc lập hay miễn nghĩa vụ. Không thực hiện giao dịch.
- Phải kiểm chứng ngày cấp, mã doanh nghiệp, chứng nhận và điều kiện thực tế trước khi kích hoạt lịch ở giai đoạn sau. Từ PR 2, lưu hồ sơ đủ điều kiện có thể tạo công việc và mốc nhắc.

## Kiến trúc và quyền

[Module nghiệp vụ](../../apps/backend/src/admin/compliance) đăng ký qua AdminAuthModule cùng các controller quản trị. Dùng AdminTransport, AdminSystemActor, AdminRightsReader, TransactionManager, IdempotencyExecutor, AuditWriter và middleware no-store. Không tạo phiên, DB hoặc vai trò riêng. Menu lấy danh sách grant chức năng hiện có qua `/v1/admin/finance/access/me`. Quyền ví hoặc quản lý đơn không cấp quyền Hành chính. Máy chủ kiểm tra lại trên mỗi lượt đọc, ghi và phát lại.

| Quyền | Phạm vi |
| --- | --- |
| SYSTEM | Theo quy ước AdminRights hiện hành, đủ quyền và quản lý grant |
| ADMIN chưa cấp | Không thấy menu, chặn URL và API |
| `compliance.read` | Hồ sơ chung, thông tin chủ sở hữu, hai nền tảng, checklist và lịch sử |
| `compliance.manage` | Cần read. Sửa hồ sơ và checklist trong phạm vi xem |
| `compliance.hr.read` | Cần read. Nhân sự, lương và BHXH |
| `compliance.finance.read` | Cần read. Vốn, thuế, kế toán, hóa đơn, thu hộ và khấu trừ |
| approve, settings, documents.read/write, rules.manage, export | Chưa cấp hoặc mở API. Bổ sung cùng nghiệp vụ tương ứng và giới hạn theo phân công |

### Dữ liệu

```text
app.users.user_id ← company_profile_history.changed_by
                    version PK, effective_at, status
                    profile JSONB (trường pháp nhân, food_*, ship_*)
                    completed text[] (mã việc)
app.users.user_id ← admin_finance_grants.user_id
audit_logs (request_id, actor_id, action, company_profile, version)
```

Một dòng là một ảnh chụp đầy đủ. Chỉ có một chuỗi phiên bản cho công ty, không dùng MST làm khóa khi đang lập kế hoạch. Hai nhóm nền tảng nằm trong cùng phiên bản để có thể sửa đồng thời. Chỉ mục khóa chính phục vụ đọc bản mới nhất và tra theo phiên bản. Chỉ mục người sửa hỗ trợ tra soát. Tiền là chuỗi chữ số nguyên VND, hiển thị bằng BigInt. Dữ liệu ngoài danh sách cho phép bị từ chối. Dữ liệu ẩn không trả về, không bị ghi đè khi cập nhật một phần. Audit chỉ ghi định danh, phiên bản và hành động. Bản ghi chống lặp không chứa hồ sơ trong phản hồi.

### API

| Phương thức dưới `/v1/admin/compliance` | Đầu vào và kết quả |
| --- | --- |
| GET `/profile` | Trả `data` gồm phiên bản, trạng thái, thời điểm hiệu lực, ngày hiện tại, khả năng sửa, nhóm trường, giá trị và checklist theo quyền |
| GET `/history/:version` | Một phiên bản có thật, lọc theo quyền hiện tại và chỉ đọc |
| POST `/profile` | `expected_version` cùng `status` và `profile` chứa các trường cần cập nhật, hoặc cùng `item` và `done` boolean. Trả phiên bản đã lưu |

Lệnh ghi yêu cầu cookie phiên, Origin được phép, JSON, X-CSRF-Token và Idempotency-Key UUID. Chuỗi trống xóa trường, trường vắng được giữ nguyên. Phiên bản sai hoặc hai lần chèn cạnh tranh trả 409. Lệnh sai trả 400, thiếu phiên 401, thiếu quyền 403. Lệnh thành công ghi phiên bản, audit và kết quả chống lặp cùng transaction.

## Migration và khôi phục

[1799884800000_company-profile-history](../../database/migrations/1799884800000_company-profile-history.sql) chỉ thêm bảng trống và chỉ mục. Runtime ship11_app chỉ SELECT và INSERT. Đã đồng bộ manifest, grants, kiểm tra quyền, ma trận runbook và danh sách migration. Kiểm lại thứ tự trước tích hợp. Chỉ chạy thử trên ship11_test sau guard. Việc áp ở đích cần Owner duyệt riêng theo [runbook VPS](../../ops/runbooks/github-vps-deploy.md).

Quay về bản ứng dụng cũ trước, giữ bảng và sao lưu. Down chỉ dùng khi bảng trống. Có dữ liệu thì Down từ chối, giữ lịch sử và dùng migration tiến nếu cần sửa. Khi quay lại bản cũ, kiểm tra các grant đã cấp vì giao diện cũ chưa biết các khóa mới.

## Hồ sơ nguồn và phạm vi các PR kế tiếp

Đã đối chiếu số văn bản và ngày hiệu lực ghi trên cổng Chính phủ. Các ngày dưới đây là thông tin công bố của từng văn bản, chưa kết luận điều khoản cụ thể còn áp dụng cho doanh nghiệp vào ngày đăng ký. Tất cả quy tắc dự kiến vẫn là **DRAFT**.

| Văn bản | Hiệu lực công bố |
| --- | --- |
| [Luật Doanh nghiệp 59/2020/QH14](https://vanban.chinhphu.vn/?classid=1&docid=200447&pageid=27160&typegroupid=3) | 01-01-2021 |
| [Sửa Luật Doanh nghiệp 76/2025/QH15](https://vanban.chinhphu.vn/?classid=1&docid=214562&pageid=27160) | 01-07-2025 |
| [Đăng ký doanh nghiệp 168/2025/NĐ-CP](https://vanban.chinhphu.vn/?classid=1&docid=214334&orggroupid=2&pageid=27160) | 01-07-2025 |
| [Phát triển kinh tế tư nhân 198/2025/QH15](https://vanban.chinhphu.vn/?classid=1&docid=213695&pageid=27160) | 17-05-2025 |
| [Hướng dẫn TMĐT 248/2026/NĐ-CP](https://vanban.chinhphu.vn/?docid=218747&pageid=27160&typegroupid=4) | 01-07-2026 |
| [Hướng dẫn quản lý thuế 252/2026/NĐ-CP](https://vanban.chinhphu.vn/?docid=218690&orggroupid=2&pageid=27160) | 01-07-2026 |
| [Hồ sơ khai thuế 89/2026/TT-BTC](https://vanban.chinhphu.vn/?classid=1&docid=218974&orggroupid=4&pageid=27160) | 01-07-2026 |
| [Sửa biểu mẫu đăng ký 121/2026/TT-BTC](https://vanban.chinhphu.vn/?classid=1&docid=219269&orggroupid=4&pageid=27160) | 21-08-2026 |
| [Vệ sinh lao động 58/2026/TT-BYT](https://vanban.chinhphu.vn/?docid=220470&pageid=27160&typegroupid=6) | 15-01-2027 |
| [Kế toán 88/2015/QH13](https://vanban.chinhphu.vn/?docid=183198&lang=vi&pageid=27160) | 01-01-2017 |
| [Quản lý thuế 108/2025/QH15](https://vanban.chinhphu.vn/default.aspx?docid=216541&pageid=27160) | 01-07-2026 |
| [Thuế TNDN 67/2025/QH15](https://vanban.chinhphu.vn/?docid=214607&pageid=27160) | 01-10-2025 |
| [Thuế TNCN 109/2025/QH15](https://vanban.chinhphu.vn/?docid=216495&pageid=27160) | 01-07-2026 |
| [BHXH 41/2024/QH15](https://vanban.chinhphu.vn/?classid=1&docid=211199&pageid=27160) | 01-07-2025 |
| [TMĐT 122/2025/QH15](https://vanban.chinhphu.vn/?docid=216503&pageid=27160) | 01-07-2026 |
| [Lao động 145/2020/NĐ-CP](https://vanban.chinhphu.vn/default.aspx?docid=201967&pageid=27160) | 01-02-2021 |
| [An toàn lao động 39/2016/NĐ-CP](https://vanban.chinhphu.vn/?docid=185028&pageid=27160) | 01-07-2016 |
| [An toàn, vệ sinh lao động 07/2016/TT-BLĐTBXH](https://vanban.chinhphu.vn/default.aspx?docid=186084&pageid=27160) | 01-07-2016 |
| [Sửa hướng dẫn TNDN 441/2026/NĐ-CP](https://vanban.chinhphu.vn/?classid=0&docid=220682&pageid=27160&typegroupid=4) | 14-12-2026 |

Các điểm cần đối chiếu thêm trước khi lập quy tắc

- [Điều 75 Luật Doanh nghiệp](https://datafiles.chinhphu.vn/cpp/files/vbpq/2020/07/59.signed.pdf#page=45) có mốc góp vốn thông thường 90 ngày và thời gian loại trừ liên quan tài sản. Kiểm lại bản hợp nhất, phương thức góp vốn và bằng chứng trước khi xác nhận hạn. [Biểu mẫu đăng ký](https://xaydungchinhsach.chinhphu.vn/dang-ky-doanh-nghiep-chi-tiet-80-bieu-mau-119260910102204737.htm) cần tra theo loại chủ sở hữu và điều kiện kê khai chủ sở hữu hưởng lợi.
- [Luật Phát triển doanh nghiệp nhỏ và vừa 28/2026/QH16](https://xaydungchinhsach.chinhphu.vn/toan-van-luat-phat-trien-doanh-nghiep-nho-va-vua-so-28-2026-qh16-119261216162250569.htm) có hiệu lực chung 01/07/2027. [Tiêu chí Điều 4 cho chính sách thuế](https://xaydungchinhsach.chinhphu.vn/quy-dinh-tieu-chi-xac-dinh-doanh-nghiep-nho-va-vua-119261216163431051.htm) có mốc riêng từ 01/01/2027. Cần xét từng mục đích và kỳ thực tế.
- [Hướng dẫn Bộ Tài chính về TT 58/2026/TT-BTC](https://tpcp.mof.gov.vn/hoidapcstc/home/cthoidap/167435) và [Luật 56/2024/QH15](https://vanban.chinhphu.vn/?classid=1&docid=212484&orggroupid=1&pageid=27160) cần đối chiếu với chế độ kế toán, kỳ đầu và phụ lục áp dụng. Không gộp kỳ thuế theo kỳ kế toán.
- Đọc thêm [Luật 09/2026/QH16](https://vanban.chinhphu.vn/?docid=218095&pageid=27160&typegroupid=3) và [bản hợp nhất quản lý thuế](https://vanban.chinhphu.vn/?docid=219878&pageid=27160). Chưa kiểm hết văn bản thay thế, đính chính, phụ lục, hướng dẫn địa phương, ngoại lệ tạm ngừng và điều khoản chuyển tiếp. Chưa kích hoạt bất cứ hạn hay biểu mẫu nào.

| Nhóm dự thảo | Công việc cần xét khi triển khai quy tắc |
| --- | --- |
| Thuế, kế toán | GTGT, TNCN, tạm nộp và quyết toán TNDN, quyết toán TNCN, BCTC, hóa đơn, kiểm kê, ưu đãi và phát sinh khác. Không tạo lịch môn bài |
| Nhân sự | Sử dụng lao động, tai nạn, an toàn vệ sinh, y tế, BHXH quản lý và lao động, hợp đồng, lương. Không suy ra BHXH từ lương |
| TMĐT | Phân loại và đăng ký, báo cáo theo nền tảng, yêu cầu cung cấp thông tin, khấu trừ thay, hồ sơ đối tác, quy chế, dữ liệu và khiếu nại |
| Nội bộ | Quyết định chủ sở hữu, vốn, kiểm kê, hạn chữ ký số, tên miền, hợp đồng, giấy phép và công văn |

Khi luật thay đổi, lưu bản ký, URL, điều khoản, ngày hiệu lực và phạm vi chuyển tiếp. Lập phiên bản nháp, xác minh riêng điều kiện chưa biết, mô phỏng các kỳ giáp ranh và trình người có thẩm quyền duyệt. Không cập nhật kỳ đã khóa. Chỉ sau đó mới bật quy tắc.

PR 2 dùng dữ liệu đã xác nhận để lập lịch và dashboard, kiểm tra outbox và kênh admin riêng trước khi gửi nhắc. [Kho tài liệu](admin-compliance-documents.md) xử lý chứng từ riêng tư, công văn, bằng chứng, phê duyệt và thanh toán. Kho export hiện tại có vòng đời ngắn, cần chính sách lưu trữ riêng. [Báo cáo và đối chiếu](admin-compliance-reports.md) tổng hợp đơn, giao hàng, phí quán, thu nhập tài xế, ví và SePay. Không ghi ledger, không quy GMV thành doanh thu. Cần xác nhận quan hệ hai nền tảng, phương pháp thuế, nhân sự, nghĩa vụ theo hợp đồng và phạm vi giao cho kế toán ngoài trước khi vận hành các phần đó.

## Kiểm thử và bàn giao

- Unit kiểm tra dữ liệu chưa rõ, tiền lớn, từ chối trường lạ, ngày không tồn tại, ngày tương lai, giới hạn trước thành lập và ranh giới ngày cấp của cả 365 ngày năm 2027. Chưa kiểm thuật toán sinh kỳ thuộc PR 2.
- API chạy với Nest và PostgreSQL test sau guard, kiểm tra quyền đọc và sửa, lọc lịch sử, ghi cạnh tranh, phát lại sau khi thu hồi quyền và audit.
- Browser chạy với HTTPS cục bộ, đăng nhập SYSTEM bằng TOTP test, chọn việc, tải lại đường dẫn trực tiếp, sửa hồ sơ và xem lại bản cũ. [Ảnh desktop](../evidence/admin-compliance/tasks-1440.webp) và [ảnh điện thoại](../evidence/admin-compliance/tasks-390.webp) là ảnh trình duyệt với DB test, chưa thử thiết bị thật.
- Build backend và admin-web, lint, typecheck đạt. Unit đạt 4.087 trên Linux. Trên Windows 4 ca vướng quyền tệp, liên kết tượng trưng hoặc xuống dòng. Admin-web đạt 44, deploy đạt 543 và xác minh 47 hash migration. Xem báo cáo trên PR của #633 để biết kết quả hồi quy DB, CI và SHA chính xác.
