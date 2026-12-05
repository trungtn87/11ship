# 11Ship / 11Food

11Food phục vụ khách đặt món và chủ quán quản lý cửa hàng; 11Ship phục vụ tài xế nhận và giao đơn. Các ứng dụng dùng chung backend, dữ liệu và hệ thống quản trị.

## Thành phần

| Thành phần | Vị trí / vai trò |
|---|---|
| Backend NestJS + PostgreSQL | [apps/backend](apps/backend), API và nghiệp vụ dùng chung |
| 5 app web | [admin-web](apps/admin-web) quản trị; [early-web](apps/early-web) đăng ký sớm; [food-web](apps/food-web), [ship-web](apps/ship-web) phục vụ thiết kế/dev; [ui-foundation](apps/ui-foundation) nền giao diện |
| Mobile Flutter | [food](mobile/food), [ship](mobile/ship), [gateway](mobile/gateway/README.md) (SMS Gateway Android); dùng chung [packages](mobile/packages) |
| VPS vận hành | Backend/Admin và PostgreSQL; [production profile](docs/current/M01-production-profile-20261014.md), [runbook deploy](ops/runbooks/github-vps-deploy.md) |

Food/Ship phát hành dưới dạng app điện thoại; bản web Food/Ship trong repo phục vụ phát triển. Các lệnh build cụ thể nằm trong [package.json](package.json); hướng dẫn mobile ở [mobile README](mobile/README.md).

## Trạng thái phát hành

VPS là **bản vận hành thật**, theo [quyết định production](docs/current/M01-production-profile-20261014.md), không phải máy test. [Hồ sơ Google Play trong repo](mobile/release/play-submitted-versioncode.json) ghi Owner xác nhận đã nộp AAB `1.0.0+1` cho cả Food và Ship ngày 17/11/2026; việc app đã được phát hành công khai trên **App Store/Google Play: chưa xác minh** từ repo. Phiên bản VPS và bản đang cài trên thiết bị tại thời điểm đọc cũng chưa xác minh; đối chiếu bằng chứng release/vận hành, không suy ra từ CI hay artifact.

## Chạy backend ở máy phát triển

### Yêu cầu

| Thành phần | Phiên bản | Ghi chú |
|---|---|---|
| Node.js | 24.21.0 (`.node-version`) | Node 24 LTS |
| npm | 11.9.0 (`packageManager`) | |
| PostgreSQL | 17, chạy bằng Docker | Docker Desktop trên Windows |

Trên Windows: cài Docker Desktop cho PostgreSQL, còn Node và npm chạy trực tiếp trên máy (không chạy app trong container ở bước này). Các lệnh dưới đây dùng được trong PowerShell; chỗ khác nhau giữa PowerShell và bash được ghi rõ.

### Cài đặt lần đầu

```powershell
Copy-Item .env.example .env        # bash: cp .env.example .env
# Mở .env: đổi DEV_DB_PASSWORD, TEST_DB_PASSWORD và DATABASE_URL cho khớp.
# Cấu hình các secret bắt buộc của backend theo bảng bên dưới trước khi chạy.
docker compose -f compose.dev.yml up -d db-dev db-test
npm ci
npm run db:migrate
npm run dev
```

Sau đó kiểm tra:

- `http://127.0.0.1:3000/v1/health/live` trả `{"data":{"status":"ok"}}`.
- `http://127.0.0.1:3000/v1/health/ready` trả `{"data":{"status":"ready"}}` khi DB chạy, và 503 khi DB mất.

`package-lock.json` đã có trong repo. Dùng `npm ci` để cài đúng dependency đã khóa; không cần chạy `npm install` chỉ để tạo lockfile nữa.

Hai database tách riêng: `db-dev` (cổng 5432, user/DB `ship11_dev`) và `db-test` (cổng 5433, user/DB `ship11_test`, dữ liệu mất khi dừng container). Cả hai chỉ lắng nghe trên 127.0.0.1.

### Lệnh từ thư mục gốc

| Lệnh | Việc làm |
|---|---|
| `npm ci` | Cài đúng theo lockfile |
| `npm run lint` | ESLint 9, không tự sửa file |
| `npm run typecheck` | `tsc --noEmit` cho backend, web và test |
| `npm run build` | Biên dịch backend vào `apps/backend/dist` |
| `npm run db:migrate` | Áp dụng migration SQL (`node-pg-migrate up`); không chạy tự động khi server khởi động |
| `npm run test:unit` | Unit tests backend |
| `npm run test:integration` | Test với PostgreSQL thật; chỉ chạy được khi trỏ đúng DB test |
| `npm run dev` | Build rồi chạy server một lần (không tự reload); đọc `.env` nếu có |

### Biến môi trường local

Giữ cấu hình chi tiết tại [.env.example](.env.example); không commit `.env` hay secret. Bảng sau chỉ tóm tắt đầu vào local, không dùng để cấu hình VPS.

| Biến | Giá trị / yêu cầu local |
|---|---|
| `APP_ENV` | `development` để chạy dev, `test` khi chạy integration |
| `NODE_ENV` | `development` hoặc `test` tương ứng |
| `HOST`, `PORT` | `127.0.0.1`, `3000` theo template |
| `DEV_DB_PASSWORD`, `TEST_DB_PASSWORD` | Thay placeholder; Docker Compose đọc hai biến này |
| `DATABASE_URL` | Dev: user/DB `ship11_dev`, cổng `5432`; test: user/DB `ship11_test`, cổng `5433`; mật khẩu phải khớp Compose |
| `AUTH_OTP_HMAC_SECRET` | Bắt buộc; base64 của đúng 32 byte ngẫu nhiên |
| `CRYPTO_ACTIVE_KEY_ID`, `CRYPTO_KEYRING` | Đặt cùng nhau, keyring chứa active ID và khóa base64 32 byte; bắt buộc khi dùng idempotency/register |

Thiếu/sai cấu hình khiến tiến trình dừng và chỉ nêu tên biến. Tạo secret local riêng theo hướng dẫn trong template; không sao chép khóa production.

### Chạy integration test

Chỉ dùng PostgreSQL test riêng trên máy local: `APP_ENV=test`, database và user `ship11_test` tại cổng `5433`. Guard xác minh đích trước DDL; sai đích thì dừng, không có cờ ghi đè. Không trỏ test vào DB dev hay VPS.

```powershell
$env:APP_ENV = "test"
$env:DATABASE_URL = "postgres://ship11_test:<TEST_DB_PASSWORD>@127.0.0.1:5433/ship11_test"
npm run test:integration
```

```bash
APP_ENV=test DATABASE_URL="postgres://ship11_test:<TEST_DB_PASSWORD>@127.0.0.1:5433/ship11_test" npm run test:integration
```

Thay `<TEST_DB_PASSWORD>` bằng mật khẩu test local. Không có DB thì test thất bại. Suite có kiểm tra reset/migrate schema `app` trong DB test đã được guard, nên chỉ dùng DB test có thể tạo lại. Fixture `TEST_WRONG_USER_DATABASE_URL` trong CI dùng role âm tính riêng; không nới allowlist. Routing/checks CI hiện hành: [ci.yml](.github/workflows/ci.yml), [CI plan](scripts/ci/ci-plan.mjs). Chỉ sửa docs thì kiểm tài liệu/governance, không chạy full test sản phẩm.

## Bản đồ tài liệu

| Cần tìm | Điểm vào |
|---|---|
| Hướng dẫn agent và quy trình hiện hành | [AGENTS.md](AGENTS.md), [delivery/review](docs/process/delivery-review-rules-20261107.md), [governance](docs/ai-governance/README.md) |
| Lịch sử quyết định Owner | [decisions.md](docs/process/decisions.md) |
| Tiến độ tổng hợp | [PROGRESS.md](docs/PROGRESS.md) (tự sinh, không sửa tay) |
| Nghiệp vụ và thiết kế | [docs/current](docs/current), [docs/design](docs/design) |
| Thương hiệu | [Brand Guideline](docs/current/11-brand-guideline-v1.0.md) |
| Local và HTTPS | [local runtime](ops/runbooks/local-https-runtime.md), [compose.dev.yml](compose.dev.yml) |
| Mobile, ký và phiên bản | [mobile](mobile/README.md), [SMS Gateway](mobile/gateway/README.md), [hồ sơ Play](mobile/release/README.md), [quy ước release](docs/process/release-versioning-20261019.md) |
| Vận hành, deploy và khôi phục | [ops/runbooks](ops/runbooks), [VPS/APK](ops/runbooks/github-vps-deploy.md) |

Tài liệu task/evidence cũ giữ làm lịch sử; dùng hướng dẫn hiện hành ở trên khi quy trình mâu thuẫn.
