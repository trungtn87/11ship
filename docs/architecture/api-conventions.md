# Quy ước API backend

## Đường dẫn và phản hồi

Nest gắn tiền tố toàn cục `v1`. Controller khai báo phần đường dẫn phía sau, ví dụ `@Controller('customer/me/profile')` phục vụ `/v1/customer/me/profile`. Với API JSON nghiệp vụ, controller tự bọc kết quả thành `{ data }`. GET hồ sơ trả HTTP 200 với `{"data":null}` khi khách chưa có bản ghi. Endpoint phục vụ HTML có contract riêng, như trang quyền riêng tư. [Cấu hình HTTP](../../apps/backend/src/app.setup.ts) · [Controller hồ sơ](../../apps/backend/src/accounts/customer-profile/customer-profile.controller.ts) · [Trang pháp lý](../../apps/backend/src/platform/legal/legal.controller.ts)

## Lỗi công khai

`APP_ERROR_DEFINITIONS` ánh xạ mã nghiệp vụ dạng `UPPER_SNAKE_CASE` sang HTTP status và thông điệp cố định. Service ném `AppError(code)`. Bộ lọc toàn cục gọi `classifyException`, đặt HTTP status rồi dựng body. Client dùng `error.code` để xử lý từng trường hợp, dùng `request_id` để đối chiếu log. Server tạo UUID riêng và đưa vào header `X-Request-ID`. [Danh mục lỗi](../../apps/backend/src/platform/common/app-errors.ts) · [Phân loại và dựng body](../../apps/backend/src/platform/http/error-envelope.ts) · [Bộ lọc](../../apps/backend/src/platform/http/all-exceptions.filter.ts) · [Request ID](../../apps/backend/src/platform/http/request-context.middleware.ts)

Ví dụ khi body hồ sơ có trường ngoài contract, HTTP 400 trả về dạng sau. [Parser hồ sơ](../../apps/backend/src/accounts/customer-profile/customer-profile-validation.ts) · [ErrorBody](../../apps/backend/src/platform/http/error-envelope.ts)

```json
{"error":{"code":"BAD_REQUEST","message":"Bad request","request_id":"<UUID do server tạo>","details":{}}}
```

| Tình huống | HTTP và mã đại diện |
| --- | --- |
| Header idempotency bắt buộc bị thiếu | 400 `IDEMPOTENCY_KEY_REQUIRED` |
| Phiên không hợp lệ / thiếu quyền admin | 401 `SESSION_INVALID` / 403 `ADMIN_FORBIDDEN` |
| Phiên bản bản ghi đã thay đổi | 409 `VERSION_CONFLICT` |
| Vượt giới hạn đăng nhập | 429 `LOGIN_RATE_LIMITED` |
| Hạ tầng tạm thời không sẵn sàng / lỗi không nhận diện được | 503 `SERVICE_UNAVAILABLE` / 500 `INTERNAL_ERROR` |

`details` mặc định là `{}`. Một số lớp lỗi chuyên biệt cung cấp chi tiết an toàn hoặc số giây cho header `Retry-After`. Bộ phân loại lấy thông điệp công khai từ danh mục, bỏ message, stack và dữ liệu tùy ý của exception gốc. [Mã và lớp lỗi](../../apps/backend/src/platform/common/app-errors.ts) · [Ánh xạ HTTP](../../apps/backend/src/platform/http/error-envelope.ts) · [Header phản hồi](../../apps/backend/src/platform/http/all-exceptions.filter.ts)

## Controller mẫu cho module mới

Theo luồng PUT hồ sơ từ HTTP tới transaction trong [CustomerProfileController](../../apps/backend/src/accounts/customer-profile/customer-profile.controller.ts) và [CustomerProfileService](../../apps/backend/src/accounts/customer-profile/customer-profile-service.ts).

1. **Xác thực.** `@UseGuards(SessionAuthGuard)` xác thực Bearer token, gắn principal từ DB vào `request.auth`. Guard áp chính sách nền tảng và kiểm device proof theo loại phiên. Service khóa, kiểm lại trạng thái phiên và quyền CUSTOMER trước khi chạm dữ liệu của người gọi. [Guard](../../apps/backend/src/accounts/auth/session-auth.guard.ts) · [Service hồ sơ](../../apps/backend/src/accounts/customer-profile/customer-profile-service.ts)
2. **Kiểm đầu vào.** Controller nhận body và query kiểu `unknown`, từ chối query rồi gọi parser viết tay. Body chỉ nhận `full_name` và `expected_version`. Parser chuẩn hóa tên, kiểm phiên bản là số nguyên an toàn dương và trả kiểu nội bộ `{ fullName, expectedVersion }`. Backend không dùng `class-validator` hay `zod` để validate request. [Parser hồ sơ](../../apps/backend/src/accounts/customer-profile/customer-profile-validation.ts) · [Hàm exactObject](../../apps/backend/src/accounts/auth/auth-validation.ts) · [Dependencies backend](../../apps/backend/package.json) · [Boundary của auth](../../apps/backend/src/accounts/auth/auth-boundary.spec.ts)
3. **Gọi nghiệp vụ.** Controller chuyển principal, input đã parse, header `Idempotency-Key` và request ID cho service, rồi trả `{ data }`. Service giữ việc kiểm version, quyền, ghi dữ liệu và audit trong transaction. [Controller](../../apps/backend/src/accounts/customer-profile/customer-profile.controller.ts) · [Service](../../apps/backend/src/accounts/customer-profile/customer-profile-service.ts)

### Phiên và quyền của Admin Web

Ví dụ `/v1/admin/access` dùng `AdminTransport`. GET đọc cookie phiên admin và kiểm Origin nếu có. Lệnh ghi kiểm Origin nằm trong danh sách cho phép, content type JSON và quota, rồi chuyển token phiên cùng `X-CSRF-Token` vào service. Service kiểm phiên, CSRF và quyền SYSTEM cho lệnh quản lý quyền. Với endpoint phân quyền chi tiết, `AdminRights` tra vai trò, quyền theo app và grant theo chức năng. Danh tính người thực hiện đến từ phiên, đối tượng bị tác động đến từ path. [Controller quản lý quyền](../../apps/backend/src/admin/admin-access/admin-access.controller.ts) · [AdminTransport](../../apps/backend/src/admin/admin-shippers/admin-shipper.controller.ts) · [Kiểm quyền trong service](../../apps/backend/src/admin/admin-access/admin-access-service.ts) · [AdminRights](../../apps/backend/src/admin/admin-m12/admin-rights.ts)

### Idempotency cho lệnh ghi có contract này

Client tạo một `Idempotency-Key` cho một thao tác và giữ nguyên khóa khi thử lại cùng nội dung. Parser nhận UUID 36 ký tự, chuẩn hóa chữ thường, từ chối nil UUID và header lặp. Thiếu khóa trả 400 `IDEMPOTENCY_KEY_REQUIRED`, sai định dạng trả 400 `INVALID_IDEMPOTENCY_KEY`. Trong controller mẫu, PUT nhận header, GET chỉ đọc hồ sơ. [Parser khóa](../../apps/backend/src/platform/idempotency/idempotency-key.ts) · [Điểm sử dụng](../../apps/backend/src/accounts/customer-profile/customer-profile.controller.ts)

Executor khóa theo phạm vi, định danh phạm vi, thao tác và khóa idempotency. Nó ghi kết quả 2xx cùng transaction nghiệp vụ. Khi thử lại trong cửa sổ replay, fingerprint trùng thì trả lại status và payload đã lưu, sau bước tái kiểm quyền cho kết quả nhạy cảm. Cùng khóa nhưng khác nội dung trả 409 `IDEMPOTENCY_KEY_REUSED`, tranh khóa quá hạn trả 409 `IDEMPOTENCY_BUSY`, còn bản ghi chống lặp nhưng hết hạn replay trả 409 `IDEMPOTENCY_REPLAY_EXPIRED`. [IdempotencyExecutor](../../apps/backend/src/platform/idempotency/idempotency-executor.ts) · [Cách hồ sơ khai báo thao tác và quyền replay](../../apps/backend/src/accounts/customer-profile/customer-profile-service.ts)
