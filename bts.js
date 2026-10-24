// BTS pochta (bts.uz) API orqali jo'natmani kuzatish.
// Hujjat: https://docs.bts.uz — token: POST v1/auth/get-token {username, password, inn},
// kuzatish: GET v1/order/track&id=..., tarix: GET v1/order/history&id=... (Bearer token).
// Kalitlar faqat Railway Variables'da: BTS_USERNAME, BTS_PASSWORD, BTS_INN (ixtiyoriy BTS_API_URL).
// Javob maydonlari nomi hujjatdan tekshirilmagan, shuning uchun javob moslashuvchan o'qiladi
// va xom javob ham saqlanadi — hech qanday holat matni o'ylab topilmaydi.

const BASE = (process.env.BTS_API_URL || 'http://api.bts.uz:8080/index.php').replace(/\/+$/, '');
let tokenCache = { token: null, exp: 0 };
// Kalitlar: do'kon admin panelida kiritgan login/parol (setCredentials), bo'lmasa Railway Variables
let creds = null;
function credentials() {
  if (creds && creds.username && creds.password) return creds;
  if (process.env.BTS_USERNAME && process.env.BTS_PASSWORD) return { username: process.env.BTS_USERNAME, password: process.env.BTS_PASSWORD, inn: process.env.BTS_INN || '' };
  return null;
}
function setCredentials(c) {
  creds = c && c.username && c.password ? { username: String(c.username), password: String(c.password), inn: String(c.inn || '') } : null;
  tokenCache = { token: null, exp: 0 };
}

function configured() {
  return !!credentials();
}

function url(route, params = {}) {
  const q = new URLSearchParams({ r: route, ...params });
  return `${BASE}?${q}`;
}

async function call(route, { method = 'GET', params, body, auth = true } = {}) {
  const headers = { Accept: 'application/json' };
  if (body) headers['Content-Type'] = 'application/json';
  if (auth) headers.Authorization = `Bearer ${await getToken()}`;
  const r = await fetch(url(route, params), { method, headers, body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(20000) });
  const txt = await r.text();
  let data = null;
  try { data = JSON.parse(txt); } catch (e) { /* JSON emas */ }
  if (r.status === 401 && auth) tokenCache = { token: null, exp: 0 };
  if (!r.ok) {
    const msg = data && (data.message || data.error || data.msg);
    throw new Error(`BTS ${route}: HTTP ${r.status}${msg ? ' — ' + String(msg).slice(0, 200) : ''}`);
  }
  if (data === null) throw new Error(`BTS ${route}: JSON bo'lmagan javob`);
  return data;
}

// Javob ichidan birinchi mos kalitni topadi (data/result o'ramlari ichida ham)
function pick(obj, keys, depth = 0) {
  if (!obj || typeof obj !== 'object' || depth > 4) return undefined;
  for (const k of keys) if (obj[k] !== undefined && obj[k] !== null && obj[k] !== '') return obj[k];
  for (const v of Object.values(obj)) {
    if (v && typeof v === 'object' && !Array.isArray(v)) {
      const f = pick(v, keys, depth + 1);
      if (f !== undefined) return f;
    }
  }
  return undefined;
}

async function getToken() {
  if (tokenCache.token && Date.now() < tokenCache.exp) return tokenCache.token;
  if (!configured()) throw new Error("BTS login va paroli kiritilmagan (Admin panel → Sozlamalar → BTS pochta)");
  const data = await call('v1/auth/get-token', {
    method: 'POST', auth: false,
    body: { username: credentials().username, password: credentials().password, inn: credentials().inn || '' },
  });
  const token = pick(data, ['token', 'access_token', 'accessToken', 'auth_key']);
  if (!token || typeof token !== 'string') throw new Error('BTS token javobda topilmadi');
  // Muddat javobda bo'lsa o'shani, bo'lmasa 6 soat; 401 kelsa baribir yangilanadi
  const expIn = Number(pick(data, ['expires_in', 'expiresIn']));
  tokenCache = { token, exp: Date.now() + (expIn > 60 ? (expIn - 60) * 1000 : 6 * 3600e3) };
  return token;
}

const STATUS_KEYS = ['statusName', 'status_name', 'statusText', 'status_text', 'stateName', 'state_name', 'status_title', 'statusTitle', 'name', 'title', 'status', 'state', 'event', 'description', 'comment'];
const TIME_KEYS = ['date', 'created_at', 'createdAt', 'updated_at', 'updatedAt', 'time', 'datetime', 'date_time', 'event_date', 'eventDate'];
const PLACE_KEYS = ['branch', 'branchName', 'branch_name', 'filial', 'filialName', 'city', 'cityName', 'city_name', 'region', 'regionName', 'location', 'address', 'warehouse'];

function asText(v) {
  if (v === undefined || v === null) return '';
  if (typeof v === 'object') return String(v.name || v.title || v.uz || v.ru || v.value || '').trim();
  return String(v).trim();
}

function toTs(v) {
  if (v === undefined || v === null || v === '') return 0;
  if (typeof v === 'number') return v < 1e12 ? v * 1000 : v;
  const s = String(v).trim();
  if (/^\d{10,13}$/.test(s)) return toTs(Number(s));
  // "20.10.2026 14:05" ko'rinishi
  const m = s.match(/^(\d{2})\.(\d{2})\.(\d{4})(?:[ T](\d{2}):(\d{2})(?::(\d{2}))?)?/);
  if (m) return new Date(`${m[3]}-${m[2]}-${m[1]}T${m[4] || '00'}:${m[5] || '00'}:${m[6] || '00'}+05:00`).getTime() || 0;
  const t = Date.parse(/[zZ]|[+-]\d{2}:?\d{2}$/.test(s) ? s : s.replace(' ', 'T') + '+05:00');
  return Number.isFinite(t) ? t : 0;
}

// Asosiy (track) obyektda "name"/"title" qabul qiluvchi ismi bo'lishi mumkin — u yerda faqat aniq holat kalitlari
const ROOT_STATUS_KEYS = STATUS_KEYS.filter(k => !['name', 'title', 'description', 'comment'].includes(k));

function toEvent(o, keys = STATUS_KEYS) {
  if (!o || typeof o !== 'object') return null;
  let status = '';
  for (const k of keys) { const t = asText(o[k]); if (t && !/^\d+$/.test(t)) { status = t; break; } }
  if (!status) return null;
  let at = 0;
  for (const k of TIME_KEYS) { at = toTs(o[k]); if (at) break; }
  let place = '';
  for (const k of PLACE_KEYS) { place = asText(o[k]); if (place) break; }
  return { status: status.slice(0, 200), at, place: place.slice(0, 200) };
}

// Javobdagi eng uzun obyektlar massivini tarix deb oladi
function findEvents(data) {
  let best = [];
  const walk = (v, d) => {
    if (!v || typeof v !== 'object' || d > 5) return;
    if (Array.isArray(v)) {
      const ev = v.map(x => toEvent(x)).filter(Boolean);
      if (ev.length > best.length) best = ev;
      v.forEach(x => walk(x, d + 1));
    } else Object.values(v).forEach(x => walk(x, d + 1));
  };
  walk(data, 0);
  return best;
}

function normalize(trackData, historyData) {
  let events = findEvents(historyData);
  if (!events.length) events = findEvents(trackData);
  events.sort((a, b) => (a.at || 0) - (b.at || 0));
  // Bir xil yozuvlar takrorlanmasin
  const seen = new Set();
  events = events.filter(e => { const k = `${e.status}|${e.at}|${e.place}`; if (seen.has(k)) return false; seen.add(k); return true; });
  const root = trackData && typeof trackData === 'object' ? (trackData.data || trackData.result || trackData) : null;
  const cur = Array.isArray(root) ? null : toEvent(root, ROOT_STATUS_KEYS);
  const last = events[events.length - 1];
  // Joriy holat — track javobidagisi; u bo'lmasa tarixdagi oxirgi yozuv
  const src = cur || last || null;
  return { status: src ? src.status : '', place: src ? src.place : '', at: src ? src.at : 0, events: events.slice(-30) };
}

// id — BTS buyurtma (jo'natma) raqami
async function track(id) {
  id = String(id || '').trim();
  if (!id) throw new Error('BTS raqami yo\'q');
  const t = await call('v1/order/track', { params: { id } });
  let h = null;
  try { h = await call('v1/order/history', { params: { id } }); } catch (e) { /* tarix ixtiyoriy */ }
  const n = normalize(t, h);
  const raw = JSON.stringify({ track: t, history: h }).slice(0, 8000);
  return { ...n, raw };
}

// Yetkazilganini bildiruvchi holat (faqat matndan, BTS o'zi yozgan so'zlar bo'yicha)
function looksDelivered(status) {
  return /(вручен|доставлен|yetkazib berildi|topshirildi|delivered)/i.test(String(status || ''));
}

// Login/parolni tekshirish: token olinadimi (kalitlarni saqlashdan oldin)
async function testCredentials(c) {
  const prev = creds, prevTok = tokenCache;
  setCredentials(c);
  try { await getToken(); return true; } finally { creds = prev; tokenCache = prevTok; }
}

module.exports = { configured, track, normalize, looksDelivered, getToken, setCredentials, testCredentials };
