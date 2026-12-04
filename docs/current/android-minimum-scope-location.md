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

Nguồn đối chiếu gồm `mobile/tool/prepare-android.sh`, `N11LocationChannel`, `DiscoveryHome`, `DiscoveryController`, `AddressLocationPicker`, `FoodPinPickScreen`, `ShipOnline`, `ShipLocationReporter`, `ShipLocationService`, `RecorderService`, `DeliveryShipperService` và `ShipperLocationRepository`. Manifest bản release được sinh bởi script và hợp nhất với dependency. `n11_m14_map` chỉ hiển thị bản đồ; `n11_m14` của Ship khai báo Fine/Coarse, FGS, FGS location, notification, wake lock và network. FCM và AndroidX góp quyền nhận push/mạng/wake lock và quyền receiver nội bộ khi có trong artifact. Source cả hai dùng min SDK 26, compile/target theo Flutter CI đã ghim. Giá trị thực cần đối chiếu artifact. Log kiểm manifest của AAB ký gần nhất tìm được ghi `1.0.0+2`, target SDK 36, cả hai app có Fine và Coarse, chỉ Ship có hai quyền FGS. Các log chứng minh lần build đó. Phiên bản đang phân phối cần đối chiếu trên Console. [AAB Food](https://github.com/trungtn87/11ship/actions/runs/44051857064) · [AAB Ship](https://github.com/trungtn87/11ship/actions/runs/44051873196)

## Sau thay đổi

| App | Vị trí và dịch vụ | Các quyền khác theo allowlist release |
| --- | --- | --- |
| 11Food | `ACCESS_COARSE_LOCATION`. Dùng khi bấm định vị trong khám phá hoặc bộ chọn địa chỉ/điểm. Gợi ý GPS hiện trên bản đồ, không đi vào dữ liệu ghim, phí hoặc đơn. Hỗ trợ nhập địa chỉ, ghim thủ công, địa chỉ đã lưu và theo dõi đơn từ backend. | `INTERNET`, `vn.eleven.n11.permission.PEER_ENDORSEMENT`, `vn.eleven.food.DYNAMIC_RECEIVER_NOT_EXPORTED_PERMISSION`; bản có FCM có thể thêm `POST_NOTIFICATIONS`, `WAKE_LOCK`, `ACCESS_NETWORK_STATE`, `com.google.android.c2dm.permission.RECEIVE`. |
| 11Ship | `ACCESS_FINE_LOCATION`, `ACCESS_COARSE_LOCATION`, `FOREGROUND_SERVICE`, `FOREGROUND_SERVICE_LOCATION`. Chỉ `ShipLocationService` kiểu `location`; APK GPS Test riêng dùng `RecorderService`. | `INTERNET`, `ACCESS_NETWORK_STATE`, `POST_NOTIFICATIONS`, `WAKE_LOCK`, `vn.eleven.n11.permission.PEER_ENDORSEMENT`, `vn.eleven.ship.DYNAMIC_RECEIVER_NOT_EXPORTED_PERMISSION`; bản có FCM có thể thêm `com.google.android.c2dm.permission.RECEIVE`. |

MapLibre Android SDK 11.8.0 tự khai báo Fine và Coarse trong AAR. Build APK đã phát hiện Fine quay lại qua manifest merge sau khi bỏ khai báo trực tiếp. Manifest cấp app của Food dùng `tools:node="remove"` cho Fine; manifest Ship tiếp tục giữ quyền từ M14.

Hai app không khai báo `ACCESS_BACKGROUND_LOCATION`. Flutter 3.47.9 đặt app Android compile SDK/target SDK 36. Script đặt min SDK 26. Thư viện Android M14 giữ compile SDK 35. Kiểm versionCode, target SDK và toàn bộ quyền trong manifest APK/AAB là bằng chứng phát hành; kiểm CI AAB dùng bundle thực tế trong job Mobile APK. Build Play dùng chứng thư upload trong môi trường bảo vệ và cần chạy lại trên main đã duyệt.

### 11Ship theo trạng thái

- Khách hoặc Offline: không chạy thu liên tục. Nút xem vùng nhận đơn chỉ lấy một điểm cục bộ khi bấm.
- Bật Online: xin quyền đúng lúc, lấy điểm thật và đợi backend xác nhận trước khi gửi ý định nhận đơn. Dịch vụ hiện thông báo khi khóa màn hình hoặc chuyển app. Chu kỳ mục tiêu khoảng 60 giây, một listener cho mỗi lượt có giới hạn. Vị trí Android dạng tương đối không đủ cho luồng này.
- Online đang giữ đơn: dùng cùng dịch vụ trong các bước nhận, lấy và giao. Xong đơn thì Online vẫn nhận đơn tiếp nếu tài xế còn bật.
- Tắt Online: dừng thu và nhận đơn mới, kể cả khi còn đơn đang thực hiện, theo Owner [#265](https://github.com/trungtn87/11ship/issues/265) và phần cập nhật của [quy tắc M14](M14-online-location-20261024.md). Các quyền thao tác đơn đang giữ vẫn dựa trên assignment; thay đổi quy tắc theo dõi Offline cần quyết định nghiệp vụ riêng.
- Khôi phục, đăng xuất hoặc quyền bị thu hồi: Android chỉ thử khôi phục từ app đang mở và không tự gọi hộp cấp quyền. Từ chối quyền, tắt GPS hoặc tắt thông báo có chỉ dẫn tiếng Việt. Dừng và bỏ lượt chờ khi mất Fine/phiên. Khi app mất mạng hoặc bị OS dừng, backend hết điều kiện phân phối sau ngưỡng làm mới 120 giây, giữ ý định Online và trạng thái của đơn. Một lần mở lại app hoặc nhấn thử lại cho phép khôi phục khi có đủ quyền/mạng. Android vẫn có thể chấm dứt dịch vụ sau force-stop hoặc do giới hạn pin.

### Bảo mật và thời gian lưu

- `PUT /v1/driver/location` yêu cầu phiên và vai trò Shipper, ghi đè duy nhất vị trí mới nhất của chính tài xế. Độ chính xác báo lên server phải đáp ứng ngưỡng 500 m. Các truy vấn điều phối/nhận đơn dùng dữ liệu mới trong 120 giây. Dữ liệu cũ hơn 7 ngày được tác vụ dọn theo lô khi không có assignment ACTIVE. Trên Android chỉ giữ điểm mới nhất và trạng thái gửi trong storage riêng của app; dừng thì xóa điểm cục bộ và liên kết phiên.
- Địa chỉ, điểm quán, điểm giao, báo giá, và snapshot tuyến đường là các dữ liệu nghiệp vụ riêng. Chúng giữ quy tắc lưu/xóa hiện hành, không dùng TTL 7 ngày của vị trí tài xế. Xác minh thời hạn sản xuất và sao lưu trước khi ghi con số vào Privacy Policy.
- Các view khách/chủ quán lấy vị trí từ assignment của chuyến họ có quyền xem. Khi chuyến kết thúc hoặc assignment không còn hiệu lực, view lịch sử không khôi phục quyền theo dõi. Admin xem tài xế theo quyền DRIVER VIEW, danh tính cần quyền review tương ứng; SYSTEM có quyền vận hành. Cơ chế được đọc từ controller/service/view và không mở thêm quyền.
- Link web theo dõi dùng token lưu dạng băm ở backend, chia sẻ vị trí mặc định tắt, có nút bật/tắt và thu hồi. Token chỉ mở chuyến được cấp và không còn trả tọa độ khi chuyến kết thúc. Live marker giữ trong trình duyệt; khung nhìn ban đầu lấy vùng Cao Bằng công khai, cập nhật tọa độ không điều khiển yêu cầu tile. Người xem có thể tự di chuyển bản đồ. OpenStreetMap vẫn nhận yêu cầu tile/địa chỉ IP của trình duyệt và CDN phục vụ Leaflet với SRI cùng `Referrer-Policy: no-referrer`. App dùng bản đồ offline; định tuyến đi qua M14/Valhalla của hệ thống.
- Mẫu nginx dùng log format đã che query xung quanh API xác định khu vực và token trên đường dẫn theo dõi. Đối chiếu cấu hình nginx, log lỗi, proxy/CDN, cấu hình routing và chu kỳ loại bỏ dữ liệu trên môi trường phát hành trước khi xác nhận thực tế. Không in tọa độ/token để chứng minh.

## Hồ sơ Play Console

Vào từng app → **Policy and programs → App content** và kiểm biểu mẫu thực tế trong Console. Đối chiếu mọi track đang phân phối, đặc biệt khi bản 11Food cũ còn Fine. Dùng biểu mẫu mở từ tháng 12/2026 và ghi nhận trạng thái review riêng. Khi không thể hoàn thành đúng **27/01/2027**, Owner mở thông báo chính sách trong Console, chọn gia hạn 60 ngày nếu có và lưu ngày hạn mới. Đừng gửi lý do giữ Fine không có từ mã nguồn. [Chính sách Minimum Scope](https://support.google.com/googleplay/android-developer/answer/17033915)

### 11Food (`vn.eleven.food`)

Bản mới chỉ xin Approximate cho tính năng khám phá và gợi ý bản đồ theo thao tác. Bản AAB này không cần khai báo Fine khi Google Play xác nhận không còn bản đang phân phối yêu cầu quyền đó. Nếu Play yêu cầu giải thích chuyển đổi, có thể sao chép:

> 11Food requests approximate foreground location only when the user chooses to locate their area for discovery or to orient a map. An approximate device fix is never saved as a delivery or pickup point and is never used for a delivery quote. Customers and merchants enter an address, choose a map pin or use a saved address. Delivery tracking uses the assigned courier’s location from our server. 11Food does not request precise device location in this release.

**Location Button chính thức:** Điều kiện target 37 chưa áp dụng cho baseline. Với thiết kế hiện tại, Food không dùng Fine nên không cần nút hệ thống, `USE_LOCATION_BUTTON` hay `onlyForLocationButton`. Nếu sau này cần lại điểm GPS chính xác một lần, dùng Jetpack Location Button chính thức và bridge qua Android PlatformView, đặt `onlyForLocationButton` nếu mọi ca Fine đi qua nút đó, kiểm fallback Jetpack trên Android 16 trở xuống, kiểm merged manifest và khai báo nếu còn Fine. Nút Flutter hiện tại chỉ xin Approximate.

### 11Ship (`vn.eleven.ship`)

Chọn **Live tracking** trong khai báo Fine, và **Other** nếu Console cần mô tả đối sánh và xác thực điều kiện nhận đơn theo vị trí. Chỉ chọn **Navigation** nếu bản thực tế có hướng dẫn rẽ từng bước và có bằng chứng dùng Fine cho chức năng đó. Chọn **Location → User-initiated location sharing** hoặc mục tương đương cho quyền FGS. Ngoài FGS, bản này không có quyền nền Android. Nếu Google phân loại hành vi thực tế là vị trí nền tương đương, xử lý theo yêu cầu review và disclosure của Google trước khi đưa bản lên track phát hành. [FGS](https://support.google.com/googleplay/android-developer/answer/13392821) · [Background location](https://support.google.com/googleplay/android-developer/answer/9799150)

**Precise location declaration**

> 11Ship is the courier app for accepting and completing local deliveries. When a signed-in courier explicitly goes Online, 11Ship sends a fresh precise device position to our server approximately once a minute. The server uses it to identify eligible nearby assignments and evaluate pickup proximity. During an active delivery, the same updates provide live courier tracking to authorized participants. Approximate location can place a courier far from the actual pickup and cannot reliably satisfy our dispatch and position-accuracy checks. A session-scoped Location Button provides a transactional fix and cannot supply recurring updates as the courier moves. Turning Online off stops sharing, and signing out or loss of precise permission stops access.

**Foreground service description**

> A courier starts location sharing by choosing Online in 11Ship. The foreground service shows a persistent notification and continues to send updates while the courier uses another app or locks the screen. These updates support nearby dispatch and live tracking during an active delivery. The courier can stop sharing by turning Online off in the app. 11Ship does not request ACCESS_BACKGROUND_LOCATION.

**Bằng chứng và App access:** Dùng tài khoản test Shipper đã duyệt, đủ điều kiện nhận đơn, tài khoản khách/chủ quán của đơn demo và hướng dẫn vào khu vực có dữ liệu. Cung cấp đường đăng nhập thử đã được Owner bật, không đưa OTP thật, PIN, mật khẩu hoặc endpoint bí mật vào Issue/PR. Quay theo thứ tự Offline không có thông báo → Bật Online → giải thích trước quyền → Precise và thông báo sharing → thiết bị di chuyển, màn hình khóa hoặc app xuống nền → app khách nhận vị trí của đơn demo → tắt Online → dừng notification/cập nhật; thử Approximate và thu hồi quyền với đơn đang giữ. Nếu Google yêu cầu video riêng, dùng URL xem được bởi reviewer trong Console và ẩn dữ liệu cá nhân.

**Tương thích SDK 37:** Fine thường của Ship gắn với Live tracking liên tục, nên không đặt cờ `onlyForLocationButton` toàn app. Rà riêng nút vị trí một lần trên Home và bộ chọn điểm khi chuyển target 37. Thử Location Button chính thức cho ca theo phiên cần Precise hoặc chuyển sang vị trí tương đối/ghim thủ công khi đủ. Xác nhận thiết bị dùng APK Android 17 và fallback trên Android cũ. Kế hoạch này không làm đổi SDK hoặc signing.

### Privacy Policy và Data Safety

| Hạng mục | 11Food | 11Ship |
| --- | --- | --- |
| Approximate location | Có truyền điểm tương đối để tìm vùng và tính khoảng cách trên thẻ quán. Gợi ý trong bộ chọn điểm ở lại trên máy. App functionality, tùy chọn. Chỉ đánh dấu xử lý tức thời sau khi xác minh toàn bộ các tầng không giữ điểm trong cache/log. | Fine/Coarse cùng có trong quyền Android. Điểm tương đối dùng để xem cục bộ khi có quyền phù hợp, không đáp ứng điều kiện gửi cho điều phối. Kiểm các SDK và các bản trên track trước khi khai. |
| Precise location / địa chỉ | Ghim/địa chỉ người dùng xác nhận có thể được lưu và gửi qua backend để thực hiện đơn. Khai mục Address và loại vị trí phù hợp khi ghim biểu thị vị trí của người dùng. Xét cả các bản đang phân phối còn thu Fine qua GPS. | Có thu và gửi điểm tài xế chính xác để thực hiện dịch vụ. Người dùng có thể tắt Online, thu quyền và đăng xuất; vị trí là điều kiện của chức năng nhận đơn Online. |
| Lưu, chia sẻ, bảo vệ | Dịch vụ tuyến nội bộ, địa chỉ/điểm xác nhận theo dữ liệu nghiệp vụ. Khách/chủ quán chỉ xem chuyến được cấp. | Một điểm mới nhất trên backend/thiết bị, dọn theo quy tắc 7 ngày ở trên. Chia sẻ với người có quyền theo dõi đơn và người giữ link khi bật chia sẻ. |
| Hoàn tất trên Console | Đối chiếu dữ liệu gửi đi, dữ liệu dùng vì app functionality, quyền xem/xóa, dữ liệu SDK, mã hóa khi truyền và các track đang mở. | Đối chiếu tương tự, bao gồm FGS, chế độ khóa màn hình, khu vực nhận đơn và người nhận dữ liệu theo chức năng. |

Nguồn mã pháp lý `privacy-20261114-v3` đã có mục vị trí, chia sẻ theo link, lưu trữ và quyền dữ liệu. Cloud và công cụ web chưa truy cập được bản công khai `11local.vn` hoặc URL API cùng đường dẫn, nên kiểm tra qua tài khoản/mạng phát hành. Theo [Data Safety](https://support.google.com/googleplay/android-developer/answer/10787469), đối chiếu vai trò dịch vụ xử lý và ngoại lệ chia sẻ của Google trước khi đánh dấu ô; xác nhận HTTPS toàn tuyến và các chính sách thực tế.

**Danh sách cho D:\11Landing:** đồng bộ link Privacy Policy của mỗi listing với trang chính thức, thêm phân biệt Approximate của Food và Precise khi Online của Ship, cách tắt chia sẻ/thu quyền, điểm xác nhận do người dùng chọn, quyền và cách thu hồi link, thời hạn điểm tài xế và ngoại lệ assignment ACTIVE, danh mục dịch vụ bản đồ/CDN và kênh xin xem/chỉnh/xóa. Đối chiếu bản pháp lý nhúng trong app và backend trước khi cấp phiên bản chính sách mới; bảo toàn lịch sử đồng ý. Nội dung chờ Owner duyệt trước khi công bố.

## Ma trận nghiệm thu và phát hành

| Nhóm | Phạm vi | Bằng chứng cần đối chiếu |
| --- | --- | --- |
| Backend tự động | OTP, xác thực, vai trò, địa chỉ, phân quyền Shop/Driver/Admin, tính giá/routing, DIRECT, nhận/lấy/giao/hủy/hoàn tất, thu hồi link, retention | CI và integration phù hợp. Bộ test unit chỉ xác nhận ca có bằng chứng trong log. |
| Flutter/Kotlin | 11Food tìm quán/món, quyền vị trí tương đối chỉ làm gợi ý, không ghi đè địa chỉ đang chọn. 11Ship phục hồi không xin lại quyền, bật/tắt Online, tắt GPS, mất mạng, trạng thái đơn. Nền tảng iOS | Mobile APK, Mobile iOS và M14 GPS Test theo SHA. Test giả lập dữ liệu trong unit test không chứng minh OS cấp quyền. |
| Emulator | Smoke API 30 qua CI. API 36 và API 37 khi có image, từ chối/coarse/fine, khóa màn hình, nền, thu hồi, mở lại và nâng cấp đè cùng signer. | Ghi loại image, SHA và hành vi quan sát. Smoke giao diện không chứng minh quyền hoặc luồng giao hàng. |
| Thiết bị thật | Cài đè từ bản đang dùng, dữ liệu/phiên còn nguyên, offline khi còn đơn, theo dõi thực địa, mất mạng, app bị hệ điều hành dừng, iOS hồi quy. | Thiết bị Owner hoặc runner được phép, tài khoản thử có dữ liệu liên thông, báo cáo riêng theo OS. |
| Artifact | APK/AAB thực tế của cả hai app. Kiểm package, chứng thư, min/compile/target SDK, versionCode và quyền đã merge. | AAB CI là bằng chứng compile/manifest; AAB ký bằng upload key cần main đã duyệt và workflow bảo vệ. Artifact ký gần nhất tìm thấy qua Actions nhưng không có file để tải, nên chưa kiểm manifest bản đang phân phối. |

Checklist bắt buộc tại [mobile/release/README.md](../../mobile/release/README.md#checklist-vị-trí-bắt-buộc-cho-release-android). PR và CI tại [#528](https://github.com/trungtn87/11ship/pull/528). Không xác nhận Play đã duyệt dựa trên kết quả build.

### Việc Owner cần thực hiện

1. Xác nhận phiên bản và các track Play hiện tại, bản pháp lý công khai, loại dữ liệu/nhà cung cấp và cấu hình log/retention đang áp dụng. Duyệt nội dung 11Landing và Data Safety nếu cần cập nhật.
2. Dùng tài khoản/thiết bị test được phép cho ca thực địa, nâng cấp cài đè, luồng đơn, thu quyền và iOS. Cấp tài khoản thử phù hợp cho Play reviewer; không dùng giao dịch thật.
3. Sau CI/review và duyệt tích hợp, chạy workflow **Mobile AAB release (Play)** cho từng app trên main đã duyệt, đối chiếu artifact và tài khoản thử. Trong Play Console, khai Fine và FGS của Ship, xử lý yêu cầu Fine từ track Food cũ, cập nhật Privacy Policy/Data Safety và quyết định thời điểm gửi review. Nếu có nguy cơ trễ 27/01/2027, kiểm nút gia hạn 60 ngày và theo dõi hạn mới cho từng app.
