// ===== PLATFORMA: bitta serverda ko'p do'kon =====
// Har bir do'kon — server.js ning alohida jarayoni (SHOP_ID bilan): o'z boti, o'z ma'lumotlari (bazada shops/<id>),
// o'z admin paneli. Asosiy server ularni ishga tushiradi, kuzatadi va /s/<id>/ manzilini o'sha jarayonga yo'naltiradi.
// Ro'yxat va obunalar asosiy do'kon bazasida: platform/shops, platform/invoices, platform/config.

const { fork } = require('child_process');
const http = require('http');
const net = require('net');
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const { PLANS, PLAN_FEATURES, PLAN_LIMITS, TRIAL_DAYS, DELETE_AFTER_DAYS } = require('./plans');

const DAY = 86400e3;
const ID_RE = /^[a-z0-9][a-z0-9-]{2,40}$/;
const MONTHS = [1, 3, 6, 12];

function createPlatform(deps) {
  const {
    firebaseGet, firebasePatch, firebaseDelete, userFromInitData, getAdminIds, getBot, getCard,
    escHtml, appUrl, volumeDir, getPendingOrderTotals,
  } = deps;
  const tgApi = (process.env.TELEGRAM_API_URL || 'https://api.telegram.org').replace(/\/+$/, '');
  const maxShops = Number(process.env.PLATFORM_MAX_SHOPS) || 50;

  // ----- Maxfiy bot tokenlarini shifrlash -----
  // Kalit nomzodlari: yangi yozuvlar birinchisi bilan shifrlanadi; SESSION_SECRET keyin qo'shilsa ham
  // eski (Railway ID bilan shifrlangan) tokenlar ochiladi
  const railwayIds = [process.env.RAILWAY_PROJECT_ID, process.env.RAILWAY_SERVICE_ID, process.env.RAILWAY_ENVIRONMENT_ID].filter(Boolean).join(':');
  const secrets = [process.env.PLATFORM_SECRET, process.env.SESSION_SECRET, railwayIds, 'techstore-local-platform'].filter(Boolean);
  const baseSecret = secrets[0];
  const encKeys = [...new Set(secrets)].map(x => crypto.createHash('sha256').update('platform:' + x).digest());
  function encrypt(text) {
    const iv = crypto.randomBytes(12);
    const c = crypto.createCipheriv('aes-256-gcm', encKeys[0], iv);
    const data = Buffer.concat([c.update(String(text), 'utf8'), c.final()]);
    return Buffer.concat([iv, c.getAuthTag(), data]).toString('base64');
  }
  function decrypt(b64) {
    const raw = Buffer.from(String(b64 || ''), 'base64');
    for (const key of encKeys) {
      try {
        const d = crypto.createDecipheriv('aes-256-gcm', key, raw.subarray(0, 12));
        d.setAuthTag(raw.subarray(12, 28));
        return Buffer.concat([d.update(raw.subarray(28)), d.final()]).toString('utf8');
      } catch (e) { /* keyingi kalit */ }
    }
    throw new Error("token ochilmadi");
  }

  // ----- Ro'yxat (keshda) -----
  const shops = new Map();
  let prices = Object.fromEntries(Object.entries(PLANS).map(([k, v]) => [k, v.price]));
  async function load() {
    const all = (await firebaseGet('platform/shops')) || {};
    shops.clear();
    for (const [id, s] of Object.entries(all)) if (s && ID_RE.test(id)) shops.set(id, { ...s, id });
    const cfg = (await firebaseGet('platform/config')) || {};
    if (cfg.prices && typeof cfg.prices === 'object') {
      for (const k of Object.keys(PLANS)) if (Number(cfg.prices[k]) > 0) prices[k] = Math.round(Number(cfg.prices[k]));
    }
  }
  async function saveShop(id, patch) {
    const cur = shops.get(id) || { id };
    const next = { ...cur, ...patch, id };
    shops.set(id, next);
    await firebasePatch(`platform/shops/${id}`, { ...patch });
    return next;
  }

  const expiresAt = (s) => Math.max(Number(s.trialEndsAt) || 0, Number(s.paidUntil) || 0);
  const isActive = (s) => s && s.status !== 'suspended' && s.status !== 'deleted' && Date.now() < expiresAt(s);
  const isSuper = (uid) => getAdminIds().includes(String(uid));

  // Mijozga ko'rsatiladigan ma'lumot (token va karta to'liq emas)
  function publicShop(s, { full = false } = {}) {
    const exp = expiresAt(s);
    const out = {
      id: s.id, name: s.name, desc: s.desc || '', botUsername: s.botUsername, plan: s.plan, planName: PLANS[s.plan]?.name || s.plan,
      status: !isActive(s) ? (s.status === 'suspended' ? 'suspended' : 'expired') : (Number(s.paidUntil) > Date.now() ? 'active' : 'trial'),
      trialEndsAt: s.trialEndsAt || 0, paidUntil: s.paidUntil || 0, expiresAt: exp, daysLeft: Math.max(0, Math.ceil((exp - Date.now()) / DAY)),
      createdAt: s.createdAt || 0, url: `${appUrl().replace(/\/$/, '')}/s/${s.id}/`, botLink: s.botUsername ? `https://t.me/${s.botUsername}` : null,
      running: !!procs.get(s.id)?.ready, lastError: s.lastError || '', logo: logoUrl(s),
    };
    if (full) Object.assign(out, { ownerId: s.ownerId, ownerName: s.ownerName || '', ownerUsername: s.ownerUsername || '', contact: s.contact || '' });
    return out;
  }

  // ----- Jarayonlar -----
  const procs = new Map();   // id -> { child, port, ready, stopping, crashes: [ts] }
  function freePort() {
    return new Promise((resolve, reject) => {
      const srv = net.createServer();
      srv.on('error', reject);
      srv.listen(0, '127.0.0.1', () => { const p = srv.address().port; srv.close(() => resolve(p)); });
    });
  }
  // ----- Cheklangan baza kaliti (ixtiyoriy) -----
  // PLATFORM_SCOPED_DB=1 va FIREBASE_WEB_API_KEY bo'lsa, do'konlarga to'liq xizmat kaliti berilmaydi:
  // har do'kon faqat o'z bo'limiga (shops/<id>) kira oladigan token oladi. Baza qoidalari README'da.
  const serviceAccount = (() => {
    let raw = String(process.env.FIREBASE_SERVICE_ACCOUNT || '').trim();
    if (!raw) return null;
    try {
      if (!raw.startsWith('{')) raw = Buffer.from(raw, 'base64').toString('utf8');
      const sa = JSON.parse(raw);
      if (!sa.client_email || !sa.private_key) return null;
      sa.private_key = String(sa.private_key).replace(/\\n/g, '\n');
      return sa;
    } catch (e) { return null; }
  })();
  const SCOPED_DB = process.env.PLATFORM_SCOPED_DB === '1' && !!serviceAccount && !!process.env.FIREBASE_WEB_API_KEY;
  if (process.env.PLATFORM_SCOPED_DB === '1' && !SCOPED_DB) console.warn('⚠️ PLATFORM_SCOPED_DB=1, lekin FIREBASE_SERVICE_ACCOUNT yoki FIREBASE_WEB_API_KEY yo\'q — do\'konlar to\'liq kalit bilan ishlaydi');
  function mintCustomToken(shopId) {
    const now = Math.floor(Date.now() / 1000);
    const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
    const unsigned = `${b64({ alg: 'RS256', typ: 'JWT' })}.${b64({
      iss: serviceAccount.client_email, sub: serviceAccount.client_email,
      aud: 'https://identitytoolkit.googleapis.com/google.identity.identitytoolkit.v1.IdentityToolkit',
      iat: now, exp: now + 3600, uid: `shop-${shopId}`, claims: { shop: shopId },
    })}`;
    const sig = crypto.createSign('RSA-SHA256').update(unsigned).sign(serviceAccount.private_key).toString('base64url');
    return `${unsigned}.${sig}`;
  }

  const KEEP_ENV = ['PATH', 'HOME', 'NODE_ENV', 'TZ', 'LANG', 'RAILWAY_ENVIRONMENT', 'RAILWAY_ENVIRONMENT_ID', 'RAILWAY_PROJECT_ID',
    'RAILWAY_SERVICE_ID', 'FIREBASE_SERVICE_ACCOUNT', 'FIREBASE_DB_URL', 'TELEGRAM_API_URL', 'TELEGRAM_API_ID', 'TELEGRAM_API_HASH'];
  function childEnv(s, port) {
    const env = {};
    for (const k of KEEP_ENV) if (process.env[k] !== undefined) env[k] = process.env[k];
    if (SCOPED_DB) {
      delete env.FIREBASE_SERVICE_ACCOUNT;
      Object.assign(env, { FIREBASE_SCOPED: '1', FIREBASE_WEB_API_KEY: process.env.FIREBASE_WEB_API_KEY });
    }
    // Asosiy do'konning kalitlari (bot, karta, AI, BTS, to'lov kanali) do'konlarga o'tmaydi
    Object.assign(env, {
      SHOP_ID: s.id, SHOP_NAME: s.name, SHOP_PLAN: s.plan, SHOP_DESC: s.desc || '', SHOP_CONTACT: s.contact || '', SHOP_LOGO: logoUrl(s),
      PORT: String(port), BOT_TOKEN: decrypt(s.tokenEnc), ADMIN_IDS: String(s.ownerId),
      CARD_NUMBER: s.cardNumber || '', CARD_OWNER: s.cardOwner || '',
      APP_URL: `${appUrl().replace(/\/$/, '')}/s/${s.id}/`,
      // Do'kon jarayonining maxfiy kaliti do'konga bir marta beriladi va o'zgarmaydi (yordamchi sessiyasi ochilib turishi uchun)
      SESSION_SECRET: s.secret ? decrypt(s.secret) : crypto.createHmac('sha256', baseSecret).update('shop:' + s.id).digest('hex'),
      PLATFORM_BOT: (deps.getMainBotUsername && deps.getMainBotUsername()) || '',
    });
    if (process.env.PLATFORM_SHARE_AI_KEY === '1' && process.env.GEMINI_API_KEY) env.GEMINI_API_KEY = process.env.GEMINI_API_KEY;
    if (volumeDir) env.RAILWAY_VOLUME_MOUNT_PATH = path.join(volumeDir, 'shops', s.id);
    else {
      env.SHOP_LOCAL_DIR = path.join(__dirname, 'data', 'shops', s.id);
      fs.mkdirSync(env.SHOP_LOCAL_DIR, { recursive: true });
    }
    return env;
  }
  async function start(id) {
    const s = shops.get(id);
    if (!s || !isActive(s) || procs.has(id)) return;
    let port;
    try { port = await freePort(); } catch (e) { console.error(`🏪 ${id}: port topilmadi`, e.message); return; }
    if (procs.has(id)) return;
    let env;
    try { env = childEnv(s, port); } catch (e) {
      console.error(`🏪 ${id}: ishga tushirib bo'lmadi (token ochilmadi):`, e.message);
      await saveShop(id, { lastError: "Bot tokenini o'qib bo'lmadi (PLATFORM_SECRET/SESSION_SECRET o'zgargan bo'lishi mumkin)" });
      return;
    }
    const entry = { child: null, port, ready: false, stopping: false, crashes: procs.get(id)?.crashes || [] };
    const child = fork(path.join(__dirname, 'server.js'), [], {
      env, stdio: ['ignore', 'pipe', 'pipe', 'ipc'], execArgv: ['--max-old-space-size=320'],
    });
    entry.child = child;
    procs.set(id, entry);
    const pipeLog = (stream, fn) => {
      let buf = '';
      stream.on('data', (d) => {
        buf += d;
        let i;
        while ((i = buf.indexOf('\n')) >= 0) { const line = buf.slice(0, i); buf = buf.slice(i + 1); if (line.trim()) fn(`[🏪 ${id}] ${line}`.slice(0, 600)); }
      });
    };
    pipeLog(child.stdout, console.log);
    pipeLog(child.stderr, console.error);
    child.on('message', (m) => {
      if (m && m.type === 'ready') { entry.ready = true; console.log(`🏪 ${id}: ishga tushdi (port ${port})`); }
      // Cheklangan baza kaliti: faqat shu do'kon uchun (id jarayonga bog'langan, do'kon o'zi tanlay olmaydi)
      if (m && m.type === 'fbCustomToken' && SCOPED_DB) {
        let reply;
        try { reply = { type: 'fbCustomToken', id: m.id, token: mintCustomToken(id) }; } catch (e) { reply = { type: 'fbCustomToken', id: m.id, error: e.message }; }
        try { child.send(reply); } catch (_) {}
      }
    });
    child.on('exit', (code, sig) => {
      if (procs.get(id) !== entry) return;
      procs.delete(id);
      if (entry.stopping) return;
      // Kutilmagan to'xtash: qayta ishga tushiramiz, tez-tez qulasa — to'xtatib, bosh adminga xabar
      const now = Date.now();
      const crashes = entry.crashes.filter(t => now - t < 15 * 60e3).concat(now);
      console.error(`🏪 ${id}: jarayon to'xtadi (code ${code}, ${sig || ''}), ${crashes.length}-marta`);
      if (crashes.length >= 5) {
        saveShop(id, { lastError: `Jarayon 15 daqiqada ${crashes.length} marta to'xtadi — qayta ishga tushirilmadi` }).catch(() => {});
        notifySuper(`⚠️ <b>${escHtml(shops.get(id)?.name || id)}</b> do'koni ishlamayapti: jarayon qayta-qayta to'xtadi. Admin panel → Do'konlar → qayta ishga tushiring.`);
        return;
      }
      procs.set(id, { child: null, port: 0, ready: false, stopping: false, crashes, pendingRestart: true });
      setTimeout(() => { if (procs.get(id)?.pendingRestart) { procs.delete(id); start(id).catch(() => {}); } }, Math.min(120e3, 5000 * crashes.length));
    });
  }
  function stop(id) {
    const e = procs.get(id);
    if (!e) return;
    e.stopping = true;
    procs.delete(id);
    if (e.child) {
      e.child.kill('SIGTERM');
      setTimeout(() => { try { e.child.kill('SIGKILL'); } catch (_) {} }, 5000).unref();
    }
  }
  async function restart(id) { stop(id); await new Promise(r => setTimeout(r, 1500)); await start(id); }
  function stopAll() { for (const id of [...procs.keys()]) stop(id); }
  process.on('exit', () => { for (const e of procs.values()) { try { e.child && e.child.kill('SIGKILL'); } catch (_) {} } });
  for (const sig of ['SIGTERM', 'SIGINT']) process.once(sig, () => { stopAll(); setTimeout(() => process.exit(0), 300); });

  // ----- So'rovlarni do'kon jarayoniga yo'naltirish -----
  function shopTarget(req) {
    const m = req.url.match(/^\/s\/([a-z0-9][a-z0-9-]{2,40})(\/|\?|$)/);
    if (m) return { id: m[1], strip: true, bare: m[2] !== '/' };
    const h = String(req.headers['x-shop-id'] || '');
    if (h && ID_RE.test(h)) return { id: h, strip: false };
    // <img src="/api/..."> kabi so'rovlar: sahifa manzilidan (Referer) aniqlaymiz
    // Do'kon logotipi har doim platformaning o'zidan beriladi (do'kon sahifasidan so'ralsa ham)
    if (req.url.startsWith('/api/') && !req.url.startsWith('/api/platform/logo/')) {
      const ref = String(req.headers.referer || '');
      const r = ref.match(/^https?:\/\/([^/]+)\/s\/([a-z0-9][a-z0-9-]{2,40})\//);
      if (r && r[1] === req.headers.host) return { id: r[2], strip: false };
    }
    return null;
  }
  function page(res, status, title, text, { refresh = 0 } = {}) {
    res.status(status).set('Content-Type', 'text/html; charset=utf-8').set('Cache-Control', 'no-store').send(`<!doctype html><html lang="uz"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">${refresh ? `<meta http-equiv="refresh" content="${refresh}">` : ''}<title>${escHtml(title)}</title>
<style>body{margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;background:#0b0f1e;color:#e8ebff;font-family:system-ui,-apple-system,sans-serif;padding:24px;box-sizing:border-box;text-align:center}.c{max-width:360px}.i{font-size:46px;margin-bottom:12px}h1{font-size:20px;margin:0 0 8px}p{color:#a3abd0;font-size:14px;line-height:1.5;margin:0}</style></head>
<body><div class="c"><div class="i">${status === 503 ? '⏳' : '🏪'}</div><h1>${escHtml(title)}</h1><p>${escHtml(text)}</p></div></body></html>`);
  }
  function proxy(req, res, next) {
    const t = shopTarget(req);
    if (!t) return next();
    const isApi = /^\/(s\/[^/]+\/)?api\//.test(req.url);
    if (t.strip && t.bare) {
      const q = req.url.indexOf('?');
      return res.redirect(301, `/s/${t.id}/${q >= 0 ? req.url.slice(q) : ''}`);
    }
    const s = shops.get(t.id);
    if (!s || s.status === 'deleted') return isApi ? res.status(404).json({ error: "Do'kon topilmadi" }) : page(res, 404, "Do'kon topilmadi", "Bu manzilda do'kon yo'q yoki o'chirilgan.");
    // Obuna to'lovi oynasi uchun (do'kon to'xtagan bo'lsa ham ishlaydi): /s/<id>/__platform/sub | invoice
    const pm = t.strip && req.url.slice(`/s/${t.id}`.length).match(/^\/__platform\/(sub|invoice)(\?|$)/);
    if (pm) return handleSub(req, res, s, pm[1]).catch(e => { console.error('Obuna oynasi xatosi:', e); if (!res.headersSent) res.status(500).json({ error: 'Xatolik, qayta urining' }); });
    if (!isActive(s)) {
      if (isApi) return res.status(402).json({ error: "Do'kon vaqtincha ishlamayapti" });
      // To'xtagan do'kon: egasiga — to'lov oynasi, mijozlarga — "vaqtincha ishlamayapti"
      if (s.status !== 'suspended' && req.method === 'GET') return payPage(res, s);
      return page(res, 402, `${s.name} vaqtincha ishlamayapti`, "Do'kon egasi tez orada uni qayta ochadi. Keyinroq kiring.");
    }
    const e = procs.get(t.id);
    if (!e || !e.ready) {
      if (!e) start(t.id).catch(() => {});
      return isApi ? res.status(503).json({ error: "Do'kon ishga tushmoqda, bir necha soniyadan keyin qayta urining" })
        : page(res, 503, "Do'kon ochilmoqda…", "Bir necha soniya kuting — sahifa o'zi yangilanadi.", { refresh: 4 });
    }
    const target = t.strip ? (req.url.slice(`/s/${t.id}`.length) || '/') : req.url;
    const headers = { ...req.headers, 'x-forwarded-for': req.ip, 'x-forwarded-proto': req.protocol };
    delete headers['x-shop-id'];
    const preq = http.request({ host: '127.0.0.1', port: e.port, method: req.method, path: target, headers }, (pres) => {
      res.writeHead(pres.statusCode, pres.headers);
      pres.pipe(res);
    });
    preq.setTimeout(120e3, () => preq.destroy(new Error('timeout')));
    preq.on('error', (err) => {
      if (!res.headersSent) {
        if (isApi) res.status(502).json({ error: "Do'kon javob bermadi, qayta urining" });
        else page(res, 502, "Do'kon javob bermadi", 'Bir ozdan keyin qayta urining.', { refresh: 5 });
      } else res.end();
    });
    req.pipe(preq);
  }

  // ----- Obuna to'lovi oynasi (do'kon egasi uchun, do'konning o'z Mini App'ida) -----
  // Do'kon Mini App'i do'kon boti bilan ochiladi — initData o'sha bot tokeni bilan tekshiriladi
  function shopUserFromInitData(s, initData) {
    if (!initData || !s.tokenEnc) return null;
    let token;
    try { token = decrypt(s.tokenEnc); } catch (e) { return null; }
    try {
      const p = new URLSearchParams(initData);
      const hash = String(p.get('hash') || '');
      p.delete('hash');
      const dcs = [...p.keys()].sort().map(k => `${k}=${p.get(k)}`).join('\n');
      const key = crypto.createHmac('sha256', 'WebAppData').update(token).digest();
      const gen = Buffer.from(crypto.createHmac('sha256', key).update(dcs).digest('hex'), 'hex');
      const got = Buffer.from(hash, 'hex');
      if (gen.length !== got.length || !crypto.timingSafeEqual(gen, got)) return null;
      if (Date.now() - Number(p.get('auth_date')) * 1000 > 48 * 3600e3) return null;
      const u = JSON.parse(p.get('user') || '{}');
      return u && u.id ? u : null;
    } catch (e) { return null; }
  }
  function readJson(req, limit = 8192) {
    return new Promise((resolve) => {
      let b = '';
      req.on('data', (c) => { b += c; if (b.length > limit) req.destroy(); });
      req.on('end', () => { try { resolve(JSON.parse(b || '{}')); } catch (e) { resolve({}); } });
      req.on('error', () => resolve({}));
    });
  }
  async function subInfo(s) {
    const invoices = (await firebaseGet('platform/invoices').catch(() => null)) || {};
    const pend = Object.entries(invoices).find(([, i]) => i && i.shopId === s.id && i.status === 'pending' && Date.now() - i.createdAt < 3 * DAY);
    const exp = expiresAt(s);
    const everPaid = Number(s.paidUntil) > 0;
    return {
      owner: true, shop: publicShop(s), now: Date.now(),
      dueSoon: exp - Date.now() < DAY, expired: !isActive(s), suspended: s.status === 'suspended',
      deleteAt: exp + (everPaid ? DELETE_AFTER_DAYS.paid : DELETE_AFTER_DAYS.trial) * DAY,
      plans: Object.entries(PLANS).map(([k, v]) => ({ id: k, name: v.name, price: prices[k] })), months: MONTHS,
      pendingInvoice: pend ? { id: pend[0], ...pend[1], planName: PLANS[pend[1].plan]?.name, card: getCard() } : null,
    };
  }
  async function handleSub(req, res, s, kind) {
    res.set('Cache-Control', 'no-store');
    const u = shopUserFromInitData(s, String(req.headers['x-telegram-init-data'] || ''));
    if (!u || String(u.id) !== String(s.ownerId)) return res.status(403).json({ owner: false });
    if (kind === 'sub') return res.json(await subInfo(s));
    if (req.method !== 'POST') return res.status(405).json({ error: 'POST' });
    if (s.status === 'suspended') return res.status(400).json({ error: "Do'kon platforma tomonidan to'xtatilgan" });
    const r = await createInvoice({ id: s.ownerId }, s.id, await readJson(req));
    if (r.error) return res.status(400).json(r);
    res.json(r);
  }
  function payPage(res, s) {
    res.status(402).set('Content-Type', 'text/html; charset=utf-8').set('Cache-Control', 'no-store').send(`<!doctype html><html lang="uz"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1,maximum-scale=1"><title>${escHtml(s.name)}</title>
<script src="https://telegram.org/js/telegram-web-app.js"></script><script src="/sub-pay.js"></script>
<style>body{margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;background:#0b0f1e;color:#e8ebff;font-family:system-ui,-apple-system,sans-serif;padding:24px;box-sizing:border-box;text-align:center}.c{max-width:360px}.i{font-size:46px;margin-bottom:12px}h1{font-size:20px;margin:0 0 8px}p{color:#a3abd0;font-size:14px;line-height:1.5;margin:0}</style></head>
<body><div class="c"><div class="i">🏪</div><h1>${escHtml(s.name)} vaqtincha ishlamayapti</h1><p>Do'kon egasi tez orada uni qayta ochadi. Keyinroq kiring.</p></div>
<script>try{Telegram.WebApp.ready();Telegram.WebApp.expand()}catch(e){}SubPay.auto({ base: '/s/${s.id}', expiredPage: true });</script></body></html>`);
  }
  // Egasiga xabar: avval do'konning o'z botidan ("To'lash" tugmasi do'kon Mini App'ida to'lov oynasini ochadi),
  // bo'lmasa asosiy botdan (tugma asosiy Mini App'dagi "Mening do'konim"ni ochadi)
  async function notifyOwner(s, html, { pay = false, silent = false } = {}) {
    const base = appUrl().replace(/\/$/, '');
    try {
      const token = decrypt(s.tokenEnc);
      await tg(token, 'sendMessage', {
        chat_id: String(s.ownerId), text: html, parse_mode: 'HTML', disable_web_page_preview: true, disable_notification: silent,
        ...(pay ? { reply_markup: { inline_keyboard: [[{ text: "💳 Tarifni to'lash", web_app: { url: `${base}/s/${s.id}/?pay=1` } }]] } } : {}),
      });
      return true;
    } catch (e) { /* egasi do'kon botini ishga tushirmagan yoki token yo'q */ }
    const bot = getBot();
    if (!bot) return false;
    return bot.sendMessage(String(s.ownerId), html, {
      parse_mode: 'HTML', disable_web_page_preview: true, disable_notification: silent,
      ...(pay ? { reply_markup: { inline_keyboard: [[{ text: "💳 Tarifni to'lash", web_app: { url: `${base}/?shopPay=1` } }]] } } : {}),
    }).then(() => true).catch(() => false);
  }
  // Toshkent vaqti bilan 23:00–08:00 — tun: eslatmalar ovozsiz
  const isNight = () => { const h = (new Date().getUTCHours() + 5) % 24; return h >= 23 || h < 8; };
  // Toshkent vaqti (UTC+5, yozgi vaqt yo'q): "13:39" va "26-oktabr"
  const MON = ['yanvar', 'fevral', 'mart', 'aprel', 'may', 'iyun', 'iyul', 'avgust', 'sentabr', 'oktabr', 'noyabr', 'dekabr'];
  const tash = (ts) => new Date(Number(ts) + 5 * 3600e3);
  const tashTime = (ts) => { const d = tash(ts); return `${String(d.getUTCHours()).padStart(2, '0')}:${String(d.getUTCMinutes()).padStart(2, '0')}`; };
  const tashDate = (ts) => { const d = tash(ts); return `${d.getUTCDate()}-${MON[d.getUTCMonth()]}`; };

  // ----- Telegram -----
  async function tg(token, method, params) {
    const r = await fetch(`${tgApi}/bot${token}/${method}`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(params || {}), signal: AbortSignal.timeout(15000),
    });
    const d = await r.json().catch(() => ({}));
    if (!d.ok) throw new Error(d.description || `HTTP ${r.status}`);
    return d.result;
  }
  function notifyUser(uid, html) {
    const bot = getBot();
    if (!bot || !uid) return Promise.resolve(false);
    return bot.sendMessage(String(uid), html, { parse_mode: 'HTML', disable_web_page_preview: true }).then(() => true).catch(() => false);
  }
  function notifySuper(html) { for (const id of getAdminIds()) notifyUser(id, html); }
  const som = (n) => Math.round(Number(n) || 0).toLocaleString('ru-RU').replace(/,/g, ' ');

  // ----- Do'kon logotipi: ochishda yuklanadi (kichik kvadrat rasm), alohida saqlanadi va /api/platform/logo/<id> dan beriladi -----
  const LOGO_MAX = 220 * 1024;
  const logoCache = new Map();
  function parseLogo(v) {
    if (!v) return null;
    const m = /^data:image\/(png|jpeg|webp);base64,([A-Za-z0-9+/=]+)$/.exec(String(v));
    if (!m) return { error: "Logotip rasmini qayta tanlang (PNG, JPG yoki WEBP)" };
    const buf = Buffer.from(m[2], 'base64');
    if (!buf.length || buf.length > LOGO_MAX) return { error: 'Logotip juda katta — boshqa rasm tanlang' };
    const isPng = buf.slice(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
    const isJpg = buf[0] === 0xff && buf[1] === 0xd8;
    const isWebp = buf.slice(0, 4).toString() === 'RIFF' && buf.slice(8, 12).toString() === 'WEBP';
    if (!(isPng || isJpg || isWebp)) return { error: "Logotip rasm fayli emas" };
    return { type: isPng ? 'image/png' : isJpg ? 'image/jpeg' : 'image/webp', data: m[2], v: Date.now().toString(36) };
  }
  async function saveLogo(id, logo) {
    await firebasePatch(`platform/logos/${id}`, { type: logo.type, data: logo.data, v: logo.v });
    logoCache.set(id, { type: logo.type, buf: Buffer.from(logo.data, 'base64'), v: logo.v });
  }
  async function getLogo(id) {
    if (logoCache.has(id)) return logoCache.get(id);
    const r = await firebaseGet(`platform/logos/${id}`).catch(() => null);
    const out = r && r.data ? { type: r.type || 'image/png', buf: Buffer.from(r.data, 'base64'), v: r.v } : null;
    logoCache.set(id, out);
    return out;
  }
  const logoUrl = (s) => s && s.logoV ? `/api/platform/logo/${s.id}?v=${s.logoV}` : '';

  // ----- Do'kon ochish -----
  const creating = new Set();
  async function createShop(user, body) {
    const uid = String(user.id);
    const name = String(body.name || '').trim().replace(/\s+/g, ' ');
    const desc = String(body.desc || '').trim().replace(/\s+/g, ' ').slice(0, 120);
    const token = String(body.botToken || '').trim();
    const cardNumber = String(body.cardNumber || '').replace(/\D/g, '');
    const cardOwner = String(body.cardOwner || '').trim().replace(/\s+/g, ' ');
    const contact = String(body.contact || '').trim().replace(/^@/, '').slice(0, 40);
    const plan = PLANS[body.plan] ? body.plan : 'start';
    const logo = parseLogo(body.logo);
    if (logo && logo.error) return logo;
    if (name.length < 2 || name.length > 40) return { error: "Do'kon nomi 2–40 belgi bo'lsin" };
    if (/[<>]/.test(name + desc + cardOwner)) return { error: "Matnda < > belgilari bo'lmasin" };
    if (!/^\d{6,12}:[A-Za-z0-9_-]{30,}$/.test(token)) return { error: "Bot tokeni noto'g'ri. @BotFather bergan tokenni to'liq nusxalang" };
    if (cardNumber.length !== 16) return { error: "Karta raqami 16 ta raqamdan iborat bo'lsin" };
    if (cardOwner.length < 3 || cardOwner.length > 60) return { error: 'Karta egasining ismini yozing' };
    if (contact && !/^[A-Za-z0-9_]{4,32}$/.test(contact)) return { error: "Telegram username noto'g'ri (masalan: dokon_admin)" };
    const mine = [...shops.values()].filter(s => String(s.ownerId) === uid && s.status !== 'deleted');
    if (mine.length && !isSuper(uid)) return { error: "Sizda allaqachon do'kon bor. Hozircha bitta foydalanuvchiga bitta do'kon." };
    if ([...shops.values()].filter(s => s.status !== 'deleted').length >= maxShops) return { error: "Hozircha yangi do'kon ochib bo'lmaydi — joylar to'lgan. Keyinroq urinib ko'ring." };
    if (creating.has(uid)) return { error: "Do'kon ochilmoqda, kuting" };
    creating.add(uid);
    try {
      let me;
      try { me = await tg(token, 'getMe'); } catch (e) { return { error: `Bot tokeni ishlamadi: ${e.message}` }; }
      if (!me || !me.is_bot || !me.username) return { error: 'Bu token botga tegishli emas' };
      const mainTok = String(deps.getMainBotToken ? deps.getMainBotToken() : '');
      if (mainTok && mainTok.split(':')[0] === String(me.id)) return { error: "Bu asosiy do'kon boti — o'zingiz uchun yangi bot yarating" };
      if ([...shops.values()].some(s => String(s.botId) === String(me.id) && s.status !== 'deleted')) return { error: "Bu bot boshqa do'konga ulangan" };
      const id = String(me.username).toLowerCase().replace(/_/g, '-').replace(/[^a-z0-9-]/g, '').slice(0, 40);
      if (!ID_RE.test(id)) return { error: "Bot username'idan manzil yasab bo'lmadi" };
      if (shops.has(id) && shops.get(id).status !== 'deleted') return { error: "Bu bot allaqachon ro'yxatda" };
      // Boshqa joyda webhook o'rnatilgan bo'lsa, bot xabarlarni olmaydi — o'chiramiz
      await tg(token, 'deleteWebhook', { drop_pending_updates: false }).catch(() => {});
      const now = Date.now();
      const shop = {
        name, desc, botUsername: me.username, botId: String(me.id), tokenEnc: encrypt(token), secret: encrypt(crypto.randomBytes(32).toString('hex')),
        ownerId: uid, ownerName: [user.first_name, user.last_name].filter(Boolean).join(' ').slice(0, 80), ownerUsername: user.username || '',
        contact: contact || user.username || '', cardNumber: cardNumber.replace(/(\d{4})(?=\d)/g, '$1 '), cardOwner,
        plan, status: 'trial', trialEndsAt: now + TRIAL_DAYS * DAY, paidUntil: 0, createdAt: now, lastError: '',
      };
      if (logo) { await saveLogo(id, logo); shop.logoV = logo.v; }
      await saveShop(id, shop);
      await start(id);
      const ps = publicShop(shops.get(id));
      notifySuper(`🆕 <b>Yangi do'kon ochildi</b>\n🏪 ${escHtml(name)} — @${escHtml(me.username)}\n👤 ${escHtml(shop.ownerName)}${shop.ownerUsername ? ` (@${escHtml(shop.ownerUsername)})` : ''}\n📦 Tarif: ${PLANS[plan].name} · ${TRIAL_DAYS} kun bepul`);
      notifyUser(uid, `🎉 <b>${escHtml(name)}</b> do'koningiz ochildi!\n\n1) @${escHtml(me.username)} botini oching va /start bosing\n2) /admin — admin panel: mahsulot qo'shing\n3) Do'kon havolasini mijozlarga ulashing\n\n🎁 ${TRIAL_DAYS} kun bepul. Tarif: <b>${PLANS[plan].name}</b>`);
      return { ok: true, shop: ps };
    } finally {
      creating.delete(uid);
    }
  }

  // ----- Obuna to'lovi (hisob-faktura) -----
  async function createInvoice(user, shopId, body) {
    const s = shops.get(shopId);
    if (!s || String(s.ownerId) !== String(user.id)) return { error: "Do'kon topilmadi" };
    const plan = PLANS[body.plan] ? body.plan : s.plan;
    const months = MONTHS.includes(Number(body.months)) ? Number(body.months) : 1;
    const base = prices[plan] * months;
    const invoices = (await firebaseGet('platform/invoices')) || {};
    const now = Date.now();
    // Avvalgi to'lanmagan hisob shu do'kon uchun bekor qilinadi
    for (const [iid, inv] of Object.entries(invoices)) {
      if (inv && inv.shopId === shopId && inv.status === 'pending') await firebasePatch(`platform/invoices/${iid}`, { status: 'replaced' });
    }
    const taken = new Set([
      ...Object.values(invoices).filter(i => i && i.status === 'pending' && now - (i.createdAt || 0) < 3 * DAY).map(i => Math.round(i.amount)),
      ...((await getPendingOrderTotals().catch(() => [])) || []).map(Math.round),
    ]);
    let amount = 0;
    for (let i = 0; i < 300; i++) {
      const a = base + 1 + crypto.randomInt(999);
      if (!taken.has(a)) { amount = a; break; }
    }
    if (!amount) return { error: "Hozir hisob yaratib bo'lmadi, birozdan keyin urining" };
    const iid = `inv${now.toString(36)}${crypto.randomBytes(2).toString('hex')}`;
    const inv = { shopId, plan, months, amount, status: 'pending', createdAt: now, ownerId: String(user.id) };
    await firebasePatch(`platform/invoices/${iid}`, inv);
    const card = getCard();
    return { ok: true, invoice: { id: iid, ...inv, planName: PLANS[plan].name, card } };
  }
  async function confirmInvoice(iid, source) {
    const inv = await firebaseGet(`platform/invoices/${iid}`);
    if (!inv || inv.status !== 'pending') return { error: 'Hisob topilmadi yoki allaqachon yopilgan' };
    const s = shops.get(inv.shopId);
    if (!s || s.status === 'deleted') return { error: "Do'kon topilmadi yoki o'chirilgan" };
    const now = Date.now();
    const from = Math.max(now, Number(s.paidUntil) || 0, Number(s.trialEndsAt) || 0);
    const paidUntil = from + inv.months * 30 * DAY;
    const planChanged = inv.plan !== s.plan;
    await firebasePatch(`platform/invoices/${iid}`, { status: 'paid', paidAt: now, paidVia: source || 'admin' });
    await saveShop(inv.shopId, { plan: inv.plan, paidUntil, status: s.status === 'suspended' ? 'suspended' : 'active', lastError: '' });
    if (planChanged || !procs.has(inv.shopId)) restart(inv.shopId).catch(() => {});
    const until = new Date(paidUntil).toLocaleDateString('uz-UZ', { timeZone: 'Asia/Tashkent' });
    notifyUser(s.ownerId, `✅ <b>To'lov qabul qilindi!</b>\n🏪 ${escHtml(s.name)} — ${PLANS[inv.plan].name} tarifi\n📅 ${until} gacha faol. Rahmat! 💜`);
    notifySuper(`💰 Obuna to'landi: <b>${escHtml(s.name)}</b> — ${PLANS[inv.plan].name}, ${inv.months} oy, ${som(inv.amount)} so'm (${escHtml(source || 'admin')})`);
    return { ok: true, paidUntil };
  }
  // Asosiy do'konning to'lov kuzatuvidan: summa bitta kutilayotgan hisobga to'liq mos kelsa — tasdiqlaymiz
  async function matchInvoices(amounts, source) {
    if (!amounts || !amounts.size) return [];
    const invoices = (await firebaseGet('platform/invoices')) || {};
    const now = Date.now();
    const hits = Object.entries(invoices).filter(([, i]) => i && i.status === 'pending' && now - (i.createdAt || 0) < 7 * DAY
      && shops.get(i.shopId) && shops.get(i.shopId).status !== 'deleted' && amounts.has(String(Math.round(i.amount))));
    if (hits.length !== 1) {
      if (hits.length > 1) notifySuper(`⚠️ To'lov bir nechta obuna hisobiga mos keldi — qo'lda tasdiqlang (Admin → Do'konlar).`);
      return [];
    }
    const [iid, inv] = hits[0];
    const r = await confirmInvoice(iid, source);
    if (r.error) return [];
    const s = shops.get(inv.shopId);
    return [{ id: iid, orderNum: `Obuna: ${s ? s.name : inv.shopId}`, total: inv.amount, userName: s ? s.ownerName : '' }];
  }

  // ----- Muddat kuzatuvi -----
  // Do'konni butunlay o'chirish: jarayon, ro'yxatdagi token, bazadagi va diskdagi ma'lumotlar
  async function purgeShop(id, reason) {
    const s = shops.get(id);
    if (!s) return;
    stop(id);
    await saveShop(id, { status: 'deleted', tokenEnc: null, secret: null, deletedAt: Date.now(), deleteReason: reason || '' });
    await firebaseDelete(`shops/${id}`).catch(e => console.warn(`🏪 ${id}: bazadan o'chirishda xato:`, e.message));
    await firebaseDelete(`platform/logos/${id}`).catch(() => {}); logoCache.delete(id);
    const dir = volumeDir ? path.join(volumeDir, 'shops', id) : path.join(__dirname, 'data', 'shops', id);
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch (e) { /* yo'q bo'lsa */ }
    const invoices = (await firebaseGet('platform/invoices').catch(() => null)) || {};
    for (const [iid, inv] of Object.entries(invoices)) {
      if (inv && inv.shopId === id && inv.status === 'pending') await firebasePatch(`platform/invoices/${iid}`, { status: 'cancelled' }).catch(() => {});
    }
    console.log(`🏪 ${id}: o'chirildi (${reason || 'admin'})`);
  }

  async function sweep() {
    const now = Date.now();
    for (const s of [...shops.values()]) {
      if (s.status === 'deleted' || s.status === 'suspended') continue;
      const exp = expiresAt(s);
      if (now >= exp) {
        const everPaid = Number(s.paidUntil) > 0;
        const graceDays = everPaid ? DELETE_AFTER_DAYS.paid : DELETE_AFTER_DAYS.trial;
        const deleteAt = exp + graceDays * DAY;
        const deleteDate = tashDate(deleteAt);
        if (s.status !== 'expired') {
          await saveShop(s.id, { status: 'expired' });
          stop(s.id);
          notifyOwner(s, `⏰ <b>${escHtml(s.name)}</b> do'konining ${everPaid ? 'obunasi' : 'bepul sinov muddati'} tugadi — do'kon to'xtatildi, mijozlar uni ocha olmaydi.\n\n⚠️ <b>${deleteDate}</b> gacha to'lov qilinmasa, do'kon va barcha ma'lumotlari (mahsulotlar, buyurtmalar) <b>butunlay o'chiriladi</b>.\n\nTo'lasangiz, do'kon avvalgidek ishlayveradi 👇`, { pay: true, silent: isNight() });
          notifySuper(`⏰ Muddati tugadi: <b>${escHtml(s.name)}</b> (@${escHtml(s.botUsername || '')}) — to'lanmasa ${deleteDate} da o'chiriladi`);
        } else if (now >= deleteAt) {
          await purgeShop(s.id, everPaid ? "obuna to'lanmadi" : "bepul sinovdan keyin to'lanmadi");
          notifyUser(s.ownerId, `🗑 <b>${escHtml(s.name)}</b> do'koni to'lov qilinmagani uchun o'chirildi. Xohlasangiz, istalgan vaqtda Mini App → Profil → Do'kon ochish orqali qaytadan ochishingiz mumkin.`);
          notifySuper(`🗑 To'lanmagani uchun o'chirildi: <b>${escHtml(s.name)}</b> (@${escHtml(s.botUsername || '')})`);
        } else if (deleteAt - now < DAY && s.deleteWarnedFor !== deleteAt) {
          await saveShop(s.id, { deleteWarnedFor: deleteAt });
          notifyOwner(s, `⚠️ <b>${escHtml(s.name)}</b>: ertaga do'kon va barcha ma'lumotlari butunlay o'chiriladi. Saqlab qolish uchun tarifni to'lang 👇`, { pay: true, silent: isNight() });
        }
        continue;
      }
      // Tugash kuni (oxirgi 24 soat) — 3 ta eslatma: 24, 8 va 1 soat qolganda. Kechikkan bo'lsa ham bittadan ortiq yubormaymiz.
      const left = exp - now;
      if (left < DAY) {
        const due = [DAY, 8 * 3600e3, 3600e3].filter(t => left <= t).length;
        const sent = s.dueRemind && s.dueRemind.exp === exp ? s.dueRemind.n : 0;
        if (due > sent) {
          await saveShop(s.id, { dueRemind: { exp, n: due } });
          const everPaid = Number(s.paidUntil) > 0;
          const what = everPaid ? 'obuna muddati' : 'bepul sinov muddati';
          const grace = everPaid ? DELETE_AFTER_DAYS.paid : DELETE_AFTER_DAYS.trial;
          const head = due === 1 ? `⏰ <b>${escHtml(s.name)}</b>: ${what} <b>bugun ${tashTime(exp)}</b> da tugaydi.`
            : due === 2 ? `⏳ <b>${escHtml(s.name)}</b>: ${what} tugashiga <b>${Math.max(1, Math.round(left / 3600e3))} soat</b> qoldi.`
            : `🚨 <b>${escHtml(s.name)}</b>: ${what} <b>1 soatdan keyin</b> tugaydi!`;
          notifyOwner(s, `${head}\n\nTarif to'lanmasa:\n• do'kon to'xtaydi — mijozlar uni ocha olmaydi va buyurtma bera olmaydi\n• bot xaridorlarga javob bermaydi\n• ${grace} kundan keyin do'kon va barcha ma'lumotlari (mahsulotlar, buyurtmalar) butunlay o'chiriladi\n\nTarif: <b>${PLANS[s.plan]?.name || s.plan}</b> — ${som(prices[s.plan])} so'm/oy. To'lasangiz, do'kon avvalgidek ishlayveradi 👇`, { pay: true, silent: isNight() });
        }
      }
      // Obunada qo'shimcha: 2 kun qolganda bitta eslatma
      if (Number(s.paidUntil) && left >= DAY && left < 2 * DAY && s.remindedFor !== exp) {
        await saveShop(s.id, { remindedFor: exp });
        const days = Math.max(1, Math.ceil((exp - now) / DAY));
        notifyOwner(s, `🔔 <b>${escHtml(s.name)}</b>: obuna muddati ${days} kundan keyin tugaydi. Do'kon to'xtab qolmasligi uchun tarifni to'lang 👇`, { pay: true, silent: isNight() });
      }
      if (!procs.has(s.id)) start(s.id).catch(() => {});
    }
  }

  // ----- API -----
  function mount(app, { apiRateLimiter, verifyAdmin }) {
    const json = require('express').json({ limit: '32kb' });
    const auth = (req, res) => { const u = userFromInitData(req); if (!u) res.status(401).json({ error: 'Telegram orqali kiring' }); return u; };

    app.get('/api/platform/info', apiRateLimiter, (req, res) => {
      res.json({
        trialDays: TRIAL_DAYS, months: MONTHS, deleteAfter: DELETE_AFTER_DAYS,
        plans: Object.entries(PLANS).map(([k, v]) => ({ id: k, name: v.name, price: prices[k], features: PLAN_FEATURES[k], productLimit: Number.isFinite(PLAN_LIMITS[k].products) ? PLAN_LIMITS[k].products : null })),
      });
    });
    app.get('/api/platform/my', apiRateLimiter, async (req, res) => {
      const u = auth(req, res); if (!u) return;
      const list = [...shops.values()].filter(s => String(s.ownerId) === String(u.id) && s.status !== 'deleted');
      const invoices = (await firebaseGet('platform/invoices').catch(() => null)) || {};
      res.json({
        shops: list.map(s => {
          const pend = Object.entries(invoices).find(([, i]) => i && i.shopId === s.id && i.status === 'pending' && Date.now() - i.createdAt < 3 * DAY);
          return { ...publicShop(s), pendingInvoice: pend ? { id: pend[0], ...pend[1], planName: PLANS[pend[1].plan]?.name, card: getCard() } : null };
        }),
      });
    });
    app.get('/api/platform/logo/:id', async (req, res) => {
      try {
        const id = String(req.params.id || '');
        if (!ID_RE.test(id) || !shops.has(id)) return res.status(404).end();
        const l = await getLogo(id);
        if (!l) return res.status(404).end();
        res.setHeader('Content-Type', l.type);
        res.setHeader('Cache-Control', 'public, max-age=2592000, immutable');
        res.setHeader('X-Content-Type-Options', 'nosniff');
        res.end(l.buf);
      } catch (e) { res.status(500).end(); }
    });
    app.post('/api/platform/shops', apiRateLimiter, require('express').json({ limit: '400kb' }), async (req, res) => {
      const u = auth(req, res); if (!u) return;
      try {
        const r = await createShop(u, req.body || {});
        if (r.error) return res.status(400).json(r);
        res.json(r);
      } catch (e) {
        console.error("Do'kon ochishda xato:", e);
        res.status(500).json({ error: "Do'kon ochishda xatolik, qayta urining" });
      }
    });
    app.post('/api/platform/my/:id/invoice', apiRateLimiter, json, async (req, res) => {
      const u = auth(req, res); if (!u) return;
      try {
        const r = await createInvoice(u, req.params.id, req.body || {});
        if (r.error) return res.status(400).json(r);
        res.json(r);
      } catch (e) { res.status(500).json({ error: "Hisob yaratib bo'lmadi" }); }
    });

    // Bosh admin
    app.get('/api/admin/platform', apiRateLimiter, verifyAdmin, async (req, res) => {
      const invoices = (await firebaseGet('platform/invoices').catch(() => null)) || {};
      res.json({
        prices, trialDays: TRIAL_DAYS, max: maxShops,
        shops: [...shops.values()].filter(s => s.status !== 'deleted').map(s => publicShop(s, { full: true })).sort((a, b) => b.createdAt - a.createdAt),
        invoices: Object.entries(invoices).filter(([, i]) => i && i.status === 'pending').map(([id, i]) => ({ id, ...i, shopName: shops.get(i.shopId)?.name || i.shopId, planName: PLANS[i.plan]?.name }))
          .sort((a, b) => b.createdAt - a.createdAt),
      });
    });
    app.post('/api/admin/platform/shops/:id/:action(extend|suspend|resume|restart|plan|delete)', apiRateLimiter, verifyAdmin, json, async (req, res) => {
      const { id, action } = req.params;
      const s = shops.get(id);
      if (!s || s.status === 'deleted') return res.status(404).json({ error: "Do'kon topilmadi" });
      try {
        if (action === 'extend') {
          const days = Math.max(1, Math.min(366, Math.round(Number(req.body?.days) || 30)));
          const from = Math.max(Date.now(), expiresAt(s));
          await saveShop(id, { paidUntil: from + days * DAY, status: 'active' });
          await start(id);
        } else if (action === 'suspend') {
          await saveShop(id, { status: 'suspended' }); stop(id);
        } else if (action === 'resume') {
          await saveShop(id, { status: Number(s.paidUntil) > Date.now() ? 'active' : 'trial', lastError: '' }); await start(id);
        } else if (action === 'restart') {
          await saveShop(id, { lastError: '' });
          const e = procs.get(id); if (e) e.crashes = [];
          if (e && e.pendingRestart) procs.delete(id);
          await restart(id);
        } else if (action === 'plan') {
          if (!PLANS[req.body?.plan]) return res.status(400).json({ error: "Tarif noto'g'ri" });
          await saveShop(id, { plan: req.body.plan }); await restart(id);
        } else if (action === 'delete') {
          if (req.body?.wipe === true) await purgeShop(id, 'admin');
          else { stop(id); await saveShop(id, { status: 'deleted', tokenEnc: null, secret: null, deletedAt: Date.now() }); }
        }
        res.json({ ok: true, shop: shops.get(id) ? publicShop(shops.get(id), { full: true }) : null });
      } catch (e) { res.status(500).json({ error: e.message }); }
    });
    app.post('/api/admin/platform/invoices/:iid/:action(confirm|reject)', apiRateLimiter, verifyAdmin, async (req, res) => {
      if (req.params.action === 'reject') {
        await firebasePatch(`platform/invoices/${req.params.iid}`, { status: 'rejected' });
        return res.json({ ok: true });
      }
      const r = await confirmInvoice(req.params.iid, 'admin');
      if (r.error) return res.status(400).json(r);
      res.json(r);
    });
    app.post('/api/admin/platform/prices', apiRateLimiter, verifyAdmin, json, async (req, res) => {
      const next = { ...prices };
      for (const k of Object.keys(PLANS)) {
        const v = Math.round(Number(req.body?.[k]));
        if (req.body?.[k] !== undefined) {
          if (!(v >= 10000 && v <= 100000000)) return res.status(400).json({ error: `${PLANS[k].name}: narx noto'g'ri` });
          next[k] = v;
        }
      }
      prices = next;
      await firebasePatch('platform/config', { prices });
      res.json({ ok: true, prices });
    });
  }

  async function init() {
    await load();
    // Do'konlarni birin-ketin ishga tushiramiz (server bir zumda ortiqcha yuklanmasin)
    let delay = 2000;
    for (const s of shops.values()) {
      if (isActive(s)) { setTimeout(() => start(s.id).catch(() => {}), delay); delay += 1500; }
    }
    setInterval(() => sweep().catch(e => console.warn('Platforma kuzatuvi:', e.message)), 10 * 60e3).unref();
    setTimeout(() => sweep().catch(() => {}), 60e3).unref();
    console.log(`🏪 Platforma: ${shops.size} ta do'kon ro'yxatda`);
  }

  return { init, proxy, mount, matchInvoices, stopAll, getPrices: () => ({ ...prices }), _internals: { shops, procs, publicShop, encrypt, decrypt, sweep } };
}

module.exports = { createPlatform };
