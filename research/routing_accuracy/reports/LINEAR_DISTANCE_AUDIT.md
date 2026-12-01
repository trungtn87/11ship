# Audit khoảng cách tuyến tính

Ba cách đối chiếu được chuẩn bị: công thức source backend (Haversine R=6.371.008,8 m), Haversine độc lập cùng bán kính, và WGS84 ellipsoid bằng GeographicLib 2.1.

Trên 100 cặp công khai Cao Bằng:

- Sai khác tuyệt đối Haversine hình cầu so với WGS84: trung bình 2,730 m; P95 8,658 m; lớn nhất 15,824 m.
- Sai khác tương đối lớn nhất 0,410%. Đây là sai khác mô hình hình cầu/ellipsoid, không phải lỗi triển khai.
- Test điểm trùng, <100 m, đối xứng A↔B và tuyến nhiều km đều pass.
- Backend và SQL dùng cùng R=6.371.008,8 m. Flutter dùng R=6.371 km, chênh bán kính khoảng 8,8 m trên toàn bán kính Trái Đất, không đáng kể ở cự ly phục vụ.
- Input không hợp lệ được backend kiểm tra giới hạn lat/lng; đảo latitude/longitude ở Cao Bằng thường đưa latitude >90 và bị từ chối. Làm tròn GPS discovery 4 số có thể dịch điểm tối đa khoảng 7–8 m mỗi trục.

Dữ liệu chi tiết: `results/linear_distance_results.csv`. Kết luận: công thức Haversine được triển khai đúng cho mục tiêu phạm vi/bán kính; không được dùng làm chuẩn đánh giá độ đúng của tuyến đường.
