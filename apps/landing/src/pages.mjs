
import { existsSync, readFileSync } from 'node:fs';
import { assertMoitCertificateUrl, pendingFields } from './config-checks.mjs';
import { readLegal } from './legal-source.mjs';
import { policyPages } from './policies.mjs';

const CONFIG_PATH = new URL('../site.config.json', import.meta.url);
const FILE = existsSync(CONFIG_PATH) ? JSON.parse(readFileSync(CONFIG_PATH, 'utf8').replace(/^﻿/, '')) : {};
const ENV = {
  LANDING_SITE_URL: FILE.siteUrl,
  LANDING_PUBLISH: FILE.publish ? '1' : '',
  LANDING_PLAY_FOOD_URL: FILE.playFoodUrl,
  LANDING_PLAY_SHIP_URL: FILE.playShipUrl,
  LANDING_APP_STORE_URL: FILE.appStoreUrl,
  LANDING_APP_STORE_FOOD_URL: FILE.appStoreFoodUrl,
  LANDING_APP_STORE_SHIP_URL: FILE.appStoreShipUrl,
  ...Object.fromEntries(Object.entries(process.env).filter(([key, value]) => key.startsWith('LANDING_') && value !== undefined && value !== '')),
};

const CONTACT_EMAIL = FILE.contactEmail ?? '';
const CONTACT_PHONE = FILE.contactPhone ?? '';
const COMPANY_NAME = FILE.companyName ?? '';
const COMPANY_ADDRESS = FILE.companyAddress ?? '';
const LEGAL_REPRESENTATIVE = FILE.legalRepresentative ?? '';
const TAX_CODE = FILE.taxCode ?? '';
const BUSINESS_LICENSE_NO = FILE.businessLicenseNo ?? '';
const ISSUED_DATE = FILE.issuedDate ?? '';
const ISSUED_PLACE = FILE.issuedPlace ?? '';
const CONTENT_MANAGER = FILE.contentManager ?? '';
const MOIT_ENABLED = FILE.moitCertificateEnabled === true;
const MOIT_URL = FILE.moitCertificateUrl ?? '';
const MOIT_IMAGE = '/img/moit-da-thong-bao.png';
assertMoitCertificateUrl(MOIT_ENABLED, MOIT_URL);
const PHONE_HREF = CONTACT_PHONE.replace(/\s/g, '');
const POLICIES = policyPages({ email: CONTACT_EMAIL, phone: CONTACT_PHONE, companyName: COMPANY_NAME, contentManager: CONTENT_MANAGER });
export const PENDING_FIELDS = pendingFields(FILE, POLICIES);
const TERMS = readLegal('terms');
const PRIVACY = readLegal('privacy');
export const SITE = (ENV.LANDING_SITE_URL ?? '').replace(/\/$/, '');
export const PRODUCTION_SITE = 'https://11local.vn';
export const PUBLISH = !process.argv.includes('--preview') &&
  (process.argv.includes('--production') || ENV.LANDING_PUBLISH === '1');
const LEGACY_TERMS = '/dieu-khoan-su-dung/';
const OG_IMAGE = '/img/og-11.jpg';

const PLAY = { food: ENV.LANDING_PLAY_FOOD_URL ?? '', ship: ENV.LANDING_PLAY_SHIP_URL ?? '' };
const APP_STORE = {
  food: ENV.LANDING_APP_STORE_FOOD_URL ?? ENV.LANDING_APP_STORE_URL ?? '',
  ship: ENV.LANDING_APP_STORE_SHIP_URL ?? ENV.LANDING_APP_STORE_URL ?? '',
};

const img = (file, alt, width, height, extra = '') => `<img src="/img/${file}" alt="${alt}" width="${width}" height="${height}" decoding="async" ${extra}>`;
const NAV = [['/', 'Trang chủ'], ['/food/', '11Food'], ['/ship/', '11Ship'], ['/ho-tro/', 'Câu hỏi thường gặp']];
const policyLink = (key) => {
  const page = POLICIES.find((item) => item.key === key);
  return [page.path, page.label, page.key];
};
const LEGAL_NAV = [
  policyLink('rules'),
  ['/chinh-sach-quyen-rieng-tu/', 'Chính sách quyền riêng tư', 'privacy'],
  ['/dieu-khoan/', 'Điều khoản sử dụng', 'terms'],
  ...['complaint', 'price', 'payment', 'limits', 'delivery', 'ranking'].map(policyLink),
  ['/xoa-tai-khoan/', 'Yêu cầu xóa tài khoản', 'delete'],
];

const icon = (name) => `<svg class="i" aria-hidden="true"><use href="#i-${name}"/></svg>`;
const SPRITE = `<svg width="0" height="0" style="position:absolute" aria-hidden="true"><defs>
<symbol id="i-pin" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 21s7-6 7-11a7 7 0 0 0-14 0c0 5 7 11 7 11z"/><circle cx="12" cy="10" r="2.5"/></symbol>
<symbol id="i-menu" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M4 7h16M4 12h16M4 17h16"/></symbol>
<symbol id="i-arrow" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M5 12h14M13 6l6 6-6 6"/></symbol>
<symbol id="i-chevron" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><path d="M6 9l6 6 6-6"/></symbol>
</defs></svg>`;

const storeButton = (url, name, overline, logo) => {
  const mark = `<img class="store-logo" src="/img/store/${logo}" alt="" aria-hidden="true" width="24" height="24">`;
  const content = `${mark}<span><small>${overline}</small><b>${name}</b></span>`;
  return url
    ? `<a class="store-badge" href="${attr(url)}" rel="noopener">${content}</a>`
    : `<span class="store-badge store-badge--soon" role="note" aria-label="${name}: sắp ra mắt">${content}<em>Sắp ra mắt</em></span>`;
};

const storeButtons = (app) => {
  const appStore = APP_STORE[app];
  const playStore = PLAY[app];
  const pending = [appStore === '' && 'App Store', playStore === '' && 'Google Play'].filter(Boolean);
  const note = pending.length === 0
    ? ''
    : `<p class="store-note">${pending.length === 2 ? 'Ứng dụng đang hoàn thiện — ' : ''}Sắp ra mắt trên ${pending.join(' &amp; ')}</p>`;
  return `<div class="download"><div class="store-row">${storeButton(appStore, 'App Store', 'Download on the', 'app-store.svg')}${storeButton(playStore, 'Google Play', 'GET IT ON', 'google-play.svg')}</div>${note}</div>`;
};

const attr = (text) => esc(text).replaceAll('"', '&quot;');

const ownerBlock = () => {
  const rows = [
    ['Địa chỉ', esc(COMPANY_ADDRESS), true],
    ['Người đại diện', esc(LEGAL_REPRESENTATIVE)],
    ['Người chịu trách nhiệm quản lý nội dung', esc(CONTENT_MANAGER)],
    ['Mã số thuế', esc(TAX_CODE)],
    ['Số ĐKKD', esc(BUSINESS_LICENSE_NO)],
    ['Ngày cấp', esc(ISSUED_DATE)],
    ['Nơi cấp', esc(ISSUED_PLACE)],
    ['Hotline', CONTACT_PHONE === '' ? '' : `<a href="tel:${attr(PHONE_HREF)}">${esc(CONTACT_PHONE)}</a>`],
    ['Email', CONTACT_EMAIL === '' ? '' : `<a href="mailto:${attr(CONTACT_EMAIL)}">${esc(CONTACT_EMAIL)}</a>`, true],
  ].filter(([, value]) => value !== '');
  return `<div class="footer-owner"><strong>${esc(COMPANY_NAME)}</strong><dl>${rows.map(([label, value, wide]) => `<div${wide ? ' class="is-wide"' : ''}><dt>${label}:</dt><dd>${value}</dd></div>`).join('')}</dl></div>`;
};

const moitSlot = () => MOIT_ENABLED
  ? `<a class="moit-slot" href="${attr(MOIT_URL)}" rel="noopener"><img src="${MOIT_IMAGE}" alt="Đã thông báo Bộ Công Thương" width="160"></a>`
  : '';

function layout(path, { title, desc, body }) {
  const url = SITE + path;
  const image = SITE + OG_IMAGE;
  const canonical = SITE === '' ? '' : `<link rel="canonical" href="${attr(url)}"><meta property="og:url" content="${attr(url)}"><meta property="og:image" content="${attr(image)}"><meta property="og:image:width" content="1200"><meta property="og:image:height" content="630"><meta name="twitter:image" content="${attr(image)}">`;
  const robots = PUBLISH && path !== LEGACY_TERMS ? 'index,follow' : 'noindex,nofollow';
  const website = PUBLISH && path === '/' ? `<script type="application/ld+json">${JSON.stringify({
    '@context': 'https://schema.org', '@type': 'WebSite', name: '11', alternateName: '11Local', url: url,
  })}</script>` : '';
  const nav = NAV.map(([href, label]) => `<a href="${href}"${href === path ? ' aria-current="page"' : ''}>${label}</a>`).join('');
  const policyLinks = LEGAL_NAV.map(([href, label, key]) => {
    const active = href === path || (key === 'terms' && path === LEGACY_TERMS);
    return `<a href="${href}"${active ? ' aria-current="page"' : ''}>${label}</a>`;
  }).join('');
  const inPolicy = LEGAL_NAV.some(([href]) => href === path) || path === LEGACY_TERMS;
  const policyMenu = (name) => `<details class="${name}${inPolicy ? ' is-current' : ''}"><summary>Chính sách <svg class="chevron" aria-hidden="true"><use href="#i-chevron"/></svg></summary><div class="policy-list">${policyLinks}</div></details>`;
  return `<!doctype html>
<html lang="vi"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(title)}</title><meta name="description" content="${attr(desc)}"><meta name="robots" content="${robots}">${canonical}
<meta property="og:type" content="website"><meta property="og:locale" content="vi_VN"><meta property="og:site_name" content="11"><meta name="twitter:card" content="summary_large_image"><meta property="og:title" content="${attr(title)}"><meta property="og:description" content="${attr(desc)}">
<meta name="twitter:title" content="${attr(title)}"><meta name="twitter:description" content="${attr(desc)}">${website}
<meta name="theme-color" content="#ffc400"><link rel="icon" type="image/png" href="/brand/logo-11-ui.png">
<link rel="preload" href="/fonts/PlusJakartaSans-wght.woff2" as="font" type="font/woff2" crossorigin>
<link rel="stylesheet" href="/tokens.css"><link rel="stylesheet" href="/site.css"><script src="/site.js" defer></script></head>
<body id="top">${SPRITE}<a class="skip" href="#main">Bỏ qua điều hướng</a>
<header class="top"><div class="wrap bar"><a class="brand" href="/" aria-label="11 — trang chủ"><img src="/brand/logo-11-on-dark.png" alt="11" width="66" height="44"></a><span class="loc">Cao Bằng</span><nav class="menu" aria-label="Chính">${nav}${policyMenu('policy-menu')}</nav><details class="burger"><summary aria-label="Mở menu">${icon('menu')}</summary><div class="drawer">${nav}${policyMenu('drawer-group')}</div></details></div></header>
<main id="main">${body}</main>
<footer><div class="wrap footer-top">${ownerBlock()}${moitSlot()}</div><div class="wrap"><nav class="footer-links" aria-label="Pháp lý">${policyLinks}</nav></div><div class="wrap footer-bar"><div class="footer-identity"><img class="footer-logo" src="/brand/logo-11-on-dark.png" alt="11" width="54" height="36"><span aria-hidden="true">·</span><strong>Cần là có.</strong><span aria-hidden="true">·</span><span>© 2026 11 Cao Bằng</span></div></div></footer>
<a class="back-to-top" href="#top" aria-label="Lên đầu trang">↑ <span>Lên đầu trang</span></a></body></html>`;
}

const FAQ_ITEMS = [
  ['all food ship', '1. 11Food và 11Ship khác nhau như thế nào?', '<strong>11Food</strong> giúp khách hàng tìm kiếm quán ăn, lựa chọn món và đặt đồ ăn trực tuyến. <strong>11Ship</strong> kết nối cửa hàng với đội ngũ shipper để thực hiện các đơn giao hàng nhanh chóng, thuận tiện.'],
  ['all food ship', '2. Dịch vụ 11 hiện hoạt động tại những khu vực nào?', '11 tập trung cung cấp dịch vụ tại <strong>Cao Bằng</strong>. Phạm vi phục vụ và khả năng nhận đơn được xác định theo vị trí thực tế, hiển thị trực tiếp trên ứng dụng.'],
  ['all food ship', '3. Làm thế nào để theo dõi đơn hàng?', 'Bạn có thể kiểm tra tình trạng đơn hàng tại mục <strong>Đơn hàng</strong> trên ứng dụng. Thông tin được cập nhật theo từng giai đoạn, giúp bạn chủ động theo dõi quá trình xử lý và giao nhận.'],
  ['all account', '4. Tôi không nhận được mã xác minh OTP, phải làm sao?', 'Vui lòng kiểm tra số điện thoại đã nhập, tín hiệu di động và hộp thư SMS. Nếu chưa nhận được mã, hãy sử dụng chức năng <strong>Gửi lại mã</strong> trên ứng dụng hoặc liên hệ bộ phận hỗ trợ.<br><br><strong>Lưu ý:</strong> Không cung cấp mã OTP hoặc mật khẩu cho bất kỳ ai, kể cả người tự nhận là nhân viên hỗ trợ của 11.'],
  ['all food ship', '5. Tôi cần làm gì khi đơn hàng gặp sự cố?', 'Nếu đơn hàng bị chậm, giao sai hoặc phát sinh vấn đề, vui lòng liên hệ bộ phận hỗ trợ và cung cấp <strong>mã đơn hàng cùng mô tả sự cố</strong>. Đội ngũ 11 sẽ tiếp nhận, kiểm tra và hỗ trợ xử lý theo tình trạng thực tế.'],
  ['all account', '6. Làm thế nào để yêu cầu xóa tài khoản?', 'Bạn thực hiện xóa tài khoản trực tiếp trong <strong>ứng dụng</strong> theo hướng dẫn. Thông tin về việc xử lý tài khoản và dữ liệu liên quan được trình bày tại trang <a href="/xoa-tai-khoan/">Yêu cầu xóa tài khoản</a>.'],
];

const faqList = FAQ_ITEMS.map(([category, question, answer]) => `<details class="qa" data-category="${category}"><summary aria-expanded="false"><span>${question}</span><svg class="chevron" aria-hidden="true"><use href="#i-chevron"/></svg></summary><div class="qa-answer"><p>${answer}</p></div></details>`).join('');

const esc = (text) => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const LABELS = ['Đơn vị chịu trách nhiệm về dữ liệu cá nhân:', 'Liên hệ đơn vị vận hành:', 'Khách hàng/đơn hàng:', 'An ninh hệ thống:', 'Tài khoản:', 'Chủ quán:', 'Shipper:', 'Ví và hỗ trợ:'];
const legalParagraph = (text) => {
  const escaped = esc(text);
  const label = LABELS.find((item) => text.startsWith(item));
  return label ? `<p><strong>${esc(label)}</strong>${escaped.slice(esc(label).length)}</p>` : `<p>${escaped}</p>`;
};

const legalTabs = (active) => `<nav class="legal-tabs" aria-label="Trang pháp lý">${LEGAL_NAV.map(([href, label, key]) => `<a href="${href}"${key === active ? ' aria-current="page"' : ''}>${label}</a>`).join('')}</nav>`;

const legalHeader = (title, active, document) => `<section class="legal-head"><div class="wrap"><p class="legal-kicker">PHÁP LÝ · 11FOOD &amp; 11SHIP</p><div class="legal-title-row"><h1>${title}</h1>${document ? `<p class="legal-meta">Cập nhật ngày: <strong>${esc(document.updatedAt)}</strong><span>·</span>Mã phiên bản: <strong>${esc(document.version)}</strong></p>` : `<p class="legal-meta">Cập nhật ngày: <strong>${esc(TERMS.updatedAt)}</strong></p>`}</div>${legalTabs(active)}</div></section>`;

const legalPage = (title, sections, slug, active, { document, lead = '' } = {}) => {
  const tocLinks = sections.map((section) => `<a href="#${slug}-${section.id}">${esc(section.title)}</a>`).join('');
  const sectionsHtml = sections.map((section) => `<section class="legal-sec" id="${slug}-${section.id}"><h2>${esc(section.title)}</h2>${section.paragraphs.map(legalParagraph).join('')}</section>`).join('');
  return `${legalHeader(title, active, document)}<section class="legal-main"><div class="wrap legal-grid"><aside class="toc-wrap"><nav class="toc toc--desktop" aria-label="Mục lục"><strong>Nội dung (${sections.length} mục)</strong>${tocLinks}</nav><details class="toc-mobile"><summary>Mục lục nội dung (${sections.length} mục)</summary><nav aria-label="Mục lục trên thiết bị nhỏ">${tocLinks}</nav></details></aside><article class="legal-reading">${lead}${sectionsHtml}</article></div></section>`;
};

const DELETE_WEB_URL = 'https://api.11local.vn/delete-account';

const DELETE_STEPS = [
  ['Đăng nhập', 'Mở ứng dụng và đăng nhập bằng số điện thoại, mật khẩu của tài khoản.'],
  ['Mở Xóa tài khoản', 'Vào tab Tài khoản, chọn Xóa tài khoản.'],
  ['Xác nhận bằng OTP', 'Đọc hậu quả, gửi mã và nhập mã OTP nhận qua SMS.'],
  ['Hoàn tất', 'Bạn được đăng xuất và hệ thống xử lý yêu cầu xóa.'],
];

const DELETE_SECTIONS = [
  ['dieu-kien', 'Khi nào chưa xóa được tài khoản', [
    'Ứng dụng kiểm tra trước khi cho xóa. Bạn chưa xóa được khi còn đơn hoặc chuyến đang chạy; Phí dịch vụ của quán chưa tất toán xong (còn số dư, khoản nợ phí, khoản phí chưa chốt hoặc yêu cầu nạp, hoàn đang chờ); Phí dịch vụ của shipper đang tạm giữ tiền; số dư của shipper từ mức hoàn tối thiểu trở lên; hoặc tài khoản đang bị khóa.',
    'Số dư Phí dịch vụ của shipper dưới mức hoàn tối thiểu sẽ không được hoàn lại khi xóa tài khoản. Ứng dụng hiển thị số tiền và yêu cầu bạn đồng ý trước khi tiếp tục; số tiền này được ghi vào sổ giao dịch để đối soát.',
    'Sau khi xác nhận bằng mã OTP, bạn bị đăng xuất và không thể hủy yêu cầu.',
  ]],
  ['khoa', 'Khóa tài khoản bằng mật khẩu trên web', [
    `Nếu chỉ cần khóa đăng nhập, mở <a href="${DELETE_WEB_URL}">trang xóa tài khoản trên web</a>, nhập số điện thoại đăng ký và mật khẩu hiện tại để xác nhận. Quên mật khẩu thì đặt lại bằng chức năng Quên mật khẩu trong ứng dụng trước.`,
    'Hậu quả: tài khoản bị khóa ngay, bạn bị đăng xuất khỏi mọi thiết bị và không có nút hoàn tác. Nếu đang giao chuyến hoặc còn đơn đang chạy, bạn có thể mất quyền thao tác với đơn đó, hãy hoàn thành trước.',
    'Khóa tài khoản không xóa dữ liệu. Tài khoản bị khóa có thể được khôi phục bằng mã OTP gửi về số điện thoại.',
    'Yêu cầu khóa bị từ chối khi Phí dịch vụ của quán chưa tất toán, hoặc shipper còn số dư nhưng chưa có tài khoản ngân hàng đã được xác minh.',
  ]],
  ['du-lieu', 'Dữ liệu sau khi xóa', [
    'Hệ thống xử lý quyền đăng nhập và dữ liệu không còn căn cứ lưu giữ. Hồ sơ đơn, tài chính, khiếu nại hoặc chứng từ có nghĩa vụ bảo lưu được giữ theo phạm vi và thời hạn pháp luật cho phép, hạn chế truy cập.',
  ]],
  ['han-che', 'Yêu cầu hạn chế xử lý và khiếu nại về dữ liệu', [
    'Bạn có thể yêu cầu biết, xem, chỉnh sửa, cung cấp bản sao, rút lại sự đồng ý, phản đối hoặc hạn chế xử lý, hoặc xóa dữ liệu trong phạm vi và điều kiện pháp luật quy định. Hãy nêu rõ mục đích hoặc loại dữ liệu liên quan.',
    'Gửi yêu cầu hoặc khiếu nại qua mục Góp ý trong ứng dụng, Zalo 0819 111 247 hoặc Messenger m.me/11foodship, kể cả khi bạn không đăng nhập được. Không gửi mật khẩu, OTP, mã PIN.',
    'Chúng tôi xác minh và thông báo kết quả hoặc lý do chưa thể đáp ứng trong thời hạn luật định. Bạn có quyền khiếu nại hoặc yêu cầu cơ quan nhà nước có thẩm quyền xử lý theo pháp luật Việt Nam.',
  ]],
];

const deleteSteps = () => DELETE_STEPS.map(([title, text], index) => `<li><span class="delete-num">0${index + 1}</span><div><b>${title}</b><p>${text}</p></div></li>`).join('');

const deleteDetails = () => DELETE_SECTIONS.map(([id, title, paragraphs]) => `<section class="legal-sec" id="delete-${id}"><h2>${title}</h2>${paragraphs.map((text) => `<p>${text}</p>`).join('')}</section>`).join('');

const deletePage = () => `${legalHeader('Yêu cầu xóa tài khoản', 'delete')}<section class="delete-main"><div class="wrap delete-wrap"><div class="delete-intro"><h2>Xóa tài khoản và dữ liệu trong ứng dụng</h2><p>Áp dụng cho 11Food và 11Ship. Yêu cầu xóa được xác nhận bằng mã OTP trong ứng dụng.</p></div><ol class="delete-grid">${deleteSteps()}</ol><article class="legal-reading">${deleteDetails()}</article><p class="legal-cross">Cần xem thêm về thời hạn lưu trữ và xử lý dữ liệu? <a href="/chinh-sach-quyen-rieng-tu/">Xem Chính sách quyền riêng tư →</a> hoặc <a href="/ho-tro/">Câu hỏi thường gặp →</a></p></div></section>`;

const printButton = '<button class="print-btn" type="button" data-print hidden>In trang</button>';

const complaintForm = () => {
  if (CONTACT_EMAIL === '') return '';
  const subject = 'Phản ánh, khiếu nại 11Food/11Ship';
  const zalo = CONTACT_PHONE === '' ? '' : `<a class="btn btn--line" href="https://zalo.me/${attr(PHONE_HREF)}" rel="noopener">Nhắn Zalo</a>`;
  const hotline = CONTACT_PHONE === '' ? '' : `<p>Hotline: <a href="tel:${attr(PHONE_HREF)}">${esc(CONTACT_PHONE)}</a></p>`;
  return `<section class="complaint"><h2>Gửi phản ánh</h2><p>Chúng tôi phản hồi trong thời gian sớm nhất.</p><form action="mailto:${attr(CONTACT_EMAIL)}" method="get"><label>Tiêu đề<input type="text" name="subject" value="${attr(subject)}" required></label><label>Nội dung<textarea name="body" rows="6" placeholder="Mã đơn, thời điểm, vấn đề và cách bạn muốn được hỗ trợ" required></textarea></label><div class="complaint-actions"><button class="btn btn--dark" type="submit">Soạn email phản ánh</button>${zalo}</div></form>${hotline}<p>Email: <a href="mailto:${attr(CONTACT_EMAIL)}?subject=${encodeURIComponent(subject)}">${esc(CONTACT_EMAIL)}</a></p></section>`;
};

const policyBody = ({ key, heading, sections }) => legalPage(heading, sections, key, key, { lead: printButton + (key === 'complaint' ? complaintForm() : '') });

const termsBody = legalPage('Điều khoản sử dụng', TERMS.sections, 'terms', 'terms', { document: TERMS });

const publicPages = {
  '/': {
    title: '11 — Cần là có | 11Food và 11Ship tại Cao Bằng',
    desc: '11 — Cần là có. Hệ sinh thái đặt món và giao hàng dành cho người Cao Bằng.',
    body: `<section class="hero hero--home"><div class="wrap hero-grid"><div class="hero-text"><p class="eyebrow-chip">DÀNH RIÊNG CHO CAO BẰNG</p><h1>ĐẶT MÓN CỰC NHANH –<br>GIAO HÀNG CỰC CHẤT</h1><p class="hero-copy">Kết nối quán ngon, tài xế địa phương và nhu cầu giao nhận mỗi ngày ngay trong lòng phố.</p></div><div class="hero-visual">${img('hero-home.webp', 'Điện thoại, món ăn và dịch vụ giao nhận của 11 tại Cao Bằng', 2000, 1125, 'fetchpriority="high"')}</div></div></section><section class="partner-sec"><div class="wrap"><div class="section-head"><p class="section-label">CÙNG PHÁT TRIỂN TẠI CAO BẰNG</p><h2>ĐỒNG HÀNH CÙNG 11</h2></div><div class="partner-grid"><a class="partner-card" href="/food/"><div class="partner-copy"><p class="partner-label">DÀNH CHO QUÁN ĂN</p><h3>Đối tác Nhà hàng</h3><p>Đưa món ngon của quán đến gần hơn với khách hàng tại Cao Bằng qua ứng dụng 11Food.</p><span class="partner-cta">Tìm hiểu 11Food <span class="partner-arrow" aria-hidden="true">→</span></span></div><div class="partner-media">${img('card-food.webp', 'Bát phở vịt Cao Bằng', 1200, 900, 'loading="lazy"')}</div></a><a class="partner-card" href="/ship/"><div class="partner-copy"><p class="partner-label">DÀNH CHO TÀI XẾ</p><h3>Tài xế 11Ship</h3><p>Chủ động nhận đơn, linh hoạt thời gian và theo dõi thu nhập mỗi ngày trên ứng dụng 11Ship.</p><span class="partner-cta">Tìm hiểu 11Ship <span class="partner-arrow" aria-hidden="true">→</span></span></div><div class="partner-media partner-media--ship">${img('hero-ship.webp', 'Tài xế 11Ship mặc đồng phục vàng', 1600, 1100, 'loading="lazy"')}</div></a></div></div></section>`,
  },

  '/food/': {
    title: '11Food — Thèm là có | Đặt đồ ăn tại Cao Bằng',
    desc: '11Food giúp khách hàng khám phá quán ăn, chọn món và theo dõi đơn tại Cao Bằng.',
    body: `<section class="hero app-hero hero--food"><div class="wrap hero-grid"><div class="hero-text"><p class="eyebrow-chip">11FOOD · CAO BẰNG</p><h1>ĂN NGON TẠI NHÀ,<br>KHÔNG LO ĐI XA</h1><p class="hero-copy">Đủ món ngon quanh Cao Bằng — chạm là đặt, shipper giao liền.</p>${storeButtons('food')}</div><div class="app-hero-art">${img('figma/food-hero.webp', 'Đặc sản Cao Bằng và món ăn trên ứng dụng 11Food', 650, 484, 'fetchpriority="high"')}</div></div></section><section class="showcase"><div class="wrap"><div class="section-head"><p class="section-label">11FOOD TRÊN ĐIỆN THOẠI</p><h2>TRẢI NGHIỆM ĐẶT MÓN TIỆN LỢI</h2></div><div class="phone-grid phone-grid--2"><figure class="phone-card">${img('figma/phone-food.webp', '11Food: danh sách món ăn Cao Bằng', 245, 497, 'loading="lazy"')}<figcaption>Chọn món nhanh từ quán ngon Cao Bằng</figcaption></figure><figure class="phone-card">${img('figma/phone-tracking.png', '11Food: theo dõi đơn hàng', 245, 497, 'loading="lazy"')}<figcaption>Theo dõi tài xế 11Ship theo thời gian thực</figcaption></figure></div><p class="cross-link">Cần gọi giao hàng siêu tốc? <a href="/ship/">Xem 11Ship →</a></p></div></section>`,
  },

  '/ship/': {
    title: '11Ship — Gọi là có | Ứng dụng tài xế tại Cao Bằng',
    desc: '11Ship là ứng dụng giao hàng dành cho tài xế địa phương tại Cao Bằng.',
    body: `<section class="hero app-hero hero--ship"><div class="wrap hero-grid"><div class="hero-text"><p class="eyebrow-chip">11SHIP · CAO BẰNG</p><h1>NHẬN ĐƠN<br>CÙNG 11SHIP</h1><p class="hero-copy">Ứng dụng giao hàng dành cho tài xế địa phương tại Cao Bằng — nhận đơn nhanh, lộ trình rõ ràng.</p>${storeButtons('ship')}</div><div class="app-hero-art app-hero-art--ship">${img('figma/ship-hero.webp', 'Điện thoại hiển thị ứng dụng tài xế 11Ship, kiện hàng và món ăn', 380, 406, 'fetchpriority="high"')}</div></div></section><section class="showcase ship-showcase"><div class="wrap"><div class="section-head"><p class="section-label">11SHIP TRÊN ĐIỆN THOẠI</p><h2>TRẢI NGHIỆM ỨNG DỤNG TÀI XẾ</h2></div><div class="ship-experience"><div class="phone-grid phone-grid--2"><figure class="phone-card">${img('figma/phone-driver.png', '11Ship: nhận đơn gần bạn và xem lộ trình', 175, 355, 'loading="lazy"')}<figcaption>Nhận đơn gần bạn</figcaption></figure><figure class="phone-card">${img('figma/phone-earnings.png', '11Ship: biểu đồ thu nhập và lịch sử đơn', 175, 355, 'loading="lazy"')}<figcaption>Thu nhập hàng ngày</figcaption></figure></div><div class="benefit-stack"><article class="benefit-card"><span aria-hidden="true">◷</span><div><h3>Thời gian linh hoạt</h3><p>Chủ động nhận đơn theo thời gian phù hợp với bạn.</p></div></article><article class="benefit-card"><span aria-hidden="true">▣</span><div><h3>Thu nhập hấp dẫn</h3><p>Theo dõi thu nhập rõ ràng sau mỗi chuyến giao.</p></div></article></div></div><p class="cross-link">Muốn đặt món tại Cao Bằng? <a href="/food/">Xem 11Food →</a></p></div></section>`,
  },

  '/ho-tro/': {
    title: 'Câu hỏi thường gặp và hỗ trợ — 11Food & 11Ship',
    desc: 'Giải đáp nhanh các thắc mắc về đặt món 11Food, giao hàng 11Ship và hỗ trợ tại Cao Bằng.',
    body: `<section class="support-hero"><div class="wrap support-grid"><div><p class="eyebrow-chip">HỖ TRỢ · CAO BẰNG</p><h1>CÂU HỎI THƯỜNG GẶP &amp; HỖ TRỢ</h1><p>Giải đáp nhanh các thắc mắc về đặt món 11Food, giao hàng 11Ship và hỗ trợ tại Cao Bằng.</p></div><div class="support-art">${img('figma/support-art.png', 'Điện thoại hiển thị trung tâm hỗ trợ 11', 380, 290, 'fetchpriority="high"')}</div></div></section><section class="faq-main" id="faq"><div class="wrap faq-wrap"><nav class="faq-filters" aria-label="Lọc câu hỏi"><button type="button" class="filter-pill is-active" data-filter="all" aria-pressed="true">Tất cả</button><button type="button" class="filter-pill" data-filter="food" aria-pressed="false">11Food</button><button type="button" class="filter-pill" data-filter="ship" aria-pressed="false">11Ship</button><button type="button" class="filter-pill" data-filter="account" aria-pressed="false">Tài khoản</button></nav><div class="faq-list">${faqList}</div><aside class="direct-support"><div><p class="section-label">HỖ TRỢ TRỰC TIẾP</p><h2>Cần hỗ trợ trực tiếp?</h2><p>Liên hệ với đội ngũ 11 để được hướng dẫn thêm.</p>${CONTACT_PHONE === '' ? '' : `<a class="support-phone" href="tel:${CONTACT_PHONE.replace(/\s/g, '')}">${CONTACT_PHONE}</a>`}</div>${CONTACT_EMAIL === '' ? '<span class="btn btn--dark">Thông tin đang cập nhật</span>' : `<a class="btn btn--dark" href="mailto:${CONTACT_EMAIL}">Liên hệ ngay →</a>`}</aside></div></section>`,
  },

  '/dieu-khoan/': {
    title: 'Điều khoản sử dụng — 11Food và 11Ship',
    desc: 'Điều khoản sử dụng 11Food và 11Ship.', body: termsBody,
  },

  '/chinh-sach-quyen-rieng-tu/': {
    title: 'Chính sách quyền riêng tư — 11Food và 11Ship',
    desc: 'Chính sách quyền riêng tư của 11Food và 11Ship.',
    body: legalPage('Chính sách quyền riêng tư', PRIVACY.sections, 'privacy', 'privacy', { document: PRIVACY }),
  },

  ...Object.fromEntries(POLICIES.map((page) => [page.path, {
    title: `${page.title} — 11Food và 11Ship`,
    desc: page.desc,
    body: policyBody(page),
  }])),

  '/xoa-tai-khoan/': {
    title: 'Yêu cầu xóa tài khoản — 11Food và 11Ship',
    desc: 'Hướng dẫn gửi yêu cầu xóa tài khoản 11Food và 11Ship.', body: deletePage(),
  },
};

export const publicPaths = Object.keys(publicPages);
export const pages = Object.fromEntries(Object.entries({
  ...publicPages,
  [LEGACY_TERMS]: publicPages['/dieu-khoan/'],
}).map(([path, page]) => [path, layout(path, page)]));
