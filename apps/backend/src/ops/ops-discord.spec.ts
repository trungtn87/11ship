import { createServer, IncomingMessage, Server } from 'node:http';
import { afterEach, describe, expect, it } from '@jest/globals';
import { buildDiscordBody, FetchDiscordClient, vnTime } from './ops-discord';
import { isValidDiscordWebhook } from './ops-settings-service';

const HOOK = 'https://discord.com/api/webhooks/123456789012345678/AbCdEfGhIjKlMnOpQrStUvWxYz0123456789';

describe('M13 Discord message and client', () => {
  it('validates the webhook shape and refuses every other host or form', () => {
    expect(isValidDiscordWebhook(HOOK)).toBe(true);
    for (const bad of ['http://discord.com/api/webhooks/123456789012345678/AbCdEfGhIjKlMnOpQrStUvWxYz0123456789', 'https://evil.example/api/webhooks/123456789012345678/AbCdEfGhIjKlMnOpQrStUvWxYz0123456789', `${HOOK}?x=1`, 'https://user:pw@discord.com/api/webhooks/123456789012345678/AbCdEfGhIjKlMnOpQrStUvWxYz0123456789', 'https://discord.com.evil.example/api/webhooks/123456789012345678/AbCdEfGhIjKlMnOpQrStUvWxYz0123456789', 'https://discord.com/api/webhooks/abc/def', '', 'x'])
      expect(isValidDiscordWebhook(bad)).toBe(false);
  });

  const RED = 0xd92d20;
  const ORANGE = 0xf79009;
  const BLUE = 0x3b82f6;
  const GREEN = 0x12b76a;
  const LINK = 'https://admin.example/system-ops/incidents/SC-013';
  const embedOf = (kind: Parameters<typeof buildDiscordBody>[0]['kind'], severity: Parameters<typeof buildDiscordBody>[0]['severity'], content: Record<string, unknown>, env = 'production') =>
    buildDiscordBody({ kind, severity, content }, env).embeds[0]!;

  it('an incident: icon and code once in the title, one line of kind and source, impact, count and admin link when present; no fields, no timestamp', () => {
    const body = buildDiscordBody({ kind: 'OPEN', severity: 'CRITICAL', content: { title: 'Gateway mất liên lạc', source: 'SMS Gateway', impact: 'OTP chậm', at: '2026-10-18T06:50:00.000Z', code: 'SC-013', occurrences: 3, link: LINK } }, 'production');
    const e = body.embeds[0]!;
    expect(e.title).toBe('🚨 [SC-013] Gateway mất liên lạc');
    expect(e.description).toBe(`Sự cố mới · SMS Gateway\nOTP chậm\nSố lần: 3\nAdmin (cần đăng nhập): ${LINK}`);
    expect(e.color).toBe(RED);
    expect(e.footer.text).toBe('Production • 13:50 18/10/2026');
    expect(e).not.toHaveProperty('fields');
    expect(e).not.toHaveProperty('timestamp');
    expect(body.allowed_mentions.parse).toEqual([]);
    expect(body.username).toBe('11Ship');
    // the code and the time each appear once in the whole embed
    const text = JSON.stringify(e);
    expect(text.split('SC-013').length - 1).toBe(2); // title + admin link, never a separate code field
    expect(text.split('13:50').length - 1).toBe(1);
    expect(vnTime('garbage')).toBe('-');
  });

  it('a recovery is green with ✅ and says it is recovered; the severity of the old incident is not repeated', () => {
    const e = embedOf('RECOVERY', 'INFO', { title: 'Gateway mất liên lạc', source: 'SMS Gateway', at: '2026-10-18T07:00:00.000Z', code: 'SC-013' });
    expect(e.title).toBe('✅ [SC-013] Gateway mất liên lạc');
    expect(e.description).toBe('Đã phục hồi · SMS Gateway');
    expect(e.color).toBe(GREEN);
  });

  it('a reminder, an escalation and a snooze end are told apart by their phrase; colour follows the severity', () => {
    expect(embedOf('REMINDER', 'CRITICAL', { title: 'Mất liên lạc', code: 'SC-013', at: '2026-10-18T07:00:00.000Z' })).toMatchObject({ title: '🚨 [SC-013] Mất liên lạc', description: 'Nhắc: chưa nhận xử lý', color: RED });
    expect(embedOf('ESCALATION', 'CRITICAL', { title: 'Mất liên lạc', code: 'SC-013', at: '2026-10-18T07:00:00.000Z' })).toMatchObject({ description: 'Nâng mức sự cố', color: RED });
    expect(embedOf('SNOOZE_END', 'INFO', { title: 'Đĩa đầy', code: 'SC-020', at: '2026-10-18T07:00:00.000Z' })).toMatchObject({ title: 'ℹ️ [SC-020] Đĩa đầy', description: 'Hết thời gian tạm hoãn', color: BLUE });
    expect(embedOf('REMINDER', 'WARNING', { title: 'Chậm', code: 'SC-021' })).toMatchObject({ title: '⚠️ [SC-021] Chậm', color: ORANGE });
  });

  it('a failed backup (incident from the backup source) is red and says what failed; a warning is orange', () => {
    const fail = embedOf('OPEN', 'CRITICAL', { title: 'Sao lưu chưa thành công', source: 'Sao lưu', impact: 'Chưa có bản sao lưu ngoài VPS mới.', code: 'SC-030', at: '2026-12-01T03:00:00.000Z' });
    expect(fail.title).toBe('🚨 [SC-030] Sao lưu chưa thành công');
    expect(fail.description).toBe('Sự cố mới · Sao lưu\nChưa có bản sao lưu ngoài VPS mới.');
    expect(fail.color).toBe(RED);
    expect(embedOf('OPEN', 'WARNING', { title: 'Đĩa sắp đầy', code: 'SC-031' })).toMatchObject({ title: '⚠️ [SC-031] Đĩa sắp đầy', color: ORANGE });
  });

  it('a deploy: success is green, a failed deploy keeps its warning colour; the source is not repeated as a second label', () => {
    const ok = embedOf('DEPLOY', 'INFO', { title: 'Triển khai api 1.2.3: thành công', source: 'Triển khai', impact: 'Health check đạt.', at: '2026-12-01T03:00:00.000Z' });
    expect(ok).toMatchObject({ title: '✅ Triển khai api 1.2.3: thành công', description: 'Triển khai\nHealth check đạt.', color: GREEN, footer: { text: 'Production • 10:00 01/12/2026' } });
    expect(embedOf('DEPLOY', 'WARNING', { title: 'Triển khai api 1.2.3: không thành công', source: 'Triển khai', at: '2026-12-01T03:00:00.000Z' })).toMatchObject({ title: '⚠️ Triển khai api 1.2.3: không thành công', color: ORANGE });
  });

  it('a test and a maintenance notice are neutral blue; without a title the kind label is the title', () => {
    expect(embedOf('TEST', 'INFO', { title: 'Tin thử từ Admin Web 11Ship', source: 'Cấu hình vận hành', impact: 'Đây là tin gửi thử, không phải sự cố.', detail: 'Yêu cầu bởi quản trị ••••abc', at: '2026-12-01T03:00:00.000Z' }, 'test')).toMatchObject({
      title: 'ℹ️ Tin thử từ Admin Web 11Ship',
      description: 'Gửi thử · Cấu hình vận hành\nĐây là tin gửi thử, không phải sự cố.\nYêu cầu bởi quản trị ••••abc',
      color: BLUE,
      footer: { text: 'Test • 10:00 01/12/2026' },
    });
    expect(embedOf('MAINTENANCE', 'INFO', { at: '2026-12-01T03:00:00.000Z' })).toMatchObject({ title: 'ℹ️ Bảo trì', description: 'Bảo trì' });
  });

  it('a daily backup success: the verified payload (sample for the PR), the type in the title only, size in bold, no timestamp field', () => {
    // 2026-11-30T20:00Z is 03:00 01/12/2026 in Vietnam time, the time shown in the issue's sample
    const body = buildDiscordBody({ kind: 'BACKUP_OK', severity: 'INFO', content: { title: 'Sao lưu hằng ngày thành công', source: 'Sao lưu', at: '2026-11-30T20:00:00.000Z', backup_kind: 'DAILY', size_text: '8,7 MB', verified: true } }, 'production');
    expect(body).toEqual({
      username: '11Ship',
      allowed_mentions: { parse: [] },
      embeds: [{ title: '✅ Sao lưu hằng ngày thành công', description: 'Dung lượng: **8,7 MB**\nĐã lưu ngoài VPS và kiểm tra thành công.', color: GREEN, footer: { text: 'Production • 03:00 01/12/2026' } }],
    });
  });

  it('each backup run kind has its own Vietnamese title; a missing kind or size is generic and drops the size line', () => {
    const base = { source: 'Sao lưu', at: '2026-12-01T03:00:00.000Z', verified: true };
    expect(embedOf('BACKUP_OK', 'INFO', { ...base, backup_kind: 'PRE_MIGRATION', size_text: '8,7 MB' }).title).toBe('✅ Sao lưu trước migration thành công');
    expect(embedOf('BACKUP_OK', 'INFO', { ...base, backup_kind: 'WEEKLY', size_text: '8,7 MB' }).title).toBe('✅ Sao lưu hằng tuần thành công');
    expect(embedOf('BACKUP_OK', 'INFO', { ...base, backup_kind: 'PRE_RESTORE', size_text: '8,7 MB' }).title).toBe('✅ Sao lưu trước khôi phục thành công');
    expect(embedOf('BACKUP_OK', 'INFO', { ...base, backup_kind: 'MANUAL', size_text: '8,7 MB' }).title).toBe('✅ Sao lưu thủ công thành công');
    expect(embedOf('BACKUP_OK', 'INFO', { ...base, backup_kind: null })).toMatchObject({ title: '✅ Sao lưu thành công', description: 'Đã lưu ngoài VPS và kiểm tra thành công.' });
    expect(embedOf('BACKUP_OK', 'INFO', { ...base, backup_kind: 'DAILY' }).description).toBe('Đã lưu ngoài VPS và kiểm tra thành công.');
    expect(embedOf('BACKUP_OK', 'INFO', { ...base, backup_kind: 'DAILY', verified: false, size_text: '1,5 KB' }).description).toBe('Dung lượng: **1,5 KB**\nĐã lưu ngoài VPS.');
  });

  it('a notice stored in the old format (no backup_kind key) still renders: kind and size read from its text, the old "Loại" wording is gone', () => {
    const legacy = embedOf('BACKUP_OK', 'INFO', { title: 'Sao lưu DAILY thành công', source: 'Sao lưu', at: '2026-12-01T03:00:00.000Z', detail: 'Loại: DAILY. Dung lượng: 8,7 MB. Đã lưu ngoài VPS và đã kiểm tra.' });
    expect(legacy).toMatchObject({ title: '✅ Sao lưu hằng ngày thành công', description: 'Dung lượng: **8,7 MB**\nĐã lưu ngoài VPS và kiểm tra thành công.', color: GREEN });
    expect(JSON.stringify(legacy)).not.toContain('Loại');
    // an old notice whose size was unknown, and one with no kind at all
    expect(embedOf('BACKUP_OK', 'INFO', { title: 'Sao lưu thành công', source: 'Sao lưu', at: '2026-12-01T03:00:00.000Z', detail: 'Loại: KHÔNG RÕ. Dung lượng: không rõ. Đã lưu ngoài VPS và đã kiểm tra.' })).toMatchObject({ title: '✅ Sao lưu thành công', description: 'Đã lưu ngoài VPS và kiểm tra thành công.' });
    // no detail at all: nothing is claimed beyond "saved off the VPS"
    expect(embedOf('BACKUP_OK', 'INFO', { title: 'Sao lưu WEEKLY thành công', at: '2026-12-01T03:00:00.000Z' })).toMatchObject({ title: '✅ Sao lưu hằng tuần thành công', description: 'Đã lưu ngoài VPS.' });
  });

  it('missing fields fall back safely: no time is invented, the footer keeps only the environment; a single occurrence is not counted', () => {
    const e = embedOf('OPEN', 'INFO', { title: 'Có sự cố', occurrences: 1 }, 'staging');
    expect(e.title).toBe('ℹ️ Có sự cố');
    expect(e.description).toBe('Sự cố mới');
    expect(e.footer.text).toBe('Staging');
    expect(embedOf('OPEN', 'INFO', { title: 'Có sự cố', at: 'not a date' }).footer.text).toBe('Production');
    expect(embedOf('OPEN', 'INFO', {}).title).toBe('ℹ️ Sự cố mới');
  });

  it('long text is clipped to the Discord limits', () => {
    const e = embedOf('OPEN', 'INFO', { title: 'x'.repeat(400), impact: 'y'.repeat(900), code: 'SC-040' });
    expect(e.title.length).toBeLessThanOrEqual(256);
    expect(e.description.length).toBeLessThanOrEqual(1500);
  });

  describe('FetchDiscordClient against a local stand-in (the only host it will talk to besides Discord)', () => {
    let server: Server | undefined;
    afterEach(() => new Promise<void>((resolve) => (server === undefined ? resolve() : server.close(() => resolve()))));
    const serve = async (handler: (request: IncomingMessage) => { status: number; headers?: Record<string, string> }): Promise<string> => {
      server = createServer((request, response) => {
        const out = handler(request);
        response.writeHead(out.status, out.headers);
        response.end('{}');
      });
      await new Promise<void>((resolve) => server!.listen(0, '127.0.0.1', resolve));
      return `http://127.0.0.1:${(server.address() as { port: number }).port}/api/webhooks/1/x`;
    };
    const body = buildDiscordBody({ kind: 'TEST', severity: 'INFO', content: { title: 't' } }, 'test');
    const client = new FetchDiscordClient({ allowLoopbackHttp: true, timeoutMs: 500 });

    it('maps 2xx, 429 (with Retry-After), 5xx and 4xx to ok / rate limit / transient / permanent', async () => {
      expect(await client.post(await serve(() => ({ status: 204 })), body)).toEqual({ ok: true, status: 204 });
      await new Promise<void>((resolve) => server!.close(() => resolve()));
      expect(await client.post(await serve(() => ({ status: 429, headers: { 'retry-after': '7' } })), body)).toMatchObject({ ok: false, code: 'RATE_LIMITED', retryAfterSeconds: 7, permanent: false });
      await new Promise<void>((resolve) => server!.close(() => resolve()));
      expect(await client.post(await serve(() => ({ status: 503 })), body)).toMatchObject({ ok: false, code: 'HTTP_503', permanent: false });
      await new Promise<void>((resolve) => server!.close(() => resolve()));
      expect(await client.post(await serve(() => ({ status: 404 })), body)).toMatchObject({ ok: false, code: 'HTTP_404', permanent: true });
    });

    it('a dead port is a transient network failure, a redirect is refused, and a non-Discord host is never contacted', async () => {
      expect(await client.post('http://127.0.0.1:9/api/webhooks/1/x', body)).toMatchObject({ ok: false, permanent: false });
      expect(await client.post(await serve(() => ({ status: 302, headers: { location: 'https://evil.example/' } })), body)).toMatchObject({ ok: false });
      expect(await new FetchDiscordClient().post('http://127.0.0.1:1/api/webhooks/1/x', body)).toMatchObject({ ok: false, code: 'URL_INVALID', permanent: true });
      expect(await new FetchDiscordClient().post('https://evil.example/api/webhooks/123456789012345678/AbCdEfGhIjKlMnOpQrStUvWxYz0123456789', body)).toMatchObject({ code: 'URL_INVALID' });
    });
  });
});
