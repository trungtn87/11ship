# Website giới thiệu 11 / 11Food / 11Ship

Website tĩnh của `11local.vn`. Dùng Node (bản trong `.node-version` của repo) để build và Nginx để phục vụ trên VPS.

## Build và xem thử

Từ thư mục gốc repo: `npm run landing:build` tạo bản production, `npm run landing:test` (cần `npm run build` trước) kiểm phiên bản và nội dung pháp lý khớp backend. CI chạy cả hai. Các lệnh bên dưới chạy trong `apps/landing`.

- `node build.mjs` hoặc `node build.mjs --production` tạo bản production trong `dist/` và chạy kiểm tra SEO. Bản production yêu cầu `https://11local.vn`.
- `node build.mjs --preview` rồi `node serve.mjs` mở bản xem thử ở `http://localhost:4173`. Bản preview chặn crawl, có `noindex,nofollow` và không có sitemap.
- `node check-seo.mjs` kiểm tra lại bản production trong `dist/`. Có thể truyền đường dẫn tới thư mục `dist` đã giải nén.

Các trang chính gồm `/`, `/food/`, `/ship/`, `/ho-tro/`, `/dieu-khoan/`, `/chinh-sach-quyen-rieng-tu/`, `/xoa-tai-khoan/` và các trang chính sách `/quy-che-hoat-dong/`, `/giai-quyet-khieu-nai/`, `/chinh-sach-gia/`, `/thanh-toan-hoan-tien/`, `/dieu-kien-han-che-dich-vu/`, `/giao-hang-cham-dut-dich-vu/`, `/uu-tien-hien-thi/`. Đường dẫn `/dieu-khoan-su-dung/` vẫn phục vụ trực tiếp, giữ `noindex,nofollow` như trên VPS và nằm ngoài sitemap.

## Cấu hình nội dung

| Khóa trong `site.config.json` | Ý nghĩa |
|---|---|
| `siteUrl` | Origin dùng cho canonical, sitemap và ảnh chia sẻ |
| `publish` | Chế độ mặc định. `LANDING_PUBLISH=0` hoặc `--preview` chọn bản riêng tư. `--production` chọn bản production |
| `playFoodUrl`, `playShipUrl`, `appStoreFoodUrl`, `appStoreShipUrl` | Link cửa hàng đã xác minh. Để trống thì nút hiện "Sắp ra mắt". Hiện để trống cả bốn cho tới khi Google Play duyệt (Owner 21/12/2026) |
| `contactEmail`, `contactPhone` | Kênh liên hệ hiện trên trang Hỗ trợ |
| `companyName`, `companyAddress`, `legalRepresentative`, `taxCode`, `businessLicenseNo`, `issuedDate`, `issuedPlace` | Thông tin chủ quản hiện ở footer mọi trang. Hotline và email dùng `contactPhone`, `contactEmail` |
| `contentManager` | Người chịu trách nhiệm quản lý nội dung, hiện ở footer và trang Quy chế hoạt động |
| `moitCertificateEnabled`, `moitCertificateUrl` | Biểu tượng "Đã thông báo Bộ Công Thương" ở footer. Mặc định tắt |

Chỉnh trang trong `src/pages.mjs`, hình ảnh trong `src/img/`, giao diện trong `src/site.css`. Các logo, font và màu chuẩn nằm trong `assets/`.

Nội dung 7 trang chính sách nằm trong `src/policies.mjs`, soạn theo `terms-20261216-v4` và `privacy-20261216-v4` của 11Ship. Các trang này không tự đổi theo Điều khoản, cần sửa tay khi Điều khoản đổi. Chỗ chưa chốt ghi `[Đang cập nhật]`, build in cảnh báo liệt kê các chỗ đó. Dòng "Cập nhật ngày" trên các trang chính sách lấy `updatedAt` của `terms-content.json`. Trang ưu tiên hiển thị mô tả cách 11Food sắp xếp quán và món, cần sửa khi app đổi cách sắp xếp.

## Điền mã số thuế, ngày cấp, nơi cấp

Trong `site.config.json`, thay `[Đang cập nhật]` ở `taxCode`, `issuedDate`, `issuedPlace` (và `businessLicenseNo`, `legalRepresentative`, `contentManager` nếu đã có) bằng thông tin đúng trên giấy đăng ký. Để chuỗi rỗng thì dòng đó bị ẩn ở footer. Sau đó chạy `npm run landing:build`.

## Đổi Điều khoản hoặc Quyền riêng tư

Chỉ có một nguồn, dùng chung cho backend và landing:

- `apps/backend/src/platform/legal/terms-content.json`
- `apps/backend/src/platform/legal/privacy-content.json`

Mỗi file có `version`, `updatedAt` và `sections` (mỗi mục có `id`, `title`, `paragraphs`). Không chép nội dung sang `apps/landing`.

1. Sửa file JSON. Đổi nội dung đã công bố thì đổi `version` và `updatedAt`.
2. Đổi `version` kéo theo việc đồng bộ app, web và cấu hình server. `tests/deploy/consent-sync.test.mjs` liệt kê các chỗ phải khớp; chạy `node scripts/legal/official-legal.mjs --write` để sinh lại bản cho web app.
3. Chạy `npm run build`, `npm run landing:build`, `npm run landing:test`, `npm run deploy:test`.

## Bật biểu tượng Bộ Công Thương

1. Tải ảnh biểu tượng chính thức từ tài khoản tại online.gov.vn và lưu thành `src/img/moit-da-thong-bao.png`.
2. Trong `site.config.json`, đặt `moitCertificateUrl` là link hồ sơ dạng `https://online.gov.vn/...` và `moitCertificateEnabled` là `true`.
3. Chạy `npm run landing:build`. Build báo lỗi nếu thiếu ảnh hoặc link không phải HTTPS trên host `online.gov.vn`.

## Đóng gói

Chạy trong `apps/landing` với Python 3.9+ và Node 20+:

```powershell
python package-release.py
Get-FileHash -Algorithm SHA256 11Landing.zip
```

Lệnh build lại production, đóng gói đúng một thư mục `dist/` ở gốc ZIP, giải nén thử, đối chiếu từng tệp và kiểm tra lại SEO trước khi thay ZIP tại `apps/landing/11Landing.zip`.

## Triển khai VPS sau khi Owner phê duyệt

Gói build từ nguồn pháp lý của repo (hiện là `terms-20261216-v4` và `privacy-20261216-v4`). Lần kiểm tra ngày 03/12/2026 thấy `/dieu-khoan/` và `/chinh-sach-quyen-rieng-tu/` trên VPS còn phục vụ bản cũ. Bước 4 đối chiếu HTML trả về ở cả bốn URL pháp lý với gói để xác nhận Nginx đang phục vụ đúng bản vừa triển khai.

1. Dùng `sudo nginx -T` xác nhận server block HTTPS của `11local.vn`, document root thực tế và các location `/t/`, `/track/`, `/v1/public/tracking/`. Ghi lại kết quả kiểm tra bằng một liên kết tracking hợp lệ để đối chiếu sau triển khai. Giữ liên kết riêng tư.
2. Nếu thiếu quy tắc chặn release, sao lưu cấu hình Nginx ra ngoài web root rồi chèn hai location `/releases` từ `nginx/11-landing.conf.example` vào server block HTTPS đang chạy. Giữ cấu hình TLS và tracking hiện có. Chạy `sudo nginx -t && sudo systemctl reload nginx` sau khi sửa. Nếu reload hoặc kiểm tra tuyến lỗi, khôi phục file cấu hình đã sao lưu, chạy `nginx -t` rồi reload lại.
3. Upload gói sau khi được phép. Thay `SSH_USER@VPS_HOST` bằng tài khoản/máy chủ đã được cấp quyền.

```powershell
scp 11Landing.zip SSH_USER@VPS_HOST:~/11Landing.zip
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
