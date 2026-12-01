# Báo cáo tổng kết kiểm định độ chính xác định tuyến

Trạng thái bàn giao: **ROUTING_AUDIT_PARTIAL + BLOCKED_GOOGLE_MAPS_API**.

1. Tuyến tính: Haversine hình cầu; backend R=6.371.008,8 m, Flutter R=6.371 km.
2. Công thức đúng. So WGS84 trên 100 mẫu, chênh tối đa 0,410%; đây là sai khác mô hình.
3. Tuyến đường: Valhalla 3.9.1, motorcycle shortest, OSM 14/10/2026, snap 100 m/search 500 m.
4. App-vs-Google: **chưa đo**, không có key/billing/storage approval.
5. Tỷ lệ đạt ngưỡng Google: **chưa xác định**.
6. Sai lệch lớn nhất so Google: **chưa xác định**. Route-vs-WGS84 lớn nhất 13.953,546 m, không phải accuracy error.
7. So Google: **chưa xác định**. So đường thẳng, route dài hơn ở 99% mẫu như kỳ vọng.
8. Nguyên nhân chính: chưa đủ bằng chứng. Ứng viên gồm topology OSM, snap, access/oneway và bbox.
9. Ảnh hưởng phí: chưa tính được vì thiếu policy active và Google; source không cho thấy distance hiển thị lệch distance tính phí.
10. Cập nhật OSM: nên A/B extract mới trong môi trường riêng vì baseline đã 48 ngày, chưa được tự triển khai.
11. Đổi Valhalla: chưa có căn cứ.
12. Sửa backend/frontend: chưa có lỗi được chứng minh. API public thiếu chiều ngược là giới hạn audit, không phải lỗi sản phẩm.
13. Cấu hình phù hợp nhất Cao Bằng: baseline hiện tại là cấu hình duy nhất có số runtime; chưa thể xếp hạng V1–V5.
14. Có thể tiếp tục routing độc lập không dùng Google production: kiến trúc có thể; nhưng chưa thể nghiệm thu độ chính xác theo mục tiêu Google cho tới khi hoàn tất benchmark và outlier review.

## Bằng chứng chính

- Production backend deploy SHA `69d85adec660938cf9c605c7bfdebb163eee9672`.
- Gateway `valhalla-3.9.1/motorcycle-shortest-6bc733fe/1a8a97245a2a`.
- 100/100 route A→B thành công; latency client-observed P50/P95/P99 = 179,127/313,284/449,826 ms.
- Dataset SHA được ghi bởi Git sau commit; PBF SHA-256 `1a8a97245a2abe02a7b255de9e423ab458e176fc980b45f31e339a82de9b49cc`.

## Việc còn thiếu để COMPLETE

Owner phê duyệt một Google Cloud project/key đã bật Routes API, billing/quota và cách lưu aggregate phù hợp điều khoản; cấp quyền đọc policy active và dòng K01-0006 đã ẩn danh; cung cấp Docker/Valhalla local hoặc read-only gateway access. Sau đó chạy 200 hướng Google/local, pricing simulation, outlier/root-cause, 30 holdout và A/B có điều kiện.
