import content from './terms-content.json';

export const TERMS_PAGE_PATH = 'dieu-khoan-su-dung';
export const TERMS_PAGE_VERSION = content.version;
const { sections } = content;

function escapeHtml(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

const nav = sections.map(({ id, title }) => `<a href="#${escapeHtml(id)}">${escapeHtml(title)}</a>`).join('');
const body = sections.map(({ id, title, paragraphs }) =>
  `<section id="${escapeHtml(id)}"><h2>${escapeHtml(title)}</h2>${paragraphs.map((p) => `<p>${escapeHtml(p)}</p>`).join('')}</section>`
).join('');

export const TERMS_PAGE_HTML = `<!doctype html>
<html lang="vi">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="index,follow,max-image-preview:large">
<meta name="color-scheme" content="light">
<title>Điều khoản sử dụng — 11Food &amp; 11Ship</title>
<style>
:root{font-family:system-ui,-apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif;color:#1c2927;background:#f4f8f5;font-size:16px}
*{box-sizing:border-box}html{scroll-behavior:smooth}body{margin:0}header{background:#fff;border-bottom:1px solid #dce6df}
.wrap{max-width:1040px;margin:0 auto;padding:22px 20px}header .wrap{display:flex;align-items:center;justify-content:space-between;gap:16px}
.brand{font-weight:800;color:#166b53;font-size:1.18rem;letter-spacing:-.03em}.version{font-size:.76rem;color:#586860}
main{max-width:1040px;margin:0 auto;padding:32px 20px 70px}.intro{padding:22px 24px;background:white;border:1px solid #dce6df;border-radius:16px;margin-bottom:24px}
h1{font-size:clamp(1.55rem,4vw,2.35rem);letter-spacing:-.04em;margin:0 0 10px}h2{font-size:1.13rem;letter-spacing:-.015em;margin:0 0 14px}p{line-height:1.72;margin:0 0 13px}
.notice{padding:12px 15px;background:#fff2df;border-left:4px solid #bc730c;border-radius:6px;margin:14px 0;color:#633f08;font-weight:600}
.meta{font-size:.87rem;color:#586860}.layout{display:grid;grid-template-columns:240px minmax(0,1fr);gap:24px;align-items:start}
nav{position:sticky;top:16px;max-height:calc(100vh - 32px);overflow:auto;border:1px solid #dce6df;border-radius:14px;background:white;padding:15px}
nav strong{display:block;font-size:.85rem;margin-bottom:10px}nav a{display:block;font-size:.81rem;line-height:1.5;padding:7px 4px;color:#1b6751;text-decoration:none}
nav a:hover,nav a:focus-visible{text-decoration:underline}
article{background:white;border:1px solid #dce6df;border-radius:16px;padding:28px 32px}
section{scroll-margin-top:18px;padding:0 0 15px;margin-bottom:22px;border-bottom:1px solid #e4eee7}
section:last-child{border:0;padding:0;margin:0}section p:last-child{margin:0}
footer{text-align:center;font-size:.85rem;color:#66766b;margin-top:30px}
@media(max-width:720px){.layout{display:block}nav{position:static;max-height:190px;margin-bottom:18px}article{padding:22px 18px}.intro{padding:20px 18px}header .wrap{padding:16px 20px}}
</style>
</head>
<body>
<header><div class="wrap"><span class="brand">11Food <span aria-hidden="true">·</span> 11Ship</span><span class="version">Phiên bản: ${TERMS_PAGE_VERSION}</span></div></header>
<main>
<div class="intro">
<h1>Điều khoản sử dụng</h1>
<p>Áp dụng cho khách hàng, chủ quán và người giao hàng trong hệ sinh thái 11Food &amp; 11Ship.</p>

<p class="meta">Cập nhật ngày ${content.updatedAt} · Phiên bản: ${TERMS_PAGE_VERSION}</p>
<p class="meta"><a href="/chinh-sach-quyen-rieng-tu">Xem Chính sách quyền riêng tư</a></p>
</div>
<div class="layout"><nav aria-label="Mục lục điều khoản"><strong>Nội dung</strong>${nav}</nav><article>${body}</article></div>
<footer>11Food &amp; 11Ship · Điều khoản sử dụng</footer>
</main>
</body></html>`;
