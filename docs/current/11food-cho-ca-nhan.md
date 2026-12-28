# Chợ cá nhân trong 11Food

## Bật và tắt

Mặc định `market_enabled` là **tắt**. Dùng tài khoản SYSTEM vào **Admin Web → Cấu hình tập trung → Chợ cá nhân 11Food → Sửa**. Chọn trạng thái, nhập lý do và xác nhận. Trong thẻ này cũng có lịch sử thay đổi và mục **Tin bị báo cáo** để giữ hoặc gỡ tin kèm lý do.

- **Bật** để hiện **Đồ ăn | Chợ** dưới địa chỉ ở Trang chủ. Ứng dụng luôn khởi động ở Đồ ăn. Chợ giữ bộ lọc riêng. Tab Gọi ship mở quy trình gửi đồ độc lập.
- **Tắt** để ngừng duyệt tin, đăng tin, báo giá và tạo đơn mới ngay ở API. Ứng dụng kiểm tra khi khởi động, trở lại từ nền, vào Chợ và mỗi hai phút khi ở tiền cảnh. Nếu không đọc được cấu hình, Trang chủ quay về Đồ ăn và ứng dụng vẫn hỏi lịch sử của tài khoản đang đăng nhập. Nếu lịch sử tạm lỗi, mục Chợ đang hiện trong Đơn hàng được giữ đến lần kiểm tra tiếp theo. Đổi tài khoản sẽ xóa trạng thái lịch sử cũ. Màn hình con đang mở có thể hiển thị dữ liệu cũ nhưng máy chủ từ chối đơn mới.
- **Đơn đã tạo** vẫn có thể xác nhận, từ chối, hủy, gọi ship và theo dõi. Tài khoản có giao dịch giữ mục **Đơn hàng → Chợ** để xem lịch sử. Tắt công tắc không tạm dừng đồng hồ của tin. Khi mở lại, chỉ tin đủ điều kiện và còn thời hạn mới hiện.

## Luồng thử với hai tài khoản cá nhân và một tài xế

1. Trước khi bật, đặt món thử, giữ một giỏ chưa thanh toán và tạo chuyến Gọi ship độc lập trong môi trường thử. Kiểm tra lịch sử và việc chuyển tab khi bật/tắt BXH.
2. Tài khoản A chọn **Chợ → Đăng bán**. Chụp hoặc chọn một ảnh, điền nhóm hàng, quy cách, giá theo đơn vị, số lượng, thời gian hiển thị, hạn dùng nếu có và địa chỉ lấy đã ghim. Với thực phẩm, ghi ngày đóng gói và cách bảo quản trong mô tả. Địa chỉ lấy phải có vùng phục vụ hợp lệ. Không cần mở quán.
3. Vào **Tin của tôi** trên Chợ hoặc trong Tài khoản để tạm ẩn, hiện lại hoặc đánh dấu bán hết. Tin đã bán hết hoặc hết giờ phải được chủ tin kiểm tra và đăng lại. Tin bị gỡ không được dùng để đăng lại.
4. Tài khoản B chọn hàng, số lượng và địa chỉ nhận. Kiểm tra tiền hàng, phí giao và tổng tiền. B chủ động cho phép A gọi giao hàng từ đơn này. Giỏ món giữ nguyên.
5. A mở **Đơn hàng → Chợ → Tôi bán**. Xác nhận hoặc từ chối kèm lý do. Tắt Chợ để thử chặn đơn mới trong khi A tiếp tục gọi ship từ đơn đã xác nhận. Nếu bảng giá hoặc tuyến thay đổi làm đổi phí, B cần đồng ý phí mới trước khi A gọi lại.
6. Tài xế dùng 11Ship để nhận, lấy và giao hàng theo luồng hiện hành. B mở **Tôi mua → Xem chuyến và phí giao** để theo dõi và phản hồi đề xuất phí của tài xế. A xem tiến độ trong **Tôi bán**. Kiểm tra chuyến không lẫn vào lịch sử Giao hàng riêng, đơn không xuất hiện trong Đơn món hay doanh thu quán.
7. Kiểm tra lại đơn món, giỏ món và chuyến riêng ở bước 1. Thử đổi tài khoản, nhận thông báo, mất kết nối khi đặt hoặc gọi ship, từ chối đơn, hết hạn và tình huống hai khách cùng mua số hàng cuối.

## Quy tắc đang áp dụng trong mã

| Nội dung | Giá trị thử nghiệm |
| --- | --- |
| Thời hạn tin | 2, 6, 24, 72 hoặc 168 giờ theo giờ máy chủ. Tối đa 30 tin trong 24 giờ mỗi người bán. |
| Giới hạn | Mỗi đơn mua một tin, từ 1 đến 999 đơn vị nguyên. Tổng tiền hàng theo trần thu hộ 10 triệu đồng của giao hàng. |
| An toàn | Hạn dùng nếu nhập phải dài hơn thời hạn tin trên một giờ. Kiểm tra lại khi xác nhận, gọi ship và lấy hàng. |
| Giữ hàng | 10 phút chờ xác nhận. Sau khi xác nhận hoặc duyệt phí mới, có 15 phút để gọi ship. Hết giờ hiển thị chỉ chặn đơn mới. |
| Tìm tài xế | Dùng thời hạn hiện tại của 11Ship. Sau lần đầu dừng tìm, có một lượt thử lại trong 5 phút. Lượt tìm lại nối với chuyến đầu. Báo cáo giao dịch tính một lần theo ngày của chuyến đầu và trạng thái của lượt cuối. Không tự trả tồn khi có sự cố sau lấy hàng. |
| Phí | Máy chủ tính theo tuyến và bảng giá hiện hành. Thu hộ đúng tiền hàng, người nhận trả thêm phí giao một lần. Không thu thêm phí bán. |
| Riêng tư | Tin chỉ công khai tên hiển thị và vùng. Ảnh được mã hóa lại thành PNG và bỏ siêu dữ liệu. Địa chỉ và số điện thoại lưu riêng. Người bán không thấy địa chỉ giao của khách. Tài xế xem đề nghị nhận chuyến thấy nhãn “Người bán trên Chợ”. Trong chat, tin của khách mang tên “Người mua”. |

## Phạm vi kỹ thuật và phát hành

- Mã Flutter nằm trong `mobile/food/lib/market`. Hai vị trí ghép vào thư viện dùng chung là Trang chủ và Đơn hàng. Đích mở thông báo có thêm mã đơn Chợ và phía mua hoặc bán.
- API `/v1/market` dùng xác thực FOOD và quyền cá nhân. Lệnh ghi dùng `Idempotency-Key`. Việc giữ hàng khóa tin và kiểm tra lại số lượng. Đơn và nhật ký đồng ý phí nằm trong `market_orders` và `market_events`. Liên kết `market_delivery_links` gắn đơn với từng chuyến. Nguồn trong `app.deliveries` là `MARKET`. API trả `CUSTOMER` để dùng chung luồng phí và giao hàng của 11Ship. Người mua là người yêu cầu theo ủy quyền, người bán là tác nhân gọi giao. Chặn sửa địa chỉ của chuyến liên kết.
- Trước khi chạy backend mới, áp dụng migration `1801785600000_market.sql` và quyền mới trong `ops/selfhosted/02-runtime-grants.sql`, kiểm tra bằng `04-check-runtime-grants.sql`. Nếu thiếu bảng, view hoặc quyền cần thiết của Chợ, API cấu hình trả `enabled=false` dù giá trị đã lưu là bật. Thao tác bật bị từ chối. Khi sửa xong dữ liệu hoặc quyền, trạng thái có hiệu lực trở lại theo công tắc đã lưu. Đơn món và Gọi ship riêng không truy vấn bảng Chợ. Mẫu nginx giới hạn riêng đường dẫn đăng tin ở 3600 KiB. Áp dụng theo hướng dẫn tải ảnh trong runbook khi được duyệt. Cập nhật đồng bộ Admin Web và backend, sau đó phân phối bản 11Food mới theo quy trình được duyệt.
- Khi cần ngừng nhận đơn, dùng công tắc. Không hạ schema khi đã có lịch sử tin hoặc cấu hình. Xử lý hết đơn và chuyến Chợ đang mở trước khi quay về backend cũ. Truy vấn lịch sử và chi tiết chuyến riêng ở bản main trước Chợ chỉ đọc `CUSTOMER`, nên bỏ qua cả hai lượt của chuyến `MARKET`. Bản cũ không xử lý hoặc tổng hợp đầy đủ giao dịch Chợ. Không dùng lại cơ sở dữ liệu thử của bản nháp đã ghi chuyến Chợ dưới nguồn `CUSTOMER`.
- Trước khi mở thật cần kiểm tra thiết bị, ảnh chụp, push và tác vụ nền, xác nhận quy trình tài xế bàn giao tiền thu hộ, điều kiện bán thực phẩm và xử lý khiếu nại. Trạng thái giao xong không xác nhận người bán đã nhận tiền. Chưa có ví hay đối soát bán hàng cá nhân riêng.
