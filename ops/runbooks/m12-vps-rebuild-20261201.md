# M12 — Dựng lại VPS từ bản sao lưu trên máy trống (01/12/2026)

**Trạng thái: runbook diễn tập, CHƯA chạy trên máy thật.** Các lệnh lấy từ runbook đã có trong repo (tên file ở từng mục). Chưa có bằng chứng nào rằng cả chuỗi đã chạy từ đầu đến cuối. Lần tập đầu tiên phải ghi thời gian thật vào mục 11.

**Chỉ làm khi Owner đã duyệt bằng văn bản cho đúng sự cố này** (mục 0). Runbook này không tự chuyển production sang máy mới.

Tài liệu liên quan: [m12-backup-restore-20261023.md](m12-backup-restore-20261023.md) (quy trình khôi phục), [m12-drive-backup-20261024.md](m12-drive-backup-20261024.md) (Drive, mục 4 và 8), [selfhosted-postgres-staging.md](selfhosted-postgres-staging.md) (PostgreSQL, role, migration), [ubuntu-vinahost-staging.md](ubuntu-vinahost-staging.md) (cài release, systemd, nginx), [sms-gateway.md](sms-gateway.md).

---

## 0. Trước khi bắt đầu

### 0.1 Điều kiện
- Owner đã duyệt bằng văn bản (ghi trong PR hoặc Issue): máy mới, đúng sự cố, bản sao lưu nào được dùng.
- Owner giữ **ngoài VPS** các thứ sau. Bản sao lưu **không** chứa chúng (xem [m12-drive-backup-20261024.md mục 1](m12-drive-backup-20261024.md)):
  - (a) passphrase giải mã bản sao lưu;
  - (b) `CRYPTO_KEYRING`, `CRYPTO_ACTIVE_KEY_ID`, `AUTH_OTP_HMAC_SECRET`, `ADMIN_RATE_LIMIT_KEY_ID`, `ADMIN_RATE_LIMIT_HMAC_KEY`;
  - (c) khóa ký Android và các file trong `/etc/11ship/trust/`;
  - (d) khóa FCM và cấu hình SePay;
  - (e) `ca.key` của CA cũ, nếu muốn giữ CA cũ (mục 4).
  
  Không có (a) thì không đọc được bản sao. Không có (b) thì dữ liệu mã hóa trong database không đọc được dù đã khôi phục.
- Người thực hiện có quyền root qua SSH. Nếu có thể, hai người: một người chạy lệnh, một người đọc từng bước.

### 0.2 Địa chỉ công khai: app đang trỏ vào `103.9.78.67.sslip.io`
- `config/endpoints.json` (nguồn để build APK) có `"api_origin": "https://103.9.78.67.sslip.io"`. Tên `sslip.io` lấy thẳng từ IP.
- `ADMIN_AUTH_ALLOWED_ORIGINS`, `ADMIN_ACTIVATION_ORIGIN`, `PUBLIC_PROBE_URL` (giám sát Nhân Hòa) và webhook SePay đều dùng tên này hoặc IP đó.
- **Nếu máy mới có IP khác, app đã cài trên điện thoại sẽ không tìm thấy máy mới**: tên `103.9.78.67.sslip.io` vẫn trỏ về IP cũ. Khi đó phải đổi `config/endpoints.json`, build lại APK, và Owner phát hành bản cập nhật. Đổi tên miền trong app là việc của thread khác, không làm trong runbook này.
- **Cách tránh:** nhờ VinaHost chuyển IP `103.9.78.67` sang máy mới (cách làm do nhà cung cấp quyết định). Chỉ chấp nhận IP mới khi Owner đã quyết định sau khi biết hậu quả ở trên.
- Hiện hệ thống **không có tên miền riêng** để đổi bản ghi DNS. Nếu sau này Owner có tên miền, đổi bản ghi A sang IP mới và cập nhật các chỗ trên.

### 0.3 Giữ nguyên
Tên database `ship11_staging`, origin, applicationId và khóa ký APK không đổi. Không tắt xác minh TLS. Không chạy migration lúc build hay lúc khởi động. Không có `down`, reset hay drop trên database có dữ liệu.

---

## 1. Thuê máy

Owner (hoặc người được ủy quyền) thuê máy Ubuntu 24.04, cùng hoặc hơn cấu hình VPS hiện tại. Đăng nhập SSH rồi kiểm tra:

```bash
lsb_release -ds                                          # Ubuntu 24.04.x
nproc; free -m | sed -n 2p; df -h / | tail -1
ip -4 -o addr show scope global | awk '{print $4}'       # IP của máy mới
```

Nếu IP khác `103.9.78.67` và Owner chưa quyết định chấp nhận IP mới (mục 0.2): **dừng** và báo Owner.

---

## 2. Cài gói

Theo [ubuntu-vinahost-staging.md](ubuntu-vinahost-staging.md) mục 2: chạy nguyên khối lệnh chuẩn bị máy (`useradd ship11`, `/opt/11ship`, `/etc/11ship`, `/var/backups/11ship`, `/var/www/11ship-acme`, xóa site mặc định của nginx). Sau đó:

```bash
apt-get update
apt-get install -y nginx certbot rclone python3 openssl ufw ca-certificates curl gnupg postgresql-common
/usr/share/postgresql-common/pgdg/apt.postgresql.org.sh -y        # kho PostgreSQL chính thức (PGDG)
apt-get install -y postgresql-17 postgresql-client-17
pg_lsclusters                                                     # phải thấy 17 main, trạng thái online
```

GitHub CLI (để tải mã nguồn công cụ và gói release từ CI):

```bash
curl -fsSL https://cli.github.com/packages/githubcli-archive-keyring.gpg | dd of=/usr/share/keyrings/githubcli-archive-keyring.gpg 2>/dev/null
echo "deb [arch=$(dpkg --print-architecture) signed-by=/usr/share/keyrings/githubcli-archive-keyring.gpg] https://cli.github.com/packages stable main" > /etc/apt/sources.list.d/github-cli.list
apt-get update && apt-get install -y gh
gh auth login                                                     # tương tác, một lần: đăng nhập bằng tài khoản Owner (đọc repo và artifact)
```

Node.js đúng phiên bản của dự án:

```bash
cd /tmp
curl -fsSLO https://nodejs.org/dist/v24.21.0/node-v24.21.0-linux-x64.tar.xz
curl -fsSLO https://nodejs.org/dist/v24.21.0/SHASUMS256.txt
grep ' node-v24.21.0-linux-x64.tar.xz$' SHASUMS256.txt | sha256sum -c -
tar -xJf node-v24.21.0-linux-x64.tar.xz -C /usr/local --strip-components=1
node -v                                                           # v24.21.0
```

Tường lửa (kiểm thấy OpenSSH trước khi bật):

```bash
ufw allow OpenSSH && ufw allow 80/tcp && ufw allow 443/tcp
ufw status verbose
ufw enable
```

---

## 3. Mã nguồn công cụ khôi phục

Cần để chạy `restore-fetch.sh` (mục 5) trước khi biết SHA của bản phần mềm:

```bash
gh repo clone trungtn87/11ship /root/ship11-src
cd /root/ship11-src && git log -1 --format=%H                     # ghi lại; chỉ dùng để chạy công cụ tải về
```

---

## 4. Chứng chỉ CA, role và database rỗng

Làm theo [selfhosted-postgres-staging.md](selfhosted-postgres-staging.md) mục 2 đến 4, từ bản phần mềm đã cài (mục 6 đặt `current`; nếu chưa có, dùng `/root/ship11-src` làm thư mục chạy các script `ops/selfhosted/`, đã cùng nhánh `main`). Hai quyết định:

- **Không có `ca.key` của Owner:** tạo CA mới: `sudo ./ops/selfhosted/make-pki.sh new /root/ship11-pki` (chỉ in fingerprint SHA-256). Ứng dụng và công cụ sao lưu đều ở cùng máy, nên CA mới không ảnh hưởng thiết bị khách.
- **Có `ca.key` và muốn giữ `db-ca.crt` cũ:** làm mục 2a (`renew-leaf`) thay vì tạo CA mới.

Cấu hình PostgreSQL và `pg_hba` (mục 3 của runbook PostgreSQL), rồi tạo role và database:

```bash
install -d -m 700 /root/ship11-secrets
( umask 077; openssl rand -hex 24 > /root/ship11-secrets/migrator.pw; openssl rand -hex 24 > /root/ship11-secrets/app.pw )
sudo ./ops/selfhosted/run-roles-database.sh                       # tạo ship11_staging, role và schema app (chủ: ship11_migrator)
sudo -u postgres psql -d ship11_staging -Atc "select count(*) from information_schema.tables where table_schema = 'app'"   # phải: 0
```

Nếu kết quả khác `0`, database không rỗng: **dừng** và báo Owner.

---

## 5. Lấy bản sao lưu mới nhất, kiểm tra và đọc manifest

**Kết nối lại Google Drive.** `rclone.conf` của VPS cũ đã mất theo máy cũ, nên kết nối lại theo [m12-drive-backup-20261024.md mục 3](m12-drive-backup-20261024.md). Owner chạy `rclone authorize "drive" "…"` trên máy có trình duyệt và dán token vào cửa sổ SSH:

```bash
install -d -m 700 /etc/11ship/backup
RCLONE_CONFIG=/etc/11ship/backup/rclone.conf rclone config        # tạo remote "gdrive", scope drive.file
chmod 600 /etc/11ship/backup/rclone.conf && chown root:root /etc/11ship/backup/rclone.conf
RCLONE_CONFIG=/etc/11ship/backup/rclone.conf rclone lsjson --files-only gdrive:11Ship-Backup | python3 -c 'import json,sys; [print(e["Name"], e["Size"]) for e in sorted(json.load(sys.stdin), key=lambda e: e["Name"])]' | tail -n 20
```

**Passphrase.** Owner nhập từ bàn phím (không hiện, không đưa vào lệnh):

```bash
install -d -m 700 /root/restore
read -rs -p 'passphrase bản sao lưu: ' P; echo
printf '%s' "$P" > /root/restore/passphrase && chmod 600 /root/restore/passphrase
unset P
```

**Tải bản mới nhất, kiểm checksum, giải mã, giải gói** (thư mục mới, không ghi đè):

```bash
cd /root/ship11-src
BACKUP_RCLONE_CONFIG=/etc/11ship/backup/rclone.conf BACKUP_REMOTE=gdrive:11Ship-Backup \
  BACKUP_PASSPHRASE_FILE=/root/restore/passphrase \
  ops/backup/restore-fetch.sh latest /var/restore/latest
# kết quả: "FETCHED ship11-KIND-… -> /var/restore/latest/contents (database.dump, manifest.json)"
```

`latest` chọn bản mới nhất trong mọi loại, kể cả bản theo giờ (`HOURLY`). Đây là mốc khôi phục: mọi thứ sau thời điểm `created_at` **không có** trong bản.

```bash
python3 -c 'import json; m=json.load(open("/var/restore/latest/contents/manifest.json")); print(m["kind"], m["created_at"], m["commit"], m["schema_version"], m["components"][0]["bytes"])'
```

Ghi kết quả vào mục 11. Nếu `schema_version` là migration **mới hơn** migration của bản phần mềm sẽ cài (mục 6), dừng và chọn bản khác hoặc bản phần mềm khác: không khôi phục database mới hơn code.

Đặt SHA của bản phần mềm:

```bash
export RELEASE_SHA="$(python3 -c 'import json; print(json.load(open("/var/restore/latest/contents/manifest.json"))["commit"])')"
cd /root/ship11-src && git checkout -q "$RELEASE_SHA"
```

---

## 6. Cài bản phần mềm (release) đúng SHA

CI tạo gói `11ship-<SHA>-ubuntu24-amd64.tar.gz` cho mỗi lần chạy thành công (xem [ubuntu-vinahost-staging.md mục 1](ubuntu-vinahost-staging.md)):

```bash
install -d -m 700 /root/ship11-incoming && cd /root/ship11-incoming
RUN_ID="$(gh run list --workflow CI --limit 50 --json databaseId,headSha -q ".[] | select(.headSha == \"$RELEASE_SHA\") | .databaseId" | head -n 1)"
test -n "$RUN_ID" || { echo "CI của SHA này không tìm thấy: dừng và báo Owner"; exit 1; }
gh run download "$RUN_ID" --dir /root/ship11-incoming
cd "/root/ship11-incoming"
tar -xzf "11ship-${RELEASE_SHA}-ubuntu24-amd64.tar.gz"
test -f "11ship-${RELEASE_SHA}-ubuntu24-amd64/RELEASE.json" && grep -q "\"sourceSha\": \"${RELEASE_SHA}\"" "11ship-${RELEASE_SHA}-ubuntu24-amd64/RELEASE.json"
( cd "11ship-${RELEASE_SHA}-ubuntu24-amd64" && sha256sum -c --quiet MANIFEST.sha256 )
test ! -e "/opt/11ship/releases/${RELEASE_SHA}"
mv "11ship-${RELEASE_SHA}-ubuntu24-amd64" "/opt/11ship/releases/${RELEASE_SHA}"
chown -R root:root "/opt/11ship/releases/${RELEASE_SHA}" && chmod -R go-w "/opt/11ship/releases/${RELEASE_SHA}"
```

Chưa đặt `current` ở đây (mục 8).

---

## 7. Nạp database, quyền và migration

**Nạp dữ liệu.** Đích là `ship11_staging` rỗng (mục 4). Chạy bằng role migration vì role này sở hữu schema `app`; `--no-owner` và `--no-privileges` giữ cho đối tượng thuộc role migration, quyền runtime áp lại ở bước dưới:

```bash
export PGSSLROOTCERT=/etc/11ship/db-ca.crt
PGPASSWORD="$(cat /root/ship11-secrets/migrator.pw)" pg_restore --clean --if-exists --no-owner --no-privileges --exit-on-error \
  --dbname="host=localhost port=5432 dbname=ship11_staging user=ship11_migrator sslmode=verify-full" \
  /var/restore/latest/contents/database.dump
```

Không in gì là đủ. Mọi dòng `ERROR`: dừng và ghi lại, không chạy lại với `--clean` trên database đã có dữ liệu.

**Quyền runtime** (đúng [selfhosted-postgres-staging.md](selfhosted-postgres-staging.md) mục 7):

```bash
cd "/opt/11ship/releases/${RELEASE_SHA}"
PGSSLROOTCERT=/etc/11ship/db-ca.crt PGPASSWORD="$(cat /root/ship11-secrets/migrator.pw)" \
  psql "host=localhost port=5432 dbname=ship11_staging user=ship11_migrator sslmode=verify-full" \
  -v ON_ERROR_STOP=1 -f ops/selfhosted/02-runtime-grants.sql
PGSSLROOTCERT=/etc/11ship/db-ca.crt PGPASSWORD="$(cat /root/ship11-secrets/migrator.pw)" \
  psql "host=localhost port=5432 dbname=ship11_staging user=ship11_migrator sslmode=verify-full" \
  -v ON_ERROR_STOP=1 -f ops/selfhosted/03-runtime-function-grants.sql
```

**Migration** (môi trường operator, không chứa mật khẩu dịch vụ), theo [selfhosted-postgres-staging.md](selfhosted-postgres-staging.md) mục 5 và 6:

```bash
( umask 077; cat > /root/ship11-secrets/operator.env <<EOF
APP_ENV=staging
DB_REMOTE_TARGET=SELF_HOSTED
MIGRATION_DATABASE_URL=postgres://ship11_migrator:$(cat /root/ship11-secrets/migrator.pw)@localhost:5432/ship11_staging
DATABASE_URL=postgres://ship11_app:$(cat /root/ship11-secrets/app.pw)@localhost:5432/ship11_staging
MIGRATION_CONFIRM_TARGET=localhost:5432/ship11_staging
DB_SSL_CA_FILE=/etc/11ship/db-ca.crt
EOF
)
set -a; . /root/ship11-secrets/operator.env; set +a
cd "/opt/11ship/releases/${RELEASE_SHA}"
node scripts/db-migrate-remote.js                 # chỉ kiểm tra và liệt kê
node scripts/db-migrate-remote.js --apply         # áp đúng các migration còn thiếu
node scripts/db-migrate-remote.js                 # kết quả phải là "N applied, 0 pending"
```

Bảng lỗi và cách xử lý: [selfhosted-postgres-staging.md](selfhosted-postgres-staging.md) mục 6. Không chạy `down`.

**Cấu hình dịch vụ.** Lấy mẫu [ops/vinahost/staging.env.example](../vinahost/staging.env.example) theo [ubuntu-vinahost-staging.md](ubuntu-vinahost-staging.md) mục 5. **Các giá trị mục 0.1 (b) lấy từ bản Owner giữ ngoài VPS, không sinh mới:** sinh mới sẽ làm mất khả năng đọc dữ liệu đã mã hóa và phiên đăng nhập cũ. Chỉ sinh mới những giá trị chưa từng có. Đặt `DATABASE_URL` của role `ship11_app` và `ADMIN_AUTH_ALLOWED_ORIGINS` theo mục 0.2.

```bash
install -m 640 -o root -g ship11 "/opt/11ship/releases/${RELEASE_SHA}/ops/vinahost/staging.env.example" /etc/11ship/staging.env
${EDITOR:-nano} /etc/11ship/staging.env
stat -c '%a %U:%G %n' /etc/11ship/staging.env /etc/11ship/db-ca.crt   # 640 root:ship11 / 644 root:root
```

---

## 8. Bật dịch vụ, nginx và kiểm tra

```bash
ln -sfn "/opt/11ship/releases/${RELEASE_SHA}" /opt/11ship/current.new && mv -T /opt/11ship/current.new /opt/11ship/current
install -m 644 /opt/11ship/current/ops/vinahost/11ship-staging.service /etc/systemd/system/11ship-staging.service
systemctl daemon-reload && systemd-analyze verify /etc/systemd/system/11ship-staging.service
systemctl enable --now 11ship-staging
sleep 3; systemctl --no-pager status 11ship-staging
journalctl -u 11ship-staging -n 40 --no-pager
curl -fsS -o /dev/null -w '%{http_code}\n' http://127.0.0.1:3000/v1/health/ready        # phải 200
```

Nginx và chứng chỉ TLS: [ubuntu-vinahost-staging.md](ubuntu-vinahost-staging.md) mục 7 (giai đoạn A rồi B, `certbot`, hook gia hạn). Sau đó kiểm **từ máy khác**, không phải từ VPS:

```bash
curl -fsS https://103.9.78.67.sslip.io/v1/health/ready                         # phải 200
```

Đối chiếu sau khôi phục, **trước khi mở lại cho người dùng**: chạy `ops/backup/restore-checklist.sql` (in ra thời điểm bản sao, chênh lệch ví và sổ cái, đơn và hold đang dở) và làm bước đối chiếu sau thời điểm bản sao trong [m12-backup-restore-20261023.md](m12-backup-restore-20261023.md).

```bash
sudo -u postgres psql -d ship11_staging -f /opt/11ship/current/ops/backup/restore-checklist.sql
```

Chênh lệch ví và sổ cái (`ledger_wallet_difference_vnd`) phải bằng 0.

---

## 9. Các dịch vụ bên ngoài trỏ vào máy

| Dịch vụ | Khi IP không đổi | Khi IP đổi |
|---|---|---|
| Ứng dụng đã cài trên điện thoại | Không cần làm gì | Không tìm thấy máy mới: phải build lại APK với `config/endpoints.json` mới, Owner phát hành (thread khác) |
| Webhook SePay (`/v1/integrations/sepay/transaction`) | Không đổi | Owner sửa URL trong bảng điều khiển SePay |
| SMS Gateway trên điện thoại | Credential cũ vẫn dùng được (đã nằm trong database đã khôi phục) | Ghép cặp lại trên máy mới: `npm run sms-gateway:ctl -- pair --label "Android cũ"`, rồi nhập địa chỉ mới trong app ([sms-gateway.md](sms-gateway.md)) |
| Giám sát Nhân Hòa (`PUBLIC_PROBE_URL`) | Không đổi | Sửa `PUBLIC_PROBE_URL` trong `/opt/vps-monitor/.env` trên Nhân Hòa |

---

## 10. Bật lại sao lưu trên máy mới

Làm theo [m12-drive-backup-20261024.md mục 4](m12-drive-backup-20261024.md): cài công cụ sao lưu từ `/root/ship11-src` (đã đúng SHA), tạo passphrase và khóa ingest bằng `systemd-creds` từ bản Owner giữ, mục 4a (role `ship11_backup_scratch`), kiểm xác thực không tương tác. **Trước khi bật lịch:**

```bash
systemctl list-timers | grep 11ship                               # phải không còn timer cũ trỏ vào máy này
systemctl start 11ship-backup-hourly.service                      # chạy thử một lần có người xem
journalctl -u 11ship-backup-hourly.service -n 40 --no-pager
```

Unit `11ship-backup-hourly.*` chỉ có ở bản có thay đổi M12 giờ. Nếu SHA của bản phần mềm cũ hơn, lấy hai file đó từ `main` trong `/root/ship11-src`.

Xóa passphrase tạm sau khi khôi phục xong:

```bash
shred -u /root/restore/passphrase 2>/dev/null || rm -f /root/restore/passphrase
```

---

## 11. Đo thời gian thật (Owner điền sau lần tập)

| Bước | Bắt đầu | Kết thúc | Ghi chú |
|---|---|---|---|
| 1. Thuê máy, SSH | | | |
| 2. Cài gói, Node, PostgreSQL 17, gh | | | |
| 3. Mã nguồn công cụ | | | |
| 4. CA, role, database rỗng | | | |
| 5. Tải bản sao lưu từ Drive, giải mã, đọc manifest | | | kích thước gói (`bundle_bytes`): |
| 6. Cài release đúng SHA | | | |
| 7. Nạp `pg_restore`, quyền, migration | | | |
| 8. Dịch vụ `/v1/health/ready` 200 từ ngoài | | | |
| 9. Đổi hoặc gắn lại IP | | | |
| **Tổng** | | | |

Bản sao đã dùng: `kind=…`, `created_at=…`, `commit=…` (từ mục 5). Dữ liệu sau thời điểm đó cần đối chiếu thủ công.

---

## 12. Khi thất bại

- Lỗi checksum hoặc giải mã (`CHECKSUM MISMATCH`, `DECRYPTION FAILED`): **không dùng kết quả đó**. Thử bản trước: chạy lại mục 5 với tên bản trước lấy từ danh sách Drive.
- `pg_restore` có `ERROR`: dừng; giữ nguyên database; ghi dòng lỗi đầu tiên và báo Owner.
- Migration từ chối với `schema app is not owned by the migration role`: kiểm lại mục 7, `pg_restore` phải chạy bằng `ship11_migrator`.
- Dịch vụ không lên: `journalctl -u 11ship-staging -n 100 --no-pager`. Không tắt xác minh TLS, không đổi `HOST`.
- Dừng: `systemctl stop 11ship-staging`. Máy mới chưa có người dùng thật thì không ảnh hưởng ai.
