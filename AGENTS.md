> **OWNER APPROVED — AI Governance v2.0 (2026-11-01, Owner approved Q1): MANDATORY FIRST READ FOR EVERY TASK AND RESUMED SESSION.** Read [agent governance, permissions, and non-blocking local/GitHub synchronization](docs/ai-governance/README.md), [Codex-specific contract](docs/ai-governance/CODEX-EXECUTION.md) when assigned to Codex, and [start/end execution checklist](docs/ai-governance/AGENT-EXECUTION-CHECKLIST.md) BEFORE touching code. Claude local is primary; Codex currently executes via GitHub/Cloud as backup. One active agent per PR. Both must preflight before work and postflight at end, report state on GitHub, and escalate scope/business ambiguity to Claude Lead (who takes it to Owner), never self-decide. An unsynced local does NOT universally block independent work; preserve it without destructive Git operations. **Owner explicitly approves merge, production deployment, APK publication and issue closure. Older standing small-PR merge authorization and conflicting Cloud-only language below are superseded.** Documentation does not itself install an automated Windows guard.

# 11Ship — hướng dẫn agent

## Vai trò và luồng hiện hành

- **Owner:** chốt mục tiêu, nghiệp vụ/UI, phạm vi và nghiệm thu; duyệt riêng merge, deploy, migration remote, APK và đóng issue.
- **Claude Lead:** lập kế hoạch, tiêu chí nghiệm thu, giao việc, gom finding và báo kết quả; không sửa code sản phẩm thay người triển khai. Mơ hồ nghiệp vụ/phạm vi phải đưa lên Lead/Owner.
- **Claude Code:** triển khai chính, tự xem diff, kiểm phần ảnh hưởng, commit/push và cập nhật PR body; đọc thêm [CLAUDE.md](CLAUDE.md).
- **Codex:** review độc lập backend/DB/migration/bảo mật/tiền sau CI; cũng được triển khai khi **Owner giao rõ**, với cùng giới hạn và không tự review/nghiệm thu việc mình làm. Dòng mở đầu giữ nguyên để tương thích, không giới hạn Codex chỉ chạy Cloud.

Luồng: **Lead lập kế hoạch → Claude Code triển khai + tự kiểm → CI đầy đủ các checks áp dụng trên head hiện tại → Codex review khi thuộc phạm vi trên → Owner nói `merge N` → Lead merge đúng PR.** UI-only và docs-only không cần Codex review. Nếu Owner giao Codex triển khai thì thay người triển khai, giữ nguyên các gate áp dụng. Theo [quy tắc triển khai/review 07/11, cập nhật 03/12](docs/process/delivery-review-rules-20261107.md); gom fix, review delta, LOW không chặn merge.

## Quy tắc cứng

Không viết comment trong code (//, /* */, #, JSDoc, KDoc, dartdoc, HTML/XML comment, comment SQL mới). Chỉ giữ comment có chức năng bắt buộc: eslint-disable/enable, @ts-expect-error/@ts-ignore, /// <reference>, prettier-ignore, istanbul/c8 ignore, shebang, ignore/ignore_for_file của Dart, //noinspection, license bắt buộc, chỉ thị SQL của công cụ migration. Cần giải thích thì đặt tên rõ hoặc ghi vào docs/.

- Không merge/deploy/publish APK/đóng issue khi chưa có lệnh Owner cho hành động đó; không suy quyền deploy hay migration từ quyền merge. Không đụng production/giao dịch thật ngoài runbook được ủy quyền.
- Một người triển khai mỗi task/branch/PR; chuyển giao phải checkpoint, xác minh SHA và người cũ dừng. Không tự nghiệm thu.
- Không nới test/guard để PASS; chưa chạy ghi `NOT TESTED`/`BLOCKED`. Dùng lại bằng chứng hợp lệ, chỉ kiểm thêm khi có thay đổi/lỗi/rủi ro cụ thể; docs thuần không chạy test sản phẩm.
- Trước/sau việc: đọc quy định, fetch, kiểm status/main/PR/head/local/remote. Giữ local bẩn, tách worktree cho việc độc lập; không reset/clean/force-push/ghi đè. Theo [checklist](docs/ai-governance/AGENT-EXECUTION-CHECKLIST.md), ghi pre/postflight, head từ `git rev-parse HEAD`, tests, blocker và SHA remote đã xác minh vào `11ship-agent-report:v1` trong PR body; comment tiến độ ngắn.
- Xong việc phải dọn local: xóa worktree, bản clone, file diff/log/review/zip tạm do chính task tạo, gồm cả file ngoài repo trên ổ D; ghi kết quả dọn trong báo cáo. Thứ không do task tạo, bản còn thay đổi chưa commit/push và dữ liệu của Owner: chỉ liệt kê, không xóa khi Owner chưa duyệt.
- Không sửa tay `docs/PROGRESS.md`, không ghi secret/log nhạy cảm, không đặt marker bỏ CI trong title/body/commit. Graphify chỉ hỗ trợ dò code, không phải nguồn chuẩn; không commit `graphify-out/`.

## Lệnh chính và tài liệu

Tra [trạng thái phát hành](docs/STATUS.md) để đối chiếu phiên bản ứng dụng, cửa hàng và VPS.

Chạy từ gốc: `npm ci`; `npm run dev`; `npm run build`; web: `npm run build:admin-web`, `npm run build:early-web`, `npm run build:food-web`, `npm run build:ship-web`, `npm run build:ui-foundation`. Kiểm theo phạm vi: `npm run lint`, `npm run typecheck`, `npm run test:unit`; integration: `npm run test:integration` **chỉ DB test được guard cho phép**. Docs/governance: `node --test tests/ai-governance/*.test.mjs`; PR report: `node scripts/ai-governance/check-pr-report.mjs` với `GITHUB_EVENT_PATH` là event JSON. Xem [README](README.md) cho local/env; mobile theo [mobile README](mobile/README.md).

Thực thi sync guard trong worktree thật: `node scripts/ai-governance/sync-guard.mjs --phase preflight --repo .` và `--phase postflight --repo .`. Local lệch không chặn việc độc lập; không xác minh được phải ghi rõ.

- [Bản đồ module backend](docs/architecture/modules.md), [quy ước API](docs/architecture/api-conventions.md), [database và cấu hình](docs/architecture/database-and-config.md).
- [Governance và quyền hạn](docs/ai-governance/README.md), [Codex contract](docs/ai-governance/CODEX-EXECUTION.md), [lịch sử quyết định Owner](docs/process/decisions.md).
- [Runbooks vận hành](ops/runbooks), [deploy VPS/APK](ops/runbooks/github-vps-deploy.md), [quy ước phiên bản](docs/process/release-versioning-20261019.md).
- [Production profile](docs/current/M01-production-profile-20261014.md): VPS là vận hành thật; giữ DB/dữ liệu, OTP thật qua SMS Gateway, không fixture/fallback. Áp dụng định danh/ký/version hiện hành trong [mobile README](mobile/README.md).
