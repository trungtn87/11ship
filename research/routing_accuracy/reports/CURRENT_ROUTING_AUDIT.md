# Audit hệ thống định tuyến hiện tại

Thời điểm kiểm tra: 01/12/2026 (Asia/Saigon). Baseline source: `b4d9bd67f78d65fb25dcdde15178c49c7c7c531d`. Backend production gần nhất được GitHub Actions xác nhận deploy thành công từ SHA `69d85adec660938cf9c605c7bfdebb163eee9672` ngày 30/11/2026. Gateway được gate của lần deploy đó xác nhận: `valhalla-3.9.1/motorcycle-shortest-6bc733fe/1a8a97245a2a`.

## Kết luận Phase 0

| Chức năng | Source of Truth | Khoảng cách / tuyến |
|---|---|---|
| Phạm vi phục vụ quán | `shop/service-area-repository.ts`, SQL tương ứng | Haversine, R = 6.371.008,8 m, không làm tròn trước so sánh |
| Bán kính tìm shipper 3 km | `shipping-policy/shipping-eligibility.ts` | Haversine, R = 6.371.008,8 m; chỉ làm tròn số trả về UI |
| Khoảng cách tham khảo trên Food khi chưa có tuyến | `m02/discovery_models.dart` | Haversine, R = 6.371 km; có nhãn đường chim bay, không dùng tính phí |
| Khoảng cách card quán | `POST /v1/discovery/route-distances` | Valhalla shop→GPS hiện tại, không fallback |
| Báo giá/đơn | `M14RouteClient.routeResult()` → `OrderCustomerService` | Valhalla pickup→dropoff; `distance_m` nguyên mét |
| Phí vận chuyển | `computeShippingFee()` | Ba dải `[0,b1)`, `[b1,b2)`, `[b2,b3]`; dùng `distance_m` Valhalla, không dùng Haversine |
| Tuyến vẽ checkout/đơn | `route_snapshots.geometry` | Polyline6 của chính kết quả báo giá; app giải mã và vẽ, không tự gọi tuyến khác |
| Admin Web | API policy/preview | Không có thuật toán route riêng; bảng giá active cần đăng nhập để đọc |

## Cấu hình và dữ liệu

- Valhalla 3.9.1, image pin digest `dd4936…f414f1e`.
- Dữ liệu OSM: Geofabrik Vietnam extract ngày 14/10/2026; PBF SHA-256 `1a8a97245a2abe02a7b255de9e423ab458e176fc980b45f31e339a82de9b49cc`.
- Graph build từ bbox khoảng 105.85–106.70 × 22.25–23.08; gateway chỉ chấp nhận 106.0–106.52 × 22.43–22.91.
- Costing: `motorcycle`, `shortest=true`, `use_highways=0.3`, `use_tolls=0`, `use_ferry=0`; snap radius 100 m, search cutoff 500 m.
- Tọa độ DB là PostgreSQL `double precision`; API discovery làm tròn GPS khách đến 4 chữ số thập phân (xấp xỉ 11 m) trước routing. Pickup quán không bị bước làm tròn này.
- Valhalla trả km; backend `Math.round(length * 1000)` thành mét nguyên. UI định dạng km để hiển thị nhưng giữ `distance_m` server cho nghiệp vụ.
- Cache backend: tối đa 256 leg, TTL 5 phút; key bucket 5 chữ số nhưng cache hit còn kiểm tra endpoint chính xác. Đổi `route_version` xóa cache epoch hiện tại.
- Failure: không route/timeout/invalid/out-of-bounds → `UNAVAILABLE`; không thay bằng đường chim bay hay 0.

## Local và production

Source main mới hơn production deploy 2 commit; `git diff` giữa hai SHA trên toàn bộ backend routing/discovery/pricing, `ops/m14` và Flutter route/map không có thay đổi. Production gateway/version/PBF khớp cấu hình source được kiểm tra qua log deploy. Máy audit không có Docker engine nên chưa dựng Valhalla local.

## K01-0006

Tài liệu baseline yêu cầu đơn cũ giữ 3.838 m. Không có quyền DB/Admin trong môi trường audit nên không thể kiểm tra dòng production, tọa độ hai đầu hoặc snapshot. Con số Google ≈2,8 km chưa có bằng chứng API/thủ công tái lập trên cùng cặp tọa độ; trạng thái: **CHƯA XÁC MINH**, không kết luận lỗi.
