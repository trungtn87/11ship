# Chợ cá nhân trong 11Food

Người bán dùng tài khoản cá nhân và thực hiện vai trò của quán trên từng đơn. Không cần mở cửa hàng. Giỏ đồ ăn, lịch sử đơn món và tab Gọi ship riêng vẫn hoạt động độc lập.

## Bật và tắt

Tài khoản SYSTEM mở **Admin Web → Cấu hình tập trung → Chợ cá nhân 11Food → Sửa**. Hai công tắc mặc định tắt. Khi thay đổi cần nhập lý do và xác nhận. Lịch sử lưu người thực hiện và giá trị cũ, mới.

- **Chợ cá nhân 11Food** (`market_enabled`) hiện lựa chọn **Đồ ăn | Chợ** dưới địa chỉ ở Trang chủ. Ứng dụng khởi động ở Đồ ăn. Tắt công tắc sẽ chặn duyệt danh sách công khai, đăng tin, báo giá và tạo đơn mới ngay tại API. Thời hạn tin vẫn chạy. Đơn đã đặt tiếp tục được xác nhận, gọi ship, hủy, theo dõi và xử lý trả hàng trong **Đơn hàng → Chợ**.
- **Duyệt tin trước khi đăng** (`market_moderation_enabled`) áp dụng cho tin mới và tin đăng lại. Khi bật, tin chờ SYSTEM duyệt mới hiển thị. Tắt công tắc này không tự xuất bản tin đã vào hàng chờ. Trong cả hai chế độ, máy chủ kiểm tra tên hàng, đơn vị và mô tả với danh sách từ cấm `menu_moderation_terms` của món ăn. Tin vi phạm bị từ chối với `MARKET_BANNED_TERM`.
- 11Food kiểm tra cấu hình lúc khởi động, trở lại từ nền, vào Chợ và mỗi hai phút khi ở tiền cảnh. Nếu không đọc được cấu hình, Trang chủ về Đồ ăn. Mục Chợ vẫn hiện trong Đơn hàng nếu có lịch sử. Khi lịch sử tạm lỗi, ứng dụng giữ mục đang hiện đến lần kiểm tra sau. Đổi tài khoản sẽ xóa trạng thái lịch sử cũ.

## Đăng bán và mua hàng

1. Chọn **Chợ → Đăng bán**, chọn ảnh, nhóm hàng, mô tả, giá theo đơn vị, thời gian hiển thị, hạn dùng nếu có và điểm lấy đã ghim trong vùng phục vụ. Không nhập tồn kho. Mỗi người được đăng tối đa 30 tin trong 24 giờ. Thời hạn là 2, 6, 24, 72 hoặc 168 giờ theo giờ máy chủ. Hạn dùng phải dài hơn hạn tin trên một giờ và được kiểm lại lúc xác nhận, gọi ship và lấy hàng.
2. Trong **Tin của tôi**, người bán tạm ẩn, hiện lại hoặc tự bấm **Đã bán hết**. Tin hết giờ hoặc bán hết có thể kiểm tra và đăng lại. Hết giờ chỉ ngăn mua mới. Đặt, hủy hay hoàn hàng đều không làm thay đổi số lượng hoặc tự chuyển tin sang hết hàng.
3. Người mua chọn 1–999 đơn vị của một tin, tổng tiền hàng tối đa 10 triệu đồng. Xem hai mức phải trả rồi cho phép người bán gọi ship từ đơn. Chợ dùng `ORDER_PLACEMENT_LIMITS` của 11Food, tối đa 3 đơn mở và 10 đơn mới trong 60 phút cho mỗi người mua. Đếm riêng đơn Chợ, kể cả đơn đã hủy trong giới hạn tần suất. Gửi lại cùng khóa yêu cầu không tạo thêm đơn.
4. Người bán vào **Đơn hàng → Chợ → Tôi bán**, xác nhận hoặc từ chối kèm lý do trong 10 phút. Không giữ hàng. Sau khi xác nhận hoặc duyệt lại phí, có 15 phút để gọi ship. Khi lượt đầu dừng tìm tài xế, người bán có 5 phút để tìm lại một lần.

## Tiền hàng và phí giao

Người bán chọn **Người mua** hoặc **Người bán** trả phí lúc gọi hoặc tìm lại shipper. Đơn Chợ lưu `fee_payer` là `CUSTOMER` hoặc `SHOP`, tương ứng `RECIPIENT` hoặc `SENDER` trên chuyến. Nếu phí người mua phải trả thay đổi khi tính lại tuyến hoặc chuyển từ người bán sang người mua, người mua phải duyệt lại trước khi gọi. Khi shipper đề xuất phí mới, bên trả phí quyết định. Người mua xem **Tôi mua → Xem chuyến và phí giao**, người bán xử lý tại **Tôi bán**.

Ví dụ với tiền hàng 90.000đ và phí giao 15.000đ, 11Ship hiển thị khoản ứng trước khi nhận chuyến và khi xác nhận lấy hàng.

| Bên trả phí | Shipper ứng cho người bán | Shipper thu phí từ người bán | Người mua trả lúc nhận |
| --- | ---: | ---: | ---: |
| Người mua | 90.000đ | 0đ | 105.000đ |
| Người bán | 90.000đ | 15.000đ | 90.000đ |

Không thu hoa hồng sàn của người bán. Phí nền tảng, giữ và giải phóng tiền của shipper theo quy định hiện hành của 11Ship. Ứng tiền và hoàn ứng là giao nhận trực tiếp, không tạo giao dịch ví người bán.

## Hủy, trả hàng và kiểm duyệt

- Trước khi lấy hàng, người mua bấm **Hủy đơn**. Nếu đã có chuyến, hệ thống dừng chuyến, kết thúc phân công, giải phóng khoản giữ và cập nhật `market_orders` cùng `market_events` trong một transaction. Khi tìm lại và hủy đồng thời, yêu cầu hủy kiểm tra chuyến mới nhất dưới khóa đơn.
- Sau khi lấy hàng, hủy sẽ mở sự cố, shipper còn giữ hàng. Người bán xem mã và trạng thái chuyến, gọi shipper trong **Tôi bán**, nhận lại hàng và hoàn tiền ứng trước khi bấm **Đã nhận lại hàng**. Xác nhận đóng sự cố và ghi nhật ký. Chặn xóa tài khoản người mua, người bán hoặc tài xế còn liên quan tới sự cố mở.
- SYSTEM vào **Duyệt tin và báo cáo** để xem ảnh và nội dung, nhập lý do rồi duyệt, giữ hoặc gỡ tin. Ảnh chờ duyệt yêu cầu quyền SYSTEM. Báo cáo lại của cùng người không đổi báo cáo đã xử lý thành chờ duyệt. Gỡ tin hủy đơn và chuyến chưa lấy hàng, kể cả chuyến đã có tài xế. Chuyến đã lấy hàng tiếp tục xử lý. Tin bị gỡ không được đăng lại. Mã `MARKET_BLOCKED` dành cho tin bị gỡ, `MARKET_USE_BY` dành cho hạn sử dụng.

## Dữ liệu và triển khai

- API `/v1/market` dùng quyền cá nhân FOOD. Ghi dữ liệu dùng `Idempotency-Key`. Máy chủ gọi định tuyến bên ngoài transaction, sau đó kiểm tra lại phiên bản và tọa độ, giá, thời hạn và quyền trước khi ghi. Báo giá không trả khoảng cách chính xác. Tin công khai chỉ hiện tên hiển thị và vùng, người bán không xem địa chỉ giao. Người mua và link công khai chỉ nhận vị trí shipper sau khi lấy hàng, link còn cần bật chia sẻ. Không cho đổi địa chỉ chuyến Chợ.
- Ảnh PNG được loại siêu dữ liệu, tối đa 2.400.000 byte, mỗi chiều 1–1.280 pixel. Ảnh công khai có cache 60 giây. Nginx giới hạn riêng `/v1/market/images/` theo IP ở 120 yêu cầu/phút với burst 48. Ảnh kiểm duyệt có `no-store`. Khi hoàn tất xóa tài khoản, xóa ảnh và thông tin nhận diện trong tin, địa chỉ của người mua đã xóa, ghi chú, lý do và các đánh dấu liên quan. Giữ số tiền và liên kết lịch sử với tài khoản đã ẩn danh.
- `market_delivery_links` nối tối đa hai lượt của một đơn với nguồn `MARKET`. API giao hàng sử dụng luồng `CUSTOMER`, người mua ủy quyền và người bán gọi chuyến. Báo cáo tính giá trị hàng một lần trong kỳ, theo lượt đầu nằm trong kỳ. Kỳ chỉ chứa lượt tìm lại vẫn có tiền hàng. Trạng thái giao dịch phản ánh lượt cuối.
- Migration `1801785600000_market.sql` chưa phát hành, gồm 5 bảng và 2 view. Khi được duyệt, áp dụng schema và `ops/selfhosted/02-runtime-grants.sql` rồi kiểm tra `04-check-runtime-grants.sql`. Thiếu bảng, view hoặc quyền cần thiết thì cấu hình trả `enabled=false` và chặn bật Chợ. Đặt món và Gọi ship riêng không phụ thuộc các bảng này. Khi khôi phục đủ quyền và schema, công tắc đã lưu có hiệu lực trở lại.
- Đồng bộ backend, Admin Web, cấu hình nginx (đăng tin tối đa 3600 KiB và giới hạn ảnh), 11Food và 11Ship trước khi mở. Không dùng lại cơ sở dữ liệu từ bản nháp trước. Muốn ngừng nhận đơn thì tắt Chợ và xử lý hết đơn, chuyến và sự cố trước khi quay lại backend cũ. Không hạ schema đã có lịch sử tin, chuyến hoặc cấu hình.

## Kiểm tra trước khi mở

Giữ một giỏ món và bản nháp Gọi ship, thử bật và tắt Chợ khi đủ và khi thiếu dữ liệu Chợ. Thử hai khách đặt cùng tin, gửi lặp khi mất mạng, tranh chấp tìm lại và hủy, hai bên trả phí, gỡ tin trước và sau lấy, hoàn hàng và xóa tài khoản. Trên thiết bị thật cần kiểm tra ảnh, cuộc gọi, thông báo đẩy, tác vụ nền và quy trình bàn giao tiền ứng.
