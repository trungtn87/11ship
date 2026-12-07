'use strict';

// Dry run of the M13 Discord message formatter: prints the JSON payloads that WOULD be posted for sample notices. Nothing is sent: no HTTP client is
// created, no webhook is read, no database is touched. Run after `npm run build:test`:
//   node scripts/ops/ops-discord-dry-run.js            (all samples)
//   node scripts/ops/ops-discord-dry-run.js BACKUP_OK  (samples whose name contains the text)

const path = require('node:path');

const { buildDiscordBody } = require(path.join(__dirname, '..', '..', '.test-dist', 'apps', 'backend', 'src', 'admin', 'ops', 'ops-discord.js'));

const AT = '2026-11-30T20:00:00.000Z'; // 03:00 01/12/2026 in Vietnam time
const SAMPLES = [
  { name: 'BACKUP_OK DAILY (new format)', kind: 'BACKUP_OK', severity: 'INFO', content: { title: 'Sao lưu hằng ngày thành công', source: 'Sao lưu', at: AT, backup_kind: 'DAILY', size_text: '8,7 MB', verified: true } },
  { name: 'BACKUP_OK PRE_MIGRATION (new format)', kind: 'BACKUP_OK', severity: 'INFO', content: { title: 'Sao lưu trước migration thành công', source: 'Sao lưu', at: '2026-11-30T02:46:00.000Z', backup_kind: 'PRE_MIGRATION', size_text: '8,7 MB', verified: true } },
  { name: 'BACKUP_OK DAILY (old stored format)', kind: 'BACKUP_OK', severity: 'INFO', content: { title: 'Sao lưu DAILY thành công', source: 'Sao lưu', at: AT, detail: 'Loại: DAILY. Dung lượng: 8,7 MB. Đã lưu ngoài VPS và đã kiểm tra.' } },
  { name: 'Backup failed (incident)', kind: 'OPEN', severity: 'CRITICAL', content: { title: 'Sao lưu ngoài VPS chưa thành công', source: 'Sao lưu', impact: 'Chưa có bản sao lưu ngoài VPS mới.', code: 'SC-030', occurrences: 2, at: AT, link: 'https://admin.example.invalid/system-ops/incidents/SC-030' } },
  { name: 'Warning (incident)', kind: 'OPEN', severity: 'WARNING', content: { title: 'Đĩa sắp đầy', source: 'Máy chủ', code: 'SC-031', at: AT } },
  { name: 'Critical (incident)', kind: 'OPEN', severity: 'CRITICAL', content: { title: 'Database không phản hồi', source: 'Database', impact: 'Mọi chức năng cần dữ liệu bị ảnh hưởng.', code: 'SC-032', at: AT } },
  { name: 'Recovery', kind: 'RECOVERY', severity: 'INFO', content: { title: 'Database không phản hồi', source: 'Database', code: 'SC-032', at: '2026-11-30T20:30:00.000Z' } },
  { name: 'Reminder', kind: 'REMINDER', severity: 'CRITICAL', content: { title: 'Database không phản hồi', source: 'Database', impact: 'Mọi chức năng cần dữ liệu bị ảnh hưởng.', code: 'SC-032', occurrences: 4, at: AT } },
  { name: 'Escalation', kind: 'ESCALATION', severity: 'CRITICAL', content: { title: 'Gateway SMS mất liên lạc', source: 'SMS Gateway', impact: 'OTP chậm.', code: 'SC-033', at: AT } },
  { name: 'Snooze end', kind: 'SNOOZE_END', severity: 'WARNING', content: { title: 'Đĩa sắp đầy', source: 'Máy chủ', code: 'SC-031', at: AT } },
  { name: 'Deploy success', kind: 'DEPLOY', severity: 'INFO', content: { title: 'Triển khai api 1.2.3: thành công', source: 'Triển khai', impact: 'Health check đạt.', at: AT } },
  { name: 'Deploy failed', kind: 'DEPLOY', severity: 'WARNING', content: { title: 'Triển khai api 1.2.3: không thành công', source: 'Triển khai', impact: 'Hệ thống có thể đang chạy bản cũ hoặc bản lỗi, cần kiểm tra.', at: AT } },
  { name: 'Test message', kind: 'TEST', severity: 'INFO', content: { title: 'Tin thử từ Admin Web 11Ship', source: 'Cấu hình vận hành', impact: 'Đây là tin gửi thử, không phải sự cố.', detail: 'Yêu cầu bởi quản trị ••••abc', at: AT } },
  { name: 'Maintenance', kind: 'MAINTENANCE', severity: 'INFO', content: { title: 'Bảo trì phạm vi Sao lưu', source: 'Bảo trì', at: AT } },
  { name: 'Missing time and fields (fallback)', kind: 'OPEN', severity: 'INFO', content: { title: 'Có sự cố' } },
];

const filter = process.argv[2] ?? '';
for (const sample of SAMPLES.filter((s) => s.name.includes(filter))) {
  const body = buildDiscordBody({ kind: sample.kind, severity: sample.severity, content: sample.content }, 'production');
  process.stdout.write(`// ${sample.name}\n${JSON.stringify(body, null, 2)}\n\n`);
}
