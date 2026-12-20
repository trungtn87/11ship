# Website giới thiệu 11 / 11Food / 11Ship

Website tĩnh độc lập. Dùng Node 20+ để build và Nginx để phục vụ trên VPS.

## Build và xem thử

- `node build.mjs` hoặc `node build.mjs --production` tạo bản production trong `dist/` và chạy kiểm tra SEO. Bản production yêu cầu `https://11local.vn`.
- `chay-thu.cmd` hoặc `node build.mjs --preview` rồi `node serve.mjs` mở bản xem thử ở `http://localhost:4173`. Bản preview chặn crawl, có `noindex,nofollow` và không có sitemap.
- `node check-seo.mjs` kiểm tra lại bản production trong `dist/`. Có thể truyền đường dẫn tới thư mục `dist` đã giải nén.

Các trang chính gồm `/`, `/food/`, `/ship/`, `/ho-tro/`, `/dieu-khoan/`, `/chinh-sach-quyen-rieng-tu/`, `/xoa-tai-khoan/` và các trang chính sách `/quy-che-hoat-dong/`, `/giai-quyet-khieu-nai/`, `/chinh-sach-gia/`, `/thanh-toan-hoan-tien/`, `/dieu-kien-han-che-dich-vu/`, `/giao-hang-cham-dut-dich-vu/`, `/uu-tien-hien-thi/`. Đường dẫn `/dieu-khoan-su-dung/` vẫn phục vụ trực tiếp, giữ `noindex,nofollow` như trên VPS và nằm ngoài sitemap.

## Cấu hình nội dung

| Khóa trong `site.config.json` | Ý nghĩa |
|---|---|
| `siteUrl` | Origin dùng cho canonical, sitemap và ảnh chia sẻ |
| `publish` | Chế độ mặc định. `LANDING_PUBLISH=0` hoặc `--preview` chọn bản riêng tư. `--production` chọn bản production |
| `playFoodUrl`, `playShipUrl`, `appStoreFoodUrl`, `appStoreShipUrl` | Link cửa hàng đã xác minh. Để trống nếu chưa xác minh được |
| `contactEmail`, `contactPhone` | Kênh liên hệ hiện trên trang Hỗ trợ |
| `companyName`, `companyAddress`, `legalRepresentative`, `taxCode`, `businessLicenseNo`, `issuedDate`, `issuedPlace` | Thông tin chủ quản hiện ở footer mọi trang. Hotline và email dùng `contactPhone`, `contactEmail` |
| `moitCertificateEnabled`, `moitCertificateUrl` | Biểu tượng "Đã thông báo Bộ Công Thương" ở footer. Mặc định tắt |
| `privacyHtml`, `termsHtml` | Nội dung pháp lý HTML đã duyệt, nếu có bản thay thế |

Chỉnh trang trong `src/pages.mjs`, hình ảnh trong `src/img/`, giao diện trong `src/site.css`. Các logo, font và màu chuẩn nằm trong `assets/`.

Nội dung 7 trang chính sách nằm trong `src/policies.mjs`, soạn theo `terms-20261216-v4` và `privacy-20261216-v4` của 11Ship. Chỗ chưa chốt ghi `[Đang cập nhật]`. Trang ưu tiên hiển thị mô tả cách 11Food sắp xếp quán và món, cần sửa khi app đổi cách sắp xếp.

## Bật biểu tượng Bộ Công Thương

1. Tải ảnh biểu tượng chính thức từ tài khoản tại online.gov.vn và lưu thành `src/img/moit-da-thong-bao.png`.
2. Trong `site.config.json`, đặt `moitCertificateUrl` là link hồ sơ trên online.gov.vn (bắt đầu bằng `https://`) và `moitCertificateEnabled` là `true`.
3. Chạy `node build.mjs --production`. Build báo lỗi nếu thiếu ảnh hoặc link.

## Đóng gói

Chạy từ thư mục dự án với Python 3.9+ và Node 20+:

```powershell
python package-release.py
Get-FileHash -Algorithm SHA256 D:/11Landing.zip
```

Lệnh build lại production, đóng gói đúng một thư mục `dist/` ở gốc ZIP, giải nén thử, đối chiếu từng tệp và kiểm tra lại SEO trước khi thay ZIP tại `D:\11Landing.zip`.

## Triển khai VPS sau khi Owner phê duyệt

Gói chứa Điều khoản sử dụng `terms-20261114-v3` và Chính sách quyền riêng tư `privacy-20261114-v3` theo bản được Owner phê duyệt trong [PR #340](https://github.com/trungtn87/11ship/pull/340). Lần kiểm tra ngày 03/12/2026 thấy `/dieu-khoan/` và `/chinh-sach-quyen-rieng-tu/` trên VPS còn phục vụ bản cũ. Bước 4 đối chiếu HTML trả về ở cả bốn URL pháp lý với gói để xác nhận Nginx đang phục vụ đúng bản vừa triển khai.

1. Dùng `sudo nginx -T` xác nhận server block HTTPS của `11local.vn`, document root thực tế và các location `/t/`, `/track/`, `/v1/public/tracking/`. Ghi lại kết quả kiểm tra bằng một liên kết tracking hợp lệ để đối chiếu sau triển khai. Giữ liên kết riêng tư.
2. Nếu thiếu quy tắc chặn release, sao lưu cấu hình Nginx ra ngoài web root rồi chèn hai location `/releases` từ `nginx/11-landing.conf.example` vào server block HTTPS đang chạy. Giữ cấu hình TLS và tracking hiện có. Chạy `sudo nginx -t && sudo systemctl reload nginx` sau khi sửa. Nếu reload hoặc kiểm tra tuyến lỗi, khôi phục file cấu hình đã sao lưu, chạy `nginx -t` rồi reload lại.
3. Upload gói sau khi được phép. Thay `SSH_USER@VPS_HOST` bằng tài khoản/máy chủ đã được cấp quyền.

```powershell
scp D:/11Landing.zip SSH_USER@VPS_HOST:~/11Landing.zip
ssh SSH_USER@VPS_HOST
```

4. Trên VPS, sau khi kiểm tra `/var/www/11-landing` là document root độc lập, dùng quy trình dưới đây. Thư mục dự phòng dạng `/var/www/.11-landing-*` phải nằm ngoài tất cả web root đang phục vụ. Thay `SHA256_TU_BAN_GIAO` bằng checksum gói tương ứng. Quy trình di chuyển nguyên thư mục cũ sang vùng dự phòng, gồm cả các release và backup trong thư mục đó.

```bash
sudo bash -s -- "$HOME/11Landing.zip" 'SHA256_TU_BAN_GIAO' <<'DEPLOY'
set -Eeuo pipefail
archive=$1
digest=$2
root=/var/www/11-landing
test -d "$root"
test ! -L "$root"
if mountpoint -q "$root"; then
    echo 'Document root is a mount point; stop.' >&2
    exit 1
fi
printf '%s  %s\n' "$digest" "$archive" | sha256sum --check
nginx -t

stage=$(mktemp -d /var/www/.11-landing-XXXXXX)
unzip -q "$archive" -d "$stage"
test -f "$stage/dist/index.html"
test -f "$stage/dist/robots.txt"
test -f "$stage/dist/sitemap.xml"
test ! -e "$stage/dist/releases"
chmod -R a+rX "$stage/dist"

mv -T "$root" "$stage/previous"
rollback_on_error() {
    if [ -e "$root" ]; then mv -T "$root" "$stage/failed"; fi
    mv -T "$stage/previous" "$root"
    echo "Restored previous web root. Staged files: $stage" >&2
}
trap rollback_on_error ERR
mv -T "$stage/dist" "$root"

base=https://11local.vn
for path in / /food/ /ship/ /ho-tro/ /dieu-khoan/ /chinh-sach-quyen-rieng-tu/ /xoa-tai-khoan/ /quy-che-hoat-dong/ /giai-quyet-khieu-nai/ /chinh-sach-gia/ /thanh-toan-hoan-tien/ /dieu-kien-han-che-dich-vu/ /giao-hang-cham-dut-dich-vu/ /uu-tien-hien-thi/ /dieu-khoan-su-dung/; do
    status=$(curl -sS --max-time 15 -D "$stage/headers" -o "$stage/check" -w '%{http_code}' "$base$path")
    test "$status" = 200
    cmp "$stage/check" "$root${path}index.html"
    if [ "$path" != /dieu-khoan-su-dung/ ] &&
        grep -Eiq '^x-robots-tag:.*(noindex|nofollow|none)' "$stage/headers"; then
        echo "Unexpected robots header on $path" >&2
        false
    fi
done
for path in /robots.txt /sitemap.xml /site.css /fonts/PlusJakartaSans-wght.woff2 /img/og-11.jpg; do
    curl -fsS --max-time 15 "$base$path" -o "$stage/check"
    cmp "$stage/check" "$root$path"
done
for path in /releases /releases/ /releases/old/site.css; do
    status=$(curl -sS --max-time 15 -o /dev/null -w '%{http_code}' "$base$path")
    test "$status" = 404
done
trap - ERR
printf 'Backup for rollback: %s/previous\n' "$stage"
DEPLOY
```

5. Kiểm tra tracking bằng cùng liên kết ở bước 1 và xác nhận chuyển từ HTTP sang HTTPS. Kiểm tra trực tiếp HTML và sitemap trong Google Search Console khi có quyền truy cập.
6. Nếu cần rollback sau bước 5, dùng đúng đường dẫn dự phòng in từ bước 4. Khôi phục web root trong một lần bảo trì, giữ bản đã triển khai để đối chiếu, rồi chạy lại kiểm tra HTTP và tracking.

```bash
sudo bash -s -- /var/www/.11-landing-XXXXXX <<'ROLLBACK'
set -eu
stage=$1
root=/var/www/11-landing
test -d "$stage/previous"
test ! -e "$stage/rolled-back"
mv -T "$root" "$stage/rolled-back"
mv -T "$stage/previous" "$root" || { mv -T "$stage/rolled-back" "$root"; exit 1; }
nginx -t
ROLLBACK
```

Về lâu dài, lưu các bản release và backup ngoài web root. `robots.txt` điều khiển crawl; Nginx chịu trách nhiệm chặn truy cập release cũ.
