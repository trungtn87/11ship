# Quy tắc triển khai và review toàn dự án

Owner ban hành ngày 07/11/2026. Luồng review cập nhật ngày 03/12/2026 theo yêu cầu của Owner.

1. **Owner** chốt mục tiêu, phạm vi và quyết định nghiệp vụ.
2. **Claude Lead** xác định tiêu chí nghiệm thu, phạm vi ảnh hưởng và kiểm tra cần thiết, rồi giao việc cho Claude Code. Claude Lead duyệt kết quả theo tiêu chí đã chốt.
3. **Claude Code** triển khai, xem lại diff và chạy kiểm tra phù hợp trước khi push, gồm `check-pr-report.mjs` khi áp dụng. Ghi SHA từ `git rev-parse HEAD` cùng kết quả kiểm tra vào khối `11ship-agent-report:v1` trong PR body.
4. **CI** phải chạy đầy đủ các kiểm tra áp dụng và đạt trên head SHA hiện tại.
5. **Codex** chỉ review sau khi CI đạt và chỉ với thay đổi về backend, DB, migration, bảo mật hoặc tiền. PR UI-only không cần Codex. Claude Lead gom các lỗi cần sửa thành một gói. Sau khi sửa, reviewer kiểm tra phần chênh lệch và các lỗi còn mở. Góp ý mức LOW không chặn merge.
6. **Owner** ra lệnh `merge N` cho đúng PR sau khi đạt tiêu chí nghiệm thu, CI và các review áp dụng. Claude Lead thực hiện merge theo lệnh. Deploy và phát hành APK cần phê duyệt riêng của Owner.
