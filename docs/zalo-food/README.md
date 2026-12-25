# 11Food Zalo Mini App (bản chạy thử)

Thư mục `apps/zalo-food`. Phạm vi PR đầu: chọn khu vực, danh sách quán và món, thực đơn, giỏ hàng lưu trên máy, màn đặt đơn chỉ là giao diện. Chưa đăng nhập, chưa gửi đơn, chưa ghi dữ liệu lên API.

## Chạy trên máy tính

```
cd apps/zalo-food
npm ci
$env:ZALO_API_TARGET = "https://<API>"
npm run dev
```

Mở `http://127.0.0.1:5174/`. `ZALO_API_TARGET` mặc định `http://127.0.0.1:3000` (backend chạy local). Proxy `/v1` chỉ cho phương thức GET, mọi phương thức khác bị chặn ở dev server.

`npm run start` chạy `zmp start -nF` (khung Zalo tắt) với cùng cấu hình Vite, không cần đăng nhập hay Mini App ID.

## Bản dữ liệu giả

`ZALO_MOCK=1` nhúng dữ liệu giả (`src/mock-data.ts`: khu thử nghiệm, quán thử, món thử) vào bản chạy và bản đóng gói, không gọi API nào. Dùng được cho cả `npm run dev` và `npm run build:web`. Mặc định tắt; khi tắt, mã dữ liệu giả không có trong bản đóng gói.

## Đóng gói

`npm run build:web` tạo `www/` bằng Vite (thư mục zmp deploy đọc). `zmp build` và `zmp deploy` cần `zmp login` và Mini App ID nên chưa chạy; đặt `ZALO_API_BASE` là địa chỉ API tuyệt đối khi build bản thật (mặc định rỗng, đường dẫn tương đối qua proxy).

## Dùng lại từ `apps/client-shared`

Dùng được: `tokens.css`, `design.css`, `components.css`, font, `dom.ts` (`h`), `components.ts` (button, banner, chip, appBar, list, dialog, toast, skeleton, emptyState), `auth/transport.ts` (fetch có timeout, không gửi cookie).

Chưa dùng: toàn bộ luồng đăng nhập và `screens/*` (gắn với web 11Food, CSP và cổng native riêng).

## Chưa kiểm được

Chạy trong ứng dụng Zalo thật, `zmp build`/`deploy`, `zmp-sdk` (Checkout SDK, số điện thoại), duyệt Mini App của Zalo, CORS của máy chủ với origin Zalo.

