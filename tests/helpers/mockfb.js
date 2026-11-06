// Testlar uchun Firebase Realtime Database'ga o'xshash soxta server (REST: GET/PUT/PATCH/POST/DELETE).
// Ishlatilishi: node mockfb.js <port> <seed.json>. Holatni GET /__dump orqali beradi.
const http = require('http');
const fs = require('fs');

const port = Number(process.argv[2]);
const db = JSON.parse(fs.readFileSync(process.argv[3], 'utf8'));
const seg = u => decodeURIComponent(u.split('?')[0].replace(/^\/|\.json$/g, '')).split('/').filter(Boolean);
const get = p => p.reduce((o, k) => (o == null ? undefined : o[k]), db);
function set(p, v) {
  if (!p.length) { Object.keys(db).forEach(k => delete db[k]); Object.assign(db, v); return; }
  let o = db;
  for (const k of p.slice(0, -1)) o = (o[k] = (o[k] && typeof o[k] === 'object') ? o[k] : {});
  if (v === null) delete o[p[p.length - 1]]; else o[p[p.length - 1]] = v;
}

http.createServer((req, res) => {
  let body = '';
  req.on('data', c => { body += c; });
  req.on('end', () => {
    if (req.url === '/__dump') { res.writeHead(200, { 'Content-Type': 'application/json' }); return res.end(JSON.stringify(db)); }
    const p = seg(req.url);
    let out = null;
    try {
      const v = body ? JSON.parse(body) : undefined;
      if (req.method === 'GET') out = get(p) ?? null;
      else if (req.method === 'PUT') { set(p, v); out = v; }
      else if (req.method === 'PATCH') { for (const [k, x] of Object.entries(v || {})) set([...p, ...k.split('/')], x); out = v; }
      else if (req.method === 'POST') { const id = '-M' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6); set([...p, id], v); out = { name: id }; }
      else if (req.method === 'DELETE') set(p, null);
    } catch (_) {
      out = { ok: true, result: [] };   // Telegram bot so'rovlari (form-data) ham shu portga keladi
    }
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(out));
  });
}).listen(port, '127.0.0.1');
