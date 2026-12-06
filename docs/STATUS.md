# Trạng thái phát hành 11Ship và 11Food

Cập nhật ngày 05/12/2026 · cập nhật tay khi deploy/phát hành.

Nguồn là ghi nhận của Owner và dự án ngày 05/12/2026. Trạng thái cửa hàng, VPS và migration dưới đây chưa xác minh lại trực tiếp.

| Hạng mục | Ghi nhận ngày 05/12/2026 |
|---|---|
| Bản phát hành | 11Ship và 11Food cùng dùng `1.1.0+9` từ `main` tại SHA `8215c5a` ([PR #540](https://github.com/trungtn87/11ship/pull/540)). |
| App Store | Bản live trước đó là 11Ship `1.0.1(7)` và 11Food `1.0.1(8)`. Cả hai đã nộp `1.1.0` build `9` cho Apple review, đang chờ duyệt và sẽ phát hành thủ công. |
| Google Play | AAB `9` (`1.1.0`) của hai app đã tải lên closed testing ở dạng nháp, chưa rollout. Dự kiến có quyền Production khoảng 12–14/12/2026, thời điểm thực tế chưa xác minh. |
| VPS | Đã deploy `8215c5a`, gồm hai migration `1798934400000` và `1799020800000`. |

**Việc kế tiếp** là theo dõi kết quả duyệt của Apple và quyền Production của Google Play, chạy dry-run trước khi xóa tài khoản test theo [issue #439](https://github.com/trungtn87/11ship/issues/439), rồi phát hành.
