# Quản lý phiên bản local

Trên Windows, dùng Git và Node 24. Mở `tools\local\11Ship-Versions.cmd` hoặc chọn **7. Quản lý phiên bản** trong launcher.
Dashboard chạy tại **http://127.0.0.1:4811**. Giữ cửa sổ server khi dùng, nhấn Ctrl+C để dừng.

- **Tạo tag** chọn Release hoặc Test, nhập tên, nhánh/tag/SHA nguồn và ghi chú. Mặc định nguồn là HEAD.
- Ghi chú được lưu trong annotated tag. Đẩy bản release bằng nút **Đẩy tag lên origin** và xác nhận.
- **Tạo worktree** tạo bản detached ở `D:\11Ship-versions\<tên>`. Dấu `/` trong tên con được hiển thị thành `!` trong đường dẫn.
- Hai tag cùng tên con dùng chung vị trí trên đĩa. Gỡ worktree sạch hiện tại trước khi tạo worktree của tag kia.
- **Chạy thử** mở menu launcher của chính worktree để chọn Start. Với bản thiếu launcher, dashboard mở thư mục và hiện lệnh chạy.
- **Gỡ worktree** giữ lại tag. Hãy lưu thay đổi, kể cả tệp untracked hoặc ignored, trước khi gỡ.
- **Tạo bundle** lưu các ref và lịch sử Git vào `D:\11Ship-backup`, xác minh bundle và ghi tệp .txt kèm SHA, ngày và danh sách tag.
- Bundle chỉ chứa dữ liệu đã lưu trong Git. Danh sách hiển thị kích thước từng file.
- Đặt `SHIP_VERSIONS_DIR` và `SHIP_BACKUP_DIR` trước khi mở server để đổi hai thư mục mặc định.
- Ahead/behind dùng upstream của nhánh, hoặc origin/main khi chưa đặt upstream. Số liệu dùng ref đã fetch gần nhất trong repo.
