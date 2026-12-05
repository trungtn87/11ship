# Sổ quyết định Owner

Chuyển từ `AGENTS.md` tại main SHA [`bc9da001b151e56fdce07bcae9bb1a4678312e48`](https://github.com/trungtn87/11ship/blob/bc9da001b151e56fdce07bcae9bb1a4678312e48/AGENTS.md). Bảng chỉ dẫn hiệu lực; bản nguyên văn bên dưới giữ toàn bộ nội dung cũ để đối chiếu. Quy trình hiện hành: [AGENTS.md](../../AGENTS.md) và [quy tắc triển khai/review](delivery-review-rules-20261107.md). Lịch sử không cấp quyền merge, deploy hay phát hành.

| Ngày | Quyết định tóm tắt | Hiệu lực / thay thế | Nguồn nguyên văn và tài liệu liên quan |
|---|---|---|---|
| 2026-10-12 | “Nhanh, đủ, đúng”: ưu tiên bản chạy và lỗi quan sát được; báo cáo ngắn, dùng lại bằng chứng, không mở rộng phạm vi; test sâu phải có rủi ro cụ thể về tiền/dữ liệu/bảo mật/hành vi. | Còn hiệu lực về tính tương xứng; vai trò điều phối theo Governance v2.0 và quy tắc 07/11, cập nhật 03/12. | [Nguyên văn](#decision-proportionate) |
| 2026-10-12 | APK Food/Ship cập nhật cài đè, giữ dữ liệu, khóa ký bền vững, applicationId ổn định, versionCode tăng; thiếu secret thì dừng phân phối, không ký tạm; cập nhật thủ công đủ; sửa workflow ký tạm trước khi phân phối tiếp. | Nguyên tắc còn hiệu lực; applicationId chính thức được thay theo quyết định 13/11 trong mobile README, không áp lại ID `.test` cũ. | [Nguyên văn](#decision-android), [mobile README](../../mobile/README.md#release-identity-and-version-single-source) |
| 2026-10-12 | M01 chia theo luồng, dùng lại code/thiết kế; UI không lặp nghiệp vụ; kiểm phần vừa làm, dependency/CI trước tích hợp; review module một lần sau khi nối xong, sau fix chỉ kiểm delta; Owner đóng module. | Giữ bản đồ công việc/nghiệp vụ; quy tắc review PR hiện hành theo 07/11, cập nhật 03/12, thay yêu cầu quy trình mâu thuẫn. | [Nguyên văn](#decision-m01), [workstreams](../current/M01-workstreams-20261012.md) |
| 2026-10-14 | Giao kết quả chạy thật cho mọi module; AI chịu điều phối/kỹ thuật, Owner quyết nghiệp vụ, merge/deploy/APK/đóng issue, chi phí, bảo mật và rủi ro dữ liệu; tránh audit/test lặp, không suy quyền migration từ merge. | Nguyên tắc đầu ra và quyền Owner còn hiệu lực; mô hình ChatGPT cũ được thay bằng Claude Lead ở Governance v2.0, luồng review theo 07/11, cập nhật 03/12. | [Nguyên văn](#decision-results), [quy trình lịch sử](11ship-delivery-workflow.md) |
| 2026-10-14 | VPS là production trên cùng `ship11_staging`, không đổi/chuyển DB; OTP SMS thật qua một Gateway, device proof thật; Food/Ship là app điện thoại, Admin là web; không nới guard. | Còn hiệu lực, thay mọi chỉ đạo VPS test/fixture/OTP giả trước đó. | [Nguyên văn](#decision-vps), [production profile](../current/M01-production-profile-20261014.md), [runbook](../../ops/runbooks/vps-production-update-20261014.md) |
| 2026-10-19 | Một phiên bản nguồn bất biến cho mỗi merged main SHA; artifact cùng phiên bản từ cùng SHA; đối chiếu phiên bản thật, giữ ký/ID/versionCode; áp dụng ngay cả M13.07/08; tài liệu không chứng minh tự động hóa/deploy. | Còn hiệu lực về truy xuất SHA; mobile README quy định nguồn version từng app và tăng độc lập, không ép đồng bộ bản chưa build. | [Nguyên văn](#decision-version), [quy ước release](release-versioning-20261019.md), [mobile](../../mobile/README.md#release-identity-and-version-single-source) |
| 2026-10-27 | Một người triển khai mỗi task/branch/PR; chuyển giao phải checkpoint, xác minh SHA và người cũ dừng; pre/postflight đọc quy định, kiểm main/PR/local/remote, bảo toàn local bẩn; handoff rõ phần xong/thiếu/test/blocker. | Còn hiệu lực; vai trò Lead và Codex theo Governance v2.0/quy tắc review hiện hành. | [Nguyên văn](#decision-handoff), [governance](../ai-governance/README.md) |
| 2026-10-27 | Lead chỉ merge đúng PR khi Owner duyệt rõ và checks/review đạt; bỏ mọi ủy quyền auto-merge cũ; deploy, migration remote, APK, đóng issue cần quyền riêng. | Còn hiệu lực; lệnh hiện hành `merge N` theo quy tắc 07/11, cập nhật 03/12. | [Nguyên văn](#decision-approval), [quy tắc hiện hành](delivery-review-rules-20261107.md) |
| 2026-10-27 | Mỗi deploy kiểm app cần release; chỉ publish APK Food/Ship đã được phép qua SYSTEM/M13; xác minh phiên bản cũ/mới, checksum; báo backend/APK/device riêng; artifact không phải bản publish; giữ APK tương thích, không nâng minimum để ép banner; dùng lại #193/workflow. | Còn hiệu lực; không tự cấp quyền phát hành và không khẳng định tự động hóa đã có. | [Nguyên văn](#decision-apk), [runbook](../../ops/runbooks/github-vps-deploy.md#apk-và-thông-báo-cập-nhật--owner-bổ-sung-27102026) |
| 2026-11-01 (kế thừa 27/10) | Governance v2.0 được Owner duyệt Q1: đọc bắt buộc, một agent/PR, pre/postflight, báo GitHub, chuyển mơ hồ nghiệp vụ lên Lead/Owner; local lệch không chặn mọi việc độc lập; không reset/clean phá dữ liệu. | Còn hiệu lực; vai trò Cloud-only cũ bị thay, Codex triển khai khi Owner giao rõ. Dòng mở đầu AGENTS giữ nguyên cho tương thích. | [Nguyên văn](#decision-governance), [Governance v2.0](../ai-governance/README.md) |
| 2026-11-07; cập nhật 2026-12-03 | Owner chốt phạm vi → Lead lập kế hoạch → Claude Code triển khai/tự kiểm → CI đầy đủ áp dụng → Codex review backend/DB/migration/bảo mật/tiền; UI-only không cần; gom fix, review delta, LOW không chặn; SHA từ Git; Owner `merge N`, deploy/APK duyệt riêng. | Quy trình hiện hành; docs-only không cần Codex review; Codex có thể triển khai khi Owner giao rõ (phạm vi PR tài liệu này). | [Đoạn nguyên văn trong AGENTS cũ](#decision-review), [nguồn quy tắc](delivery-review-rules-20261107.md) |

## Bản nguyên văn từ AGENTS trước chuẩn hóa

Các đoạn sau là lịch sử trích nguyên văn, không phải chỉ đạo mới. Link tương đối đã đổi gốc sang vị trí file này; nội dung quyết định được giữ nguyên. Khi mâu thuẫn, dùng cột hiệu lực và nguồn hiện hành ở trên.

<a id="decision-governance"></a>

> **OWNER APPROVED — AI Governance v2.0 (2026-11-01, Owner approved Q1): MANDATORY FIRST READ FOR EVERY TASK AND RESUMED SESSION.** Read [agent governance, permissions, and non-blocking local/GitHub synchronization](../ai-governance/README.md), [Codex-specific contract](../ai-governance/CODEX-EXECUTION.md) when assigned to Codex, and [start/end execution checklist](../ai-governance/AGENT-EXECUTION-CHECKLIST.md) BEFORE touching code. Claude local is primary; Codex currently executes via GitHub/Cloud as backup. One active agent per PR. Both must preflight before work and postflight at end, report state on GitHub, and escalate scope/business ambiguity to Claude Lead (who takes it to Owner), never self-decide. An unsynced local does NOT universally block independent work; preserve it without destructive Git operations. **Owner explicitly approves merge, production deployment, APK publication and issue closure. Older standing small-PR merge authorization and conflicting Cloud-only language below are superseded.** Documentation does not itself install an automated Windows guard.

<a id="decision-handoff"></a>

## Single-agent handoff — updated Owner decision 2026-10-27

- One active lead agent per task/branch/PR: Claude local first, Codex backup. Transferring the same PR requires safe checkpoint, verified current SHA and old executor stopping. Read the governance protocol before every start/resume. Do not run both agents simultaneously on the same task.
- Handoff: **agent + approved outcome/scope + PR/branch/head SHA + checked local/remote status + completed/missing work + referenced contracts + focused checks and blocker**. Use existing workstream maps where relevant; do not reread unrelated files or recreate finished code.
- Check latest `main` and related in-progress PR/branch before coding. Continue the existing branch/PR when assigned follow-up work; never silently overwrite the other agent's changes. Parallel tasks must have non-overlapping ownership.
- At start record the mandatory reading acknowledgement and safe sync preflight. At end record PR/verified remote SHA, work completed/pending, test evidence, blocker, safe sync postflight and how Owner can try it. Keep reports concise; use existing valid CI evidence.

Use the short task checklist for small changes; use the per-app acceptance checklist once at module/release level. Include only affected apps. N/A needs a reason, not a separate Owner approval. Do not repeat previously approved design unless behavior changes.

Claude tests the affected behavior; reviewers reuse valid test/CI evidence and review the diff. Additional testing requires a named unresolved risk, failure or relevant change. Stop when suitable checks pass and blockers are resolved. Pure documentation changes need documentation review, not product tests.

<a id="decision-approval"></a>

Owner decision (2026-10-27): Claude Lead may merge **only after explicit Owner approval for that PR** and successful applicable checks/review. No standing auto-merge permission remains. Production deploy, remote migration, APK publication and issue closure require their applicable Owner authorization.

<a id="decision-results"></a>

## Owner priority — 2026-10-14 (results first, all modules M00–M12)

**The 14/10/2026 Owner instruction supersedes conflicting earlier workflow, review and handoff rules.** Claude Lead (formerly ChatGPT) owns coordination, status tracking and quality gates; Claude/Codex handle implementation, integration and technical troubleshooting under one accountable lead per task. Owner sees *working results* and approves business, merge, production deployment, APK publication, cost, security and material data-risk decisions — never routine SSH/CI/SQL/Git chores. Deliver functioning connected web/APKs and service, not just green CI or open PRs. Reuse existing work, avoid repeated audit/review/testing, fix the scoped bug, request Owner's explicit merge approval for the reviewed PR, and report working output and blockers. Preserve real deployment/migration authorization and necessary risk-based safeguards. Full policy: [delivery workflow — Owner 14/10/2026](../process/11ship-delivery-workflow.md#quy-tắc-ưu-tiên--owner-chốt-ngày-14102026-giao-kết-quả-ai-chịu-trách-nhiệm-quá-trình).

<a id="decision-proportionate"></a>

## Owner priority — 2026-10-12

“Nhanh, đủ, đúng” means deliver a working test build and fix observable user problems first. Owner explicitly asks to save tokens: keep handoffs, progress updates and reports short; reuse available context and valid evidence instead of repeated reading, reporting or testing. Do not expand scope with speculative edge cases or optional improvements. Deep tests need a concrete material risk to money, data, security or the requested behavior. When relevant checks pass, deliver and move on. Claude Lead is responsible for keeping the work proportionate; Owner should not need to repeat this instruction.

<a id="decision-android"></a>

## Android test updates — Owner decision 2026-10-12

11Food and 11Ship test APKs must update in place, preserving local data: persistent signing keys, unchanged applicationIds and increasing versionCode. Missing signing secrets must stop APK distribution; do not fall back to throw-away keys. Manual APK download/update is sufficient; no automatic updater is required. See [mobile signing and update requirements](../../mobile/README.md#owner-decision--2026-10-12-update-in-place). Claude must update the existing ephemeral-signing workflow to satisfy this requirement before distributing further test builds.

<a id="decision-vps"></a>

## VPS is the real operating build — Owner decision 2026-10-14

[docs/current/M01-production-profile-20261014.md](../current/M01-production-profile-20261014.md) **supersedes** every earlier instruction that treats the VPS as a test server (`DISABLED_TEST`, fixture mode, test SMS inbox/PC tool, "test build" wording). The VPS runs `APP_ENV=production` on the same database (`ship11_staging`, never renamed or moved), real SMS OTP through the one SMS Gateway, real device proof. Food/Ship ship as phone apps only; Web Admin stays web. Never loosen a guard to "make it pass": production has explicit, tested policies. Update procedure: [ops/runbooks/vps-production-update-20261014.md](../../ops/runbooks/vps-production-update-20261014.md).

<a id="decision-m01"></a>

## M01 — Owner revision 2026-10-12

Use [the M01 workstream plan](../current/M01-workstreams-20261012.md) as the current task/read map. Reuse existing code and designs; hand off only missing work with exact document sections and file entry points. UI documents contain presentation, not duplicated business contracts. Do not conduct independent bug-hunting reviews after each small M01 package: conduct one module-wide review once M01 is implemented and connected. During implementation check that the affected flow works and fix observed defects; before integration check scope/dependencies and existing required CI. After final review fixes, review the delta and affected behavior only. This Owner revision supersedes conflicting per-package audit demands above and in old handoffs; module closure remains Owner's decision.

<a id="decision-version"></a>

## Shared release versions — Owner decision 2026-10-19

Read and apply [the release versioning convention](../process/release-versioning-20261019.md) for merges, builds, APK naming, VPS deployment reports and M13.07/M13.08. Apply it immediately: one immutable release version per merged main SHA; artifacts with that version come from that SHA. Preserve actual running/device versions, Android signing/applicationIds and increasing versionCode. Do not wait for M13 or claim automation/deployment from this documentation change.

<a id="decision-apk"></a>

## Deploy includes APK update readiness — Owner decision 2026-10-27

For every VPS deployment, follow [the APK publication and update-check procedure](../../ops/runbooks/github-vps-deploy.md#apk-và-thông-báo-cập-nhật--owner-bổ-sung-27102026). Check which apps need a release, publish authorized FOOD/SHIP APKs through existing SYSTEM/M13 controls, verify old/new version responses and downloadable APK checksums, and report backend deployment, APK publication and device acceptance separately. GitHub artifacts alone are not published updates. Keep compatible existing APKs for backend/documentation-only changes; never raise minimums merely to trigger a banner. Reuse #193 and existing workflows; this documentation does not claim upload/publish automation is implemented or authorize unrelated releases.

<a id="decision-review"></a>

Apply [the delivery and review rules](../process/delivery-review-rules-20261107.md) for every PR. Owner sets scope, Claude Lead assigns the work, and Claude Code implements and self-checks before push. Once the full applicable CI suite passes, Codex reviews changes involving backend, database, migrations, security or money. UI-only changes can proceed without Codex review. Claude Lead batches fixes, and reviewers recheck the delta. LOW findings never block merge. Get the head SHA from `git rev-parse HEAD` and wait for the Owner's explicit `merge N` before merging. Deploy and APK publication each require Owner approval.
