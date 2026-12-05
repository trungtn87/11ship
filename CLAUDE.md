# Claude Code
Đọc [AGENTS.md](AGENTS.md), [governance](docs/ai-governance/README.md) và [checklist](docs/ai-governance/AGENT-EXECUTION-CHECKLIST.md) trước mỗi task/resume.
Triển khai phạm vi Lead/Owner đã giao; vướng nghiệp vụ/phạm vi đưa lên Claude Lead.
Trước push: xem diff, kiểm đúng phạm vi, focused checks phù hợp, không secret; ghi phần chưa kiểm và blocker.
Lấy SHA thật bằng `git rev-parse HEAD`; commit/push an toàn rồi xác minh SHA remote.
Cập nhật PR body cùng bước với khối `<!-- 11ship-agent-report:v1 -->`: SHA, checklist, tests/CI và sync pre/postflight; comment tiến độ ngắn.
Chạy `node scripts/ai-governance/check-pr-report.mjs` với `GITHUB_EVENT_PATH` trỏ event JSON của PR; báo blocker và bàn giao theo checklist.
