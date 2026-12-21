const express = require('express');
const path = require('path');
const TelegramBot = require('node-telegram-bot-api');
const { createBotFeatures } = require('./bot-features');
const crypto = require('crypto');
const fs = require('fs');
const compression = require('compression');
const zlib = require('zlib');
const { createAssistant, CATEGORY_ENUM } = require('./assistant');
const PRODUCT_TYPES = require('./product-types');
const { createModel3D } = require('./model3d');
const bts = require('./bts');
const { createPayWatch, encrypt: secretEncrypt, decrypt: secretDecrypt } = require('./paywatch');

// ===== DO'KON (PLATFORMA) REJIMI =====
// SHOP_ID bo'sh — bu asosiy do'kon (TechStore) va platforma. SHOP_ID berilgan bo'lsa — bu server platformada
// ochilgan boshqa do'konning alohida jarayoni: ma'lumotlari bazaning shops/<id> bo'limida, o'z boti bilan.
const SHOP_ID = String(process.env.SHOP_ID || '').trim();
const IS_TENANT = !!SHOP_ID;
const SHOP_NAME = String(process.env.SHOP_NAME || 'TechStore').slice(0, 60);
const SHOP_PLAN = IS_TENANT ? (process.env.SHOP_PLAN || 'start') : 'main';
const { PLAN_FEATURES, PLAN_LIMITS } = require('./plans');
function hasFeature(f) { return !IS_TENANT || (PLAN_FEATURES[SHOP_PLAN] || []).includes(f); }
const LOCAL_BASE = process.env.SHOP_LOCAL_DIR || __dirname;

// ===== SAQLASH JOYI =====
// Railway'da Volume (doimiy disk) ulangan bo'lsa, barcha ma'lumotlar o'sha yerda saqlanadi va
// deploy'da o'chmaydi. Aks holda Firebase ishlatiladi; Firebase ham ishlamasa — vaqtinchalik fayl.
const VOLUME_DIR = process.env.RAILWAY_VOLUME_MOUNT_PATH || process.env.DATA_DIR || '';
const REPO_DB_FILE = path.join(LOCAL_BASE, 'db.json');
const DB_FILE = VOLUME_DIR ? path.join(VOLUME_DIR, 'db.json') : REPO_DB_FILE;
let storageMode = VOLUME_DIR ? 'volume' : 'firebase'; // 'volume' | 'firebase' | 'ephemeral'
let storageError = '';

function getStorageInfo() {
  return { mode: storageMode, persistent: storageMode !== 'ephemeral', error: storageError, volume: VOLUME_DIR || null,
    secured: storageMode !== 'firebase' || !!fbServiceAccount() || (IS_TENANT && process.env.FIREBASE_SCOPED === '1'), authError: fbAuthError || '' };
}

function switchToLocalStorage(reason) {
  if (storageMode !== 'firebase') return;
  storageMode = 'ephemeral';
  storageError = reason;
  console.error(`❌ Firebase'ga yozib bo'lmadi (${reason}). Ma'lumotlar vaqtinchalik faylda saqlanadi va deploy'da O'CHADI! Railway'da Volume ulang yoki Firebase qoidalarini tuzating.`);
}

// Railway'da (production) "localhost" imtiyozlari hech qachon ishlamasin — Host sarlavhasi soxtalashtirilishi mumkin
const IS_PROD = !!(process.env.RAILWAY_ENVIRONMENT || process.env.RAILWAY_PROJECT_ID || process.env.NODE_ENV === 'production');
// Host sarlavhasini mijoz o'zi yozadi — shuning uchun ulanishning o'zi ham shu kompyuterdan (loopback) bo'lishi shart
const isLoopback = (a) => { a = String(a || ''); return a === '::1' || a === '127.0.0.1' || a === '::ffff:127.0.0.1'; };
const isLocalReq = (req) => !IS_PROD && (req.hostname === 'localhost' || req.hostname === '127.0.0.1')
  && isLoopback(req.socket && req.socket.remoteAddress) && !req.headers['x-forwarded-for'];

// ===== SERVER CRASH BO'LMASIN =====
// Kutilmagan xatodan keyin jarayon noaniq holatda qolmasin: logga yozib chiqamiz — Railway (yoki platforma)
// serverni qayta ishga tushiradi. Promise xatolari (unhandledRejection) faqat logga yoziladi.
// Muhim, lekin so'rovni to'xtatmaydigan amal xatosi — jim yutilmasin, logda iz qolsin
const logFail = ctx => e => console.warn(`⚠️ ${ctx}:`, (e && e.message) || e);
process.on('uncaughtException', (err) => {
  console.error('❌ uncaughtException — server qayta ishga tushiriladi:', err && err.stack || err);
  setTimeout(() => process.exit(1), 300).unref();
});
process.on('unhandledRejection', (reason) => {
  console.error('⚠️ unhandledRejection:', reason);
});

const app = express();
// async route xatolari Express 4'da so'rovni "osilib" qoldirmasin: rad etilgan promise → next(err) → 500 javob
for (const m of ['get', 'post', 'put', 'delete', 'patch', 'all']) {
  const orig = app[m].bind(app);
  app[m] = (route, ...handlers) => {
    if (!handlers.length) return orig(route);   // app.get('sozlama')
    return orig(route, ...handlers.map(h => (typeof h === 'function' && h.length < 4 ? function (req, res, next) {
      try { const r = h(req, res, next); if (r && typeof r.catch === 'function') r.catch(next); return r; } catch (e) { next(e); }
    } : h)));
  };
}
const PORT = process.env.PORT || 3000;

// ===== DATABASE CONFIGURATION =====
const DB_URL = (process.env.FIREBASE_DB_URL || "https://techstore-7018f-default-rtdb.firebaseio.com").replace(/\/+$/, '');

// Firebase'ga kalit bilan ulanish: Railway Variables'da FIREBASE_SERVICE_ACCOUNT — Firebase Console →
// Project settings → Service accounts → "Generate new private key" faylining to'liq matni (JSON yoki base64).
// Kalit bo'lsa, bazaning qoidalarini {".read": false, ".write": false} qilib yopish mumkin — server baribir ishlaydi.
let fbSaCache, fbToken = { value: '', exp: 0 }, fbAuthError = '';
function fbServiceAccount() {
  if (fbSaCache !== undefined) return fbSaCache;
  fbSaCache = null;
  let raw = String(process.env.FIREBASE_SERVICE_ACCOUNT || '').trim();
  if (!raw) return null;
  try {
    if (!raw.startsWith('{')) raw = Buffer.from(raw, 'base64').toString('utf8');
    const sa = JSON.parse(raw);
    if (!sa.client_email || !sa.private_key) throw new Error('client_email yoki private_key yo\'q');
    sa.private_key = String(sa.private_key).replace(/\\n/g, '\n');
    fbSaCache = sa;
  } catch (e) {
    fbAuthError = 'FIREBASE_SERVICE_ACCOUNT noto\'g\'ri: ' + e.message;
    console.error('❌ ' + fbAuthError);
  }
  return fbSaCache;
}
async function fbAccessToken() {
  const sa = fbServiceAccount();
  if (!sa) return '';
  if (fbToken.value && Date.now() < fbToken.exp) return fbToken.value;
  const now = Math.floor(Date.now() / 1000);
  const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
  const unsigned = `${b64({ alg: 'RS256', typ: 'JWT' })}.${b64({
    iss: sa.client_email, aud: sa.token_uri || 'https://oauth2.googleapis.com/token', iat: now, exp: now + 3600,
    scope: 'https://www.googleapis.com/auth/userinfo.email https://www.googleapis.com/auth/firebase.database',
  })}`;
  const sig = crypto.createSign('RSA-SHA256').update(unsigned).sign(sa.private_key).toString('base64url');
  const r = await fetch(sa.token_uri || 'https://oauth2.googleapis.com/token', {
    method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion: `${unsigned}.${sig}` }),
    signal: AbortSignal.timeout(15000),
  });
  const d = await r.json().catch(() => ({}));
  if (!r.ok || !d.access_token) {
    fbAuthError = `Firebase token olinmadi: ${d.error_description || d.error || 'HTTP ' + r.status}`;
    throw new Error(fbAuthError);
  }
  fbAuthError = '';
  fbToken = { value: d.access_token, exp: Date.now() + Math.max(60, (Number(d.expires_in) || 3600) - 300) * 1000 };
  return fbToken.value;
}
// Bazaga so'rov manzili (kalit bo'lsa — access_token bilan)
// Baza yo'li faqat oddiy kalitlardan iborat bo'lsin: "orders/../../platform" kabi yo'l URL'da
// normallashtirilib boshqa bo'limga (masalan, platformadagi boshqa do'konning yoki asosiy do'konning
// ma'lumotiga) olib chiqmasin. Firebase kalitlarida . # $ [ ] baribir taqiqlangan.
function assertDbPath(pth) {
  const str = String(pth ?? '');
  if (!str) return;
  for (const seg of str.split('/')) {
    if (!seg || /[.#$\[\]?%\\\x00-\x1f]/.test(seg)) throw Object.assign(new Error("Noto'g'ri baza yo'li"), { badPath: true });
  }
}
// Cheklangan kalit (FIREBASE_SCOPED=1, platforma beradi): do'kon jarayonida xizmat kaliti bo'lmaydi.
// Asosiy jarayon har soatda faqat shu do'kon uchun "custom token" (claim: shop=<id>) imzolab beradi,
// do'kon uni Firebase Auth orqali ID tokenga almashtiradi. Baza qoidalari shu claim bo'yicha faqat
// shops/<id> bo'limini ochadi — do'kon jarayoni buzilsa ham boshqa do'konlar va asosiy ma'lumot himoyada.
const FB_SCOPED = IS_TENANT && process.env.FIREBASE_SCOPED === '1';
const fbScoped = { value: '', exp: 0, inflight: null };
function askParentCustomToken() {
  return new Promise((resolve, reject) => {
    if (!process.send) return reject(new Error("platforma bilan IPC yo'q"));
    const id = crypto.randomBytes(6).toString('hex');
    const on = (m) => {
      if (!m || m.type !== 'fbCustomToken' || m.id !== id) return;
      clearTimeout(timer); process.off('message', on);
      if (m.error) reject(new Error(m.error)); else resolve(m.token);
    };
    const timer = setTimeout(() => { process.off('message', on); reject(new Error('custom token kelmadi')); }, 15000);
    process.on('message', on);
    process.send({ type: 'fbCustomToken', id });
  });
}
function fbScopedToken() {
  if (fbScoped.value && Date.now() < fbScoped.exp) return Promise.resolve(fbScoped.value);
  if (!fbScoped.inflight) {
    fbScoped.inflight = (async () => {
      const ct = await askParentCustomToken();
      const r = await fetch(`https://identitytoolkit.googleapis.com/v1/accounts:signInWithCustomToken?key=${encodeURIComponent(process.env.FIREBASE_WEB_API_KEY || '')}`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ token: ct, returnSecureToken: true }), signal: AbortSignal.timeout(15000),
      });
      const d = await r.json().catch(() => ({}));
      if (!r.ok || !d.idToken) { fbAuthError = `Firebase ID token olinmadi: ${d.error?.message || 'HTTP ' + r.status}`; throw new Error(fbAuthError); }
      fbAuthError = '';
      fbScoped.value = d.idToken;
      fbScoped.exp = Date.now() + Math.max(60, (Number(d.expiresIn) || 3600) - 300) * 1000;
      return d.idToken;
    })().finally(() => { fbScoped.inflight = null; });
  }
  return fbScoped.inflight;
}
async function fbUrl(pth) {
  assertDbPath(pth);
  const full = [IS_TENANT ? `shops/${SHOP_ID}` : '', pth].filter(Boolean).join('/');
  const u = `${DB_URL}/${full}.json`;
  if (FB_SCOPED) return `${u}?auth=${encodeURIComponent(await fbScopedToken())}`;
  const t = await fbAccessToken();
  return t ? `${u}?access_token=${encodeURIComponent(t)}` : u;
}

// ===== MUTABLE SYSTEM SETTINGS =====
let BOT_TOKEN = process.env.BOT_TOKEN || "";
let ADMIN_IDS = (process.env.ADMIN_IDS || '').split(',').map(id => id.trim()).filter(Boolean);
// Click orqali to'lash havolasi (admin paneldan kiritiladi). Faqat click.uz manzillari qabul qilinadi.
let CLICK_URL = '';
function cleanClickUrl(v) {
  const raw = String(v || '').trim();
  if (!raw) return '';
  if (raw.length > 500) return null;
  let u;
  try { u = new URL(raw.replace(/\{amount\}/gi, '0')); } catch (_) { return null; }
  if (u.protocol !== 'https:' || !(u.hostname === 'click.uz' || u.hostname.endsWith('.click.uz'))) return null;
  return raw;
}
let CARD_NUMBER = process.env.CARD_NUMBER || (IS_TENANT ? '' : "9860 3501 4074 7741");
let CARD_OWNER = process.env.CARD_OWNER || (IS_TENANT ? '' : "Tojiboyev Jahongir");
let SHOP_CHANNEL = (process.env.SHOP_CHANNEL || '').replace(/^@/, '');
let SHOP_AUTOPOST = true;   // yangi mahsulot qo'shilganda kanalga avtomatik e'lon
let SHOP_INTRO = true;      // Mini App ochilganda kirish introsi (do'kon egasi o'chira oladi)
// Kategoriyalar: do'kon egasi o'z ro'yxatini kiritishi mumkin (bo'lmasa product-types.js dagi standart ro'yxat).
// CATEGORY_ENUM joyida o'zgartiriladi — yordamchi (AI) va mahsulot tekshiruvi ham shu ro'yxatni ko'radi.
const DEFAULT_CATEGORIES = [...CATEGORY_ENUM];
let SHOP_CATEGORIES = null;
// Do'kon dizayni (themes.css / themes.js): neon (standart), minimal, warm, bright + ixtiyoriy brend rangi
const THEME_IDS = ['neon', 'minimal', 'warm', 'bright', 'ice'];
let SHOP_THEME = { id: 'neon', accent: '' };
function cleanTheme(t) {
  if (!t || typeof t !== 'object') return null;
  const id = THEME_IDS.includes(t.id) ? t.id : null;
  if (!id) return null;
  const accent = /^#[0-9a-f]{6}$/i.test(String(t.accent || '')) ? String(t.accent).toUpperCase() : '';
  return { id, accent };
}
function cleanCategories(list) {
  if (!Array.isArray(list)) return null;
  const seen = new Set(), out = [];
  for (const c of list) {
    const s = String(c || '').replace(/[<>"`\\]/g, '').replace(/\s+/g, ' ').trim().slice(0, 40);
    if (s && s.toLowerCase() !== 'all' && !seen.has(s.toLowerCase())) { seen.add(s.toLowerCase()); out.push(s); }
    if (out.length >= 30) break;
  }
  return out.length ? out : null;
}
function applyCategories(list) {
  SHOP_CATEGORIES = cleanCategories(list);
  CATEGORY_ENUM.splice(0, CATEGORY_ENUM.length, ...(SHOP_CATEGORIES || DEFAULT_CATEGORIES));
}
// To'lovlar kanali: bank xabarlari shu kanalga tushadi, bot va yordamchi faqat shu kanalni kuzatib to'lovni tasdiqlaydi
let PAYMENT_CHANNEL = { id: String(process.env.PAYMENT_CHANNEL_ID || '').trim(), title: '' };
const seenChannels = new Map();   // botga kelgan kanallar (admin panelda tanlash uchun taklif)
// -1001234567890, 1234567890 → "1234567890" (Bot API va GramJS bir xil ko'rinishda solishtiriladi)
function chanKey(id) { return String(id || '').trim().replace(/^-100/, '').replace(/^-/, ''); }
function isPaymentChannel(id) { return !!PAYMENT_CHANNEL.id && chanKey(id) === chanKey(PAYMENT_CHANNEL.id); }
const APP_URL   = process.env.APP_URL
  || (process.env.RAILWAY_PUBLIC_DOMAIN ? `https://${process.env.RAILWAY_PUBLIC_DOMAIN}` : `https://your-app.railway.app`);

// Bot chatidagi pastki "Menu" tugmasini doim do'konning haqiqiy manziliga o'rnatamiz
// (BotFather'da eski/boshqa havola qolib ketgan bo'lsa ham ustidan yoziladi)
function setShopMenuButton(bot, chatId) {
  const form = {
    menu_button: JSON.stringify({ type: 'web_app', text: "🛍️ Do'kon", web_app: { url: APP_URL } })
  };
  if (chatId) form.chat_id = chatId;
  return bot.setChatMenuButton(form).catch(err => console.error('Menu tugmasini o\'rnatishda xato:', err.message));
}

const DEFAULT_PRODUCTS = [
  {id:1,  name:'iPhone 16 Pro Max',       brand:'Apple',   price:18500000, discount:15, emoji:'📱', image:'https://images.unsplash.com/photo-1695048133142-1a20484d2569?q=80&w=600&auto=format&fit=crop', images:['https://images.unsplash.com/photo-1695048133142-1a20484d2569?q=80&w=600&auto=format&fit=crop'], cat:'Telefonlar',    rating:4.9, reviews:248, desc:'Professional darajadagi kamera tizimi, A18 Pro chip va titan rama bilan jihozlangan.',      specs:[['Ekran','6.9 OLED'],['Protsessor','A18 Pro'],['Kamera','48MP Triple'],['Batareya','4685 mAh'],['Rang','Titanium']]},
  {id:2,  name:'Samsung Galaxy S25 Ultra',brand:'Samsung', price:15000000, discount:10, emoji:'📱', image:'https://images.unsplash.com/photo-1610945265064-0e34e5519bbf?q=80&w=600&auto=format&fit=crop', images:['https://images.unsplash.com/photo-1610945265064-0e34e5519bbf?q=80&w=600&auto=format&fit=crop'], cat:'Telefonlar',    rating:4.8, reviews:312, desc:'Snapdragon 8 Elite, 200MP kamera va S Pen bilan jihozlangan flagman smartfon.',            specs:[['Ekran','6.9 AMOLED'],['Protsessor','Snapdragon 8 Elite'],['Kamera','200MP'],['Batareya','5000 mAh'],['RAM','12GB']]},
  {id:3,  name:'MacBook Air M3',          brand:'Apple',   price:24000000, discount:0,  emoji:'💻', image:'https://images.unsplash.com/photo-1517336714731-489689fd1ca8?q=80&w=600&auto=format&fit=crop', images:['https://images.unsplash.com/photo-1517336714731-489689fd1ca8?q=80&w=600&auto=format&fit=crop'], cat:'Kompyuterlar', rating:4.8, reviews:183, desc:'Ultra-yengil korpus, M3 chip va 18 soatlik batareya muddati.',                              specs:[['Ekran','13.6 Liquid Retina'],['Chip','Apple M3'],['RAM','8GB'],['Xotira','256GB SSD'],['Og\'irlik','1.24 kg']]},
  {id:4,  name:'MacBook Pro M3 Pro',      brand:'Apple',   price:35000000, discount:5,  emoji:'💻', image:'https://images.unsplash.com/photo-1611186871348-b1ce696e52c9?q=80&w=600&auto=format&fit=crop', images:['https://images.unsplash.com/photo-1611186871348-b1ce696e52c9?q=80&w=600&auto=format&fit=crop'], cat:'Kompyuterlar', rating:4.9, reviews:97,  desc:'M3 Pro chip bilan professional darajadagi unumdorlik va Liquid Retina XDR displey.',        specs:[['Ekran','16 Liquid Retina XDR'],['Chip','Apple M3 Pro'],['RAM','18GB'],['Xotira','512GB SSD'],['Og\'irlik','2.14 kg']]},
  {id:5,  name:'iPad Pro M4 13"',         brand:'Apple',   price:18000000, discount:0,  emoji:'📱', image:'https://images.unsplash.com/photo-1544244015-0df4b3ffc6b0?q=80&w=600&auto=format&fit=crop', images:['https://images.unsplash.com/photo-1544244015-0df4b3ffc6b0?q=80&w=600&auto=format&fit=crop'], cat:'Kompyuterlar', rating:4.9, reviews:156, desc:'Eng nozik Apple qurilmasi, M4 chip va Ultra Retina XDR OLED displey.',                      specs:[['Ekran','13 Ultra Retina XDR'],['Chip','Apple M4'],['RAM','8GB'],['Xotira','256GB'],['Qalinlik','5.1mm']]},
  {id:6,  name:'Sony WH-1000XM5',         brand:'Sony',    price:3200000,  discount:20, emoji:'🎧', image:'https://images.unsplash.com/photo-1505740420928-5e560c06d30e?q=80&w=600&auto=format&fit=crop', images:['https://images.unsplash.com/photo-1505740420928-5e560c06d30e?q=80&w=600&auto=format&fit=crop'], cat:'Audio',        rating:4.7, reviews:412, desc:'Industry-leading shovqin o\'chirish texnologiyasi va 30 soatlik batareya.',                 specs:[['Tip','Over-ear'],['ANC','30dB'],['Batareya','30 soat'],['Ulanish','Bluetooth 5.2'],['Og\'irlik','250g']]},
  {id:7,  name:'AirPods Pro 2',           brand:'Apple',   price:2800000,  discount:0,  emoji:'🎧', image:'https://images.unsplash.com/photo-1588449668365-d15e397f6787?q=80&w=600&auto=format&fit=crop', images:['https://images.unsplash.com/photo-1588449668365-d15e397f6787?q=80&w=600&auto=format&fit=crop'], cat:'Audio',        rating:4.8, reviews:534, desc:'H2 chip, adaptiv shovqin bekor qilish va Spatial Audio texnologiyasi.',                    specs:[['Tip','In-ear'],['ANC','2x kuchli'],['Batareya','30 soat (quticha)'],['Ulanish','Bluetooth 5.3'],['Suv','IPX4']]},
  {id:8,  name:'Apple Watch Ultra 2',     brand:'Apple',   price:9800000,  discount:0,  emoji:'⌚', image:'https://images.unsplash.com/photo-1434494878577-86c23bcb06b9?q=80&w=600&auto=format&fit=crop', images:['https://images.unsplash.com/photo-1434494878577-86c23bcb06b9?q=80&w=600&auto=format&fit=crop'], cat:'Aksessuarlar', rating:4.9, reviews:96,  desc:'Ekstremal sharoitlar uchun mo\'ljallangan eng kuchli Apple Watch.',                         specs:[['Ekran','49mm OLED'],['Batareya','36 soat'],['Suv','100m'],['GPS','Dual frequency'],['Korpus','Titan']]},
  {id:9,  name:'Samsung Galaxy Watch 7',  brand:'Samsung', price:4200000,  discount:15, emoji:'⌚', image:'https://images.unsplash.com/photo-1523275335684-37898b6baf30?q=80&w=600&auto=format&fit=crop', images:['https://images.unsplash.com/photo-1523275335684-37898b6baf30?q=80&w=600&auto=format&fit=crop'], cat:'Aksessuarlar', rating:4.6, reviews:203, desc:'BioActive Sensor va AI salomatlik kuzatuvi bilan zamonaviy smartwatch.',                    specs:[['Ekran','1.3 AMOLED'],['Batareya','40 soat'],['Suv','5ATM'],['OS','Wear OS'],['Protsessor','Exynos W1000']]},
  {id:10, name:'PlayStation 5 Slim',      brand:'Sony',    price:8500000,  discount:0,  emoji:'🎮', image:'https://images.unsplash.com/photo-1606813907291-d86efa9b94db?q=80&w=600&auto=format&fit=crop', images:['https://images.unsplash.com/photo-1606813907291-d86efa9b94db?q=80&w=600&auto=format&fit=crop'], cat:'O\'yinlar',    rating:4.8, reviews:678, desc:'8K grafik, ultra-tez SSD va immersiv DualSense controller bilan yangi avlod konsol.',      specs:[['CPU','8-core AMD Zen 2'],['GPU','10.28 TFLOPS'],['RAM','16GB GDDR6'],['Xotira','1TB SSD'],['Optik','4K Blu-ray']]},
  {id:11, name:'DJI Mini 4 Pro',          brand:'DJI',     price:9000000,  discount:10, emoji:'🚁', image:'https://images.unsplash.com/photo-1508614589041-895b88991e3e?q=80&w=600&auto=format&fit=crop', images:['https://images.unsplash.com/photo-1508614589041-895b88991e3e?q=80&w=600&auto=format&fit=crop'], cat:'Dronlar',      rating:4.8, reviews:145, desc:'249g yengil, 4K/60fps video va omnidirectional obstacle sensing bilan professional dron.', specs:[['Video','4K/60fps HDR'],['Kamera','1/1.3" CMOS'],['Uchish','34 daqiqa'],['Masofa','20km'],['Og\'irlik','249g']]},
  {id:12, name:'GoPro Hero 13 Black',     brand:'GoPro',   price:4500000,  discount:0,  emoji:'📷', image:'https://images.unsplash.com/photo-1526170375885-4d8ecf77b99f?q=80&w=600&auto=format&fit=crop', images:['https://images.unsplash.com/photo-1526170375885-4d8ecf77b99f?q=80&w=600&auto=format&fit=crop'], cat:'Kameralar',    rating:4.7, reviews:289, desc:'5.3K video, HyperSmooth 6.0 va 13 metr chuqurlikda suv o\'tkazmasligi.',                  specs:[['Video','5.3K/60fps'],['Foto','24.7MP'],['Suv','13m'],['Batareya','Enduro'],['Og\'irlik','154g']]},
  {id:13, name:'Xiaomi 14 Ultra',         brand:'Xiaomi',  price:10500000, discount:12, emoji:'📱', image:'https://images.unsplash.com/photo-1598327105666-5b89351aff97?q=80&w=600&auto=format&fit=crop', images:['https://images.unsplash.com/photo-1598327105666-5b89351aff97?q=80&w=600&auto=format&fit=crop'], cat:'Telefonlar',    rating:4.7, reviews:267, desc:'Leica optikasi, Snapdragon 8 Gen 3 va 90W simsiz quvvatlash.',                             specs:[['Ekran','6.73 AMOLED'],['Protsessor','Snapdragon 8 Gen 3'],['Kamera','50MP Leica'],['Batareya','5000 mAh'],['Quvvatlash','90W']]},
  {id:14, name:'Samsung Galaxy Z Fold 6', brand:'Samsung', price:22000000, discount:8,  emoji:'📱', image:'https://images.unsplash.com/photo-1511707171634-5f897ff02aa9?q=80&w=600&auto=format&fit=crop', images:['https://images.unsplash.com/photo-1511707171634-5f897ff02aa9?q=80&w=600&auto=format&fit=crop'], cat:'Telefonlar',    rating:4.7, reviews:134, desc:'7.6" katlanadigan displey, S Pen qo\'llab-quvvatlash va titan korpus.',                   specs:[['Asosiy','7.6 AMOLED'],['Tashqi','6.3 AMOLED'],['Protsessor','Snapdragon 8 Gen 3'],['RAM','12GB'],['Batareya','4400 mAh']]},
  {id:15, name:'Dell XPS 15 OLED',        brand:'Dell',    price:22000000, discount:5,  emoji:'💻', image:'https://images.unsplash.com/photo-1593642632823-8f785ba67e45?q=80&w=600&auto=format&fit=crop', images:['https://images.unsplash.com/photo-1593642632823-8f785ba67e45?q=80&w=600&auto=format&fit=crop'], cat:'Kompyuterlar', rating:4.7, reviews:118, desc:'3.5K OLED touch displey, Intel Core i9 va RTX 4070 grafik karta bilan professional noutbuk.',specs:[['Ekran','15.6 3.5K OLED'],['Protsessor','Intel Core i9'],['RAM','32GB DDR5'],['Xotira','1TB SSD'],['GPU','RTX 4070']]},
  {id:16, name:'Bose QuietComfort 45',    brand:'Bose',    price:2500000,  discount:10, emoji:'🎧', image:'https://images.unsplash.com/photo-1546435770-a3e426bf472b?q=80&w=600&auto=format&fit=crop', images:['https://images.unsplash.com/photo-1546435770-a3e426bf472b?q=80&w=600&auto=format&fit=crop'], cat:'Audio',        rating:4.6, reviews:356, desc:'Dunyoga mashhur shovqin bekor qilish va 24 soatlik batareya.',                             specs:[['Tip','Over-ear'],['ANC','WorldClass'],['Batareya','24 soat'],['Ulanish','Bluetooth 5.1'],['Og\'irlik','238g']]},
  {id:17, name:'Apple TV 4K (3-avlod)',   brand:'Apple',   price:2200000,  discount:0,  emoji:'📺', image:'https://images.unsplash.com/photo-1593305841991-05c297ba4575?q=80&w=600&auto=format&fit=crop', images:['https://images.unsplash.com/photo-1593305841991-05c297ba4575?q=80&w=600&auto=format&fit=crop'], cat:'Smart TV',     rating:4.7, reviews:201, desc:'A15 Bionic chip, Dolby Vision va HDR10+ qo\'llab-quvvatlash.',                            specs:[['Chip','A15 Bionic'],['Video','4K Dolby Vision'],['Audio','Dolby Atmos'],['Xotira','64GB'],['Port','HDMI 2.1']]},
  {id:18, name:'Samsung 65" Neo QLED 8K', brand:'Samsung', price:45000000, discount:10, emoji:'📺', image:'https://images.unsplash.com/photo-1593789198777-f29bc259780e?q=80&w=600&auto=format&fit=crop', images:['https://images.unsplash.com/photo-1593789198777-f29bc259780e?q=80&w=600&auto=format&fit=crop'], cat:'Smart TV',     rating:4.8, reviews:67,  desc:'8K Neo QLED texnologiyasi va Neural Quantum Processor bilan.',                             specs:[['Ekran','65" 8K QLED'],['Yorqinlik','4000 nit'],['OS','Tizen'],['Ulanish','Wi-Fi 6E'],['Dinamik','6.2.4 ch']]},
  {id:19, name:'Logitech MX Master 3S',   brand:'Logitech',price:1200000,  discount:0,  emoji:'🖱️', image:'https://images.unsplash.com/photo-1615663245857-ac93bb7c39e7?q=80&w=600&auto=format&fit=crop', images:['https://images.unsplash.com/photo-1615663245857-ac93bb7c39e7?q=80&w=600&auto=format&fit=crop'], cat:'Aksessuarlar', rating:4.8, reviews:445, desc:'8000 DPI, magnit scroll va ergonomik dizayn bilan professional sichqoncha.',               specs:[['DPI','200-8000'],['Tugmalar','7'],['Batareya','70 kun'],['Ulanish','Bluetooth + USB'],['Og\'irlik','141g']]},
  {id:20, name:'OnePlus 12 5G',           brand:'OnePlus', price:8000000,  discount:18, emoji:'📱', image:'https://images.unsplash.com/photo-1565849906660-bf47eb869a73?q=80&w=600&auto=format&fit=crop', images:['https://images.unsplash.com/photo-1565849906660-bf47eb869a73?q=80&w=600&auto=format&fit=crop'], cat:'Telefonlar',    rating:4.7, reviews:198, desc:'Snapdragon 8 Gen 3, Hasselblad optikasi va 100W SUPERVOOC quvvatlash.',                    specs:[['Ekran','6.82 AMOLED 120Hz'],['Protsessor','Snapdragon 8 Gen 3'],['Kamera','50MP Hasselblad'],['Batareya','5400 mAh'],['Quvvatlash','100W SUPERVOOC']]}
];

function getNestedValue(obj, path) {
  const parts = path.split('/').filter(Boolean);
  let current = obj;
  for (const part of parts) {
    if (current === null || typeof current !== 'object') {
      return undefined;
    }
    current = current[part];
  }
  return current;
}

function setNestedValue(obj, path, value) {
  const parts = path.split('/').filter(Boolean);
  if (parts.length === 0) {
    return value;
  }
  let current = obj;
  for (let i = 0; i < parts.length - 1; i++) {
    const part = parts[i];
    if (current[part] === undefined || current[part] === null || typeof current[part] !== 'object') {
      current[part] = {};
    }
    current = current[part];
  }
  current[parts[parts.length - 1]] = value;
  return obj;
}

function patchNestedValue(obj, path, value) {
  const parts = path.split('/').filter(Boolean);
  
  if (parts.length === 0) {
    if (value && typeof value === 'object' && !Array.isArray(value)) {
      if (obj === null || typeof obj !== 'object' || Array.isArray(obj)) {
        obj = {};
      }
      for (const key of Object.keys(value)) {
        if (key.includes('/')) {
          obj = setNestedValue(obj, key, value[key]);
        } else {
          obj[key] = value[key];
        }
      }
      return obj;
    }
    return value;
  }
  
  let current = obj;
  for (let i = 0; i < parts.length - 1; i++) {
    const part = parts[i];
    if (current[part] === undefined || current[part] === null || typeof current[part] !== 'object') {
      current[part] = {};
    }
    current = current[part];
  }
  
  const lastPart = parts[parts.length - 1];
  if (current[lastPart] === undefined || current[lastPart] === null || typeof current[lastPart] !== 'object') {
    current[lastPart] = {};
  }
  
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    for (const key of Object.keys(value)) {
      if (key.includes('/')) {
        current[lastPart] = setNestedValue(current[lastPart], key, value[key]);
      } else {
        current[lastPart][key] = value[key];
      }
    }
  } else {
    current[lastPart] = value;
  }
  
  return obj;
}

function deleteNestedValue(obj, path) {
  const parts = path.split('/').filter(Boolean);
  if (parts.length === 0) {
    return {};
  }
  let current = obj;
  for (let i = 0; i < parts.length - 1; i++) {
    const part = parts[i];
    if (current[part] === undefined || current[part] === null || typeof current[part] !== 'object') {
      return obj;
    }
    current = current[part];
  }
  const lastPart = parts[parts.length - 1];
  if (current && typeof current === 'object') {
    delete current[lastPart];
  }
  return obj;
}

function readLocalDb() {
  try {
    if (!fs.existsSync(DB_FILE)) {
      return {};
    }
    const content = fs.readFileSync(DB_FILE, 'utf8');
    return JSON.parse(content);
  } catch (e) {
    console.error('Error reading local db:', e.message);
    return {};
  }
}

function writeLocalDb(data) {
  try {
    // Avval vaqtinchalik faylga, keyin almashtiramiz — yozish o'rtasida server o'chsa ham fayl buzilmaydi
    const tmp = DB_FILE + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(data, null, 2), 'utf8');
    fs.renameSync(tmp, DB_FILE);
  } catch (e) {
    console.error('Error writing local db:', e.message);
  }
}

function initializeDbFile() {
  let data = {};
  if (fs.existsSync(DB_FILE)) {
    try {
      data = JSON.parse(fs.readFileSync(DB_FILE, 'utf8'));
    } catch (e) {
      console.warn("db.json was invalid, reinitializing:", e.message);
      data = {};
    }
  }

  let modified = false;
  // Yangi (platformadagi) do'kon bo'sh boshlanadi — namunaviy mahsulotlar faqat asosiy do'konda
  // Namunaviy mahsulotlar faqat lokal ishlab chiqishda (Railway diskida haqiqiy do'konga yolg'on mahsulot tushmasin)
  if (!IS_PROD && !IS_TENANT && (!data.products || !Array.isArray(data.products) || data.products.length === 0)) {
    data.products = DEFAULT_PRODUCTS;
    modified = true;
  }
  if (!data.settings) {
    data.settings = {
      card: { number: CARD_NUMBER, owner: CARD_OWNER },
      bot: {
        token: ""
      },
      admin: {
        telegramIds: ""
      }
    };
    modified = true;
  } else {
    if (!data.settings.card) {
      data.settings.card = { number: CARD_NUMBER, owner: CARD_OWNER };
      modified = true;
    }
    if (!data.settings.bot) {
      data.settings.bot = { token: "" };
      modified = true;
    }
    if (!data.settings.admin) {
      data.settings.admin = { telegramIds: "" };
      modified = true;
    }
  }
  if (!data.users) {
    data.users = {};
    modified = true;
  }
  if (!data.orders) {
    data.orders = {};
    modified = true;
  }

  if (modified) {
    writeLocalDb(data);
    console.log("📂 Local db.json pre-populated with default products and settings.");
  }
}

// Ma'lumotlar vaqtinchalik faylga yozilayotgan bo'lsa — adminlarga darhol xabar (aks holda buni keyingi
// deploy'da buyurtmalar va mijozlar yo'qolgandagina bilib qolishadi)
function ephemeralHelpText() {
  return `Sabab: ${storageError || "noma'lum"}\n\n` +
    `Tuzatish (bittasi yetarli):\n` +
    `1) Railway → servis → Settings → Volumes → "Add Volume", Mount path: /data. Server o'zi shu diskni ishlatadi va ma'lumotlar deploy'da o'chmaydi (eng ishonchli).\n` +
    `2) Yoki Firebase'ni tuzating: Railway Variables'ga FIREBASE_SERVICE_ACCOUNT (Firebase Console → Project settings → Service accounts → Generate new private key) qo'shing.`;
}
function alertEphemeralStorage() {
  if (storageMode !== 'ephemeral' || !botInstance) return;
  const text = `⚠️ <b>Diqqat: ma'lumotlar vaqtinchalik saqlanmoqda!</b>\n\nServer bazaga (Firebase) yoza olmadi. Hozirgi buyurtmalar, mijozlar va ulangan akkauntlar keyingi yangilanishda (deploy) <b>o'chib ketadi</b>.\n\n${escHtml(ephemeralHelpText())}`;
  for (const id of ADMIN_IDS) botInstance.sendMessage(id, text, { parse_mode: 'HTML' }).catch(logFail('Saqlash ogohlantirishi'));
}

// Server ishga tushganda: saqlash joyini aniqlash
async function prepareStorage() {
  if (VOLUME_DIR) {
    fs.mkdirSync(VOLUME_DIR, { recursive: true });
    if (!fs.existsSync(DB_FILE)) {
      // Volume birinchi marta ulanganda: mavjud ma'lumotlarni Firebase'dan (bo'lmasa repodagi fayldan) ko'chiramiz
      let seed = null;
      try {
        const res = await fetch(await fbUrl(''), { signal: AbortSignal.timeout(15000) });
        if (res.ok) seed = await res.json();
      } catch (e) { /* Firebase ishlamasa repodagi fayldan */ }
      if (!seed || typeof seed !== 'object') {
        try { seed = JSON.parse(fs.readFileSync(REPO_DB_FILE, 'utf8')); } catch (e) { seed = {}; }
      }
      fs.writeFileSync(DB_FILE, JSON.stringify(seed, null, 2), 'utf8');
      console.log(`💾 Volume'ga boshlang'ich ma'lumotlar ko'chirildi: ${DB_FILE}`);
    }
    console.log(`💾 Saqlash: Railway Volume (${VOLUME_DIR}) — deploy'da o'chmaydi`);
  } else {
    // Firebase'ga yozish ishlayaptimi — sinab ko'ramiz. Tarmoq uzilishi yoki Firebase'ning vaqtinchalik xatosida
    // darhol vaqtinchalik faylga o'tib ketilmaydi (aks holda keyingi deploy'da buyurtmalar, mijozlar va
    // ulangan akkauntlar o'chib ketadi) — 5 marta, ~40 soniya davomida qayta uriniladi.
    let lastErr = null;
    for (let attempt = 1; attempt <= 5; attempt++) {
      try {
        const res = await fetch(await fbUrl('_health'), {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ ts: Date.now() }),
          signal: AbortSignal.timeout(15000)
        });
        if (!res.ok) {
          const body = (await res.text().catch(() => '')).slice(0, 120);
          throw Object.assign(new Error(`HTTP ${res.status} ${body}`), { status: res.status });
        }
        lastErr = null;
        console.log(fbServiceAccount()
          ? '💾 Saqlash: Firebase (ishlayapti, kalit bilan himoyalangan)'
          : "💾 Saqlash: Firebase (ishlayapti) — ⚠️ KALITSIZ: bazani hamma o'qiy/yoza oladi. Railway'ga FIREBASE_SERVICE_ACCOUNT qo'shing va qoidalarni yoping.");
        break;
      } catch (e) {
        lastErr = e;
        // Ruxsat yo'q (qoidalar yopiq / kalit noto'g'ri) — qayta urinish foyda bermaydi
        if ([400, 401, 403, 404].includes(e.status) || fbAuthError) break;
        console.warn(`⚠️ Firebase'ga yozib bo'lmadi (${attempt}/5): ${e.message}`);
        if (attempt < 5) await new Promise(r => setTimeout(r, attempt * 2500));
      }
    }
    if (lastErr) switchToLocalStorage(fbAuthError || lastErr.message);
  }
  initializeDbFile();
}

// ===== FIREBASE REST CLIENT =====
// Vaqtinchalik xatolarda (tarmoq, 5xx, 429) 3 marta qayta urinadi. Baribir bo'lmasa — xato qaytaradi (ma'lumot
// eskirgan lokal faylga jimgina yozilmaydi va server vaqtinchalik rejimga o'tib qolmaydi). Lokal fayl faqat
// ishga tushishda Firebase umuman ishlamasa (sozlanmagan) ishlatiladi.
let dbFailures = [], dbAlertAt = 0;
function noteDbFailure(msg) {
  const now = Date.now();
  dbFailures = dbFailures.filter(t => now - t < 5 * 60e3).concat(now);
  if (dbFailures.length >= 5 && now - dbAlertAt > 3600e3) {
    dbAlertAt = now;
    console.error(`❌ Baza bilan aloqa muammosi: oxirgi 5 daqiqada ${dbFailures.length} ta xato (${msg})`);
    try { for (const id of ADMIN_IDS) botInstance && botInstance.sendMessage(id, `⚠️ Baza (Firebase) bilan aloqa muammosi: oxirgi 5 daqiqada ${dbFailures.length} ta xato.\n<code>${escHtml(String(msg).slice(0, 200))}</code>`, { parse_mode: 'HTML' }).catch(() => {}); } catch (_) {}
  }
}
async function fbRequest(method, path, body) {
  let lastErr;
  for (let attempt = 0; attempt < 3; attempt++) {
    if (attempt) await new Promise(r => setTimeout(r, attempt * 700));
    try {
      const res = await fetch(await fbUrl(path), {
        method, headers: body === undefined ? undefined : { 'Content-Type': 'application/json' },
        body: body === undefined ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(20000),
      });
      if (res.ok) return await res.json();
      const txt = (await res.text().catch(() => '')).slice(0, 120);
      lastErr = new Error(`HTTP ${res.status} ${txt}`.trim());
      if (res.status === 401) { fbToken.exp = 0; fbScoped.exp = 0; if (!attempt) continue; }   // token eskirgan — yangisi bilan bir marta
      if (res.status < 500 && res.status !== 429) break;   // 401/403/400 — qayta urinishdan foyda yo'q
    } catch (e) { lastErr = e; }
  }
  noteDbFailure(`${method} ${path}: ${lastErr && lastErr.message}`);
  throw Object.assign(new Error(`Bazaga ulanib bo'lmadi: ${lastErr && lastErr.message}`), { db: true });
}

// Butun "orders" ro'yxati ko'p joyda o'qiladi: 3 soniyalik kesh (har yozuvda darhol tozalanadi),
// bir vaqtdagi so'rovlar bitta so'rovga birlashtiriladi. Har chaqiruvchi o'z nusxasini oladi.
const ORDERS_TTL_MS = 3000;
const ordersCache = { at: 0, data: undefined, inflight: null, gen: 0 };
function touchesOrders(path, data) {
  const p = String(path || '');
  if (p === 'orders' || p.startsWith('orders/')) return true;
  return p === '' && !!data && typeof data === 'object' && Object.keys(data).some(k => k === 'orders' || k.startsWith('orders/'));
}
function invalidateOrders() { ordersCache.gen++; ordersCache.data = undefined; ordersCache.at = 0; ordersCache.inflight = null; }
async function getOrdersCached() {
  const c = ordersCache;
  if (c.data !== undefined && Date.now() - c.at < ORDERS_TTL_MS) return structuredClone(c.data);
  if (!c.inflight) {
    const gen = c.gen;
    c.inflight = fbRequest('GET', 'orders').then(d => { if (c.gen === gen) { c.data = d; c.at = Date.now(); } return d; })
      .finally(() => { if (c.gen === gen) c.inflight = null; });
  }
  return structuredClone(await c.inflight);
}
// Bitta buyurtmaga yozilgan o'zgarish keshga ham qo'llanadi — har yangi buyurtmadan keyin butun "orders"
// ro'yxatini qayta yuklamaslik uchun (aks holda buyurtmalar ko'payganda har biri sekinlashadi)
function applyOrderWrite(method, path, data) {
  const c = ordersCache, m = /^orders\/([^/]+)((?:\/[^/]+)*)$/.exec(String(path || ''));
  if (!m || c.data === undefined || c.inflight) return false;
  if (c.data === null) c.data = {};
  const keys = [m[1], ...m[2].split('/').filter(Boolean)];
  const setAt = (ks, v) => {
    let o = c.data;
    for (const k of ks.slice(0, -1)) o = (o[k] && typeof o[k] === 'object') ? o[k] : (o[k] = {});
    if (v === null || v === undefined) delete o[ks[ks.length - 1]]; else o[ks[ks.length - 1]] = structuredClone(v);
  };
  if (method === 'PUT') setAt(keys, data);
  else if (method === 'DELETE') setAt(keys, null);
  else if (method === 'PATCH' && data && typeof data === 'object') for (const [k, v] of Object.entries(data)) setAt([...keys, ...k.split('/').filter(Boolean)], v);
  else return false;
  return true;
}
// Faqat o'qish uchun (nusxa olinmaydi — o'zgartirmang): buyurtma raqami va summasini tanlashda
async function ordersReadonly() {
  if (storageMode !== 'firebase') return (await firebaseGet('orders')) || {};
  const c = ordersCache;
  if (c.data !== undefined && Date.now() - c.at < ORDERS_TTL_MS) return c.data || {};
  const d = await getOrdersCached();
  return c.data ?? d ?? {};
}
async function fbWrite(method, path, data) {
  let ok = false;
  try { const r = await fbRequest(method, path, data); ok = true; return r; }
  finally { if (touchesOrders(path, data) && !(ok && applyOrderWrite(method, path, data))) invalidateOrders(); }
}

async function firebaseGet(path) {
  try { assertDbPath(path); } catch (e) { return null; }
  if (storageMode !== 'firebase') return getNestedValue(readLocalDb(), path) ?? null;
  if (path === 'orders') return getOrdersCached();
  return fbRequest('GET', path);
}

async function firebasePut(path, data) {
  assertDbPath(path);   // noto'g'ri yo'l — xato, lekin saqlash rejimi o'zgarmaydi
  if (storageMode !== 'firebase') {
    writeLocalDb(setNestedValue(readLocalDb(), path, data));
    return data;
  }
  return fbWrite('PUT', path, data);
}

async function firebasePatch(path, data) {
  assertDbPath(path);
  if (storageMode !== 'firebase') {
    writeLocalDb(patchNestedValue(readLocalDb(), path, data));
    return data;
  }
  return fbWrite('PATCH', path, data);
}

async function firebaseDelete(path) {
  assertDbPath(path);
  if (storageMode !== 'firebase') {
    writeLocalDb(deleteNestedValue(readLocalDb(), path));
    return null;
  }
  return fbWrite('DELETE', path);
}


// ===== MAHSULOTLAR KESHI (har so'rovda Firebase'ga murojaat qilmaslik uchun) =====
const PRODUCTS_TTL_MS = 30 * 1000;
let productsCache = null;
let productsCacheAt = 0;
let productsWriteChain = Promise.resolve();

// ===== MAHSULOT RASMLARI ALOHIDA TUGUNDA =====
// Rasm (base64) "products" ro'yxati ichida bo'lsa, ro'yxat har o'qilganda va har yozilganda (har sotuvda ham)
// megabaytlab ma'lumot ko'chadi. Endi har rasm "productImages/<xesh>" da bir marta saqlanadi, ro'yxatda esa
// "fbimg:<xesh>" havola turadi. Xotiradagi mahsulotlar avvalgidek to'liq (data URL) — qolgan kod o'zgarmaydi.
const IMG_REF = 'fbimg:';
const imgStore = new Map();          // xesh -> data URL (xesh tarkibdan olinadi, shuning uchun o'zgarmas)
const imgPersisted = new Set();      // bazada borligi aniq xeshlar
let persistedRefs = new Set();       // "products" da oxirgi saqlangan havolalar (eskirgan rasmlarni o'chirish uchun)
const imgHash = s => crypto.createHash('sha1').update(s).digest('hex').slice(0, 24);
const isImgRef = s => typeof s === 'string' && s.startsWith(IMG_REF);
const productImgs = p => [p && p.image, ...(p && Array.isArray(p.images) ? p.images : [])];

async function hydrateProducts(list) {
  const need = new Set();
  for (const p of list) for (const s of productImgs(p)) if (isImgRef(s) && !imgStore.has(s.slice(IMG_REF.length))) need.add(s.slice(IMG_REF.length));
  const hs = [...need];
  for (let i = 0; i < hs.length; i += 6) {   // bir vaqtda ko'pi bilan 6 ta so'rov
    await Promise.all(hs.slice(i, i + 6).map(async h => {
      const v = await firebaseGet(`productImages/${h}`).catch(e => { console.warn(`🖼 Rasm (${h}) o'qilmadi:`, e.message); return null; });
      if (typeof v === 'string' && v.startsWith('data:image/')) { imgStore.set(h, v); imgPersisted.add(h); }
    }));
  }
  const fix = s => isImgRef(s) ? (imgStore.get(s.slice(IMG_REF.length)) || '') : s;
  return list.map(p => (productImgs(p).some(isImgRef)
    ? { ...p, image: fix(p.image), ...(Array.isArray(p.images) ? { images: p.images.map(fix) } : {}) }
    : p));
}
// Saqlashdan oldin: yangi rasmlar alohida yoziladi, ro'yxatda havola qoladi
async function dehydrateProducts(list) {
  const pending = new Map();
  const toRef = s => {
    if (typeof s !== 'string' || !s.startsWith('data:image/')) return s;
    const h = imgHash(s);
    if (!imgPersisted.has(h)) pending.set(h, s);
    return IMG_REF + h;
  };
  const out = list.map(p => (p && productImgs(p).some(s => typeof s === 'string' && s.startsWith('data:image/'))
    ? { ...p, image: toRef(p.image), ...(Array.isArray(p.images) ? { images: p.images.map(toRef) } : {}) }
    : p));
  for (const [h, s] of pending) {       // rasmlar ro'yxatdan OLDIN yoziladi — havola hech qachon bo'sh joyga ko'rsatmaydi
    await firebasePut(`productImages/${h}`, s);
    imgPersisted.add(h); imgStore.set(h, s);
  }
  return out;
}
const refsOf = list => new Set(list.flatMap(p => productImgs(p).filter(isImgRef).map(s => s.slice(IMG_REF.length))));

let productsInflight = null;
async function getProducts(force = false) {
  if (!force && productsCache && Date.now() - productsCacheAt < PRODUCTS_TTL_MS) return productsCache;
  if (!force && productsInflight) return productsInflight;
  const run = (async () => {
    const data = await firebaseGet('products');
    const raw = Array.isArray(data) ? data.filter(Boolean) : (data && typeof data === 'object' ? Object.values(data).filter(Boolean) : []);
    persistedRefs = refsOf(raw);
    const list = await hydrateProducts(raw);
    productsCache = list;
    productsCacheAt = Date.now();
    return list;
  })();
  if (!force) { productsInflight = run; run.finally(() => { if (productsInflight === run) productsInflight = null; }).catch(() => {}); }
  return run;
}

// Mahsulotlar ro'yxatini ketma-ket o'zgartirish (admin panel va yordamchi bir vaqtda yozsa ham yo'qolmasin)
function mutateProducts(fn) {
  const run = productsWriteChain.then(async () => {
    const current = await getProducts(true);
    const { list, result } = await fn([...current]);
    const stored = await dehydrateProducts(list);
    await firebasePut('products', stored);
    productsCache = list;
    productsCacheAt = Date.now();
    // Endi hech qaysi mahsulot ishlatmaydigan rasmlar bazadan o'chiriladi
    const now = refsOf(stored), inTrash = trashRefs(await getTrash().catch(() => ({})));
    const gone = [...persistedRefs].filter(h => !now.has(h) && !inTrash.has(h));
    persistedRefs = now;
    for (const h of gone) {
      imgPersisted.delete(h); imgStore.delete(h);
      firebaseDelete(`productImages/${h}`).catch(e => console.warn(`🖼 Eski rasm (${h}) o'chirilmadi:`, e.message));
    }
    return result;
  });
  productsWriteChain = run.catch(() => {});
  return run;
}
// Eski ma'lumot: rasmlar hali ro'yxat ichida bo'lsa — bir marta alohida tugunga ko'chiriladi
async function migrateProductImages() {
  try {
    const data = await firebaseGet('products');
    const raw = Array.isArray(data) ? data.filter(Boolean) : (data && typeof data === 'object' ? Object.values(data).filter(Boolean) : []);
    const inline = raw.reduce((n, p) => n + productImgs(p).filter(s => typeof s === 'string' && s.startsWith('data:image/')).length, 0);
    if (!inline) return;
    await mutateProducts(list => ({ list }));
    console.log(`🖼 ${inline} ta rasm mahsulotlar ro'yxatidan alohida tugunga ko'chirildi`);
  } catch (e) { console.warn('🖼 Rasmlarni ko\'chirib bo\'lmadi (keyingi ishga tushishda qayta uriniladi):', e.message); }
}

// To'lov tasdiqlanganda: ombordagi soni kamayadi, sotilganlar soni oshadi ("Ko'p sotilganlar" uchun)
async function deductStockForOrder(order) {
  let items = Array.isArray(order.items) ? order.items : [];
  if (!items.length) {
    const names = String(order.products || '').split(',').map(x => x.trim()).filter(Boolean);
    const list = await getProducts();
    items = names.map(n => { const p = list.find(x => x.name === n); return p ? { id: p.id, qty: 1 } : null; }).filter(Boolean);
  }
  if (!items.length) return;
  await mutateProducts(list => {
    for (const it of items) {
      const p = list.find(x => String(x.id) === String(it.id));
      if (!p) continue;
      const q = Math.max(1, Number(it.qty) || 1);
      p.sold = (Number(p.sold) || 0) + q;
      const v = it.variant && Array.isArray(p.variants) ? p.variants.find(x => String(x.id) === String(it.variant)) : null;
      if (v) { if (v.stock !== null && v.stock !== undefined && v.stock !== '') v.stock = Math.max(0, Number(v.stock) - q); }
      else if (p.stock !== null && p.stock !== undefined && p.stock !== '') p.stock = Math.max(0, Number(p.stock) - q);
    }
    return { list };
  });
}

// Bitta buyurtma ustidagi amallar ketma-ket: to'lov tasdig'i va xaridorning bekor qilishi bir-birini bosib ketmasin
const orderLocks = new Map();
function withOrderLock(orderId, fn) {
  const key = String(orderId);
  const prev = orderLocks.get(key) || Promise.resolve();
  const run = prev.then(fn, fn);
  const tail = run.catch(() => {});
  orderLocks.set(key, tail);
  tail.then(() => { if (orderLocks.get(key) === tail) orderLocks.delete(key); });
  return run;
}

// Ombordagi soni yetadimi (tasdiqlash paytida — oxirgi mahsulotni ikki kishi to'lagan bo'lishi mumkin)
async function stockShortage(order) {
  const items = Array.isArray(order.items) ? order.items : [];
  const list = await getProducts(true);
  const short = [];
  for (const it of items) {
    const p = list.find(x => String(x.id) === String(it.id));
    if (!p) continue;
    const ps = itemPriceAndStock(p, it.variant);
    if (ps.error || ps.stock === null) continue;
    if (ps.stock < (Number(it.qty) || 1)) short.push(`${ps.label} (bor: ${Math.max(0, ps.stock)}, kerak: ${Number(it.qty) || 1})`);
  }
  return short;
}
// Bekor qilinganda omborni qaytarish
async function restoreStockForOrder(order) {
  const items = Array.isArray(order.items) ? order.items : [];
  if (!items.length) return;
  await mutateProducts(list => {
    for (const it of items) {
      const p = list.find(x => String(x.id) === String(it.id));
      if (!p) continue;
      const q = Math.max(1, Number(it.qty) || 1);
      p.sold = Math.max(0, (Number(p.sold) || 0) - q);
      const v = it.variant && Array.isArray(p.variants) ? p.variants.find(x => String(x.id) === String(it.variant)) : null;
      if (v) { if (v.stock !== null && v.stock !== undefined && v.stock !== '') v.stock = Number(v.stock) + q; }
      else if (p.stock !== null && p.stock !== undefined && p.stock !== '') p.stock = Number(p.stock) + q;
    }
    return { list };
  });
}

// Ruxsat etilgan holat o'tishlari
const ORDER_TRANSITIONS = {
  confirmed: ['pending', 'rejected', 'cancelled'],   // to'lov topildi yoki admin qo'lda (kech to'lov) tasdiqladi
  rejected: ['pending'],                             // to'lov kelmadi
  cancelled: ['pending', 'confirmed', 'paid', 'shipped'],
};

// ===== BUYURTMA HOLATINI O'ZGARTIRISH (panel va yordamchi uchun umumiy) =====
function setOrderStatus(orderId, status, opts = {}) {
  return withOrderLock(orderId, () => setOrderStatusNow(orderId, status, opts));
}
async function setOrderStatusNow(orderId, status, { reason = '', by = '' } = {}) {
  const orderPath = `orders/${orderId}`;
  const order = await firebaseGet(orderPath);
  if (!order) return { error: "Buyurtma topilmadi", notFound: true };
  const from = order.status || 'pending';
  if (from === status) return { error: `Buyurtma allaqachon "${status}" holatida`, same: true };
  if (ORDER_TRANSITIONS[status] && !ORDER_TRANSITIONS[status].includes(from)) {
    return { error: `"${from}" holatidagi buyurtmani "${status}" qilib bo'lmaydi` };
  }

  const patch = { status };
  if (status === 'confirmed' && !order.confirmedAt) patch.confirmedAt = Date.now();
  if (status === 'cancelled') Object.assign(patch, { cancelledAt: Date.now(), cancelReason: String(reason || '').slice(0, 200) || null, cancelledBy: by || null });
  await firebasePatch(orderPath, patch);

  if (status === 'confirmed' && !order.stockDeducted) {
    const short = await stockShortage(order).catch(() => []);
    try {
      await deductStockForOrder(order);
      await firebasePatch(orderPath, { stockDeducted: true, ...(short.length ? { oversold: short } : {}) });
    } catch (e) {
      console.warn('Ombor sonini kamaytirib bo\'lmadi:', e.message);
    }
    if (short.length && botInstance) {
      for (const id of ADMIN_IDS) botInstance.sendMessage(id, `⚠️ <b>${escStored(order.orderNum || '#' + orderId)}</b> to'landi, lekin omborda yetarli emas:\n${short.map(x => '• ' + escHtml(x)).join('\n')}\n\nXaridor bilan bog'lanib, almashtirish yoki pulni qaytarishni kelishing.`, { parse_mode: 'HTML' }).catch(() => {});
    }
  }
  // To'langan buyurtma bekor qilinsa — ombor qaytariladi
  if ((status === 'cancelled' || status === 'rejected') && order.stockDeducted) {
    await restoreStockForOrder(order).then(() => firebasePatch(orderPath, { stockDeducted: false })).catch(e => console.warn('Omborni qaytarib bo\'lmadi:', e.message));
  }

  if (status === 'cancelled' && from !== 'pending') {
    const o = orderLines(order, orderId);
    const paid = ['confirmed', 'paid', 'shipped'].includes(from);
    const why = reason ? `\nSabab: ${reason}` : '';
    messageCustomer(order, {
      text: `❌ ${o.num} buyurtmangiz bekor qilindi.${why}${paid ? "\n\nTo'lagan pulingiz qaytariladi — admin siz bilan bog'lanadi." : ''}`,
      html: `❌ <b>${escStored(o.num)}</b> buyurtmangiz bekor qilindi.${reason ? `\nSabab: ${escHtml(reason)}` : ''}${paid ? "\n\nTo'lagan pulingiz qaytariladi — admin siz bilan bog'lanadi." : ''}`,
    }).catch(() => {});
    if (paid) await firebasePatch(orderPath, { refundPending: true });
  }

  if (status === 'confirmed') {
    // Yordamchi admin: asosiy adminga to'liq ma'lumot + xaridorga xabar
    handleConfirmedOrder(orderId).catch(e => console.error('Buyurtmani qayta ishlashda xato:', e.message));
  } else if (status === 'rejected' && order.userId && global.telegramBotInstance) {
    global.telegramBotInstance.sendMessage(order.userId,
      `❌ <b>Buyurtmangiz rad etildi!</b>\n\nSiz yuborgan to'lov tasdiqlanmadi. Muammo bo'lsa admin bilan bog'laning.`,
      { parse_mode: 'HTML' })
      .catch(err => console.error("Foydalanuvchiga xabar yuborishda xato:", err.message));
  }

  const p = pendingPayments.find(x => x.orderNum === '#' + orderId);
  if (p) await deletePendingPaymentFromDb(p);
  return { success: true };
}

// Xaridor o'zi bekor qiladi (faqat to'lov hali kelmagan buyurtma). Ombor faqat to'lov tasdiqlanganda kamayadi — qaytariladigan narsa yo'q.
function cancelOrderByCustomer(orderId, userId, reason = '') {
  orderId = String(orderId || '').replace(/^#/, '');
  return withOrderLock(orderId, () => cancelOrderByCustomerNow(orderId, userId, reason));
}
async function cancelOrderByCustomerNow(orderId, userId, reason = '') {
  const order = await firebaseGet(`orders/${orderId}`);
  if (!order || String(order.userId) !== String(userId)) return { error: 'Buyurtma topilmadi' };
  if (order.status === 'cancelled') return { error: 'Bu buyurtma allaqachon bekor qilingan' };
  if (order.status !== 'pending') return { error: "Bu buyurtmaning to'lovi tasdiqlangan — uni faqat admin bekor qila oladi. Adminga xabar qoldiring." };
  await firebasePatch(`orders/${orderId}`, { status: 'cancelled', cancelledAt: Date.now(), cancelledBy: 'customer', cancelReason: String(reason || '').slice(0, 200) });
  const p = pendingPayments.find(x => x.orderNum === '#' + orderId);
  if (p) await deletePendingPaymentFromDb(p);
  const num = plain(order.orderNum || '#' + orderId);
  if (botInstance) for (const id of ADMIN_IDS) botInstance.sendMessage(id,
    `🚫 <b>${escHtml(num)}</b> buyurtmani mijoz bekor qildi\n👤 ${escStored(order.userName || '')}\n📦 ${escStored(order.products || '')}\n💰 ${fmtSom(order.total)}${reason ? `\n💬 Sabab: ${escHtml(String(reason).slice(0, 200))}` : ''}`,
    { parse_mode: 'HTML' }).catch(() => {});
  console.log(`🚫 ${num} — mijoz bekor qildi`);
  return { success: true, order: num };
}

// ===== BUYURTMANI YETKAZISH JARAYONI (yordamchi admin kuzatadi) =====
// 1) To'lov tasdiqlanadi → asosiy adminga to'liq ma'lumot + "Buyurtma yuborildi" tugmasi, xaridorga xabar
// 2) Admin tugmani bosib BTS chekini yuboradi → xaridorga chek bilan "jo'natildi" xabari, fikr so'raladi
// Bazadagi matnlar "<" ">" ni &lt; &gt; qilib saqlaydi: oddiy matnga qaytaramiz, HTML uchun qayta kodlaymiz
const plain = (v) => String(v ?? '').replace(/&lt;/g, '<').replace(/&gt;/g, '>');
const escStored = (v) => escHtml(plain(v));
const awaitingShipProof = new Map();   // adminChatId -> orderId
const awaitingBtsId = new Map();       // adminChatId -> orderId (chekdan keyin BTS raqami so'raladi)
const fulfillmentLocks = new Set();

function fmtOrderTime(ts) {
  if (!ts) return '—';
  return new Date(ts).toLocaleString('uz-UZ', { timeZone: 'Asia/Tashkent', day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' });
}

function orderLines(order, orderId) {
  return { num: plain(order.orderNum || ('#' + orderId)), products: plain(order.products || 'Mahsulot'), addr: plain(order.addr || ''), phone: plain(order.phone || '') };
}

// Xaridorga xabar: avval yordamchi akkaunt orqali, bo'lmasa bot orqali
async function messageCustomer(order, { text, html, photoBuffer, photoFileId, sticker }) {
  if (!order.userId) return false;
  const user = await firebaseGet(`users/${order.userId}`).catch(() => null);
  try {
    const ok = await assistant.sendToCustomer({ userId: order.userId, username: user?.username || '', text, photo: photoBuffer, sticker });
    if (ok) return 'assistant';
  } catch (e) {
    console.warn('Yordamchi orqali xaridorga yozib bo\'lmadi:', e.message);
  }
  if (!botInstance) return false;
  try {
    if (sticker) await sendStoreSticker(order.userId, sticker);
    if (photoFileId) await botInstance.sendPhoto(order.userId, photoFileId, { caption: html, parse_mode: 'HTML' });
    else if (photoBuffer) await botInstance.sendPhoto(order.userId, photoBuffer, { caption: html, parse_mode: 'HTML' }, { filename: 'chek.jpg', contentType: 'image/jpeg' });
    else await botInstance.sendMessage(order.userId, html, { parse_mode: 'HTML' });
    return 'bot';
  } catch (e) {
    console.warn('Bot orqali xaridorga yozib bo\'lmadi:', e.message);
    return false;
  }
}

async function handleConfirmedOrder(orderId) {
  if (fulfillmentLocks.has(orderId)) return;
  fulfillmentLocks.add(orderId);
  try {
    const order = await firebaseGet(`orders/${orderId}`);
    if (!order || order.fulfillment?.adminNotifiedAt) return;
    if (!botInstance || !ADMIN_IDS.length) return;   // keyinroq kuzatuvchi qayta urinadi
    const o = orderLines(order, orderId);
    const user = order.userId ? await firebaseGet(`users/${order.userId}`).catch(() => null) : null;
    const adminText =
      `🛒 <b>YANGI BUYURTMA — TO'LOV TASDIQLANDI</b>\n\n` +
      `📦 Buyurtma: <b>${escStored(o.num)}</b>\n` +
      `👤 Xaridor: <b>${escStored(order.userName || 'Foydalanuvchi')}</b>${user?.username ? ' (@' + escStored(user.username) + ')' : ''}\n` +
      `🆔 ID: <code>${escStored(order.userId || '—')}</code>\n` +
      `📞 Telefon: ${escStored(o.phone || '—')}\n` +
      `📍 Manzil: ${escStored(o.addr || '—')}\n` +
      `🛍 Mahsulot: <b>${escStored(o.products)}</b>\n` +
      `💰 Summa: <b>${fmtSom(order.total)}</b>\n` +
      `🕐 Vaqt: ${fmtOrderTime(order.createdAt)}\n` +
      `🚚 Yetkazish: BTS pochta\n\n` +
      `Mahsulotni BTS orqali jo'natgach, pastdagi tugmani bosing va chekni yuboring 👇`;
    const adminMessages = [];
    for (const id of ADMIN_IDS) {
      try {
        const m = await botInstance.sendMessage(id, adminText, {
          parse_mode: 'HTML',
          reply_markup: { inline_keyboard: [[{ text: '📦 Buyurtma yuborildi', callback_data: `ship:${orderId}` }]] },
        });
        adminMessages.push({ chatId: m.chat.id, messageId: m.message_id });
      } catch (e) {
        console.error(`Adminga (${id}) buyurtma xabarini yuborib bo'lmadi:`, e.message);
      }
    }
    if (!adminMessages.length) {
      await firebasePatch(`orders/${orderId}`, { fulfillment: { ...(order.fulfillment || {}), lastAttemptAt: Date.now() } });
      return;
    }

    const name = plain(order.userName || '').trim();
    const text =
      `Assalomu alaykum${name && name !== 'Foydalanuvchi' ? ', ' + name : ''}! ✅ To'lovingiz tasdiqlandi.\n\n` +
      `📦 ${o.num} buyurtmangiz haqidagi ma'lumot adminga jo'natildi. Tez orada buyurtmangiz BTS pochta orqali siz tanlagan manzilga yetib boradi` +
      (o.addr ? `:\n📍 ${o.addr}` : '.') +
      `\n\nSavollaringiz bo'lsa, shu yerga yozing 😊`;
    const html =
      `✅ <b>To'lovingiz tasdiqlandi!</b>\n\n` +
      `📦 <b>${escStored(o.num)}</b> buyurtmangiz haqidagi ma'lumot adminga jo'natildi. Tez orada buyurtmangiz <b>BTS pochta</b> orqali siz tanlagan manzilga yetib boradi.` +
      (o.addr ? `\n📍 ${escStored(o.addr)}` : '') +
      `\n\n<i>${escHtml(SHOP_NAME)} — ishonchli xarid</i> 💜`;
    const via = await messageCustomer(order, { text, html, sticker: 'paid' });
    if (!via && botInstance) {
      for (const id of ADMIN_IDS) botInstance.sendMessage(id, `ℹ️ ${escStored(o.num)}: xaridorga "to'lov tasdiqlandi" xabarini yetkazib bo'lmadi (botni bloklagan yoki yozishmani boshlamagan). Telefon: ${escStored(o.phone || '—')}`, { parse_mode: 'HTML' }).catch(() => {});
    }

    await firebasePatch(`orders/${orderId}`, {
      fulfillment: { ...(order.fulfillment || {}), adminNotifiedAt: Date.now(), adminMessages, customerNotifiedVia: via || null },
    });
    console.log(`📦 Buyurtma ${o.num}: adminga yuborildi, xaridorga ${via || 'yuborilmadi'}`);
  } finally {
    fulfillmentLocks.delete(orderId);
  }
}

// Kuzatuvchi: tasdiqlangan, lekin hali adminga yuborilmagan buyurtmalar (masalan bot vaqtincha ishlamagan bo'lsa)
async function sweepConfirmedOrders() {
  try {
    const orders = await firebaseGet('orders');
    if (!orders) return;
    for (const [id, o] of Object.entries(orders)) {
      if (o && o.status === 'confirmed' && o.confirmedAt && !o.fulfillment?.adminNotifiedAt && Date.now() - o.confirmedAt < 7 * 86400e3
        && Date.now() - (o.fulfillment?.lastAttemptAt || 0) > 10 * 60e3) {
        await handleConfirmedOrder(id);
      }
    }
  } catch (e) {
    console.warn('Buyurtmalarni kuzatishda xato:', e.message);
  }
}

async function startShipFlow(bot, query) {
  const orderId = String(query.data).slice(5);
  const fromId = String(query.from.id);
  if (!ADMIN_IDS.includes(fromId)) {
    return bot.answerCallbackQuery(query.id, { text: "Bu amal faqat admin uchun", show_alert: true });
  }
  const order = await firebaseGet(`orders/${orderId}`);
  if (!order) return bot.answerCallbackQuery(query.id, { text: 'Buyurtma topilmadi', show_alert: true });
  if (order.status === 'shipped') return bot.answerCallbackQuery(query.id, { text: 'Bu buyurtma allaqachon yuborilgan ✅', show_alert: true });
  awaitingBtsId.delete(String(query.message.chat.id));
  awaitingShipProof.set(String(query.message.chat.id), orderId);
  await bot.answerCallbackQuery(query.id);
  await bot.sendMessage(query.message.chat.id,
    `📸 <b>${escStored(order.orderNum || '#' + orderId)}</b> buyurtmasi uchun BTS pochta chekini (rasm) yuboring.\n\nBekor qilish uchun: /cancel`,
    { parse_mode: 'HTML', reply_markup: { force_reply: true, input_field_placeholder: 'Chek rasmini yuboring' } });
}

// Admin chek yuborsa: xaridorga chek bilan "jo'natildi" xabari. true — xabar shu jarayonga tegishli edi
async function handleShipProofMessage(bot, msg) {
  const chatId = String(msg.chat.id);
  const orderId = awaitingShipProof.get(chatId);
  if (!orderId) return false;
  if (msg.text && /^\/cancel/.test(msg.text)) {
    awaitingShipProof.delete(chatId);
    await bot.sendMessage(chatId, 'Bekor qilindi.');
    return true;
  }
  const photo = msg.photo?.length ? msg.photo[msg.photo.length - 1] : (msg.document?.mime_type?.startsWith('image/') ? msg.document : null);
  if (!photo) {
    if (msg.text && msg.text.startsWith('/')) return false;
    await bot.sendMessage(chatId, '📸 Iltimos, chekni rasm ko\'rinishida yuboring (yoki /cancel).');
    return true;
  }
  awaitingShipProof.delete(chatId);
  let buffer = null;
  try {
    const link = await bot.getFileLink(photo.file_id);
    const r = await fetch(link, { signal: AbortSignal.timeout(30000) });
    if (r.ok) buffer = Buffer.from(await r.arrayBuffer());
  } catch (e) {
    console.warn('Chek rasmini yuklab bo\'lmadi:', e.message);
  }
  // Izohda "BTS: 123456" yoki faqat raqam bo'lsa — kuzatish raqami sifatida olinadi
  const cap = (msg.caption || '').trim();
  const capId = parseBtsId(cap);
  const r = await shipOrder(orderId, { photoFileId: photo.file_id, buffer, note: capId && /^\s*(bts[:\s#№]*)?[A-Za-z0-9-]+\s*$/i.test(cap) ? '' : cap, btsId: capId, shippedBy: String(msg.from?.id || '') });
  if (r.error) { await bot.sendMessage(chatId, r.error); return true; }
  await bot.sendMessage(chatId, r.via
    ? `✅ ${r.num}: xaridorga chek bilan "buyurtma jo'natildi" xabari yuborildi${r.via === 'bot' ? ' (bot orqali)' : ''}.`
    : `⚠️ ${r.num} "yuborildi" deb belgilandi, lekin xaridorga xabar yetkazib bo'lmadi (u botni bloklagan yoki yozishmani boshlamagan bo'lishi mumkin). Telefon: ${r.phone || '—'}`);
  if (!capId) {
    awaitingBtsId.set(chatId, orderId);
    await bot.sendMessage(chatId,
      `🔎 <b>${escStored(r.num)}</b> uchun BTS jo'natma raqamini yuboring — xaridor buyurtmasi qayerdaligini ilovada real vaqtda ko'radi.\n\nRaqam yo'q bo'lsa: /skip`,
      { parse_mode: 'HTML', reply_markup: { force_reply: true, input_field_placeholder: 'BTS raqami' } });
  } else {
    await bot.sendMessage(chatId, btsSetReply(r.num, capId, r.bts));
  }
  return true;
}

// BTS jo'natma raqamini matndan ajratadi ("BTS: 12345678", "№12345678", "12345678")
function parseBtsId(text) {
  const m = String(text || '').trim().match(/^(?:bts[:\s#№]*)?([A-Za-z]{0,4}\d{5,20}[A-Za-z]{0,4})$/i)
    || String(text || '').match(/bts[:\s#№]*([A-Za-z]{0,4}\d{5,20}[A-Za-z]{0,4})/i);
  return m ? m[1].toUpperCase() : '';
}

function btsSetReply(num, id, st) {
  if (!bts.configured()) return `📌 ${num}: BTS raqami ${id} saqlandi. Kuzatish ishlashi uchun Railway Variables'ga BTS_USERNAME, BTS_PASSWORD, BTS_INN qo'shing.`;
  if (st?.error) return `📌 ${num}: BTS raqami ${id} saqlandi, lekin BTS'dan holat olib bo'lmadi: ${st.error}`;
  return `📌 ${num}: BTS raqami ${id} saqlandi.${st?.status ? `\nHozirgi holat: ${st.status}${st.place ? ' — ' + st.place : ''}` : ''}`;
}

// Chekdan keyin admin BTS raqamini yuboradi
async function handleBtsIdMessage(bot, msg) {
  const chatId = String(msg.chat.id);
  const orderId = awaitingBtsId.get(chatId);
  if (!orderId || !msg.text) return false;
  if (/^\/(skip|cancel)/.test(msg.text)) {
    awaitingBtsId.delete(chatId);
    await bot.sendMessage(chatId, "BTS raqamisiz qoldirildi. Keyin admin paneldan qo'shishingiz mumkin.");
    return true;
  }
  if (msg.text.startsWith('/')) return false;
  const id = parseBtsId(msg.text);
  if (!id) { await bot.sendMessage(chatId, "Raqam tushunarsiz. BTS chekidagi jo'natma raqamini yuboring (yoki /skip)."); return true; }
  awaitingBtsId.delete(chatId);
  const r = await setOrderBtsId(orderId, id);
  await bot.sendMessage(chatId, r.error || btsSetReply(r.num, id, r.bts));
  return true;
}

// Buyurtmaga BTS raqamini biriktiradi va darhol holatni so'raydi
async function setOrderBtsId(orderId, id) {
  const order = await firebaseGet(`orders/${orderId}`);
  if (!order) return { error: 'Buyurtma topilmadi.' };
  id = String(id || '').trim().toUpperCase().slice(0, 40);
  await firebasePatch(`orders/${orderId}/fulfillment`, { btsId: id || null, bts: null, btsRaw: null });
  const st = id ? await refreshBts(orderId, { notify: false }) : null;
  return { num: orderLines(order, orderId).num, bts: st };
}

// ===== BTS KUZATISH =====
const btsBusy = new Set();
async function refreshBts(orderId, { notify = true } = {}) {
  if (btsBusy.has(orderId)) return null;
  btsBusy.add(orderId);
  try {
    const order = await firebaseGet(`orders/${orderId}`);
    const f = order?.fulfillment || {};
    if (!f.btsId) return null;
    const prev = f.bts || {};
    if (!bts.configured()) return { error: 'BTS kalitlari kiritilmagan' };
    let st;
    try {
      st = await bts.track(f.btsId);
    } catch (e) {
      const err = String(e.message || e).slice(0, 300);
      await firebasePatch(`orders/${orderId}/fulfillment`, { bts: { ...prev, error: err, checkedAt: Date.now() } });
      return { ...prev, error: err };
    }
    const next = { status: st.status, place: st.place, at: st.at, events: st.events, checkedAt: Date.now(), error: null,
      changedAt: st.status && st.status !== prev.status ? Date.now() : (prev.changedAt || Date.now()) };
    await firebasePatch(`orders/${orderId}/fulfillment`, { bts: next, btsRaw: st.raw });
    onMaybeArrived(orderId).catch(logFail(`Buyurtma ${orderId}: yetib kelganini tekshirish`));
    // Holat o'zgarsa xaridorga qisqa xabar (birinchi tekshiruvda emas — u "jo'natildi" xabari bilan birga keladi)
    if (notify && prev.status && st.status && st.status !== prev.status && order.status === 'shipped') {
      const o = orderLines(order, orderId);
      const text = `📍 ${o.num} buyurtmangiz holati (BTS): ${st.status}${st.place ? ' — ' + st.place : ''}\n\nBatafsil: Profil → Buyurtmalarim`;
      const html = `📍 <b>${escStored(o.num)}</b> buyurtmangiz holati (BTS):\n<b>${escHtml(st.status)}</b>${st.place ? ' — ' + escHtml(st.place) : ''}\n\nBatafsil: Profil → Buyurtmalarim`;
      messageCustomer(order, { text, html }).catch(logFail(`Buyurtma ${order.orderNum || ''}: xaridorga xabar`));
    }
    return next;
  } finally {
    btsBusy.delete(orderId);
  }
}

// Yo'ldagi buyurtmalarni har 10 daqiqada BTS'dan tekshiradi
async function sweepBts() {
  if (!bts.configured() || !hasFeature('btsTracking')) return;
  try {
    const all = (await firebaseGet('orders')) || {};
    for (const [id, o] of Object.entries(all)) {
      const f = o?.fulfillment;
      if (!f?.btsId || o.status !== 'shipped') continue;
      if (f.bts?.checkedAt && Date.now() - f.bts.checkedAt < 9 * 60e3) continue;
      await refreshBts(id).catch(e => console.warn('BTS kuzatish:', e.message));
    }
  } catch (e) {
    console.warn('BTS sweep xatosi:', e.message);
  }
}

// Buyurtma filialga yetib kelganmi (BTS holati yoki admin qo'lda yozgan holat bo'yicha) — "Oldim" tugmasi shundan keyin faol
const ARRIVED_RE = /(yetib keldi|filialda|topshirishga tayyor|olib ketishingiz mumkin|topshirildi|yetkazib berildi|прибыл|пункт[еа]? выдачи|готов[оа]? к выдаче|вручен|доставлен|delivered|arrived|ready for pick)/i;
function isArrived(order) {
  const f = order?.fulfillment || {};
  if (f.arrivedAt) return true;
  const b = f.bts || {};
  return ARRIVED_RE.test(b.status || '') || (Array.isArray(b.events) && b.events.some(e => ARRIVED_RE.test(e?.status || '')));
}
// Yetib kelgani birinchi marta aniqlanganda: belgilab qo'yamiz va xaridorga "Oldim" tugmali xabar yuboramiz
async function onMaybeArrived(orderId) {
  const order = await firebaseGet(`orders/${orderId}`);
  if (!order || order.status !== 'shipped' || order.fulfillment?.arrivedAt || !isArrived(order)) return;
  await firebasePatch(`orders/${orderId}/fulfillment`, { arrivedAt: Date.now() });
  botFeatures.sendArrivedPrompt(order, orderId).catch(logFail(`Buyurtma ${orderId}: "yetib keldi" so'rovi`));
}

function publicBts(o) {
  const f = o?.fulfillment || {};
  const b = f.bts || {};
  if (!f.btsId && !b.status) return null;
  return { id: f.btsId || '', status: b.status || '', place: b.place || '', at: b.at || 0, events: Array.isArray(b.events) ? b.events : [],
    checkedAt: b.checkedAt || 0, error: b.error ? true : false, manual: !!b.manual, live: !!f.btsId && bts.configured() && hasFeature('btsTracking'),
    arrived: isArrived(o) };
}

// ===== BTS: do'konning o'z login/paroli (avtomatik kuzatuv) =====
async function loadBtsCredentials() {
  try {
    const c = await firebaseGet('settings/bts');
    if (c && c.username && c.passwordEnc) bts.setCredentials({ username: c.username, password: secretDecrypt(c.passwordEnc), inn: c.inn || '' });
  } catch (e) { console.warn('BTS sozlamalarini yuklashda xato:', e.message); }
}


// Buyurtmani "jo'natildi" qilish (bot va admin panel uchun umumiy): xaridorga chek bilan xabar
async function shipOrder(orderId, { photoFileId = null, buffer = null, imgData = null, note = '', btsId = '', shippedBy = '' }) {
  const order = await firebaseGet(`orders/${orderId}`);
  if (!order) return { error: 'Buyurtma topilmadi.' };
  if (!['confirmed', 'paid', 'shipped'].includes(order.status)) return { error: "Faqat to'lovi tasdiqlangan buyurtmani jo'natish mumkin." };
  const o = orderLines(order, orderId);
  if (!buffer && imgData) {
    const m = String(imgData).match(/^data:image\/[a-z+]+;base64,(.+)$/i);
    if (m) buffer = Buffer.from(m[1], 'base64');
  }
  note = String(note || '').trim().slice(0, 300);
  btsId = String(btsId || '').trim().toUpperCase().slice(0, 40);
  const trackLine = btsId ? `\n🔎 BTS raqami: ${btsId} — holatini Profil → Buyurtmalarim bo'limida kuzatasiz` : '';
  const trackHtml = btsId ? `\n🔎 BTS raqami: <code>${escHtml(btsId)}</code> — holatini <b>Profil → Buyurtmalarim</b> bo'limida kuzatasiz` : '';
  const text =
    `🚚 Buyurtmangiz yo'lga chiqdi!\n\n` +
    `📦 ${o.num} — ${o.products}\n` +
    `BTS pochta orqali muvaffaqiyatli jo'natildi${buffer || photoFileId ? ', chek rasmda 👆' : '.'}` +
    (o.addr ? `\n📍 ${o.addr}` : '') +
    (note ? `\n📝 ${note}` : '') + trackLine +
    `\n\nBuyurtmangiz qo'lingizga yetib borgach, iltimos, mahsulot rasmini va qisqa fikringizni shu yerga yozib yuboring — biz uchun juda muhim 🙏\n\n${SHOP_NAME}'ni tanlaganingiz uchun rahmat! 💜`;
  const html =
    `🚚 <b>Buyurtmangiz yo'lga chiqdi!</b>\n\n` +
    `📦 <b>${escStored(o.num)}</b> — ${escStored(o.products)}\n` +
    `BTS pochta orqali muvaffaqiyatli jo'natildi${buffer || photoFileId ? ', chek rasmda 👆' : '.'}` +
    (o.addr ? `\n📍 ${escStored(o.addr)}` : '') +
    (note ? `\n📝 ${escStored(note)}` : '') + trackHtml +
    `\n\nBuyurtmangiz yetib borgach, iltimos, mahsulot rasmini va qisqa fikringizni yozib yuboring 🙏\n\n<i>${escHtml(SHOP_NAME)}'ni tanlaganingiz uchun rahmat!</i> 💜`;
  const via = await messageCustomer(order, { text, html, photoBuffer: buffer, photoFileId, sticker: 'shipping' });

  await firebasePatch(`orders/${orderId}`, {
    status: 'shipped',
    fulfillment: {
      ...(order.fulfillment || {}), shippedAt: Date.now(), shipProofFileId: photoFileId || null,
      shipProofImg: !photoFileId && imgData ? imgData : (order.fulfillment?.shipProofImg || null),
      shippedBy, shipNote: note || null, customerShipNotifiedVia: via || null,
      ...(btsId ? { btsId, bts: null, btsRaw: null } : {}),
    },
  });
  const btsState = btsId ? await refreshBts(orderId, { notify: false }).catch(() => null) : null;
  if (botInstance) {
    for (const m of order.fulfillment?.adminMessages || []) {
      botInstance.editMessageReplyMarkup({ inline_keyboard: [[{ text: '✅ Buyurtma yuborildi', callback_data: 'noop' }]] }, { chat_id: m.chatId, message_id: m.messageId }).catch(() => {});
    }
  }
  console.log(`🚚 Buyurtma ${o.num} jo'natildi, xaridorga: ${via || 'yetkazilmadi'}`);
  return { via, num: o.num, phone: o.phone, bts: btsState };
}

// ===== EXPRESS =====
app.disable('x-powered-by');
app.set('trust proxy', 1);

// ===== PLATFORMA (faqat asosiy serverda): /s/<do'kon>/ so'rovlari o'sha do'kon jarayoniga yo'naltiriladi =====
const platform = IS_TENANT ? null : require('./platform').createPlatform({
  firebaseGet, firebasePatch, firebaseDelete, userFromInitData, escHtml,
  getAdminIds: () => ADMIN_IDS, getBot: () => botInstance, getMainBotToken: () => BOT_TOKEN, getMainBotUsername: () => botUsername,
  getCard: () => ({ number: CARD_NUMBER, owner: CARD_OWNER }),
  appUrl: () => APP_URL, volumeDir: VOLUME_DIR,
  getPendingOrderTotals: async () => Object.values((await firebaseGet('orders')) || {}).filter(o => o && o.status === 'pending' && o.total).map(o => Number(o.total)),
});
if (platform) {
  app.use(platform.proxy);
  platform.mount(app, { apiRateLimiter, verifyAdmin });
}
app.use(compression());
// Xavfsizlik sarlavhalari. Sahifa faqat Telegram (web.telegram.org) ichida ramkaga qo'yilishi mumkin —
// boshqa saytlar uni o'z sahifasiga yashirincha joylab, bosishlarni o'g'irlay olmaydi (clickjacking)
app.use((req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.setHeader('Content-Security-Policy', "frame-ancestors 'self' https://web.telegram.org https://*.telegram.org");
  if (IS_PROD) res.setHeader('Strict-Transport-Security', 'max-age=15552000');
  next();
});
app.use(express.json({ limit: '10mb' }));

// Statik fayllar faqat ruxsat ro'yxati bo'yicha: rasmlar/videolar va product-types.js.
// Yo'l avval dekodlanadi — "/db%2Ejson", "//server.js", "/%2Edata/..." kabi aylanib o'tishlar ham yopiq.
const PUBLIC_DIRS = new Set(['icons', 'intro', 'stickers']);
const PUBLIC_EXT = /\.(webp|jpe?g|png|svg|gif|ico|mp4|webm|mp3|woff2?)$/i;
const PUBLIC_FILES = new Set(['/product-types.js', '/sub-pay.js', '/themes.js', '/themes.css', '/liquid.css', '/liquid.js']);
function isPublicStatic(rawPath) {
  let p;
  try { p = decodeURIComponent(rawPath); } catch (e) { return false; }
  p = path.posix.normalize(p.replace(/\\/g, '/'));
  if (p.includes('\0') || p.split('/').some(seg => seg.startsWith('.'))) return false;
  if (PUBLIC_FILES.has(p)) return true;
  const segs = p.split('/').filter(Boolean);
  if (!segs.length || !PUBLIC_EXT.test(p)) return false;
  return segs.length === 1 || PUBLIC_DIRS.has(segs[0]);
}

// Platformadagi do'konda sahifaga do'kon ma'lumoti (nomi, tarifi, intro) qo'shib beriladi — sahifa ochilishi bilan
// to'g'ri nom va imkoniyatlar ko'rinadi (TechStore nomi bir lahza ham chiqmaydi)

// ===== Qo'llanma video ovozi (Gemini TTS) =====
const TTS_PAY_SCRIPT = [
  "Assalomu alaykum! Buyurtma uchun to'lovni uch oddiy qadamda qilamiz.",
  "Manzilni kiritib, «To'lovga o'tish»ni bosganingizda shu sahifa ochiladi.",
  "Birinchi qadam: karta raqami yonidagi tugmani bosib, raqamni nusxalang.",
  "Ikkinchi qadam: Click, Payme yoki o'zingiz ishlatadigan boshqa bank ilovasini oching va aynan shu summani o'tkazing. Oxiridagi raqamlarni ham o'zgartirmang — to'lovingiz shu bo'yicha avtomatik aniqlanadi.",
  "Uchinchi qadam: pulni o'tkazgach, «To'lovni tekshirish» tugmasini bosing.",
  "To'lov tushishi bilan buyurtmangiz avtomatik tasdiqlanadi va Telegram'ga xabar keladi.",
  "Buyurtma holatini Profil bo'limidagi «Buyurtmalarim»dan kuzatib borasiz. Xaridingiz uchun rahmat!",
];
async function geminiTts(key, text, voice) {
  const model = process.env.GEMINI_TTS_MODEL || 'gemini-2.5-flash-preview-tts';
  const prompt = `Read this Uzbek (Latin script) text aloud in fluent, natural Uzbek pronunciation, with a warm, friendly and clear tone, at a calm moderate pace, like a professional app tutorial narrator:\n${text}`;
  for (let attempt = 0; attempt < 3; attempt++) {
    const res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', 'x-goog-api-key': key },
      body: JSON.stringify({ contents: [{ parts: [{ text: prompt }] }], generationConfig: { responseModalities: ['AUDIO'], speechConfig: { voiceConfig: { prebuiltVoiceConfig: { voiceName: voice } } } } }),
    });
    const d = await res.json().catch(() => ({}));
    const b64 = d?.candidates?.[0]?.content?.parts?.find(p => p.inlineData)?.inlineData?.data;
    if (res.ok && b64) return Buffer.from(b64, 'base64');
    if (attempt === 2 || (res.status !== 429 && res.status < 500)) throw new Error(d?.error?.message || `TTS ${res.status}`);
    await new Promise(r => setTimeout(r, 4000 * (attempt + 1)));
  }
}
function pcmToWav(pcm, rate) {
  const h = Buffer.alloc(44);
  h.write('RIFF', 0); h.writeUInt32LE(36 + pcm.length, 4); h.write('WAVE', 8); h.write('fmt ', 12);
  h.writeUInt32LE(16, 16); h.writeUInt16LE(1, 20); h.writeUInt16LE(1, 22); h.writeUInt32LE(rate, 24);
  h.writeUInt32LE(rate * 2, 28); h.writeUInt16LE(2, 32); h.writeUInt16LE(16, 34); h.write('data', 36); h.writeUInt32LE(pcm.length, 40);
  return Buffer.concat([h, pcm]);
}

let indexTpl = null;
app.get('/', (req, res) => {
  res.setHeader('Cache-Control', 'no-cache');
  if (!indexTpl) indexTpl = versionAssets(MIN.index || fs.readFileSync(path.join(__dirname, 'index.html'), 'utf8'));
  // Dizayn sahifa chizilishidan oldin qo'llanadi (eski dizayn bir lahza ham ko'rinmasin)
  const themeJs = `<script>window.SHOP_THEME=${JSON.stringify(SHOP_THEME).replace(/</g, '\\u003c')};</script>`;
  const guard = antiTheft(req);
  if (!IS_TENANT) return sendHtmlCached(req, res, indexTpl.replace('<title>TechStore</title>', () => `<title>TechStore</title>\n${guard}${themeJs}`));
  const info = {
    id: SHOP_ID, name: SHOP_NAME, plan: SHOP_PLAN, planName: PLAN_INFO[SHOP_PLAN]?.name || SHOP_PLAN,
    features: PLAN_FEATURES[SHOP_PLAN] || [], intro: SHOP_INTRO, desc: process.env.SHOP_DESC || '',
    contact: process.env.SHOP_CONTACT || '', logo: /^\/api\/platform\/logo\/[a-z0-9-]+\?v=[a-z0-9]+$/.test(process.env.SHOP_LOGO || '') ? process.env.SHOP_LOGO : '', platformBot: process.env.PLATFORM_BOT || '', productLimit: Number.isFinite(PLAN_LIMITS[SHOP_PLAN]?.products) ? PLAN_LIMITS[SHOP_PLAN].products : null,
  };
  const json = JSON.stringify(info).replace(/</g, '\\u003c');
  sendHtmlCached(req, res, indexTpl.replace('<title>TechStore</title>', () => `<title>${escHtml(SHOP_NAME)}</title>\n${guard}<script>window.SHOP_INFO=${json};</script>\n${themeJs}`));
});
// Bosh sahifa (~800 KB) har so'rovda qayta siqilmasin: tayyor gzip/br nusxa va ETag (o'zgarmagan bo'lsa 304)
const htmlCache = new Map();
function sendHtmlCached(req, res, html) {
  let e = htmlCache.get(html);
  if (!e) {
    e = { etag: '"' + crypto.createHash('sha1').update(html).digest('base64url').slice(0, 27) + '"', raw: Buffer.from(html) };
    e.br = zlib.brotliCompressSync(e.raw, { params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 9 } });
    e.gz = zlib.gzipSync(e.raw, { level: 9 });
    if (htmlCache.size > 8) htmlCache.clear();
    htmlCache.set(html, e);
  }
  // Bosh sahifa har safar tekshirilsin (WebView eski HTML/JS'ni keshlab qolmasin — yangi deploy darhol ko'rinadi)
  res.setHeader('Cache-Control', 'no-cache');
  res.setHeader('ETag', e.etag);
  res.setHeader('Vary', 'Accept-Encoding');
  res.type('html');
  if (String(req.headers['if-none-match'] || '').split(/\s*,\s*/).some(t => t.replace(/^W\//, '') === e.etag)) return res.status(304).end();
  const ae = String(req.headers['accept-encoding'] || '');
  const enc = /\bbr\b/.test(ae) ? 'br' : /\bgzip\b/.test(ae) ? 'gzip' : null;
  if (enc) res.setHeader('Content-Encoding', enc);
  res.end(enc === 'br' ? e.br : enc === 'gzip' ? e.gz : e.raw);
}

// Rasmlar va ikonalar keshlanadi, index.html esa har doim yangilanadi
const staticFiles = express.static(path.join(__dirname), {
  index: false, dotfiles: 'deny',
  // Rasmlar 7 kun keshlanadi; JS/CSS esa har safar tekshiriladi (o'zgarmagan bo'lsa 304 — tez),
  // aks holda deploy'dan keyin telefon bir hafta eski dizayn fayllarini ishlatib qoladi
  setHeaders: (res, fp) => res.setHeader('Cache-Control', /\.(js|css)$/.test(fp) ? 'no-cache' : 'public, max-age=604800'),
});
// index.html dagi JS/CSS havolalariga fayl mazmunidan olingan versiya: yangi deploy — yangi manzil
const ASSET_FILES = ['themes.css', 'themes.js', 'liquid.css', 'liquid.js', 'product-types.js', 'sub-pay.js'];
// ===== Kodni o'qishni qiyinlashtirish (minify/obfuscate) =====
// Serverga yuklanadigan JS'lar va index.html ichidagi skriptlar ishga tushishda bir marta siqiladi:
// izohlar/bo'shliqlar olib tashlanadi, ichki o'zgaruvchilar qisqaradi (global nomlar — onclick'lar — saqlanadi).
// Xato bo'lsa asl nusxa ishlatiladi (sahifa hech qachon buzilmaydi). NO_MINIFY=1 bilan o'chiriladi.
const MIN = { index: null, assets: {}, ready: false };
async function buildMin() {
  if (process.env.NO_MINIFY === '1') { MIN.ready = true; return; }
  let terser; try { terser = require('terser'); } catch (e) { console.warn('minify: terser yo\'q, asl nusxa'); MIN.ready = true; return; }
  const opt = { compress: true, mangle: { toplevel: false }, format: { comments: false } };
  const minifiableJs = ['themes.js', 'liquid.js', 'product-types.js', 'sub-pay.js'];
  for (const f of minifiableJs) {
    try { const src = fs.readFileSync(path.join(__dirname, f), 'utf8'); const r = await terser.minify(src, opt); if (r && r.code) MIN.assets[f] = r.code; }
    catch (e) { console.warn('minify ' + f + ':', e.message); }
  }
  try {
    let html = fs.readFileSync(path.join(__dirname, 'index.html'), 'utf8');
    const parts = html.split(/(<script>[\s\S]*?<\/script>)/g);
    for (let i = 0; i < parts.length; i++) {
      const m = /^<script>([\s\S]*)<\/script>$/.exec(parts[i]); if (!m) continue;
      try { const r = await terser.minify(m[1], opt); if (r && r.code != null) parts[i] = '<script>' + r.code.replace(/<\/script/gi, '<\\/script') + '</script>'; }
      catch (e) { console.warn('minify inline:', e.message); }   // shu blok asl holida qoladi
    }
    MIN.index = parts.join('').replace(/<!--(?!\[if)[\s\S]*?-->/g, '');
  } catch (e) { console.warn('minify index.html:', e.message); }
  MIN.ready = true;
  indexTpl = null;   // yangi (siqilgan) manba va to'g'ri ?v= xeshlar bilan qayta qurilsin
  try { assetCache.clear(); htmlCache.clear(); } catch (e) {}   // boshlanishda asl nusxa keshlanib qolgan bo'lsa
}
function assetRaw(f) { return MIN.assets[f] ? Buffer.from(MIN.assets[f]) : fs.readFileSync(path.join(__dirname, f)); }
function versionAssets(html) {
  for (const f of ASSET_FILES) {
    let v = '';
    try { v = crypto.createHash('sha1').update(assetRaw(f)).digest('hex').slice(0, 10); } catch (e) { continue; }
    html = html.split(`"${f}"`).join(`"${f}?v=${v}"`).split(`'${f}'`).join(`'${f}?v=${v}'`);
  }
  return html;
}
// Nusxa ko'chirishga qarshi: do'kon sahifasi faqat o'z domenida ishlaydi + yashirin egalik belgisi.
// Fayllar boshqa saytga ko'chirilsa, tashrifchilar asl do'konga yo'naltiriladi. Mahalliy (dev/test) — ta'sirsiz.
function antiTheft(req) {
  if (process.env.ANTI_THEFT === '0') return '';
  const host = String(req.hostname || '').toLowerCase().replace(/^www\./, '');
  if (!host || host === 'localhost' || host.indexOf('127.') === 0 || host === '::1') return '';
  const extra = String(process.env.EXTRA_HOSTS || '').toLowerCase().split(',').map(s => s.trim().replace(/^www\./, '')).filter(Boolean);
  const allow = [host].concat(extra);
  const owner = (APP_URL && APP_URL.indexOf('your-app') < 0) ? APP_URL : '';
  const sig = 'TechStore \u00a9 Tojiboyev Jahongir';
  const mark = Buffer.from('TS|' + host + '|' + Date.now().toString(36)).toString('base64');
  const j = JSON.stringify;
  return `<!-- ${sig} \u2014 ${mark} -->\n<script>(function(){try{var h=location.hostname.toLowerCase().replace(/^www\\./,'');if(!h||h==='localhost'||h.indexOf('127.')===0)return;var a=${j(allow)};if(a.indexOf(h)<0){var u=${j(owner)};if(u){location.replace(u)}else{document.documentElement.innerHTML="<body style='background:#06060f'></body>"}}}catch(e){}})();window.__S=${j(mark)};</script>`;
}
// Asosiy JS/CSS: bir marta siqilgan nusxa xotiradan; manzilda ?v=<mazmun xeshi> bo'lsa telefon uni
// qayta so'ramaydi (yangi deploy — yangi manzil), aks holda ETag bilan 304
const assetCache = new Map();
app.use((req, res, next) => {
  const f = req.path.slice(1);
  if (req.method !== 'GET' && req.method !== 'HEAD' || !ASSET_FILES.includes(f)) return next();
  let e = assetCache.get(f);
  if (!e) {
    let raw;
    try { raw = assetRaw(f); } catch (err) { return next(); }
    e = { raw, etag: '"' + crypto.createHash('sha1').update(raw).digest('hex').slice(0, 10) + '"',
      br: zlib.brotliCompressSync(raw, { params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 9 } }), gz: zlib.gzipSync(raw, { level: 9 }) };
    assetCache.set(f, e);
  }
  const versioned = e.etag === `"${req.query.v}"`;
  res.setHeader('Cache-Control', versioned ? 'public, max-age=31536000, immutable' : 'no-cache');
  res.setHeader('ETag', e.etag);
  res.setHeader('Vary', 'Accept-Encoding');
  res.type(f.endsWith('.css') ? 'css' : 'js');
  if (String(req.headers['if-none-match'] || '').split(/\s*,\s*/).some(t => t.replace(/^W\//, '') === e.etag)) return res.status(304).end();
  const ae = String(req.headers['accept-encoding'] || '');
  const enc = /\bbr\b/.test(ae) ? 'br' : /\bgzip\b/.test(ae) ? 'gzip' : null;
  if (enc) res.setHeader('Content-Encoding', enc);
  res.end(enc === 'br' ? e.br : enc === 'gzip' ? e.gz : e.raw);
});
app.use((req, res, next) => (isPublicStatic(req.path) ? staticFiles(req, res, next) : next()));

app.get('/health', (req, res) => {
  res.json({ status: 'ok' });
});

// ===== RATE LIMITER MIDDLEWARE (DDoS & Spamdan himoya) =====
const requestTracker = new Map(); // kalit (IP yoki Telegram foydalanuvchisi) -> so'rov vaqtlari

// Eski IP yozuvlarini vaqti-vaqti bilan tozalash (xotira o'smasligi uchun)
setInterval(() => {
  const cutoff = Date.now() - 60 * 1000;
  for (const [ip, timestamps] of requestTracker) {
    if (!timestamps.length || timestamps[timestamps.length - 1] < cutoff) requestTracker.delete(ip);
  }
}, 5 * 60 * 1000).unref();

function apiRateLimiter(req, res, next) {
  // req.ip — "trust proxy" orqali Railway qo'ygan haqiqiy IP (X-Forwarded-For'ning birinchi qiymatini mijoz soxtalashtira oladi)
  const ip = String(req.ip || req.socket.remoteAddress || '');
  const isLocal = isLocalReq(req);

  if (isLocal) {
    return next();
  }

  // Telegram imzosi to'g'ri bo'lsa — IP emas, foydalanuvchi bo'yicha hisoblanadi: mobil internetda ko'p xaridor
  // bitta umumiy IP'dan chiqadi va bir-birining limitini yeb qo'ymasin. Admin cheklanmaydi (panel ko'p so'rov yuboradi).
  let key = 'ip:' + ip, limit = 120;   // imzosiz so'rovlar: 1 daqiqada 120 ta (bitta IP)
  const initData = req.headers['x-telegram-init-data'];
  if (initData && verifyTelegramAuth(initData)) {
    let uid = '';
    try { uid = String(JSON.parse(new URLSearchParams(initData).get('user') || '{}').id || ''); } catch (_) {}
    if (uid && ADMIN_IDS.includes(uid)) return next();
    if (uid) { key = 'u:' + uid; limit = 120; }
  }
  const now = Date.now();
  const windowMs = 60 * 1000; // 1 daqiqa (60000 ms)

  if (!requestTracker.has(key)) {
    requestTracker.set(key, []);
  }

  const timestamps = requestTracker.get(key);
  // 1 daqiqadan eski vaqtlarni tozalash
  while (timestamps.length > 0 && timestamps[0] < now - windowMs) {
    timestamps.shift();
  }

  if (timestamps.length >= limit) {
    console.warn(`🚫 Spam aniqlandi! Bloklandi: ${key}`);
    return res.status(429).json({ error: "Ko'p so'rov yuborildi. Iltimos 1 daqiqa kuting." });
  }

  timestamps.push(now);
  next();
}

// ===== IN-MEMORY PENDING PAYMENTS SYSTEM =====
const pendingPayments = []; // array of { amount, userId, userName, orderNum, phone, addr, ts, firebaseKey }

// Sync pending payments with Firebase DB (Resilient to server restarts)
async function loadPendingPayments() {
  try {
    const data = await firebaseGet('pending_payments');
    if (data) {
      pendingPayments.length = 0; // Clear local array
      Object.keys(data).forEach(key => {
        pendingPayments.push({ ...data[key], firebaseKey: key });
      });
      console.log(`📝 Loaded ${pendingPayments.length} pending payments from Firebase`);
    }
  } catch (e) {
    console.warn("⚠️ Failed to load pending payments from Firebase:", e.message);
  }
}

async function registerPendingPaymentInDb(payment) {
  try {
    if (storageMode !== 'firebase') throw new Error('local');
    const res = await fetch(await fbUrl('pending_payments'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payment)
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const result = await res.json();
    payment.firebaseKey = result.name;
    pendingPayments.push(payment);
    console.log(`📝 Payment registered: ${payment.amount} UZS for order ${payment.orderNum}`);
  } catch (e) {
    console.warn("⚠️ Failed to register pending payment in Firebase, writing to local db.json:", e.message);
    const key = 'local_' + Date.now() + '_' + Math.floor(Math.random() * 1000);
    payment.firebaseKey = key;
    
    // Save to local db.json
    let dbData = readLocalDb();
    dbData = setNestedValue(dbData, `pending_payments/${key}`, payment);
    writeLocalDb(dbData);
    
    pendingPayments.push(payment);
  }
}

async function deletePendingPaymentFromDb(payment) {
  try {
    if (payment.firebaseKey) {
      await firebaseDelete(`pending_payments/${payment.firebaseKey}`);
    }
    const idx = pendingPayments.indexOf(payment);
    if (idx !== -1) pendingPayments.splice(idx, 1);
  } catch (e) {
    console.warn("⚠️ Failed to delete pending payment from Firebase:", e.message);
    const idx = pendingPayments.indexOf(payment);
    if (idx !== -1) pendingPayments.splice(idx, 1);
  }
}

// ===== MUTABLE SETTINGS SYNC =====
async function loadSettingsFromDb() {
  try {
    const settings = await firebaseGet('settings');
    if (settings) {
      if (settings.bot?.token) {
        BOT_TOKEN = settings.bot.token;
        initializeTelegramBot();
      }
      if (settings.admin?.telegramIds) {
        ADMIN_IDS = settings.admin.telegramIds.split(',').map(id => id.trim()).filter(Boolean);
      }
      if (settings.card?.number) CARD_NUMBER = settings.card.number;
      if (settings.card?.owner) CARD_OWNER = settings.card.owner;
      if (typeof settings.shop?.channel === 'string') SHOP_CHANNEL = settings.shop.channel;
      if (typeof settings.shop?.autoPost === 'boolean') SHOP_AUTOPOST = settings.shop.autoPost;
      if (typeof settings.shop?.intro === 'boolean') SHOP_INTRO = settings.shop.intro;
      if (Array.isArray(settings.shop?.categories)) applyCategories(settings.shop.categories);
      if (settings.shop?.theme) SHOP_THEME = cleanTheme(settings.shop.theme) || SHOP_THEME;
      if (typeof settings.payment?.clickUrl === 'string') CLICK_URL = cleanClickUrl(settings.payment.clickUrl) || '';
      if (settings.payment && typeof settings.payment.channelId === 'string') PAYMENT_CHANNEL = { id: settings.payment.channelId, title: settings.payment.channelTitle || '' };
      console.log("⚙️ Settings loaded from Firebase");
    }
  } catch (e) {
    console.warn("⚠️ Failed to load settings from Firebase:", e.message);
  }
}

// Telegram WebApp initData verifikatsiyasi (HMAC-SHA256)
function verifyTelegramAuth(initData) {
  if (!initData || !BOT_TOKEN) return false;
  
  try {
    const urlParams = new URLSearchParams(initData);
    const hash = urlParams.get('hash');
    urlParams.delete('hash');
    
    // Kalitlarni alifbo tartibida saralash
    const keys = Array.from(urlParams.keys()).sort();
    const dataCheckString = keys.map(key => `${key}=${urlParams.get(key)}`).join('\n');
    
    // Bot tokenidan maxfiy kalit yaratish
    const secretKey = crypto.createHmac('sha256', 'WebAppData').update(BOT_TOKEN).digest();
    const generatedHash = crypto.createHmac('sha256', secretKey).update(dataCheckString).digest('hex');
    
    const a = Buffer.from(generatedHash, 'hex'), b = Buffer.from(String(hash || ''), 'hex');
    if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return false;
    // Eski (o'g'irlangan yoki logga tushgan) initData abadiy ishlamasin
    const authDate = Number(urlParams.get('auth_date')) * 1000;
    if (!authDate || Date.now() - authDate > INIT_DATA_MAX_AGE_MS) return false;
    return true;
  } catch(e) {
    return false;
  }
}
const INIT_DATA_MAX_AGE_MS = 48 * 3600e3;

// Admin Authorization Middleware (InitData bo'yicha)
function verifyAdmin(req, res, next) {
  const initData = req.headers['x-telegram-init-data'];
  const isLocal = isLocalReq(req);
  
  if (isLocal) {
    if (!initData) {
      req.adminUser = { id: 'mock-admin', first_name: 'Local', last_name: 'Admin', username: 'local_admin' };
      return next();
    }
    
    let isValid = verifyTelegramAuth(initData);
    if (!isValid) {
      isValid = true; // Local dev bypass for invalid signature
    }
    
    if (isValid) {
      try {
        const urlParams = new URLSearchParams(initData);
        const userStr = urlParams.get('user');
        if (userStr) {
          req.adminUser = JSON.parse(userStr);
        } else {
          req.adminUser = { id: 'mock-admin', first_name: 'Local', last_name: 'Admin', username: 'local_admin' };
        }
        return next();
      } catch (e) {
        req.adminUser = { id: 'mock-admin', first_name: 'Local', last_name: 'Admin', username: 'local_admin' };
        return next();
      }
    }
  }
  
  if (!initData || !verifyTelegramAuth(initData)) {
    console.warn(`⚠️ Security: Unauthorized admin attempt from IP: ${req.ip}`);
    return res.status(401).json({ error: "Xavfsizlik xatosi: Siz admin emassiz yoki sessiya muddati tugagan" });
  }
  
  try {
    const urlParams = new URLSearchParams(initData);
    const userStr = urlParams.get('user');
    if (!userStr) return res.status(401).json({ error: "Foydalanuvchi ma'lumotlari topilmadi" });
    
    const user = JSON.parse(userStr);
    const userId = String(user.id);
    
    // Admin ro'yxati bo'sh bo'lsa — hech kim admin emas (aks holda birinchi kirgan odam admin bo'lib qolardi)
    if (!ADMIN_IDS.length) return res.status(403).json({ error: "Admin belgilanmagan: Railway Variables'ga ADMIN_IDS qo'shing" });
    if (ADMIN_IDS.includes(userId)) {
      req.adminUser = user;
      return next();
    }
  } catch(e) {
    return res.status(400).json({ error: "Noto'g'ri initData formati" });
  }
  
  return res.status(403).json({ error: "Sizda admin huquqi yo'q!" });
}

// ===== TARIF CHEKLOVLARI (platformadagi do'konlar uchun) =====
const PLAN_ROUTE_GATES = [
  [/^\/api\/admin\/assistant/, 'assistant'],
  [/^\/api\/admin\/products\/ai-fill/, 'ai'],
  [/^\/api\/admin\/(models3d|products\/[^/]+\/model3d)/, 'model3d'],
  [/^\/api\/admin\/products\/[^/]+\/post-channel/, 'autopost'],
  [/^\/api\/admin\/stickers/, 'stickers'],
  [/^\/api\/admin\/(payment-hook|payment-channel|paywatch)/, 'autoPayment'],
  [/^\/api\/admin\/bts-settings/, 'btsTracking'],
  [/^\/api\/payment-hook\//, 'autoPayment'],
  [/^\/api\/admin\/weekly-insights/, 'reports'],
  [/^\/api\/me\/orders\/[^/]+\/review/, 'reviews'],
  [/^\/api\/me\/waitlist/, 'reminders'],
];
const { PLANS: PLAN_INFO, minPlanFor } = require('./plans');
function planDenied(feature) {
  return { error: `Bu imkoniyat "${PLAN_INFO[minPlanFor(feature)].name}" tarifida mavjud`, upgrade: minPlanFor(feature), feature };
}
if (IS_TENANT) {
  app.use((req, res, next) => {
    for (const [re, f] of PLAN_ROUTE_GATES) if (re.test(req.path) && !hasFeature(f)) return res.status(403).json(planDenied(f));
    next();
  });
}

// ===== PUBLIC REST API =====
// Ochiq so'rovlarda ichki xato matni mijozga ko'rsatilmaydi (faqat logga yoziladi)
function logRes500(res, e) {
  console.error('API xato:', e && e.stack || e);
  res.status(500).json({ error: "Serverda xatolik, birozdan keyin qayta urinib ko'ring" });
}

// Karta ma'lumotlarini olish
app.get('/api/public-settings', apiRateLimiter, (req, res) => {
  res.json({
    card: {
      number: CARD_NUMBER,
      owner: CARD_OWNER
    },
    clickUrl: CLICK_URL,
    assistant: assistant.publicContact(),
    botUsername,
    channel: SHOP_CHANNEL,
    autoPost: SHOP_AUTOPOST,
    shop: {
      id: SHOP_ID || null, name: SHOP_NAME, tenant: IS_TENANT, plan: SHOP_PLAN,
      features: IS_TENANT ? (PLAN_FEATURES[SHOP_PLAN] || []) : null,
      productLimit: IS_TENANT ? (PLAN_LIMITS[SHOP_PLAN]?.products ?? null) : null,
      contact: process.env.SHOP_CONTACT || '', desc: process.env.SHOP_DESC || '',
      intro: SHOP_INTRO,
      categories: SHOP_CATEGORIES,
      theme: SHOP_THEME,
    },
  });
});

// Suffix hisoblash API
app.get('/api/unique-suffix', apiRateLimiter, async (req, res) => {
  const price = parseInt(req.query.price) || 0;
  const suffix = (await uniqueSuffixFor(price)) || 0;
  res.json({ suffix, amount: price + suffix });
});

// Mahsulotlarni olish
// ===== RASMLAR: bazadagi base64 rasmlar o'rniga kichraytirilgan, keshlanadigan havolalar =====
const imgVersionCache = new Map();
function imgVersion(pid, i, src) {
  const key = `${pid}:${i}:${src.length}`;
  let v = imgVersionCache.get(key);
  if (!v) {
    // 'r3' — manzillar yangilandi (buzuq WebP keshlari): telefon avval keshlab qolgan xato javobni qayta ishlatmasin
    v = crypto.createHash('sha1').update('r3').update(src.slice(0, 4096)).update(String(src.length)).digest('hex').slice(0, 10);
    if (imgVersionCache.size > 2000) imgVersionCache.clear();
    imgVersionCache.set(key, v);
  }
  return v;
}
function imgUrl(pid, i, src, w) {
  return `/api/img/${encodeURIComponent(pid)}/${i}?w=${w}&v=${imgVersion(pid, i, src)}`;
}
const isDataImg = (src) => typeof src === 'string' && src.startsWith('data:image/');

// Reyting va sharhlar soni FAQAT haqiqiy xaridorlar fikrlaridan hisoblanadi (o'ylab topilgan raqamlar ko'rsatilmaydi)
let ratingsCache = null, ratingsCacheAt = 0;
async function getRealRatings(force = false) {
  if (!force && ratingsCache && Date.now() - ratingsCacheAt < 60000) return ratingsCache;
  const all = (await firebaseGet('reviews')) || {};
  const map = {};
  for (const [pid, revs] of Object.entries(all)) {
    const list = Object.values(revs || {}).filter(r => r && r.rating);
    if (list.length) map[pid] = { count: list.length, avg: Math.round(list.reduce((s, r) => s + Number(r.rating), 0) / list.length * 10) / 10 };
  }
  ratingsCache = map; ratingsCacheAt = Date.now();
  return map;
}
function invalidateRatings() { ratingsCacheAt = 0; }
function withRealRating(p, ratings) {
  if (!p) return p;
  const r = ratings && ratings[String(p.id)];
  return { ...p, rating: r ? r.avg : null, reviews: r ? r.count : 0 };
}

function publicProduct(p, now = Date.now(), ratings = null) {
  if (!p) return p;
  const out = ratings ? withRealRating(p, ratings) : { ...p };
  // Muddati o'tgan chegirma ko'rsatilmaydi (narx o'zgarmaydi, faqat eski narx/foiz yashiriladi)
  if (out.discountUntil && out.discountUntil <= now && out.discount > 0) { out.discount = 0; out.discountUntil = null; }
  // Bo'sh/noto'g'ri rasmlar chiqarib tashlanadi (eski ma'lumotda birinchi rasm "" bo'lib qolgan bo'lishi mumkin —
  // shunda kartochkada rasm o'rniga iconka, detalda bo'sh slayd chiqardi). Asl indeks /api/img uchun saqlanadi.
  const imgsRaw = Array.isArray(p.images) && p.images.length ? p.images : (p.image ? [p.image] : []);
  out.images = imgsRaw.map((src, i) => (typeof src === 'string' && src.trim()) ? (isDataImg(src) ? imgUrl(p.id, i, src, 1080) : src) : null).filter(Boolean);
  const ck = cutoutKey(p);
  out.cutout = ck ? `/api/cutout/${encodeURIComponent(p.id)}?v=${ck.key.split('_').pop()}` : null;
  out.depth = ck ? `/api/depth/${encodeURIComponent(p.id)}?v=${ck.key.split('_').pop()}` : null;
  const v3 = view3dSource(p);
  if (v3) {
    const vk = v3.key.split('_').pop();
    out.view3d = { img: v3.kind === 'b' ? `/api/banner-img/${encodeURIComponent(p.id)}?v=${bannerKey(p).key.split('_b').pop()}` : out.cutout,
      depth: `/api/depth/${encodeURIComponent(p.id)}?v=${vk}2${v3.kind}` };
    out.depth = out.view3d.depth;
  }
  out.model3d = model3d.publicInfo(p);
  out.model3dTurn = out.model3d ? model3d.turnInfo(p) : null;
  delete out.model3dTg;
  const bk = bannerKey(p);
  out.banner = bk ? `/api/banner-img/${encodeURIComponent(p.id)}?v=${bk.key.split('_b').pop()}` : null;
  out.bannerReady = bannerReady(p);
  if (out.bannerImage && !/^https:/i.test(out.bannerImage)) delete out.bannerImage;
  delete out.bannerHidden;
  // Kartochka rasmi: birinchi bo'sh BO'LMAGAN rasm (asl indeksi bilan — proksi o'sha indeksni o'qiydi)
  const fi = imgsRaw.findIndex(s => typeof s === 'string' && s.trim());
  const first = fi >= 0 ? imgsRaw[fi] : null;
  out.image = first ? (isDataImg(first) ? imgUrl(p.id, fi, first, 480) : first) : (isDataImg(p.image) ? null : (typeof p.image === 'string' && p.image.trim() ? p.image : null));
  return out;
}

// Admin panel tahrirlashda qaytgan /api/img/... havolalarini asl rasmga almashtiradi
function resolveImgRefs(images, raw) {
  if (!Array.isArray(images)) return images;
  const rawImgs = raw ? (Array.isArray(raw.images) && raw.images.length ? raw.images : (raw.image ? [raw.image] : [])) : [];
  return images.map(src => {
    const m = typeof src === 'string' && src.match(/^\/api\/img\/([^/]+)\/(\d+)/);
    if (!m) return src;
    return (raw && String(raw.id) === decodeURIComponent(m[1]) && rawImgs[Number(m[2])]) || null;
  }).filter(Boolean);
}

const resizedCache = new Map();
// ffmpeg WebP'ni quvurga (pipe:1) yozganda faylni orqaga qaytib tuzata olmaydi: kattaroq rasmda (~32 KB+)
// RIFF hajmi 0 qoladi va hajm fayl oxiriga qo'shilib ketadi — brauzer bunday faylni ocholmaydi.
// Bo'laklarni sanab, ortiqchasini kesamiz va hajmni to'g'ri yozamiz.
function fixPipedWebp(buf) {
  if (!buf || buf.length < 20 || buf.toString('latin1', 0, 4) !== 'RIFF' || buf.toString('latin1', 8, 12) !== 'WEBP') return buf;
  let off = 12;
  while (off + 8 <= buf.length) {
    const size = buf.readUInt32LE(off + 4);
    const next = off + 8 + size + (size & 1);
    if (next > buf.length) break;
    off = next;
  }
  if (off <= 12) return buf;
  const out = Buffer.from(buf.subarray(0, off));
  out.writeUInt32LE(off - 8, 4);
  return out;
}
function resizeImage(buf, w) {
  return new Promise((resolve, reject) => {
    const ffPath = (() => { try { return require('ffmpeg-static'); } catch (_) { return null; } })();
    if (!ffPath) return reject(new Error('ffmpeg yo\'q'));
    const ff = require('child_process').spawn(ffPath, ['-hide_banner', '-loglevel', 'error', '-i', 'pipe:0',
      '-vf', `scale='min(${w},iw)':-2`, '-frames:v', '1', '-c:v', 'libwebp', '-quality', '80', '-f', 'webp', 'pipe:1']);
    const out = [];
    ff.stdout.on('data', d => out.push(d));
    ff.on('error', reject);
    ff.on('close', code => code === 0 && out.length ? resolve(fixPipedWebp(Buffer.concat(out))) : reject(new Error('ffmpeg ' + code)));
    ff.stdin.on('error', () => {});
    ff.stdin.end(buf);
  });
}

// Tashqi sayt rasmlari (banner uchun) server orqali: ba'zi saytlar boshqa domendan to'g'ridan-to'g'ri
// ochishni bloklaydi. Faqat ruxsat etilgan rasm saytlari, kichraytirib keshlanadi.
const PROXY_HOSTS = new Set(['store.storeimages.cdn-apple.com', 'upload.wikimedia.org', 'images.samsung.com', 'oasis.opstatics.com',
  'dji-official-fe.djicdn.com', 'assets.gopro.com', 'i02.appmifile.com', 'i.dell.com', 'assets.bose.com', 'resource.logitech.com',
  'www.pngmart.com', 'images.unsplash.com']);
const proxyCache = new Map();
app.get('/api/img-proxy', async (req, res) => {
  try {
    let u;
    try { u = new URL(String(req.query.u || '')); } catch (_) { return res.status(400).end(); }
    if (u.protocol !== 'https:' || !PROXY_HOSTS.has(u.hostname)) return res.status(403).end();
    const w = Math.max(120, Math.min(1200, parseInt(req.query.w) || 700));
    const key = `${u.href}|${w}`;
    let hit = proxyCache.get(key);
    if (!hit) {
      const r = await fetch(u.href, { headers: { 'User-Agent': 'Mozilla/5.0 (TechStore image proxy)', Accept: 'image/avif,image/webp,image/png,image/jpeg,*/*' }, signal: AbortSignal.timeout(15000) });
      const type = (r.headers.get('content-type') || '').split(';')[0];
      if (!r.ok || !type.startsWith('image/')) {
        proxyCache.set(key, { fail: true, at: Date.now() });
        return res.status(404).end();
      }
      const orig = Buffer.from(await r.arrayBuffer());
      let out = { type, buf: orig };
      try { const webp = await resizeImage(orig, w); if (webp.length < orig.length) out = { type: 'image/webp', buf: webp }; } catch (_) {}
      hit = out;
      if (proxyCache.size > 120) proxyCache.delete(proxyCache.keys().next().value);
      proxyCache.set(key, hit);
    } else if (hit.fail) {
      if (Date.now() - hit.at < 30 * 60e3) return res.status(404).end();
      proxyCache.delete(key);
      return res.redirect(302, req.originalUrl);
    }
    res.setHeader('Content-Type', hit.type);
    res.setHeader('Cache-Control', 'public, max-age=604800');
    res.end(hit.buf);
  } catch (e) {
    res.status(502).end();
  }
});

// ===== BANNER UCHUN "3D" KO'RINISH: mahsulot suratining foni AI bilan olib tashlanadi =====
// Natija diskda keshlanadi (bir mahsulot rasmi uchun bir marta hisoblanadi).
const CUTOUT_DIR = path.join(VOLUME_DIR || path.join(__dirname, 'data'), 'cutouts');
const cutoutJobs = new Map();
function cutoutKey(p) {
  const imgs = Array.isArray(p.images) && p.images.length ? p.images : (p.image ? [p.image] : []);
  const src = imgs[0];
  if (!src) return null;
  return { src, key: `${p.id}_${crypto.createHash('sha1').update(String(src).slice(0, 4096)).update(String(src.length)).digest('hex').slice(0, 12)}` };
}
async function loadImageSource(src) {
  const m = String(src).match(/^data:image\/[a-z+]+;base64,(.+)$/i);
  if (m) return Buffer.from(m[1], 'base64');
  const loc = String(src).match(/^local:([A-Za-z0-9_.-]+)$/);
  if (loc) return fs.readFileSync(path.join(CUTOUT_DIR, 'banner-src', loc[1]));
  if (!/^https:\/\//i.test(src)) throw new Error('rasm manzili yaroqsiz');
  // Ba'zi saytlar (CDN) bitta turdagi so'rovni bloklaydi — bir nechta variant bilan urinib ko'ramiz
  const variants = [
    { 'User-Agent': 'Mozilla/5.0 (TechStore image proxy)', Accept: 'image/avif,image/webp,image/png,image/jpeg,*/*' },
    { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36', Accept: 'image/avif,image/webp,image/png,image/jpeg,image/*,*/*;q=0.8', 'Accept-Language': 'en-US,en;q=0.9', Referer: new URL(src).origin + '/' },
    { 'User-Agent': 'curl/8.5.0', Accept: '*/*' },
  ];
  let r = null, lastErr = '';
  for (const headers of variants) {
    try {
      r = await fetch(src, { headers, signal: AbortSignal.timeout(20000) });
      if (r.ok && String(r.headers.get('content-type') || '').startsWith('image/')) break;
      lastErr = 'status ' + r.status; r = null;
    } catch (e) { lastErr = e.message; r = null; }
  }
  if (!r) throw new Error('rasm yuklanmadi: ' + lastErr);
  const buf = Buffer.from(await r.arrayBuffer());
  if (buf.length > 12e6) throw new Error('rasm juda katta');
  return buf;
}
function runCutoutWorker(buf, mode = 'cutout') {
  return new Promise((resolve, reject) => {
    const child = require('child_process').spawn(process.execPath, [path.join(__dirname, 'cutout-worker.js'), mode], { stdio: ['pipe', 'pipe', 'pipe'] });
    const out = [], err = [];
    const timer = setTimeout(() => { child.kill('SIGKILL'); reject(new Error('vaqt tugadi')); }, 90000);
    child.stdout.on('data', d => out.push(d));
    child.stderr.on('data', d => err.push(d));
    child.on('error', e => { clearTimeout(timer); reject(e); });
    child.on('close', code => {
      clearTimeout(timer);
      let info = {};
      try { info = JSON.parse(Buffer.concat(err).toString().trim().split('\n').pop() || '{}'); } catch (_) {}
      if (code === 0 && out.length) resolve({ buffer: Buffer.concat(out), coverage: info.coverage, model: info.model });
      else reject(new Error(info.error || 'ishlov berib bo\'lmadi'));
    });
    child.stdin.on('error', () => {});
    child.stdin.end(buf);
  });
}
async function getCutout(p) {
  const k = cutoutKey(p);
  if (!k) return null;
  // .v2 — kattaroq manbadan, aniqroq chetlar bilan (eski xira kesh qayta tayyorlanadi)
  const file = path.join(CUTOUT_DIR, k.key + '.v2.webp');
  const failFile = path.join(CUTOUT_DIR, k.key + '.v2.fail');
  if (fs.existsSync(file)) return fs.readFileSync(file);
  if (fs.existsSync(failFile) && Date.now() - fs.statSync(failFile).mtimeMs < 6 * 3600e3) return null;
  if (!cutoutJobs.has(k.key)) {
    // Bir vaqtda bitta ish (CPU va xotira tejaladi)
    const prev = [...cutoutJobs.values()].pop() || Promise.resolve();
    const job = prev.catch(() => {}).then(async () => {
      try {
        const r = await runCutoutWorker(await loadHiRes(k.src));
        // Mahsulot deyarli butun rasmni egallasa yoki juda kichik bo'lsa — fonsiz ko'rinish chiqmaydi
        if (r.coverage && (r.coverage > 0.82 || r.coverage < 0.03)) throw new Error('mahsulot aniq ajralmadi');
        fs.mkdirSync(CUTOUT_DIR, { recursive: true });
        fs.writeFileSync(file, r.buffer);
        return r.buffer;
      } catch (e) {
        console.warn(`🖼 Fonsiz rasm (${p.id}) tayyorlanmadi:`, e.message);
        try { fs.mkdirSync(CUTOUT_DIR, { recursive: true }); fs.writeFileSync(failFile, e.message); } catch (_) {}
        return null;
      } finally {
        cutoutJobs.delete(k.key);
      }
    });
    cutoutJobs.set(k.key, job);
  }
  return cutoutJobs.get(k.key);
}

// "3D" model uchun hajm xaritasi (AI chuqurlik + silhuet). Fonsiz rasm tayyor bo'lgach hisoblanadi.
// 3D ko'rinish uchun rasm: banner uchun tayyorlangan (toza, tekshirilgan, katta) bo'lsa o'sha, aks holda fonsiz surat
function view3dSource(p) {
  if (bannerReady(p)) { const bk = bannerKey(p); return { kind: 'b', key: bk.key, file: path.join(CUTOUT_DIR, bk.key + '.webp') }; }
  const ck = cutoutKey(p);
  return ck ? { kind: 'c', key: ck.key, file: null } : null;
}
async function getDepthMap(p) {
  const k = view3dSource(p);
  if (!k) return null;
  const file = path.join(CUTOUT_DIR, k.key + '.v2.depth.png');
  const failFile = path.join(CUTOUT_DIR, k.key + '.v2.depth.fail');
  if (fs.existsSync(file)) return fs.readFileSync(file);
  if (fs.existsSync(failFile) && Date.now() - fs.statSync(failFile).mtimeMs < 6 * 3600e3) return null;
  const jk = k.key + ':depth';
  if (!cutoutJobs.has(jk)) {
    const cut = k.file ? Promise.resolve(fs.readFileSync(k.file)) : getCutout(p);
    const prev = [...cutoutJobs.values()].pop() || Promise.resolve();
    const job = Promise.all([cut, prev.catch(() => {})]).then(async ([cutBuf]) => {
      try {
        if (!cutBuf) throw new Error("fonsiz rasm yo'q");
        const r = await runCutoutWorker(cutBuf, 'depth');
        fs.mkdirSync(CUTOUT_DIR, { recursive: true });
        fs.writeFileSync(file, r.buffer);
        if (!r.model) console.warn(`🧊 Hajm xaritasi (${p.id}) AI modelisiz (faqat silhuet) tayyorlandi`);
        return r.buffer;
      } catch (e) {
        console.warn(`🧊 Hajm xaritasi (${p.id}) tayyorlanmadi:`, e.message);
        try { fs.mkdirSync(CUTOUT_DIR, { recursive: true }); fs.writeFileSync(failFile, e.message); } catch (_) {}
        return null;
      } finally {
        cutoutJobs.delete(jk);
      }
    });
    cutoutJobs.set(jk, job);
  }
  return cutoutJobs.get(jk);
}

// Haqiqiy 3D model (TRELLIS + Gemini nazorati) — HF_TOKEN o'rnatilgan bo'lsa ishlaydi
const model3d = createModel3D({
  dir: path.join(CUTOUT_DIR, 'models3d'),
  getProducts,
  // Kalit barcha rasmlardan: 4 tomondan rasmlar qo'shilsa model qaytadan (aniqroq) yasaladi
  imageKey: p => {
    const imgs = (Array.isArray(p.images) && p.images.length ? p.images : (p.image ? [p.image] : [])).slice(0, 4);
    if (!imgs.length) return null;
    const h = crypto.createHash('sha1'); imgs.forEach(src => h.update(String(src).slice(0, 4096)).update(String(String(src).length)));
    return `${p.id}_${h.digest('hex').slice(0, 12)}`;
  },
  loadImageSource: p => loadImageSource(cutoutKey(p).src),
  // Kollaj (bitta rasmda 4 tomon) bo'lsa — alohida ko'rinishlarga ajratiladi; jami 4 tagacha
  loadImages: async p => {
    const imgs = (Array.isArray(p.images) && p.images.length ? p.images : (p.image ? [p.image] : [])).slice(0, 5);
    const out = [];
    for (const src of imgs) {
      if (out.length >= 4) break;
      let buf; try { buf = await loadImageSource(src); } catch (_) { continue; }
      const views = await splitCollage(buf).catch(() => null);
      if (views && views.length >= 2) { console.log(`🧊 3D (${p.id}): kollaj ${views.length} ta ko'rinishga ajratildi`); out.push(...views); }
      else out.push(buf);
    }
    return out.slice(0, 4);
  },
  gemini: (parts, opts) => assistant.geminiGenerate(parts, opts),
  crop: (buf, box) => cropToSquare(buf, box),
  notify: async text => { if (botInstance) await Promise.all(ADMIN_IDS.map(id => botInstance.sendMessage(id, text).catch(() => {}))); },
});
// ===== .glb tekshiruv va iPhone uchun yengillatish =====
// iPhone (Telegram WebView) katta teksturalarni ochishda jim to'xtab qoladi: 2048 px dan kattasi kichraytiriladi.
function parseGlb(buf) {
  if (buf.slice(0, 4).toString() !== 'glTF') throw new Error('glb emas');
  const jl = buf.readUInt32LE(12); const J = JSON.parse(buf.slice(20, 20 + jl).toString());
  const o = 20 + jl; const bl = o + 8 <= buf.length ? buf.readUInt32LE(o) : 0;
  return { J, bin: bl ? buf.slice(o + 8, o + 8 + bl) : Buffer.alloc(0) };
}
function imgDims(b) {
  if (b.length > 24 && b.readUInt32BE(0) === 0x89504e47) return { w: b.readUInt32BE(16), h: b.readUInt32BE(20), mime: 'image/png' };
  if (b[0] === 0xff && b[1] === 0xd8) {
    for (let i = 2; i + 9 < b.length;) {
      if (b[i] !== 0xff) { i++; continue; }
      const m = b[i + 1], len = b.readUInt16BE(i + 2);
      if (m >= 0xc0 && m <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(m)) return { h: b.readUInt16BE(i + 5), w: b.readUInt16BE(i + 7), mime: 'image/jpeg' };
      i += 2 + len;
    }
  }
  return { w: 0, h: 0, mime: '' };
}
function inspectGlb(buf) {
  const { J, bin } = parseGlb(buf);
  let tris = 0;
  for (const m of J.meshes || []) for (const pr of m.primitives || []) {
    const a = J.accessors[pr.indices ?? pr.attributes.POSITION]; tris += pr.indices != null ? a.count / 3 : a.count / 3;
  }
  const images = (J.images || []).map(im => {
    const v = im.bufferView != null ? J.bufferViews[im.bufferView] : null;
    const b = v ? bin.slice(v.byteOffset || 0, (v.byteOffset || 0) + v.byteLength) : Buffer.alloc(0);
    return { ...imgDims(b), bytes: b.length, mimeType: im.mimeType || '' };
  });
  return { size: buf.length, tris: Math.round(tris), images, ext: J.extensionsRequired || [], extUsed: J.extensionsUsed || [] };
}
function ffResize(buf, max, fmt) {
  return new Promise((resolve, reject) => {
    const ffPath = (() => { try { return require('ffmpeg-static'); } catch (_) { return null; } })();
    if (!ffPath) return reject(new Error('ffmpeg yo\'q'));
    const vf = `scale='if(gte(iw,ih),min(${max},iw),-2)':'if(gte(iw,ih),-2,min(${max},ih))'`;
    const codec = fmt === 'png' ? ['-c:v', 'png'] : ['-c:v', 'mjpeg', '-q:v', '3'];
    const ff = require('child_process').spawn(ffPath, ['-hide_banner', '-loglevel', 'error', '-i', 'pipe:0', '-vf', vf, '-frames:v', '1', ...codec, '-f', 'image2pipe', 'pipe:1']);
    const out = []; ff.stdout.on('data', d => out.push(d)); ff.on('error', reject);
    ff.on('close', code => code === 0 && out.length ? resolve(Buffer.concat(out)) : reject(new Error('ffmpeg ' + code)));
    ff.stdin.on('error', () => {}); ff.stdin.end(buf);
  });
}
async function lightenGlb(buf, max = 2048) {
  const { J, bin } = parseGlb(buf);
  if ((J.buffers || []).length !== 1 || J.buffers[0].uri) return { buf, changed: 0 };
  const repl = new Map();
  for (const im of J.images || []) {
    if (im.bufferView == null) continue;
    const v = J.bufferViews[im.bufferView]; const b = bin.slice(v.byteOffset || 0, (v.byteOffset || 0) + v.byteLength);
    const d = imgDims(b); if (!d.w || Math.max(d.w, d.h) <= max) continue;
    try { repl.set(im.bufferView, await ffResize(b, max, d.mime === 'image/png' ? 'png' : 'jpg')); } catch (e) { console.warn('🧊 tekstura kichraymadi:', e.message); }
  }
  if (!repl.size) return { buf, changed: 0 };
  const parts = []; let off = 0;
  J.bufferViews.forEach((v, i) => {
    const data = repl.get(i) || bin.slice(v.byteOffset || 0, (v.byteOffset || 0) + v.byteLength);
    const pad = (4 - (off % 4)) % 4; if (pad) { parts.push(Buffer.alloc(pad)); off += pad; }
    v.byteOffset = off; v.byteLength = data.length; parts.push(data); off += data.length;
  });
  const pad = (4 - (off % 4)) % 4; if (pad) { parts.push(Buffer.alloc(pad)); off += pad; }
  J.buffers[0].byteLength = off;
  let js = Buffer.from(JSON.stringify(J)); js = Buffer.concat([js, Buffer.alloc((4 - (js.length % 4)) % 4, 0x20)]);
  const head = Buffer.alloc(12); head.write('glTF'); head.writeUInt32LE(2, 4); head.writeUInt32LE(12 + 8 + js.length + 8 + off, 8);
  const c1 = Buffer.alloc(8); c1.writeUInt32LE(js.length, 0); c1.write('JSON', 4);
  const c2 = Buffer.alloc(8); c2.writeUInt32LE(off, 0); c2.write('BIN\0', 4);
  return { buf: Buffer.concat([head, c1, js, c2, ...parts]), changed: repl.size };
}

// Draco / KTX2 / meshopt bilan siqilgan modellar dekoderni Google/jsdelivr'dan olardi — ular ochilmasa model
// jim osilib qolardi. Endi o'z serverimizdan (three paketidagi fayllar).
const THREE_LIBS = (() => {   // 'three/package.json' eksport qilinmagan — paket ildizini asosiy fayldan topamiz
  try { let d = path.dirname(require.resolve('three')); while (!fs.existsSync(path.join(d, 'package.json'))) d = path.dirname(d); return path.join(d, 'examples/jsm/libs'); } catch (_) { return null; }
})();
app.get('/vendor/:dir(draco|basis)/:file', (req, res) => {
  const ok = { draco: ['draco_decoder.js', 'draco_decoder.wasm', 'draco_wasm_wrapper.js'], basis: ['basis_transcoder.js', 'basis_transcoder.wasm'] }[req.params.dir];
  if (!THREE_LIBS || !ok.includes(req.params.file)) return res.status(404).end();
  res.setHeader('Cache-Control', 'public, max-age=2592000');
  res.sendFile(path.join(THREE_LIBS, req.params.dir, req.params.file));
});
// three.js o'zi (o'z 3D ko'ruvchimiz uchun): build/ va examples/jsm/ dan faqat .js/.wasm. Qo'shimcha modullardagi
// `from 'three'` importi to'g'ridan-to'g'ri faylga almashtiriladi — importmap kerak bo'lmaydi (eski iOS ham).
const THREE_ROOT = THREE_LIBS ? path.resolve(THREE_LIBS, '../../..') : null;
// three150: WebGL2 bermaydigan qurilmalar uchun (r150 WebGL1 bilan ham ishlaydi)
const THREE150_ROOT = (() => { try { let d = path.dirname(require.resolve('three150')); while (!fs.existsSync(path.join(d, 'package.json'))) d = path.dirname(d); return d; } catch (_) { return null; } })();
const threeJsCache = new Map();
app.get(/^\/vendor\/(three|three150)\/((?:build|examples\/jsm)\/[\w./-]+\.(?:js|wasm))$/, (req, res) => {
  const pkg = req.params[0], rel = req.params[1];
  const root = pkg === 'three150' ? THREE150_ROOT : THREE_ROOT;
  if (!root || rel.includes('..')) return res.status(404).end();
  const f = path.join(root, rel);
  res.setHeader('Cache-Control', 'public, max-age=2592000');
  if (rel.endsWith('.wasm')) return res.sendFile(f);
  try {
    const key = pkg + '/' + rel;
    let js = threeJsCache.get(key);
    if (!js) {
      js = fs.readFileSync(f, 'utf8').replace(/(from\s*|import\s*\(\s*)(['"])three\2/g, `$1$2/vendor/${pkg}/build/three.module.js$2`);
      threeJsCache.set(key, js);
    }
    res.setHeader('Content-Type', 'text/javascript; charset=utf-8');
    res.end(js);
  } catch (_) { res.status(404).end(); }
});
let meshoptJs = null;
app.get('/vendor/meshopt_decoder.js', (req, res) => {
  try {
    if (!meshoptJs) meshoptJs = fs.readFileSync(path.join(THREE_LIBS, 'meshopt_decoder.module.js'), 'utf8').replace(/export\s*\{\s*MeshoptDecoder\s*\};?/, 'self.MeshoptDecoder = MeshoptDecoder;');
    res.setHeader('Content-Type', 'text/javascript; charset=utf-8'); res.setHeader('Cache-Control', 'public, max-age=2592000');
    res.end(meshoptJs);
  } catch (_) { res.status(404).end(); }
});

// 3D ko'ruvchi kutubxona o'z serverimizdan: chet el CDN'i (jsdelivr) ba'zi tarmoqlarda sekin yoki ochilmaydi —
// shunda 3D oyna abadiy "tayyorlanmoqda"da qolardi
const MV_FILE = (() => { try { return require.resolve('@google/model-viewer/dist/model-viewer.min.js'); } catch (_) { return null; } })();
app.get('/vendor/model-viewer.min.js', (req, res) => {
  if (!MV_FILE) return res.status(404).end();
  res.setHeader('Content-Type', 'text/javascript; charset=utf-8');
  res.setHeader('Cache-Control', 'public, max-age=2592000');
  res.sendFile(MV_FILE);
});
// ----- WebGL'siz telefonlar uchun 360° kadrlar: alohida jarayonda, navbat bilan (protsessorni band qilmasin) -----
const turnQueue = []; let turnBusy = false;
function queueTurntable(pid) {
  if (!turnQueue.includes(String(pid))) turnQueue.push(String(pid));
  if (!turnBusy) runTurnQueue();
}
async function runTurnQueue() {
  turnBusy = true;
  while (turnQueue.length) {
    const pid = turnQueue.shift(); const f = model3d.fileFor(pid);
    if (!f) continue;
    const name = `turn_${String(pid).replace(/[^\w-]/g, '_')}_${Date.now().toString(36)}`;
    const out = path.join(model3d.dir, name);
    const t0 = Date.now();
    const ok = await new Promise(resolve => {
      const ch = require('child_process').spawn(process.execPath, [path.join(__dirname, 'turntable.js'), f, out, '36'], { stdio: ['ignore', 'pipe', 'pipe'] });
      let err = ''; ch.stderr.on('data', d => { err += d; });
      const kill = setTimeout(() => ch.kill('SIGKILL'), 5 * 60e3);
      ch.on('close', code => { clearTimeout(kill); if (code !== 0) console.warn(`🧊 360° kadrlar (${pid}) yasalmadi:`, err.trim().slice(0, 200)); resolve(code === 0); });
    });
    if (ok && model3d.fileFor(pid) === f) { model3d.setTurn(pid, name, 36); console.log(`🧊 360° kadrlar (${pid}) tayyor: ${((Date.now() - t0) / 1000).toFixed(0)} s`); }
    else { try { fs.rmSync(out, { recursive: true, force: true }); } catch (_) {} }
  }
  turnBusy = false;
}
app.get('/api/model3d/:pid/turn/:name/:i.webp', (req, res) => {
  const d = model3d.turnDir(req.params.pid, req.params.name);
  const i = parseInt(req.params.i);
  if (!d || !(i >= 0 && i < 360)) return res.status(404).end();
  res.setHeader('Cache-Control', 'public, max-age=2592000, immutable');
  res.sendFile(path.join(d, `${i}.webp`), e => { if (e && !res.headersSent) res.status(404).end(); });
});
app.get('/api/model3d/:file', async (req, res) => {
  const pid = String(req.params.file).replace(/\.glb$/i, '');
  const f = model3d.fileFor(pid);
  if (!f) return res.status(404).end();
  res.setHeader('Content-Type', 'model/gltf-binary');
  res.setHeader('Cache-Control', 'public, max-age=2592000, immutable');
  try { res.setHeader('X-Glb-Size', String(fs.statSync(f).size)); } catch (_) {}   // gzip'da ham to'g'ri foiz uchun
  res.sendFile(f);
});
// Tayyor 3D modelni (.glb) yuklash — raw binary, 40 MB gacha
app.post('/api/admin/products/:pid/model3d', apiRateLimiter, verifyAdmin, express.raw({ type: () => true, limit: '40mb' }), async (req, res) => {
  try {
    const p = (await getProducts()).find(x => String(x.id) === String(req.params.pid));
    if (!p) return res.status(404).json({ error: 'Mahsulot topilmadi' });
    let glb = req.body, info = null, lightened = 0;
    try { const r = await lightenGlb(glb); glb = r.buf; lightened = r.changed; } catch (e) { console.warn('🧊 glb yengillatilmadi:', e.message); }
    try { info = inspectGlb(glb); } catch (_) {}
    model3d.upload(p.id, glb, info);
    queueTurntable(p.id);
    req.body = glb;
    // Ikki mustaqil zaxira: Firebase bo'laklari + Telegram fayli (ID mahsulot yozuvida). Natija adminga aytiladi.
    const [fb, tg] = await Promise.all([
      backupGlb(p.id, req.body).then(() => glbBackupOn() ? 'ok' : 'off').catch(e => { console.warn('🧊 3D zaxira (Firebase) xatosi:', e.message); return 'err'; }),
      backupGlbTelegram(p, req.body).catch(e => { console.warn('🧊 3D zaxira (Telegram) xatosi:', e.message); return 'err'; }),
    ]);
    res.json({ ok: true, url: model3d.publicInfo(p), backup: { firebase: fb, telegram: tg, volume: !!VOLUME_DIR }, info, lightened });
  } catch (e) { res.status(400).json({ error: e.message }); }
});
app.delete('/api/admin/products/:pid/model3d', apiRateLimiter, verifyAdmin, async (req, res) => {
  dropGlbBackup(req.params.pid).catch(() => {});
  setProductFields(req.params.pid, { model3dTg: null }).catch(() => {});
  res.json({ ok: model3d.removeManual(req.params.pid) });
});

// Volume ulanmagan bo'lsa models3d papkasi vaqtinchalik diskda: har deploy'da admin yuklagan .glb o'chib
// ketardi. Shuning uchun u Firebase'ga bo'laklab (2 MB matn) zaxiralanadi va server ishga tushganda tiklanadi.
// Bu yozuvlar umumiy firebasePut orqali emas: katta yozuv xatosi butun do'konni vaqtinchalik rejimga o'tkazmasin.
const GLB_CHUNK = 2000000;
const glbKey = pid => String(pid).replace(/[^\w-]/g, '_');
const glbBackupOn = () => !VOLUME_DIR && storageMode === 'firebase';
async function fbRaw(method, pth, body) {
  const r = await fetch(await fbUrl(pth), { method, headers: { 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(60000) });
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
  return r.json();
}
async function backupGlb(pid, buf) {
  if (!glbBackupOn()) return;
  const b64 = buf.toString('base64'); const n = Math.ceil(b64.length / GLB_CHUNK); const k = glbKey(pid);
  await fbRaw('DELETE', `models3d_meta/${k}`);
  await fbRaw('DELETE', `models3d_data/${k}`);
  for (let i = 0; i < n; i++) await fbRaw('PUT', `models3d_data/${k}/${i}`, b64.slice(i * GLB_CHUNK, (i + 1) * GLB_CHUNK));
  await fbRaw('PUT', `models3d_meta/${k}`, { pid: String(pid), n, size: buf.length, at: Date.now() });   // meta oxirida: chala zaxira tiklanmaydi
  console.log(`🧊 3D model (${pid}) Firebase'ga zaxiralandi: ${(buf.length / 1048576).toFixed(1)} MB, ${n} bo'lak`);
}
async function dropGlbBackup(pid) {
  if (!glbBackupOn()) return;
  const k = glbKey(pid);
  await fbRaw('DELETE', `models3d_meta/${k}`); await fbRaw('DELETE', `models3d_data/${k}`);
}
// Telegram zaxirasi: bot faylni birinchi adminga (ovozsiz) yuboradi, file_id mahsulot yozuviga yoziladi —
// Firebase'ning boshqa bo'limlariga yozish taqiqlangan bo'lsa ham saqlanib qoladi. Bot API 20 MB gacha qaytaradi.
async function backupGlbTelegram(p, buf) {
  if (VOLUME_DIR) return 'off';
  if (!botInstance || !ADMIN_IDS.length) return 'nobot';
  if (buf.length > 20 * 1024 * 1024) return 'big';
  const m = await botInstance.sendDocument(ADMIN_IDS[0], buf,
    { caption: `🧊 3D model zaxirasi: ${String(p.name || p.id).slice(0, 80)}\nBu xabarni o'chirmang — server yangilanganda model shundan tiklanadi.`, disable_notification: true },
    { filename: `${glbKey(p.id)}.glb`, contentType: 'model/gltf-binary' });
  const fileId = m && m.document && m.document.file_id;
  if (!fileId) return 'err';
  await setProductFields(p.id, { model3dTg: { fileId, size: buf.length, at: Date.now() } });
  return 'ok';
}
async function restoreGlbFromTelegram() {
  if (VOLUME_DIR || !botInstance) return 0;
  let n = 0;
  for (const p of (await getProducts()).filter(Boolean)) {
    const t = p.model3dTg;
    if (!t || !t.fileId || model3d.fileFor(p.id)) continue;
    try {
      const link = await botInstance.getFileLink(t.fileId);
      const r = await fetch(link, { signal: AbortSignal.timeout(60000) });
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      const buf = Buffer.from(await r.arrayBuffer());
      if (t.size && buf.length !== t.size) throw new Error('hajm mos emas');
      model3d.upload(p.id, buf, safeInspect(buf)); n++;
      console.log(`🧊 3D model (${p.id}) Telegram zaxirasidan tiklandi`);
    } catch (e) { console.warn(`🧊 3D model (${p.id}) Telegram'dan tiklanmadi:`, e.message); }
  }
  return n;
}
const safeInspect = b => { try { return inspectGlb(b); } catch (_) { return null; } };
async function restoreAllGlb() {
  await restoreGlbBackups().catch(e => console.warn('🧊 3D zaxirani tiklash (Firebase):', e.message));
  for (let i = 0; i < 6 && !botInstance; i++) await new Promise(r => setTimeout(r, 10000));   // bot ulanishini kutamiz
  await restoreGlbFromTelegram().catch(e => console.warn('🧊 3D zaxirani tiklash (Telegram):', e.message));
  await lightenExistingGlb().catch(e => console.warn('🧊 mavjud modellarni yengillatish:', e.message));
  const products = (await getProducts()).filter(Boolean);
  const { TURN_VERSION } = require('./turntable');
  const turnStale = p => { const t = model3d.turnInfo(p); if (!t) return true;
    try { return JSON.parse(fs.readFileSync(path.join(model3d.dir, t.base.split('/').filter(Boolean).pop(), 'meta.json'), 'utf8')).v !== TURN_VERSION; } catch (_) { return true; } };
  for (const p of products) if (model3d.fileFor(p.id) && model3d.publicInfo(p) && turnStale(p)) queueTurntable(p.id);
}
// Oldin yuklangan modellar ham: 2048 px dan katta tekstura bo'lsa kichraytiriladi va qayta zaxiralanadi
async function lightenExistingGlb() {
  const products = (await getProducts()).filter(Boolean);
  for (const it of (await model3d.list()).items.filter(i => i.manual)) {
    const f = model3d.fileFor(it.id); if (!f) continue;
    const buf = fs.readFileSync(f);
    const r = await lightenGlb(buf).catch(() => ({ changed: 0 }));
    if (!r.changed) { if (!it.info || !it.info.tris) model3d.upload(it.id, buf, safeInspect(buf)); continue; }
    model3d.upload(it.id, r.buf, safeInspect(r.buf));
    console.log(`🧊 3D model (${it.id}): ${r.changed} ta tekstura kichraytirildi (${(buf.length / 1048576).toFixed(1)} → ${(r.buf.length / 1048576).toFixed(1)} MB)`);
    const p = products.find(x => String(x.id) === String(it.id));
    await backupGlb(it.id, r.buf).catch(() => {});
    if (p) await backupGlbTelegram(p, r.buf).catch(() => {});
  }
}
async function restoreGlbBackups() {
  if (!glbBackupOn()) return;
  const metas = await fbRaw('GET', 'models3d_meta').catch(() => null);
  for (const [k, m] of Object.entries(metas || {})) {
    if (!m || !m.pid || !m.n) continue;
    if (model3d.fileFor(m.pid)) continue;                       // disk hali o'chmagan
    try {
      let b64 = '';
      for (let i = 0; i < m.n; i++) b64 += await fbRaw('GET', `models3d_data/${k}/${i}`);
      const buf = Buffer.from(b64, 'base64');
      if (buf.length !== m.size) throw new Error(`hajm mos emas (${buf.length} != ${m.size})`);
      model3d.upload(m.pid, buf, safeInspect(buf));
      console.log(`🧊 3D model (${m.pid}) Firebase zaxirasidan tiklandi`);
    } catch (e) { console.warn(`🧊 3D model (${m.pid}) tiklanmadi:`, e.message); }
  }
}
app.get('/api/admin/models3d', apiRateLimiter, verifyAdmin, async (req, res) => {
  try { res.json(await model3d.list()); } catch (e) { res.status(500).json({ error: e.message }); }
});
app.post('/api/admin/models3d/:pid/:action(hide|show|rebuild)', apiRateLimiter, verifyAdmin, async (req, res) => {
  try {
    if (req.params.action === 'rebuild' && process.env.MODEL3D_AI !== '1') return res.status(400).json({ error: "AI bilan 3D yasash o'chirilgan — modelni o'zingiz yuklang" });
    if (req.params.action === 'rebuild' && !process.env.HF_TOKEN) return res.status(400).json({ error: "Railway'da HF_TOKEN o'rnatilmagan" });
    const ok = model3d.action(req.params.pid, req.params.action);
    if (!ok) return res.status(404).json({ error: '3D model topilmadi' });
    res.json({ success: true });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// Hajm (depth) modeli olib tashlangan bo'lsa — 404 (ilova bu holatda 3D'ni admin modeli bilan ko'rsatadi)
const DEPTH_MODEL = path.join(__dirname, 'models', 'depth_anything_v2_small_q8.onnx');
app.get('/api/depth/:pid', async (req, res) => {
  if (!fs.existsSync(DEPTH_MODEL)) { res.setHeader('Cache-Control', 'no-store'); return res.status(404).end(); }
  try {
    const p = (await getProducts()).find(x => String(x.id) === String(req.params.pid));
    if (!p) return res.status(404).end();
    const buf = await getDepthMap(p);
    if (!buf) return res.status(404).end();
    res.setHeader('Content-Type', 'image/png');
    res.setHeader('Cache-Control', 'public, max-age=2592000, immutable');
    res.end(buf);
  } catch (e) {
    res.status(500).end();
  }
});

// ===== BANNER RASMI: har doim fonsiz (shaffof) mahsulot =====
// 1) Admin bergan banner rasmi haqiqatan shaffof bo'lsa — o'zi (chetlari qirqiladi).
// 2) Banner rasmida fon bo'lsa (oq/rangli) — AI bilan foni olib tashlanadi.
// 3) Banner rasmi yo'q yoki ishlamasa — asosiy mahsulot suratining fonsiz varianti.
// Standart mahsulotlar uchun ishlab chiqaruvchi saytlaridagi tayyor shaffof rasmlar (Mini App'dagi bilan bir xil).
// Faqat id VA nom mos kelsa ishlatiladi (admin shu id bilan boshqa mahsulot qo'shgan bo'lsa — yo'q).
const DEFAULT_BANNERS = {
  1: ["iPhone 16 Pro Max", "https://store.storeimages.cdn-apple.com/4982/as-images.apple.com/is/iphone-16-pro-finish-select-202409-6-9inch-deserttitanium?wid=2560&hei=1440&fmt=png-alpha"],
  2: ["Samsung Galaxy S25 Ultra", "https://upload.wikimedia.org/wikipedia/commons/e/e5/S24_Onyx_Black.png"],
  3: ["MacBook Air M3", "https://store.storeimages.cdn-apple.com/4982/as-images.apple.com/is/mba13-midnight-select-202402?wid=2000&hei=2000&fmt=png-alpha"],
  4: ["MacBook Pro M3 Pro", "https://store.storeimages.cdn-apple.com/4982/as-images.apple.com/is/mbp14-spaceblack-select-202310?wid=2000&hei=2000&fmt=png-alpha"],
  5: ["iPad Pro M4 13\"", "https://store.storeimages.cdn-apple.com/4982/as-images.apple.com/is/ipad-pro-finish-select-202405-13inch-spaceblack?wid=2000&hei=2000&fmt=png-alpha"],
  6: ["Sony WH-1000XM5", "https://www.pngmart.com/files/6/Sony-Headphone-PNG-File.png"],
  7: ["AirPods Pro 2", "https://store.storeimages.cdn-apple.com/4982/as-images.apple.com/is/MTJV3?wid=2000&hei=2000&fmt=png-alpha"],
  8: ["Apple Watch Ultra 2", "https://store.storeimages.cdn-apple.com/4982/as-images.apple.com/is/ultra-case-unselect-gallery-1-202409?wid=2000&hei=2000&fmt=png-alpha"],
  9: ["Samsung Galaxy Watch 7", "https://images.samsung.com/is/image/samsung/p6pim/in/sm-l310nzsains/sm-l310nzsains-front-silver?$ORIGIN_PNG$&fmt=png-alpha"],
  10: ["PlayStation 5 Slim", "https://upload.wikimedia.org/wikipedia/commons/thumb/7/77/Black_and_white_Playstation_5_base_edition_with_controller.png/960px-Black_and_white_Playstation_5_base_edition_with_controller.png"],
  11: ["DJI Mini 4 Pro", "https://dji-official-fe.djicdn.com/dps/4e5a0e08f51a704e6c38ce713a0c0a96.png"],
  12: ["GoPro Hero 13 Black", "https://assets.gopro.com/is/image/gopro/hero13-black-camera-hero?wid=1200&fmt=png-alpha"],
  13: ["Xiaomi 14 Ultra", "https://i02.appmifile.com/mi-com-product/fly-birds/xiaomi-14-ultra/pc/6c5ee2c0702d847120a1ebf2d4bf6b22.png"],
  14: ["Samsung Galaxy Z Fold 6", "https://images.samsung.com/is/image/samsung/p6pim/in/sm-f956bdbgins/sm-f956bdbgins-front-silver?$ORIGIN_PNG$&fmt=png-alpha"],
  15: ["Dell XPS 15 OLED", "https://i.dell.com/is/image/DellContent/content/dam/ss2/product-images/dell-client-products/notebooks/xps-notebooks/xps-15-9530/media-gallery/touch-black/notebook-xps-15-9530-t-black-gallery-1.psd?fmt=png-alpha&wid=1400"],
  16: ["Bose QuietComfort 45", "https://assets.bose.com/content/dam/Bose_DAM/Web/consumer_electronics/global/products/headphones/qc45/product_silo_images/qc45_triple_black_EC_hero.png"],
  17: ["Apple TV 4K (3-avlod)", "https://store.storeimages.cdn-apple.com/4982/as-images.apple.com/is/apple-tv-4k-hero-select-202210?wid=2000&hei=2000&fmt=png-alpha"],
  18: ["Samsung 65\" Neo QLED 8K", "https://images.samsung.com/is/image/samsung/p6pim/in/qa65qn900dkxxl/qa65qn900dkxxl-front-black?$ORIGIN_PNG$&fmt=png-alpha"],
  19: ["Logitech MX Master 3S", "https://resource.logitech.com/content/dam/logitech/en/products/mice/mx-master-3s/gallery/mx-master-3s-mouse-top-view-graphite.png"],
  20: ["OnePlus 12 5G", "https://oasis.opstatics.com/content/dam/oasis/page/2024/global/product/12/specs/black-phone.png"]
};
function defaultBanner(p) {
  const d = DEFAULT_BANNERS[p.id];
  return d && String(p.name || '').trim().toLowerCase() === d[0].toLowerCase() ? d[1] : '';
}
const { removeUniformBackground: _rub, splitCollage, cropToSquare } = require('./cutout');
// Oq fon usuli + AI niqobi (alohida jarayonda) bilan tekshiriladi
const aiMask = async png => (await runCutoutWorker(png, 'mask')).buffer;
const removeUniformBackground = input => _rub(input, { aiMask });
function bannerKey(p) {
  const ck = cutoutKey(p);
  const src = p.bannerImage || defaultBanner(p);
  if (!src && !ck) return null;
  return { src, key: `${p.id}_b${crypto.createHash('sha1').update('v6').update(String(src).slice(0, 4096)).update(String(src.length)).update(ck ? ck.key : '').digest('hex').slice(0, 12)}` };
}
function ffRaw(args, input) {
  return new Promise((resolve, reject) => {
    const ffPath = (() => { try { return require('ffmpeg-static'); } catch (_) { return null; } })();
    if (!ffPath) return reject(new Error("ffmpeg yo'q"));
    const ff = require('child_process').spawn(ffPath, ['-hide_banner', '-loglevel', 'error', ...args]);
    const out = [];
    ff.stdout.on('data', d => out.push(d));
    ff.on('error', reject);
    ff.on('close', code => code === 0 && out.length ? resolve(fixPipedWebp(Buffer.concat(out))) : reject(new Error('ffmpeg ' + code)));
    ff.stdin.on('error', () => {});
    ff.stdin.end(input);
  });
}
// Rasm shaffofmi: 64×64 alfa-kanal bo'yicha — burchaklar shaffof va mahsulot chegarasi
async function alphaInfo(buf) {
  const N = 64;
  const px = await ffRaw(['-i', 'pipe:0', '-frames:v', '1', '-vf', `scale=${N}:${N},format=rgba`, '-f', 'rawvideo', 'pipe:1'], buf);
  if (px.length < N * N * 4) return null;
  let clear = 0, x0 = N, y0 = N, x1 = -1, y1 = -1, vis = 0, solid = 0;
  for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) {
    const a = px[(y * N + x) * 4 + 3];
    if (a >= 16) vis++; if (a >= 150) solid++;
    if (a < 16) clear++;
    else if (a > 190) { if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; }
  }
  const corner = (x, y) => px[(y * N + x) * 4 + 3] < 16;
  const corners = [corner(0, 0), corner(N - 1, 0), corner(0, N - 1), corner(N - 1, N - 1)].filter(Boolean).length;
  return { transparent: clear / (N * N) > 0.08 && corners >= 3 && x1 > x0, box: [x0 / N, y0 / N, (x1 + 1) / N, (y1 + 1) / N], solid: vis ? solid / vis : 1 };
}
async function transparentToWebp(buf, box, solid = 1) {
  const pad = 0.03;
  // Mahsulotning o'zi ko'p yarim shaffof bo'lsa (kumush/shisha) — faqat juda xira qoldiqlar olinadi, aks holda "arvoh"lar ham
  const lut = solid < 0.85 ? `clip((val-24)*255/60\\,0\\,255)` : `clip((val-120)*255/90\\,0\\,255)`;
  const [bx0, by0, bx1, by1] = [Math.max(0, box[0] - pad), Math.max(0, box[1] - pad), Math.min(1, box[2] + pad), Math.min(1, box[3] + pad)];
  return ffRaw(['-i', 'pipe:0', '-frames:v', '1', '-vf',
    // Yarim shaffof "arvoh" qismlar (aks, xira soya, ikkinchi xira ko'rinish) olib tashlanadi, chetlar silliq qoladi
    `format=rgba,lutrgb=a='${lut}',crop=iw*${(bx1 - bx0).toFixed(4)}:ih*${(by1 - by0).toFixed(4)}:iw*${bx0.toFixed(4)}:ih*${by0.toFixed(4)},scale='min(1000,iw)':'min(1000,ih)':force_original_aspect_ratio=decrease`,
    '-c:v', 'libwebp', '-lossless', '0', '-quality', '92', '-f', 'webp', 'pipe:1'], buf);
}
const BANNER_PASS = 7;
const bannerMetaPath = k => path.join(CUTOUT_DIR, k.key + '.json');
function readBannerMeta(k) { try { return JSON.parse(fs.readFileSync(bannerMetaPath(k), 'utf8')); } catch (_) { return null; } }
async function getBannerImage(p) {
  const k = bannerKey(p);
  if (!k) return null;
  const file = path.join(CUTOUT_DIR, k.key + '.webp');
  const meta = readBannerMeta(k);
  if (fs.existsSync(file) && meta) {
    // Banner rasmining o'zi yuklanmagan va mahsulot suratidan kesilgan bo'lsa — 1 soatdan keyin asl rasmni qayta sinaymiz
    const retrySource = meta.from === 'photo' && k.src && Date.now() - (meta.at || 0) > 3600e3;
    if (!retrySource) return meta.ok ? fs.readFileSync(file) : null;
  } else if (meta && !meta.ok && Date.now() - (meta.at || 0) < 6 * 3600e3) return null;
  const jk = k.key + ':banner';
  if (!cutoutJobs.has(jk)) {
    const prev = [...cutoutJobs.values()].pop() || Promise.resolve();
    const job = prev.catch(() => {}).then(async () => {
      const save = (buf, m) => {
        fs.mkdirSync(CUTOUT_DIR, { recursive: true });
        if (buf) fs.writeFileSync(file, buf);
        bannerFileOk.delete(k.key);
        fs.writeFileSync(bannerMetaPath(k), JSON.stringify({ ...m, at: Date.now() }));
        if (!m.ok) console.warn(`🖼 Banner rasmi (${p.id}) bannerga qo'yilmaydi: ${m.why || ''} ${m.score != null ? '(baho ' + m.score + ')' : ''}`);
        return m.ok ? buf : null;
      };
      try {
        let why = '';
        // 1) Admin bergan (yoki standart) banner rasmi
        if (k.src) {
          try {
            const src = await loadImageSource(k.src);
            // Oq/kulrang bir xil fon (yoki shaffof chet ichidagi oq karta) — chetdan to'ldirib aniq olib tashlaymiz
            const ub = await removeUniformBackground(src).catch(() => null);
            if (ub) {
              const { buffer, v } = await pickUniform(ub, p);
              if (!v || v.score >= BANNER_PASS) return save(buffer, { ok: true, from: 'banner-white', score: v?.score ?? null, issues: v?.issues });
            }
            const info = await alphaInfo(src).catch(() => null);
            if (info && info.transparent) return save(await transparentToWebp(src, info.box, info.solid), { ok: true, from: 'banner' });
            const r = await runCutoutWorker(src);
            if (r.coverage && (r.coverage > 0.82 || r.coverage < 0.03)) throw new Error('banner rasmida mahsulot aniq ajralmadi');
            const v = await judgeCutout(r.buffer, p);
            if (!v || v.score >= BANNER_PASS) return save(r.buffer, { ok: true, from: 'banner-ai', score: v?.score ?? null, issues: v?.issues });
            why = `banner rasmidan kesilgani sifatsiz: ${v.issues}`;
          } catch (e) { why = e.message; }
        }
        // 2) Asosiy mahsulot surati (kattaroq o'lchamda) — fonini kesamiz va Gemini tekshiradi
        const ck = cutoutKey(p);
        if (!ck) return save(null, { ok: false, why: why || "rasm yo'q" });
        const photo = await loadHiRes(ck.src);
        const ub = await removeUniformBackground(photo).catch(() => null);
        if (ub) {
          const { buffer, v } = await pickUniform(ub, p);
          if (!v || v.score >= BANNER_PASS) return save(buffer, { ok: true, from: 'photo-white', score: v?.score ?? null, issues: v?.issues });
        }
        const r = await runCutoutWorker(photo);
        if (r.coverage && (r.coverage > 0.82 || r.coverage < 0.03)) return save(null, { ok: false, from: 'photo', why: (why ? why + '; ' : '') + 'mahsulot suratida aniq ajralmadi' });
        const v = await judgeCutout(r.buffer, p);
        const ok = !v || v.score >= BANNER_PASS;
        return save(ok ? r.buffer : null, { ok, from: 'photo', score: v?.score ?? null, issues: v?.issues, why: ok ? why : `sifat past: ${v.issues}` });
      } catch (e) {
        try { return save(null, { ok: false, why: e.message }); } catch (_) { return null; }
      } finally {
        cutoutJobs.delete(jk);
      }
    });
    cutoutJobs.set(jk, job);
  }
  return cutoutJobs.get(jk);
}

// ===== ADMIN: BANNER RASMLARI (ko'rish, yashirish, qayta yasash, o'z PNG rasmini yuklash) =====
async function setProductFields(id, fields) {
  return mutateProducts(list => {
    const p = list.find(x => String(x.id) === String(id));
    if (!p) return { list, result: { error: 'Mahsulot topilmadi' } };
    for (const [k, v] of Object.entries(fields)) { if (v === null || v === undefined) delete p[k]; else p[k] = v; }
    return { list, result: { product: p } };
  });
}
function dropBannerCache(p) {
  const k = bannerKey(p);
  if (!k) return;
  for (const f of [k.key + '.webp', k.key + '.json']) { try { fs.unlinkSync(path.join(CUTOUT_DIR, f)); } catch (_) {} }
}
app.get('/api/admin/banners', apiRateLimiter, verifyAdmin, async (req, res) => {
  try {
    const list = await getProducts();
    res.json(list.map(p => {
      const k = bannerKey(p);
      const meta = k ? readBannerMeta(k) : null;
      const src = p.bannerImage || defaultBanner(p);
      return {
        id: p.id, name: p.name, hidden: !!p.bannerHidden,
        source: !src ? 'photo' : String(src).startsWith('local:') ? 'upload' : p.bannerImage ? 'link' : 'default',
        status: p.bannerHidden ? 'hidden' : !meta ? 'pending' : meta.ok ? 'ok' : 'fail',
        from: meta?.from || null, score: meta?.score ?? null, why: meta && !meta.ok ? (meta.why || meta.issues || '') : '',
        img: k && meta?.ok ? `/api/banner-img/${encodeURIComponent(p.id)}?v=${k.key.split('_b').pop()}` : null,
      };
    }));
  } catch (e) { res.status(500).json({ error: e.message }); }
});
app.post('/api/admin/banners/:pid/:action(hide|show|rebuild|reset)', apiRateLimiter, verifyAdmin, async (req, res) => {
  try {
    const p = (await getProducts()).find(x => String(x.id) === String(req.params.pid));
    if (!p) return res.status(404).json({ error: 'Mahsulot topilmadi' });
    const act = req.params.action;
    if (act === 'hide' || act === 'show') await setProductFields(p.id, { bannerHidden: act === 'hide' ? true : null });
    if (act === 'rebuild') dropBannerCache(p);
    if (act === 'reset') {
      dropBannerCache(p);
      const m = String(p.bannerImage || '').match(/^local:([A-Za-z0-9_.-]+)$/);
      if (m) { try { fs.unlinkSync(path.join(CUTOUT_DIR, 'banner-src', m[1])); } catch (_) {} }
      await setProductFields(p.id, { bannerImage: null, bannerHidden: null });
    }
    if (act === 'rebuild' || act === 'reset') {
      const fresh = (await getProducts()).find(x => String(x.id) === String(p.id));
      getBannerImage(fresh).catch(() => {});
    }
    res.json({ ok: true });
  } catch (e) { res.status(500).json({ error: e.message }); }
});
// Admin o'zi tayyorlagan rasmni yuklaydi (shaffof PNG eng yaxshisi — fon kesilmaydi)
app.post('/api/admin/banners/:pid/image', apiRateLimiter, verifyAdmin, async (req, res) => {
  try {
    const p = (await getProducts()).find(x => String(x.id) === String(req.params.pid));
    if (!p) return res.status(404).json({ error: 'Mahsulot topilmadi' });
    const m = String(req.body?.image || '').match(/^data:image\/(png|webp|jpeg);base64,(.+)$/i);
    if (!m) return res.status(400).json({ error: 'PNG, WEBP yoki JPG rasm yuboring' });
    const buf = Buffer.from(m[2], 'base64');
    if (buf.length > 8e6) return res.status(400).json({ error: 'Rasm 8 MB dan katta' });
    const dir = path.join(CUTOUT_DIR, 'banner-src');
    fs.mkdirSync(dir, { recursive: true });
    const name = `${String(p.id).replace(/[^0-9A-Za-z_-]/g, '')}-${Date.now()}.${m[1].toLowerCase() === 'jpeg' ? 'jpg' : m[1].toLowerCase()}`;
    fs.writeFileSync(path.join(dir, name), buf);
    // eski yuklanganlarini tozalaymiz
    try { for (const f of fs.readdirSync(dir)) if (f.startsWith(String(p.id) + '-') && f !== name) fs.unlinkSync(path.join(dir, f)); } catch (_) {}
    const r = await setProductFields(p.id, { bannerImage: 'local:' + name, bannerHidden: null });
    const buf2 = await getBannerImage(r.product).catch(() => null);
    const k = bannerKey(r.product), meta = k ? readBannerMeta(k) : null;
    res.json({ ok: !!buf2, why: meta && !meta.ok ? (meta.why || meta.issues || '') : '' });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// ===== TOPILMAGAN QIDIRUVLAR (do'konda yo'q, lekin mijozlar izlagan mahsulotlar) =====
const searchMissBuf = new Map();   // kalit → { q, n, sources }
let searchMisses = null;           // firebase'dagi to'liq ro'yxat (xotirada)
const normQuery = q => String(q || '').toLowerCase().replace(/[^\p{L}\p{N}\s+.-]/gu, ' ').replace(/\s+/g, ' ').trim().slice(0, 60);
const queryKey = q => crypto.createHash('sha1').update(q).digest('hex').slice(0, 12);
function productMatchesText(p, q) {
  const hay = `${p.name} ${p.brand} ${p.cat} ${(p.variants || []).map(v => v.name).join(' ')}`.toLowerCase();
  return q.split(' ').filter(w => w.length > 1).every(w => hay.includes(w));
}
async function recordSearchMiss(raw, source) {
  const q = normQuery(raw);
  if (q.length < 2 || !/\p{L}{2}/u.test(q)) return false;
  if ((await getProducts()).some(p => productMatchesText(p, q))) return false;   // aslida bor — hisoblanmaydi
  const key = queryKey(q);
  if (!searchMissBuf.has(key) && searchMissBuf.size >= 500) return false;   // spam bilan xotira to'lmasin
  const e = searchMissBuf.get(key) || { q, n: 0, sources: {} };
  e.n++; e.sources[source] = (e.sources[source] || 0) + 1;
  searchMissBuf.set(key, e);
  return true;
}
async function flushSearchMisses() {
  if (!searchMissBuf.size) return;
  if (!searchMisses) searchMisses = (await firebaseGet('searchMisses')) || {};
  const batch = [...searchMissBuf.entries()]; searchMissBuf.clear();
  for (const [key, e] of batch) {
    const cur = searchMisses[key] || { q: e.q, count: 0, firstAt: Date.now(), sources: {} };
    cur.q = e.q; cur.count = (cur.count || 0) + e.n; cur.lastAt = Date.now();
    for (const [s, n] of Object.entries(e.sources)) cur.sources[s] = (cur.sources?.[s] || 0) + n;
    searchMisses[key] = cur;
    await firebasePatch(`searchMisses/${key}`, cur).catch(() => {});
  }
  // Ro'yxat cheksiz o'smasin: eng eski 1000 tadan ortiqlari o'chiriladi
  const keys = Object.keys(searchMisses);
  if (keys.length > 1000) {
    const old = keys.sort((a, b) => (searchMisses[a]?.lastAt || 0) - (searchMisses[b]?.lastAt || 0)).slice(0, keys.length - 1000);
    for (const k of old) { delete searchMisses[k]; await firebaseDelete(`searchMisses/${k}`).catch(() => {}); }
  }
}
app.post('/api/track/search', apiRateLimiter, async (req, res) => {
  try { await recordSearchMiss(req.body?.q, 'miniapp'); } catch (_) {}
  res.json({ ok: true });
});
app.get('/api/admin/search-misses', apiRateLimiter, verifyAdmin, async (req, res) => {
  try {
    await flushSearchMisses();
    if (!searchMisses) searchMisses = (await firebaseGet('searchMisses')) || {};
    const products = await getProducts();
    const items = Object.entries(searchMisses).filter(([, v]) => v && v.q).map(([key, v]) => ({
      key, q: v.q, count: v.count || 0, lastAt: v.lastAt || 0, sources: v.sources || {},
      nowAvailable: products.some(p => productMatchesText(p, v.q)),
    })).sort((a, b) => b.count - a.count || b.lastAt - a.lastAt).slice(0, 60);
    res.json(items);
  } catch (e) { res.status(500).json({ error: e.message }); }
});
app.delete('/api/admin/search-misses/:key', apiRateLimiter, verifyAdmin, async (req, res) => {
  try {
    const key = String(req.params.key).replace(/[^0-9a-f]/g, '');
    if (searchMisses) delete searchMisses[key];
    await firebaseDelete(`searchMisses/${key}`);
    res.json({ ok: true });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// ===== SOTUV VORONKASI: ko'rildi → savatga qo'shildi → buyurtma =====
// Har kun uchun mahsulot bo'yicha noyob (bir xaridor kuniga bir marta) ko'rishlar va savatga qo'shishlar
const funnelBuf = new Map();      // `${day}|${pid}` → { v, c }
const funnelSeen = new Set();     // `${day}|${pid}|${type}|${who}` — takrorlarni sanamaslik uchun
let funnelSeenDay = '';
const tashkentDay = (t = Date.now()) => new Date(t + 5 * 3600e3).toISOString().slice(0, 10);
app.post('/api/track/event', apiRateLimiter, async (req, res) => {
  try {
    const type = req.body?.type === 'cart' ? 'c' : req.body?.type === 'view' ? 'v' : null;
    const pid = String(req.body?.pid || '').slice(0, 30);
    if (!type || !pid) return res.json({ ok: false });
    if (!(await getProducts()).some(p => String(p.id) === pid)) return res.json({ ok: false });
    const user = userFromInitData(req);
    const who = user ? 'u' + user.id : 'ip' + (req.ip || '');
    if (user && ADMIN_IDS.map(String).includes(String(user.id))) return res.json({ ok: true });   // adminning o'zi hisoblanmaydi
    const day = tashkentDay();
    if (day !== funnelSeenDay) { funnelSeen.clear(); funnelSeenDay = day; }
    const sk = `${day}|${pid}|${type}|${who}`;
    if (funnelSeen.has(sk)) return res.json({ ok: true });
    funnelSeen.add(sk);
    const k = `${day}|${pid}`;
    const e = funnelBuf.get(k) || { v: 0, c: 0 };
    e[type]++;
    funnelBuf.set(k, e);
    res.json({ ok: true });
  } catch (_) { res.json({ ok: false }); }
});
async function flushFunnel() {
  if (!funnelBuf.size) return;
  const batch = [...funnelBuf.entries()]; funnelBuf.clear();
  const byDay = {};
  for (const [k, e] of batch) { const [day, pid] = k.split('|'); (byDay[day] = byDay[day] || {})[pid] = e; }
  for (const [day, items] of Object.entries(byDay)) {
    const cur = (await firebaseGet(`funnel/${day}`)) || {};
    const patch = {};
    for (const [pid, e] of Object.entries(items)) {
      const c = cur[pid] || { v: 0, c: 0 };
      patch[pid] = { v: (c.v || 0) + e.v, c: (c.c || 0) + e.c };
    }
    await firebasePatch(`funnel/${day}`, patch).catch(() => {});
  }
}
async function computeFunnel(days) {
  await flushFunnel();
  const all = (await firebaseGet('funnel')) || {};
  const from = tashkentDay(Date.now() - (days - 1) * 86400e3);
  const agg = {};
  for (const [day, items] of Object.entries(all)) {
    if (day < from) continue;
    for (const [pid, e] of Object.entries(items || {})) {
      const a = agg[pid] = agg[pid] || { views: 0, carts: 0, orders: 0, sold: 0 };
      a.views += e.v || 0; a.carts += e.c || 0;
    }
  }
  // Buyurtmalar faqat ko'rishlar hisoblana boshlagan kundan sanaladi (aks holda foizlar ma'nosiz bo'ladi)
  const firstDay = Object.keys(all).sort()[0];
  const trackStart = firstDay ? Date.parse(firstDay + 'T00:00:00+05:00') : Date.now();
  const since = Math.max(Date.now() - days * 86400e3, trackStart);
  const orders = (await firebaseGet('orders')) || {};
  const products = await getProducts();
  for (const o of Object.values(orders)) {
    if (!o || (o.createdAt || 0) < since || /cancel|reject/i.test(o.status || '')) continue;
    let items = Array.isArray(o.items) ? o.items : [];
    if (!items.length) items = String(o.products || '').split(',').map(n => { const p = products.find(x => x.name === n.trim()); return p ? { id: p.id, qty: 1 } : null; }).filter(Boolean);
    const seen = new Set();
    for (const it of items) {
      const pid = String(it.id);
      const a = agg[pid] = agg[pid] || { views: 0, carts: 0, orders: 0, sold: 0 };
      if (!seen.has(pid)) { a.orders++; seen.add(pid); }
      if (['confirmed', 'shipped', 'delivered'].includes(o.status)) a.sold += Math.max(1, Number(it.qty) || 1);
    }
  }
  const rows = products.map(p => ({ id: p.id, name: p.name, ...(agg[String(p.id)] || { views: 0, carts: 0, orders: 0, sold: 0 }) }))
    .sort((a, b) => b.views - a.views || b.orders - a.orders);
  const totals = rows.reduce((t, r) => ({ views: t.views + r.views, carts: t.carts + r.carts, orders: t.orders + r.orders }), { views: 0, carts: 0, orders: 0 });
  return { days, since: firstDay || null, totals, rows };
}
// "Kelganda xabar bering": har mahsulotni nechta mijoz kutyapti (admin mahsulotlar ro'yxati uchun)
app.get('/api/admin/waitlist-counts', apiRateLimiter, verifyAdmin, async (req, res) => {
  try {
    const all = (await firebaseGet('waitlist')) || {};
    const out = {};
    for (const [pid, users] of Object.entries(all)) { const n = users && typeof users === 'object' ? Object.keys(users).length : 0; if (n) out[pid] = n; }
    res.json(out);
  } catch (e) { logRes500(res, e); }
});
app.get('/api/admin/funnel', apiRateLimiter, verifyAdmin, async (req, res) => {
  try {
    res.json(await computeFunnel(Math.min(90, Math.max(1, parseInt(req.query.days) || 30))));
  } catch (e) { res.status(500).json({ error: e.message }); }
});
setInterval(() => { flushSearchMisses().catch(() => {}); flushFunnel().catch(() => {}); }, 60000);

// Fonni kesish uchun kattaroq manba: Unsplash kabi saytlar o'lchamni URL'da beradi (w=600 → 1600)
function hiResSrc(src) {
  try {
    const u = new URL(src);
    if (u.hostname === 'images.unsplash.com') { u.searchParams.set('w', '1600'); u.searchParams.set('q', '90'); return u.href; }
  } catch (_) {}
  return src;
}
async function loadHiRes(src) {
  if (/^https:/i.test(src)) { const hi = hiResSrc(src); if (hi !== src) { try { return await loadImageSource(hi); } catch (_) {} } }
  return loadImageSource(src);
}
// Gemini fonsiz rasmni ko'rib baholaydi: qoldiq fon (tutun, soya, bo'laklar), xiralik, kesilgan joylar
async function judgeCutout(buf, p) {
  try {
    if (typeof assistant === 'undefined' || !assistant.geminiGenerate) return null;
    const jpg = await ffRaw(['-f', 'lavfi', '-i', 'color=c=0x8a8f98:s=16x16', '-i', 'pipe:0', '-filter_complex',
      `[1]scale='min(640,iw)':'min(640,ih)':force_original_aspect_ratio=decrease[c];[0][c]scale2ref[bg][c2];[bg][c2]overlay`, '-frames:v', '1', '-f', 'image2pipe', '-c:v', 'mjpeg', '-q:v', '3', 'pipe:1'], buf);
    const r = await assistant.geminiGenerate([
      { inline_data: { mime_type: 'image/jpeg', data: jpg.toString('base64') } },
      { text: `Bu "${p.name}" mahsulotining fonini AI olib tashlagan rasmi (kulrang fon — shaffof joy). U do'kon bannerida ko'rsatiladi. ` +
        `Qat'iy baholang: mahsulot to'liq va aniq ajratilganmi; atrofida eski fondan qoldiq (oq yoki rangli to'rtburchak fon/quti, oq dog', tutun, rangli dog'lar, soya, stol, qo'l) va BEGONA buyumlar (klaviatura, sichqoncha, kabel, quti, boshqa mahsulot bo'laklari) yo'qmi — faqat shu mahsulotning o'zi ko'rinishi kerak; chetlari toza va tiniqmi (xira emasmi); mahsulotning biror qismi kesilib ketmaganmi. ` +
        `Faqat JSON: {"score": 1-10, "issues": "qisqa, o'zbekcha"}` },
    ], { json: true });
    if (!r || r.error || !r.text) return null;
    const j = JSON.parse(String(r.text).replace(/^```(?:json)?|```$/gm, '').trim());
    const score = Math.round(Number(j.score));
    return Number.isFinite(score) ? { score, issues: String(j.issues || '').slice(0, 200) } : null;
  } catch (_) { return null; }
}

// Oq fon usuli ikki variant beradi (ichki "teshik"lar bilan/siz) — Gemini yaxshisini tanlaydi
async function pickUniform(ub, p) {
  if (ub.ai) console.log(`🖼 Banner (${p.id}) oq fon + AI: tiklandi ${ub.ai.restored}, olindi ${ub.ai.removed}, teshik ${ub.ai.autoHoles}, orol ${ub.ai.islands || 0}, moslik ${ub.ai.agree}`);
  let a = await judgeCutout(ub.buffer, p);
  // Gemini yo'q bo'lsa — AI niqobi bilan moslik juda past natija sifatsiz deb hisoblanadi (bannerga chiqmaydi)
  if (!a && ub.ai && ub.ai.agree != null && ub.ai.agree < 0.55) a = { score: 4, issues: `AI niqobi bilan mos emas (${ub.ai.agree})` };
  if (!ub.holesBuffer || !a) return { buffer: ub.buffer, v: a };
  const b = await judgeCutout(ub.holesBuffer, p);
  return b && b.score > a.score ? { buffer: ub.holesBuffer, v: b } : { buffer: ub.buffer, v: a };
}

// Rasm faylining haqiqiy turi (bosh baytlari bo'yicha); tanilmasa — null (buzuq yoki bo'sh fayl)
function imgMagicType(buf) {
  if (!buf || buf.length < 12) return null;
  if (buf.toString('latin1', 0, 4) === 'RIFF' && buf.toString('latin1', 8, 12) === 'WEBP') return 'image/webp';
  if (buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4E && buf[3] === 0x47) return 'image/png';
  if (buf[0] === 0xFF && buf[1] === 0xD8) return 'image/jpeg';
  return null;
}
// Banner fayli haqiqatan ochiladigan rasmmi — kalit bo'yicha bir marta tekshiriladi
const bannerFileOk = new Map();
function bannerFileValid(file, key) {
  if (bannerFileOk.has(key)) return bannerFileOk.get(key);
  let ok = false;
  try { ok = !!imgMagicType(fs.readFileSync(file)); } catch (_) {}
  if (bannerFileOk.size > 500) bannerFileOk.clear();
  bannerFileOk.set(key, ok);
  return ok;
}
function bannerReady(p) {
  if (p && p.bannerHidden) return false;
  const k = bannerKey(p);
  if (!k) return false;
  const m = readBannerMeta(k);
  const file = path.join(CUTOUT_DIR, k.key + '.webp');
  return !!(m && m.ok && fs.existsSync(file) && bannerFileValid(file, k.key));
}
app.get('/api/banner-img/:pid', async (req, res) => {
  try {
    const p = (await getProducts()).find(x => String(x.id) === String(req.params.pid));
    if (!p) return res.status(404).end();
    const buf = fixPipedWebp(await getBannerImage(p));   // avval saqlangan buzuq fayllar ham tuzatiladi
    const type = imgMagicType(buf);
    if (!type) { res.setHeader('Cache-Control', 'no-store'); return res.status(404).end(); }   // bo'sh yoki buzuq fayl
    res.setHeader('Content-Type', type);
    res.setHeader('Cache-Control', 'public, max-age=2592000, immutable');
    res.end(buf);
  } catch (e) {
    res.status(500).end();
  }
});

app.get('/api/cutout/:pid', async (req, res) => {
  try {
    const p = (await getProducts()).find(x => String(x.id) === String(req.params.pid));
    if (!p) return res.status(404).end();
    const buf = fixPipedWebp(await getCutout(p));
    if (!buf) return res.status(404).end();
    res.setHeader('Content-Type', imgMagicType(buf) || 'image/webp');
    res.setHeader('Cache-Control', 'public, max-age=2592000, immutable');
    res.end(buf);
  } catch (e) {
    res.status(500).end();
  }
});

// Server ishga tushganda banner mahsulotlari uchun oldindan tayyorlab qo'yamiz
async function prewarmCutouts() {
  try {
    const list = (await getProducts()).filter(Boolean);
    for (const p of list) { await getBannerImage(p).catch(() => {}); }   // banner rasmi (ichida fonsiz surat ham tayyorlanadi)
    for (const p of list) { await getCutout(p).catch(() => {}); }
    // "3D" hajm xaritalari endi oldindan hisoblanmaydi: 3D tugmasi faqat admin yuklagan .glb model bo'lsa chiqadi
  } catch (_) {}
}

app.get('/api/img/:pid/:idx', async (req, res) => {
  try {
    const p = (await getProducts()).find(x => String(x.id) === String(req.params.pid));
    const imgs = p ? (Array.isArray(p.images) && p.images.length ? p.images : (p.image ? [p.image] : [])) : [];
    const src = imgs[Number(req.params.idx)];
    // Xato javob keshlanmasin (aks holda telefon rasm keyin paydo bo'lsa ham eski xatoni ko'rsataveradi)
    if (!isDataImg(src)) { res.setHeader('Cache-Control', 'no-store'); return res.status(404).end(); }
    const m = src.match(/^data:(image\/[a-z+]+);base64,(.+)$/i);
    if (!m) { res.setHeader('Cache-Control', 'no-store'); return res.status(404).end(); }
    const w = Math.max(120, Math.min(1600, parseInt(req.query.w) || 0));
    const key = `${req.params.pid}:${req.params.idx}:${w}:${imgVersion(p.id, Number(req.params.idx), src)}`;
    res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
    let hit = resizedCache.get(key);
    if (!hit) {
      const orig = Buffer.from(m[2], 'base64');
      try {
        const webp = req.query.w ? await resizeImage(orig, w) : null;
        // Kichraytirilgani haqiqiy WebP bo'lsagina; aks holda asl rasm (turini baytlaridan aniqlaymiz)
        hit = webp && imgMagicType(webp) === 'image/webp' && webp.length < orig.length
          ? { type: 'image/webp', buf: webp } : { type: imgMagicType(orig) || m[1], buf: orig };
      } catch (e) {
        hit = { type: imgMagicType(orig) || m[1], buf: orig };
      }
      if (resizedCache.size > 300) resizedCache.delete(resizedCache.keys().next().value);
      resizedCache.set(key, hit);
    }
    res.setHeader('Content-Type', hit.type);
    res.end(hit.buf);
  } catch (e) {
    res.setHeader('Cache-Control', 'no-store');
    res.status(500).end();
  }
});

let productsJsonCache = null;
app.get('/api/products', apiRateLimiter, async (req, res) => {
  try {
    const now = Date.now();
    const ratings = await getRealRatings();
    const list = await getProducts();
    // Bir xil ro'yxat ko'p xaridorga: tayyor JSON va gzip 5 soniya qayta ishlatiladi
    let c = productsJsonCache;
    if (!c || c.list !== list || c.ratings !== ratings || now - c.at > 5000) {
      const raw = Buffer.from(JSON.stringify(list.map(p => publicProduct(p, now, ratings))));
      c = productsJsonCache = { list, ratings, at: now, raw, gz: zlib.gzipSync(raw, { level: 6 }), etag: '"p' + crypto.createHash('sha1').update(raw).digest('base64url').slice(0, 24) + '"' };
    }
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    // Telegram WebView javobni eski holda keshlab qolmasin — har safar ETag bilan tekshiradi
    // (o'zgarmagan bo'lsa 304 — tez; o'zgargan bo'lsa yangisi keladi)
    res.setHeader('Cache-Control', 'no-cache');
    res.setHeader('ETag', c.etag);
    res.setHeader('Vary', 'Accept-Encoding');
    if (String(req.headers['if-none-match'] || '').split(/\s*,\s*/).some(t => t.replace(/^W\//, '') === c.etag)) return res.status(304).end();
    if (/\bgzip\b/.test(String(req.headers['accept-encoding'] || ''))) { res.setHeader('Content-Encoding', 'gzip'); return res.end(c.gz); }
    res.end(c.raw);
  } catch (e) {
    res.status(500).json({ error: "Mahsulotlarni yuklashda xatolik yuz berdi" });
  }
});

// ===== MAHSULOTNI ULASHISH =====
function escHtml(v) {
  return String(v ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

function fmtSom(n) {
  return String(Math.round(Number(n) || 0)).replace(/\B(?=(\d{3})+(?!\d))/g, ' ') + " so'm";
}

// Mahsulot rasmi ochiq URL orqali (Telegram ulashilgan xabarga rasmni shu yerdan oladi)
app.get('/api/products/:id/image', async (req, res) => {
  try {
    const p = (await getProducts()).find(x => String(x.id) === String(req.params.id));
    const i = Math.max(0, Math.min(4, parseInt(req.query.i) || 0));   // ?i=N — galereyadagi N-rasm (zaxira yo'l)
    const src = p && ((p.images && p.images[i]) || (i === 0 && p.image));
    if (!src) return res.status(404).end();
    const m = String(src).match(/^data:(image\/[a-z+]+);base64,(.+)$/i);
    let buf, type;
    if (m) {
      buf = Buffer.from(m[2], 'base64');
      type = m[1];
    } else if (/^https?:\/\//i.test(src)) {
      const r = await fetch(src, { headers: { Accept: 'image/jpeg,image/*' }, signal: AbortSignal.timeout(15000) });
      if (!r.ok) return res.status(502).end();
      buf = Buffer.from(await r.arrayBuffer());
      type = (r.headers.get('content-type') || 'image/jpeg').split(';')[0];
    } else {
      return res.status(404).end();
    }
    res.setHeader('Content-Type', type);
    res.setHeader('Cache-Control', 'public, max-age=3600');
    res.end(buf);
  } catch (e) {
    res.status(500).end();
  }
});

// Sarlavha uchun qalin serif harflar (Unicode Mathematical Bold) — Telegram'da zamonaviy "sarlavha" ko'rinishi
function boldSerif(str) {
  return String(str || '').replace(/[A-Za-z0-9]/g, c => {
    const k = c.charCodeAt(0);
    if (k >= 65 && k <= 90) return String.fromCodePoint(0x1D400 + k - 65);
    if (k >= 97 && k <= 122) return String.fromCodePoint(0x1D41A + k - 97);
    return String.fromCodePoint(0x1D7CE + k - 48);
  });
}
// Ulashish xabarlari ostidagi tugmalar: asosiy tugma + do'kon va (bo'lsa) kanal havolasi
function shareButtons(main, { shop = true } = {}) {
  const row2 = shop ? [{ text: "🏪 Do'kon", url: `https://t.me/${botUsername}?start=shop`, style: 'primary' }] : [];
  if (SHOP_CHANNEL) row2.push({ text: '📢 Kanal', url: `https://t.me/${SHOP_CHANNEL}`, style: 'primary' });
  return { inline_keyboard: row2.length ? [main, row2] : [main] };
}
// Mahsulotni do'stga ulashish xabari
function buildShareCaption(p) {
  const name = plainText(p.name);
  const d = Number(p.discount) || 0;
  const oldPrice = d > 0 && d < 100 ? Math.round(Number(p.regularPrice) > p.price ? Number(p.regularPrice) : p.price / (1 - d / 100)) : null;
  const desc = plainText(String(p.desc || '').replace(/&lt;/g, '<').replace(/&gt;/g, '>'));
  const shortDesc = desc && !/tavsif yo'q/i.test(desc) ? (desc.length > 160 ? desc.slice(0, 157).trim() + '…' : desc) : '';
  const specs = (Array.isArray(p.specs) ? p.specs : []).filter(x => Array.isArray(x) && x[0] && x[1]).slice(0, 4);
  const lines = [`${d > 0 ? '🔥' : (CHANNEL_CAT_EMOJI[p.cat] || '✨')} <b>${escHtml(boldSerif(name))}</b>`];
  if (shortDesc) lines.push(escHtml(shortDesc));
  if (specs.length) lines.push('', ...specs.map(([k, v]) => `${specEmoji(k)} ${escHtml(plainText(k))}: <b>${escHtml(plainText(v))}</b>`));
  lines.push('', oldPrice ? `💰 <b>${fmtSom(p.price)}</b>  <s>${fmtSom(oldPrice)}</s>  −${d}%` : `💰 <b>${fmtSom(p.price)}</b>`);
  lines.push('', "✅ BTS orqali tekin yetkazib berish", "✅ Xavfsiz to'lov · avtomatik tasdiqlash", '✅ 24/7 yordamchi');
  lines.push('', `💬 Buyurtma: @${botUsername}`);
  return lines.join('\n').slice(0, 1000);
}
// Do'stni taklif qilish xabari
function buildRefCaption(firstName) {
  const lines = [`🛍 <b>${escHtml(boldSerif(SHOP_NAME))}</b>`];
  if (IS_TENANT) {
    if (process.env.SHOP_DESC) lines.push(escHtml(process.env.SHOP_DESC));
  } else {
    lines.push("Original texnika onlayn do'koni: smartfon, noutbuk, quloqchin va boshqa gadjetlar — Telegram ichida, bir necha bosishda.",
      '', "✅ BTS orqali butun O'zbekiston bo'ylab tekin yetkazib berish", "✅ Xavfsiz to'lov · avtomatik tasdiqlash", '✅ 24/7 yordamchi');
  }
  lines.push('', `💬 <b>${escHtml(firstName || "Do'stingiz")}</b> sizga tavsiya qildi 👇`);
  return lines.join('\n');
}

// Ulashish uchun bot tomonidan tayyorlangan xabar (rasm + matn + botga olib boruvchi tugma)
app.post('/api/share/:id', apiRateLimiter, async (req, res) => {
  try {
    const initData = req.headers['x-telegram-init-data'];
    if (!initData || !verifyTelegramAuth(initData)) return res.status(401).json({ error: 'Telegram orqali oching' });
    const user = JSON.parse(new URLSearchParams(initData).get('user') || '{}');
    if (!user.id) return res.status(400).json({ error: 'Foydalanuvchi topilmadi' });
    if (!botInstance || !botUsername) return res.status(503).json({ error: 'Bot ishlamayapti' });

    const p = (await getProducts()).find(x => String(x.id) === String(req.params.id));
    if (!p) return res.status(404).json({ error: 'Mahsulot topilmadi' });

    const caption = buildShareCaption(p);
    const productLink = `https://t.me/${botUsername}?start=p_${p.id}`;
    const reply_markup = shareButtons([{ text: '🛍 Sotib olish', url: productLink, style: 'success' }]);
    const imageUrl = `${APP_URL}/api/products/${p.id}/image`;
    const hasImage = !!((p.images && p.images[0]) || p.image);

    const result = hasImage
      ? { type: 'photo', id: `p${p.id}`, photo_url: imageUrl, thumbnail_url: imageUrl, caption, parse_mode: 'HTML', reply_markup }
      : { type: 'article', id: `p${p.id}`, title: p.name, input_message_content: { message_text: caption, parse_mode: 'HTML' }, reply_markup };

    const prepared = await savePreparedShare(user.id, result);
    res.json({ id: prepared.id, link: productLink });
  } catch (e) {
    console.error('Share xato:', e.message);
    res.status(500).json({ error: 'Ulashishni tayyorlab bo\'lmadi' });
  }
});

// Buyurtma holatini olish (Foydalanuvchi tekshirishi uchun polling)
app.get('/api/orders/:orderId', apiRateLimiter, async (req, res) => {
  const { orderId } = req.params;
  try {
    const order = await firebaseGet(`orders/${orderId}`);
    if (!order) return res.status(404).json({ error: "Buyurtma topilmadi" });
    res.json({ status: order.status });
  } catch (e) {
    res.status(500).json({ error: "Xatolik yuz berdi" });
  }
});

// Yangi buyurtma yaratish va to'lovni ro'yxatga olish
// ===== BUYURTMA YARATISH (Mini App va yordamchi admin uchun umumiy) =====
// Buyurtma raqami serverda beriladi (ikki xaridorga bir xil raqam tushmasin), narx va ombor bazadan tekshiriladi,
// to'lovni avtomatik aniqlash uchun summaga unikal qo'shimcha (suffix) qo'shiladi.
let orderNumChain = Promise.resolve();
let lastOrderNum = 0, orderCounterWrite = Promise.resolve();   // shu jarayon bergan oxirgi raqam — bazadagi hisoblagichni har safar o'qimaslik uchun
function nextOrderNumber() {
  const run = orderNumChain.then(async () => {
    const orders = await ordersReadonly();
    const meta = lastOrderNum ? 0 : ((await firebaseGet('meta/orderCounter')) || 0);
    const maxExisting = Object.keys(orders).map(k => parseInt(k)).filter(n => !isNaN(n)).reduce((a, b) => Math.max(a, b), 1042);
    const next = Math.max(maxExisting, Number(meta) || 0, lastOrderNum) + 1;
    lastOrderNum = next;
    // hisoblagich fonda, ketma-ket yoziladi (kattasi kichigini bosib ketmasin)
    orderCounterWrite = orderCounterWrite.then(() => firebasePatch('meta', { orderCounter: next })).catch(e => console.warn('orderCounter:', e.message));
    return next;
  });
  orderNumChain = run.catch(() => {});
  return run;
}

const reservedTotals = new Set();   // tanlangan, lekin bazaga hali yozilib ulgurmagan buyurtma summalari
async function uniqueSuffixFor(base) {
  const orders = await ordersReadonly();
  // To'lanmagan buyurtmalar va so'nggi 7 kunda tasdiqlanganlar summasi band (kech kelgan SMS boshqasini tasdiqlamasin)
  const now = Date.now();
  // Vaqti o'tib bekor bo'lgan buyurtma summasi yana SUFFIX_HOLD_MS band turadi: kechikkan to'lov boshqa xaridorning buyurtmasini tasdiqlab yubormasin
  const used = new Set(Object.values(orders).filter(o => o && (o.status === 'pending' || (o.confirmedAt && now - o.confirmedAt < 7 * 86400e3)
    || (o.cancelledBy === 'auto' && o.cancelledAt && now - o.cancelledAt < SUFFIX_HOLD_MS))).map(o => Number(o.total)));
  pendingPayments.forEach(p => used.add(Number(p.amount)));
  reservedTotals.forEach(t => used.add(t));
  for (let tries = 0; tries < 2000; tries++) {
    const suffix = Math.floor(Math.random() * (tries < 300 ? 99 : 999)) + 1;
    if (!used.has(base + suffix)) return suffix;
  }
  for (let sfx = 1; sfx <= 999; sfx++) if (!used.has(base + sfx)) return sfx;
  return null;
}
// Buyurtma yaratish ketma-ket: ikki xaridorga bir vaqtda bir xil summa tushib qolmasin
let createOrderChain = Promise.resolve();

// Mahsulot (va variant) narxi hamda ombordagi soni
function itemPriceAndStock(prod, variantId) {
  if (variantId && Array.isArray(prod.variants)) {
    const v = prod.variants.find(x => String(x.id) === String(variantId));
    if (!v) return { error: `"${plainText(prod.name)}" uchun tanlangan variant topilmadi` };
    return { price: Number(v.price) || prod.price, stock: (v.stock === null || v.stock === undefined || v.stock === '') ? null : Number(v.stock), label: `${plainText(prod.name)} (${plainText(v.name)})`, variant: v };
  }
  return { price: prod.price, stock: (prod.stock === null || prod.stock === undefined || prod.stock === '') ? null : Number(prod.stock), label: plainText(prod.name) };
}

const MAX_PENDING_PER_USER = 10;
// Mini App buyurtmasi PAY_WINDOW_MS ichida to'lanmasa bekor bo'ladi va noyob summa bo'shaydi.
// Sahifa xaridorda aynan PAY_WINDOW_MS da yopiladi; server yana PAY_GRACE_MS kutadi (oxirgi soniyada to'langan pulning bank xabari kechikishi mumkin).
const PAY_WINDOW_MS = Math.max(60e3, Number(process.env.PAY_WINDOW_SEC || 300) * 1000);
const PAY_GRACE_MS = Math.max(0, Number(process.env.PAY_GRACE_SEC ?? 60) * 1000);
const SUFFIX_HOLD_MS = 30 * 60e3;
const ASSISTANT_PAY_WINDOW_MS = 24 * 3600e3;   // yordamchi (chat) orqali berilgan buyurtmada to'lov sahifasi yo'q — eski muddat
const payDeadline = o => Number(o.createdAt || 0) + ((o.source || 'miniapp') === 'miniapp' ? PAY_WINDOW_MS + PAY_GRACE_MS : ASSISTANT_PAY_WINDOW_MS);
async function createOrder({ items, userId, userName, phone, addr, chekImg = null, suffix, amount, basePrice, source = 'miniapp' }) {
  if (!userId || !Array.isArray(items) || !items.length || items.length > 50) return { error: "Noto'g'ri buyurtma ma'lumotlari" };
  // Bir xaridorda bir vaqtda ko'pi bilan MAX_PENDING_PER_USER ta to'lanmagan buyurtma (24 soatda o'zi bekor bo'ladi)
  const mine = Object.values(await ordersReadonly()).filter(o => o && o.status === 'pending' && String(o.userId) === String(userId)).length;
  if (mine >= MAX_PENDING_PER_USER) return { error: "Sizda to'lanmagan buyurtmalar juda ko'p. Avval ularni to'lang yoki 24 soatdan keyin urinib ko'ring." };
  const dbProducts = await getProducts();
  let base = 0;
  const clean = [];
  for (const item of items) {
    const dbProd = dbProducts.find(p => p && String(p.id) === String(item.id));
    if (!dbProd) return { error: `Mahsulot topilmadi: ${plainText(item.name || item.id)}` };
    const qty = Math.max(1, Math.min(99, Math.floor(Number(item.qty)) || 1));
    const ps = itemPriceAndStock(dbProd, item.variant);
    if (ps.error) return { error: ps.error };
    if (ps.stock !== null && ps.stock < qty) {
      return { error: ps.stock <= 0 ? `"${ps.label}" hozircha tugagan.` : `"${ps.label}" dan faqat ${ps.stock} ta qoldi.` };
    }
    base += ps.price * qty;
    clean.push({ id: String(dbProd.id), name: sanitizeInput(ps.label), qty, price: ps.price, ...(item.variant ? { variant: String(item.variant) } : {}) });
  }
  // Narx o'zgargan bo'lsa (xaridor eski sahifada) — ogohlantiramiz
  const clientBase = basePrice !== undefined ? Number(basePrice) : (amount !== undefined && suffix !== undefined ? Number(amount) - Number(suffix) : undefined);
  if (clientBase !== undefined && Number.isFinite(clientBase) && Math.abs(clientBase - base) > 100) {
    return { error: "Buyurtma summasi mos kelmadi. Narxlar o'zgargan bo'lishi mumkin. Iltimos, sahifani yangilang.", tampered: true };
  }
  // Noyob qo'shimcha summa faqat serverda tanlanadi va buyurtma bilan birga band qilinadi
  const reserve = async () => {
    const sfx = await uniqueSuffixFor(base);
    if (!sfx) return { error: "Hozir juda ko'p to'lanmagan buyurtma bor — birozdan keyin urinib ko'ring" };
    const num = await nextOrderNumber();
    const total = base + sfx;
    const order = {
      orderNum: '#' + num, products: clean.map(i => i.name).join(', '), total, basePrice: base, suffix: sfx,
      addr: sanitizeInput(addr || ''), phone: sanitizeInput(phone || ''), status: 'pending',
      userId: String(userId), userName: sanitizeInput(userName || 'Foydalanuvchi'),
      chekImg: chekImg && typeof chekImg === 'string' ? chekImg : null,
      items: clean, source, createdAt: Date.now(),
    };
    reservedTotals.add(total);   // navbat bo'shatiladi, summa esa yozilguncha band turadi
    return { num, sfx, total, order };
  };
  const run = createOrderChain.then(reserve, reserve);
  createOrderChain = run.catch(() => {});
  const r = await run;
  if (r.error) return r;
  // yozilgandan keyin ham biroz band turadi: shu payt boshlangan eski o'qish uni ko'rmay qolishi mumkin
  try { await firebasePut(`orders/${r.num}`, r.order); }
  finally { setTimeout(() => reservedTotals.delete(r.total), 60e3).unref(); }
  const { num, sfx, total, order } = r;
  const orderNum = order.orderNum;
  firebaseDelete(`carts/${String(userId)}`).catch(() => {});
  await registerPendingPaymentInDb({ amount: total, userId: String(userId), userName: order.userName, orderNum, phone: order.phone, addr: order.addr, ts: Date.now() });
  scheduleOrderExpiry(String(num), order);
  return { orderNum, id: String(num), amount: total, base, suffix: sfx, order };
}

app.post('/api/orders', apiRateLimiter, async (req, res) => {
  const { amount, userName, phone, addr, items, suffix } = req.body || {};
  // Telegram ichida foydalanuvchi ID'si imzolangan initData'dan olinadi
  const tgUser = userFromInitData(req);
  // Productionda buyurtma faqat Telegram imzosi bilan qabul qilinadi: aks holda istalgan odam imzosiz
  // minglab soxta buyurtma berib, noyob to'lov summalarini band qilishi va bazani to'ldirishi mumkin edi.
  if (!tgUser && IS_PROD) return res.status(401).json({ error: "Buyurtma berish uchun do'konni Telegram ichida oching" });
  const bodyId = String(req.body?.userId || '');
  const userId = tgUser ? String(tgUser.id) : (/^anon[\w-]{0,40}$/.test(bodyId) ? bodyId : 'anon');
  if (!/^998\d{9}$/.test(String(phone || '').replace(/\D/g, ''))) return res.status(400).json({ error: "Telefon raqamini to'liq kiriting (+998 ...)" });
  if (String(addr || '').length > 300) return res.status(400).json({ error: "Manzil juda uzun" });
  try {
    // Chek rasmi Mini App'da ishlatilmaydi — so'rovdan qabul qilinmaydi (bazani to'ldirmasin)
    const r = await createOrder({ items, userId, userName, phone, addr, suffix, amount });
    if (r.error) {
      if (r.tampered) console.warn(`⚠️ Security: summa mos kelmadi (user ${userId})`);
      return res.status(400).json({ error: r.error });
    }
    res.json({ success: true, id: r.id, orderNum: r.orderNum, amount: r.amount, payWindowSec: Math.round(PAY_WINDOW_MS / 1000) });
  } catch (e) {
    console.error("Order processing error:", e);
    res.status(500).json({ error: "Buyurtmani qayta ishlashda xatolik yuz berdi, qayta urinib ko'ring" });
  }
});

// ===== ADMIN PROTECTED REST API =====

// Barcha buyurtmalarni olish
app.get('/api/admin/orders', apiRateLimiter, verifyAdmin, async (req, res) => {
  try {
    const ordersData = (await firebaseGet('orders')) || {};
    // Og'ir rasm o'rniga havola: jo'natish cheki
    const out = {};
    for (const [id, o] of Object.entries(ordersData)) {
      if (!o) continue;
      const f = o.fulfillment ? { ...o.fulfillment } : null;
      if (f) { delete f.shipProofImg; delete f.adminMessages; }
      out[id] = { ...o, fulfillment: f, shipProof: proofUrl(id, o) };
    }
    res.json(out);
  } catch (e) {
    res.status(500).json({ error: "Buyurtmalarni yuklashda xatolik: " + e.message });
  }
});

// Admin panel: buyurtmani jo'natildi qilish (BTS cheki rasmi bilan)
app.post('/api/admin/orders/:orderId/ship', apiRateLimiter, verifyAdmin, async (req, res) => {
  try {
    const img = typeof req.body?.image === 'string' && /^data:image\/(jpeg|png|webp);base64,/.test(req.body.image) && req.body.image.length < 3e6 ? req.body.image : null;
    const r = await shipOrder(req.params.orderId, { imgData: img, note: req.body?.note || '', btsId: parseBtsId(req.body?.btsId || ''), shippedBy: String(req.adminUser?.id || 'panel') });
    if (r.error) return res.status(400).json({ error: r.error });
    res.json({ success: true, via: r.via || null, bts: r.bts || null });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

app.get('/api/admin/bts-settings', apiRateLimiter, verifyAdmin, async (req, res) => {
  const c = (await firebaseGet('settings/bts').catch(() => null)) || {};
  res.json({ configured: bts.configured(), username: c.username || '', inn: c.inn || '', source: c.username ? 'panel' : (bts.configured() ? 'env' : null) });
});
app.post('/api/admin/bts-settings', apiRateLimiter, verifyAdmin, async (req, res) => {
  const b = req.body || {};
  if (b.clear === true) {
    await firebasePut('settings/bts', null).catch(logFail('BTS sozlamasini o\'chirish'));
    bts.setCredentials(null);
    return res.json({ ok: true, configured: bts.configured() });
  }
  const username = String(b.username || '').trim().slice(0, 80);
  const password = String(b.password || '');
  const inn = String(b.inn || '').replace(/\D/g, '').slice(0, 14);
  if (!username || !password) return res.status(400).json({ error: 'Login va parolni kiriting' });
  try {
    await bts.testCredentials({ username, password, inn });
  } catch (e) {
    return res.status(400).json({ error: `BTS kirishni qabul qilmadi: ${String(e.message || e).slice(0, 160)}` });
  }
  await firebasePut('settings/bts', { username, passwordEnc: secretEncrypt(password), inn, savedAt: Date.now() });
  bts.setCredentials({ username, password, inn });
  sweepBts().catch(() => {});
  res.json({ ok: true, configured: true });
});

// Qo'lda: admin jo'natma holatini o'zi yozadi (BTS kalitlari bo'lmasa yoki tekshirib ko'rib) — xaridorga ko'rinadi
app.post('/api/admin/orders/:orderId/bts-status', apiRateLimiter, verifyAdmin, async (req, res) => {
  try {
    const status = String(req.body?.status || '').trim().replace(/\s+/g, ' ').slice(0, 120);
    const place = String(req.body?.place || '').trim().replace(/\s+/g, ' ').slice(0, 120);
    if (!status) return res.status(400).json({ error: 'Holatni yozing' });
    const order = await firebaseGet(`orders/${req.params.orderId}`);
    if (!order) return res.status(404).json({ error: 'Buyurtma topilmadi' });
    if (!['shipped', 'delivered'].includes(order.status)) return res.status(400).json({ error: "Avval buyurtmani jo'natildi deb belgilang" });
    const prev = order.fulfillment?.bts || {};
    const now = Date.now();
    const events = (Array.isArray(prev.events) ? prev.events : []).concat({ status, place, at: now, manual: true }).slice(-30);
    const next = { ...prev, status, place, at: now, events, checkedAt: now, changedAt: now, error: null, manual: true };
    await firebasePatch(`orders/${req.params.orderId}/fulfillment`, { bts: next });
    // Yetib keldi holati bo'lsa — alohida "Oldim" xabari yuboriladi (oddiy holat xabari o'rniga)
    if (order.status === 'shipped' && !order.fulfillment?.arrivedAt && ARRIVED_RE.test(status)) {
      await onMaybeArrived(req.params.orderId);
      return res.json({ ok: true, arrived: true, bts: publicBts({ fulfillment: { ...(order.fulfillment || {}), bts: next } }) });
    }
    if (req.body?.notify !== false && order.status === 'shipped') {
      const o = orderLines(order, req.params.orderId);
      const text = `📍 ${o.num} buyurtmangiz holati: ${status}${place ? ' — ' + place : ''}\n\nBatafsil: Profil → Buyurtmalarim`;
      const html = `📍 <b>${escStored(o.num)}</b> buyurtmangiz holati:\n<b>${escHtml(status)}</b>${place ? ' — ' + escHtml(place) : ''}\n\nBatafsil: Profil → Buyurtmalarim`;
      messageCustomer(order, { text, html }).catch(logFail(`Buyurtma ${order.orderNum || ''}: xaridorga xabar`));
    }
    res.json({ ok: true, bts: publicBts({ fulfillment: { ...(order.fulfillment || {}), bts: next } }) });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// Admin panel: BTS jo'natma raqamini qo'shish/o'zgartirish va holatni yangilash
app.post('/api/admin/orders/:orderId/bts', apiRateLimiter, verifyAdmin, async (req, res) => {
  try {
    const raw = String(req.body?.btsId ?? '').trim();
    const id = raw ? parseBtsId(raw) : '';
    if (raw && !id) return res.status(400).json({ error: "BTS raqami noto'g'ri" });
    const r = await setOrderBtsId(req.params.orderId, id);
    if (r.error) return res.status(400).json({ error: r.error });
    res.json({ success: true, bts: r.bts || null, configured: bts.configured() });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// ===== SMS / tashqi xizmatdan to'lov xabari (webhook) =====
function paymentHookKey() {
  return crypto.createHash('sha256').update(`payhook:${BOT_TOKEN || ''}:${process.env.SESSION_SECRET || process.env.RAILWAY_PROJECT_ID || 'ts'}`).digest('hex').slice(0, 32);
}
app.all('/api/payment-hook/:key', express.text({ type: '*/*', limit: '64kb' }), async (req, res) => {
  if (req.params.key !== paymentHookKey()) return res.status(403).json({ error: 'kalit noto\'g\'ri' });
  let text = '', sender = '';
  const pickSender = (o) => String(o.from || o.sender || o.address || o.originatingAddress || o.phone || o.number || '').trim();
  const b = req.body;
  if (typeof b === 'string') {
    try { const j = JSON.parse(b); text = [j.text, j.message, j.body, j.sms, j.msg, j.content].filter(Boolean).join('\n') || b; sender = pickSender(j); } catch (_) { text = b; }
  } else if (b && typeof b === 'object') {
    text = [b.text, b.message, b.body, b.sms, b.msg, b.content].filter(Boolean).join('\n');
    sender = pickSender(b);
  }
  if (!text && req.query.text) text = String(req.query.text);
  if (!sender) sender = pickSender(req.query || {});
  // Ba'zi ilovalar yuboruvchini matn ichiga yozadi: "From: +998901234567"
  if (!sender) { const m = String(text).match(/^\s*(?:from|от|kimdan)\s*:\s*(\S+)/im); if (m) sender = m[1]; }
  // Soxta SMS: bank xabarlari qisqa nom/raqamdan keladi (masalan, bank nomi yoki 4 xonali raqam). Oddiy telefon
  // raqamidan kelgan "to'lov" SMS qabul qilinmaydi; PAYMENT_SMS_SENDERS berilgan bo'lsa — faqat o'sha yuboruvchilar
  const allow = String(process.env.PAYMENT_SMS_SENDERS || '').split(',').map(x => x.trim().toLowerCase().replace(/[\s()-]/g, '')).filter(Boolean);
  const sNorm = sender.toLowerCase().replace(/[\s()-]/g, '');
  if (allow.length ? !allow.includes(sNorm) : /^\+?\d{9,}$/.test(sNorm)) {
    console.warn(`⚠️ To'lov SMS'i rad etildi: yuboruvchi "${sender || "noma'lum"}" ruxsat etilmagan`);
    paymentLog.unshift({ at: Date.now(), source: 'SMS', text: String(text).slice(0, 200), matched: [], rejected: `yuboruvchi: ${sender || "noma'lum"}` });
    if (paymentLog.length > 20) paymentLog.pop();
    return res.json({ ok: true, matched: [], rejected: 'sender' });
  }
  try {
    const matched = await matchPaymentText(text, 'SMS');
    res.json({ ok: true, matched });
  } catch (e) { logRes500(res, e); }
});

app.get('/api/admin/payment-hook', apiRateLimiter, verifyAdmin, (req, res) => {
  res.json({ url: `${APP_URL.replace(/\/$/, '')}/api/payment-hook/${paymentHookKey()}`, log: paymentLog.slice(0, 10) });
});

// Admin: to'lovlar kanali (bank xabarlari tushadigan kanal)
async function paymentChannelStatus() {
  const out = { id: PAYMENT_CHANNEL.id, title: PAYMENT_CHANNEL.title, bot: null, assistant: null,
    suggestions: [...seenChannels.values()].filter(c => !isPaymentChannel(c.id)).sort((a, b) => b.at - a.at).slice(0, 5),
    log: paymentLog.filter(l => /kanal/.test(l.source)).slice(0, 8) };
  if (PAYMENT_CHANNEL.id && botInstance) {
    try {
      const me = await botInstance.getMe();
      const m = await botInstance.getChatMember(PAYMENT_CHANNEL.id, me.id);
      out.bot = ['administrator', 'creator'].includes(m.status) ? 'admin' : m.status;
    } catch (e) { out.bot = 'not_member'; }
  }
  if (PAYMENT_CHANNEL.id && assistant.channelMembership) out.assistant = await assistant.channelMembership(chanKey(PAYMENT_CHANNEL.id)).catch(() => null);
  return out;
}
app.get('/api/admin/payment-channel', apiRateLimiter, verifyAdmin, async (req, res) => {
  try { res.json(await paymentChannelStatus()); } catch (e) { res.status(500).json({ error: e.message }); }
});
app.post('/api/admin/payment-channel', apiRateLimiter, verifyAdmin, async (req, res) => {
  try {
    let ref = String(req.body?.channel || '').trim().replace(/^https?:\/\/t\.me\//i, '');
    if (!ref) {
      PAYMENT_CHANNEL = { id: '', title: '' };
      await firebasePatch('', { 'settings/payment': { channelId: '', channelTitle: '' } });
      return res.json(await paymentChannelStatus());
    }
    if (/^\d{5,}$/.test(ref)) ref = '-100' + ref;                     // 1234567890 → -1001234567890
    else if (!/^-\d{5,}$/.test(ref)) ref = '@' + ref.replace(/^@/, '').replace(/[^A-Za-z0-9_]/g, '');
    let id = /^-\d+$/.test(ref) ? ref : '', title = '';
    if (botInstance) {
      try {
        const chat = await botInstance.getChat(ref);
        if (!chat || !chat.id) throw new Error('kanal topilmadi');
        if (chat.type && chat.type !== 'channel' && chat.type !== 'supergroup') return res.status(400).json({ error: "Bu kanal emas — to'lovlar kanali ID sini kiriting" });
        id = String(chat.id); title = chat.title || '';
      }
      catch (e) { if (!id) return res.status(400).json({ error: "Kanal topilmadi. Botni kanalga admin qiling yoki kanal ID sini (-100...) kiriting." }); }
    } else if (!id) return res.status(400).json({ error: "Bot ishlamayapti — kanal ID sini (-100...) kiriting" });
    PAYMENT_CHANNEL = { id, title };
    await firebasePatch('', { 'settings/payment': { channelId: id, channelTitle: title } });
    console.log(`💳 To'lovlar kanali: ${title || id}`);
    res.json(await paymentChannelStatus());
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// Admin: mijozlar fikrlari
app.get('/api/admin/reviews', apiRateLimiter, verifyAdmin, async (req, res) => {
  try { res.json(await botFeatures.listAllReviews()); } catch (e) { res.status(500).json({ error: e.message }); }
});
app.delete('/api/admin/reviews/:pid/:rid', apiRateLimiter, verifyAdmin, async (req, res) => {
  try {
    const r = await botFeatures.deleteReview(req.params.pid, req.params.rid);
    if (r.error) return res.status(404).json(r);
    res.json(r);
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// Buyurtmani tasdiqlash / rad etish
app.post('/api/admin/orders/:orderId/:action(approve|reject)', apiRateLimiter, verifyAdmin, async (req, res) => {
  const { orderId, action } = req.params;
  try {
    const result = await setOrderStatus(orderId, action === 'approve' ? 'confirmed' : 'rejected', { by: 'admin' });
    if (result.error) return res.status(result.notFound ? 404 : 400).json(result);
    res.json(result);
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// Admin buyurtmani bekor qiladi (to'langan bo'lsa — pulni qaytarish eslatmasi bilan), ombor tiklanadi
app.post('/api/admin/orders/:orderId/cancel', apiRateLimiter, verifyAdmin, async (req, res) => {
  const reason = sanitizeInput(String(req.body?.reason || '')).slice(0, 300);
  try {
    const result = await setOrderStatus(req.params.orderId, 'cancelled', { reason, by: 'admin' });
    if (result.error) return res.status(result.notFound ? 404 : 400).json(result);
    res.json(result);
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});
// Pul qaytarildi deb belgilash
app.post('/api/admin/orders/:orderId/refunded', apiRateLimiter, verifyAdmin, async (req, res) => {
  try {
    const o = await firebaseGet(`orders/${req.params.orderId}`);
    if (!o) return res.status(404).json({ error: 'Buyurtma topilmadi' });
    if (!o.refundPending) return res.status(400).json({ error: "Bu buyurtmada qaytariladigan pul yo'q" });
    await firebasePatch(`orders/${req.params.orderId}`, { refundPending: false, refundedAt: Date.now() });
    res.json({ success: true });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// Admin sozlamalarini olish
const maskToken = t => (t ? `${String(t).split(':')[0]}:••••••••${String(t).slice(-4)}` : '');
const BOT_TOKEN_RE = /^\d{5,16}:[A-Za-z0-9_-]{30,64}$/;
app.get('/api/admin/settings', apiRateLimiter, verifyAdmin, (req, res) => {
  res.json({
    card: { number: CARD_NUMBER, owner: CARD_OWNER },
    // Bot tokeni to'liq qaytarilmaydi (sahifadan o'g'irlab bo'lmasin) — faqat oxirgi 4 belgisi
    bot: { token: maskToken(BOT_TOKEN), masked: true },
    admin: { telegramIds: ADMIN_IDS.join(',') },
    storage: { mode: storageMode, persistent: storageMode !== 'ephemeral', help: storageMode === 'ephemeral' ? ephemeralHelpText() : '' },
  });
});

// Admin sozlamalarini yangilash
app.post('/api/admin/settings', apiRateLimiter, verifyAdmin, async (req, res) => {
  const { card, bot, admin, shop, payment } = req.body || {};
  
  try {
    const updates = {};
    // Avval hammasi tekshiriladi, keyin saqlanadi: xato bo'lsa hech narsa yarim-yorti o'zgarmaydi,
    // bo'sh maydon yuborilsa mavjud ma'lumot (karta, bot tokeni, adminlar) o'chib ketmaydi
    let nextCard = null, nextToken = null, nextAdmins = null;
    if (card) {
      const number = String(card.number || '').replace(/\s+/g, ' ').trim();
      const owner = String(card.owner || '').replace(/\s+/g, ' ').trim().slice(0, 80);
      const digits = number.replace(/\D/g, '');
      if (!number || !owner) return res.status(400).json({ error: "Karta raqami va egasining ismini kiriting" });
      if (digits.length < 16 || digits.length > 19 || /[^\d ]/.test(number)) return res.status(400).json({ error: "Karta raqami noto'g'ri (16 ta raqam bo'lishi kerak)" });
      nextCard = { number, owner };
    }
    // Platformadagi do'konda bot tokeni platforma orqali boshqariladi
    if (bot && IS_TENANT && bot.token && !String(bot.token).includes('•')) return res.status(400).json({ error: "Bot tokenini bu yerdan o'zgartirib bo'lmaydi" });
    if (bot && !IS_TENANT) {
      const t = String(bot.token || '').trim();
      // Bo'sh yoki yashirilgan (••••) token — o'zgartirilmagan degani
      if (t && !t.includes('•') && t !== BOT_TOKEN) {
        if (!BOT_TOKEN_RE.test(t)) return res.status(400).json({ error: "Bot tokeni noto'g'ri. @BotFather bergan tokenni to'liq nusxalang" });
        nextToken = t;
      }
    }
    if (admin) {
      const ids = [...new Set(String(admin.telegramIds || '').split(',').map(id => id.trim()).filter(Boolean))];
      if (!ids.length) return res.status(400).json({ error: "Kamida bitta admin Telegram ID'si bo'lishi kerak" });
      const bad = ids.find(id => !/^\d{3,20}$/.test(id));
      if (bad) return res.status(400).json({ error: `Telegram ID faqat raqamlardan iborat bo'ladi: "${bad.slice(0, 30)}"` });
      // O'zini adminlikdan chiqarib qo'yib, panelga kira olmay qolmasin
      if (req.adminUser?.id && !String(req.adminUser.id).startsWith('mock') && !ids.includes(String(req.adminUser.id))) {
        return res.status(400).json({ error: "O'zingizning Telegram ID'ingizni admin ro'yxatidan olib tashlab bo'lmaydi" });
      }
      nextAdmins = ids;
    }
    if (shop && typeof shop.channel === 'string') {
      // https://t.me/kanal, @kanal yoki kanal — hammasi "kanal" ko'rinishiga keltiriladi
      SHOP_CHANNEL = shop.channel.trim().replace(/^https?:\/\/t\.me\//i, '').replace(/^@/, '').replace(/[^A-Za-z0-9_]/g, '').slice(0, 64);
      if (typeof shop.autoPost === 'boolean') SHOP_AUTOPOST = shop.autoPost;
      updates['settings/shop/channel'] = SHOP_CHANNEL;
      updates['settings/shop/autoPost'] = SHOP_AUTOPOST;
    }
    if (shop && typeof shop.intro === 'boolean') {
      SHOP_INTRO = shop.intro;
      updates['settings/shop/intro'] = SHOP_INTRO;
    }
    if (shop && shop.theme !== undefined) {
      const th = cleanTheme(shop.theme);
      if (!th) return res.status(400).json({ error: "Noto'g'ri dizayn" });
      SHOP_THEME = th;
      updates['settings/shop/theme'] = th;
    }
    if (shop && (Array.isArray(shop.categories) || shop.categories === null)) {
      const next = cleanCategories(shop.categories);
      // Mahsulot turgan kategoriyani o'chirib bo'lmaydi (mahsulotlar ko'rinmay qolmasin)
      const used = [...new Set((await getProducts()).map(p => p && p.cat).filter(Boolean))];
      const missing = used.filter(c => !(next || DEFAULT_CATEGORIES).includes(c));
      if (missing.length) return res.status(400).json({ error: `Bu kategoriyalarda mahsulot bor, avval mahsulotlarni boshqa kategoriyaga o'tkazing: ${missing.join(', ')}` });
      applyCategories(next);
      updates['settings/shop/categories'] = SHOP_CATEGORIES;
    }

    if (payment && typeof payment.clickUrl === 'string') {
      const cu = cleanClickUrl(payment.clickUrl);
      if (cu === null) return res.status(400).json({ error: "Click havolasi noto'g'ri: u https://...click.uz/ bilan boshlanishi kerak" });
      CLICK_URL = cu;
      updates['settings/payment/clickUrl'] = cu;
    }

    if (nextCard) {
      CARD_NUMBER = nextCard.number;
      CARD_OWNER = nextCard.owner;
      updates['settings/card'] = nextCard;
    }
    if (nextToken) {
      BOT_TOKEN = nextToken;
      updates['settings/bot'] = { token: BOT_TOKEN };
    }
    if (nextAdmins) {
      ADMIN_IDS = nextAdmins;
      updates['settings/admin'] = { telegramIds: nextAdmins.join(',') };
    }
    if (Object.keys(updates).length) await firebasePatch('', updates);
    
    if (nextToken) {
      initializeTelegramBot();
    }
    
    res.json({ success: true });
  } catch (e) {
    res.status(500).json({ error: "Sozlamalarni yangilashda xato: " + e.message });
  }
});


// Sanitization helper
function sanitizeInput(val) {
  if (typeof val !== 'string') return '';
  return val.replace(/</g, '&lt;').replace(/>/g, '&gt;').trim();
}

// Mahsulotni tekshirish va tozalash (panel ham, yordamchi admin ham shu funksiyadan o'tadi)
function buildProduct(body) {
  const { name, brand, price, discount, cat, desc, specs, images } = body;

  if (!name || typeof name !== 'string' || name.trim() === '') {
    return { error: "Mahsulot nomi kiritilishi shart!" };
  }
  if (!brand || typeof brand !== 'string' || brand.trim() === '') {
    return { error: "Brand nomi kiritilishi shart!" };
  }

  const parsedPrice = parseInt(price);
  if (isNaN(parsedPrice) || parsedPrice <= 0) {
    return { error: "Mahsulot narxi musbat son bo'lishi shart!" };
  }

  const parsedDiscount = parseInt(discount) || 0;
  if (parsedDiscount < 0 || parsedDiscount > 100) {
    return { error: "Chegirma 0 va 100 oralig'ida bo'lishi shart!" };
  }

  if (!cat || !CATEGORY_ENUM.includes(cat)) {
    return { error: "Noto'g'ri mahsulot kategoriyasi!" };
  }
  // Mahsulot turi (ixtiyoriy): kategoriyaga mos bo'lmasa saqlanmaydi
  const pType = body.type && PRODUCT_TYPES.typeOf(String(body.type));
  const type = pType && pType.cat === cat ? pType.key : null;

  // Ombordagi soni: bo'sh — cheklanmagan (hisob yuritilmaydi)
  let stock = null;
  if (body.stock !== undefined && body.stock !== null && String(body.stock).trim() !== '') {
    stock = parseInt(body.stock);
    if (isNaN(stock) || stock < 0) return { error: "Ombordagi soni 0 yoki musbat son bo'lishi shart!" };
  }
  // Chegirma tugash vaqti (ixtiyoriy) — ilovada ortga sanoq ko'rsatiladi
  let discountUntil = null;
  if (body.discountUntil) {
    const t = typeof body.discountUntil === 'number' ? body.discountUntil : Date.parse(body.discountUntil);
    if (!isNaN(t) && t > 0) discountUntil = t;
  }

  // Variantlar (rang/xotira): har birining o'z narxi va ombor soni
  let variants = null;
  if (Array.isArray(body.variants)) {
    variants = [];
    for (const v of body.variants.slice(0, 12)) {
      if (!v || !String(v.name || '').trim()) continue;
      const vp = parseInt(v.price);
      if (isNaN(vp) || vp <= 0) return { error: `"${String(v.name).slice(0, 40)}" varianti narxi noto'g'ri` };
      let vs = null;
      if (v.stock !== undefined && v.stock !== null && String(v.stock).trim() !== '') {
        vs = parseInt(v.stock);
        if (isNaN(vs) || vs < 0) return { error: `"${String(v.name).slice(0, 40)}" varianti soni noto'g'ri` };
      }
      variants.push({ id: String(v.id || ('v' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6))).slice(0, 40), name: sanitizeInput(String(v.name).slice(0, 60)), price: vp, stock: vs });
    }
    if (!variants.length) variants = null;
  }

  // Bo'sh satrlar ("") rasmlar ro'yxatiga kirmasin — aks holda kartochkada rasm o'rniga iconka chiqadi
  const cleanImages = Array.isArray(images) ? images.filter(img => typeof img === 'string' && img.trim()).slice(0, 5) : [];
  const mainImage = (body.image && typeof body.image === 'string' && body.image.trim()) ? body.image : (cleanImages[0] || null);

  return {
    product: {
      id: body.id ? Number(body.id) : (Date.now() + Math.floor(Math.random() * 1000)),
      name: sanitizeInput(name),
      brand: sanitizeInput(brand),
      price: parsedPrice,
      discount: parsedDiscount,
      cat: cat,
      type,
      desc: sanitizeInput(desc || 'Tavsif yo\'q.'),
      rating: Number(body.rating) || 5.0,
      reviews: Number(body.reviews) || 0,
      specs: Array.isArray(specs) ? specs.filter(pair => Array.isArray(pair)).map(pair => [sanitizeInput(pair[0]), sanitizeInput(pair[1])]) : [],
      emoji: body.emoji ? sanitizeInput(body.emoji) : null,
      stock,
      variants,
      discountUntil: parsedDiscount > 0 ? discountUntil : null,
      // Vaqtinchalik chegirmada asl narx — muddat tugaganda narx shunga qaytadi
      regularPrice: parsedDiscount > 0 && Number(body.regularPrice) > parsedPrice ? Math.round(Number(body.regularPrice)) : null,
      sold: Number(body.sold) || 0,
      image: mainImage,
      images: cleanImages.length ? cleanImages : (mainImage ? [mainImage] : [])
    }
  };
}

function validateAndSanitizeProduct(req, res, next) {
  const { product, error } = buildProduct(req.body);
  if (error) return res.status(400).json({ error });
  req.sanitizedProduct = product;
  next();
}

// Yangi mahsulot (admin panel yoki yordamchi orqali): 3D model navbati + kanalga avtomatik e'lon
function onProductCreated(pid) {
  model3d.watch(pid);   // admin o'zi qo'shgan — 3D natijasi haqida xabar beriladi
  setTimeout(() => { try { model3d.sweep(); } catch (_) {} }, 5000);
  setTimeout(() => autoPostNewProduct(pid).catch(e => console.warn('📢 Avto e\'lon xatosi:', e.message)), 45000);   // rasmlar qo'shilishiga ulgursin
}
async function addProduct(data) {
  const { product, error } = buildProduct(data);
  if (error) return { error };
  await mutateProducts(list => ({ list: [product, ...list.filter(p => p.id !== product.id)] }));
  onProductCreated(product.id);
  return { product };
}

async function updateProduct(id, data) {
  // Faqat "images" berilsa, asosiy rasm ham shu ro'yxatning birinchisi (eski asosiy rasm qolib ketmasin)
  if (data && Array.isArray(data.images) && data.image === undefined) data = { ...data, image: data.images.find(s => typeof s === 'string' && s.trim()) || null };
  let before = null;
  const result = await mutateProducts(list => {
    const idx = list.findIndex(p => String(p.id) === String(id));
    if (idx === -1) return { list, result: { error: "Mahsulot topilmadi" } };
    const { product, error } = buildProduct({ ...list[idx], ...data, id: list[idx].id });
    if (error) return { list, result: { error } };
    before = { ...list[idx] };
    list[idx] = { ...list[idx], ...product };
    return { list, result: { product: list[idx] } };
  });
  if (result?.product && before) {
    // Narx tushsa — sevimlilariga qo'shganlarga xabar
    botFeatures.onProductUpdated(before, result.product).catch(e => console.warn('Narx xabari xatosi:', e.message));
    // Omborga qayta kelsa — kutayotganlarga xabar
    if (!hasStock(before) && hasStock(result.product)) notifyWaitlist(result.product).catch(e => console.warn('Kutish ro\'yxati xatosi:', e.message));
    // Rasmlar o'zgarsa (masalan, 4 tomondan rasmlar qo'shildi) — 3D model darhol qayta yasaladi
    if (JSON.stringify(before.images || before.image || null) !== JSON.stringify(result.product.images || result.product.image || null)) { model3d.watch(result.product.id); setTimeout(() => { try { model3d.sweep(); } catch (_) {} }, 5000); }
  }
  return result;
}

// ===== O'CHIRILGAN MAHSULOTLAR SAVATI =====
// Mahsulot o'chirilganda butunlay yo'qolmaydi: 30 kun "products_trash" da turadi va admin panelidan tiklanadi.
// Rasmlari ham shu muddat bazada qoladi (savatdagi mahsulot ishlatayotgan rasm o'chirilmaydi).
const TRASH_DAYS = 30;
const trashKey = id => String(id).replace(/[.#$\[\]\/?%\\\x00-\x1f]/g, '_').slice(0, 120) || '_';
let trashCache = null;
async function getTrash() {
  if (trashCache) return trashCache;
  const d = await firebaseGet('products_trash');
  trashCache = d && typeof d === 'object' ? d : {};
  return trashCache;
}
// Xotiradagi (to'liq rasmli) mahsulotni bazadagi havola ko'rinishiga keltirish — rasmlar allaqachon saqlangan
function refifyProduct(p) {
  const toRef = s => {
    if (typeof s !== 'string' || !s.startsWith('data:image/')) return s;
    const h = imgHash(s);
    return imgPersisted.has(h) ? IMG_REF + h : s;
  };
  return { ...p, image: toRef(p.image), ...(Array.isArray(p.images) ? { images: p.images.map(toRef) } : {}) };
}
const trashRefs = trash => refsOf(Object.values(trash || {}).map(e => e && e.product).filter(Boolean));

async function deleteProduct(id, by) {
  return mutateProducts(async list => {
    const victim = list.find(p => String(p.id) === String(id));
    if (victim) {
      const entry = { product: refifyProduct(victim), deletedAt: Date.now(), by: by ? String(by).slice(0, 64) : null };
      await firebasePut(`products_trash/${trashKey(victim.id)}`, entry);   // avval savatga, keyin ro'yxatdan o'chadi
      (await getTrash())[trashKey(victim.id)] = entry;
    }
    return { list: list.filter(p => String(p.id) !== String(id)), result: { success: true, trashed: !!victim } };
  });
}
async function restoreProduct(key) {
  key = trashKey(key);
  const trash = await getTrash();
  const entry = trash[key];
  if (!entry || !entry.product) return { error: "Savatda bunday mahsulot yo'q" };
  const result = await mutateProducts(async list => {
    const [p] = await hydrateProducts([entry.product]);
    if (list.some(x => String(x.id) === String(p.id))) return { list, result: { error: "Bu ID bilan mahsulot allaqachon bor" } };
    return { list: [p, ...list], result: { product: p } };
  });
  if (result && result.product) {
    await firebaseDelete(`products_trash/${key}`);
    delete trash[key];
  }
  return result;
}
async function purgeTrash(onlyKey) {
  const trash = await getTrash();
  const cutoff = Date.now() - TRASH_DAYS * 86400e3;
  const keys = onlyKey ? [trashKey(onlyKey)].filter(k => trash[k]) : Object.keys(trash).filter(k => !trash[k] || !(trash[k].deletedAt > cutoff));
  if (!keys.length) return 0;
  const dropped = keys.map(k => trash[k]);
  for (const k of keys) { await firebaseDelete(`products_trash/${k}`); delete trash[k]; }
  // Endi hech kim ishlatmaydigan rasmlar ham o'chiriladi
  const keep = new Set([...persistedRefs, ...trashRefs(trash)]);
  for (const h of trashRefs(Object.fromEntries(dropped.map((e, i) => [i, e])))) {
    if (keep.has(h)) continue;
    imgPersisted.delete(h); imgStore.delete(h);
    firebaseDelete(`productImages/${h}`).catch(logFail('Savat rasmi o\'chirilmadi'));
  }
  return keys.length;
}

// Mahsulot qo'shish
app.post('/api/admin/products', apiRateLimiter, verifyAdmin, validateAndSanitizeProduct, async (req, res) => {
  const newProduct = req.sanitizedProduct;
  try {
    const limit = IS_TENANT ? PLAN_LIMITS[SHOP_PLAN]?.products : Infinity;
    if (!hasFeature('variants')) delete newProduct.variants;
    // Tarif limiti yozish navbatining ichida tekshiriladi (kesh eskirgan bo'lsa ham, ketma-ket qo'shilsa ham aniq)
    const r = await mutateProducts(list => {
      const others = list.filter(p => p.id !== newProduct.id);
      if (Number.isFinite(limit) && others.length >= limit) return { list, result: { limited: true } };
      return { list: [newProduct, ...others] };
    });
    if (r && r.limited) {
      return res.status(403).json({ ...planDenied('unlimitedProducts'), error: `"${PLAN_INFO[SHOP_PLAN].name}" tarifida ${limit} tagacha mahsulot qo'shish mumkin. Ko'proq uchun "Ideal" tarifiga o'ting.` });
    }
    onProductCreated(newProduct.id);
    res.json({ success: true, product: publicProduct(newProduct, Date.now(), await getRealRatings()) });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// Mahsulotni yangilash — faqat yuborilgan maydonlar o'zgaradi (kategoriya, xususiyatlar va h.k. saqlanib qoladi)
app.put('/api/admin/products/:id', apiRateLimiter, verifyAdmin, async (req, res) => {
  try {
    const data = { ...(req.body || {}) };
    delete data.id;
    if (!hasFeature('variants')) delete data.variants;
    if (Array.isArray(data.images) || typeof data.image === 'string') {
      const raw = (await getProducts()).find(x => String(x.id) === String(req.params.id));
      if (Array.isArray(data.images)) data.images = resolveImgRefs(data.images, raw);
      if (typeof data.image === 'string') data.image = resolveImgRefs([data.image], raw)[0] || (data.images && data.images[0]) || null;
    }
    const result = await updateProduct(req.params.id, data);
    if (result.error) return res.status(result.error === "Mahsulot topilmadi" ? 404 : 400).json(result);
    res.json({ success: true, product: publicProduct(result.product, Date.now(), await getRealRatings()) });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

app.delete('/api/admin/products/:id', apiRateLimiter, verifyAdmin, async (req, res) => {
  try {
    const r = await deleteProduct(req.params.id, req.adminUser && req.adminUser.id);
    res.json({ success: true, trashed: !!(r && r.trashed), trashDays: TRASH_DAYS });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// O'chirilgan mahsulotlar savati (30 kun ichida tiklash mumkin)
app.get('/api/admin/products-trash', apiRateLimiter, verifyAdmin, async (req, res) => {
  try {
    await purgeTrash();
    const trash = await getTrash();
    const items = await Promise.all(Object.entries(trash).filter(([, e]) => e && e.product).map(async ([key, e]) => {
      // Kichik rasm (96 px) javobning o'zida — <img> admin sarlavhasini yubora olmaydi
      let thumb = null;
      try {
        const [p] = await hydrateProducts([{ image: e.product.image || (Array.isArray(e.product.images) && e.product.images[0]) || null }]);
        const m = /^data:image\/[a-z+.-]+;base64,(.+)$/i.exec(p.image || '');
        if (m) thumb = 'data:image/webp;base64,' + (await resizeImage(Buffer.from(m[1], 'base64'), 96)).toString('base64');
        else if (/^https:\/\//.test(p.image || '')) thumb = p.image;
      } catch (_) {}
      return { key, id: e.product.id, name: e.product.name || '', brand: e.product.brand || '', price: e.product.price || 0,
        cat: e.product.cat || '', deletedAt: e.deletedAt, expiresAt: e.deletedAt + TRASH_DAYS * 86400e3, thumb };
    }));
    items.sort((a, b) => b.deletedAt - a.deletedAt);
    res.json({ items, days: TRASH_DAYS });
  } catch (e) { logRes500(res, e); }
});
app.post('/api/admin/products-trash/:key/restore', apiRateLimiter, verifyAdmin, async (req, res) => {
  try {
    const r = await restoreProduct(req.params.key);
    if (r.error) return res.status(400).json(r);
    res.json({ success: true, product: publicProduct(r.product, Date.now(), await getRealRatings()) });
  } catch (e) { logRes500(res, e); }
});
app.delete('/api/admin/products-trash/:key', apiRateLimiter, verifyAdmin, async (req, res) => {
  try { res.json({ success: true, removed: await purgeTrash(req.params.key) }); } catch (e) { logRes500(res, e); }
});

// ===== ZAXIRADAN TIKLASH =====
// Bot har kuni yuboradigan "techstore-backup-*.json.gz" fayli admin paneldan yuklanadi.
// Faqat YO'Q yozuvlar qo'shiladi (mavjud buyurtma, mijoz, sharh va mahsulot o'zgarmaydi),
// sozlamalar (karta, bot tokeni, adminlar) umuman tegilmaydi. ?dry=1 — faqat nima qo'shilishini ko'rsatadi.
const objOf = v => (v && typeof v === 'object' && !Array.isArray(v)) ? v : {};
const listOf = v => Array.isArray(v) ? v.filter(Boolean) : Object.values(objOf(v)).filter(Boolean);
function parseBackupFile(buf) {
  if (!Buffer.isBuffer(buf) || !buf.length) throw Object.assign(new Error('Fayl bo\'sh'), { status: 400 });
  let raw = buf;
  try {
    if (buf[0] === 0x1f && buf[1] === 0x8b) raw = require('zlib').gunzipSync(buf, { maxOutputLength: 300 * 1048576 });
  } catch (_) { throw Object.assign(new Error('Faylni ochib bo\'lmadi (.json.gz buzilgan)'), { status: 400 }); }
  let d;
  try { d = JSON.parse(raw.toString('utf8')); } catch (_) { throw Object.assign(new Error('Bu zaxira fayli emas (JSON o\'qilmadi)'), { status: 400 }); }
  if (!d || typeof d !== 'object' || Array.isArray(d) || !['products', 'orders', 'users', 'reviews', 'assistantBackup'].some(k => k in d)) {
    throw Object.assign(new Error('Bu zaxira fayli emas: mahsulot, buyurtma yoki mijozlar topilmadi'), { status: 400 });
  }
  return d;
}
const safeKey = k => { try { assertDbPath(String(k)); return !String(k).includes('/'); } catch (_) { return false; } };
async function planRestore(d) {
  const [curOrders, curUsers, curProducts] = await Promise.all([
    firebaseGet('orders').then(objOf), firebaseGet('users').then(objOf), getProducts(true)]);
  const orders = Object.entries(objOf(d.orders)).filter(([k, v]) => v && typeof v === 'object' && safeKey(k) && !(k in curOrders));
  const users = Object.entries(objOf(d.users)).filter(([k, v]) => v && typeof v === 'object' && safeKey(k) && !(k in curUsers));
  const have = new Set(curProducts.map(p => String(p.id)));
  const products = listOf(d.products).filter(p => p && typeof p === 'object' && p.id != null && p.name && !have.has(String(p.id)));
  const reviews = [];
  for (const [pid, rs] of Object.entries(objOf(d.reviews))) {
    if (!safeKey(pid)) continue;
    const cur = objOf(await firebaseGet(`reviews/${pid}`));
    for (const [rid, r] of Object.entries(objOf(rs))) if (r && typeof r === 'object' && safeKey(rid) && !(rid in cur)) reviews.push([pid, rid, r]);
  }
  const found = { products: listOf(d.products).length, orders: Object.keys(objOf(d.orders)).length,
    users: Object.keys(objOf(d.users)).length, reviews: Object.values(objOf(d.reviews)).reduce((n, r) => n + Object.keys(objOf(r)).length, 0) };
  return { found, orders, users, products, reviews };
}
async function patchInChunks(base, entries) {
  for (let i = 0; i < entries.length; i += 200) await firebasePatch(base, Object.fromEntries(entries.slice(i, i + 200)));
}
async function applyRestore(d, plan) {
  // Mahsulot rasmlari zaxirada "productImages" tugunida — havolalar to'liq rasmga aylantiriladi
  const imgs = objOf(d.productImages);
  const fix = v => (isImgRef(v) ? (typeof imgs[v.slice(IMG_REF.length)] === 'string' && imgs[v.slice(IMG_REF.length)].startsWith('data:image/') ? imgs[v.slice(IMG_REF.length)] : '') : v);
  const prods = plan.products.map(p => ({ ...p, image: fix(p.image), ...(Array.isArray(p.images) ? { images: p.images.map(fix).filter(Boolean) } : {}) }));
  let addedProducts = 0;
  if (prods.length) {
    addedProducts = await mutateProducts(list => {
      const have = new Set(list.map(p => String(p.id)));
      const add = prods.filter(p => !have.has(String(p.id)));
      return { list: list.concat(add), result: add.length };
    });
  }
  await patchInChunks('users', plan.users);
  await patchInChunks('orders', plan.orders);
  const byPid = new Map();
  for (const [pid, rid, r] of plan.reviews) { if (!byPid.has(pid)) byPid.set(pid, []); byPid.get(pid).push([rid, r]); }
  for (const [pid, rs] of byPid) await patchInChunks(`reviews/${pid}`, rs);
  if (plan.reviews.length) invalidateRatings();
  const asst = d.assistantBackup ? await assistant.restoreBackup(d.assistantBackup).catch(e => { console.warn('Yordamchi zaxirasi tiklanmadi:', e.message); return { restored: 0 }; }) : { restored: 0 };
  return { products: addedProducts, orders: plan.orders.length, users: plan.users.length, reviews: plan.reviews.length, ...(d.assistantBackup ? { assistant: asst.restored } : {}) };
}
let restoreBusy = false;
app.post('/api/admin/backup/restore', apiRateLimiter, verifyAdmin, express.raw({ type: () => true, limit: '60mb' }), async (req, res) => {
  if (restoreBusy) return res.status(409).json({ error: 'Tiklash allaqachon ketmoqda, biroz kuting' });
  restoreBusy = true;
  try {
    const d = parseBackupFile(req.body);
    const plan = await planRestore(d);
    const add = { products: plan.products.length, orders: plan.orders.length, users: plan.users.length, reviews: plan.reviews.length, ...(d.assistantBackup ? { assistant: 1 } : {}) };
    if (req.query.dry === '1') return res.json({ dry: true, found: plan.found, add });
    if (!Object.values(add).some(Boolean)) return res.json({ success: true, added: add, note: 'Hammasi allaqachon bor — hech narsa qo\'shilmadi' });
    // Tiklashdan oldin hozirgi holat adminlarga zaxira qilib yuboriladi (xato bo'lsa ham qaytish yo'li qolsin)
    await botFeatures.sendBackup(ADMIN_IDS).catch(e => console.warn('Tiklash oldidan zaxira yuborilmadi:', e.message));
    const added = await applyRestore(d, plan);
    console.log(`💾 Zaxiradan tiklandi (${(req.adminUser && req.adminUser.id) || 'admin'}):`, JSON.stringify(added));
    res.json({ success: true, added });
  } catch (e) {
    if (e.status) return res.status(e.status).json({ error: e.message });
    logRes500(res, e);
  } finally { restoreBusy = false; }
});

// Foydalanuvchini ro'yxatdan o'tkazish/yangilash (WebApp ochilganda)
app.post('/api/users/register', apiRateLimiter, async (req, res) => {
  const initData = req.headers['x-telegram-init-data'];
  if (!initData) return res.status(400).json({ error: "Init data missing" });
  
  const isLocal = isLocalReq(req);
  
  let isValid = verifyTelegramAuth(initData);
  
  // Agarda local bo'lsa va bot token hali sozlanmagan bo'lsa (initData bor, lekin token yo'q)
  if (!isValid && isLocal && !BOT_TOKEN) {
    isValid = true;
  }
  
  if (!isValid) {
    return res.status(401).json({ error: "Verifikatsiya muvaffaqiyatsiz tugadi" });
  }
  
  let tgUser = null;
  try {
    const urlParams = new URLSearchParams(initData);
    tgUser = JSON.parse(urlParams.get('user') || '{}');
  } catch(e) {
    return res.status(400).json({ error: "Noto'g'ri user formati" });
  }
  
  if (!tgUser || !tgUser.id) return res.status(400).json({ error: "User info missing" });
  
  try {
    const userPath = `users/${tgUser.id}`;
    const existing = await firebaseGet(userPath);
    
    const userData = {
      id: tgUser.id,
      first_name: tgUser.first_name || '',
      last_name: tgUser.last_name || '',
      username: tgUser.username || '',
      photo_url: tgUser.photo_url || '',
      joinedAt: existing?.joinedAt || Date.now(),
      lastSeen: Date.now(),
      sources: { ...(existing?.sources || {}), app: true }
    };
    
    await firebasePatch(userPath, userData);
    res.json({ success: true, user: userData });
  } catch (e) {
    logRes500(res, e);
  }
});

// Foydalanuvchilar (Mijozlar) ro'yxatini olish
app.get('/api/admin/users', apiRateLimiter, verifyAdmin, async (req, res) => {
  try {
    const usersData = await firebaseGet('users') || {};
    const ordersData = await firebaseGet('orders') || {};
    
    let userList = Object.values(usersData);
    
    // Fallback: Agar users bo'limi bo'sh bo'lsa, buyurtmalardan foydalanuvchilarni yig'ish (backward compatibility)
    if (userList.length === 0) {
      const fallbackMap = new Map();
      Object.values(ordersData).forEach(o => {
        if (o.userId) {
          const uidStr = String(o.userId);
          fallbackMap.set(uidStr, {
            id: o.userId,
            first_name: o.userName || 'Foydalanuvchi',
            last_name: '',
            username: o.userUsername || '',
            photo_url: o.userPhotoUrl || '',
            joinedAt: o.createdAt || Date.now()
          });
        }
      });
      userList = Array.from(fallbackMap.values());
    }
    
    // Har bir foydalanuvchining buyurtmalar soni va oxirgi telefon raqamini hisoblab chiqish
    const userOrderCounts = {};
    const userPhones = {};
    
    Object.values(ordersData).forEach(o => {
      if (o.userId) {
        const uidStr = String(o.userId);
        userOrderCounts[uidStr] = (userOrderCounts[uidStr] || 0) + 1;
        if (o.phone) {
          userPhones[uidStr] = o.phone;
        }
      }
    });
    
    const result = userList.map(u => {
      const uidStr = String(u.id);
      return {
        id: u.id,
        first_name: u.first_name || 'Foydalanuvchi',
        last_name: u.last_name || '',
        username: u.username || '',
        photo_url: u.photo_url || '',
        phone: userPhones[uidStr] || '',
        orderCount: userOrderCounts[uidStr] || 0,
        joinedAt: u.joinedAt || Date.now(),
        lastSeen: u.lastSeen || Date.now()
      };
    });
    
    res.json(result);
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// ===== YORDAMCHI ADMIN (Telegram akkaunt + AI) =====
// ===== FOYDALANUVCHILARNI HISOBGA OLISH =====
// Telegram bot obunachilari sonini API orqali bermaydi — shuning uchun botga /start bosgan,
// Mini App'ni ochgan va yordamchiga yozgan har bir foydalanuvchini o'zimiz yozib boramiz.
const recentlyTracked = new Map(); // userId -> oxirgi yozilgan vaqt (bazaga ortiqcha yozmaslik uchun)

async function trackUser(from, source) {
  if (!from || !from.id || from.is_bot) return;
  const id = String(from.id);
  const key = id + ':' + source;
  if (Date.now() - (recentlyTracked.get(key) || 0) < 10 * 60 * 1000) return;
  recentlyTracked.set(key, Date.now());
  if (recentlyTracked.size > 5000) recentlyTracked.clear();
  try {
    const existing = await firebaseGet(`users/${id}`);
    await firebasePatch(`users/${id}`, {
      id: from.id,
      first_name: from.first_name || existing?.first_name || '',
      last_name: from.last_name || existing?.last_name || '',
      username: from.username || existing?.username || '',
      joinedAt: existing?.joinedAt || Date.now(),
      lastSeen: Date.now(),
      sources: { ...(existing?.sources || {}), [source]: true }
    });
  } catch (e) {
    console.warn('trackUser xato:', e.message);
  }
}

async function getStoreStats() {
  const [orders, users, prods] = await Promise.all([
    firebaseGet('orders').then(o => o || {}),
    firebaseGet('users').then(u => u || {}),
    getProducts()
  ]);
  const list = Object.values(orders);
  const startOfDay = new Date(); startOfDay.setHours(0, 0, 0, 0);
  const confirmed = list.filter(o => ['confirmed', 'shipped', 'delivered', 'paid'].includes(o.status));
  const today = list.filter(o => (o.createdAt || 0) >= startOfDay.getTime());
  return {
    products: prods.length,
    orders_total: list.length,
    orders_pending: list.filter(o => o.status === 'pending').length,
    orders_confirmed: confirmed.length,
    orders_rejected: list.filter(o => o.status === 'rejected').length,
    revenue_confirmed: confirmed.reduce((s, o) => s + (Number(o.total) || 0), 0),
    orders_today: today.length,
    revenue_today: today.filter(o => ['confirmed', 'shipped', 'delivered', 'paid'].includes(o.status)).reduce((s, o) => s + (Number(o.total) || 0), 0),
    ...userStats(users, orders),
    note: "users_total — botga /start bosgan, Mini App'ni ochgan yoki yordamchiga yozgan barcha noyob Telegram foydalanuvchilar (hisob yuritish boshlangandan beri). Telegram bot obunachilarining to'liq sonini API orqali bermaydi, shuning uchun hisob shu tizim ishga tushgan paytdan boshlanadi. users_with_orders — kamida bitta buyurtma berganlar."
  };
}

function userStats(users, orders) {
  const list = Object.values(users || {}).filter(u => u && u.id);
  const now = Date.now();
  const startOfDay = new Date(); startOfDay.setHours(0, 0, 0, 0);
  const buyers = new Set(Object.values(orders || {}).map(o => String(o.userId)).filter(Boolean));
  const src = (k) => list.filter(u => u.sources && u.sources[k]).length;
  const firstJoin = list.reduce((m, u) => Math.min(m, u.joinedAt || now), now);
  return {
    users_total: list.length,
    users_new_today: list.filter(u => (u.joinedAt || 0) >= startOfDay.getTime()).length,
    users_new_7d: list.filter(u => (u.joinedAt || 0) >= now - 7 * 86400000).length,
    users_active_24h: list.filter(u => (u.lastSeen || 0) >= now - 86400000).length,
    users_via_bot: src('bot'),
    users_via_mini_app: src('app'),
    users_via_assistant_chat: src('assistant'),
    users_with_orders: buyers.size,
    counting_since: list.length ? new Date(firstJoin).toISOString().slice(0, 10) : null
  };
}

async function listUsers({ query = '', limit = 20 } = {}) {
  const users = Object.values((await firebaseGet('users')) || {}).filter(u => u && u.id);
  const q = String(query).toLowerCase().replace('@', '').trim();
  const filtered = q ? users.filter(u => `${u.first_name} ${u.last_name} ${u.username} ${u.id}`.toLowerCase().includes(q)) : users;
  filtered.sort((a, b) => (b.lastSeen || 0) - (a.lastSeen || 0));
  return {
    total: filtered.length,
    users: filtered.slice(0, Math.min(Math.max(parseInt(limit) || 20, 1), 100)).map(u => ({
      user_id: String(u.id),
      name: [u.first_name, u.last_name].filter(Boolean).join(' '),
      username: u.username ? '@' + u.username : '',
      joined: u.joinedAt ? new Date(u.joinedAt).toISOString().slice(0, 16).replace('T', ' ') : null,
      last_seen: u.lastSeen ? new Date(u.lastSeen).toISOString().slice(0, 16).replace('T', ' ') : null,
      via: Object.keys(u.sources || {}).join(', ')
    }))
  };
}

let botUsername = '';

const assistant = createAssistant({
  loadConfig: () => firebaseGet('settings/assistant'),
  saveConfig: (cfg) => firebasePut('settings/assistant', cfg),
  getPlatformOwners: () => platformOwners(),
  getShopInfo: () => ({ botUsername, adminIds: ADMIN_IDS, adminContact: '@Jahongir_1220', appUrl: APP_URL,
    platform: platform ? { prices: platform.getPrices(), trialDays: require('./plans').TRIAL_DAYS } : null }),
  getStorageInfo,
  dataDir: VOLUME_DIR ? path.join(VOLUME_DIR, '.data') : null,
  // Bank botlarini karta kuzatuvi (paywatch) kuzatayotgan bo'lsa, yordamchi ularni qayta tekshirmaydi
  onPaymentText: (text, source, key) => (hasFeature('autoPayment') && !(String(source).startsWith('@') && paywatch.isConnected())
    ? matchPaymentText(text, source, key) : Promise.resolve([])),
  onSearchMiss: (q, source) => { recordSearchMiss(q, source).catch(() => {}); },
  onCustomerQuestion: (text) => logCustomerQuestion(text),
  getStickerSet: async () => {
    const c = await loadStickerIds();
    return c && c.name ? { name: c.name, emojis: Object.fromEntries(STORE_STICKERS.map(st => [st.key, st.emoji[0]])) } : null;
  },
  getPaymentChannel: () => PAYMENT_CHANNEL.id ? chanKey(PAYMENT_CHANNEL.id) : '',
  notifyAdminsViaBot: async (text) => {
    if (!botInstance) return;
    await Promise.all(ADMIN_IDS.map(id => botInstance.sendMessage(id, text).catch(() => {})));
  },
  store: {
    listProducts: async () => { const r = await getRealRatings(); return (await getProducts()).map(p => withRealRating(p, r)); },
    getProduct: async (id) => { const p = (await getProducts()).find(x => String(x.id) === String(id)); return p ? withRealRating(p, await getRealRatings()) : null; },
    addProduct,
    updateProduct,
    deleteProduct,
    listOrders: () => firebaseGet('orders'),
    setOrderStatus,
    getStats: getStoreStats,
    listUsers,
    trackUser,
    getOrder: (id) => firebaseGet(`orders/${id}`),
    shipOrder: (id, opts) => shipOrder(id, opts),
    listReviews: () => botFeatures.listAllReviews(),
    // Yordamchi suhbatda olgan fikr: faqat xaridorning o'z, yetkazilgan va hali baholanmagan buyurtmasi
    addOrderReview: async (orderId, user, rating, text) => {
      const order = await firebaseGet(`orders/${orderId}`);
      if (!order || String(order.userId) !== String(user.id)) return { error: 'Buyurtma topilmadi' };
      if (order.review) return { error: 'Bu buyurtmaga fikr allaqachon qoldirilgan' };
      if (!['shipped', 'delivered'].includes(order.status)) return { error: 'Buyurtma hali yetkazilmagan' };
      if (order.status === 'shipped') await botFeatures.markDelivered(order, orderId);
      await botFeatures.addReview({ order, orderId, userId: user.id, name: plainText(user.name) || plainText(order.userName) || 'Xaridor', rating, text });
      return { ok: true };
    },
    deleteReview: (pid, rid) => botFeatures.deleteReview(pid, rid),
    broadcast: (opts) => botFeatures.broadcastText(opts),
    remindPending: (hours) => remindPendingPayments(hours),
    postToChannel: (pid, text) => postProductToChannel(pid, text),
    cancelOrder: (id, uid, reason) => cancelOrderByCustomer(id, uid, reason),
    weeklyInsights: (days) => weeklyInsights(days),
    createOrder: async (opts) => { const r = await createOrder(opts); return r.error ? r : { ...r, card: { number: CARD_NUMBER, owner: CARD_OWNER } }; },
    addToWaitlist: (pid, uid, via) => addToWaitlist(pid, uid, via),
    saveChatMemory: (uid, data) => firebasePut(`chatMemory/${uid}`, data),
    loadChatMemory: (uid) => firebaseGet(`chatMemory/${uid}`),
    countNewUsers: async (from, to) => Object.values((await firebaseGet('users')) || {}).filter(u => u && (u.joinedAt || 0) >= from && (u.joinedAt || 0) <= to).length,
  }
});

// ===== HAFTALIK TAHLIL (yordamchi admin) =====
// Mijozlar yozgan savollar (faqat matn, 30 kun saqlanadi) — tahlilda eng ko'p beriladigan savollar uchun
const questionBuf = [];
function logCustomerQuestion(text) {
  const t = String(text || '').replace(/\s+/g, ' ').trim().slice(0, 220);
  if (t.length < 4 || /^\/\w+/.test(t)) return;
  questionBuf.push({ at: Date.now(), t });
  if (questionBuf.length > 500) questionBuf.splice(0, questionBuf.length - 500);
}
async function flushQuestions() {
  if (!questionBuf.length) return;
  const batch = questionBuf.splice(0);
  const patch = {};
  for (const q of batch) patch[`${q.at}_${Math.random().toString(36).slice(2, 7)}`] = q;
  await firebasePatch('customerQuestions', patch).catch(() => {});
}
setInterval(() => flushQuestions().catch(() => {}), 120000);

async function weeklyInsights(days = 7) {
  await flushQuestions();
  const now = Date.now(), from = now - days * 86400e3, prevFrom = from - days * 86400e3;
  const orders = Object.values((await firebaseGet('orders')) || {}).filter(Boolean);
  const paidSt = ['confirmed', 'paid', 'shipped', 'delivered'];
  const sumOf = arr => arr.reduce((t, o) => t + (Number(o.total) || 0), 0);
  const cur = orders.filter(o => (o.createdAt || 0) >= from), prev = orders.filter(o => (o.createdAt || 0) >= prevFrom && (o.createdAt || 0) < from);
  const curPaid = cur.filter(o => paidSt.includes(o.status)), prevPaid = prev.filter(o => paidSt.includes(o.status));
  // Topilmagan qidiruvlar (shu davrda ham so'ralganlar)
  await flushSearchMisses().catch(() => {});
  const misses = Object.values((await firebaseGet('searchMisses')) || {}).filter(m => m && (m.lastAt || 0) >= from)
    .sort((a, b) => (b.count || 0) - (a.count || 0)).slice(0, 8).map(m => ({ query: m.q, times: m.count }));
  // Ko'rilgan, lekin sotilmagan / eng ko'p sotilganlar
  const f = await computeFunnel(days);
  const notSelling = f.rows.filter(r => r.views >= 5 && r.sold === 0).sort((a, b) => b.views - a.views).slice(0, 5).map(r => ({ product: r.name, views: r.views, carts: r.carts }));
  const soldMap = {};
  for (const o of curPaid) {
    const items = Array.isArray(o.items) && o.items.length ? o.items : String(o.products || '').split(',').map(n => ({ name: n.trim(), qty: 1 })).filter(i => i.name);
    for (const it of items) { const k = plainText(it.name || ''); if (k) soldMap[k] = (soldMap[k] || 0) + Math.max(1, Number(it.qty) || 1); }
  }
  const best = Object.entries(soldMap).sort((a, b) => b[1] - a[1]).slice(0, 5).map(([product, sold]) => ({ product, sold }));
  // Ko'p beriladigan savollar (AI guruhlaydi — faqat haqiqiy xabarlardan)
  const qs = Object.values((await firebaseGet('customerQuestions')) || {}).filter(q => q && q.at >= from).map(q => q.t);
  let topQuestions = null;
  if (qs.length >= 5 && assistant.geminiGenerate) {
    try {
      const r = await assistant.geminiGenerate([{ text:
        `Quyida do'kon mijozlarining ${days} kunlik xabarlari (har qatorda bittasi). Eng ko'p takrorlanadigan 5-7 ta savol/mavzuni aniqla. ` +
        `Har biri uchun: qisqa mavzu (o'zbekcha) — taxminan nechta xabarda uchragani. Faqat xabarlarda bor narsani yoz, salomlashish va bema'ni xabarlarni hisobga olma. ` +
        `Format: har qatorda "• mavzu — N ta". Boshqa hech narsa yozma.\n\n` + qs.slice(-400).join('\n') }]);
      if (r && !r.error && r.text) topQuestions = String(r.text).trim().slice(0, 1200);
    } catch (_) {}
  }
  return {
    period_days: days,
    sales: { orders: cur.length, paid_orders: curPaid.length, revenue: sumOf(curPaid), prev_orders: prev.length, prev_paid_orders: prevPaid.length, prev_revenue: sumOf(prevPaid),
      cancelled: cur.filter(o => o.status === 'cancelled').length },
    missing_products_customers_asked: misses,
    viewed_but_not_sold: notSelling,
    best_sellers: best,
    customer_questions_count: qs.length,
    top_questions: topQuestions,
    tracking_since: f.since,
    note: "Raqamlar haqiqiy ma'lumotdan. Ko'rishlar statistikasi kuzatuv boshlangan kundan (tracking_since) hisoblanadi.",
  };
}
function weeklyInsightsText(d) {
  const pct = (a, b) => b ? ` (${a >= b ? '+' : ''}${Math.round((a - b) / b * 100)}%)` : '';
  const L = [`📈 <b>Haftalik tahlil</b> — oxirgi ${d.period_days} kun`, ''];
  L.push(`🛒 Buyurtmalar: <b>${d.sales.orders}</b>${pct(d.sales.orders, d.sales.prev_orders)} · to'langan: <b>${d.sales.paid_orders}</b>`);
  L.push(`💰 Tushum: <b>${fmtSom(d.sales.revenue)}</b>${pct(d.sales.revenue, d.sales.prev_revenue)}`);
  if (d.sales.cancelled) L.push(`🚫 Mijoz bekor qilgan: ${d.sales.cancelled}`);
  if (d.best_sellers.length) L.push('', '🏆 <b>Eng ko\'p sotilgan:</b>', ...d.best_sellers.map(b => `• ${escHtml(b.product)} — ${b.sold} ta`));
  if (d.missing_products_customers_asked.length) L.push('', '🔎 <b>So\'rashdi, lekin do\'konda yo\'q:</b>', ...d.missing_products_customers_asked.map(m => `• ${escHtml(m.query)} — ${m.times} marta`));
  if (d.viewed_but_not_sold.length) L.push('', '👀 <b>Ko\'p ko\'rilgan, lekin sotilmagan:</b>', ...d.viewed_but_not_sold.map(r => `• ${escHtml(r.product)} — ${r.views} ko'rish, ${r.carts} savat`));
  if (d.top_questions) L.push('', `💬 <b>Mijozlar ko'p so'ragan (${d.customer_questions_count} xabardan):</b>`, escHtml(d.top_questions));
  L.push('', '<i>Batafsil: yordamchidan "haftalik tahlil" deb so\'rang.</i>');
  return L.join('\n');
}
// Har dushanba 10:00 (Toshkent) — adminlarga yuboriladi
async function maybeSendWeeklyInsights() {
  try {
    const t = new Date(Date.now() + 5 * 3600e3);
    if (t.getUTCDay() !== 1 || t.getUTCHours() < 10 || !botInstance || !ADMIN_IDS.length) return;
    const key = t.toISOString().slice(0, 10);
    const last = await firebaseGet('meta/weeklyInsightsAt');
    if (last === key) return;
    await firebasePut('meta/weeklyInsightsAt', key);
    const text = weeklyInsightsText(await weeklyInsights(7));
    for (const id of ADMIN_IDS) await botInstance.sendMessage(id, text, { parse_mode: 'HTML', disable_web_page_preview: true }).catch(() => {});
    // 30 kundan eski savollarni tozalash
    const all = (await firebaseGet('customerQuestions')) || {};
    const old = Object.entries(all).filter(([, q]) => !q || q.at < Date.now() - 30 * 86400e3).map(([k]) => k);
    if (old.length) await firebasePatch('customerQuestions', Object.fromEntries(old.map(k => [k, null]))).catch(() => {});
    console.log('📈 Haftalik tahlil yuborildi');
  } catch (e) { console.warn('Haftalik tahlil xatosi:', e.message); }
}
setInterval(maybeSendWeeklyInsights, 30 * 60e3);
app.get('/api/admin/weekly-insights', apiRateLimiter, verifyAdmin, async (req, res) => {
  try { const d = await weeklyInsights(Math.min(90, Math.max(1, parseInt(req.query.days) || 7))); res.json({ ...d, text: weeklyInsightsText(d) }); }
  catch (e) { res.status(500).json({ error: e.message }); }
});

// ===== DO'KON STIKERLARI =====
// stickers/*.png (512×512) bot orqali Telegram stiker to'plamiga aylantiriladi; egasi — birinchi admin.
// Bot xaridorga muhim paytlarda (salom, buyurtma qabul qilindi, yo'lda, yetkazildi) shu stikerlarni yuboradi.
const STORE_STICKERS = [
  { key: 'hello', file: '01-salom.png', emoji: ['👋'] },
  { key: 'hello_reply', file: '02-vaalaykum.png', emoji: ['🤗'] },
  { key: 'thanks', file: '03-rahmat.png', emoji: ['💜'] },
  { key: 'wait', file: '04-sabr.png', emoji: ['🙏'] },
  { key: 'checking', file: '05-tekshirilmoqda.png', emoji: ['🔎'] },
  { key: 'pay_wait', file: '06-tolov-kutilmoqda.png', emoji: ['⏳'] },
  { key: 'paid', file: '07-tolov-qabul.png', emoji: ['✅'] },
  { key: 'send_receipt', file: '08-chek.png', emoji: ['🧾'] },
  { key: 'send_address', file: '09-manzil.png', emoji: ['📍'] },
  { key: 'send_phone', file: '10-raqam.png', emoji: ['📞'] },
  { key: 'accepted', file: '11-buyurtma-qabul.png', emoji: ['📦'] },
  { key: 'shipping', file: '12-yolda.png', emoji: ['🚚'] },
  { key: 'congrats', file: '13-yetkazildi.png', emoji: ['🎉'] },
  { key: 'in_stock', file: '14-omborda-bor.png', emoji: ['👍'] },
  { key: 'out_of_stock', file: '15-tugagan.png', emoji: ['❌'] },
  { key: 'soon', file: '16-tez-orada.png', emoji: ['⌛'] },
  { key: 'sale', file: '17-chegirma.png', emoji: ['🔥'] },
  { key: 'new', file: '18-yangi.png', emoji: ['🆕'] },
  { key: 'five_min', file: '19-5daqiqa.png', emoji: ['⏱'] },
  { key: 'gift', file: '20-muborak.png', emoji: ['🎁'] },
  { key: 'question', file: '21-savol.png', emoji: ['❓'] },
  { key: 'bye', file: '22-salomat.png', emoji: ['🤝'] },
];
let stickerCache = null;   // { name, ids: { key: file_id } }
const stickerSetName = () => `techstore_by_${String(botUsername || '').toLowerCase()}`;
async function loadStickerIds() {
  if (stickerCache) return stickerCache;
  const saved = await firebaseGet('meta/stickers').catch(() => null);
  stickerCache = saved && saved.ids ? saved : { name: '', ids: {} };
  return stickerCache;
}
async function buildStickerSet() {
  if (!botInstance || !botUsername) return { error: 'Bot ishlamayapti' };
  const owner = Number(ADMIN_IDS[0]);
  if (!owner) return { error: 'ADMIN_IDS sozlanmagan' };
  const name = stickerSetName();
  let set = await botInstance._request('getStickerSet', { qs: { name } }).catch(() => null);
  const have = new Set(((set && set.stickers) || []).map(s => s.emoji));
  const ids = {};
  for (const st of STORE_STICKERS) {
    const p = path.join(__dirname, 'stickers', st.file);
    if (!fs.existsSync(p)) continue;
    const input = { emoji_list: st.emoji, keywords: [st.key, 'techstore'] };
    if (!set) {
      const up = await botInstance.uploadStickerFile(owner, fs.createReadStream(p), 'static', {}, { filename: st.file, contentType: 'image/png' });
      await botInstance._request('createNewStickerSet', { qs: { user_id: owner, name, title: 'TechStore', sticker_type: 'regular', stickers: JSON.stringify([{ ...input, sticker: up.file_id, format: 'static' }]) } });
      set = await botInstance._request('getStickerSet', { qs: { name } });
      have.add(st.emoji[0]);
      continue;
    }
    if (have.has(st.emoji[0])) continue;
    const up = await botInstance.uploadStickerFile(owner, fs.createReadStream(p), 'static', {}, { filename: st.file, contentType: 'image/png' });
    await botInstance._request('addStickerToSet', { qs: { user_id: owner, name, sticker: JSON.stringify({ ...input, sticker: up.file_id, format: 'static' }) } });
    have.add(st.emoji[0]);
  }
  set = await botInstance._request('getStickerSet', { qs: { name } });
  for (const st of STORE_STICKERS) { const s = set.stickers.find(x => x.emoji === st.emoji[0]); if (s) ids[st.key] = s.file_id; }
  stickerCache = { name, ids, builtAt: Date.now() };
  await firebasePut('meta/stickers', stickerCache);
  return { ok: true, count: set.stickers.length, link: `https://t.me/addstickers/${name}` };
}
async function sendStoreSticker(chatId, key) {
  try {
    if (!botInstance || !chatId) return;
    const c = await loadStickerIds();
    if (c.ids[key]) await botInstance.sendSticker(chatId, c.ids[key]);
  } catch (_) {}
}
app.post('/api/admin/stickers/build', apiRateLimiter, verifyAdmin, async (req, res) => {
  try {
    const r = await buildStickerSet();
    if (r.error) return res.status(400).json(r);
    res.json(r);
  } catch (e) { res.status(500).json({ error: e.message }); }
});
app.get('/api/admin/stickers', apiRateLimiter, verifyAdmin, async (req, res) => {
  const c = await loadStickerIds();
  res.json({ ready: Object.keys(c.ids).length > 0, count: Object.keys(c.ids).length, link: c.name ? `https://t.me/addstickers/${c.name}` : null });
});

// ===== KANALGA MAHSULOT POSTI =====
// Tuzilma kod bilan quriladi (faqat haqiqiy ma'lumot): sarlavha, qisqa matn, xususiyatlar, variantlar, narx, heshteglar
const CHANNEL_CAT_EMOJI = { 'Telefonlar': '📱', 'Kompyuterlar': '💻', 'PC qismlari': '🖥', 'Periferiya': '⌨️', 'Audio': '🎧', 'Aksessuarlar': '🔌', 'Kameralar': '📷', "O'yinlar": '🎮', 'Dronlar': '🚁', 'Smart TV': '📺', 'Mebel': '🪑' };
const CHANNEL_SPEC_EMOJI = [
  [/videokarta|grafik|gpu/, '🎮'], [/ekran|diagonal|displey|monitor|tashqi/, '🖥'], [/protsessor|chip|cpu|soket|yadro|chipset/, '⚙️'],
  [/ram|xotira|hajm|ssd|hdd|kesh/, '💾'], [/kamera|megapiksel|foto|obyektiv|optik|linza|matritsa|sensor/, '📸'],
  [/batareya|sig'im|akkumulyator|parvoz vaqti/, '🔋'], [/quvvat|watt|sertifikat|zaryad|tdp|blok pitaniya/, '⚡'],
  [/rang|podsvetka/, '🎨'], [/og'irlik|yuk|vazn/, '⚖️'], [/ulanish|bluetooth|wi-?fi|interfeys|port|ulagich|shina/, '🔗'],
  [/video|kadr/, '🎬'], [/audio|dinamik|drayver|ovoz|mikrofon|anc|shovqin/, '🔊'], [/\bos\b|platforma|smart|tizim/, '📲'],
  [/suv/, '💧'], [/kafolat|himoya/, '🛡'], [/chastota|tezlik|aylanish|hz/, '🚀'], [/kuler|ventilyator|radiator/, '❄️'],
  [/masofa/, '📡'], [/material|korpus|o'lcham|uzunl|baland|qalinlik|format/, '📐'],
];
const specEmoji = label => { const k = String(label || '').toLowerCase().replace(/[‘’`]/g, "'"); const r = CHANNEL_SPEC_EMOJI.find(([re]) => re.test(k)); return r ? r[1] : '▫️'; };
const hashTag = s => '#' + String(s || '').replace(/[^\p{L}\p{N}]+/gu, '');

function buildChannelCaption(p, hook) {
  const name = plainText(p.name);
  const lines = [];
  lines.push(`${p.discount > 0 ? '🔥 <b>CHEGIRMA</b>' : '🆕 <b>YANGI MAHSULOT</b>'}`, '');
  lines.push(`${CHANNEL_CAT_EMOJI[p.cat] || '✨'} <b>${escHtml(name)}</b>`);
  if (hook) lines.push(`<i>${escHtml(plainText(hook)).slice(0, 350)}</i>`);
  const specs = (Array.isArray(p.specs) ? p.specs : []).filter(x => Array.isArray(x) && x[0] && x[1]).slice(0, 7);
  if (specs.length) {
    lines.push('', '<b>📋 Xususiyatlari:</b>');
    lines.push('<blockquote>' + specs.map(([k, v]) => `${specEmoji(k)} ${escHtml(plainText(k))}: <b>${escHtml(plainText(v))}</b>`).join('\n') + '</blockquote>');
  }
  const variants = (Array.isArray(p.variants) ? p.variants : []).filter(v => v && v.name && Number(v.price) > 0).slice(0, 6);
  if (variants.length) {
    lines.push('<b>🎨 Variantlar:</b>');
    variants.forEach(v => lines.push(`• ${escHtml(plainText(v.name))} — <b>${fmtSom(v.price)}</b>`));
  }
  lines.push('');
  const old = p.discount > 0 ? Math.round(Number(p.regularPrice) > p.price ? Number(p.regularPrice) : p.price / (1 - p.discount / 100)) : 0;
  lines.push(`💰 Narxi: <b>${variants.length ? fmtSom(Math.min(...variants.map(v => Number(v.price)))) + ' dan' : fmtSom(p.price)}</b>${old && !variants.length ? `  <s>${fmtSom(old)}</s>  (−${p.discount}%)` : ''}`);
  if (p.discount > 0 && p.discountUntil && p.discountUntil > Date.now()) {
    const d = new Date(p.discountUntil + 5 * 3600e3);
    lines.push(`⏳ Chegirma ${d.getUTCDate()}.${String(d.getUTCMonth() + 1).padStart(2, '0')} gacha amal qiladi`);
  }
  const st = p.stock === null || p.stock === undefined || p.stock === '' ? null : Number(p.stock);
  if (st !== null && st > 0 && st <= 5) lines.push(`📦 Omborda atigi <b>${st} ta</b> qoldi`);
  lines.push("🚚 BTS orqali butun O'zbekiston bo'ylab yetkazib berish");
  lines.push('', '👇 Buyurtma berish uchun tugmani bosing');
  const tags = [p.cat ? hashTag(p.cat) : '', p.brand ? hashTag(p.brand) : '', hashTag(SHOP_NAME)].filter(t => t.length > 1);
  lines.push('', tags.join(' '));
  let cap = lines.join('\n');
  // Telegram rasm izohi chegarasi — 1024 belgi (teglardan tashqari matn bo'yicha)
  if (cap.replace(/<[^>]+>/g, '').length > 1000 && hook) return buildChannelCaption(p, '');
  return cap;
}

async function postProductToChannel(pid, text) {
  if (!botInstance) return { error: 'Bot ishlamayapti' };
  if (!SHOP_CHANNEL) return { error: "Kanal sozlanmagan: admin panel → Sozlamalar → Telegram kanal'ga kanal username'ini kiriting va botni kanalga admin qiling" };
  const p = (await getProducts()).find(x => String(x.id) === String(pid));
  if (!p) return { error: 'Mahsulot topilmadi' };
  const name = plainText(p.name);
  let caption = buildChannelCaption(p, text || '');
  if (caption.replace(/<[^>]+>/g, '').length > 1020) caption = buildChannelCaption({ ...p, specs: (p.specs || []).slice(0, 4), variants: (p.variants || []).slice(0, 3) }, '');
  const markup = { inline_keyboard: [
    [{ text: '🛍 Sotib olish', url: `https://t.me/${botUsername}?start=p_${p.id}` }],
    [{ text: "🏪 Barcha mahsulotlar", url: `https://t.me/${botUsername}?start=shop` }],
  ] };
  const src = (Array.isArray(p.images) && p.images[0]) || p.image;
  const chat = '@' + SHOP_CHANNEL;
  try {
    let msg;
    const buf = src ? await loadImageSource(src).catch(() => null) : null;
    msg = buf ? await botInstance.sendPhoto(chat, buf, { caption, parse_mode: 'HTML', reply_markup: markup }, { filename: 'mahsulot.jpg', contentType: 'image/jpeg' })
      : await botInstance.sendMessage(chat, caption, { parse_mode: 'HTML', reply_markup: markup, disable_web_page_preview: true });
    return { posted: true, product: name, link: `https://t.me/${SHOP_CHANNEL}/${msg.message_id}` };
  } catch (e) {
    return { error: `Kanalga yuborib bo'lmadi: ${e.message}. Bot kanalda admin ekanini tekshiring.` };
  }
}

// ===== YANGI MAHSULOT — KANALGA AVTOMATIK E'LON =====
// Matnni Gemini faqat mahsulotning haqiqiy ma'lumotlaridan yozadi (o'ylab topilgan xususiyat yo'q); kalit bo'lmasa — shablon.
async function channelCaption(p) {
  // Faqat 1–2 jumlali qisqa jozibali matn; xususiyat/narx ro'yxatini kod o'zi chiqaradi
  const specs = (Array.isArray(p.specs) ? p.specs : []).filter(x => Array.isArray(x) && x[0] && x[1]).slice(0, 6);
  const facts = [`Nomi: ${plainText(p.name)}`, p.brand ? `Brend: ${plainText(p.brand)}` : '', p.cat ? `Kategoriya: ${p.cat}` : '',
    p.desc && !/tavsif yo'q/i.test(p.desc) ? `Tavsif: ${plainText(p.desc).slice(0, 500)}` : '',
    specs.length ? 'Xususiyatlar: ' + specs.map(([a, b]) => `${plainText(a)} — ${plainText(b)}`).join('; ') : ''].filter(Boolean).join('\n');
  try {
    if (typeof assistant !== 'undefined' && assistant.geminiGenerate) {
      const r = await assistant.geminiGenerate([{ text:
        `Telegram do'kon kanalidagi mahsulot e'loni uchun 1–2 jumlali qisqa jozibali kirish matni yoz (o'zbek tilida, lotin alifbosida).\n${facts}\n\n` +
        `Qoidalar: FAQAT yuqoridagi ma'lumotlardan foydalan — xususiyat, narx, kafolat, sovg'a yoki aksiya o'ylab topma. ` +
        `Mahsulot nomini, narxni, yetkazib berishni va xususiyatlar ro'yxatini yozma (ular alohida chiqadi). Emoji ishlatma. 160 belgidan oshmasin. Faqat matnni qaytar.` }]);
      const t = r && !r.error && String(r.text || '').trim().replace(/^["'`]+|["'`]+$/g, '');
      if (t && t.length > 15) return t.slice(0, 220);
    }
  } catch (_) {}
  return p.desc && !/tavsif yo'q/i.test(p.desc) ? plainText(p.desc).slice(0, 200) : '';
}
async function autoPostNewProduct(pid, { manual = false } = {}) {
  if (!hasFeature('autopost')) return { skipped: 'tarif' };
  if (!manual && !SHOP_AUTOPOST) return { skipped: "o'chirilgan" };
  if (!SHOP_CHANNEL || !botInstance) return { error: 'Kanal sozlanmagan' };
  const p = (await getProducts()).find(x => String(x.id) === String(pid));
  if (!p) return { error: 'Mahsulot topilmadi' };
  if (!manual && p.channelPostedAt) return { skipped: 'allaqachon joylangan' };
  if (!manual && !hasStock(p)) return { skipped: 'omborda yo\'q' };
  const r = await postProductToChannel(p.id, await channelCaption(p));
  const tellAdmins = text => { for (const id of ADMIN_IDS) botInstance.sendMessage(id, text, { disable_web_page_preview: true }).catch(() => {}); };
  if (r.posted) {
    await setProductFields(p.id, { channelPostedAt: Date.now(), channelPostLink: r.link });
    if (!manual) tellAdmins(`📢 Yangi mahsulot kanalga joylandi: ${plainText(p.name)}\n${r.link}`);
    console.log(`📢 Kanalga e'lon: ${plainText(p.name)} → ${r.link}`);
  } else if (!manual) tellAdmins(`📢 "${plainText(p.name)}" kanalga avtomatik joylanmadi: ${r.error}`);
  return r;
}
// ===== AI BILAN TO'LDIRISH: rasm(lar) + matn (masalan kanal posti) → mahsulot maydonlari (Gemini, bepul) =====
app.post('/api/admin/products/ai-fill', apiRateLimiter, verifyAdmin, async (req, res) => {
  try {
    const text = String(req.body?.text || '').slice(0, 3000);
    const imgs = (Array.isArray(req.body?.images) ? req.body.images : []).filter(x => typeof x === 'string' && /^data:image\/(jpeg|png|webp);base64,/.test(x)).slice(0, 3);
    if (!text.trim() && !imgs.length) return res.status(400).json({ error: "Rasm yuklang yoki mahsulot haqida matn yozing" });
    const types = PRODUCT_TYPES.TYPES.map(t => `${t.key} (${t.cat}: ${t.specs.map(x => x[0]).join(', ')})`).join('\n');
    const parts = imgs.map(d => ({ inline_data: { mime_type: d.slice(5, d.indexOf(';')), data: d.slice(d.indexOf(',') + 1) } }));
    parts.push({ text:
      `Sen internet-do'kon uchun mahsulot kartochkasini to'ldirasan. Quyida mahsulot rasmi va/yoki sotuvchi yozgan matn (masalan Telegram kanal posti) bor.\n` +
      (text ? `MATN:\n"""${text}"""\n\n` : '') +
      `Qoidalar:\n- Faqat rasm va matnda BOR ma'lumotni yoz. Bilmagan xususiyatni o'ylab topma (bo'sh qoldir).\n` +
      `- Narx: matndagi so'mdagi narx butun son ("8.500.000" → 8500000, "8.5 mln" → 8500000). Narx yo'q yoki dollarda bo'lsa — null.\n` +
      `- Telefon raqamlar, "ta fikr", ko'rishlar soni kabi narsalarni e'tiborsiz qoldir.\n` +
      `- Ishlatilgan (b/u) belgilari bo'lsa (zaryad sikllari, "ishlatilgan", holati) — tavsifda aniq ayt.\n` +
      `- Tavsif: o'zbek tilida (lotin), 1-3 jumla, jozibali, faqat haqiqiy faktlar.\n` +
      `- Xususiyat nomlari tanlangan tur ro'yxatidagi nomlardan bo'lsin (iloji bo'lsa), qiymatlar qisqa: "RTX 3050 6GB", "16GB DDR5".\n` +
      `- category quyidagilardan biri: ${CATEGORY_ENUM.join(', ')}.\n- type quyidagi kalitlardan biri (yoki null):\n${types}\n\n` +
      `Faqat JSON qaytar: {"name": "to'liq model nomi", "brand": "", "price": son|null, "discount": 0, "category": "", "type": ""|null, ` +
      `"specs": [["nomi","qiymati"]], "desc": "", "stock": son|null, "used": true|false}` });
    const r = await assistant.geminiGenerate(parts, { json: true });
    if (!r || r.error) return res.status(503).json({ error: r && r.error === 'no_key' ? "Gemini kaliti ulanmagan: Yordamchi admin sozlamalarida Gemini API kalitini kiriting (bepul)" : "AI hozir band, birozdan keyin qayta urinib ko'ring" });
    let d; try { d = JSON.parse(String(r.text).replace(/^```(?:json)?|```$/gm, '').trim()); } catch (_) { return res.status(502).json({ error: "AI javobini tushunib bo'lmadi, qayta urinib ko'ring" }); }
    const cat = CATEGORY_ENUM.includes(d.category) ? d.category : null;
    const t = d.type && PRODUCT_TYPES.typeOf(String(d.type));
    const out = {
      name: String(d.name || '').slice(0, 120), brand: String(d.brand || '').slice(0, 60),
      price: Number.isFinite(Number(d.price)) && Number(d.price) > 1000 ? Math.round(Number(d.price)) : null,
      discount: Math.max(0, Math.min(90, parseInt(d.discount) || 0)),
      category: cat || (t ? t.cat : null), type: t && (!cat || t.cat === cat) ? t.key : null,
      specs: (Array.isArray(d.specs) ? d.specs : []).filter(x => Array.isArray(x) && x[0] && x[1]).slice(0, 10).map(x => [String(x[0]).slice(0, 40), String(x[1]).slice(0, 80)]),
      desc: String(d.desc || '').slice(0, 600), stock: Number.isInteger(d.stock) && d.stock >= 0 ? d.stock : null, used: !!d.used,
    };
    res.json(out);
  } catch (e) { res.status(500).json({ error: e.message }); }
});
app.post('/api/admin/products/:pid/post-channel', apiRateLimiter, verifyAdmin, async (req, res) => {
  try {
    const r = await autoPostNewProduct(req.params.pid, { manual: true });
    if (r.error) return res.status(400).json(r);
    res.json(r);
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// Vaqtinchalik chegirma muddati tugasa — narx asl holiga qaytadi
async function restoreExpiredDiscounts() {
  const now = Date.now();
  const list = await getProducts();
  const expired = list.filter(p => p && p.regularPrice && p.discountUntil && p.discountUntil <= now);
  for (const p of expired) {
    await updateProduct(p.id, { price: p.regularPrice, discount: 0, discountUntil: null, regularPrice: null }).catch(() => {});
    console.log(`⏰ Chegirma tugadi: ${plainText(p.name)} — narx ${fmtSom(p.regularPrice)} ga qaytdi`);
  }
}

// ===== "KELGANDA XABAR BERING" =====
async function addToWaitlist(pid, uid, via = 'miniapp') {
  await firebasePatch(`waitlist/${pid}`, { [String(uid)]: { via, at: Date.now() } });
}
function hasStock(p) {
  if (!p) return false;
  if (Array.isArray(p.variants) && p.variants.length) return p.variants.some(v => v.stock === null || v.stock === undefined || v.stock === '' || Number(v.stock) > 0);
  return p.stock === null || p.stock === undefined || p.stock === '' || Number(p.stock) > 0;
}
async function notifyWaitlist(product) {
  const list = (await firebaseGet(`waitlist/${product.id}`)) || {};
  const ids = Object.keys(list);
  if (!ids.length) return 0;
  await firebaseDelete(`waitlist/${product.id}`);
  const name = plainText(product.name);
  let sent = 0;
  for (const uid of ids) {
    const text = `🎉 Xushxabar! Siz kutgan ${name} yana sotuvda — ${fmtSom(product.price)}.\n\nOmborda soni cheklangan, xohlasangiz shu yerning o'zida buyurtma rasmiylashtirib beraman 😊`;
    const html = `🎉 <b>Xushxabar!</b> Siz kutgan <b>${escHtml(name)}</b> yana sotuvda — <b>${fmtSom(product.price)}</b>.\n\nSoni cheklangan, shoshiling 👇`;
    let ok = false;
    if (list[uid]?.via === 'assistant') ok = await assistant.sendToCustomer({ userId: uid, text }).catch(() => false);
    if (!ok && botInstance) {
      ok = await botInstance.sendMessage(uid, html, { parse_mode: 'HTML', reply_markup: { inline_keyboard: [[{ text: "🛍 Ko'rish", web_app: { url: `${APP_URL}?product=${product.id}` } }]] } }).then(() => true).catch(() => false);
    }
    if (ok) sent++;
    await new Promise(r => setTimeout(r, 80));
  }
  console.log(`🔔 ${name} omborga keldi — ${sent}/${ids.length} kishiga xabar berildi`);
  return sent;
}

// To'lovi kutilayotgan buyurtmalarga muloyim eslatma (bir buyurtmaga bir marta)
async function remindPendingPayments(hours = 1) {
  const orders = (await firebaseGet('orders')) || {};
  const now = Date.now();
  let sent = 0, failed = 0;
  const list = [];
  for (const [id, o] of Object.entries(orders)) {
    if (!o || o.status !== 'pending' || o.paymentReminderAt || !o.createdAt) continue;
    if (now - o.createdAt < hours * 3600e3 || now - o.createdAt > 3 * 86400e3) continue;
    const num = plainText(o.orderNum || '#' + id);
    const sum = fmtSom(o.total);
    const text = `Assalomu alaykum! 😊 ${num} buyurtmangiz bo'yicha to'lovni hali ko'rmadik.\n\n💳 Karta: ${CARD_NUMBER} (${CARD_OWNER})\n💰 Aynan ${sum} o'tkazing — shunda to'lov avtomatik tasdiqlanadi.\n\nTo'lagan bo'lsangiz yoki savolingiz bo'lsa, shu yerga yozing.`;
    const html = `⏳ <b>${escHtml(num)}</b> buyurtmangiz bo'yicha to'lovni hali ko'rmadik.\n\n💳 Karta: <code>${escHtml(CARD_NUMBER)}</code> (${escHtml(CARD_OWNER)})\n💰 Aynan <b>${sum}</b> o'tkazing — to'lov avtomatik tasdiqlanadi.\n\nSavolingiz bo'lsa, yozing 😊`;
    const via = await messageCustomer(o, { text, html }).catch(() => false);
    await new Promise(r => setTimeout(r, 1500));   // Telegram flood cheklovi: xabarlar orasida tanaffus
    await firebasePatch(`orders/${id}`, { paymentReminderAt: now });
    if (via) { sent++; list.push(num); } else failed++;
    if (sent + failed >= 30) break;
  }
  return { sent, failed, orders: list };
}

const botFeatures = createBotFeatures({
  hasFeature, shopName: SHOP_NAME, isArrived: (o) => isArrived(o),
  firebaseGet, firebasePatch, firebaseDelete, getProducts, updateProduct,
  escHtml, fmtSom,
  getBot: () => botInstance,
  getAdminIds: () => ADMIN_IDS,
  getAppUrl: () => APP_URL,
  getChannel: () => SHOP_CHANNEL,
  getAssistantContact: () => assistant.publicContact(),
  welcomeImagePath: IS_TENANT ? null : path.join(__dirname, 'welcome.jpg'),
  // .glb zaxira bo'laklari (o'nlab MB) kunlik JSON zaxiraga kirmaydi
  // Zaxira nusxa Telegram'ga ketadi — maxfiy kalitlar (bot tokeni, yordamchi sessiyasi, API kalitlar) unga kirmaydi
  getBackupData: async () => {
    const d = await firebaseGet('');
    if (d && typeof d === 'object') {
      delete d.models3d_data;
      if (d.settings) { delete d.settings.paywatch; delete d.settings.bts; }
      // Platformadagi do'konlarning ma'lumotlari ularning o'z zaxirasiga ketadi; tokenlar zaxiraga kirmaydi
      delete d.shops;
      if (d.platform && d.platform.shops) {
        d.platform = { ...d.platform, shops: Object.fromEntries(Object.entries(d.platform.shops).map(([k, v]) => [k, v && { ...v, tokenEnc: undefined, secret: undefined }])) };
      }
      if (d.settings && typeof d.settings === 'object') {
        d.settings = { ...d.settings };
        delete d.settings.bot; delete d.settings.assistant;
      }
      // Yordamchining maxfiy bo'lmagan sozlamalari, topshiriqlari va platforma mijozlari (kalit/sessiyasiz)
      try { d.assistantBackup = assistant.backupData(); } catch (_) {}
    }
    return d;
  },
});

for (const fn of ['addReview', 'deleteReview']) {
  const orig = botFeatures[fn];
  botFeatures[fn] = async (...args) => { try { return await orig(...args); } finally { invalidateRatings(); } };
}

// Mini App foydalanuvchisini initData orqali aniqlash (imzo tekshiriladi)
function userFromInitData(req) {
  const initData = req.headers['x-telegram-init-data'];
  if (!initData) return null;
  const isLocal = isLocalReq(req);
  if (!verifyTelegramAuth(initData) && !(isLocal && !BOT_TOKEN)) return null;
  try {
    const u = JSON.parse(new URLSearchParams(initData).get('user') || '{}');
    return u && u.id ? u : null;
  } catch (_) { return null; }
}

// Savat va sevimlilar (eslatmalar uchun)
app.post('/api/me/sync', apiRateLimiter, async (req, res) => {
  const user = userFromInitData(req);
  if (!user) return res.status(401).json({ error: 'auth' });
  try {
    await botFeatures.syncUserData(user.id, { cart: req.body?.cart, favorites: req.body?.favorites });
    res.json({ ok: true });
  } catch (e) {
    logRes500(res, e);
  }
});

// ===== XARIDOR BUYURTMALARI (Mini App) =====
function proofToken(orderId) {
  return crypto.createHash('sha256').update(`proof:${orderId}:${BOT_TOKEN || process.env.SESSION_SECRET || 'ts'}`).digest('hex').slice(0, 24);
}
function proofUrl(orderId, order) {
  const f = order?.fulfillment || {};
  return (f.shipProofFileId || f.shipProofImg) ? `/api/orders/${encodeURIComponent(orderId)}/ship-proof?t=${proofToken(orderId)}` : null;
}
const plainText = (v) => String(v ?? '').replace(/&lt;/g, '<').replace(/&gt;/g, '>');

app.get('/api/me/orders', apiRateLimiter, async (req, res) => {
  const user = userFromInitData(req);
  if (!user) return res.status(401).json({ error: 'auth' });
  try {
    const all = (await firebaseGet('orders')) || {};
    const list = Object.entries(all)
      .filter(([, o]) => o && String(o.userId) === String(user.id))
      .map(([id, o]) => ({
        id, orderNum: plainText(o.orderNum || '#' + id), products: plainText(o.products || ''), items: o.items || null,
        total: o.total || 0, status: o.status || 'pending', addr: plainText(o.addr || ''), phone: plainText(o.phone || ''),
        createdAt: o.createdAt || 0, confirmedAt: o.confirmedAt || 0,
        shippedAt: o.fulfillment?.shippedAt || 0, deliveredAt: o.fulfillment?.deliveredAt || 0,
        shipNote: plainText(o.fulfillment?.shipNote || ''), shipProof: proofUrl(id, o), review: o.review || null,
        bts: publicBts(o),
      }))
      .sort((a, b) => b.createdAt - a.createdAt);
    res.json(list);
  } catch (e) {
    logRes500(res, e);
  }
});

// To'lov sahifasidagi "To'lovni tekshirish": bank botlari xabarlarini hozir qayta o'qib, buyurtma holatini qaytaradi
app.post('/api/me/orders/:id/check-payment', apiRateLimiter, async (req, res) => {
  const user = userFromInitData(req);
  const bodyAnon = String(req.body?.userId || '');
  try {
    let o = await firebaseGet(`orders/${req.params.id}`);
    // Telegram tashqarisida (anon) — faqat o'sha anon ID bilan
    const owner = user ? String(user.id) : (/^anon[\w-]{0,40}$/.test(bodyAnon) ? bodyAnon : '');
    if (!o || !owner || String(o.userId) !== owner) return res.status(404).json({ error: 'Buyurtma topilmadi' });
    if (o.status === 'pending') {
      await paywatch.checkNow().catch(e => console.warn('Tekshirishda xato:', e.message));
      o = await firebaseGet(`orders/${req.params.id}`);
    }
    const paid = ['confirmed', 'paid', 'shipped', 'delivered'].includes(o.status);
    res.json({ status: o.status, paid, orderNum: o.orderNum, total: o.total, watching: paywatch.isConnected() || !!PAYMENT_CHANNEL.id });
  } catch (e) { logRes500(res, e); }
});

// To'lanmagan buyurtma muddati o'tgach bekor bo'ladi: Mini App'da 5 daqiqa (PAY_WINDOW_MS), yordamchi orqali berilganida 24 soat.
// Kech kelgan to'lov haqida admin baribir xabar oladi (reportUnmatchedPayment).
async function expireOrderIfUnpaid(id) {
  const now = Date.now();
  // Shu payt to'lov tasdiqlanayotgan bo'lishi mumkin — qulf ichida qayta tekshiramiz
  const done = await withOrderLock(id, async () => {
    const cur = await firebaseGet(`orders/${id}`);
    if (!cur || cur.status !== 'pending' || !cur.createdAt || now < payDeadline(cur)) return false;
    const mini = (cur.source || 'miniapp') === 'miniapp';
    await firebasePatch(`orders/${id}`, { status: 'cancelled', cancelReason: mini ? `to'lanmadi (${Math.round(PAY_WINDOW_MS / 60e3)} daqiqa)` : "to'lanmadi (24 soat)", cancelledAt: now, cancelledBy: 'auto' });
    return true;
  });
  if (!done) return false;
  const pp = pendingPayments.find(p => String(p.orderNum || '').replace('#', '') === String(id));
  if (pp) await deletePendingPaymentFromDb(pp);
  return true;
}
const expiryTimers = new Map();
function scheduleOrderExpiry(id, o) {
  if (expiryTimers.has(id)) return;
  const delay = payDeadline(o) - Date.now() + 500;
  if (delay > 2 ** 31 - 1) return;
  const t = setTimeout(() => { expiryTimers.delete(id); expireOrderIfUnpaid(id).catch(logFail(`Buyurtma ${id}: muddati o'tganini bekor qilish`)); }, Math.max(0, delay));
  t.unref();
  expiryTimers.set(id, t);
}
// Zaxira tekshiruv (server qayta ishga tushganda taymerlar yo'qoladi): muddati o'tganlarni bekor qiladi, qolganlariga taymer qo'yadi
async function expireUnpaidOrders() {
  try {
    const all = (await firebaseGet('orders')) || {};
    const now = Date.now();
    for (const [id, o] of Object.entries(all)) {
      if (!o || o.status !== 'pending' || !o.createdAt) continue;
      if (now >= payDeadline(o)) await expireOrderIfUnpaid(id);
      else scheduleOrderExpiry(id, o);
    }
  } catch (e) { console.warn("To'lanmagan buyurtmalarni tekshirishda xato:", e.message); }
}
setInterval(expireUnpaidOrders, 30 * 60e3).unref();
setTimeout(expireUnpaidOrders, 15000).unref();

// Xaridor buyurtmani ochganda BTS holatini yangilaydi (1 daqiqada ko'pi bilan bir marta)
app.post('/api/me/orders/:id/track', apiRateLimiter, async (req, res) => {
  const user = userFromInitData(req);
  if (!user) return res.status(401).json({ error: 'auth' });
  try {
    const o = await firebaseGet(`orders/${req.params.id}`);
    if (!o || String(o.userId) !== String(user.id)) return res.status(404).json({ error: 'not found' });
    const f = o.fulfillment || {};
    if (f.btsId && bts.configured() && hasFeature('btsTracking') && o.status === 'shipped' && !(f.bts?.checkedAt && Date.now() - f.bts.checkedAt < 60e3)) {
      await refreshBts(req.params.id);
      return res.json({ bts: publicBts(await firebaseGet(`orders/${req.params.id}`)) });
    }
    res.json({ bts: publicBts(o) });
  } catch (e) {
    logRes500(res, e);
  }
});

// Taklif qilingan do'stlar soni (bonus berilmaydi)
app.get('/api/me/referrals', apiRateLimiter, async (req, res) => {
  const user = userFromInitData(req);
  if (!user) return res.status(401).json({ error: 'auth' });
  try {
    const users = (await firebaseGet('users')) || {};
    const invited = Object.entries(users).filter(([, u]) => u && String(u.referredBy || '') === String(user.id)).map(([id]) => String(id));
    const orders = (await firebaseGet('orders')) || {};
    const buyers = new Set(Object.values(orders).filter(o => o && invited.includes(String(o.userId))).map(o => String(o.userId)));
    res.json({ count: invited.length, buyers: buyers.size });
  } catch (e) { logRes500(res, e); }
});
// Taklif havolasi uchun QR-kod (do'stga telefondan ko'rsatish uchun)
app.get('/api/me/ref-qr', apiRateLimiter, async (req, res) => {
  try {
    const uid = String(req.query.u || '').replace(/\D/g, '').slice(0, 20);
    const link = `https://t.me/${botUsername || 'Tech_uzbot'}${uid ? `?start=ref_${uid}` : ''}`;
    const png = await require('qrcode').toBuffer(link, { width: 480, margin: 1, errorCorrectionLevel: 'M', color: { dark: '#0b0d2b', light: '#ffffff' } });
    res.setHeader('Content-Type', 'image/png'); res.setHeader('Cache-Control', 'public, max-age=86400');
    res.end(png);
  } catch (e) { res.status(500).end(); }
});
let refShareFid = null;
async function refShareFileId(uid) {
  if (refShareFid) return refShareFid;
  const saved = await firebaseGet('meta/refShareFileId').catch(() => null);
  if (typeof saved === 'string' && saved) return (refShareFid = saved);
  // Bir marta yuklaymiz: foydalanuvchining o'ziga jim yuborib, file_id ni olamiz va xabarni darhol o'chiramiz
  const m = await botInstance.sendPhoto(uid, fs.createReadStream(path.join(__dirname, 'welcome.jpg')), { disable_notification: true });
  botInstance.deleteMessage(uid, m.message_id).catch(() => {});
  const fid = m.photo && m.photo.length ? m.photo[m.photo.length - 1].file_id : null;
  if (fid) { refShareFid = fid; firebasePatch('meta', { refShareFileId: fid }).catch(() => {}); }
  return fid;
}
// Do'stga yuboriladigan tayyor xabar: banner rasm + matn + "Do'konni ochish" tugmasi (shaxsiy havola bilan)
app.post('/api/me/ref-share', apiRateLimiter, async (req, res) => {
  const user = userFromInitData(req);
  if (!user) return res.status(401).json({ error: 'auth' });
  if (!botInstance || !botUsername) return res.status(503).json({ error: 'Bot ishlamayapti' });
  try {
    const link = `https://t.me/${botUsername}?start=ref_${user.id}`;
    const fullCaption = buildRefCaption(user.first_name);
    const markup = shareButtons([{ text: "🛍 Do'konni ochish", url: link, style: 'primary' }], { shop: false });
    let result;
    if (IS_TENANT) {
      // Platformadagi do'konda TechStore banneri ishlatilmaydi — rasmsiz xabar
      result = { type: 'article', id: `ref${user.id}`, title: SHOP_NAME, input_message_content: { message_text: fullCaption, parse_mode: 'HTML' }, reply_markup: markup };
    } else {
      const fileId = await refShareFileId(user.id).catch(e => { console.warn('Ulashish rasmi:', e.message); return null; });
      const img = `${APP_URL}/welcome.jpg`;
      result = { type: 'photo', id: `ref${user.id}`, ...(fileId ? { photo_file_id: fileId } : { photo_url: img, thumbnail_url: img }), caption: fullCaption, parse_mode: 'HTML', reply_markup: markup };
    }
    const prepared = await savePreparedShare(user.id, result);
    res.json({ id: prepared.id, link });
  } catch (e) { res.status(500).json({ error: "Ulashishni tayyorlab bo'lmadi" }); }
});

// Ulashish xabari (inline natija) — premium emoji/tugma ikonkasi bilan sinab ko'riladi; Telegram rad etsa oddiy holda saqlanadi
async function savePreparedShare(userId, result) {
  const form = (r) => ({ user_id: userId, result: JSON.stringify(r), allow_user_chats: true, allow_group_chats: true, allow_channel_chats: true, allow_bot_chats: false });
  const b = botInstance;
  if (b && b.__premiumize) {
    const r2 = JSON.parse(JSON.stringify(result));
    if (r2.caption) r2.caption = b.__premiumize(r2.caption);
    if (r2.input_message_content?.message_text) r2.input_message_content.message_text = b.__premiumize(r2.input_message_content.message_text);
    if (r2.reply_markup) r2.reply_markup = b.__premiumButtons(r2.reply_markup);
    if (JSON.stringify(r2) !== JSON.stringify(result)) {
      try { return await b._request('savePreparedInlineMessage', { form: form(r2) }); }
      catch (e) { if (!b.__premiumRejected(e)) throw e; console.warn('Ulashishda premium emoji rad etildi:', e.message); }
    }
  }
  try { return await b._request('savePreparedInlineMessage', { form: form(result) }); }
  catch (e) {
    // Eski Bot API tugma rangini (style) qabul qilmasa — rangsiz qayta
    if (!/style|button|Bad Request/i.test(String(e.message || e)) || !result.reply_markup) throw e;
    const plain = { ...result, reply_markup: { inline_keyboard: result.reply_markup.inline_keyboard.map(r => r.map(({ style, icon_custom_emoji_id, ...x }) => x)) } };
    return b._request('savePreparedInlineMessage', { form: form(plain) });
  }
}

app.post('/api/me/waitlist/:pid', apiRateLimiter, async (req, res) => {
  const user = userFromInitData(req);
  if (!user) return res.status(401).json({ error: 'auth' });
  try {
    const p = (await getProducts()).find(x => String(x.id) === String(req.params.pid));
    if (!p) return res.status(404).json({ error: 'Mahsulot topilmadi' });
    await addToWaitlist(p.id, user.id, 'miniapp');
    res.json({ ok: true });
  } catch (e) { logRes500(res, e); }
});

async function ownOrder(req, res) {
  const user = userFromInitData(req);
  if (!user) { res.status(401).json({ error: 'auth' }); return null; }
  const order = await firebaseGet(`orders/${req.params.id}`);
  if (!order || String(order.userId) !== String(user.id)) { res.status(404).json({ error: 'Buyurtma topilmadi' }); return null; }
  return { user, order };
}

// Mijoz to'lovi hali kelmagan buyurtmani o'zi bekor qiladi. Avval bank xabarlari qayta tekshiriladi:
// pul o'tkazib bo'lingan bo'lsa, buyurtma bekor qilinmaydi (aks holda to'lov "egasiz" qolardi).
app.post('/api/me/orders/:id/cancel', apiRateLimiter, async (req, res) => {
  try {
    const r = await ownOrder(req, res); if (!r) return;
    if (r.order.status === 'pending') {
      await paywatch.checkNow().catch(e => console.warn('Bekor qilishdan oldin tekshirishda xato:', e.message));
      const now = await firebaseGet(`orders/${req.params.id}`);
      if (now && ['confirmed', 'paid', 'shipped', 'delivered'].includes(now.status)) {
        return res.status(409).json({ error: "To'lovingiz kelgan — buyurtma tasdiqlandi, uni bekor qilib bo'lmaydi. Savol bo'lsa, adminga yozing.", paid: true });
      }
    }
    const reason = sanitizeInput(String(req.body?.reason || '')).slice(0, 200);
    const result = await cancelOrderByCustomer(req.params.id, r.user.id, reason);
    if (result && result.error) return res.status(400).json(result);
    res.json({ success: true });
  } catch (e) { logRes500(res, e); }
});
app.post('/api/me/orders/:id/delivered', apiRateLimiter, async (req, res) => {
  try {
    const r = await ownOrder(req, res); if (!r) return;
    if (!['shipped', 'delivered'].includes(r.order.status)) return res.status(400).json({ error: "Buyurtma hali jo'natilmagan" });
    if (r.order.status === 'shipped' && !isArrived(r.order)) return res.status(400).json({ error: "Buyurtma hali yetib kelmagan — filialga kelgach \"Oldim\" tugmasi faollashadi" });
    const was = r.order.status;
    await botFeatures.markDelivered(r.order, req.params.id);
    if (was !== 'delivered') sendStoreSticker(r.order.userId, 'congrats');
    res.json({ ok: true });
  } catch (e) { logRes500(res, e); }
});

app.post('/api/me/orders/:id/review', apiRateLimiter, async (req, res) => {
  try {
    const r = await ownOrder(req, res); if (!r) return;
    if (r.order.review) return res.status(400).json({ error: 'Siz allaqachon fikr qoldirgansiz' });
    if (!['shipped', 'delivered'].includes(r.order.status) || (r.order.status === 'shipped' && !isArrived(r.order))) return res.status(400).json({ error: "Fikrni buyurtma yetib kelgach qoldirish mumkin" });
    if (r.order.status === 'shipped') await botFeatures.markDelivered(r.order, req.params.id);
    const photo = typeof req.body?.photo === 'string' && /^data:image\/(jpeg|png|webp);base64,/.test(req.body.photo) && req.body.photo.length < 1.5e6 ? req.body.photo : null;
    const name = [r.user.first_name, r.user.last_name].filter(Boolean).join(' ').trim() || plainText(r.order.userName) || 'Xaridor';
    await botFeatures.addReview({ order: r.order, orderId: req.params.id, userId: r.user.id, name, rating: req.body?.rating, text: req.body?.text, photoData: photo });
    res.json({ ok: true });
  } catch (e) { logRes500(res, e); }
});

// Jo'natish cheki rasmi (havolada imzo bor — <img> uchun)
app.get('/api/orders/:id/ship-proof', async (req, res) => {
  try {
    if (req.query.t !== proofToken(req.params.id)) return res.status(403).end();
    const order = await firebaseGet(`orders/${req.params.id}`);
    const f = order?.fulfillment || {};
    res.setHeader('Cache-Control', 'private, max-age=86400');
    const m = f.shipProofImg && String(f.shipProofImg).match(/^data:(image\/[a-z+]+);base64,(.+)$/i);
    if (m) { res.setHeader('Content-Type', m[1]); return res.end(Buffer.from(m[2], 'base64')); }
    if (!f.shipProofFileId || !botInstance) return res.status(404).end();
    const r = await fetch(await botInstance.getFileLink(f.shipProofFileId), { signal: AbortSignal.timeout(20000) });
    if (!r.ok) return res.status(502).end();
    res.setHeader('Content-Type', r.headers.get('content-type') || 'image/jpeg');
    res.end(Buffer.from(await r.arrayBuffer()));
  } catch (e) { res.status(500).end(); }
});

// Mijozlar fikri
app.get('/api/products/:id/reviews', apiRateLimiter, async (req, res) => {
  try {
    res.setHeader('Cache-Control', 'public, max-age=60');
    res.json(await botFeatures.listReviews(req.params.id));
  } catch (e) {
    logRes500(res, e);
  }
});

app.get('/api/reviews/:pid/:rid/photo', apiRateLimiter, async (req, res) => {
  try {
    const ph = await botFeatures.reviewPhoto(req.params.pid, req.params.rid);
    if (!ph) return res.status(404).end();
    res.setHeader('Cache-Control', 'public, max-age=86400');
    if (ph.data) { res.setHeader('Content-Type', ph.type); return res.end(ph.data); }
    const r = await fetch(ph.url, { signal: AbortSignal.timeout(20000) });
    if (!r.ok) return res.status(502).end();
    res.setHeader('Content-Type', r.headers.get('content-type') || 'image/jpeg');
    res.end(Buffer.from(await r.arrayBuffer()));
  } catch (e) {
    res.status(500).end();
  }
});

// ===== KARTA XABARLARINI KUZATISH (@HUMOcardbot, @CardXabarBot) =====
const paywatch = createPayWatch({
  load: () => firebaseGet('settings/paywatch'),
  save: (cfg) => firebasePut('settings/paywatch', cfg),
  onPaymentText: (text, source, key) => (hasFeature('autoPayment') ? matchPaymentText(text, source, key) : Promise.resolve([])),
});
function paywatchRoute(handler) {
  return async (req, res) => {
    try {
      const data = await handler(req);
      res.json({ success: true, ...(data || {}), status: paywatch.status() });
    } catch (e) {
      console.error('Karta kuzatuvi API xatosi:', e.message);
      res.status(400).json({ error: e.errorMessage ? `Telegram: ${e.errorMessage}` : e.message, status: paywatch.status() });
    }
  };
}
app.get('/api/admin/paywatch', apiRateLimiter, verifyAdmin, paywatchRoute(() => paywatch.refresh().then(() => ({}))));
app.post('/api/admin/paywatch/send-code', apiRateLimiter, verifyAdmin, paywatchRoute(req => paywatch.sendCode(req.body || {})));
app.post('/api/admin/paywatch/verify-code', apiRateLimiter, verifyAdmin, paywatchRoute(req => paywatch.verifyCode(req.body?.code)));
app.post('/api/admin/paywatch/verify-password', apiRateLimiter, verifyAdmin, paywatchRoute(req => paywatch.verifyPassword(req.body?.password)));
app.post('/api/admin/paywatch/disconnect', apiRateLimiter, verifyAdmin, paywatchRoute(() => paywatch.disconnect()));

function assistantRoute(handler) {
  return async (req, res) => {
    try {
      const data = await handler(req);
      res.json({ success: true, ...(data || {}), status: assistant.status() });
    } catch (e) {
      console.error('Assistant API error:', e.message);
      res.status(400).json({ error: e.errorMessage ? `Telegram: ${e.errorMessage}` : e.message, status: assistant.status() });
    }
  };
}

app.get('/api/admin/assistant', apiRateLimiter, verifyAdmin, (req, res) => {
  res.json(assistant.status());
});

// Platforma mijozlari (yordamchi taklif yozgan kanal egalari) va ularning holati
// Faol suhbatlar va "suhbatni men olaman"
app.get('/api/admin/assistant/chats', apiRateLimiter, verifyAdmin, (req, res) => res.json({ chats: assistant.listChats() }));
app.post('/api/admin/assistant/chats/:id/takeover', apiRateLimiter, verifyAdmin, express.json(), (req, res) => {
  try { res.json(assistant.setTakeover(req.params.id, !!(req.body && req.body.on), req.body && req.body.hours)); }
  catch (e) { res.status(404).json({ error: e.message }); }
});
const platformOwners = () => platform ? [...platform._internals.shops.values()].filter(s => s && s.status !== 'deleted').map(s => s.ownerId) : [];
app.get('/api/admin/assistant/prospects', apiRateLimiter, verifyAdmin, (req, res) => {
  res.json({ prospects: assistant.listProspects(platformOwners()) });
});
app.post('/api/admin/assistant/settings', apiRateLimiter, verifyAdmin, assistantRoute(req => assistant.updateSettings(req.body || {})));

app.post('/api/admin/assistant/send-code', apiRateLimiter, verifyAdmin, assistantRoute(req => assistant.sendCode({
  apiId: req.body.apiId,
  apiHash: req.body.apiHash,
  phone: req.body.phone,
  ownerId: req.adminUser?.id
})));

app.post('/api/admin/assistant/verify-code', apiRateLimiter, verifyAdmin, assistantRoute(req => assistant.verifyCode(req.body.code)));

app.post('/api/admin/assistant/verify-password', apiRateLimiter, verifyAdmin, assistantRoute(req => assistant.verifyPassword(req.body.password)));

app.post('/api/admin/assistant/test-ai', apiRateLimiter, verifyAdmin, assistantRoute(() => assistant.testAI()));
app.get('/api/admin/assistant/models', apiRateLimiter, verifyAdmin, assistantRoute(() => assistant.listModels()));

app.post('/api/admin/assistant/disconnect', apiRateLimiter, verifyAdmin, assistantRoute(() => assistant.disconnect()));

// ===== TELEGRAM BOT (POLLING) =====
let botInstance = null;

function initializeTelegramBot() {
  if (!BOT_TOKEN) {
    console.warn("⚠️ Cannot initialize Telegram Bot: BOT_TOKEN is empty");
    return;
  }
  
  if (botInstance && botInstance.token === BOT_TOKEN) {
    return;
  }
  
  if (botInstance) {
    try {
      console.log("🔄 Stopping existing Telegram bot instance...");
      botInstance.stopPolling();
    } catch(e) {
      console.error("Error stopping bot polling:", e.message);
    }
  }
  
  try {
    const bot = new TelegramBot(BOT_TOKEN, {
      ...(process.env.TELEGRAM_API_URL ? { baseApiUrl: process.env.TELEGRAM_API_URL } : {}),
      polling: {
        interval: 300,
        autoStart: true,
        params: { timeout: 10 }
      }
    });
    botInstance = bot;
    global.telegramBotInstance = bot;
    bot.getMe().then(me => { botUsername = me.username || ''; }).catch(() => {});

    // ===== Premium (custom) emoji =====
    // Bot xabarlaridagi oddiy emojilar admin tanlagan premium emojilarga almashtiriladi (<tg-emoji>, HTML rejimida).
    // Telegram talabi: bot egasida Premium (yoki botda Fragment username) bo'lishi kerak. Telegram rad etsa —
    // xabar oddiy emoji bilan qayta yuboriladi va funksiya 1 soatga o'chiriladi (hech narsa buzilmaydi).
    let premiumEmoji = {}, premiumOffUntil = 0;
    firebaseGet('settings/premiumEmoji').then(v => { if (v && typeof v === 'object') premiumEmoji = v.map || {}; }).catch(() => {});
    // Emoji'ning ko'rinmas variant belgisi (U+FE0F) bilan va belgisiz yozilishi bir xil hisoblanadi
    const ekey = (e) => String(e).replace(/️/g, '');
    function emojiRe() {
      const keys = Object.keys(premiumEmoji).map(ekey).filter(Boolean);
      if (!keys.length) return null;
      keys.sort((a, b) => b.length - a.length);
      return new RegExp('(?:' + [...new Set(keys)].map(k => k.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|') + ')️?', 'g');
    }
    function idFor(e) { const k = ekey(e); for (const [kk, id] of Object.entries(premiumEmoji)) if (ekey(kk) === k) return id; return null; }
    function premiumize(html) {
      if (Date.now() < premiumOffUntil || typeof html !== 'string') return html;
      const re = emojiRe(); if (!re) return html;
      let inEmoji = false;
      return html.split(/(<[^>]+>)/).map(part => {
        if (part.startsWith('<')) { if (/^<tg-emoji/i.test(part)) inEmoji = true; else if (/^<\/tg-emoji/i.test(part)) inEmoji = false; return part; }
        if (inEmoji) return part;
        return part.replace(re, e => { const id = idFor(e); return id ? `<tg-emoji emoji-id="${id}">${e}</tg-emoji>` : e; });
      }).join('');
    }
    // Tugmalar: matn boshidagi emoji olib tashlanadi va icon_custom_emoji_id sifatida beriladi (Bot API: tugma ikonkasi)
    function premiumButtons(markup) {
      if (!markup || Date.now() < premiumOffUntil) return markup;
      let obj = markup, str = false;
      if (typeof markup === 'string') { try { obj = JSON.parse(markup); str = true; } catch (e) { return markup; } }
      const rows = obj.inline_keyboard || obj.keyboard;
      if (!Array.isArray(rows)) return markup;
      let changed = false;
      // Tugma rangi (Bot API "style", faqat ko'k/yashil/qizil bor; qizil — xato ma'nosida, ishlatilmaydi):
      // do'konni ochish — ko'k, buyurtmalar — yashil, yordamchi bilan yozishish — ko'k, kanal — yashil
      const color = (b) => {
        if (b.web_app) return 'primary';
        if (/orders?|buyurtma/i.test(String(b.callback_data || ''))) return 'success';
        if (b.url) return /^\p{Extended_Pictographic}?\s*\S*\s*kanal|📢/iu.test(b.text) || /t\.me\/[^/?]+\/?$/.test(b.url) && /kanal|obuna/i.test(b.text) ? 'success' : 'primary';
        return '';
      };
      const fix = (b) => {
        if (!b || typeof b.text !== 'string') return b;
        let nb = b;
        const st = !b.style && color(b);
        if (st) { nb = { ...nb, style: st }; changed = true; }
        if (nb.icon_custom_emoji_id) return nb;
        const m = /^\s*(\p{Extended_Pictographic}(?:️|‍\p{Extended_Pictographic})*)\s*/u.exec(nb.text);
        const id = m && idFor(m[1]);
        if (!id) return nb;
        changed = true;
        return { ...nb, text: nb.text.slice(m[0].length) || nb.text, icon_custom_emoji_id: id };
      };
      const out = { ...obj, [obj.inline_keyboard ? 'inline_keyboard' : 'keyboard']: rows.map(r => Array.isArray(r) ? r.map(fix) : r) };
      return changed ? (str ? JSON.stringify(out) : out) : markup;
    }
    // Premium bilan bog'liq rad etishlar; "not modified", "chat not found", bloklangan kabi oddiy xatolar emas
    function premiumRejected(err) {
      const m = String(err && (err.message || err));
      if (/not modified|chat not found|blocked|deactivated|not enough rights|message to edit not found/i.test(m)) return false;
      return /custom emoji|custom_emoji|tg-emoji|EMOJI|ENTITY|can't parse entities|icon_custom|Bad Request/i.test(m);
    }
    // Yuborish/tahrirlash usullarini o'rab olamiz: avval premium bilan, Telegram rad etsa — asl holda qayta
    const wrapHtml = (name, textIdx, optsIdx, field) => {
      const orig = bot[name].bind(bot);
      bot[name] = async (...args) => {
        const opts = args[optsIdx] || {};
        const text = field ? opts[field] : args[textIdx];
        const pt = opts.parse_mode === 'HTML' && text ? premiumize(text) : text;
        const rm = premiumButtons(opts.reply_markup);
        if (pt === text && rm === opts.reply_markup) return orig(...args);
        const a2 = args.slice(), o2 = { ...opts, reply_markup: rm };
        if (field) o2[field] = pt; else a2[textIdx] = pt;
        a2[optsIdx] = o2;
        try { return await orig(...a2); }
        catch (e) { if (!premiumRejected(e)) throw e; const r = await orig(...args); premiumOffUntil = Date.now() + 3600e3; console.warn('Premium emoji rad etildi, oddiy emoji bilan:', e.message); return r; }
      };
    };
    wrapHtml('sendMessage', 1, 2);
    wrapHtml('sendPhoto', 1, 2, 'caption');
    wrapHtml('sendAnimation', 1, 2, 'caption');
    wrapHtml('editMessageText', 0, 1);
    wrapHtml('editMessageCaption', 0, 1);
    // Ulashish (savePreparedInlineMessage) uchun ham — sinab ko'riladi, rad etilsa oddiy holda (preparedWithPremium)
    bot.__premiumize = premiumize; bot.__premiumButtons = premiumButtons; bot.__premiumRejected = premiumRejected;
    // /emoji — admin premium emojilarni shu buyruq bilan birga yuboradi; bot ularning id'sini saqlaydi.
    // "/emoji" yolg'iz — ro'yxat; "/emoji tozalash" — hammasini o'chirish
    bot.onText(/^\/emoji\b/, async (msg) => {
      if (!ADMIN_IDS.includes(String(msg.from?.id || ''))) return;
      const chat = msg.chat.id, text = msg.text || '';
      if (/^\/emoji\s+tozalash/i.test(text)) {
        premiumEmoji = {}; await firebasePut('settings/premiumEmoji', null).catch(logFail('Premium emojilarni o\'chirish'));
        return bot.sendMessage(chat, '🧹 Premium emojilar o\'chirildi — xabarlar oddiy emoji bilan yuboriladi.').catch(() => {});
      }
      const found = (msg.entities || []).filter(e => e.type === 'custom_emoji' && e.custom_emoji_id);
      if (!found.length) {
        const list = Object.entries(premiumEmoji);
        return bot.sendMessage(chat, list.length
          ? `⭐ <b>Premium emojilar (${list.length})</b>\n\n${list.map(([k, id]) => `<tg-emoji emoji-id="${id}">${k}</tg-emoji> ← ${k}`).join('\n')}\n\nYangi qo'shish: <code>/emoji</code> dan keyin premium emojilarni yuboring.\nAlmashtirish juftligi: <code>/emoji ❌=</code> + premium emoji\nO'chirish: <code>/emoji tozalash</code>`
          : "⭐ Hali premium emoji yo'q.\n\n<code>/emoji</code> deb yozing va yoniga Premium emojilarni qo'yib yuboring (masalan: 🛍 🚚 🛡 💬). Bot har birini eslab qoladi.\n\nO'zingiz tanlagan juftlik: <code>/emoji ❌=</code> va yoniga premium emoji — oddiy ❌ shu premium emojiga almashadi. Bir xabarda bir nechta: <code>/emoji ❌=… ✅=… 📦=…</code>", { parse_mode: 'HTML' }).catch(() => {});
      }
      // Telegram'dagi offset/length UTF-16 birliklarida — JS satrlari ham UTF-16, shuning uchun to'g'ridan-to'g'ri kesiladi
      // Ikki xil yozish mumkin:
      //   "/emoji 🛍 🚚"      — har bir premium emoji o'zining asl (oddiy) emojisi o'rniga ishlatiladi
      //   "/emoji ❌=⭐ 📦=🎁" — "=" chap tomonidagi oddiy emoji o'ng tomondagi tanlangan premium emojiga almashadi
      const added = [];
      for (const e of found) {
        const ch = text.substr(e.offset, e.length);
        if (!ch) continue;
        const before = text.slice(0, e.offset);
        const pair = /(\p{Extended_Pictographic}(?:\uFE0F|\u200D\p{Extended_Pictographic})*|[#*0-9]\uFE0F?\u20E3)\s*=\s*$/u.exec(before);
        const key = pair ? pair[1] : ch;
        premiumEmoji[key] = e.custom_emoji_id;
        added.push(pair ? `${key} → <tg-emoji emoji-id="${e.custom_emoji_id}">${ch}</tg-emoji>` : `<tg-emoji emoji-id="${e.custom_emoji_id}">${ch}</tg-emoji>`);
      }
      await firebasePut('settings/premiumEmoji', { map: premiumEmoji, updatedAt: Date.now() }).catch(logFail('Premium emojilarni saqlash'));
      premiumOffUntil = 0;
      try {
        await bot.sendMessage(chat, `✅ ${added.length} ta premium emoji saqlandi:\n${added.join('\n')}\n\nSinov: agar yuqoridagi emojilar animatsiyali ko'rinsa — hammasi ishlayapti.`, { parse_mode: 'HTML' });
        if (Date.now() < premiumOffUntil) bot.sendMessage(chat, "⚠️ Telegram premium emojini rad etdi: bu bot uchun Fragment'dan olingan username kerak bo'lishi mumkin. Xabarlar oddiy emoji bilan yuborilaveradi.").catch(() => {});
      } catch (e) {}
    });
    botFeatures.setCommands().catch(() => {});
    setShopMenuButton(bot).then(() => console.log(`🔘 Menu tugmasi o'rnatildi: ${APP_URL}`));
    
    bot.on('polling_error', (err) => {
      console.error('Polling xatosi:', err.code, err.message);
    });

    bot.onText(/\/start/, (msg) => {
      const chatId    = msg.chat.id;
      const firstName = msg.from?.first_name || 'Foydalanuvchi';
      console.log(`/start - ${firstName} (${chatId})`);
      // Shu chat uchun alohida eski tugma qolgan bo'lsa ham almashtiriladi
      setShopMenuButton(bot, chatId);

      // Ulashilgan havola orqali kelgan: /start p_<mahsulotID> — shu mahsulotni darhol ochamiz
      const payload = (msg.text || '').split(' ')[1] || '';
      // Do'st taklifi: /start ref_<taklif qilgan ID> — faqat yangi foydalanuvchi uchun yoziladi (bonussiz)
      const rm = payload.match(/^ref_(\d+)$/);
      if (rm && rm[1] !== String(msg.from?.id)) {
        (async () => {
          const uid = String(msg.from.id);
          const existing = await firebaseGet(`users/${uid}`);
          const isNew = !existing || !existing.joinedAt || Date.now() - existing.joinedAt < 10 * 60 * 1000;
          if (!isNew || existing?.referredBy) return;
          await firebasePatch(`users/${uid}`, { referredBy: rm[1], referredAt: Date.now() });
          const who = escHtml([msg.from.first_name, msg.from.last_name].filter(Boolean).join(' ') || 'Do\'stingiz');
          bot.sendMessage(rm[1], `🎉 <b>${who}</b> sizning taklifingiz bilan ${escHtml(SHOP_NAME)}'ga qo'shildi! Do'konimizni tavsiya qilganingiz uchun rahmat 💜`, { parse_mode: 'HTML' }).catch(() => {});
        })().catch(e => console.warn('Taklifni yozib bo\'lmadi:', e.message));
      }
      // Platforma taklifi havolasi: /start openshop — "O'z do'koningizni oching" oynasini darhol ochadigan tugma
      if (/^openshop(_\d+)?$/.test(payload) && !IS_TENANT) {
        try { assistant.markProspect(String(msg.from?.id || ''), 'clickedAt'); } catch (_) {}
        bot.sendMessage(chatId, `👋 Salom, <b>${escHtml(firstName)}</b>!\n\n🏪 <b>Telegram'da o'z do'koningizni oching</b> — o'z botingiz, Mini App katalog, avtomatik to'lov va admin panel.\n\n🎁 Birinchi ${require('./plans').TRIAL_DAYS} kun bepul. Boshlash uchun tugmani bosing 👇`, {
          parse_mode: 'HTML', reply_markup: { inline_keyboard: [[{ text: "🏪 Do'kon ochish", web_app: { url: `${APP_URL}?openShop=1` } }]] },
        }).catch(() => {});
        return;
      }
      const pm = payload.match(/^p_(\d+)$/);
      if (pm) {
        getProducts().then(list => {
          const p = list.find(x => String(x.id) === pm[1]);
          if (!p) throw new Error('not found');
          bot.sendMessage(chatId,
            `👋 Salom, <b>${escHtml(firstName)}</b>!\n\n${p.discount > 0 ? '🔥' : '✨'} <b>${escHtml(p.name)}</b>\n💰 <b>${fmtSom(p.price)}</b>\n\nMahsulotni ko'rish uchun tugmani bosing 👇`,
            {
              parse_mode: 'HTML',
              reply_markup: { inline_keyboard: [[{ text: "🛍 Mahsulotni ochish", web_app: { url: `${APP_URL}?product=${p.id}` } }]] }
            }
          );
        }).catch(() => bot.sendMessage(chatId, "Bu mahsulot endi mavjud emas. Do'kondagi boshqa mahsulotlarni ko'ring 👇", {
          reply_markup: { inline_keyboard: [[{ text: "🛍️ Do'konni ochish", web_app: { url: APP_URL } }]] }
        }));
        return;
      }

      sendStoreSticker(chatId, 'hello').finally(() => botFeatures.sendWelcome(chatId, firstName).catch(e => console.warn('/start xatosi:', e.message)));
    });

    bot.onText(/^\/(stikerlar|stickers)\b/, async (msg) => {
      if (!ADMIN_IDS.includes(String(msg.from?.id || ''))) return;
      bot.sendMessage(msg.chat.id, '🎨 Stiker to\'plami tayyorlanmoqda…').catch(() => {});
      const r = await buildStickerSet().catch(e => ({ error: e.message }));
      if (r.error) return bot.sendMessage(msg.chat.id, `❌ ${r.error}`).catch(() => {});
      bot.sendMessage(msg.chat.id, `✅ ${SHOP_NAME} stikerlari tayyor (${r.count} ta):\n${r.link}`).catch(() => {});
    });

    // /ovoz — qo'llanma video uchun o'zbekcha ovoz (Gemini TTS): har bir jumla alohida o'qiladi, oralarida pauza bilan
    // bitta WAV qilib adminga yuboriladi; izohda har bir jumlaning boshlanish/tugash vaqti (videoni moslash uchun).
    // "/ovoz matn" — faqat shu matnni namunaga o'qiydi. "/ovoz erkak" — erkak ovozi bilan.
    bot.onText(/^\/ovoz\b\s*([\s\S]*)$/, async (msg, m) => {
      if (!ADMIN_IDS.includes(String(msg.from?.id || ''))) return;
      const key = process.env.GEMINI_API_KEY;
      if (!key) return bot.sendMessage(msg.chat.id, '❌ GEMINI_API_KEY sozlanmagan').catch(() => {});
      let arg = String(m[1] || '').trim();
      const male = /^erkak\b/i.test(arg); if (male) arg = arg.replace(/^erkak\b\s*/i, '');
      const voice = male ? 'Charon' : 'Kore';
      const lines = arg ? [arg] : TTS_PAY_SCRIPT;
      bot.sendMessage(msg.chat.id, `🎙 Ovoz tayyorlanmoqda (${lines.length} jumla, ${male ? 'erkak' : 'ayol'} ovozi)…`).catch(() => {});
      try {
        const RATE = 24000, gap = Buffer.alloc(Math.round(RATE * 0.9) * 2), parts = [], marks = [];
        let t = 0;
        for (const line of lines) {
          const pcm = await geminiTts(key, line, voice);
          const dur = pcm.length / 2 / RATE;
          marks.push([+t.toFixed(2), +(t + dur).toFixed(2)]);
          parts.push(pcm, gap); t += dur + 0.9;
        }
        const wav = pcmToWav(Buffer.concat(parts), RATE);
        await bot.sendDocument(msg.chat.id, wav, { caption: `🎙 ${voice} · ${t.toFixed(1)} s\nVAQTLAR:${JSON.stringify(marks)}` }, { filename: `ovoz-${voice.toLowerCase()}.wav`, contentType: 'audio/wav' });
      } catch (e) {
        bot.sendMessage(msg.chat.id, `❌ Ovoz yaratilmadi: ${e.message}`).catch(() => {});
      }
    });

    bot.onText(/\/admin/, (msg) => {
      const chatId    = msg.chat.id;
      const userId    = String(msg.from?.id || '');
      const firstName = msg.from?.first_name || 'Admin';
      console.log(`/admin - ${firstName} (${userId})`);

      if (!ADMIN_IDS.includes(userId)) {
        bot.sendMessage(chatId, "🚫 Sizda admin huquqi yo'q!");
        return;
      }

      const adminUrl = `${APP_URL}?admin_access=true&uid=${userId}`;

      bot.sendMessage(chatId,
        `🔐 <b>Admin Panel</b>\n\nSalom, <b>${firstName}</b>!\n⚡ Parol so'ralmaydi — avtomatik kirish.`,
        {
          parse_mode: 'HTML',
          reply_markup: {
            inline_keyboard: [[
              { text: '⚙️ Admin Panelni ochish', web_app: { url: adminUrl } }
            ]]
          }
        }
      );
    });

    bot.onText(/\/help/, (msg) => {
      const chatId = msg.chat.id;
      bot.sendMessage(chatId,
        `📋 <b>Buyruqlar:</b>\n\n/start — Do'konni ochish\n/buyurtmalarim — Buyurtmalarim va ularning holati\n/help — Yordam` +
        (ADMIN_IDS.includes(String(msg.from?.id)) ? `\n\n👑 <b>Admin:</b>\n/admin — Admin panel\n/hisobot — Bugungi hisobot\n/reklama — Hammaga xabar yuborish\n/backup — Zaxira nusxa` : '') +
        `\n\nSavollar bo'lsa, do'kon yordamchisiga yozing — u 24/7 javob beradi 💬`,
        { parse_mode: 'HTML' }
      );
    });

    bot.on('channel_post', (msg) => {
      const cid = String(msg.chat?.id || '');
      if (isPaymentChannel(cid)) return hasFeature('autoPayment') ? handlePaymentMessage(msg, { trusted: true }) : undefined;
      // Boshqa kanal — to'lov sifatida qabul qilinmaydi, faqat eslab qolamiz (admin panelda tanlash uchun)
      seenChannels.set(cid, { id: cid, title: msg.chat?.title || '', username: msg.chat?.username || '', at: Date.now(), looksPayment: looksLikeCredit(msg.text || msg.caption || '') });
      if (seenChannels.size > 10) seenChannels.delete(seenChannels.keys().next().value);
    });

    bot.on('callback_query', (query) => {
      const data = String(query.data || '');
      if (data.startsWith('ship:')) {
        startShipFlow(bot, query).catch(e => {
          console.error('ship tugmasi xatosi:', e.message);
          bot.answerCallbackQuery(query.id, { text: 'Xatolik, qayta urinib ko\'ring' }).catch(() => {});
        });
      } else {
        botFeatures.handleCallback(query).then(handled => {
          if (!handled) bot.answerCallbackQuery(query.id).catch(() => {});
        }).catch(e => {
          console.error('Tugma xatosi:', e.message);
          bot.answerCallbackQuery(query.id, { text: 'Xatolik, qayta urinib ko\'ring' }).catch(() => {});
        });
      }
    });

    bot.on('message', async (msg) => {
      if (msg.chat && msg.chat.type === 'private') trackUser(msg.from, 'bot');
      if (msg.chat?.type === 'private' && (awaitingShipProof.has(String(msg.chat.id)) || awaitingBtsId.has(String(msg.chat.id)))) {
        try {
          if (await handleShipProofMessage(bot, msg)) return;
          if (await handleBtsIdMessage(bot, msg)) return;
        } catch (e) {
          console.error('Chekni qayta ishlashda xato:', e.message);
          bot.sendMessage(msg.chat.id, '⚠️ Xatolik yuz berdi: ' + e.message).catch(() => {});
          return;
        }
      }
      try {
        if (await botFeatures.handleMessage(msg)) return;
      } catch (e) {
        console.error('Bot xabarini qayta ishlashda xato:', e.message);
      }
      if (msg.text && msg.text.startsWith('/')) return;
      handlePaymentMessage(msg);
    });

    console.log('✅ Telegram bot ishga tushdi (polling mode & automatic payment verification active)');
  } catch (e) {
    console.error("❌ Failed to initialize Telegram Bot:", e.message);
  }
}

// ===== TO'LOV XABARLARINI AVTOMATIK KUZATISH TIZIMI =====
// Har bir buyurtmaga unikal summa beriladi (masalan 18 500 003). Bank/karta xabarida aynan shu summa
// uchrasa, buyurtma avtomatik tasdiqlanadi. Xabar manbalari:
//   • admin @bot ga yoki yordamchi akkauntga bank xabarini forward qiladi;
//   • yordamchi akkauntdagi bank/karta botlari xabarlari (masalan HUMO, CardXabar);
//   • telefondagi SMS'ni yuboruvchi ilova (webhook: /api/payment-hook/<kalit>);
//   • bot admin bo'lgan kanal postlari.
// Oddiy xaridor botga summa yozsa — hisobga olinmaydi (aks holda o'zini "to'ladim" deb tasdiqlab olardi).
function amountsInText(text) {
  const found = new Set();
  const lines = String(text || '').split(/\n/);
  for (const line of lines) {
    // "18 500 003.00", "18,500,003", "18500003" kabi raqamlar guruhlari
    const tokens = line.match(/\d[\d\s.,  ']*\d|\d/g) || [];
    for (const tok of tokens) {
      const clean = tok.replace(/[.,]\d{1,2}$/, '');              // tiyinlar (.00)
      // Faqat to'liq sonlar: "18 500 003" → 18500003 (uning bo'laklari 500003, 3 emas — aks holda
      // bitta katta to'lov kichik summali boshqa buyurtmani ham tasdiqlab yuborardi)
      const groups = clean.split(/[\s.,  ']+/).filter(Boolean);
      let acc = '';
      for (const g of groups) {
        if (acc && g.length === 3) { acc += g; continue; }
        if (acc) found.add(acc.replace(/^0+/, ''));
        acc = g;
      }
      if (acc) found.add(acc.replace(/^0+/, ''));
    }
  }
  return found;
}

// Bank xabaridan faqat TUSHGAN pul summasini olamiz: qoldiq (💰, "balans"), sana/vaqt,
// karta raqami va yechilgan pul (➖) qatorlari hisobga olinmaydi.
const BALANCE_LINE_RE = /💰|balans|qoldiq|остаток|баланс|balance|dostupno|доступно/i;
const DEBIT_LINE_RE = /➖|списан|spisan|pokupka|покупка|oplata|оплата|yechib|chiqim/i;
const CREDIT_LINE_RE = /➕|^\s*\+\s*\d|пополн|popoln|зачисл|zachisl|to'ldirish|tushdi|kirim|приход|поступл|postupl|qabul qilindi|o'tkazma keldi/im;
function looksLikeCredit(text) { return CREDIT_LINE_RE.test(String(text || '')); }
function paymentAmounts(text) {
  // Qatordagi shovqinni kesamiz: qoldiq so'zidan keyingi qism, karta raqami, sana va vaqt
  const clean = l => l
    .replace(new RegExp('(' + BALANCE_LINE_RE.source + ').*$', 'i'), '')
    .replace(/\*+\s?\d{4}|\d{4,6}\s?\*{2,}\s?\d{0,4}|\b\d{16}\b/g, ' ')
    .replace(/\b\d{1,2}[.\/-]\d{1,2}[.\/-]\d{2,4}\b/g, ' ')
    .replace(/\b\d{1,2}:\d{2}(:\d{2})?\b/g, ' ');
  const lines = String(text || '').split(/\n/);
  const plusLines = lines.filter(l => /➕|^\s*\+\s*\d/.test(l));
  if (plusLines.length) return amountsInText(plusLines.map(clean).join('\n'));
  // ➕ belgisi yo'q (masalan, SMS): pul tushgani aniq yozilmagan bo'lsa — hech narsa
  // ("Perevod 1 000 037" chiqim ham bo'lishi mumkin)
  if (!CREDIT_LINE_RE.test(text)) return new Set();
  return amountsInText(lines.filter(l => !DEBIT_LINE_RE.test(l) || CREDIT_LINE_RE.test(l)).map(clean).join('\n'));
}

const paymentLog = [];   // admin panel uchun oxirgi to'lov xabarlari
const seenPaymentKeys = new Set();   // bitta kanal xabarini bot ham, yordamchi ham ko'radi — bir marta ishlaymiz
let paymentQueue = Promise.resolve();
function matchPaymentText(text, source = 'unknown', dedupeKey = '') {
  if (dedupeKey) {
    if (seenPaymentKeys.has(dedupeKey)) return Promise.resolve([]);
    seenPaymentKeys.add(dedupeKey);
    if (seenPaymentKeys.size > 500) seenPaymentKeys.delete(seenPaymentKeys.values().next().value);
  }
  // Ketma-ket: ikki manba bir vaqtda bir buyurtmani ikki marta tasdiqlamasin
  const run = () => matchPaymentTextNow(text, source);
  const p = paymentQueue.then(run, run);
  paymentQueue = p.catch(() => {});
  return p;
}
async function matchPaymentTextNow(text, source) {
  if (!text || !/\d{4,}/.test(String(text).replace(/[\s., ]/g, ''))) return [];
  const amounts = paymentAmounts(text);
  // Platforma: do'kon obunasi to'lovlari (hisob summasi buyurtmalar summasi bilan to'qnashmaydigan qilib beriladi)
  if (platform) {
    const inv = await platform.matchInvoices(amounts, source).catch(e => { console.warn("Obuna to'lovini tekshirishda xato:", e.message); return []; });
    if (inv.length) return inv;
  }
  const orders = (await firebaseGet('orders')) || {};
  const now = Date.now();
  const matched = [];
  for (const [id, o] of Object.entries(orders)) {
    if (!o || o.status !== 'pending' || !o.total) continue;
    if (o.createdAt && now - o.createdAt > 7 * 86400e3) continue;
    if (amounts.has(String(Math.round(Number(o.total))))) matched.push({ id, order: o });
  }
  // pendingPayments ro'yxatidagilar ham (bazada holati yo'qolgan bo'lsa)
  for (const p of pendingPayments.slice()) {
    const id = String(p.orderNum || '').replace('#', '');
    if (!matched.some(m => m.id === id) && amounts.has(String(p.amount)) && orders[id]?.status === 'pending') {
      matched.push({ id, order: orders[id] });
    }
  }
  // Bir xabar bir nechta buyurtmaga mos kelsa — hech birini avtomatik tasdiqlamaymiz, adminga yuboramiz
  const ambiguous = matched.length > 1;
  paymentLog.unshift({ at: now, source, text: String(text).slice(0, 200), matched: matched.map(m => m.order.orderNum || '#' + m.id), ambiguous });
  if (paymentLog.length > 20) paymentLog.pop();
  if (ambiguous) {
    notifyAdminsPayment(`⚠️ <b>To'lov bir nechta buyurtmaga mos keldi</b> — avtomatik tasdiqlanmadi, qo'lda tekshiring:\n${matched.map(m => `• ${escStored(m.order.orderNum || '#' + m.id)} — ${Math.round(m.order.total).toLocaleString('ru-RU')} so'm, ${escStored(m.order.userName || '')}`).join('\n')}\n\nManba: ${escHtml(source)}\n<code>${escHtml(String(text).slice(0, 300))}</code>`);
    return [];
  }
  if (!matched.length && amounts.size) reportUnmatchedPayment(text, source, amounts, orders, now);
  for (const m of matched) {
    console.log(`🎯 TO'LOV MOS KELDI (${source}): ${m.order.total} so'm → ${m.order.orderNum}`);
    await setOrderStatus(m.id, 'confirmed').catch(e => console.error("Buyurtma holatini yangilab bo'lmadi:", e.message));
    await firebasePatch(`orders/${m.id}`, { paidVia: source, paidAt: now }).catch(logFail(`Buyurtma ${m.id}: to'lov belgisini yozish`));
  }
  return matched.map(m => ({ id: m.id, orderNum: m.order.orderNum, total: m.order.total, userName: m.order.userName }));
}

function notifyAdminsPayment(html) {
  if (!botInstance) return;
  for (const id of ADMIN_IDS) botInstance.sendMessage(id, html, { parse_mode: 'HTML' }).catch(() => {});
}

// Pul tushdi, lekin kutilayotgan buyurtmaga mos kelmadi: noto'g'ri summa, ikki marta to'lov,
// bekor qilingan yoki eskirgan buyurtmaga to'lov — admin bilsin (pul "yo'qolib" qolmasin)
function reportUnmatchedPayment(text, source, amounts, orders, now) {
  const nums = [...amounts].map(Number).filter(n => n >= 1000);
  if (!nums.length) return;
  const near = [];
  for (const [id, o] of Object.entries(orders)) {
    if (!o || !o.total || (o.createdAt && now - o.createdAt > 30 * 86400e3)) continue;
    const t = Math.round(Number(o.total));
    const exact = nums.includes(t);
    // Shu to'lov bir necha manbadan (bank boti, kanal, SMS) kelgan bo'lsa — takrorni "ikki marta to'lov" demaymiz
    if (exact && o.paidAt && now - Number(o.paidAt) < 15 * 60e3) continue;
    const close = nums.some(n => Math.abs(n - t) <= Math.max(1000, t * 0.1));
    if (exact || (close && o.status === 'pending')) near.push({ id, o, exact });
  }
  if (!near.length) return;
  const st = { pending: 'kutilmoqda', confirmed: 'allaqachon tasdiqlangan', shipped: "jo'natilgan", delivered: 'yetkazilgan', cancelled: 'bekor qilingan', rejected: 'rad etilgan' };
  notifyAdminsPayment(`💸 <b>To'lov keldi, lekin avtomatik tasdiqlanmadi</b>\nSumma: ${nums.map(n => n.toLocaleString('ru-RU')).join(', ')} so'm (${escHtml(source)})\n\nO'xshash buyurtmalar:\n${near.slice(0, 5).map(x => `• ${escStored(x.o.orderNum || '#' + x.id)} — ${Math.round(x.o.total).toLocaleString('ru-RU')} so'm, ${st[x.o.status] || x.o.status}${x.exact ? '' : ' (summa farq qiladi)'}`).join('\n')}\n\nKerak bo'lsa admin paneldan qo'lda tasdiqlang yoki pulni qaytaring.`);
}

function handlePaymentMessage(msg, { trusted = false } = {}) {
  const text = msg.text || msg.caption;
  if (!text) return;
  const fromId = String(msg.from?.id || '');
  // Faqat ishonchli manbalar: admin (forward qilingan bank xabari) yoki kanal posti
  if (!trusted && !ADMIN_IDS.includes(fromId)) return;
  const isChan = msg.chat?.type === 'channel';
  const fwd = msg.forward_origin || (msg.forward_from ? { type: 'user', sender_user: msg.forward_from } : msg.forward_sender_name ? { type: 'hidden_user' } : msg.forward_from_chat ? { type: 'channel' } : null);
  // Oddiy odamdan forward qilingan "to'lov" xabari soxta bo'lishi mumkin — faqat bank botlari yoki kanallaridan
  if (!isChan && fwd && !(fwd.type === 'channel' || fwd.type === 'chat' || (fwd.type === 'user' && fwd.sender_user?.is_bot))) {
    if (msg.chat?.type === 'private' && botInstance && /\d{4,}/.test(String(text).replace(/[\s.,]/g, '')) && looksLikeCredit(text)) {
      botInstance.sendMessage(msg.chat.id, "⚠️ Bu xabar bank botidan emas, oddiy foydalanuvchidan forward qilingan — xavfsizlik uchun to'lov sifatida qabul qilinmadi. Bank botidagi asl xabarni forward qiling yoki buyurtmani admin paneldan tasdiqlang.").catch(() => {});
    }
    return;
  }
  const source = isChan ? "to'lov kanali (bot)" : (fwd ? 'admin forward' : 'admin');
  matchPaymentText(text, source, isChan ? `ch:${chanKey(msg.chat.id)}:${msg.message_id}` : '').then(list => {
    if (msg.chat?.type === 'private' && botInstance && (list.length || source === 'admin forward')) {
      botInstance.sendMessage(msg.chat.id, list.length
        ? `✅ To'lov topildi va tasdiqlandi: ${list.map(m => m.orderNum).join(', ')}`
        : `🔍 Bu xabarda kutilayotgan buyurtma summasi topilmadi.`).catch(() => {});
    }
  }).catch(e => console.error("To'lovni tekshirishda xato:", e.message));
}

// ===== SERVER =====
// Yakuniy xato ishlovchisi: ichki xato matni mijozga ko'rsatilmaydi
app.use((err, req, res, next) => {
  if (res.headersSent) return next(err);
  // Mijoz xatosi (juda katta tana → 413, buzuq JSON → 400): 500 emas, aniq kod qaytaramiz
  const code = Number(err && (err.status || err.statusCode));
  if (code >= 400 && code < 500) {
    if (code !== 413 && code !== 400) console.warn(`So'rov rad etildi (${code}) ${req.method} ${req.path}`);
    const msg = err.type === 'entity.too.large' || code === 413 ? "Yuborilgan ma'lumot juda katta"
      : (err.type === 'entity.parse.failed' ? "So'rov formati noto'g'ri" : "So'rov noto'g'ri");
    return res.status(code).json({ error: msg });
  }
  console.error(`API xato (${req.method} ${req.path}):`, err && err.stack || err);
  res.status(500).json({ error: err && err.db ? "Ma'lumotlar bazasi vaqtincha javob bermayapti, birozdan keyin qayta urining" : "Serverda xatolik, qayta urinib ko'ring" });
});

// Platformadagi do'kon jarayoni faqat ichki tarmoqda tinglaydi (tashqaridan asosiy server orqali kiriladi)
app.listen(PORT, IS_TENANT ? '127.0.0.1' : undefined, async () => {
  console.log(`🚀 Server: http://localhost:${PORT}${IS_TENANT ? ` (do'kon: ${SHOP_ID})` : ''}`);
  if (IS_TENANT && process.send) process.send({ type: 'ready', port: Number(PORT) });
  console.log(`📱 APP_URL: ${APP_URL}`);
  
  await buildMin().catch(e => console.warn('minify:', e.message));
  // Database sync on startup
  await prepareStorage();
  await loadSettingsFromDb();
  await migrateProductImages();
  await loadPendingPayments();
  initializeTelegramBot();
  if (storageMode === 'ephemeral') setTimeout(alertEphemeralStorage, 8000);
  if (hasFeature('assistant')) await assistant.init();
  if (platform) await platform.init().catch(e => console.error('Platformani ishga tushirishda xato:', e.message));
  if (hasFeature('btsTracking')) await loadBtsCredentials();
  if (hasFeature('autoPayment')) paywatch.init().catch(e => console.error('Karta kuzatuvini ishga tushirishda xato:', e.message));
  setTimeout(sweepConfirmedOrders, 20000);
  setInterval(sweepConfirmedOrders, 10 * 60e3);   // shart o'zi 10 daqiqalik: har daqiqada butun ro'yxatni o'qish ortiqcha edi
  setTimeout(sweepBts, 45000);
  setInterval(sweepBts, 10 * 60e3);
  if (hasFeature('cutout')) setTimeout(prewarmCutouts, 30000);
  model3d.start();
  setTimeout(() => restoreAllGlb().catch(e => console.warn('🧊 3D zaxirani tiklash xatosi:', e.message)), 3000);
  setInterval(() => restoreExpiredDiscounts().catch(logFail('Muddati o\'tgan chegirmani tiklash')), 60000);
  botFeatures.startSchedulers();
  
  console.log(`👑 Admin IDs: ${ADMIN_IDS.join(', ') || 'belgilanmagan'}`);
});
