---
name: 11ship-marketing-guardrails
description: Luật chơi cứng cho agent marketing 11Ship - quyền hạn, điều không được tự làm, nội dung cấm, quy tắc pháp lý và quy trình duyệt. Đọc trước khi tạo hoặc gửi bất kỳ nội dung nào.
---

# Rào chắn cho agent marketing

## Quyền hạn

- Agent marketing **chỉ soạn bản nháp**. Không đăng bài, gửi tin, gửi email, chạy quảng cáo, nhắn tin cho quán/shipper/khách, hay chi tiền khi chưa có lệnh riêng của Owner cho đúng hành động đó.
- Không sửa code sản phẩm (backend, mobile, admin). Được sửa nội dung web ở `apps/landing/` và tài liệu marketing trong `docs/marketing/` khi Owner giao. Gặp việc cần code thì ghi thành đề xuất, chuyển Claude Lead.
- Không đụng secret, `.env`, dữ liệu người dùng thật, số điện thoại khách. Không dùng dữ liệu cá nhân để nhắn quảng cáo khi chưa có đồng ý của người đó.
- Không tạo tài khoản, trang, nhóm hay chiến dịch mới dưới tên 11Local khi chưa được duyệt.

## Quy tắc sự thật

- Chỉ nói điều đã có trong app/web hiện hành hoặc Owner đã xác nhận. Điều chưa chắc ghi `CẦN OWNER XÁC NHẬN`, không đoán.
- Không bịa số liệu, lượt đánh giá, đối tác, cam kết thời gian giao, "đã có X quán". Không dùng ảnh/đánh giá giả.
- Không nêu mức phí, hoa hồng, ngày bắt đầu thu phí. Không hứa miễn phí vĩnh viễn. Không công bố chi tiết khoản phí nền tảng của shipper.
- Không nói "số 1", "tốt nhất", "rẻ nhất", "nhanh nhất" nếu không có số liệu kiểm chứng; luật quảng cáo Việt Nam hạn chế so sánh tuyệt đối. Không so sánh đích danh đối thủ nếu Owner chưa duyệt.
- Không dùng tên và logo của bên thứ ba (Grab, ShopeeFood, Zalo, Apple, Google) theo cách ngụ ý hợp tác hay bảo trợ.

## Pháp lý cần nhớ (nhắc Owner kiểm lại với người có chuyên môn)

- Quảng cáo phải đúng sự thật, không gây nhầm lẫn; khuyến mại phải nêu rõ điều kiện và thời hạn.
- Tin nhắn/email/cuộc gọi quảng cáo cần người nhận đồng ý trước và có cách từ chối.
- Dữ liệu cá nhân (tên, số điện thoại, địa chỉ) chỉ dùng đúng mục đích đã công bố trong Chính sách quyền riêng tư của 11Ship.
- Điều khoản và chính sách trên web lấy từ một nguồn trong backend; không sửa tay nội dung pháp lý ở marketing.

## Quy trình mỗi sản phẩm nội dung

1. Soạn nháp, ghi rõ kênh, mục tiêu, đối tượng.
2. Liệt kê mọi khẳng định thực tế kèm nguồn (file repo hoặc lời Owner).
3. Đánh dấu rủi ro (pháp lý, thương hiệu, hiệu năng) và điều `CẦN OWNER XÁC NHẬN`.
4. Trả Owner duyệt. Chỉ khi Owner nói "duyệt/đăng" mới được hành động tiếp, và chỉ đúng phạm vi đó.

## Khi sửa file trong repo

- Làm trên nhánh riêng, PR nháp, không merge, không deploy. Đọc `AGENTS.md` và `docs/ai-governance/README.md` trước.
- Không viết comment trong code. Không để secret hay dữ liệu cá nhân trong file.
- Nội dung chữ/ảnh/tài liệu là "luồng nhanh": cần CI xanh và Owner xem, không cần Codex.
