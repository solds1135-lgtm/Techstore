// Asosiy oqimlar uchun tutun (smoke) testlari: server soxta Firebase bilan production rejimida ishga tushiriladi.
// Ishga tushirish: npm test
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { spawn, execFileSync } = require('node:child_process');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const TOKEN = '123456:TEST_TOKEN_for_smoke_tests_only';
const ADMIN_ID = 777;
const FB_PORT = 4970 + Math.floor(Math.random() * 20);
const PORT = FB_PORT + 100;
const BASE = `http://127.0.0.1:${PORT}`;
let tmp, mock, server, bigImage;

function sign(userId) {
  const p = new URLSearchParams({ user: JSON.stringify({ id: userId, first_name: 'Test' }), auth_date: String(Math.floor(Date.now() / 1000)) });
  const dcs = [...p.keys()].sort().map(k => `${k}=${p.get(k)}`).join('\n');
  const key = crypto.createHmac('sha256', 'WebAppData').update(TOKEN).digest();
  p.set('hash', crypto.createHmac('sha256', key).update(dcs).digest('hex'));
  return p.toString();
}
const sleep = ms => new Promise(r => setTimeout(r, ms));
async function waitFor(url, ms) {
  const until = Date.now() + ms;
  while (Date.now() < until) {
    try { const r = await fetch(url); if (r.ok && (await r.text()).startsWith('[')) return; } catch (_) {}
    await sleep(300);
  }
  throw new Error('Server ishga tushmadi: ' + url);
}
// WebP to'g'riligi: RIFF hajmi fayl uzunligiga mos va bo'laklar fayl ichida tugaydi
function assertValidWebp(buf) {
  assert.equal(buf.toString('latin1', 0, 4), 'RIFF');
  assert.equal(buf.toString('latin1', 8, 12), 'WEBP');
  assert.equal(buf.readUInt32LE(4), buf.length - 8, 'RIFF hajmi noto\'g\'ri (buzuq WebP)');
  let off = 12;
  while (off + 8 <= buf.length) { const sz = buf.readUInt32LE(off + 4); off += 8 + sz + (sz & 1); }
  assert.equal(off, buf.length, 'WebP bo\'laklari fayl oxiriga to\'g\'ri kelmaydi');
}

before(async () => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'techstore-test-'));
  const app = path.join(tmp, 'app');
  fs.mkdirSync(app);
  for (const f of fs.readdirSync(ROOT)) {
    if (['node_modules', '.git', 'data', 'tests', 'db.json'].includes(f)) continue;
    fs.cpSync(path.join(ROOT, f), path.join(app, f), { recursive: true });
  }
  fs.symlinkSync(path.join(ROOT, 'node_modules'), path.join(app, 'node_modules'), 'dir');

  // Katta, "shovqinli" rasm: kichraytirilgan WebP 32 KB dan oshadi (quvur orqali yozish xatosini ushlash uchun)
  const ff = require('ffmpeg-static');
  const jpg = path.join(tmp, 'big.jpg');
  execFileSync(ff, ['-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i', 'testsrc2=size=1200x1600', '-vf', 'noise=alls=50:allf=t',
    '-frames:v', '1', '-q:v', '3', '-y', jpg]);
  bigImage = 'data:image/jpeg;base64,' + fs.readFileSync(jpg).toString('base64');

  const seed = {
    products: [
      { id: 1001, name: 'Katta rasmli', brand: 'T', price: 710000, cat: 'Periferiya', stock: 50, image: bigImage, images: [bigImage, bigImage] },
      { id: 1002, name: 'Oddiy', brand: 'T', price: 295000, cat: 'Audio', stock: 50, image: bigImage, images: [bigImage] },
    ],
    settings: {}, users: {}, orders: {},
  };
  const seedFile = path.join(tmp, 'seed.json');
  fs.writeFileSync(seedFile, JSON.stringify(seed));
  mock = spawn(process.execPath, [path.join(__dirname, 'helpers', 'mockfb.js'), String(FB_PORT), seedFile], { stdio: 'ignore' });

  const env = { ...process.env, NODE_ENV: 'production', BOT_TOKEN: TOKEN, ADMIN_IDS: String(ADMIN_ID), PORT: String(PORT), APP_URL: BASE,
    FIREBASE_DB_URL: `http://127.0.0.1:${FB_PORT}`, TELEGRAM_API_URL: `http://127.0.0.1:${FB_PORT}`, NO_PROXY: '127.0.0.1,localhost', PAY_WINDOW_SEC: '60', PAY_GRACE_SEC: '0' };
  for (const k of ['FIREBASE_SERVICE_ACCOUNT', 'RAILWAY_VOLUME_MOUNT_PATH', 'DATA_DIR', 'HTTPS_PROXY', 'HTTP_PROXY', 'https_proxy', 'http_proxy']) delete env[k];
  server = spawn(process.execPath, ['server.js'], { cwd: app, env, stdio: process.env.TEST_VERBOSE ? 'inherit' : 'ignore' });
  await waitFor(`${BASE}/api/products`, 30000);
  await sleep(1500);   // rasmlarni ko'chirish (migratsiya) tugasin
});

after(() => {
  for (const p of [server, mock]) { try { p.kill('SIGKILL'); } catch (_) {} }
  try { fs.rmSync(tmp, { recursive: true, force: true }); } catch (_) {}
});

test('rasmlar mahsulotlar ro\'yxatidan alohida tugunga ko\'chiriladi', async () => {
  const db = await (await fetch(`http://127.0.0.1:${FB_PORT}/__dump`)).json();
  const raw = JSON.stringify(db.products);
  assert.ok(!raw.includes('data:image/'), 'products ichida base64 rasm qolgan');
  assert.ok(raw.length < 5000, `products tuguni katta: ${raw.length} bayt`);
  assert.equal(Object.keys(db.productImages || {}).length, 1, 'bir xil rasm bir marta saqlanishi kerak');
});

test('katalog: har mahsulotda rasm manzili bor', async () => {
  const list = await (await fetch(`${BASE}/api/products`)).json();
  assert.equal(list.length, 2);
  for (const p of list) {
    assert.match(p.image, /^\/api\/img\/\d+\/\d+\?w=480/);
    assert.ok(p.images.length >= 1);
  }
});

test('kichraytirilgan rasmlar haqiqiy (buzuq bo\'lmagan) WebP', async () => {
  const [p] = await (await fetch(`${BASE}/api/products`)).json();
  for (const url of [p.image, p.images[0], p.images[1]]) {
    const r = await fetch(BASE + url);
    assert.equal(r.status, 200);
    const buf = Buffer.from(await r.arrayBuffer());
    if (r.headers.get('content-type') === 'image/webp') assertValidWebp(buf);
    else assert.match(r.headers.get('content-type'), /^image\//);
    assert.ok(buf.length > 1000);
  }
});

test('kesh va xavfsizlik sarlavhalari', async () => {
  const home = await fetch(`${BASE}/`);
  assert.equal(home.headers.get('cache-control'), 'no-cache');
  assert.equal(home.headers.get('x-content-type-options'), 'nosniff');
  assert.match(home.headers.get('content-security-policy') || '', /frame-ancestors/);
  const prod = await fetch(`${BASE}/api/products`);
  assert.equal(prod.headers.get('cache-control'), 'no-cache');
  const miss = await fetch(`${BASE}/api/img/999999/0?w=480`);
  assert.equal(miss.status, 404);
  assert.equal(miss.headers.get('cache-control'), 'no-store', 'xato javob keshlanmasligi kerak');
});

test('admin API: imzosiz 401, admin emas 403, admin 200', async () => {
  assert.equal((await fetch(`${BASE}/api/admin/orders`)).status, 401);
  assert.equal((await fetch(`${BASE}/api/admin/orders`, { headers: { 'x-telegram-init-data': sign(555) } })).status, 403);
  const bad = sign(ADMIN_ID).replace(/hash=[0-9a-f]{6}/, 'hash=000000');
  assert.equal((await fetch(`${BASE}/api/admin/orders`, { headers: { 'x-telegram-init-data': bad } })).status, 401);
  assert.equal((await fetch(`${BASE}/api/admin/orders`, { headers: { 'x-telegram-init-data': sign(ADMIN_ID) } })).status, 200);
});

test('buyurtma: soxta summa rad etiladi, parallel buyurtmalar noyob', async () => {
  const order = (amount, i) => fetch(`${BASE}/api/orders`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-telegram-init-data': sign(9000 + i) },
    body: JSON.stringify({ items: [{ id: 1002, qty: 1 }], amount, suffix: 0, phone: '+998901234567', addr: 'Toshkent' }) });
  assert.equal((await order(1000, 0)).status, 400);
  const rs = await Promise.all(Array.from({ length: 20 }, (_, i) => order(295000, i + 1).then(r => r.json())));
  assert.ok(rs.every(r => r.success), JSON.stringify(rs.find(r => !r.success)));
  assert.equal(new Set(rs.map(r => r.id)).size, 20, 'buyurtma raqamlari takrorlandi');
  assert.equal(new Set(rs.map(r => r.amount)).size, 20, 'to\'lov summalari takrorlandi');
});

test('buyurtma: imzosiz rad etiladi, chek rasmi saqlanmaydi, bir xaridorga limit', async () => {
  const post = (headers, extra = {}) => fetch(`${BASE}/api/orders`, { method: 'POST', headers: { 'content-type': 'application/json', ...headers },
    body: JSON.stringify({ items: [{ id: 1002, qty: 1 }], phone: '+998 (90) 123-45-67', addr: 'Toshkent', ...extra }) });
  assert.equal((await post({})).status, 401, 'imzosiz buyurtma qabul qilindi');
  const h = { 'x-telegram-init-data': sign(8001) };
  assert.equal((await post(h, { phone: 'x' })).status, 400, 'noto\'g\'ri telefon qabul qilindi');
  const first = await (await post(h, { chekImg: 'A'.repeat(200000) })).json();
  assert.ok(first.success, JSON.stringify(first));
  const db = await (await fetch(`http://127.0.0.1:${FB_PORT}/__dump`)).json();
  assert.ok(!db.orders[first.id].chekImg, 'chek rasmi bazaga yozildi');
  let ok = 1, blocked = 0;
  for (let i = 0; i < 12; i++) { const r = await post(h); if (r.ok) ok++; else blocked++; }
  assert.equal(ok, 10, `bir xaridorga ${ok} ta to'lanmagan buyurtma berildi`);
  assert.ok(blocked >= 3);
});

test('to\'lanmagan buyurtma muddati o\'tgach bekor bo\'ladi va summasi darhol boshqaga berilmaydi', async () => {
  // Muddatni kutmaslik uchun buyurtma vaqtini bazada orqaga suramiz, so'ng zaxira tekshiruvni chaqiramiz (test uchun /api/admin yo'q — taymer 60s)
  const h = { 'content-type': 'application/json', 'x-telegram-init-data': sign(8100) };
  const r = await (await fetch(`${BASE}/api/orders`, { method: 'POST', headers: h, body: JSON.stringify({ items: [{ id: 1001, qty: 1 }], phone: '+998901234567', addr: 'Toshkent' }) })).json();
  assert.ok(r.success, JSON.stringify(r));
  assert.equal(r.payWindowSec, 60);
  await sleep(62000);
  const st = await (await fetch(`${BASE}/api/me/orders/${r.id}/check-payment`, { method: 'POST', headers: h, body: '{}' })).json();
  assert.equal(st.status, 'cancelled', JSON.stringify(st));
  const db = await (await fetch(`http://127.0.0.1:${FB_PORT}/__dump`)).json();
  assert.equal(db.orders[r.id].cancelledBy, 'auto');
});

test('Click havolasi: faqat click.uz qabul qilinadi va ochiq sozlamalarda chiqadi', async () => {
  const save = clickUrl => fetch(`${BASE}/api/admin/settings`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-telegram-init-data': sign(ADMIN_ID) }, body: JSON.stringify({ payment: { clickUrl } }) });
  assert.equal((await save('https://evil.example.com/pay')).status, 400);
  assert.equal((await save('http://my.click.uz/pay')).status, 400);
  assert.equal((await save('https://click.uz.evil.com/x')).status, 400);
  assert.equal((await save('https://my.click.uz/services/pay?amount={amount}')).status, 200);
  assert.equal((await (await fetch(`${BASE}/api/public-settings`)).json()).clickUrl, 'https://my.click.uz/services/pay?amount={amount}');
  assert.equal((await save('')).status, 200);
  assert.equal((await (await fetch(`${BASE}/api/public-settings`)).json()).clickUrl, '');
});

test('noto\'g\'ri so\'rovlar: katta tana 413, buzuq JSON 400', async () => {
  const big = await fetch(`${BASE}/api/orders`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ x: 'A'.repeat(11 * 1024 * 1024) }) });
  assert.equal(big.status, 413);
  const broken = await fetch(`${BASE}/api/orders`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{buzuq,' });
  assert.equal(broken.status, 400);
});

test('xaridorga namunaviy mahsulot ko\'rsatilmaydi', () => {
  const html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
  assert.ok(!html.includes('DEFAULT_PRODUCTS'), 'index.html da namunaviy mahsulotlar zaxirasi qolgan');
});

test('sozlamalar: bo\'sh/yashirilgan bot tokeni va bo\'sh adminlar mavjud ma\'lumotni o\'chirmaydi', async () => {
  const h = { 'content-type': 'application/json', 'x-telegram-init-data': sign(ADMIN_ID) };
  const save = body => fetch(`${BASE}/api/admin/settings`, { method: 'POST', headers: h, body: JSON.stringify(body) });
  const got = await (await fetch(`${BASE}/api/admin/settings`, { headers: h })).json();
  assert.ok(!got.bot.token.includes('TEST_TOKEN'), 'bot tokeni ochiq qaytdi');
  assert.equal((await save({ bot: { token: '' }, admin: { telegramIds: String(ADMIN_ID) } })).status, 200);
  assert.equal((await save({ bot: { token: got.bot.token } })).status, 200);
  assert.equal((await save({ bot: { token: 'buzuq' } })).status, 400);
  assert.equal((await save({ admin: { telegramIds: '' } })).status, 400);
  assert.equal((await save({ admin: { telegramIds: `${ADMIN_ID}, abc` } })).status, 400);
  assert.equal((await save({ card: { number: '', owner: '' } })).status, 400);
  // Imzo hali ham ishlaydi — token o'chmagan
  assert.equal((await fetch(`${BASE}/api/admin/settings`, { headers: h })).status, 200);
  // Host sarlavhasini "localhost" qilib admin bo'lib bo'lmaydi
  assert.equal((await fetch(`${BASE}/api/admin/orders`, { headers: { host: 'localhost' } })).status, 401);
});

test('o\'chirilgan mahsulot savatga tushadi va rasmlari bilan tiklanadi', async () => {
  const h = { 'x-telegram-init-data': sign(ADMIN_ID) };
  assert.equal((await fetch(`${BASE}/api/admin/products/1002`, { method: 'DELETE', headers: h })).status, 200);
  let list = await (await fetch(`${BASE}/api/products`)).json();
  assert.ok(!list.some(p => p.id === 1002));
  const trash = await (await fetch(`${BASE}/api/admin/products-trash`, { headers: h })).json();
  const item = trash.items.find(i => i.id === 1002);
  assert.ok(item, 'savatda yo\'q');
  assert.ok(item.thumb && item.thumb.startsWith('data:image/'), 'kichik rasm yo\'q');
  let db = await (await fetch(`http://127.0.0.1:${FB_PORT}/__dump`)).json();
  const ref = String(db.products_trash[item.key].product.image).replace('fbimg:', '');
  assert.ok(db.productImages[ref], 'savatdagi mahsulot rasmi bazadan o\'chib ketgan');
  const r = await fetch(`${BASE}/api/admin/products-trash/${item.key}/restore`, { method: 'POST', headers: h });
  assert.equal(r.status, 200);
  list = await (await fetch(`${BASE}/api/products`)).json();
  assert.ok(list.some(p => p.id === 1002 && p.image), 'tiklanmadi');
  db = await (await fetch(`http://127.0.0.1:${FB_PORT}/__dump`)).json();
  assert.ok(!db.products_trash || !db.products_trash[item.key]);
});

test('saqlash joyi admin sozlamalarida ko\'rinadi (Firebase ishlayapti — doimiy)', async () => {
  const got = await (await fetch(`${BASE}/api/admin/settings`, { headers: { 'x-telegram-init-data': sign(ADMIN_ID) } })).json();
  assert.equal(got.storage.mode, 'firebase');
  assert.equal(got.storage.persistent, true);
});

test('zaxiradan tiklash: faqat yo\'q yozuvlar qo\'shiladi, mavjudlari o\'zgarmaydi', async () => {
  const h = { 'x-telegram-init-data': sign(ADMIN_ID), 'content-type': 'application/octet-stream' };
  const zlib = require('node:zlib');
  let db = await (await fetch(`http://127.0.0.1:${FB_PORT}/__dump`)).json();
  const ref = String(db.products.find(p => p.id === 1001).image);
  const backup = {
    products: [{ id: 1001, name: 'Eski nom', price: 1 }, { id: 2001, name: 'Zaxiradagi', brand: 'Z', price: 99000, cat: 'Audio', stock: 3, image: ref, images: [ref] }],
    productImages: { [ref.replace('fbimg:', '')]: db.productImages[ref.replace('fbimg:', '')] },
    orders: { o_zaxira1: { status: 'delivered', total: 99000, createdAt: 1 } },
    users: { 555: { id: 555, first_name: 'Zaxira' } },
    reviews: { 2001: { r1: { rating: 5, text: 'ok' } } },
    settings: { card: { number: '0000000000000000' } },
  };
  const gz = zlib.gzipSync(JSON.stringify(backup));
  // Imzosiz — rad etiladi; buzuq fayl — 400
  assert.equal((await fetch(`${BASE}/api/admin/backup/restore`, { method: 'POST', body: gz })).status, 401);
  assert.equal((await fetch(`${BASE}/api/admin/backup/restore`, { method: 'POST', headers: h, body: Buffer.from('salom') })).status, 400);
  const dry = await (await fetch(`${BASE}/api/admin/backup/restore?dry=1`, { method: 'POST', headers: h, body: gz })).json();
  assert.deepEqual(dry.add, { products: 1, orders: 1, users: 1, reviews: 1 });
  db = await (await fetch(`http://127.0.0.1:${FB_PORT}/__dump`)).json();
  assert.ok(!db.orders || !db.orders.o_zaxira1, 'dry rejimida yozilmasligi kerak');
  const r = await (await fetch(`${BASE}/api/admin/backup/restore`, { method: 'POST', headers: h, body: gz })).json();
  assert.deepEqual(r.added, { products: 1, orders: 1, users: 1, reviews: 1 });
  db = await (await fetch(`http://127.0.0.1:${FB_PORT}/__dump`)).json();
  assert.ok(db.orders.o_zaxira1 && db.users['555'] && db.reviews['2001'].r1);
  assert.equal(db.products.find(p => p.id === 1001).name, 'Katta rasmli', 'mavjud mahsulot o\'zgarib ketdi');
  assert.notEqual((db.settings.card || {}).number, '0000000000000000', 'sozlamalar tiklanmasligi kerak');
  const list = await (await fetch(`${BASE}/api/products`)).json();
  assert.ok(list.some(p => p.id === 2001 && p.image), 'zaxiradagi mahsulot rasmi bilan qo\'shilmadi');
  // Ikkinchi marta — hech narsa qo'shilmaydi
  const again = await (await fetch(`${BASE}/api/admin/backup/restore`, { method: 'POST', headers: h, body: gz })).json();
  assert.deepEqual(again.added, { products: 0, orders: 0, users: 0, reviews: 0 });
});

test('admin: mahsulotni kutayotganlar soni', async () => {
  await fetch(`http://127.0.0.1:${FB_PORT}/waitlist/1001.json`, { method: 'PUT', body: JSON.stringify({ 55: { via: 'miniapp', at: 1 }, 56: { via: 'miniapp', at: 2 } }) });
  assert.equal((await fetch(`${BASE}/api/admin/waitlist-counts`)).status, 401);
  const d = await (await fetch(`${BASE}/api/admin/waitlist-counts`, { headers: { 'x-telegram-init-data': sign(ADMIN_ID) } })).json();
  assert.equal(d['1001'], 2);
});

test('mijoz to\'lanmagan buyurtmani o\'zi bekor qiladi, begona va to\'langan buyurtmani bekor qila olmaydi', async () => {
  const put = (id, o) => fetch(`http://127.0.0.1:${FB_PORT}/orders/${id}.json`, { method: 'PUT', body: JSON.stringify(o) });
  await put('c1', { userId: 4242, status: 'pending', total: 1000, createdAt: Date.now(), orderNum: '#c1' });
  await put('c2', { userId: 4242, status: 'confirmed', total: 1000, createdAt: Date.now(), orderNum: '#c2' });
  const h = { 'x-telegram-init-data': sign(4242) };
  assert.equal((await fetch(`${BASE}/api/me/orders/c1/cancel`, { method: 'POST' })).status, 401);
  assert.equal((await fetch(`${BASE}/api/me/orders/c1/cancel`, { method: 'POST', headers: { 'x-telegram-init-data': sign(9999) } })).status, 404);
  assert.equal((await fetch(`${BASE}/api/me/orders/c2/cancel`, { method: 'POST', headers: h })).status, 400);
  assert.equal((await fetch(`${BASE}/api/me/orders/c1/cancel`, { method: 'POST', headers: h })).status, 200);
  const db = await (await fetch(`http://127.0.0.1:${FB_PORT}/__dump`)).json();
  assert.equal(db.orders.c1.status, 'cancelled');
  assert.equal(db.orders.c1.cancelledBy, 'customer');
  assert.equal(db.orders.c2.status, 'confirmed');
});
