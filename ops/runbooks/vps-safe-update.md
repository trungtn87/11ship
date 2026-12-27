# VPS production: chẩn đoán Android 503 và cập nhật giữ trạng thái

Task 19/10/2026: **chỉ chuẩn bị PR; chưa merge, deploy, đổi env, refresh hay migrate production**.
Tài liệu này thay các bước cập nhật/rollback thủ công trong runbook 14/10; giữ nguyên topology hiện tại.

## Bằng chứng và giới hạn nguyên nhân 503

Báo cáo Owner: `POST /v1/client-auth/device/registrations`, `SERVICE_UNAVAILABLE`,
request `76a79b05-3b33-4ae7-b5b0-cb5a9fa25795`, SHA báo cáo `d5fefc69572c7a83c80d9dd8929bcc417df7e011`.
**Chưa xác minh SHA/service/env/file/timer/clock thực tế trên VPS. Chưa kết luận nguyên nhân production.**
Workspace không có SSH identity hay TCP grant tới `103.9.78.67`; proxy không kết nối được. Không thử vượt network policy.
Không có thiết bị Android thật. Không gọi đăng ký/OTP thật và không báo “login đã hoạt động”.

Bằng chứng code đã kiểm:

- `ClientDeviceService` từ chối Android khi thiếu `CLIENT_DEVICE_TRUST`; `currentSnapshot()` trả unavailable khi đọc/parse lỗi, tuổi >24h hoặc timestamp đi trước >5 phút.
- `parseClientDevice()` kiểm hai package cố định `vn.eleven.food`, `vn.eleven.ship`, cùng signer bền vững, PEM pinned. Không có accept-all/fallback.
- Refresh đã ghi temp + rename, unit trong repo trỏ `/opt/11ship/current/scripts/android-attestation-refresh.mjs`, không pin SHA.
- Repo trước task chưa có lệnh deploy tự động hoặc kiểm snapshot freshness sau deploy. Điều này giải thích vì sao health/Admin 200 **có thể bỏ sót** lỗi; không chứng minh lỗi thực tế là snapshot quá hạn.

Chạy khối **chỉ đọc** dưới đây ở shell VPS từ checkout PR đã review (đường dẫn checkout phải cho `ship11` đọc; không đặt dưới `/root`). Không gửi mật khẩu/env/raw journal vào chat:

```bash
cd /opt/11ship-review
sudo python3 -B scripts/deploy/vps-diagnose.py
```

Chẩn đoán lấy `MainPID`, cwd/RELEASE thực, UTC/NTP, trạng thái/lần chạy timer, metadata snapshot và thử CLI với **env/UID/GID/groups của process đang chạy**. Chỉ in fingerprint chứng thư công khai, tuổi snapshot, đường dẫn và bộ đếm log; không in khóa/URL DB/raw log. Dùng parser/guard của release đang chạy, kể cả release chưa export `currentSnapshot` (kiểm verifier với chain rỗng, chỉ chấp nhận lỗi `DEVICE_PROOF_INVALID` sau freshness guard). Với filesystem namespace riêng, phải chạy kiểm tra thêm trong namespace ứng dụng; updater từ chối RootDirectory/RootImage khác.

Đối chiếu tại VPS: signer fingerprints với artifact `android-signers.json` của APK đang cài; roots với nguồn Google đã pin; kiểm SHA/service/config production đúng. Nếu snapshot hết hạn, xác minh lỗi timer/network/script/permission bằng journal **tại máy**, sửa đúng nguyên nhân rồi refresh bằng nguồn Google; không đổi quy tắc 24h. Ghi kết quả đã che bí mật vào PR trước khi Owner duyệt triển khai. Nếu báo cáo không khớp các nhánh này, tiếp tục theo request ID; không đoán nguyên nhân.

## Trạng thái bền vững

- Code `/opt/11ship/releases/<40-hex-sha>`; `current`/`previous` là symlink nguyên tử.
- Giữ `/etc/11ship/staging.env` (tên lịch sử, APP_ENV phải production), DB CA, trust và FCM hiện có tại `/etc/11ship/`. Không chép `.env.example` đè file thật.
- Giữ `CRYPTO_*` gồm toàn bộ keyring lịch sử, OTP/limiter keys và APK signer. Lệnh cập nhật không sửa env/keys.
- Snapshot hiện có `/etc/11ship/trust/android-attestation-revocation.json` đã ở ngoài release; **giữ vị trí**, không chuyển chỉ để đổi tên. Refresh root:ship11, mode 0640; app chỉ đọc.
- PostgreSQL giữ `ship11_staging`, roles/CA/URLs hiện có. Ảnh menu hiện được lưu qua repository/database; không chuyển DB sang filesystem. Upload khác nếu có phải dùng đường dẫn shared đang vận hành, ngoài release (ví dụ `/var/lib/11ship/`); bổ sung đúng `ReadWritePaths` cho app nếu dùng filesystem dưới ProtectSystem=strict.
- Nếu phát hiện dữ liệu/config nằm trong release: dừng thiết lập, sao chép bằng `cp -a` ra shared, kiểm `cmp`/checksum và quyền đọc bằng user `ship11`, backup env rồi đổi từng đường dẫn. Không xóa bản gốc. Updater không tự di chuyển hay đoán dữ liệu.

## Thiết lập lần đầu — chỉ sau Owner duyệt thực thi riêng

Ubuntu 24.04, Node theo `.node-version`, Python >=3.12, GNU tar, curl, pg_dump/pg_restore cùng major PostgreSQL đang dùng; chạy root. Xác minh service thật trước; updater mặc định **từ chối** topology khác thay vì tự đổi tên.

Sau chẩn đoán, từ checkout/artifact đã xác minh (không chạy đoạn này trong task chuẩn bị PR):

```bash
sudo install -d -m 755 -o root -g root /opt/11ship/tools
sudo install -m 644 scripts/deploy/{vps-update.py,vps-diagnose.py,android-readiness.cjs} /opt/11ship/tools/
sudo install -m 644 ops/vinahost/11ship-attestation-refresh.{service,timer} /etc/systemd/system/
sudo install -m 644 ops/vinahost/11ship-auth-readiness.{service,timer} /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl enable --now 11ship-attestation-refresh.timer 11ship-auth-readiness.timer
```

Unit refresh dùng `current`, monitor dùng tools cố định và đọc module qua `current`; không phụ thuộc release bị dọn.
Monitor chạy mỗi giờ, fail từ 18h để báo sớm qua journal/failed unit; verifier vẫn giữ ngưỡng 24h. Timer calendar + Persistent bắt lịch bị lỡ sau reboot, OnBootSec chạy bổ sung. Nếu có hệ thống cảnh báo vận hành, theo dõi failed unit của hai service này; repo không tự gửi thông báo ra ngoài.
Tools không chứa bí mật. `/root/ship11-secrets/operator.env` tiếp tục là credential migrator riêng, có guard đích/role/TLS của `db-migrate-remote.js`. Nó được systemd đọc trước env runtime; DATABASE_URL/crypto/trust của runtime luôn ưu tiên. Chỉ chấp nhận production SELF_HOSTED, không cho chọn nhầm database bên ngoài. Đối chiếu hai file tại máy trước thiết lập. Không source env vào shell có `set -x`.

## Một lệnh cập nhật thường xuyên

```bash
sudo python3 -B /opt/11ship/tools/vps-update.py update /path/11ship-<SHA>-ubuntu24-amd64.tar.gz <SHA>
```

SHA đầy đủ đã review, archive và `.sha256` cùng thư mục. Dùng artifact CI đã xác minh nguồn; checksum không thay thế việc tin cậy nguồn phát hành.

Lệnh giữ flock; kiểm service/user/envfile, checksum, archive paths/types, dung lượng, RELEASE và mọi manifest checksum; giải nén riêng, không overwrite release. Không nhận symlink/hardlink/special file trong archive. Khởi động refresh/timer; kiểm config thật, Android trust/snapshot (UID ship11), TLS DB của cả code cũ và mới; preflight migration bằng tool hiện có. Sau đó luôn áp dụng lại manifest quyền bảng/hàm trong một transaction và chạy `04-check-runtime-grants.sql`; kiểm tra quyền không đạt thì dừng trước khi đổi release/restart. Cuối cùng mới chuyển symlink, restart, kiểm HTTPS health/client-auth config/Admin và CLI nội bộ. Không có migration thì không chạy apply/backup/seed/reset, nhưng vẫn đối soát quyền để retry an toàn sau lần deploy bị gián đoạn.

Migration pending mặc định **dừng trước backup/apply**. Khi deploy qua GitHub, lựa chọn
`approve_reviewed_migrations` mặc định bật; tương đương thêm `--approve-reviewed-migrations`
vào lệnh update. Chỉ những hash có ghi chú review trong
`ops/selfhosted/reviewed-migrations.json` của release đã verify mới được nhập, dưới
cùng deploy lock. Kiểm toàn bộ pending set trước ghi, giữ approval cũ, từ chối
xung đột/symlink/quyền ghi không an toàn, lưu bản policy trước thay đổi và ghi
nguyên tử root-only. SQL chưa review vẫn bị chặn; không có blanket allow. Xem
[quy trình manifest](github-vps-deploy.md#migration-đã-review--quy-trình-dùng-cho-các-lần-sau).
 Reviewer phải xác nhận migration không phá tương thích code hiện tại, bảo toàn dữ liệu, rồi ghi tên migration → SHA256 **nội dung file** tại `/etc/11ship/migration-compatibility.json` (root-owned, không app-write). Không có blanket allow. Migration không tương thích phải tách sang kế hoạch maintenance/expand-contract được Owner duyệt, không dùng lệnh này. Với hash hợp lệ: dump `-Fc`, fsync, kiểm TOC và giải nén toàn archive bằng pg_restore, rồi mới apply bằng guard hiện có và cấp grants. Backup quyền 0600 ngoài release. Kiểm archive không phải diễn tập restore; định kỳ thử restore vào DB riêng và sao lưu off-VPS theo chính sách vận hành.

Nếu migration lỗi: dừng, giữ code cũ; không tự down/restore. Nếu restart/health/probe lỗi sau chuyển: tự chuyển lại code cũ, restart và kiểm lại; nếu rollback cũng lỗi thì báo thất bại, không giả báo thành công. Release lỗi vẫn giữ để chẩn đoán; retry dùng artifact/SHA mới hoặc xử lý release chưa chạy tại máy, không overwrite tự động.

## Một lệnh rollback code

```bash
sudo python3 -B /opt/11ship/tools/vps-update.py rollback
```

Chỉ dùng `previous` có record tương thích do updater ghi; kiểm DB còn khớp release hiện tại, kiểm config/snapshot/DB trước rollback và kiểm HTTPS/CLI sau rollback. Không chép env cũ đè env production, không mất keyring lịch sử, không phục hồi DB. Thay đổi schema từ công cụ khác cần đánh giá tương thích riêng. **Restore DB là quyết định khác**, có nguy cơ mất giao dịch mới: phục hồi backup vào DB riêng, đối soát rồi Owner quyết định; updater không có lệnh restore.

**Đơn hoa hồng 0đ (cửa sổ miễn phí `SHIPPER_FREE_UNTIL`, PR #522).** Không rollback code về bản trước PR #522 khi còn assignment `commission_vnd = 0` đang `ACTIVE`: bản cũ coi thiếu hold là lỗi khi hoàn tất, trả hoặc hủy đơn, nên đơn đó kẹt. Nếu có sự cố thì sửa tiến (bản mới hơn) hoặc đợi các đơn 0đ đó hoàn tất hoặc kết thúc. Đếm đơn 0đ đang mở trước mọi quyết định rollback:

```sql
SELECT count(*) AS open_zero_commission_assignments FROM app.delivery_assignments WHERE status = 'ACTIVE' AND commission_vnd = 0;
```

Down của migration `1798761600000_shipper-free-commission-window` cũng bị từ chối khi còn bất kỳ assignment 0đ nào.

**Công tắc thu phí (Owner 18/12/2026).** `SHIPPER_FEE_ENABLED` và `SHOP_FEE_ENABLED` mặc định TẮT (không đặt, rỗng hoặc giá trị lạ đều là TẮT; chỉ chuỗi `true` không phân biệt hoa thường là BẬT). TẮT: shipper và quán không bị giữ phí, không bị chặn, không ghi nợ mới; nạp, hoàn, số dư vẫn dùng; nợ đã ghi lúc BẬT giữ nguyên. BẬT: quy tắc cũ (`SHIPPER_FREE_UNTIL`, `SHOP_FEE_FREE_UNTIL`, phí mỗi đơn = 0) có tác dụng lại. Muốn bật thì thêm `SHIPPER_FEE_ENABLED=true` và/hoặc `SHOP_FEE_ENABLED=true` vào `/etc/11ship/staging.env` rồi restart `11ship-staging.service`. Khi TẮT, đơn nhận mới có `commission_vnd = 0`, nên áp cảnh báo rollback đơn 0đ ở trên. Đơn đã giữ hold lúc BẬT vẫn capture khi hoàn tất và release khi hủy sau khi TẮT (cố ý: hold và `commission_vnd` đã lưu ở assignment, không đọc công tắc). Khi shipper TẮT, điều chỉnh khiếu nại chiều thu (`CHARGE_TO_SHIPPER`, kể cả thử lại) bị từ chối `ADMIN_ACTION_NOT_ALLOWED`; chiều hoàn tiền vẫn chạy. Chuyển TẮT sang BẬT khi không đặt `SHIPPER_FREE_UNTIL`: nút bật nhận đơn vẫn đòi nạp đầu, nhưng shipper đã bật nhận đơn lúc TẮT mà chưa nạp vẫn nhận được đơn có phí cho tới khi tắt nhận đơn (chưa sửa, xem PR #648).

**Ví quán, phí theo tháng và khuyến mãi (Owner 06/12/2026, migration `1799193600000_shop-wallet-monthly-fee`).** Migration chỉ THÊM bảng (`shop_*`, `*_promo_*`, `wallet_fee_parameters`) và thay thế đúng hai hàm DB của ví shipper (`wallet_ledger_source_gate`, `wallet_commission_capture_assert`) để một hoa hồng được trả bằng khuyến mãi trước; không có dòng khuyến mãi (mặc định 0) thì hai hàm này chạy y như trước. Sau migration phải áp lại `ops/selfhosted/02-runtime-grants.sql` cho `ship11_app` (kiểm bằng `04-check-runtime-grants.sql`). Các mức mặc định đều 0 và nạp tối thiểu 100000, nên triển khai không đổi hành vi cho đến khi SYSTEM đặt phí/khuyến mãi qua `/v1/admin/system-settings/wallet-fees` hoặc đặt `SHOP_FEE_FREE_UNTIL`. Cửa sổ miễn phí quán: `SHOP_FEE_FREE_UNTIL` (ISO-8601 có múi giờ, ví dụ `2026-12-28T23:59:59+07:00`); giá trị sai làm backend không khởi động và log chỉ nêu tên biến. Không rollback code về bản trước migration này khi còn ví quán, phí ghi nợ hoặc khuyến mãi: down bị TỪ CHỐI khi bất kỳ dòng nào tồn tại (không bao giờ xóa lịch sử tiền). Đếm trước mọi quyết định: `SELECT (SELECT count(*) FROM app.shop_wallets) AS shop_wallets, (SELECT count(*) FROM app.shop_fee_accruals) AS fee_accruals, (SELECT count(*) FROM app.driver_promo_usages) AS promo_usages;`.

**Rút tiền ví quán (Owner 07/12/2026, migration `1799280000000_shop-wallet-withdrawal`).** Migration THÊM bảng (`shop_bank_accounts`, `shop_wallet_withdrawals`, `shop_wallet_withdrawal_events`, `shop_wallet_withdrawal_payouts`), một tham số `shop_withdrawal_min_vnd` (mặc định 50.000) và một cột `withdrawal_id` của `shop_wallet_ledger_entries`; thay các CHECK kind/delta/source của sổ cái quán bằng bản rộng hơn (thêm `WITHDRAW_DEBIT`, `WITHDRAW_REFUND`) và mở rộng CHECK chủ của `wallet_bank_transaction_claims` thêm `SHOP_OUT`. Không sửa bảng hay hàm ví shipper. Backend cũ vẫn chạy sau Up (không route/không dòng mới) nhưng POST tham số `wallet-fees` của bản cũ thiếu khóa thứ 7; backend mới cần schema trước khi khởi động. Áp lại `ops/selfhosted/02-runtime-grants.sql` sau migration. Down bị từ chối khi đã có dòng bank, rút hoặc chi của quán; sau khi có dòng tiền không có đường lùi. Lệnh chi tay của Admin phải ghi đúng mã giao dịch sao kê: hệ thống từ chối ghi trùng với shipper, nạp quán hay lệnh khác.

**Trần nợ phí quán và trừ nợ khi nạp (Owner 17/12/2026, migration `1800230400000_shop-wallet-arrears-payment`).** Migration THÊM bảng `shop_wallet_arrears_payments`, tham số `shop_debt_cap_vnd` (mặc định 0 = không giới hạn) và cột `arrears_payment_id` của `shop_wallet_ledger_entries`; thay các CHECK kind/delta/source của sổ cái quán bằng bản rộng hơn (thêm `ARREARS_DEBIT`). Không sửa bảng hay hàm ví shipper. Backend cũ vẫn chạy sau Up nhưng POST `wallet-fees` của bản cũ thiếu khóa `shop_debt_cap_vnd` và bị bản mới từ chối; backend mới cần schema trước khi khởi động. Sau triển khai quán không còn bị khóa nhận đơn khi thiếu tiền (trần 0). Áp lại `ops/selfhosted/02-runtime-grants.sql` sau migration (một bảng mới). Down bị từ chối khi đã có dòng trả nợ, bút toán `ARREARS_DEBIT` hoặc thay đổi trần.

**Nhắc quán nạp tiền theo mốc nợ (Owner 17/12/2026, migration `1800316800000_shop-debt-reminder`).** Migration THÊM bảng `shop_debt_reminder_state`, 4 tham số `shop_debt_reminder_enabled` (mặc định 0 = TẮT), `shop_debt_reminder_level_1_vnd`, `shop_debt_reminder_level_2_vnd`, `shop_debt_reminder_level_3_vnd` (mặc định 0 = mốc không dùng) và mở rộng CHECK khóa của `wallet_fee_parameters`; không sửa bảng hay hàm khác. Backend cũ vẫn chạy sau Up nhưng POST `wallet-fees` của bản cũ thiếu 4 khóa mới và bị bản mới từ chối; backend mới cần schema trước khi khởi động. Sau triển khai không có push nhắc nợ cho đến khi SYSTEM đặt mốc và bật `shop_debt_reminder_enabled` ở Web Admin (không cần build lại app). Áp lại `ops/selfhosted/02-runtime-grants.sql` sau migration (một bảng mới). Down bị từ chối khi đã có dòng trạng thái nhắc hoặc thay đổi tham số nhắc.

**Kiểm duyệt món trước khi hiển thị (Owner 19/12/2026, migration `1800403200000_menu-moderation`).** Migration THÊM 3 cột vào `menu_items` (`moderation_state` mặc định APPROVED, `moderation_reason`, `content_approved` mặc định true), bảng `menu_item_revisions` và `menu_moderation_terms`, khóa công tắc `menu_moderation_enabled` (mặc định TẮT, không ghi dòng nào) và kind `MENU_REVIEW` cho `ops_notifications`; mọi món hiện có giữ nguyên trạng thái. Backend cũ vẫn chạy sau Up; backend mới cần schema trước khi khởi động. TẮT = món hiện ngay như cũ. Áp lại `ops/selfhosted/02-runtime-grants.sql` sau migration (hai bảng mới). Down bị từ chối khi đã có lịch sử duyệt, từ khóa, món chưa duyệt, giá trị công tắc hoặc tin `MENU_REVIEW`.

**Chỉ mục tra cứu quyết định duyệt món (issue 676, migration `1800489600000_audit-logs-resource-action-index`).** Migration chỉ THÊM một chỉ mục btree `(resource_id, action)` trên `app.audit_logs`; không đổi cột, ràng buộc, trigger, dòng dữ liệu hay quyền. Bảng audit vẫn chỉ-thêm. Backend cũ chạy bình thường sau Up; không cần áp lại `02-runtime-grants.sql`. Tạo chỉ mục khóa ghi `audit_logs` trong thời gian ngắn. Down chỉ xóa chỉ mục, không mất dữ liệu.

**Xuất hóa đơn tự động khi nạp tiền (24/12/2026, migration `1800662400000_einvoice-jobs`; công tắc từ migration `1801440000000_einvoice-setting-key`).** Migration đầu chỉ THÊM bảng `app.einvoice_jobs`; migration sau chỉ mở rộng CHECK khóa của `app.system_settings` và `app.system_setting_changes` để nhận `einvoice_enabled`. Không đổi bảng cũ. Sau Up chạy lại `ops/selfhosted/02-runtime-grants.sql` (một bảng: SELECT/INSERT/UPDATE). Tính năng mặc định TẮT. Bật/tắt ở Web Admin, mục Cấu hình tập trung, thẻ "Tự xuất hóa đơn khi nạp tiền" (chỉ SYSTEM, có lý do, có audit). Chỉ lần nạp có `created_at` từ lần chuyển tắt sang bật gần nhất mới được xuất; bật lại khi đang bật không dời mốc; lần nạp trong lúc tắt không bao giờ được xuất. Khi tắt: không tạo phiếu mới, không gửi phiếu `PENDING`, vẫn theo dõi phiếu `SENDING` và `SUBMITTED` đến khi có kết quả. Bật công tắc phải qua kiểm tra phía server (khóa đã cấu hình, đăng nhập SePay được, tài khoản đang hoạt động, đã qua ngày cơ quan thuế duyệt, có đúng một ký hiệu `C{YY}` của năm Việt Nam hiện tại cho mẫu đang dùng, hạn mức còn); không đạt thì công tắc giữ nguyên tắt và trả lý do. Khóa cấu hình trong `/etc/11ship/staging.env`: `EINVOICE_CLIENT_ID`, `EINVOICE_CLIENT_SECRET`, `EINVOICE_PROVIDER_ACCOUNT_ID`, `EINVOICE_TAX_RATE` (mặc định 10), `EINVOICE_TEMPLATE_CODE` (mặc định 1), rồi restart dịch vụ. Không còn `EINVOICE_ENABLED_FROM` và `EINVOICE_SERIES`: ký hiệu lấy từ chi tiết tài khoản SePay theo năm Việt Nam của lần gửi, cache ngắn, không dùng cache qua năm mới; thiếu hoặc nhiều hơn một ký hiệu thì không gửi, phiếu giữ `PENDING` với `last_error` là `SERIES_NOT_FOUND` hoặc `SERIES_AMBIGUOUS`, nên cần xin SePay cấp ký hiệu năm mới trước 0 giờ ngày 1/1. Mọi hóa đơn gửi người mua là "Bán cho người tiêu dùng", không gửi tên và số điện thoại. `EINVOICE_BASE_URL` mặc định là sandbox `https://einvoice-api-sandbox.sepay.vn`; chỉ đổi sang `https://einvoice-api.sepay.vn` khi xuất thật. Dữ liệu sandbox và production tách riêng theo cột `environment`. Khi chuyển sang production: tắt công tắc, đổi khóa và URL, restart, bật lại công tắc để mốc bắt đầu là lúc chuyển, nếu không các lần nạp thời sandbox sẽ được xuất thật. Dòng `FAILED`/`MANUAL` phải tra trên SePay theo `topup_id` trước khi xử lý tay; `RESULT_UNCONFIRMED` thì không được xuất lại trước khi SePay xác nhận. Down bị từ chối khi bảng đã có dữ liệu.

**Thông tin hóa đơn trên yêu cầu nạp (27/12/2026, migration `1801526400000_topup-invoice-buyers`).** Migration THÊM bảng `app.topup_invoice_buyers` (cấp SELECT/INSERT/DELETE cho `ship11_app` nếu role tồn tại) và bỏ NOT NULL của `buyer_name`, `buyer_phone` trong `app.einvoice_jobs`; không ghi lại dòng cũ. Sau Up chạy lại `ops/selfhosted/02-runtime-grants.sql` rồi `04-check-runtime-grants.sql`. Áp schema TRƯỚC khi chạy backend mới. Backend cũ vẫn chạy được sau Up. Down từ chối khi còn dòng thông tin người mua hoặc job thiếu tên/SĐT. Chưa có app nào gửi `invoice_buyer`; công tắc `einvoice_enabled` vẫn quyết định có lưu hay không.

**Thông báo Discord cho hóa đơn lỗi (27/12/2026, migration `1801612800000_einvoice-attention-notice`).** Migration chỉ mở rộng CHECK `kind` của `app.ops_notifications` thêm `EINVOICE_ALERT`; không đổi bảng, cột hay quyền. Áp schema TRƯỚC khi chạy backend mới (backend mới ghi loại này khi có hóa đơn rơi vào FAILED/MANUAL). Backend cũ chạy được sau Up. Down từ chối khi còn thông báo loại này. Danh sách hóa đơn cho Web Admin là API đọc (`GET /v1/admin/finance/einvoices`), chưa có màn hình.

**Thao tác tay trên hóa đơn điện tử (27/12/2026, migration `1801699200000_einvoice-admin-actions`).** Migration thêm vào `app.einvoice_jobs` các cột `as_consumer` (mặc định false: true thì lúc gửi bỏ qua thông tin người mua), `invoice_series`, `invoice_date`, `manual_note`, `recorded_by`, thêm trạng thái `RECORDED` (ghi tay) vào CHECK và một chỉ mục duy nhất theo (môi trường, ký hiệu, số) cho dòng RECORDED; không ghi lại dòng cũ, không đổi quyền. Áp schema TRƯỚC khi chạy backend mới. Backend cũ chạy được sau Up (không đọc cột mới, không gặp dòng RECORDED). Down từ chối khi còn dòng RECORDED hoặc `as_consumer`. API `POST /v1/admin/finance/einvoices/:topup_id/{recheck,resend,record}` chỉ cho SYSTEM; chưa có màn hình.

**Dọn dòng xác minh thiết bị đã hết hạn (23/12/2026, migration `1800576000000_client-device-proof-cleanup`).** Migration chỉ THÊM hàm `app.purge_expired_client_device_proofs(integer)` và cấp EXECUTE cho `ship11_app`; không đổi bảng, không cấp DELETE. Backend mới gọi hàm 10 phút một lần để xoá challenge và nonce đã hết hạn quá 1 giờ. Sau Up chạy lại `ops/selfhosted/03-runtime-function-grants.sql` rồi `04-check-runtime-grants.sql`. Down bỏ hàm, không mất dữ liệu còn dùng được.

**Siết OTP và đăng nhập (audit bảo mật 11/12/2026, migration `1799539200000_auth-otp-hardening`).** Migration THÊM hai cột cấu hình vào `otp_policy`: `account_per_day` (mặc định 100, trần SMS/24 giờ cho OTP của tài khoản đã có: đặt lại mật khẩu, khôi phục, xác minh ngân hàng, xóa tài khoản, kích hoạt admin) và `register_subnet_per_hour` (mặc định 30, yêu cầu OTP đăng ký mỗi dải IPv4 /24 hoặc IPv6 /64 mỗi giờ); `global_per_day` từ nay chỉ còn là trần của OTP đăng ký. THÊM bảng `client_login_failures` (đếm đăng nhập sai theo số điện thoại và theo IP, khóa giãn dần). Backend cũ vẫn chạy sau Up (không đọc cột/bảng mới; cập nhật policy của bản cũ chỉ ghi sáu cột cũ). Backend mới cần schema trước khi khởi động. Áp lại `ops/selfhosted/02-runtime-grants.sql` sau migration (một bảng, có DELETE). Down xóa bảng và hai cột, không mất dữ liệu nghiệp vụ. Trước khi deploy phải xác nhận VPS đang tin proxy nginx (`ADMIN_AUTH_TRUSTED_PROXY_IPS=["127.0.0.1"]`); nếu chưa, mọi khách chung một IP và giới hạn đăng nhập sai theo IP (30 lần/15 phút) sẽ khóa đăng nhập của mọi người.

**Gói S4 (migration `1799798400000_notification-consumed-outcome-grant`).** Migration chỉ cấp `UPDATE` trên cột `outcome` của `notification_consumed_events` cho `ship11_app`; thiếu quyền này thì thông báo trễ hơn 24 giờ bị lỗi `permission denied`. Không đổi bảng hay dữ liệu, backend cũ vẫn chạy. Down thu hồi đúng quyền cột đó. Cùng bản này, `POST /v1/auth/phone-verifications` trả lời giống nhau cho số đã và chưa có tài khoản và vẫn gửi SMS; thông báo "số đã đăng ký" hoặc "khôi phục tài khoản" chỉ hiện sau khi nhập đúng mã. Số chỗ đăng nhập đang xử lý được giữ theo cách mới nên đếm lại từ 0 ngay sau deploy.

**Một giao dịch ngân hàng chỉ dùng cho một mục đích (audit 12/2026, migration `1799625600000_shop-topup-shared-bank-receipt`).** Nạp ví quán qua SePay từ nay cũng ghi vào sổ `business_bank_receipts` (loại `SHOP_WALLET_IN`), cùng khóa duy nhất `(bank_id, system_account_id, canonical_transaction_id)` với ví Shipper, xác nhận thanh toán quán và chi rút quán. Thứ tự: sao lưu, chạy migration, rồi khởi động backend mới. Backend cũ vẫn chạy sau Up; riêng giao dịch SePay trùng chứng từ đã ghi thì webhook của bản cũ lỗi (không cộng tiền) cho đến khi bản mới chạy. Không thêm bảng hay grant. Dòng trùng có sẵn được giữ nguyên, migration chỉ cảnh báo `SHOP_TOPUP_BANK_TRANSACTION_USED_TWICE`; xử lý tiền các dòng đó do Owner quyết định. Down bị từ chối khi đã có biên nhận `SHOP_WALLET_IN`.

Kiểm chỉ đọc trước deploy (0 dòng là không có dữ liệu trùng):

```sql
SELECT t.topup_id, t.bank_id, t.canonical_transaction_id, t.actual_amount_vnd, r.source_kind, r.source_id
  FROM app.shop_wallet_topups t
  JOIN app.business_bank_receipts r USING (bank_id, system_account_id, canonical_transaction_id)
 WHERE r.source_id <> t.topup_id;
```

**Công tắc BXH 11Food (PR #576, migration `1799712000000_ranking-setting-key`).** Migration chỉ nới CHECK key của `system_settings` và `system_setting_changes` để nhận thêm `ranking_enabled`; không thêm bảng, cột, dòng hay quyền. Sau deploy BXH vẫn TẮT (không có dòng nghĩa là tắt); SYSTEM bật ở Web Admin › Cài đặt › Cấu hình tập trung, có hiệu lực không cần khởi động lại hay build app. Backend cũ vẫn chạy sau Up; nhưng nếu rollback sau khi đã đổi công tắc này, trang Cài đặt hệ thống của Web Admin cũ sẽ không đọc được lịch sử. Down bị từ chối khi đã có dòng `ranking_enabled`.

**Công tắc ghi nhớ SĐT (migration `1800144000000_remember-phone-setting-key`).** Migration chỉ nới CHECK key của `system_settings` và `system_setting_changes` để nhận thêm `remember_phone_enabled`; không thêm bảng, cột, dòng hay quyền. Sau deploy công tắc vẫn TẮT (không có dòng nghĩa là tắt); SYSTEM bật ở Web Admin › Cài đặt › Cấu hình tập trung, `GET /v1/app-updates/check` trả `remember_phone_enabled` nên app đọc được không cần build lại. Down bị từ chối khi đã có dòng `remember_phone_enabled`. Áp migration lên DB từ xa cần Owner cho phép.

Dọn code (tùy chọn, không nằm trong cập nhật): `sudo python3 -B /opt/11ship/tools/vps-update.py prune`. Giữ current/previous, chỉ xét thư mục SHA trực tiếp; từ chối mount, link bên trong, file sửa hoặc file ngoài manifest. Không đụng shared/config/backup. Release cũ tên khác hoặc thiếu manifest giữ nguyên để kiểm thủ công.

## Kiểm thử task

Các regression: thiếu/quá hạn/lệch giờ/gần hết hạn snapshot, sai package, trust disabled; refresh tải lỗi/JSON lỗi/stream quá lớn giữ file cũ, ghi nguyên tử và concurrent refresh; deploy không migration không apply; backup lỗi không migrate; migration chưa duyệt bị chặn; health lỗi rollback và kiểm lại; cleanup giữ shared/current/previous và từ chối uploads trong release; archive traversal/link bị chặn.

Chạy `npm run build`, `npm run deploy:test`, `npm run lint`, `npm run typecheck`; Python regression tự nằm trong deploy:test. Chi tiết kết quả thực và giới hạn sandbox ghi ở PR. Chưa kiểm systemd/HTTPS/DB thật hoặc login trên thiết bị; cần môi trường VPS/Android để nghiệm thu phần đó. Không có migration mới trong PR này.
