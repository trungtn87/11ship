# Đối chiếu khoảng cách App với Google Maps trên trình duyệt

> **Giới hạn sử dụng kết quả (cập nhật 2026-12-01):** 15 số Google trong báo cáo này là **Driving**, không phải Motorcycle. Theo yêu cầu kiểm định mới, chúng chỉ được giữ làm baseline lịch sử và không được dùng để tối ưu Valhalla hay kết luận Motorcycle-vs-Motorcycle. Xác nhận Android tại `GOOGLE_MOTORCYCLE_ANDROID_VALIDATION.md` cho thấy Motorcycle/Two-wheeler không khả dụng; vì vậy chưa có tuyến nào được đo hợp lệ theo phương pháp mới.

Ngày kiểm tra: 2026-12-01. So khoảng cách production mà 11Food/11Ship dùng với khoảng cách khách hàng thấy trên Google Maps cho cùng tọa độ và chiều A → B.

## Phương pháp và giới hạn

- Giữ nguyên baseline 100 cặp, SHA-256 `44DCDF8B1A9D5742D0C6B5F62FAE41475CD386487D53D17D1CB7F7E3C720F582`.
- App distance lấy từ production benchmark tại backend SHA `69d85adec660938cf9c605c7bfdebb163eee9672`.
- Mở URL Directions với `travelmode=two-wheeler`. Google báo ngoài vùng hỗ trợ xe hai bánh tại Cao Bằng; các số Google hợp lệ dưới đây dùng fallback **Driving** và được gắn nhãn rõ.
- Không gọi API, không scrape hàng loạt, không lưu bản đồ/polyline, không phát sinh chi phí.
- Mẫu đo: 14 tuyến App 0–3 km và CB-088. Đây là mẫu ưu tiên/rủi ro, không ngẫu nhiên; thống kê chỉ áp dụng cho 15 tuyến đã đo.
- Sai lệch = `App - Google`; phần trăm = sai lệch / Google × 100. Google hiển thị số đã làm tròn.

## Bảng App vs Google Maps

| Tuyến | App (m) | Google (m) | Mode | Chênh (m) | Chênh (%) | Nhận xét |
|---|---:|---:|---|---:|---:|---|
| CB-001 | 543 | 550 | Driving | -7 | -1,27% | Khớp |
| CB-002 | 1.434 | 1.400 | Driving | +34 | +2,43% | Khớp |
| CB-010 | 1.101 | 1.100 | Driving | +1 | +0,09% | Khớp |
| CB-011 | 2.831 | 3.300 | Driving | -469 | -14,21% | >10%; khác phía mốc nghiên cứu 3 km |
| CB-021 | 715 | 210 | Driving | +505 | +240,48% | Outlier ngõ ngắn |
| CB-026 | 136 | 81 | Driving | +55 | +67,90% | % lớn do tuyến rất ngắn |
| CB-027 | 1.656 | 1.700 | Driving | -44 | -2,59% | Khớp |
| CB-029 | 57 | 50 | Driving | +7 | +14,00% | Chênh tuyệt đối 7 m |
| CB-030 | 822 | 900 | Driving | -78 | -8,67% | Dưới 10% |
| CB-034 | 353 | 280 | Driving | +73 | +26,07% | Đường không tên |
| CB-060 | 1.663 | 5.000 | Driving | -3.337 | -66,74% | Outlier ngược chiều |
| CB-071 | 1.430 | 1.300 | Driving | +130 | +10,00% | Đúng 10% theo số làm tròn |
| CB-083 | 2.485 | 2.700 | Driving | -215 | -7,96% | Dưới 10% |
| CB-088 | 19.113 | 10.800 | Driving | +8.313 | +76,97% | Outlier lớn nhất theo mét |
| CB-100 | 2.579 | 2.600 | Driving | -21 | -0,81% | Khớp |

CSV bằng chứng và URL: `results/manual_google_browser_comparison.csv`.

## Thống kê 15 tuyến đã đo

| Chỉ số | Mét | Phần trăm |
|---|---:|---:|
| Trung bình có dấu | +329,8 m | +22,38% |
| Trung vị có dấu | +1 m | +0,09% |
| P95 độ lệch tuyệt đối | 4.829,8 m | 126,02% |
| Lớn nhất tuyệt đối | 8.313 m (CB-088) | 240,48% (CB-021) |

- App dài hơn: 8/15 = **53,33%**; App ngắn hơn: 7/15 = **46,67%**.
- Độ lệch tuyệt đối >10%: 7/15 = **46,67%**: CB-011, CB-021, CB-026, CB-029, CB-034, CB-060, CB-088. CB-071 đúng 10,00% nên không thuộc “trên 10%”.
- Trung vị gần 0 nhưng mean/P95 rất lớn: sai lệch tập trung ở outlier, chưa chứng minh một hệ số bias toàn hệ thống.

## Mốc tính phí, nguyên nhân và đề xuất

Không có quyền đọc policy phí active, nên không gắn số tiền hoặc kết luận đổi band production. Theo mốc nghiên cứu 1 km/3 km trong dataset, CB-011 khác phía mốc 3 km: App 2,831 km, Google Driving 3,3 km. CB-060 cũng đáng chú ý: App 1,663 km, Google 5,0 km. CB-021/026/034 có % lớn nhưng cả hai nguồn vẫn dưới 1 km.

Không thấy bias một chiều. Giả thuyết cần trace, chưa phải kết luận: (1) CB-021/034/088 khác snapping hoặc thiếu kết nối OSM; (2) CB-060/011 khác ràng buộc one-way/turn/access và profile phương tiện. So motorcycle Valhalla với Google Driving là giới hạn trọng yếu.

Đề xuất không thay production/hệ số lúc này. Trace shape và snapped endpoints của 7 outlier, ưu tiên CB-021, CB-060, CB-088; kiểm tra OSM access/oneway/connectivity; sau đó đo lại bằng benchmark xe máy cùng profile nếu có nguồn được Owner duyệt.

## Chưa kiểm tra Google Maps (85/100)

CB-003, CB-004, CB-005, CB-006, CB-007, CB-008, CB-009, CB-012, CB-013, CB-014, CB-015, CB-016, CB-017, CB-018, CB-019, CB-020, CB-022, CB-023, CB-024, CB-025, CB-028, CB-031, CB-032, CB-033, CB-035, CB-036, CB-037, CB-038, CB-039, CB-040, CB-041, CB-042, CB-043, CB-044, CB-045, CB-046, CB-047, CB-048, CB-049, CB-050, CB-051, CB-052, CB-053, CB-054, CB-055, CB-056, CB-057, CB-058, CB-059, CB-061, CB-062, CB-063, CB-064, CB-065, CB-066, CB-067, CB-068, CB-069, CB-070, CB-072, CB-073, CB-074, CB-075, CB-076, CB-077, CB-078, CB-079, CB-080, CB-081, CB-082, CB-084, CB-085, CB-086, CB-087, CB-089, CB-090, CB-091, CB-092, CB-093, CB-094, CB-095, CB-096, CB-097, CB-098, CB-099.

Trạng thái: **PARTIAL — 15 MEASURED / 85 NOT TESTED**. Không merge, deploy hoặc thay đổi production.
