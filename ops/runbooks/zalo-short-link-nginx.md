# Link ngắn quán cho Zalo: nginx và biến môi trường (chỉ khi Owner ra lệnh)

Link dạng `https://11local.vn/zl/<ten-quan>` chuyển sang Mini App. Backend phục vụ đường `/zl/`; nginx của `11local.vn` phải đưa đường này vào backend. Không chép đè file site đang chạy; chỉ thêm một snippet và một dòng `include`, giống mục "Áp dụng unit và giới hạn upload nginx" trong `ubuntu-vinahost-staging.md`.

## 1. Biến môi trường backend

ID Mini App lấy ở trang quản lý Mini App của Zalo; không ghi vào repo. Chưa đặt biến thì mọi link `/zl/...` trả trang 404 lịch sự.

```bash
grep -q '^ZALO_MINIAPP_ID=' /etc/11ship/staging.env || echo 'ZALO_MINIAPP_ID=<dán ID Mini App>' >> /etc/11ship/staging.env
systemctl restart 11ship-staging
```

Link theo dõi gửi cho khách (`/t/...`) và link Zalo của quán lấy tên miền gốc từ `APP_URL`. Phải đặt `APP_URL=https://11local.vn`; thiếu biến này, máy chủ không đoán tên miền và app ghép sai địa chỉ.

```bash
grep -q '^APP_URL=' /etc/11ship/staging.env || echo 'APP_URL=https://11local.vn' >> /etc/11ship/staging.env
systemctl restart 11ship-staging
```

## 2. Snippet nginx

```bash
STAMP=$(date +%Y%m%d-%H%M%S)
SITE="$(readlink -f /etc/nginx/sites-enabled/<tên-file-site-11local.vn>)"
cp -a "$SITE" "/root/11ship-site.conf.$STAMP"
cat > /etc/nginx/snippets/11ship-zalo-short-link.conf <<'CONF'
location ~* ^/zl/[a-z0-9-]{1,60}/?$ {
    limit_req zone=ship11_tracking burst=20 nodelay;
    proxy_pass http://127.0.0.1:3000;
    proxy_set_header Host $host;
    proxy_set_header X-Forwarded-For $remote_addr;
    proxy_set_header X-Forwarded-Proto $scheme;
}
CONF
```

Thêm đúng một dòng vào khối `server` có `listen 443` và `server_name` chứa `11local.vn`:

```nginx
    include /etc/nginx/snippets/11ship-zalo-short-link.conf;
```

Nếu site chưa có `limit_req_zone ... zone=ship11_tracking`, bỏ dòng `limit_req` trong snippet (backend vẫn có giới hạn riêng theo IP).

```bash
nginx -t && systemctl reload nginx
curl -sI https://11local.vn/zl/khong-co-quan | head -n 1
```

Dòng cuối phải trả `404` (trang lịch sự). Với link thật của một quán: `curl -sI https://11local.vn/zl/<slug> | grep -i '^location'` phải ra `https://zalo.me/s/<ID>/?shop=<shop_id>`.

## 3. Hoàn tác

```bash
cp -a "/root/11ship-site.conf.$STAMP" "$SITE" && rm -f /etc/nginx/snippets/11ship-zalo-short-link.conf && nginx -t && systemctl reload nginx
```
