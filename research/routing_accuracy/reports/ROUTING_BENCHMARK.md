# Benchmark định tuyến

## Mẫu và kết quả khả thi

- 100 cặp công khai, đúng cơ cấu 20/20/10/10/10/20/10; nhóm 10 đơn lịch sử được thay bằng tuyến OSM công khai vì không có quyền DB và không được commit tọa độ khách hàng.
- Generator dùng `map.geojson` dẫn xuất từ cùng extract để chạy ổn định trên Windows. File này không xuất tag `bridge/oneway`; hai nhóm tương ứng hiện là ứng viên theo tên đường/link class và phải xác minh lại bằng PBF/Overpass trước khi dùng kết luận theo nhóm.
- 200 hướng AB/BA trong dataset logic.
- Production backend A→B: 100/100 `ROUTE`, HTTP 200, không có fallback.
- Latency client-observed của lần chạy frozen cuối: P50 179,127 ms; P95 313,284 ms; P99 449,826 ms. Đây là số đo mạng từ máy audit, không phải latency nội bộ VPS.
- B→A: public API không hỗ trợ vì endpoint cố định đầu A là pickup quán; ghi `NOT_QUERYABLE_PUBLIC_API`.
- Median tỷ lệ tuyến production/WGS84 = 1,319. 99% tuyến dài hơn đường thẳng. Đây là độ vòng của mạng đường, **không phải sai số so với Google**.

## Nguồn chưa chạy

| Nguồn | Trạng thái | Lý do |
|---|---|---|
| Valhalla local | NOT TESTED | Máy audit không có Docker engine |
| Valhalla production trực tiếp | Dùng gián tiếp qua backend | Gateway chỉ loopback; version được xác nhận qua deploy gate |
| Google Routes TWO_WHEELER | BLOCKED_GOOGLE_MAPS_API | Không có key đã cấp quyền, billing approval và quyết định lưu dữ liệu |

Google xác nhận [TWO_WHEELER hỗ trợ Việt Nam](https://developers.google.com/maps/documentation/routes/coverage-two-wheeled). Tính năng này thuộc [SKU Enterprise và có billing](https://developers.google.com/maps/documentation/routes/usage-and-billing); adapter chỉ chạy khi đồng thời có key và `GOOGLE_ROUTES_AUDIT_APPROVED=YES`. Theo [chính sách lưu trữ Routes API](https://developers.google.com/maps/documentation/routes/policies), raw response/polyline không được commit trong audit này.
