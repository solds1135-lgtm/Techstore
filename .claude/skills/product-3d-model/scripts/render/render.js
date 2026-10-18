// Render a GLB from several camera angles to PNGs with three.js in headless Chromium.
//   node render.js model.glb out_dir '[{"name":"front","a":0},{"name":"back","a":180},
//        {"name":"cam","a":180,"z":1.2,"t":"0.013,0.051,0"}]'
// View keys: a (azimuth, 0=front, 180=back, 90=right side, -90=left side), e (elevation,
// -89.9 = from below), z (distance factor, 4.6 ≈ full product with fov 12), fov, t, w, h.
// Needs `bash setup.sh` first (GLB_RENDER_DIR, default /tmp/glb-render).
const http = require('http'), fs = require('fs'), path = require('path');
const D = process.env.GLB_RENDER_DIR || '/tmp/glb-render';
const { chromium } = require(path.join(D, 'node_modules/playwright-core'));
const [glb, outDir, viewsJson] = process.argv.slice(2);
const views = JSON.parse(viewsJson || '[{"name":"front","a":0},{"name":"back","a":180},{"name":"left","a":-90},{"name":"right","a":90},{"name":"bottom","e":-89.9,"z":2.2},{"name":"hero","a":30,"e":15,"z":5},{"name":"hero_back","a":205,"e":15,"z":5}]');
fs.mkdirSync(outDir, { recursive: true });
const types = { '.html': 'text/html', '.js': 'text/javascript', '.glb': 'model/gltf-binary' };
const srv = http.createServer((req, res) => {
  const u = decodeURIComponent(req.url.split('?')[0]);
  const f = u === '/model.glb' ? path.resolve(glb) : path.join(D, u);
  fs.readFile(f, (e, b) => { if (e) { res.writeHead(404); return res.end(); }
    res.writeHead(200, { 'content-type': types[path.extname(f)] || 'application/octet-stream' }); res.end(b); });
}).listen(0, async () => {
  const port = srv.address().port;
  const exe = fs.existsSync('/opt/pw-browsers/chromium') ? '/opt/pw-browsers/chromium' : undefined;
  let b;
  try { b = await chromium.launch({ executablePath: exe, args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'] }); }
  catch (e) { console.error('launch with ' + exe + ' failed:', e.message.split('\n')[0]); b = await chromium.launch(); }
  for (const v of views) {
    const w = v.w || 600, h = v.h || 800;
    const p = await b.newPage({ viewport: { width: w, height: h } });
    const qs = new URLSearchParams({ f: 'model.glb', a: v.a ?? 0, e: v.e ?? 0, z: v.z ?? 4.6, fov: v.fov ?? 12, w, h, ...(v.t ? { t: v.t } : {}), ...(v.sh ? { sh: 1 } : {}), ...(v.up ? { up: v.up } : {}) });
    await p.goto(`http://localhost:${port}/preview.html?${qs}`);
    await p.waitForFunction(() => document.title, null, { timeout: 120000 });
    const t = await p.title();
    const out = path.join(outDir, `${v.name}.png`);
    await p.screenshot({ path: out }); await p.close();
    console.log(t === 'done' ? 'ok ' : 'FAIL ' + t, out);
  }
  await b.close(); srv.close();
});
