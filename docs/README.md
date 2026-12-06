# Mục lục tài liệu 11Ship

## Hiện hành

- [Trạng thái phát hành](STATUS.md) ghi phiên bản của hai app, tình hình trên từng cửa hàng và bản deploy VPS gần nhất.
- [Quy trình dự án](process/) tập hợp quy tắc triển khai, review và các quyết định của Owner.
- [Quy định cho agent](ai-governance/) nêu quyền hạn, cách đồng bộ Git và thủ tục bàn giao.
- [Production profile M01](current/M01-production-profile-20261014.md) mô tả môi trường VPS vận hành, cơ sở dữ liệu và luồng OTP thật.
- [Quy ước phiên bản](process/release-versioning-20261019.md) hướng dẫn đối chiếu phiên bản phát hành với SHA và gói cài đặt.
- [Runbook deploy VPS](../ops/runbooks/github-vps-deploy.md) hướng dẫn triển khai và kiểm tra cập nhật APK.
- [Runbook sao lưu và khôi phục](../ops/runbooks/m12-backup-restore-20261023.md) hướng dẫn thao tác với bản sao lưu của hệ thống.
- [Brand Guideline](current/11-brand-guideline-v1.0.md) quy định cách dùng bộ nhận diện 11Ship và 11Food.
- [Bản đồ module backend](architecture/modules.md) liệt kê các module theo vùng và chỉ ra quan hệ phụ thuộc giữa chúng.
- [Quy ước API backend](architecture/api-conventions.md) mô tả xác thực, phân quyền, phản hồi lỗi và cách xử lý yêu cầu gửi lại.
- [Database và cấu hình backend](architecture/database-and-config.md) trình bày thứ tự chạy migration và cách updater áp dụng migration trên VPS.

## Tham chiếu

- [Đặc tả theo module](current/) tập hợp các yêu cầu nghiệp vụ và thiết kế theo mã module.
- Các quyết định kiến trúc (ADR) ghi cơ sở thiết kế [backend](current/ADR-001-backend-foundation.md), [xác thực](current/ADR-002-auth-security-foundation.md), [giao dịch](current/ADR-003-transactional-core.md) và [ví tài xế](current/ADR-004-driver-wallet-consistency.md).
- [Bằng chứng kiểm tra](evidence/) lưu kết quả đối chiếu theo từng đợt.
- [Tài liệu UI](ui/) mô tả hệ thống giao diện và các màn hình theo module.
- [Tài liệu thiết kế](design/) tập hợp các phương án thiết kế để tra cứu khi triển khai.

## Lịch sử

- Cấu hình Render không còn dùng. Xem [runbook Render](../ops/runbooks/render-supabase-staging.md) để tham khảo lịch sử.
- [Kho lưu trữ](archive/) giữ bộ ảnh chụp màn hình dùng để review bảng điều hành ngày 29/11/2026.
