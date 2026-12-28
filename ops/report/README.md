# Báo cáo vận hành cuối ngày → Discord

Mỗi ngày lúc **22:00 (giờ Việt Nam)** VPS gửi **một tin** vào một kênh Discord riêng.
Báo cáo chỉ nói **kinh doanh**: đơn, doanh thu, hoa hồng, nạp/rút tiền, quán, shipper, tài khoản mới.
Báo cáo có thêm một cảnh báo `MENU_BANNED_TERM`: món đang bán (VISIBLE) có tên/mô tả chứa từ cấm trong Web Admin → Duyệt món (so khớp không dấu). Sau khi merge phải chạy lại `01-report-reader.sql` (thêm quyền đọc `menu_items`, `menu_moderation_terms`), nếu không báo cáo ngày sẽ lỗi.
Mọi thứ hệ thống (incident, SMS Gateway, OTP, sao lưu, deploy) do M13/Web Admin tự báo Discord nên **không** có trong báo cáo này.
Số liệu do SQL tính (chỉ đọc). Không có AI tính số. AI (Claude Haiku) chỉ viết tối đa 4 dòng nhận xét, và chỉ khi AI bật **và** có cảnh báo kinh doanh; **tắt mặc định**.

Bố cục tin (màu viền: xanh = không có cảnh báo, vàng = cảnh báo, đỏ = nghiêm trọng; ẩn mọi dòng/chỉ số không có dữ liệu thật):

```
🟢 Báo cáo vận hành DD/MM/YYYY
📦 Đơn: N (huỷ X, hoàn tất Y)
💰 Doanh thu Xđ · Hoa hồng Yđ
🏦 Nạp tiền N lượt (Xđ) · Chờ rút N
🏪 N quán · 🛵 N shipper · 👤 N tài khoản mới
⚠️ Cần chú ý           (chỉ khi có cảnh báo, tối đa 5 điểm)
🤖 Nhận xét AI         (chỉ khi AI bật và có cảnh báo)
```

Kênh này **không** dùng `BUSINESS_DISCORD_WEBHOOK_URL` và **không** dùng webhook M13.

## Thành phần

| File | Vai trò |
| --- | --- |
| `report.mjs` | Đọc số liệu, áp luật bất thường (ngưỡng ở đầu file), dựng tin, gửi Discord. |
| `report.sql` | Truy vấn tổng hợp, `BEGIN READ ONLY`, `statement_timeout` 5 giây. Trả một JSON. |
| `01-report-reader.sql` | Tạo role chỉ đọc `ship11_report`. Owner chạy một lần. |
| `sample-data.json` | Số giả để thử `--dry-run`. |
| `../vinahost/11ship-report.service` / `.timer` | Lịch 22:00 Asia/Ho_Chi_Minh. |
| `../../tests/ops-report/` | Unit test: luật, format tin, webhook, AI tắt/lỗi, không PII, SQL chỉ đọc khớp với grant. |

## Cách thử không cần DB

```
node ops/report/report.mjs --sample --dry-run
```

In tin và đầu vào AI ra stdout. Không gọi Discord, không gọi AI, không ghi trạng thái.
`--sample` không bao giờ đi một mình: nếu thiếu `--dry-run` thì script từ chối chạy.

## Các bước Owner làm trên VPS

Chạy trong thư mục đã giải nén gói này, hoặc thay `<SHA>` bằng commit của PR khi đã merge (không tự merge; Owner duyệt).

**(a) Tạo role đọc (một lần):**
`psql "host=localhost port=5432 dbname=ship11_staging user=ship11_migrator sslmode=verify-full sslrootcert=<ca.crt>" -v ON_ERROR_STOP=1 -f ops/report/01-report-reader.sql`

Sau đó, trong cùng psql, đặt mật khẩu cho role: `\password ship11_report`

**(a2) Cho role đăng nhập qua hostssl (Postgres trên VPS chỉ cho vài user vào qua hostssl):**

Mở `pg_hba.conf` của Postgres trên VPS (thường `/etc/postgresql/<phiên bản>/main/pg_hba.conf`; xác nhận bằng `SHOW hba_file;`). Thêm HAI dòng sau **TRƯỚC** dòng `host all all all reject`:

```
hostssl ship11_staging ship11_report 127.0.0.1/32 scram-sha-256
hostssl ship11_staging ship11_report ::1/128 scram-sha-256
```

Rồi, trong psql với tài khoản quản trị: `SELECT pg_reload_conf();`

**(b) Lưu credential (mật khẩu/khóa không nằm trong lịch sử shell):**

- Thư mục: `sudo install -d -m 0700 /etc/11ship/report`
- Webhook Discord báo cáo: `read -rsp 'Webhook: ' v; printf '%s' "$v" | sudo systemd-creds encrypt --name=report-discord-webhook - /etc/11ship/report/discord-webhook.cred; unset v; echo`
- Chuỗi DB (`postgresql://ship11_report:<mật khẩu>@localhost:5432/ship11_staging?sslmode=verify-full&sslrootcert=<ca.crt>`): `read -rsp 'DB URL: ' v; printf '%s' "$v" | sudo systemd-creds encrypt --name=report-db-url - /etc/11ship/report/db-url.cred; unset v; echo`
- API key Anthropic (**bắt buộc**, dù AI đang tắt): `read -rsp 'Anthropic key: ' v; printf '%s' "$v" | sudo systemd-creds encrypt --name=report-anthropic-key - /etc/11ship/report/anthropic-key.cred; unset v; echo`
  - Unit khai báo khóa này là credential bắt buộc. Thiếu file thì systemd báo lỗi 243/CREDENTIALS và không chạy được. **Không** dùng file rỗng để thay thế.
  - Phải tạo file này trước khi bật timer ở bước (d).

**(c) Cài unit và script (git archive + scp, như backup; gói release không chứa `ops/`):**

- Đóng gói từ commit: `git archive --format=tar.gz -o 11ship-report.tgz <SHA> ops/report ops/vinahost/11ship-report.service ops/vinahost/11ship-report.timer`
- Đưa lên VPS: `scp 11ship-report.tgz <vps>:/tmp/`
- Giải nén: `mkdir -p /tmp/11ship-report && tar -xzf /tmp/11ship-report.tgz -C /tmp/11ship-report`
- Đặt script: `sudo install -d /opt/11ship/tools/report && sudo cp /tmp/11ship-report/ops/report/report.mjs /tmp/11ship-report/ops/report/report.sql /opt/11ship/tools/report/`
- Đặt unit: `sudo cp /tmp/11ship-report/ops/vinahost/11ship-report.service /tmp/11ship-report/ops/vinahost/11ship-report.timer /etc/systemd/system/ && sudo systemctl daemon-reload`

**(d) Bật lịch:**
`sudo systemctl enable --now 11ship-report.timer`

**(e) Thử rồi chạy thật một lần:**

- Thử số liệu thật, chỉ đọc, không gửi: `sudo systemd-run --pipe --wait --collect --unit=11ship-report-dryrun -p StateDirectory=11ship-report -p LoadCredentialEncrypted=report-db-url:/etc/11ship/report/db-url.cred -p Environment=REPORT_DB_URL_FILE=/run/credentials/11ship-report-dryrun.service/report-db-url /usr/bin/node /opt/11ship/tools/report/report.mjs --dry-run`
- Gửi thật một lần: `sudo systemctl start 11ship-report.service`
- Xem kết quả: `journalctl -u 11ship-report.service -n 20 --no-pager`

## Bật AI (tùy chọn)

Khóa ở bước (b) luôn phải có (credential bắt buộc của unit). AI vẫn TẮT cho đến khi thêm vào `/etc/11ship/report/report.env`: `REPORT_AI_ENABLED=true`. Sau đó chạy lại bước (e) để kiểm tra.
Nếu AI lỗi, hết tiền hoặc vượt hạn mức, báo cáo vẫn được gửi và ghi `Nhận xét AI: không có (lý do)`.

## Gửi lại trong cùng một ngày

Báo cáo ghi ngày đã gửi vào `/var/lib/11ship-report/report-state.json`. Muốn gửi lại: xóa file đó rồi `sudo systemctl start 11ship-report.service`.

## Luật bất thường (mức)

| Mã | Điều kiện | Mức |
| --- | --- | --- |
| ORDERS_DROP | đơn hôm nay < 60% trung vị 7 ngày (trung vị ≥ 5 đơn) | CẢNH BÁO; = 0 đơn → NGHIÊM TRỌNG |
| CANCEL_SPIKE | tỉ lệ huỷ ≥ 2 lần trung vị 7 ngày và ≥ 3 đơn huỷ | CẢNH BÁO |
| TOPUP_ERROR | giao dịch SePay `NEEDS_ADMIN` trong ngày | CẢNH BÁO; ≥ 3 → NGHIÊM TRỌNG |

Đã bỏ khỏi báo cáo (M13/Web Admin tự báo Discord): INCIDENT_OPEN, GATEWAY_OFFLINE, BACKUP_MISSING/FAILED/STALE, OTP_FAILURE. Các cột tương ứng vẫn được `report.sql` trả về nhưng báo cáo không đọc; `01-report-reader.sql` vẫn cấp SELECT cho chúng để khớp SQL.

## Giới hạn đã biết

- Chưa chạy SQL trên PostgreSQL thật: máy phát triển không có `psql`. Bước (e) trên VPS là lần kiểm tra SQL đầu tiên.
- Doanh thu = tổng tiền món của đơn hoàn tất (không tính phí ship). Hoa hồng = bút toán `COMMISSION_DEBIT` trong sổ cái ví.
- "Tiền chờ rút" = yêu cầu rút ở trạng thái PENDING / PROCESSING / RECONCILIATION (hiện tại, không theo ngày).
- Ngưỡng là hằng số trong `report.mjs`. Đổi ngưỡng cần đổi cả test.
- Credential `report-anthropic-key` là bắt buộc (không còn tiền tố `-`). Trên VPS nên kiểm tra bằng `systemd-analyze verify /etc/systemd/system/11ship-report.service` trước khi bật timer.
