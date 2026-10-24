// ===== KARTA XABARLARINI KUZATISH (to'lovni avtomatik tasdiqlash) =====
// Do'kon egasi kartasi ulangan Telegram akkauntini ulaydi. Tizim shu akkauntda FAQAT bank botlari
// (@HUMOcardbot, @CardXabarBot) yuborgan xabarlarni o'qiydi: "kartaga pul tushdi" xabaridagi summa
// kutilayotgan buyurtma summasiga mos kelsa — buyurtma tasdiqlanadi. Boshqa chatlar o'qilmaydi.
// Sessiya bazada shifrlangan holda saqlanadi (SESSION_SECRET / Railway ID'lari asosidagi kalit).

const crypto = require('crypto');
const { TelegramClient, Api } = require('telegram');
const { StringSession } = require('telegram/sessions');
const { NewMessage } = require('telegram/events');
const { computeCheck } = require('telegram/Password');

const BANK_BOTS = ['HUMOcardbot', 'CardXabarBot'];
const BOT_INFO = {
  HUMOcardbot: { card: 'Humo', title: 'HUMO' },
  CardXabarBot: { card: 'Uzcard', title: 'CardXabar' },
};

function keys() {
  const railway = [process.env.RAILWAY_PROJECT_ID, process.env.RAILWAY_SERVICE_ID, process.env.RAILWAY_ENVIRONMENT_ID].filter(Boolean).join(':');
  return [...new Set([process.env.SESSION_SECRET, railway, 'techstore-local-paywatch'].filter(Boolean))]
    .map(s => crypto.createHash('sha256').update('paywatch:' + s).digest());
}
function encrypt(text) {
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv('aes-256-gcm', keys()[0], iv);
  const data = Buffer.concat([c.update(String(text), 'utf8'), c.final()]);
  return Buffer.concat([iv, c.getAuthTag(), data]).toString('base64');
}
function decrypt(b64) {
  const raw = Buffer.from(String(b64 || ''), 'base64');
  for (const key of keys()) {
    try {
      const d = crypto.createDecipheriv('aes-256-gcm', key, raw.subarray(0, 12));
      d.setAuthTag(raw.subarray(12, 28));
      return Buffer.concat([d.update(raw.subarray(28)), d.final()]).toString('utf8');
    } catch (e) { /* keyingi kalit */ }
  }
  return '';
}

function createPayWatch({ load, save, onPaymentText }) {
  let cfg = {};            // { apiId, apiHashEnc, phone, sessionEnc, account, lastSeen: { bot: msgId } }
  let client = null, pending = null;
  let state = 'disconnected', lastError = '';
  const bots = {};         // username -> { id, started, lastAt, lastText }
  const log = (m) => console.log(`💳 Karta kuzatuvi: ${m}`);

  const envApi = () => {
    const id = parseInt(process.env.TELEGRAM_API_ID || '', 10);
    const hash = String(process.env.TELEGRAM_API_HASH || '').trim();
    return id && /^[a-f0-9]{32}$/i.test(hash) ? { apiId: id, apiHash: hash } : null;
  };
  const apiCreds = () => envApi() || (cfg.apiId && cfg.apiHashEnc ? { apiId: Number(cfg.apiId), apiHash: decrypt(cfg.apiHashEnc) } : null);

  function newClient(session, { apiId, apiHash }) {
    const c = new TelegramClient(new StringSession(session || ''), Number(apiId), apiHash, {
      connectionRetries: 10, autoReconnect: true, deviceModel: 'Shop Payments', appVersion: '1.0',
    });
    c.setLogLevel('error');
    return c;
  }
  async function persist() { await save({ ...cfg }); }

  let seenTimer = null;
  function persistSeenSoon() {
    clearTimeout(seenTimer);
    seenTimer = setTimeout(() => persist().catch(() => {}), 5000);
  }

  async function handle(msg, username) {
    const text = msg.message || '';
    if (!text) return;
    const id = Number(msg.id) || 0;
    cfg.lastSeen = cfg.lastSeen || {};
    if (id && id <= (Number(cfg.lastSeen[username]) || 0)) return;
    if (id) { cfg.lastSeen[username] = id; persistSeenSoon(); }
    const b = bots[username] || (bots[username] = {});
    b.lastAt = (Number(msg.date) || 0) * 1000 || Date.now();
    b.lastText = text.slice(0, 160);
    b.started = true;
    try {
      const list = await onPaymentText(text, '@' + username, `pw:${username}:${id}`);
      if (list && list.length) log(`to'lov tasdiqlandi (@${username}): ${list.map(m => m.orderNum).join(', ')}`);
    } catch (e) {
      console.warn("💳 To'lovni tekshirishda xato:", e.message);
    }
  }

  async function onMessage(event) {
    try {
      const msg = event.message;
      if (!msg || !msg.isPrivate || msg.out) return;
      const sender = await msg.getSender();
      // Faqat haqiqiy bank botlari (Telegram username'i noyob — soxtalashtirib bo'lmaydi)
      if (!sender || !sender.bot) return;
      const username = BANK_BOTS.find(u => u.toLowerCase() === String(sender.username || '').toLowerCase());
      if (!username) return;
      await handle(msg, username);
    } catch (e) {
      console.warn('💳 Xabarni o\'qishda xato:', e.message);
    }
  }

  // Botlarda ro'yxatdan o'tilganini tekshirish + server o'chiq turgan paytdagi xabarlarni (oxirgi 24 soat) olish
  async function scanBots({ catchUp = false } = {}) {
    if (!client) return;
    for (const username of BANK_BOTS) {
      const b = bots[username] || (bots[username] = {});
      try {
        const msgs = await client.getMessages(username, { limit: catchUp ? 15 : 1 });
        b.started = msgs.length > 0;
        if (msgs[0]) { b.lastAt = (Number(msgs[0].date) || 0) * 1000; b.lastText = String(msgs[0].message || '').slice(0, 160); }
        if (catchUp) {
          const since = Date.now() / 1000 - 24 * 3600;
          const fresh = msgs.filter(m => !m.out && Number(m.date) > since).sort((a, c) => a.id - c.id);
          // Birinchi ulanishda eski xabarlarni to'lov deb olmaymiz — faqat belgilab qo'yamiz
          if (!(cfg.lastSeen && cfg.lastSeen[username])) {
            cfg.lastSeen = cfg.lastSeen || {};
            cfg.lastSeen[username] = msgs.length ? Math.max(...msgs.map(m => m.id)) : 0;
            persistSeenSoon();
          } else {
            for (const m of fresh) await handle(m, username);
          }
        }
        b.error = '';
      } catch (e) {
        b.started = false;
        b.error = e.errorMessage || e.message;
      }
    }
  }

  async function startListening(c) {
    client = c;
    client.addEventHandler(onMessage, new NewMessage({ incoming: true }));
    const me = await client.getMe();
    cfg.account = { id: String(me.id), name: [me.firstName, me.lastName].filter(Boolean).join(' '), username: me.username || '', phone: me.phone || cfg.phone || '' };
    state = 'connected';
    lastError = '';
    log(`ulandi: ${cfg.account.name}${cfg.account.username ? ' @' + cfg.account.username : ''}`);
    await scanBots({ catchUp: true });
  }

  async function init() {
    cfg = (await load().catch(() => null)) || {};
    const creds = apiCreds();
    const session = cfg.sessionEnc ? decrypt(cfg.sessionEnc) : '';
    if (!session || !creds) return;
    state = 'connecting';
    try {
      const c = newClient(session, creds);
      await c.connect();
      if (!(await c.checkAuthorization())) {
        state = 'error';
        lastError = "Sessiya tugagan yoki akkauntdan chiqarilgan — qayta ulang.";
        await c.disconnect().catch(() => {});
        return;
      }
      await startListening(c);
    } catch (e) {
      state = 'error';
      lastError = 'Ulanishda xato: ' + e.message;
    }
    // Har 30 daqiqada botlar holati va o'tkazib yuborilgan xabarlar
    setInterval(() => { if (client && state === 'connected') scanBots({ catchUp: true }).catch(() => {}); }, 30 * 60e3).unref?.();
  }

  async function sendCode({ phone, apiId, apiHash }) {
    phone = String(phone || '').replace(/[^\d+]/g, '');
    if (!/^\+?\d{9,15}$/.test(phone)) throw new Error("Telefon raqami noto'g'ri (masalan +998901234567)");
    if (client && state === 'connected') throw new Error('Avval joriy akkauntni uzing');
    let creds = envApi();
    if (!creds) {
      apiId = parseInt(apiId, 10);
      apiHash = String(apiHash || '').trim();
      if (!apiId || !/^[a-f0-9]{32}$/i.test(apiHash)) throw new Error("API ID va API Hash kerak (my.telegram.org → API development tools)");
      creds = { apiId, apiHash };
    }
    if (pending?.client) await pending.client.disconnect().catch(() => {});
    const c = newClient('', creds);
    await c.connect();
    let r;
    try { r = await c.sendCode(creds, phone); } catch (e) {
      await c.disconnect().catch(() => {});
      if (e.errorMessage === 'PHONE_NUMBER_INVALID') throw new Error("Telefon raqami noto'g'ri");
      if (/FLOOD/.test(e.errorMessage || '')) throw new Error("Juda ko'p urinish — birozdan keyin qayta urining");
      throw e;
    }
    pending = { client: c, creds, phone, phoneCodeHash: r.phoneCodeHash };
    state = 'awaiting_code';
    lastError = '';
    return { viaApp: r.isCodeViaApp };
  }
  async function finish() {
    const { client: c, creds, phone } = pending;
    cfg.sessionEnc = encrypt(c.session.save());
    cfg.phone = phone;
    if (!envApi()) { cfg.apiId = creds.apiId; cfg.apiHashEnc = encrypt(creds.apiHash); }
    cfg.lastSeen = {};
    pending = null;
    await startListening(c);
    await persist();
  }
  async function verifyCode(code) {
    if (!pending) throw new Error("Avval kod so'rang");
    const { client: c, phone, phoneCodeHash } = pending;
    try {
      const res = await c.invoke(new Api.auth.SignIn({ phoneNumber: phone, phoneCodeHash, phoneCode: String(code || '').replace(/\D/g, '') }));
      if (res instanceof Api.auth.AuthorizationSignUpRequired) throw new Error("Bu raqamda Telegram akkaunt yo'q");
    } catch (e) {
      if (e.errorMessage === 'SESSION_PASSWORD_NEEDED') {
        state = 'awaiting_password';
        let hint = '';
        try { hint = (await c.invoke(new Api.account.GetPassword())).hint || ''; } catch (_) {}
        return { needPassword: true, hint };
      }
      if (e.errorMessage === 'PHONE_CODE_INVALID') throw new Error("Kod noto'g'ri");
      if (e.errorMessage === 'PHONE_CODE_EXPIRED') throw new Error("Kod muddati tugagan, qaytadan so'rang");
      throw e;
    }
    await finish();
    return { connected: true };
  }
  async function verifyPassword(password) {
    if (!pending || state !== 'awaiting_password') throw new Error('Avval kodni kiriting');
    const c = pending.client;
    try {
      const pwd = await c.invoke(new Api.account.GetPassword());
      await c.invoke(new Api.auth.CheckPassword({ password: await computeCheck(pwd, String(password || '')) }));
    } catch (e) {
      if (e.errorMessage === 'PASSWORD_HASH_INVALID') throw new Error("2FA parol noto'g'ri");
      throw e;
    }
    await finish();
    return { connected: true };
  }
  async function disconnect() {
    if (pending?.client) await pending.client.disconnect().catch(() => {});
    pending = null;
    if (client) {
      try { await client.invoke(new Api.auth.LogOut()); } catch (_) {}
      await client.disconnect().catch(() => {});
      client = null;
    }
    cfg = { apiId: cfg.apiId, apiHashEnc: cfg.apiHashEnc };
    for (const k of Object.keys(bots)) delete bots[k];
    state = 'disconnected';
    lastError = '';
    await persist();
    log('uzildi');
  }

  function status() {
    return {
      state, error: lastError, needApi: !envApi(), account: state === 'connected' ? cfg.account || null : null,
      bots: BANK_BOTS.map(u => ({ username: u, ...BOT_INFO[u], started: !!bots[u]?.started, lastAt: bots[u]?.lastAt || 0, error: bots[u]?.error || '' })),
    };
  }
  async function refresh() { if (client && state === 'connected') await scanBots(); return status(); }
  // Xaridor "To'lovni tekshirish"ni bosganda: bank botlaridagi yangi xabarlarni darhol o'qish (10 soniyada bir martadan ko'p emas)
  let lastCheck = 0, checking = null;
  async function checkNow() {
    if (!client || state !== 'connected') return;
    if (checking) return checking;
    if (Date.now() - lastCheck < 10e3) return;
    lastCheck = Date.now();
    checking = scanBots({ catchUp: true }).finally(() => { checking = null; });
    return checking;
  }
  const isConnected = () => state === 'connected';

  return { init, status, refresh, checkNow, sendCode, verifyCode, verifyPassword, disconnect, isConnected, BANK_BOTS };
}

// Boshqa maxfiy sozlamalar (masalan, BTS paroli) uchun ham shu shifrlash ishlatiladi
module.exports = { createPayWatch, BANK_BOTS, encrypt, decrypt };
