# Phân tích outlier

Outlier sơ bộ theo tỷ lệ route/WGS84 không phải outlier sai số Google. CB-088 có độ vòng lớn nhất; cần kiểm tra lần lượt snap hai đầu, đường bị cắt ở bbox, quyền motorcycle, cầu/đường nối thiếu và hướng đi. Các tuyến có ratio cao trong nhóm ngõ nhỏ có thể là hành vi đúng khi điểm nằm gần đường đi bộ nhưng xe máy phải vòng.

Chưa có polyline trực tiếp từ public backend nên chưa thể chứng minh nguyên nhân. Danh sách kiểm chứng thực địa sẽ được lập sau khi có Google/polyline/local Valhalla; hiện không đủ căn cứ yêu cầu chạy xe.
