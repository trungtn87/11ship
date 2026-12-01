# Điều tra nguyên nhân

## Đã có bằng chứng

- Haversine không phải nguyên nhân lệch route: nó không dùng tính phí.
- Không thấy lỗi m/km: Valhalla km → backend nhân 1.000 và làm tròn mét; 100 production response có tỷ lệ hợp lý so với WGS84.
- Không fallback: 100 response đều route; source trả unavailable khi lỗi.
- Backend/frontend không tự tính hai tuyến: app vẽ polyline6 snapshot và hiển thị distance snapshot.
- Dữ liệu OSM khá cũ so với ngày audit: extract 14/10/2026 (48 ngày). Điều này là ứng viên cần A/B, chưa phải bằng chứng phải cập nhật.

## Chưa xác minh

OSM thiếu/cũ, bridge/oneway/access, snap sai, bbox cắt đường, lựa chọn shortest, cache cũ và khác biệt Google. Cần polyline/local graph/Google cùng cặp để phân loại. Không thay đổi Valhalla production từ kết quả hiện tại.
