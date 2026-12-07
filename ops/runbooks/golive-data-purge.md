# Xóa dữ liệu go-live — chỉ giữ tài khoản SYSTEM (issue #439)

Công cụ: `scripts/golive-purge.js` (engine `scripts/lib/golive-purge.js`, danh sách giữ/xóa `scripts/lib/golive-purge-policy.js`). Chỉ là script vận hành; không đổi nghiệp vụ, không đổi migration. **Chỉ chạy khi Owner đã duyệt cửa sổ wipe và executor.** Tài liệu này không cho phép tự chạy trên VPS.

## Giữ / xóa

- **Giữ:** đúng một tài khoản SYSTEM (`users` JOIN `admin_memberships`, `admin_role='SYSTEM'`): user, mật khẩu, membership, TOTP factor và challenge mà factor còn tham chiếu; mọi bảng cấu hình trong danh sách KEEP (service_areas, menu_categories, system_settings, các policy/parameters, wallet_commission_policies, wallet_fee_parameters, shop_finance_policy, sms_gateway_*, ops_config/ops_checks/ops_ingest_keys/ops_releases/ops_deploys, backup_records, sepay_reconciliation_cursor, app.pgmigrations…); báo cáo phiên bản của dịch vụ (BACKEND, WEB_ADMIN, GATEWAY, M14, MAP_PACK) và cửa sổ bảo trì đang hiệu lực.
- **Xóa:** mọi tài khoản khác và dữ liệu nghiệp vụ test (shop, shipper, đơn, ví, ledger, topup, rút tiền, thông báo, khiếu nại, đánh giá, phiên kể cả của SYSTEM, OTP, idempotency, audit, outbox, tệp trong DB…); báo cáo phiên bản của điện thoại (FOOD, SHIP).
- **created_by / updated_by** trong cấu hình giữ lại mà trỏ tới tài khoản bị xóa được chuyển sang SYSTEM (không đặt NULL). Giá trị đã NULL (ví dụ commission version 1) giữ NULL.
- **Bảng mới:** mỗi bảng của schema `app` phải có trong đúng một danh sách (KEEP / PARTIAL / WIPE). Bảng chưa phân loại làm script **từ chối chạy** (cả dry-run); phải sửa `golive-purge-policy.js` trong một PR có review. Ví quán, OTP ngân hàng, promo… đã được xếp theo catalog của main khi viết script; SePay inbox bị xóa, `sepay_reconciliation_cursor` được giữ làm mốc chống nhập lại giao dịch cũ — kiểm tra mốc này với cutover trước khi bật polling.

## Điều kiện chạy (từ chối nếu thiếu)

- Có đúng một SYSTEM, user và membership ACTIVE, có mật khẩu và TOTP factor ACTIVE. Thiếu hoặc nhiều hơn một → từ chối, không ghi gì.
- Có backup trong 60 phút gần nhất: bản ghi `app.backup_records` (state SUCCEEDED, đã verify) **hoặc** tệp `ship11-*.manifest.json` / `.tar.enc` trong spool (`--backup-dir`, mặc định `BACKUP_DIR` hoặc `/var/backups/11ship/spool`). Chạy `ops/backup/backup.sh` ngay trước. Không có cờ bỏ qua.
- Môi trường như `db:migrate:remote`: `APP_ENV=production`, `DB_REMOTE_TARGET=SELF_HOSTED`, `ship11_migrator`, TLS verify-full, `MIGRATION_CONFIRM_TARGET=localhost:5432/ship11_staging`. Dừng API/worker/timer/ingress ghi trước (maintenance); script chỉ giữ advisory lock và `lock_timeout 15s`, không dừng dịch vụ.

## Chạy

```bash
cd "/opt/11ship/releases/${RELEASE_SHA}"
set -a; . /root/ship11-secrets/operator.env; set +a
node scripts/golive-purge.js                    # DRY-RUN: in từng bảng giữ/xóa, không ghi gì
node scripts/golive-purge.js --execute          # gõ lại đúng chuỗi xác nhận được in ra
node scripts/golive-purge.js --execute --report-file /root/golive-purge-report.json   # báo cáo không PII (0600)
```

Chuỗi xác nhận có dạng `WIPE localhost:5432/ship11_staging KEEP SYSTEM <8 ký tự đầu của user id>`; gõ sai thì không làm gì. Chuỗi không nhận qua tham số dòng lệnh.

## Cách thực thi (một transaction)

1. Khóa advisory, dựng lại kế hoạch từ catalog, kiểm SYSTEM/phân loại.
2. `ALTER TABLE … DISABLE TRIGGER <tên>` đúng các trigger người dùng (append-only/no-delete) trên đúng các bảng bị đụng tới; lưu trạng thái gốc. Không DROP, không `DISABLE TRIGGER ALL`, không `session_replication_role`, không động tới trigger FK nội bộ.
3. Chuyển attribution sang SYSTEM; `TRUNCATE … RESTRICT` một câu cho tập bảng WIPE khép kín (identity tiếp tục, không reset sequence); DELETE có thứ tự cho bảng còn bị bảng giữ lại tham chiếu và cho bảng PARTIAL.
4. `SET CONSTRAINTS ALL IMMEDIATE`, bật lại từng trigger về đúng trạng thái gốc.
5. Kiểm hậu điều kiện: chỉ còn user SYSTEM; đúng 1 SYSTEM ACTIVE + TOTP ACTIVE; bảng WIPE = 0; PARTIAL = đúng kế hoạch; KEEP không đổi số hàng; không còn FK mồ côi; không còn attribution trỏ tới tài khoản đã xóa; trạng thái trigger bằng ban đầu. Sai bất kỳ điều gì → ROLLBACK toàn bộ (kể cả trigger).
6. Sau COMMIT in số hàng còn lại của từng bảng, trạng thái đăng nhập của SYSTEM (user ACTIVE, membership SYSTEM ACTIVE, mật khẩu, TOTP ACTIVE) và số phiên còn lại (0).

Chạy lại là an toàn: lần hai không còn gì để xóa (no-op) nhưng vẫn kiểm đủ hậu điều kiện.

## Sau khi chạy

Đăng nhập thử SYSTEM bằng mật khẩu + TOTP hiện có (phiên cũ bị xóa nên phải đăng nhập lại), kiểm tay các trang cấu hình, rồi mới mở lại worker/ingress theo `docs` của issue #439. Tệp ngoài DB, log, backup cũ, Discord/provider không thuộc script này.

## Rollback

Lỗi trước COMMIT: tự ROLLBACK. Sau COMMIT: giữ maintenance và khôi phục từ backup đã xác minh theo `m12-backup-restore-20261023.md`; script không có chế độ hoàn tác.
