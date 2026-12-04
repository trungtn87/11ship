# Google Play Minimum Scope Location — 11Food và 11Ship

Issue [#527](https://github.com/trungtn87/11ship/issues/527). Mốc chính sách **27/01/2027**. Google mở biểu mẫu khai báo vị trí chính xác trong tháng 12/2026 và dự kiến cho tự gia hạn 60 ngày trong Play Console. Mọi app còn yêu cầu `ACCESS_FINE_LOCATION` phải khai báo. App target 37+ có nhu cầu vị trí chính xác theo lần cần dùng Location Button hệ thống. [Google Play](https://support.google.com/googleplay/android-developer/answer/17033915) · [Location Button](https://developer.android.com/guide/topics/permissions/private-alternatives/location-button) · [Quyền Android](https://developer.android.com/develop/sensors-and-location/location/permissions)

## Kiểm toán trước khi sửa

Baseline `3695805a0e52fee625c057296a4a417f31ea1932`. PASS/FAIL dưới đây là kết luận kiểm toán mã nguồn theo phạm vi quyền. Kết quả runtime nằm trong ma trận kiểm thử.

| App và chức năng | Quyền trước | Thời điểm, tần suất | Gửi/lưu dữ liệu | Vị trí chính xác | Kết luận và xử lý |
| --- | --- | --- | --- | --- | --- |
| Food tìm quán/món và khoảng cách trên thẻ | Fine + Coarse | Mở Home, trở lại app nếu hết hạn, hoặc bấm định vị; mỗi lần lấy một điểm | Gửi điểm để xác định khu phục vụ và tính tuyến cho thẻ quán | Vị trí tương đối đủ cho khám phá | FAIL. Giới hạn Coarse, truy cập theo thao tác Android, giữ vùng duyệt khi điểm tương đối vượt ranh giới |
| Food địa chỉ giao, sổ địa chỉ, checkout, đổi địa chỉ | Fine + Coarse | Bấm lấy vị trí trong bộ chọn; một điểm | Chỉ lưu địa chỉ/đơn khi người dùng xác nhận | Cần điểm giao chính xác, có thể chọn bằng tay | FAIL. Giữ ghim, chữ và địa chỉ đã lưu; điểm GPS tương đối chỉ giúp tìm trên bản đồ |
| Food Gọi ship (DIRECT) | Fine + Coarse | Bấm lấy vị trí trong bộ chọn điểm lấy/giao; một điểm | Ghim đã xác nhận đi vào báo giá/đơn | Cần hai điểm chính xác do người dùng chọn | FAIL. Tách điểm tương đối khỏi dữ liệu xác nhận |
| Food địa chỉ quán | Fine + Coarse | Bộ chọn dùng khi thiết lập/chỉnh hồ sơ quán; một điểm theo nút | Ghim đã chọn lưu làm điểm lấy hàng | Cần điểm lấy chính xác do chủ quán chọn | FAIL. Áp dụng cùng bộ chọn địa chỉ, chặn điểm tương đối trong controller |
| Food theo dõi Shipper | Không dùng GPS thiết bị | Đọc backend khi ở màn theo dõi | Bên nhận thấy tọa độ của tài xế thuộc chuyến được phép | Thiết bị Food không cần Fine | PASS. Giữ nguyên |
| Ship xem khu vực nhận đơn trên Home | Fine + Coarse | Nút định vị một lần, kể cả khách chưa đăng nhập | Điểm giữ cục bộ cho bản đồ, không gửi | Dùng để xem khu vực; không dùng để phân phối | Giới hạn trường hợp xem trước ở mục tương thích SDK 37 |
| Ship Online, chờ đơn | Fine + Coarse và FGS location | Sau khi tài xế bật Online; báo điểm mới khoảng 60 giây | PUT vị trí, ghi đè dòng mới nhất | Cần độ chính xác để xét vị trí hiện tại và khoảng cách nhận đơn | Giữ Fine/FGS. Kiểm soát quyền khi khôi phục |
| Ship lấy/giao hàng và cập nhật cho bên theo dõi | Cùng luồng Online | Toàn chuyến khi Online; không mở listener riêng | Backend đọc dòng mới nhất theo quyền trong đơn | Cần tọa độ đủ mới và chính xác cho cập nhật tiến trình | Giữ luồng Online và quy tắc #265 |
| Ship Offline, logout, quyền bị thu hồi | Không cần thu liên tục | Offline yêu cầu dừng; phiên hết hoặc mất Fine thì dịch vụ dừng | Server hết điều kiện nhận đơn sau khi điểm quá hạn | Không | FAIL ở khôi phục có thể tự bật hộp cấp quyền; giữ intent server và dừng thu an toàn |

Nguồn đối chiếu gồm `mobile/tool/prepare-android.sh`, `N11LocationChannel`, `DiscoveryHome`, `DiscoveryController`, `AddressLocationPicker`, `FoodPinPickScreen`, `ShipOnline`, `ShipLocationReporter`, `ShipLocationService`, `RecorderService`, `DeliveryShipperService` và `ShipperLocationRepository`. Manifest bản release được sinh bởi script và hợp nhất với dependency. `n11_m14_map` chỉ hiển thị bản đồ; `n11_m14` của Ship khai báo Fine/Coarse, FGS, FGS location, notification, wake lock và network. FCM và AndroidX góp quyền nhận push/mạng/wake lock và quyền receiver nội bộ khi có trong artifact. Source cả hai dùng min SDK 26, compile/target theo Flutter CI đã ghim. Giá trị thực cần đối chiếu artifact.
