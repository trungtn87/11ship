# Khôi phục tài khoản SYSTEM trên máy chủ (VPS)

Dùng khi người giữ tài khoản SYSTEM **quên mật khẩu** hoặc **mất điện thoại cài Authenticator**. Chỉ chạy trên VPS, bằng operator
có quyền SSH. Không có đường HTTP/SMS nào làm việc này. Lệnh dùng đúng chốt đích của `admin-auth:bootstrap-system`
(`DB_REMOTE_TARGET=SELF_HOSTED`, `localhost:5432/ship11_staging`, role `ship11_migrator`, TLS xác minh đầy đủ).

Lệnh chạy bằng role `ship11_migrator` (chủ schema `app`), nên đã có đủ quyền SELECT/UPDATE/DELETE/INSERT trên các bảng mà nó chạm
(`users`, `admin_memberships`, `admin_totp_factors`, `admin_sessions`, `admin_auth_challenges`, `audit_logs`, bảng phiên người dùng).
Không cần cấp thêm quyền và không đổi quyền của `ship11_app`.

Một lần chạy `--apply` làm trong **một transaction**: đặt mật khẩu mới (Argon2id), thu hồi mọi phiên ứng dụng và phiên admin của SYSTEM,
vô hiệu các bước đăng nhập dở, xoá yếu tố TOTP (nếu chọn) và ghi audit `admin.auth.system_recovered_on_server.v1`. Lỗi giữa chừng thì
không đổi gì. Vai trò, trạng thái và hồ sơ của tài khoản giữ nguyên.

## Chọn phạm vi
- Quên mật khẩu, còn điện thoại: `reset_totp` = `false` (giữ Authenticator cũ).
- Mất điện thoại (kể cả khi quên mật khẩu): `reset_totp` = `true`. Lần đăng nhập sau với mật khẩu mới sẽ phải đăng ký Authenticator mới.

## Các bước
1. Nạp môi trường operator (mục 5 của `selfhosted-postgres-staging.md`), rồi vào thư mục phát hành:

```bash
set -a; . /root/ship11-secrets/operator.env; set +a
```

```bash
cd /opt/11ship/current
```

2. Nhập số điện thoại của tài khoản SYSTEM (lệnh `read` không để số này trong lịch sử shell):

```bash
read -r PHONE
```

3. Kiểm tra, chỉ đọc. Kết quả mong đợi: `SYSTEM_FOUND version=N` (ghi lại N):

```bash
printf '{"phone":"%s"}' "$PHONE" | node scripts/admin-auth-recover-system.js --check
```

4. Tạo file đầu vào quyền 600 (cùng cách với `bootstrap-system`): mật khẩu nằm trong file này, không nằm trong tham số dòng lệnh hay biến môi trường.

```bash
( umask 077; nano /root/ship11-secrets/recover.json )
```

   Nội dung đúng một đối tượng JSON, thay bốn giá trị bằng số thật, mật khẩu mới, N vừa đọc, và `true` nếu mất điện thoại (`false` nếu chỉ quên mật khẩu). Mật khẩu có dấu `"` hoặc `\` phải thoát theo JSON:

```json
{"phone":"0912345678","password":"MAT-KHAU-MOI","expected_version":7,"confirmation":"RECOVER_SYSTEM_ON_SERVER","reset_totp":true}
```

5. Áp dụng. Kết quả mong đợi: `RECOVERED version=N+1 totp=REMOVED` (hoặc `totp=KEPT` khi `reset_totp` là `false`, `totp=NONE` nếu chưa từng đăng ký):

```bash
node scripts/admin-auth-recover-system.js --apply < /root/ship11-secrets/recover.json
```

6. Xoá ngay file đầu vào và biến tạm, dù lệnh thành công hay lỗi:

```bash
shred -u /root/ship11-secrets/recover.json
```

```bash
unset PHONE
```

7. Đăng nhập ngay bằng mật khẩu mới trên Web Admin. Nếu đã xoá TOTP thì làm theo màn hình đăng ký Authenticator mới ngay lúc đó
   (người đăng nhập đầu tiên bằng mật khẩu mới sẽ là người gắn Authenticator, nên đừng để lâu). Giữ nguyên `operator.env`
   (quyền 600): các lệnh cập nhật/rollback của VPS vẫn cần file này.

8. Xác minh bằng nhật ký: phải có đúng một dòng mới của hành động này (không chứa phone, mật khẩu hay hash):

```bash
PGSSLROOTCERT=/etc/11ship/db-ca.crt PGPASSWORD="$(cat /root/ship11-secrets/migrator.pw)" psql "host=localhost port=5432 dbname=ship11_staging user=ship11_migrator sslmode=verify-full" -c "SELECT occurred_at, outcome, metadata FROM app.audit_logs WHERE action = 'admin.auth.system_recovered_on_server.v1' ORDER BY occurred_at DESC LIMIT 3"
```

## Lỗi thường gặp
| Thông báo | Ý nghĩa | Việc cần làm |
|---|---|---|
| `refused: VERSION_CONFLICT` | N đã đổi (có người vừa khôi phục, hoặc nhập sai N) | chạy lại bước 3 lấy N mới; không tự lặp lệnh |
| `refused: SYSTEM_TARGET_NOT_FOUND` | số điện thoại không phải của SYSTEM, hoặc chưa có SYSTEM | kiểm tra số; không thử số khác liên tục |
| `INVALID_INPUT ...` | thiếu/thừa trường hoặc mật khẩu không đạt | sửa đầu vào, chạy lại bước 4–6 |
| `refused: ... target / role / TLS ...` | môi trường operator sai đích | nạp lại `operator.env` đúng mục 5 |
| `OUTCOME_UNKNOWN` | mất phản hồi lúc commit | **không gửi lại**; chạy bước 8 xem có dòng nhật ký mới của hành động này không, rồi thử đăng nhập bằng mật khẩu mới. Version tăng một mình chưa đủ kết luận vì có thể lệnh khác đã thắng |

Đầu ra của lệnh không bao giờ in số điện thoại, mật khẩu, hash, mã người dùng hay lỗi thô của database.

## Phòng ngừa
Cất bản dự phòng khoá TOTP của SYSTEM ngoài điện thoại (giấy, két, hai người giữ). Lệnh này là đường cuối cùng, không thay thế việc đó.
Bản chạy trên máy cục bộ (không phải VPS) vẫn theo `system-recovery-local.md`.
