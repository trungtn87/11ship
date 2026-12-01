# Phân tích sai số

Chưa thể tính MAE/RMSE/P90/P95/P99 App-vs-Google vì không có số Google hợp lệ. Không được thay Google bằng Haversine.

Các số đã tính chỉ mô tả **tuyến đường so với đường thẳng WGS84**: median ratio 1,319; route dài hơn WGS84 ở 99/100 mẫu; chênh lớn nhất 13.953,546 m tại CB-088 (19.113 m route so với 5.159,454 m WGS84). Mẫu này cần kiểm tra mạng đường/ranh graph/road snapping, không tự kết luận routing sai.

Ngưỡng GOOD/ACCEPTABLE/WARNING/FAIL và mục tiêu median ≤5%, 95% ≤10% hoặc 100 m chỉ được áp dụng sau khi có benchmark Google cùng tọa độ và cùng TWO_WHEELER.
