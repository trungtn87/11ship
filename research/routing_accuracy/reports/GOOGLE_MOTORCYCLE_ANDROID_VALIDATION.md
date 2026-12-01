# Xác nhận Google Maps Motorcycle trên Android

Ngày kiểm tra: 2026-12-01. Mục tiêu của bước này chỉ là xác nhận phương pháp đo Google Maps Motorcycle trước khi đo lại 15 tuyến và mở rộng bộ 100 tuyến.

## Môi trường và phương pháp

- Google Maps Android `26.34.04.965633971` chạy trên Android Emulator API 34 (`sdk_gphone64_x86_64`).
- Không dùng Google Maps API, không scrape và không phát sinh chi phí.
- Tắt quyền vị trí, nhập trực tiếp cùng tọa độ và cùng chiều A → B của CB-021:
  - A: `22.66276549,106.25728074`
  - B: `22.6611996,106.2571087`
- Kiểm tra cả accessibility tree và giao diện Directions sau khi Google Maps dựng tuyến.

## Kết quả xác nhận

Google Maps Android chỉ hiển thị bốn lựa chọn:

| Chế độ | Kết quả trên CB-021 |
|---|---|
| Driving | Có tuyến, 210 m |
| Transit | Có tuyến |
| Walking | Có tuyến |
| Bicycling | Không khả dụng |
| Motorcycle / Two-wheeler | **Không có lựa chọn** |

Khoảng cách 210 m là kết quả **Driving**, không phải Motorcycle, nên không được dùng để so sánh theo yêu cầu hiện tại. Không fallback sang ô tô, xe đạp hoặc đi bộ.

## Phạm vi kết quả

- 15 tuyến baseline Google Driving trước đây được giữ nguyên làm bằng chứng lịch sử, nhưng **không hợp lệ để tối ưu hoặc kết luận Motorcycle-vs-Motorcycle**.
- Google Maps Motorcycle đo được: **0/15**.
- Chưa đo Google Maps Motorcycle: **15/15** — CB-001, CB-002, CB-010, CB-011, CB-021, CB-026, CB-027, CB-029, CB-030, CB-034, CB-060, CB-071, CB-083, CB-088, CB-100.
- Bộ 100 tuyến: **0/100 Motorcycle measured**. Không mở rộng vì phương pháp chưa được xác nhận.
- Không chạy thêm cấu hình Valhalla hoặc OSM mới; nghiên cứu tối ưu dựa trên Google Driving đã dừng.

Trạng thái từng tuyến được ghi tại `../results/google_motorcycle_android_validation.csv`; các ô Google Motorcycle được để trống thay vì điền số từ phương tiện khác.

## Kết luận

Trạng thái: **BLOCKED — GOOGLE MAPS MOTORCYCLE MODE UNAVAILABLE IN THE AVAILABLE ANDROID TEST ENVIRONMENT/TEST REGION**.

Cần một thiết bị/môi trường Google Maps có Motorcycle/Two-wheeler thực sự khả dụng cho cùng khu vực Cao Bằng để tiếp tục. Khi có môi trường đó, bước kế tiếp là đo lại đúng 15 tuyến bằng Motorcycle, xác nhận phương pháp, rồi mới mở rộng đủ 100 tuyến. Không có thay đổi production, merge hoặc deploy.
