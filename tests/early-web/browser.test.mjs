import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { makeServer } from '../../scripts/ui-preview.mjs';
import { test } from 'node:test';
import { launchChrome, OVERFLOW } from '../client-shell/support/chrome.mjs';

const dist = fileURLToPath(new URL('../../apps/early-web/dist-design', import.meta.url));
const SUCCESS = 'Đăng ký thành công! Tài khoản đã sẵn sàng. Trong lúc chờ app chính thức hãy cùng tham gia nhóm của chúng mình để nhận hỗ trợ và góp ý nhé';
const photo = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/sioAAAAASUVORK5CYII=';

test('mobile preview covers both roles, shop onboarding, returning login and menu editing', { timeout: 60_000 }, async t => {
  const server = makeServer(dist);
  t.after(() => server.close());
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const chrome = await launchChrome();
  t.after(() => chrome.close());
  const page = await chrome.newPage();
  await page.viewport(390, 844);
  await page.goto('http://127.0.0.1:' + server.address().port + '/design.html');

  const visibleText = text => `document.querySelector('#app').innerText.includes(${JSON.stringify(text)})`;
  const wait = text => page.waitFor(visibleText(text) + ' && !document.querySelector("#app [inert]")', text);
  const click = label => page.evaluate(`[...document.querySelectorAll('#app button')].find(button => button.textContent.trim() === ${JSON.stringify(label)}).click()`);
  const field = (selector, value) => page.evaluate(`(() => {
    const element = document.querySelector(${JSON.stringify(selector)});
    element.value = ${JSON.stringify(value)};
    element.dispatchEvent(new Event('input', { bubbles: true }));
    element.dispatchEvent(new Event('change', { bubbles: true }));
  })()`);
  const shot = async name => {
    await page.evaluate('document.fonts.ready.then(() => { window.scrollTo(0, 0); return true; })');
    const dimensions = await page.evaluate(OVERFLOW);
    assert.equal(dimensions.scrollWidth, dimensions.innerWidth);
    await page.shot(process.env.SHOT_DIR, name);
  };
  async function register(phone, role, images = false) {
    await wait('Đăng ký sớm');
    if (images) await shot('01-so-dien-thoai');
    assert.deepEqual(await page.evaluate(`Array.from(document.querySelectorAll('.early-legal'), el => [el.open, el.querySelector('summary').textContent, el.querySelectorAll('section').length])`),
      [[false, 'Điều khoản sử dụng', 16], [false, 'Chính sách quyền riêng tư', 12]]);
    await page.evaluate(`document.querySelector('.early-legal summary').click()`);
    await wait('Số dư phí dịch vụ, tiền hàng và tiền thu hộ');
    await page.evaluate(`document.querySelector('.early-legal summary').click()`);
    await field('#phone', phone);
    await click('Tiếp tục');
    await wait('Bạn muốn đăng ký với vai trò nào?');
    if (images) await shot('02-chon-vai-tro');
    await click(role);
    await wait('Xác minh số điện thoại');
    if (images) await shot('03-otp');
    await field('input[autocomplete="one-time-code"]', '123456');
    await click('Xác minh');
    await wait('Hoàn tất đăng ký');
    await field('#full-name', 'Nguyễn Văn An');
    await field('#password', 'matkhau123');
    await page.evaluate('document.querySelector("#consent").click()');
    await click('Đăng ký');
  }
  async function signIn(phone) {
    await wait('Chào mừng bạn trở lại');
    await field('#phone', phone);
    await field('#password', 'matkhau123');
    await page.evaluate('document.querySelector("#login-submit").click()');
  }

  await register('0981234123', 'Shipper', true);
  await wait('Đăng ký thành công');
  assert.equal(await page.evaluate(visibleText(SUCCESS)), true);
  assert.equal(await page.evaluate(`(() => { const a = document.querySelector('#join-group'); return [a.href, a.target, a.rel, a.textContent.trim()].join('|'); })()`),
    'https://www.facebook.com/groups/11local|_blank|noopener noreferrer|Tham gia nhóm Facebook');
  await shot('04-thanh-cong-shipper');
  await page.evaluate('window.earlySignOut()');
  await signIn('0981234123');
  await wait('Đăng ký thành công');
  assert.equal(await page.evaluate(visibleText(SUCCESS)), true);
  await page.evaluate('window.earlySignOut()');
  await wait('Chào mừng bạn trở lại');
  await page.evaluate('document.querySelector("#app header button").click()');
  await register('0989234123', 'Chủ quán');
  await wait('Bạn có muốn đưa thông tin quán lên ngay bây giờ không?');
  await shot('05-hoi-thong-tin-quan');
  await click('Không, để sau');
  await wait('Đăng ký thành công');
  assert.equal(await page.evaluate(visibleText(SUCCESS)), true);
  await shot('04b-thanh-cong-chu-quan');
  await page.evaluate('window.earlySignOut()');
  await signIn('0989234123');
  await wait('Hồ sơ cửa hàng');
  await page.waitFor('document.querySelector("#shop-name").disabled === false', 'shop profile loaded');
  await shot('06-ho-so-quan');
  await field('#shop-name', 'Quán Bếp Nhà');
  await field('#shop-phone', '0989234123');
  await field('#shop-address', '12 Đường Hoàng Đình Giong');
  await field('#shop-area', '10000000-0000-4000-8000-000000000001');
  await page.evaluate('document.querySelector("#shop-gps").click()');
  await wait('Vị trí lấy hàng');
  await page.evaluate('document.querySelector("#location-get").click()');
  await page.waitFor('document.querySelector("#location-confirm").getAttribute("aria-disabled") !== "true"', 'pickup available');
  await page.evaluate('document.querySelector("#location-confirm").click()');
  await page.waitFor('document.querySelector("#shop-name").value === "Quán Bếp Nhà"', 'draft kept across pickup screen');
  await page.evaluate('document.querySelector("#shop-save").click()');
  await wait('Đã lưu hồ sơ');
  await page.evaluate('document.querySelector("#shop-complete").click()');
  await wait('Chưa có món');
  await shot('07-menu-rong');
  await click('Thêm món');
  await wait('Món mới');
  await field('#dish-name', 'Cơm rang trứng');
  await field('#price', '35000');
  await field('#category', '10000000-0000-4000-8000-000000000002');
  await page.evaluate(`(() => {
    const transfer = new DataTransfer();
    transfer.items.add(new File([Uint8Array.from(atob(${JSON.stringify(photo)}), c => c.charCodeAt(0))], 'mon.png', { type: 'image/png' }));
    document.querySelector('#image').files = transfer.files;
  })()`);
  await page.evaluate('document.querySelector("form").requestSubmit()');
  await wait('Cơm rang trứng');
  await page.waitFor('document.querySelector(".dish-thumb img, img.dish-thumb")?.naturalWidth > 0', 'dish image loaded');
  await shot('08-menu-co-mon');
  await click('Sửa');
  await field('#dish-name', 'Cơm rang gà');
  await click('Lưu thay đổi');
  await wait('Cơm rang gà');
  await click('Ẩn');
  await wait('Đang ẩn');
  await click('Hiện');
  await wait('Đang hiện');
  await page.evaluate('window.confirm = () => false');
  await click('Xóa');
  await wait('Cơm rang gà');
  await page.evaluate('window.confirm = () => true');
  await click('Xóa');
  await wait('Chưa có món');
  await click('Hoàn tất');
  await wait('Đăng ký thành công');
  await page.evaluate('window.earlySignOut()');
  await signIn('0989234123');
  await wait('Chưa có món');
  assert.deepEqual(page.problems, []);
});
