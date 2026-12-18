# Hành chính · Báo cáo và đối chiếu

## Cách dùng

1. Trong Admin, chọn **Hành chính → Báo cáo & đối chiếu**. Kỳ mặc định từ đầu tháng đến hiện tại theo giờ Việt Nam. Chọn tháng trước, quý này, năm nay, năm trước hoặc nhập hai ngày rồi bấm **Xem báo cáo**. Khoảng xem từ 1 đến 366 ngày, kể cả hai đầu, từ năm 2020 đến hôm nay.
2. Chọn nhóm chỉ tiêu và bật **Chỉ xem mục cần đối chiếu** để rà số liệu. Số 0 là giá trị đã tính. Ô trống có nhãn **Cần đối chiếu** nghĩa là chưa đủ chứng từ hoặc chưa có nguồn xác nhận. Một số tiền có nhãn này vẫn cần kiểm tra.
3. So sánh với sổ ví, giao dịch ngân hàng, hợp đồng và [chứng từ](admin-compliance-documents.md). Đối chiếu riêng các khoản khác kỳ. Ví dụ đơn tạo tháng trước, hoàn thành tháng này chỉ góp vào GMV tháng này.
4. Chọn **Xuất Excel** (bốn trang tính) hoặc **Xuất CSV** (UTF-8). Tệp luôn chứa tất cả nhóm trong kỳ đang xem, kèm đơn vị, cơ sở tính, dấu cần đối chiếu, thời điểm xuất và SHA-256 của dữ liệu. Khi mở CSV bằng bảng tính, nhập cột giá trị dưới dạng văn bản để giữ số dài. Nếu dữ liệu thay đổi, tải lại báo cáo trước khi xuất.

## Phạm vi và nguồn dữ liệu

| Chỉ tiêu | Nguồn và mốc thời gian |
| --- | --- |
| Số đơn | Đơn món theo ngày tạo trong `orders`. Giao trực tiếp của quán và khách tự gửi theo lần gọi gốc trong `deliveries`. Theo chuỗi `previous_delivery_id` đến lần cuối để tính trạng thái hiện tại. Không đếm thêm chuyến của đơn món. |
| Tổng giá trị giao dịch tạo trong kỳ | Cùng cơ sở với BusinessTradeReader, gồm tiền món và hàng quán gọi giao lần đầu, kể cả đơn hủy. Hàng khách tự gửi được theo dõi riêng. |
| GMV và quán hoạt động | Tiền món cuối cùng của đơn hoàn thành theo ngày kết thúc, chưa trừ phí. Doanh thu món của quán dùng cùng số này, chỉ tính một lần. Đếm quán khác nhau có đơn món hoặc chuyến trực tiếp hoàn thành. |
| Giao hàng và thu hộ | Chuyến hoàn thành theo ngày kết thúc. Tách phí giao khỏi hàng. COD khách tự gửi theo `cod_vnd`, còn lại lấy giá trị hàng trừ số đã trả. Cần chứng từ xác nhận thực thu và chuyển trả. |
| Tài xế | Theo phân công hoàn thành, đếm tài xế khác nhau. Thu nhập ước tính bằng phí giao trừ hoa hồng thực trừ ví. Tách ưu đãi và đánh dấu khi số chuyến, phí hoặc hoa hồng cần rà. |
| Phí quán | `shop_fee_accruals` theo ngày phát sinh. `shop_wallet_settlements` theo ngày quyết toán có thể thu cả nợ cũ. Không cộng hai số. |
| Khiếu nại và hoàn trả | Đếm theo ngày tạo. Theo dõi riêng điều chỉnh hoa hồng chờ xử lý và hoàn cho tài xế đã thực hiện. Hoàn rút ví quán là một loại bút toán riêng. |
| Ví | Cộng theo ngày ghi sổ của hai sổ ví. Biến động ròng từng ví là tổng có dấu. Nạp gồm các kênh. Theo dõi riêng yêu cầu rút tạo trong kỳ đang chờ đối soát. |
| SePay | Chỉ xét tiền vào theo ngày giao dịch trong inbox. Gom CREDITED và LINKED theo yêu cầu, đếm riêng thông báo lặp. Mỗi yêu cầu chỉ khớp một lần khi có đúng một nguồn nạp cùng kỳ và số tiền các thông báo, tiền nạp thực nhận, bút toán ghi tăng trùng nhau. Ngày ghi sổ có thể khác ngày nhận tiền. Tách chờ xử lý, bỏ qua và chưa khớp. |

Đây là báo cáo nội bộ, chỉ đối chiếu phần ngân hàng có dữ liệu SePay. Chưa có căn cứ để tự điền doanh thu công ty, phải trả từng nhóm đối tác, thuế khấu trừ thay hay số đơn và số tiền thực hoàn cho khách. Giữ nguyên [danh mục nghĩa vụ, nguồn và quy trình cập nhật](admin-compliance-calendar.md), gồm 35 mục nháp. Cần xác nhận phạm vi từng nền tảng, mẫu kê khai, đối tượng và phương pháp thuế trước khi sử dụng cho nghĩa vụ chính thức. Không tính thuế, nộp hồ sơ hoặc gửi tệp ra bên ngoài.

## API và quyền

| Thao tác | Điều kiện với ADMIN |
| --- | --- |
| `GET /v1/admin/compliance/reports` | Xem được SHOP và DRIVER, có đủ `compliance.read`, `compliance.finance.read`, `wallet.read`, `report.read`. Bỏ cả hai tham số ngày hoặc truyền `from` và `to` dạng YYYY-MM-DD. |
| `POST /v1/admin/compliance/reports/export` | Như xem và thêm `compliance.export`, `report.export`. Gửi CSRF, khóa idempotency, nội dung gồm `from`, `to`, `format` (csv hoặc xlsx) và `fingerprint` nhận khi xem. Trả tệp dạng base64. |

SYSTEM dùng quyền hệ thống hiện có. Không tự cấp quyền cho ADMIN. Tài khoản chỉ đọc tài liệu được giao không có quyền xem báo cáo. Máy chủ kiểm tra lại phiên và quyền cả khi phát lại kết quả. Từ chối thiếu quyền (403), kỳ không hợp lệ (400), số liệu thay đổi trước lần xuất mới (409).

## Luồng dữ liệu và vận hành

~~~text
Đơn, chuyến, khiếu nại ─┐
                         ├─ Một SELECT tổng hợp → kỳ, chỉ tiêu và SHA-256 → Admin
Ví, phí, SePay ─────────┘                   └─ kiểm lại khi xuất → CSV hoặc XLSX
Phiên và quyền → ComplianceReportService → audit và lưu kết quả xuất theo khóa
~~~

SQL ví nằm trong `finance/wallet/wallet-report-ctes.ts`. Bộ đọc `admin/compliance/report-reader.ts` ghép các phần cố định, truyền tham số thời gian và dùng cùng ảnh chụp PostgreSQL. Tiền VND nguyên. Mỗi lần xem hoặc xuất thành công ghi nhật ký `compliance_report` cùng giao dịch. Lần phát lại hợp lệ dùng kết quả được mã hóa theo cơ chế hiện hành. Tệp tổng hợp không chứa danh sách khách, số tài khoản hoặc nội dung chuyển khoản.

PR 4 không có migration hay tác vụ nền. Phát hành backend và Admin cùng phiên bản theo quy trình riêng sau khi có phê duyệt. Nếu cần quay lại, thu hồi quyền xuất mới trước khi khôi phục cả hai ứng dụng về phiên bản trước. Giữ nguyên dữ liệu, sổ ví, nhật ký và lịch sử.

## Kiểm tra

Trên DB kiểm thử có guard, chạy `npm run test:integration -- admin-compliance m12-access.int m04-sepay-auto-topup.int`. Kiểm tra ranh giới ngày Việt Nam, chuỗi tìm lại, GMV, COD, ví trước và sau, thông báo trùng, thu hồi quyền, phát lại, xuất và audit. Chrome qua HTTPS kiểm tra thay kỳ, bộ lọc, tải CSV và bố cục 1440, 768, 390, 320 px. Unit kiểm tra năm nhuận, số lớn và xung đột. Kết quả theo SHA ghi trong PR gắn với #640.
