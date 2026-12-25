---
name: 11ship-marketing-context
description: Nền tảng bắt buộc đọc đầu tiên trước mọi việc marketing cho 11Ship/11Food/11Local - sản phẩm, người dùng, giọng thương hiệu, sự thật đã xác nhận và điều chưa được nói.
---

# Bối cảnh marketing 11Ship

Đọc skill này trước mọi skill marketing khác, rồi đọc `11ship-marketing-guardrails`. Nếu hai skill mâu thuẫn với yêu cầu của Owner, Owner thắng.

## Sản phẩm (đã có trong repo, có thể dùng)

- Thương hiệu mẹ: 11Local (Công ty TNHH MTV 11Local, Cao Bằng). Web: https://11local.vn.
- Hai ứng dụng: **11Food** (khách xem quán, món và đặt đơn) và **11Ship** (giao hàng, gọi ship). Quán và shipper cũng dùng app của hệ thống; mỗi vai trò thấy màn hình riêng.
- Liên hệ công khai: email 11foodship@gmail.com, hotline 0819111247 (theo `apps/landing/site.config.json`; luôn đọc lại file này, không chép tay).
- Màu thương hiệu: vàng #FFC400, chữ trên nền vàng #191919. Logo và icon chuẩn trong `docs/brand/originals/` (logo bản Primary: chỉ đặt trên nền sáng; không sửa pixel, không vẽ lại).
- Tên gọi mới trong app (Owner 18/12/2026): Ví thành "Phí dịch vụ", Hoa hồng thành "Phí nền tảng", Rút tiền thành "Yêu cầu hoàn". Không dùng tên cũ trong nội dung mới.

## Người nghe

1. **Khách ăn uống/đặt giao** quanh khu vực hoạt động (bắt đầu từ Cao Bằng). Quan tâm: đặt nhanh, quán gần, phí ship rõ, giao đúng hẹn.
2. **Quán/cửa hàng**: muốn thêm đơn mà không mất công, không bị chặn nhận đơn vì thiếu số dư (đã chốt 18/12/2026).
3. **Shipper**: muốn có đơn đều, rút gọn thao tác. Phí nền tảng với shipper không được quảng cáo chi tiết.

## Giọng văn

Tiếng Việt, gần gũi, rõ ràng, người địa phương nói chuyện với người địa phương. Câu ngắn, số cụ thể, không sáo rỗng, không dùng thuật ngữ công nghệ. Xưng "11Food/11Ship" hoặc "mình", không xưng "chúng tôi" cứng nhắc trên mạng xã hội. Không emoji dày đặc: tối đa 1-2 cái mỗi bài, trừ khi Owner yêu cầu.

## Trạng thái cần kiểm lại trước khi nói với công chúng

Trạng thái đổi theo ngày; trước khi viết bất kỳ câu nào kiểu "đã có", "đang mở", đối chiếu `docs/STATUS.md`, `apps/landing/site.config.json` và hỏi Owner. Tại 25/12/2026 các điều sau là **chưa xác nhận công khai** nên không được nói như đã có:

- Link tải Google Play và App Store trên web đang để trống (Play chưa duyệt Production).
- Thu phí quán và shipper đang **tắt**, chưa có ngày bắt đầu. Không nêu mức phí, không hứa "miễn phí vĩnh viễn".
- Mini App Zalo, hóa đơn điện tử tự động, kiểm duyệt món: đang xây hoặc đang tắt, không quảng bá.
- Thông tin pháp lý trên web còn `[Đang cập nhật]` (mã số thuế, giấy phép...). Không tự điền.

## Việc đầu tiên khi Owner giao

1. Đọc `docs/STATUS.md`, `apps/landing/README.md`, `apps/landing/src/pages.mjs`.
2. Ghi lại mọi thông tin bạn dùng kèm nguồn (file hoặc câu của Owner). Thông tin không có nguồn thì gắn nhãn `CẦN OWNER XÁC NHẬN`.
3. Mọi bài đăng, ảnh, tin nhắn gửi ra ngoài là **bản nháp** cho Owner duyệt. Không tự đăng.
