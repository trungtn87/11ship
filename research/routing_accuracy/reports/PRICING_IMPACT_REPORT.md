# Ảnh hưởng đến phí vận chuyển

Source xác nhận phí dùng mét nguyên của chính route snapshot, không dùng số hiển thị đã làm tròn và không dùng Haversine. DB trigger buộc `orders.fee_estimate_distance_m`/`deliveries.route_distance_m` khớp `route_snapshots.distance_m`.

Không có phiên Admin/DB để đọc ba mốc và mức phí active; Google cũng chưa được phép chạy. Vì vậy chưa thể tính số tuyến đổi band, tổng/mean/max tiền chênh, ảnh hưởng khách/shipper hoặc ranh phục vụ. `results/pricing_comparison.csv` giữ 100 tuyến và trạng thái `BLOCKED_ACTIVE_POLICY_AND_GOOGLE`, không điền số giả.

Rủi ro nội bộ được loại trừ bằng source: cùng `distance_m` snapshot đi vào báo giá, lưu đơn và hiển thị. Chưa có bằng chứng runtime cho K01-0006 hoặc bảng active.
