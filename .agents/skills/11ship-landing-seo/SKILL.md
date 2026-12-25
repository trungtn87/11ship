---
name: 11ship-landing-seo
description: Rà soát và cải thiện SEO, nội dung và chuyển đổi của web 11local.vn trong apps/landing (tiêu đề, mô tả, dữ liệu có cấu trúc, cấu trúc trang, SEO địa phương). Dùng khi Owner giao việc cho website.
---

# SEO và nội dung web 11local.vn

Đọc `11ship-marketing-context` và `11ship-marketing-guardrails` trước.

## Cấu trúc cần biết

- Mã nguồn: `apps/landing/` (không sửa ở `D:\11Landing`). Trang trong `src/pages.mjs`, chính sách trong `src/policies.mjs`, cấu hình trong `site.config.json`, CSS trong `src/site.css`.
- Kiểm tra: `cd apps/landing && node build.mjs --production` (tự chạy kiểm SEO), `node check-seo.mjs`. Từ gốc repo: `npm run landing:build`, `npm run landing:test`.
- Nội dung pháp lý chỉ có một nguồn ở `apps/backend/src/platform/legal/*.json`. Không chép hay sửa tay; không đụng 7 trang chính sách.
- Không tự điền các mục `[Đang cập nhật]` (mã số thuế, giấy phép...). Báo Owner.

## Quy trình rà soát

1. Chạy build production, đọc cảnh báo.
2. Với mỗi trang: một thẻ `title` duy nhất (dưới 60 ký tự), `meta description` (dưới 155), một H1, canonical đúng, ảnh có `alt` tiếng Việt, liên kết nội bộ, tốc độ ảnh.
3. Dữ liệu có cấu trúc: Organization và LocalBusiness/MobileApplication khi dữ kiện đã xác nhận. Không đưa thông tin chưa có (đánh giá, giá, mã số thuế).
4. SEO địa phương: tên khu vực thật (Cao Bằng), nội dung trả lời câu hỏi người dùng tìm ("đặt đồ ăn Cao Bằng", "gọi ship Cao Bằng"), trang cho quán đăng ký và cho shipper đăng ký. Chỉ thêm trang khi có nội dung thật, không sinh hàng loạt trang rỗng.
5. Chuyển đổi: nút tải để "Sắp ra mắt" khi link store trống (đúng hiện trạng). Khi Owner cung cấp link thật, điền vào `site.config.json`.

## Kết quả mong đợi

- Danh sách vấn đề theo mức tác động, kèm file/dòng.
- Sửa đổi nhỏ gom vào một PR nháp; nội dung chữ/ảnh thuộc luồng nhanh (CI + Owner xem ảnh chụp, không Codex).
- Không đổi URL đã có, không tạo chuyển hướng, không đổi robots/sitemap khi chưa hỏi Owner.
