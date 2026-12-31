# 11Ship Business Dashboard

Mở `https://<cùng-origin-Web-Admin>/business/`, đăng nhập SYSTEM/ADMIN theo luồng Web Admin đang có. Phiên, TOTP, CSRF và quyền tài chính được dùng chung. Android: menu trình duyệt → Cài ứng dụng. iPhone: Safari → Chia sẻ → Thêm vào màn hình chính; bật thông báo từ PWA đã cài trên iOS hỗ trợ Web Push.

- Báo cáo M12, bộ lọc ngày/tháng, kỳ trước theo cùng khoảng thời gian đã trôi qua; làm mới khoảng 30 giây khi màn hình đang mở. Giao dịch = Order + lần gọi DIRECT đầu tiên; không cộng Delivery của Order hay gọi lại. Tiền hàng là giá trị giao dịch tạo trong kỳ, gồm cả đơn hủy; phí ship là tiền của các bên, nạp ví là ký quỹ, hoa hồng theo sổ cái. Tiền quán ghi riêng theo ngày xác nhận, không tự gộp vào doanh thu hoa hồng.
- Mỗi yêu cầu có chat và lịch sử hệ thống riêng. Chỉ người sở hữu và quản trị có `wallet.read` được xem/chat; hồ sơ kết thúc chỉ đọc. Giữ lịch sử tài chính, không tự xóa. Bản này chỉ gửi văn bản; chưa nhận ảnh chứng từ.
- Nạp shipper dùng nguyên API ghi sổ M04. Thanh toán quán xác nhận thủ công với `wallet.topup.record`, không tạo ví, thuê bao, quyền hay kích hoạt quán. Mã giao dịch ngân hàng dùng chung registry chống trùng với nạp/rút ví; idempotency và audit nằm trong cùng transaction.
- 11Ship: chi tiết nạp tiền → Trao đổi với quản trị; hoặc Tài khoản → Trao đổi nạp tiền. 11Food trong vai trò quán: Tài khoản → Thanh toán và trao đổi.
- Thông báo tài chính/chưa đọc luôn có trong PWA. Nhắc một lần sau 30 phút chờ. Web Push chỉ hiển thị “Có cập nhật mới cần kiểm tra”, mở đúng chat; từ chối quyền hoặc lỗi push không làm mất yêu cầu. Subscription bị ràng buộc phiên và kiểm lại tài khoản/TOTP/quyền trước khi gửi. Không lưu API response, tài chính, chat hoặc credential vào bộ nhớ offline.

## Trang điều hành

Sau khi đăng nhập Mini Business tại `/business/`, chọn Admin Web hoặc Trang điều hành. Liên kết phụ mở bảng vận hành Mini Business. Các liên kết chat, tài chính, thông báo và khôi phục mật khẩu tiếp tục mở đúng chức năng. Trên PC, thanh trên của Admin Web có liên kết Trang điều hành, và trang báo cáo có liên kết quay lại Admin Web.

Ứng dụng báo cáo ở `/dieu-hanh/` dùng chung phiên quản trị, bộ giao diện và các kiểm tra quyền phía máy chủ. Chọn Tổng quan, Vận hành, Tài chính, Marketing hoặc Dự án. Các báo cáo PostgreSQL có bộ chọn kỳ theo giờ Việt Nam. Giao dịch gồm đơn món và yêu cầu giao trực tiếp đầu tiên, tính theo ngày tạo. Khi có lượt gọi lại, trạng thái lấy theo lượt cuối. Biểu đồ chi tiết cần quyền xem cả Quán và Shipper. Hoa hồng và đối soát lấy từ báo cáo sổ cái có quyền tài chính tương ứng.

GitHub hiển thị số issue và PR đang mở, bốn mục cập nhật gần nhất mỗi nhóm, issue giao Owner theo nhãn `agent:owner`, issue có nhãn `blocked` khi kho có định nghĩa nhãn, và mốc đang mở. Số mốc đến hạn tính từ ngày đồng bộ đến hết ngày thứ bảy theo giờ Việt Nam. Kho có hơn 100 mốc sẽ hiển thị danh sách giới hạn và ghi thiếu tổng nếu chưa đủ dữ liệu. Kết quả đồng bộ có hiệu lực mười phút và có dấu thời gian.

Chỉ số chưa có nguồn, gồm ngân sách, chi phí kênh và nguồn khách đầu tiên, hiển thị **Thiếu dữ liệu**. Số 0 từ nguồn được hiển thị là 0. Marketing có kế hoạch thí điểm đề xuất, tách khỏi kết quả đã ghi nhận.

## Cấu hình khi được phép phát hành

Chưa chạy trên VPS. Khi có ủy quyền merge/deploy/migration riêng, áp dụng migration `1796688000000_business-dashboard` và quyền mới trong `ops/selfhosted/02-runtime-grants.sql` và `03-runtime-function-grants.sql`, build backend và admin-web cùng SHA theo quy trình hiện hành. Không chạy down khi đã có dữ liệu tài chính (migration có chốt chặn).

Web Push tùy chọn, không cấu hình vẫn có danh sách chờ/thông báo:

- `BUSINESS_PUSH_PUBLIC_KEY`: khóa công khai VAPID P-256 dạng base64url.
- `BUSINESS_PUSH_PRIVATE_KEY`: khóa riêng tương ứng, chỉ ở server.
- `BUSINESS_PUSH_SUBJECT`: `mailto:` của người vận hành hoặc URL HTTPS liên hệ.

Tạo một cặp khóa bằng `node -e "console.log(require('web-push').generateVAPIDKeys())"` ở môi trường vận hành riêng; giữ khóa ổn định, không commit khóa. Khai báo cả ba biến hoặc để trống cả ba; cấu hình thiếu/sai sẽ từ chối khởi động. Cần HTTPS và outbound HTTPS đến FCM/Mozilla/Apple Web Push. Không dùng FCM Android credential làm VAPID.

Thiết bị chưa hỗ trợ/cấp quyền push vẫn sử dụng danh sách và chat online. Push có thể trùng khi mạng mất đúng lúc provider đã nhận; không bao giờ làm trùng thao tác tài chính. Chưa kiểm nghiệm thu trên điện thoại thật.

Thông báo Discord một chiều (tùy chọn, độc lập với Web Push):

- `BUSINESS_DISCORD_WEBHOOK_URL`: webhook Discord dạng `https://discord.com/api/webhooks/<id>/<token>` (hoặc `discordapp.com`). Để trống = tắt hoàn toàn, không lỗi. Sai định dạng thì backend từ chối khởi động. Owner tự dán webhook vào file env trên VPS; không commit, không ghi vào tài liệu hay log.
- Khi có yêu cầu nạp/thanh toán mới, hoặc tin nhắn mới từ shipper/quán (tin do admin gửi không báo), backend gửi MỘT tin: “Có cập nhật mới ở Trao đổi tài chính”, loại, mã (ví dụ Nạp ví SH000002), số tiền yêu cầu và link `https://<origin Web Admin>/business/chat?request=<id>`. Nhiều tin cùng yêu cầu trong một đợt gộp thành một thông báo. Nội dung chat, số dư và dữ liệu cá nhân không bao giờ đưa vào Discord.
- Trạng thái được lưu trong `app.business_discord_jobs` (migration `1798502400000_business-discord-notify`), ghi cùng transaction với tin nhắn. Việc ghi hàng đợi chỉ cảnh báo khi lỗi: không bao giờ rollback giao dịch tài chính, và khi đó đúng một thông báo bị mất.
- Mỗi lần chỉ xử lý một yêu cầu: claim các job của yêu cầu đó ngay trước khi gửi, với lease 90 giây (lớn hơn timeout gửi 10 giây). Trước khi gửi kiểm tra lease còn thuộc lần claim này.
- Mỗi lần gửi thử (kể cả bị 429) dùng một trong ba lượt. Lỗi mạng/5xx chờ 60 giây rồi 300 giây; hết lượt thì FAILED. Mỗi lần chạy gửi tối đa 10 tin.
- Thông báo cũ hơn 15 phút khi kênh được bật (hoặc bật lại) bị đánh SKIPPED, không gửi. Khi kênh tắt, thông báo đang chờ cũng là SKIPPED.
- Giới hạn: nếu Discord đã nhận tin nhưng ghi SENT trong DB thất bại, lease hết hạn và đúng tin đó có thể được gửi thêm một lần.
- Link dùng scheme và host của `OPS_ADMIN_BASE_URL` (hoặc origin Admin đầu tiên được phép); path và query của biến đó không đi vào link hay Discord. Nếu không có origin hợp lệ, tin vẫn gửi nhưng ghi đường dẫn “Web Admin → Business → Trao đổi tài chính” thay vì link.
- Chạy trong vòng tick sẵn có của Business Push (10 giây), không có timer mới.

## Người dùng mỗi ngày

Trang Tổng quan có mục "Người dùng hôm nay" và bảng 7 ngày gần nhất, tách Khách, Quán, Shipper và tổng số người khác nhau mỗi ngày (giờ Việt Nam). Không có công tắc: luôn ghi và luôn hiện.

- Bảng `app.daily_active_users` (migration `1801872000000_daily-active-users`) chỉ lưu ngày, mã người dùng, vai trò và ứng dụng; không lưu IP, thiết bị hay thông tin cá nhân khác. Khóa chính gồm cả bốn cột nên ghi lại cùng ngày không tạo dòng trùng.
- Backend ghi khi xác thực bearer thành công và phiên có vai trò CUSTOMER, SHOP hoặc DRIVER: tối đa một lần mỗi phiên mỗi ngày (nhớ trong bộ nhớ), chạy ngoài transaction của request. Lỗi ghi chỉ ghi cảnh báo `daily_active_write_failed` (tối đa một lần mỗi phút), không làm hỏng hay chặn request hay đăng nhập.
- Số liệu chỉ có từ lúc deploy bản này; giao diện ghi rõ "tính từ lúc bắt đầu ghi". Backend nhiều tiến trình có thể ghi trùng một lượt, bị bỏ qua nhờ khóa chính.
- Triển khai: áp migration và grants (`02-runtime-grants.sql`: SELECT, INSERT) trước khi chạy backend mới; `vps-update.py` làm cả hai. Backend cũ bỏ qua bảng này. Dọn dữ liệu go-live: bảng nằm trong danh sách WIPE.
- Xóa tài khoản vĩnh viễn không xóa dòng ở bảng này; dòng chỉ chứa mã người dùng, không có thông tin cá nhân.
