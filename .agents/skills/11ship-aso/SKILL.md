---
name: 11ship-aso
description: Soạn và rà soát trang cửa hàng App Store và Google Play của 11Food và 11Ship - tên, phụ đề, mô tả, từ khóa, ảnh chụp màn hình, phản hồi đánh giá. Dùng khi chuẩn bị hoặc cập nhật listing.
---

# ASO cho 11Food và 11Ship

Đọc `11ship-marketing-context` và `11ship-marketing-guardrails` trước. Agent không có quyền đăng nhập App Store Connect hay Play Console; chỉ soạn nội dung cho Owner dán vào.

## Sự thật hiện hành (kiểm lại với `docs/STATUS.md`)

- App Store: 11Ship https://apps.apple.com/vn/app/11ship/id6836868854 , 11Food https://apps.apple.com/vn/app/11food/id6836866599 (đã lên cửa hàng).
- Google Play: mã ứng dụng vn.eleven.food và vn.eleven.ship. Production chưa được duyệt tại 25/12/2026; không quảng bá link Play như đã có.
- Ghi chú duyệt iOS có sẵn ở `/mnt/project-files/ios/` (nếu agent đọc được) hoặc hỏi Owner. Không đổi nội dung đã dùng để qua duyệt khi chưa hỏi.

## Quy trình rà soát một listing

1. Lấy trang công khai của store qua web, không đăng nhập.
2. Chấm theo bảng: tên và phụ đề (rõ app làm gì, có từ khóa), mô tả (3 dòng đầu quyết định, có lợi ích và hành động), ảnh chụp (5 ảnh đầu kể được luồng đặt đơn, chữ đọc được trên điện thoại), biểu tượng (khớp thương hiệu vàng), đánh giá và phản hồi, danh mục, ngôn ngữ (tiếng Việt chuẩn).
3. Đối chiếu với 3-5 app giao đồ ăn khác để thấy khoảng trống, ghi nguồn và ngày xem.
4. Đề xuất theo thứ tự tác động, mỗi mục: hiện trạng, đề xuất, lý do, việc Owner phải làm.

## Giới hạn ký tự (kiểm lại với tài liệu chính thức khi soạn)

- App Store: tên 30, phụ đề 30, từ khóa 100, mô tả 4000.
- Google Play: tên 30, mô tả ngắn 80, mô tả đầy đủ 4000.

## Quy tắc

- Mô tả không hứa tính năng chưa phát hành, không nêu mức phí, không dùng "số 1/tốt nhất".
- Ảnh chụp màn hình dùng bản app thật, dữ liệu mẫu không chứa thông tin cá nhân.
- Trả lời đánh giá: soạn nháp lịch sự, ngắn, không xin lỗi chung chung, không yêu cầu đánh giá 5 sao. Owner đăng.
- Đổi từ khóa/tên thuộc luồng nhanh nhưng làm trong một lần cập nhật cùng bản phát hành để không tạo thêm lượt duyệt thừa.
