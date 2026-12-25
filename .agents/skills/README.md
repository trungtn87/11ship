# Bộ skill marketing cho Antigravity (11Ship)

Dành cho agent marketing chạy bằng Antigravity trong workspace repo này (`.agents/skills/<tên>/SKILL.md`). Bộ này chỉ phục vụ marketing, không cấp thêm quyền sửa code, merge hay deploy.

## Thứ tự đọc

1. `11ship-marketing-context`: sản phẩm, người nghe, giọng văn, điều chưa được nói.
2. `11ship-marketing-guardrails`: quyền hạn và luật chơi.
3. Skill theo việc: `11ship-copywriting`, `11ship-social-content`, `11ship-aso`, `11ship-landing-seo`, `11ship-supply-outreach`.

## Nguồn và kiểm định

Phương pháp rút gọn từ https://github.com/coreyhaines31/marketingskills (giấy phép MIT), kiểm tại bản clone ngày 25/12/2026: 53 skill, 4 skill có script thực thi (reverse-engineer-marketing, ai-seo, cro, conversion-tracking), thư mục `tools/clis` gọi API bên thứ ba cần khóa. Rà bằng grep: không có chỉ dẫn "bỏ qua hướng dẫn trước", không có lệnh xóa hay gửi dữ liệu ra ngoài; chỉ có vài công thức `curl` đọc nguồn công khai (RSS, Hacker News, Bluesky) trong phần tài liệu tham khảo. Không chạy script nào của bộ gốc.

**Không đưa vào bản của 11Ship**: toàn bộ script và `tools/clis` (cần khóa API, rủi ro lộ dữ liệu), các skill cho SaaS B2B không hợp (cold-email, prospecting, revops, sales-enablement, paywalls, attribution, ab-testing, programmatic-seo), mọi skill nội dung tiếng Anh. Có thể thêm sau theo từng nhu cầu cụ thể, sau khi đọc kỹ và Owner đồng ý.

## Cập nhật

Sửa fact trong `11ship-marketing-context` khi `docs/STATUS.md` đổi. Skill chỉ ghi trạng thái "đã xác nhận tại ngày" và luôn yêu cầu đối chiếu lại nguồn.
