# Đăng nhập Zalo thật cho Mini App 11Food (chỉ khi Owner ra lệnh)

Mini App đăng nhập bằng hai lần gọi sang `https://graph.zalo.me` từ backend: lấy id Zalo (`/v2.0/me?fields=id`, có `appsecret_proof`), rồi chỉ khi id chưa liên kết mới lấy số điện thoại (`/v2.0/me/info`). Token số điện thoại dùng một lần và hết hạn sau 2 phút; backend không gọi lại lần hai.

## 1. Máy chủ có được gọi ra ngoài không

Unit `ops/vinahost/11ship-staging.service` không có `IPAddressDeny`/`IPAddressAllow` và cho phép `AF_INET AF_INET6`, nên backend gọi được `graph.zalo.me` qua HTTPS (cổng 443). Nếu sau này thêm tường lửa chặn đi ra, phải mở `graph.zalo.me:443`.

Kiểm trên VPS (không in khoá):

```bash
curl -sS -o /dev/null -w '%{http_code}\n' --max-time 5 https://graph.zalo.me/v2.0/me
```

Kết quả bất kỳ mã HTTP (kể cả 4xx) là gọi ra được; lỗi kết nối hoặc timeout nghĩa là bị chặn.

## 2. Đặt khoá bí mật của Zalo App (không hiện ra màn hình, không vào lịch sử lệnh)

Khoá lấy ở trang quản lý Zalo App (Khoá bí mật của ứng dụng). Không dán vào chat, không ghi vào repo.

```bash
read -rsp 'ZALO_APP_SECRET_KEY: ' ZALO_APP_SECRET_KEY; echo
umask 077
grep -q '^ZALO_APP_SECRET_KEY=' /etc/11ship/staging.env || printf 'ZALO_APP_SECRET_KEY=%s\n' "$ZALO_APP_SECRET_KEY" >> /etc/11ship/staging.env
grep -q '^ZALO_IDENTITY_ADAPTER=' /etc/11ship/staging.env || echo 'ZALO_IDENTITY_ADAPTER=zalo' >> /etc/11ship/staging.env
unset ZALO_APP_SECRET_KEY
systemctl restart 11ship-staging
```

Nếu đã có dòng `ZALO_APP_SECRET_KEY=` cũ thì sửa dòng đó bằng trình soạn thảo thay vì chạy lại lệnh trên. Đặt `ZALO_IDENTITY_ADAPTER=zalo` mà thiếu `ZALO_APP_SECRET_KEY` thì backend không khởi động và chỉ báo tên biến thiếu.

## 3. Các biến liên quan (đặt trước khi bật công tắc)

`ZALO_ID_HMAC_SECRET` (32 byte base64, đặt một lần, không đổi), `ZALO_MINIAPP_ID`, `ZALO_MINIAPP_ALLOWED_ORIGINS`, rồi mới bật công tắc `zalo_ordering_enabled` trong trang quản trị.

## 4. Hành vi cần biết

- Id Zalo đã liên kết: đăng nhập chỉ gọi lần lấy id, không xin lại số.
- Số điện thoại đã có tài khoản 11Food: Mini App hỏi mật khẩu tài khoản đó một lần để liên kết; mỗi lần thử lại Mini App xin token số mới.
- Zalo lỗi, quá 5 giây hoặc trả dữ liệu hỏng: trả 503 `ZALO_UNAVAILABLE`, không tạo tài khoản hay phiên.
- Tối đa 30 lần đăng nhập mỗi phút mỗi IP (kiểm trước khi gọi Zalo); mỗi tài khoản giữ tối đa 5 phiên Zalo còn hiệu lực (phiên cũ nhất bị thu hồi).
- Nhật ký và audit không ghi token, khoá, số điện thoại hay id Zalo thô.
- CHƯA kiểm với Zalo thật: kiểm thử dùng máy chủ giả. Lần đầu bật nên thử bằng tài khoản Owner trước khi mở cho khách.
