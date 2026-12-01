# Kiểm định độ chính xác định tuyến 11Ship

Thư mục nghiên cứu độc lập, không sửa production, công thức phí hoặc cấu hình Valhalla. Dataset chỉ dùng tọa độ quán đã công khai qua API và dữ liệu OSM trong repo; không chứa địa chỉ/tọa độ nhà riêng hay khách hàng.

## Tái lập

```powershell
python -m pip install -r research/routing_accuracy/requirements.txt
python research/routing_accuracy/scripts/generate_routes.py
python -m unittest discover research/routing_accuracy/tests
python research/routing_accuracy/scripts/benchmark.py
```

Để đo Valhalla local, truyền `--local-valhalla http://127.0.0.1:18014`. Endpoint production chỉ được truyền bằng `--production-valhalla` khi có origin đọc an toàn được phép. Google không chạy mặc định: cần đồng thời có `GOOGLE_MAPS_API_KEY`, `GOOGLE_ROUTES_AUDIT_APPROVED=YES`, và cờ `--google`; không lưu raw response/polyline.

Mỗi dòng `test_routes.csv` là một cặp A/B; benchmark luôn tạo hai lượt có hướng AB và BA. Public backend chỉ cho truy vấn shop→điểm nên BA được ghi trung thực là `NOT_QUERYABLE_PUBLIC_API`.

Lưu ý: `map.geojson` không giữ tag `bridge`/`oneway`; generator chỉ tạo ứng viên cho hai nhóm này bằng tên đường/link class và ghi nguồn phân loại trong từng dòng. Phải xác minh tag trước khi kết luận theo nhóm.
