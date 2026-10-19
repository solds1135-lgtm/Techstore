// 3D modeldan (.glb) 360° aylanma kadrlar — WebGL'siz, protsessorda chiziladi.
// Telefon WebGL bermasa (masalan, ba'zi iPhone'larda Telegram ichida gl2:0 gl1:0) mijoz shu kadrlarni
// barmoq bilan aylantiradi. Server ichida alohida jarayon sifatida ishlaydi: node turntable.js model.glb papka
'use strict';
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

// yorug'lik/ko'rinish o'zgarsa oshiriladi — server eski kadrlarni qayta yasaydi
const TURN_VERSION = 2;
const FF = (() => { try { return require('ffmpeg-static'); } catch (_) { return null; } })();

// ---------- kichik matematika ----------
const m4 = {
  ident: () => [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1],
  mul(a, b) {                       // ustun-tartibli (glTF kabi): a*b
    const o = new Array(16);
    for (let c = 0; c < 4; c++) for (let r = 0; r < 4; r++) {
      let s = 0; for (let k = 0; k < 4; k++) s += a[k * 4 + r] * b[c * 4 + k]; o[c * 4 + r] = s;
    }
    return o;
  },
  trs(t = [0, 0, 0], q = [0, 0, 0, 1], s = [1, 1, 1]) {
    const [x, y, z, w] = q;
    return [
      (1 - 2 * (y * y + z * z)) * s[0], (2 * (x * y + z * w)) * s[0], (2 * (x * z - y * w)) * s[0], 0,
      (2 * (x * y - z * w)) * s[1], (1 - 2 * (x * x + z * z)) * s[1], (2 * (y * z + x * w)) * s[1], 0,
      (2 * (x * z + y * w)) * s[2], (2 * (y * z - x * w)) * s[2], (1 - 2 * (x * x + y * y)) * s[2], 0,
      t[0], t[1], t[2], 1];
  },
};
const norm3 = v => { const l = Math.hypot(v[0], v[1], v[2]) || 1; return [v[0] / l, v[1] / l, v[2] / l]; };
const s2l = c => (c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4));
const l2s = c => (c <= 0.0031308 ? c * 12.92 : 1.055 * Math.pow(c, 1 / 2.4) - 0.055);

// ---------- glb o'qish ----------
function readGlb(buf) {
  if (buf.slice(0, 4).toString() !== 'glTF') throw new Error('glb emas');
  const jl = buf.readUInt32LE(12); const J = JSON.parse(buf.slice(20, 20 + jl).toString());
  const o = 20 + jl; const bin = buf.slice(o + 8, o + 8 + buf.readUInt32LE(o));
  const req = J.extensionsRequired || [];
  if (req.some(e => /meshopt|basisu|ktx/i.test(e))) throw new Error('siqilgan model (' + req.join(',') + ')');   // Draco quyida yechiladi
  return { J, bin };
}
const COMP = { 5120: [Int8Array, 1], 5121: [Uint8Array, 1], 5122: [Int16Array, 2], 5123: [Uint16Array, 2], 5125: [Uint32Array, 4], 5126: [Float32Array, 4] };
const NC = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4, MAT4: 16 };
function accessor(J, bin, i) {
  const a = J.accessors[i]; const v = J.bufferViews[a.bufferView];
  const [T, bs] = COMP[a.componentType]; const n = NC[a.type];
  const stride = v.byteStride || bs * n; const base = (v.byteOffset || 0) + (a.byteOffset || 0);
  const out = new Float32Array(a.count * n);
  const dv = new DataView(bin.buffer, bin.byteOffset, bin.byteLength);
  const rd = { 5120: o => dv.getInt8(o), 5121: o => dv.getUint8(o), 5122: o => dv.getInt16(o, true), 5123: o => dv.getUint16(o, true),
    5125: o => dv.getUint32(o, true), 5126: o => dv.getFloat32(o, true) }[a.componentType];
  const nrm = a.normalized ? ({ 5120: 127, 5121: 255, 5122: 32767, 5123: 65535 }[a.componentType] || 1) : 1;
  for (let k = 0; k < a.count; k++) for (let c = 0; c < n; c++) out[k * n + c] = rd(base + k * stride + c * bs) / nrm;
  return out;
}
function decodeImage(bytes) {             // ffmpeg -> xom RGBA
  const probe = spawnSync(FF, ['-hide_banner', '-i', 'pipe:0'], { input: bytes });
  const m = String(probe.stderr).match(/, (\d+)x(\d+)/);
  if (!m) return null;
  let w = +m[1], h = +m[2]; const sc = Math.min(1, 1024 / Math.max(w, h));
  const W = Math.max(1, Math.round(w * sc)), H = Math.max(1, Math.round(h * sc));
  const r = spawnSync(FF, ['-hide_banner', '-loglevel', 'error', '-i', 'pipe:0', '-vf', `scale=${W}:${H}`, '-f', 'rawvideo', '-pix_fmt', 'rgba', 'pipe:1'],
    { input: bytes, maxBuffer: 64 * 1024 * 1024 });
  if (r.status !== 0 || r.stdout.length < W * H * 4) return null;
  return { w: W, h: H, d: r.stdout };
}

// Draco bilan siqilgan to'r (Meshy, Tripo va h.k.) — draco3d bilan yechiladi
let dracoMod = null;
async function dracoDecode(bin, J, ext) {
  if (!dracoMod) dracoMod = await require('draco3d').createDecoderModule({});
  const M = dracoMod; const v = J.bufferViews[ext.bufferView];
  const data = bin.slice(v.byteOffset || 0, (v.byteOffset || 0) + v.byteLength);
  const dec = new M.Decoder(); const db = new M.DecoderBuffer(); db.Init(new Int8Array(data.buffer, data.byteOffset, data.length), data.length);
  const mesh = new M.Mesh(); const st = dec.DecodeBufferToMesh(db, mesh);
  if (!st.ok() || !mesh.ptr) throw new Error('draco: ' + st.error_msg());
  const np = mesh.num_points(); const out = {};
  for (const [name, id] of Object.entries(ext.attributes)) {
    const at = dec.GetAttributeByUniqueId(mesh, id); const nc = at.num_components(); const n = np * nc;
    const ptr = M._malloc(n * 4); dec.GetAttributeDataArrayForAllPoints(mesh, at, M.DT_FLOAT32, n * 4, ptr);
    out[name] = new Float32Array(M.HEAPF32.buffer, ptr, n).slice(); M._free(ptr);
  }
  const nf = mesh.num_faces(); const ip = M._malloc(nf * 12); dec.GetTrianglesUInt32Array(mesh, nf * 12, ip);
  out.indices = Float32Array.from(new Uint32Array(M.HEAPU32.buffer, ip, nf * 3)); M._free(ip);
  M.destroy(mesh); M.destroy(db); M.destroy(dec);
  return out;
}

async function loadScene(buf) {
  const { J, bin } = readGlb(buf);
  const texCache = new Map();
  const tex = ti => {
    if (ti == null) return null;
    if (texCache.has(ti)) return texCache.get(ti);
    const t = J.textures[ti]; const im = t && J.images[t.source];
    let out = null;
    if (im && im.bufferView != null) {
      const v = J.bufferViews[im.bufferView];
      out = decodeImage(bin.slice(v.byteOffset || 0, (v.byteOffset || 0) + v.byteLength));
      if (out) { const smp = (J.samplers || [])[t.sampler] || {}; out.repeat = (smp.wrapS || 10497) === 10497; }
    }
    texCache.set(ti, out); return out;
  };
  const mats = (J.materials || []).map(m => {
    const p = m.pbrMetallicRoughness || {};
    const cc = (m.extensions || {}).KHR_materials_clearcoat;
    return {
      base: (p.baseColorFactor || [1, 1, 1, 1]).slice(), baseTex: tex(p.baseColorTexture && p.baseColorTexture.index),
      metal: p.metallicFactor ?? 1, rough: p.roughnessFactor ?? 1, emis: m.emissiveFactor || [0, 0, 0],
      emisTex: tex(m.emissiveTexture && m.emissiveTexture.index),
      mode: m.alphaMode || 'OPAQUE', cutoff: m.alphaCutoff ?? 0.5, ds: !!m.doubleSided, cc: cc ? (cc.clearcoatFactor || 0) : 0,
    };
  });
  const prims = [];
  const visit = async (ni, parent) => {
    const n = J.nodes[ni];
    const local = n.matrix ? n.matrix.slice() : m4.trs(n.translation, n.rotation, n.scale);
    const M = m4.mul(parent, local);
    if (n.mesh != null) for (const pr of J.meshes[n.mesh].primitives) {
      if (pr.mode != null && pr.mode !== 4) continue;
      const dx = (pr.extensions || {}).KHR_draco_mesh_compression;
      const dd = dx ? await dracoDecode(bin, J, dx) : null;
      const get = name => (dd && dd[name]) || (pr.attributes[name] != null ? accessor(J, bin, pr.attributes[name]) : null);
      const P = get('POSITION');
      const N = get('NORMAL');
      const UV = get('TEXCOORD_0');
      const I = dd ? dd.indices : pr.indices != null ? accessor(J, bin, pr.indices) : Float32Array.from({ length: P.length / 3 }, (_, i) => i);
      const nv = P.length / 3; const WP = new Float32Array(nv * 3); const WN = new Float32Array(nv * 3);
      for (let k = 0; k < nv; k++) {
        const x = P[k * 3], y = P[k * 3 + 1], z = P[k * 3 + 2];
        WP[k * 3] = M[0] * x + M[4] * y + M[8] * z + M[12]; WP[k * 3 + 1] = M[1] * x + M[5] * y + M[9] * z + M[13]; WP[k * 3 + 2] = M[2] * x + M[6] * y + M[10] * z + M[14];
        if (N) {
          const a = N[k * 3], b = N[k * 3 + 1], c = N[k * 3 + 2];
          const nx = M[0] * a + M[4] * b + M[8] * c, ny = M[1] * a + M[5] * b + M[9] * c, nz = M[2] * a + M[6] * b + M[10] * c;
          const l = Math.hypot(nx, ny, nz) || 1; WN[k * 3] = nx / l; WN[k * 3 + 1] = ny / l; WN[k * 3 + 2] = nz / l;
        }
      }
      if (!N) {                           // normallar yo'q bo'lsa — yuzalar bo'yicha
        for (let t = 0; t < I.length; t += 3) {
          const a = I[t] * 3, b = I[t + 1] * 3, c = I[t + 2] * 3;
          const ux = WP[b] - WP[a], uy = WP[b + 1] - WP[a + 1], uz = WP[b + 2] - WP[a + 2], vx = WP[c] - WP[a], vy = WP[c + 1] - WP[a + 1], vz = WP[c + 2] - WP[a + 2];
          const fx = uy * vz - uz * vy, fy = uz * vx - ux * vz, fz = ux * vy - uy * vx;
          for (const q of [a, b, c]) { WN[q] += fx; WN[q + 1] += fy; WN[q + 2] += fz; }
        }
        for (let k = 0; k < nv; k++) { const l = Math.hypot(WN[k * 3], WN[k * 3 + 1], WN[k * 3 + 2]) || 1; WN[k * 3] /= l; WN[k * 3 + 1] /= l; WN[k * 3 + 2] /= l; }
      }
      prims.push({ P: WP, N: WN, UV, I, mat: mats[pr.material] || { base: [0.8, 0.8, 0.8, 1], metal: 0, rough: 0.6, emis: [0, 0, 0], mode: 'OPAQUE', cutoff: 0.5, ds: false, cc: 0 } });
    }
    for (const c of n.children || []) await visit(c, M);
  };
  const scene = J.scenes ? J.scenes[J.scene || 0] : { nodes: J.nodes.map((_, i) => i) };
  for (const ni of scene.nodes) await visit(ni, m4.ident());
  // chegaralovchi shar
  let mn = [Infinity, Infinity, Infinity], mx = [-Infinity, -Infinity, -Infinity];
  for (const p of prims) for (let k = 0; k < p.P.length; k += 3) for (let c = 0; c < 3; c++) { mn[c] = Math.min(mn[c], p.P[k + c]); mx[c] = Math.max(mx[c], p.P[k + c]); }
  const center = [(mn[0] + mx[0]) / 2, (mn[1] + mx[1]) / 2, (mn[2] + mx[2]) / 2];
  const radius = Math.hypot(mx[0] - mn[0], mx[1] - mn[1], mx[2] - mn[2]) / 2 || 1;
  return { prims, center, radius };
}

function sample(t, u, v) {               // bilinear, sRGB->chiziqli rang
  if (t.repeat) { u -= Math.floor(u); v -= Math.floor(v); } else { u = Math.min(1, Math.max(0, u)); v = Math.min(1, Math.max(0, v)); }
  const x = u * (t.w - 1), y = v * (t.h - 1); const x0 = x | 0, y0 = y | 0, x1 = Math.min(t.w - 1, x0 + 1), y1 = Math.min(t.h - 1, y0 + 1);
  const fx = x - x0, fy = y - y0; const d = t.d; const out = [0, 0, 0, 0];
  const i00 = (y0 * t.w + x0) * 4, i10 = (y0 * t.w + x1) * 4, i01 = (y1 * t.w + x0) * 4, i11 = (y1 * t.w + x1) * 4;
  for (let c = 0; c < 4; c++) out[c] = ((d[i00 + c] * (1 - fx) + d[i10 + c] * fx) * (1 - fy) + (d[i01 + c] * (1 - fx) + d[i11 + c] * fx) * fy) / 255;
  return out;
}

// ---------- bitta kadr ----------
function renderFrame(sc, azDeg, elDeg, S) {
  const fov = 32 * Math.PI / 180; const dist = sc.radius / Math.sin(fov / 2) * 1.02;
  const az = azDeg * Math.PI / 180, el = elDeg * Math.PI / 180;
  const eye = [sc.center[0] + dist * Math.sin(az) * Math.cos(el), sc.center[1] + dist * Math.sin(el), sc.center[2] + dist * Math.cos(az) * Math.cos(el)];
  const f = norm3([sc.center[0] - eye[0], sc.center[1] - eye[1], sc.center[2] - eye[2]]);
  const r = norm3([f[1] * 0 - f[2] * 1, f[2] * 0 - f[0] * 0, f[0] * 1 - f[1] * 0]);   // f x up(0,1,0)
  const u = [r[1] * f[2] - r[2] * f[1], r[2] * f[0] - r[0] * f[2], r[0] * f[1] - r[1] * f[0]];
  const foc = (S / 2) / Math.tan(fov / 2);
  const zbuf = new Float32Array(S * S).fill(Infinity);
  const col = new Float32Array(S * S * 4);              // chiziqli rang + alfa
  // yorug'lik kamera fazosida (kadrdan kadrga bir xil): yuqori-chapdan asosiy, o'ngdan to'ldiruvchi
  const L1 = norm3([0.55, 0.8, 0.45]), L2 = norm3([-0.75, 0.2, 0.6]);   // asosiy — o'ng-tepadan, to'ldiruvchi — chapdan
  const shade = (m, N, V, uv, alphaOut) => {
    let b = m.base, a = b[3];
    let br = b[0], bg = b[1], bb = b[2];
    if (m.baseTex && uv) { const t = sample(m.baseTex, uv[0], uv[1]); br *= s2l(t[0]); bg *= s2l(t[1]); bb *= s2l(t[2]); a *= t[3]; }
    alphaOut[0] = a;
    // kamera fazosiga: N . (r,u,-f)
    const nx = N[0] * r[0] + N[1] * r[1] + N[2] * r[2], ny = N[0] * u[0] + N[1] * u[1] + N[2] * u[2], nz = -(N[0] * f[0] + N[1] * f[1] + N[2] * f[2]);
    const metal = m.metal, rough = Math.max(0.04, m.rough);
    const d1 = Math.max(0, nx * L1[0] + ny * L1[1] + nz * L1[2]), d2 = Math.max(0, nx * L2[0] + ny * L2[1] + nz * L2[2]);
    const hemi = 0.42 + 0.22 * ny;                      // osmon / yer
    const diff = (1 - metal) * (hemi + 1.05 * d1 + 0.3 * d2);
    // Blinn yaltirash (V = (0,0,1) kamera fazosida)
    const spec = (L, d) => { if (d <= 0) return 0; const h = norm3([L[0], L[1], L[2] + 1]); const nh = Math.max(0, nx * h[0] + ny * h[1] + nz * h[2]);
      const e = 2 / (rough * rough * rough * rough) - 2; return Math.pow(nh, Math.min(e, 2048)) * (e + 8) / 8 * 0.25; };
    const f0 = 0.04 * (1 - metal);
    let s = (spec(L1, d1) * 1.0 + spec(L2, d2) * 0.4);
    // muhit aksi: metall va silliq yuzalar uchun oddiy gradient "osmon"
    const ry = 2 * nz * ny;                            // aks vektorining y qismi (taxminan)
    const env = 0.35 + 0.45 * Math.max(-1, Math.min(1, ny * 0.8 + ry * 0.2));
    const fres = Math.pow(1 - Math.max(0, nz), 5);
    const envK = (1 - rough) * (metal + (1 - metal) * (0.04 + 0.5 * fres));
    let R = br * diff + (f0 + metal * br) * s + envK * env * (metal ? br : 1) * 0.6;
    let G = bg * diff + (f0 + metal * bg) * s + envK * env * (metal ? bg : 1) * 0.6;
    let B = bb * diff + (f0 + metal * bb) * s + envK * env * (metal ? bb : 1) * 0.6;
    if (m.cc) { const cs = spec(L1, d1) * 0.6 * m.cc + 0.05 * m.cc * fres; R += cs; G += cs; B += cs; }
    let er = m.emis[0], eg = m.emis[1], eb = m.emis[2];
    if (m.emisTex && uv) { const t = sample(m.emisTex, uv[0], uv[1]); er *= s2l(t[0]); eg *= s2l(t[1]); eb *= s2l(t[2]); }
    return [R + er, G + eg, B + eb];
  };
  const passes = [p => p.mat.mode !== 'BLEND', p => p.mat.mode === 'BLEND'];
  const aOut = [1];
  for (let pass = 0; pass < 2; pass++) for (const p of sc.prims.filter(passes[pass])) {
    const m = p.mat; const nv = p.P.length / 3;
    // vertekslarni ekranga
    const sx = new Float32Array(nv), sy = new Float32Array(nv), sz = new Float32Array(nv);
    for (let k = 0; k < nv; k++) {
      const dx = p.P[k * 3] - eye[0], dy = p.P[k * 3 + 1] - eye[1], dz = p.P[k * 3 + 2] - eye[2];
      const cx = dx * r[0] + dy * r[1] + dz * r[2], cy = dx * u[0] + dy * u[1] + dz * u[2], cz = dx * f[0] + dy * f[1] + dz * f[2];
      sz[k] = cz; sx[k] = S / 2 + foc * cx / cz; sy[k] = S / 2 - foc * cy / cz;
    }
    const I = p.I;
    for (let t = 0; t < I.length; t += 3) {
      const a = I[t], b = I[t + 1], c = I[t + 2];
      if (sz[a] <= 0 || sz[b] <= 0 || sz[c] <= 0) continue;
      const ax = sx[a], ay = sy[a], bx = sx[b], by = sy[b], cx = sx[c], cy = sy[c];
      const area = (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);
      if (area === 0) continue;
      if (area > 0 && !m.ds) continue;                  // orqa yuza (ekranda y pastga — soat yo'nalishi)
      const x0 = Math.max(0, Math.floor(Math.min(ax, bx, cx))), x1 = Math.min(S - 1, Math.ceil(Math.max(ax, bx, cx)));
      const y0 = Math.max(0, Math.floor(Math.min(ay, by, cy))), y1 = Math.min(S - 1, Math.ceil(Math.max(ay, by, cy)));
      if (x0 > x1 || y0 > y1) continue;
      const iw0 = 1 / sz[a], iw1 = 1 / sz[b], iw2 = 1 / sz[c];
      const flip = area > 0;                             // ikki tomonlama: normalni kameraga qaratamiz
      for (let y = y0; y <= y1; y++) {
        const py = y + 0.5;
        for (let x = x0; x <= x1; x++) {
          const px = x + 0.5;
          let w0 = ((bx - px) * (cy - py) - (by - py) * (cx - px)) / area;
          let w1 = ((cx - px) * (ay - py) - (cy - py) * (ax - px)) / area;
          let w2 = 1 - w0 - w1;
          if (w0 < 0 || w1 < 0 || w2 < 0) continue;
          const iw = w0 * iw0 + w1 * iw1 + w2 * iw2; const z = 1 / iw;
          const pi = y * S + x;
          if (z >= zbuf[pi]) continue;
          const q0 = w0 * iw0 / iw, q1 = w1 * iw1 / iw, q2 = w2 * iw2 / iw;    // perspektiva to'g'ri
          let N = [p.N[a * 3] * q0 + p.N[b * 3] * q1 + p.N[c * 3] * q2, p.N[a * 3 + 1] * q0 + p.N[b * 3 + 1] * q1 + p.N[c * 3 + 1] * q2,
            p.N[a * 3 + 2] * q0 + p.N[b * 3 + 2] * q1 + p.N[c * 3 + 2] * q2];
          N = norm3(N); if (flip) N = [-N[0], -N[1], -N[2]];
          const uv = p.UV ? [p.UV[a * 2] * q0 + p.UV[b * 2] * q1 + p.UV[c * 2] * q2, p.UV[a * 2 + 1] * q0 + p.UV[b * 2 + 1] * q1 + p.UV[c * 2 + 1] * q2] : null;
          const rgb = shade(m, N, null, uv, aOut); const al = aOut[0];
          if (m.mode === 'MASK' && al < m.cutoff) continue;
          const o = pi * 4;
          if (m.mode === 'BLEND') {
            if (al <= 0.003) continue;
            col[o] = rgb[0] * al + col[o] * (1 - al); col[o + 1] = rgb[1] * al + col[o + 1] * (1 - al); col[o + 2] = rgb[2] * al + col[o + 2] * (1 - al);
            col[o + 3] = al + col[o + 3] * (1 - al);
          } else {
            zbuf[pi] = z; col[o] = rgb[0]; col[o + 1] = rgb[1]; col[o + 2] = rgb[2]; col[o + 3] = 1;
          }
        }
      }
    }
  }
  // ohang xaritasi (yumshoq siqish) + sRGB
  const out = Buffer.alloc(S * S * 4);
  for (let i = 0; i < S * S; i++) {
    const a = col[i * 4 + 3];
    for (let c = 0; c < 3; c++) { let v = col[i * 4 + c] * 1.05; v = v / (1 + Math.max(0, v - 0.8) * 0.9); out[i * 4 + c] = Math.round(Math.min(1, l2s(Math.max(0, a > 0 ? v / a : 0))) * 255); }
    out[i * 4 + 3] = Math.round(Math.min(1, a) * 255);
  }
  return out;
}

function encodeWebp(rgba, S, size, file) {
  const r = spawnSync(FF, ['-hide_banner', '-loglevel', 'error', '-f', 'rawvideo', '-pix_fmt', 'rgba', '-s', `${S}x${S}`, '-i', 'pipe:0',
    '-vf', `scale=${size}:${size}:flags=area`, '-frames:v', '1', '-c:v', 'libwebp', '-quality', '82', '-y', file], { input: rgba, maxBuffer: 16 * 1024 * 1024 });
  if (r.status !== 0) throw new Error('webp: ' + String(r.stderr).slice(0, 200));
}

async function renderTurntable(glbFile, outDir, { frames = 36, size = 600, ss = 1.6, el = 14, az0 = 25 } = {}) {
  if (!FF) throw new Error("ffmpeg yo'q");
  const sc = await loadScene(fs.readFileSync(glbFile));
  fs.mkdirSync(outDir, { recursive: true });
  const S = Math.round(size * ss);
  for (let i = 0; i < frames; i++) encodeWebp(renderFrame(sc, az0 + i * 360 / frames, el, S), S, size, path.join(outDir, `${i}.webp`));
  fs.writeFileSync(path.join(outDir, 'meta.json'), JSON.stringify({ v: TURN_VERSION, frames, size, at: Date.now() }));
}

module.exports = { renderTurntable, TURN_VERSION };

if (require.main === module) {
  const [glb, out, n] = process.argv.slice(2);
  const t0 = Date.now();
  renderTurntable(glb, out, { frames: Number(n) || 36 })
    .then(() => console.log(`ok ${((Date.now() - t0) / 1000).toFixed(1)}s`))
    .catch(e => { console.error(e.message); process.exit(1); });
}
