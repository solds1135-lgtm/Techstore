// Dizaynlar uchun ikonka to'plamlarini yaratadi: icons/t/<uslub>/<nom>.svg
// Ishga tushirish: node tools/theme-icons.js
// Har bir ikonka bitta shakldan (48x48) uch xil uslubda chiziladi:
//   line   — ingichka chiziq (Oq minimal)
//   soft   — yumshoq rangli, konturisiz (Iliq tabiiy)
//   glossy — yaltiroq "3D" (Yorqin bozor)
//   ice    — ko'k chiziqli, och ko'k to'ldirilgan (Muzli ko'k)
// Shakl rollari: m — asosiy, a — ikkinchi rang, s — qalin chiziq, d — ingichka detal, f — mayda to'ldirilgan detal
const fs = require('fs');
const path = require('path');

const G = {
  // ---- ilova ikonkalari (icons/*.webp bilan bir xil nomlar) ----
  all: [['rect', { x: 7, y: 7, width: 15, height: 15, rx: 4 }, 'm'], ['rect', { x: 26, y: 7, width: 15, height: 15, rx: 4 }, 'a'], ['rect', { x: 7, y: 26, width: 15, height: 15, rx: 4 }, 'a'], ['rect', { x: 26, y: 26, width: 15, height: 15, rx: 4 }, 'm']],
  phones: [['rect', { x: 13, y: 4, width: 22, height: 40, rx: 5.5 }, 'm'], ['rect', { x: 16.5, y: 9, width: 15, height: 27, rx: 2 }, 'a'], ['circle', { cx: 24, cy: 40, r: 1.6 }, 'f']],
  phone: [['path', { d: 'M14 6c2-1 4 0 5 2l3 7c1 2 0 4-1 5l-3 2c2 5 6 9 11 11l2-3c1-1 3-2 5-1l7 3c2 1 3 3 2 5l-2 4c-1 2-3 3-5 3C21 44 4 27 4 11c0-2 1-4 3-5z' }, 'm']],
  laptops: [['rect', { x: 9, y: 9, width: 30, height: 22, rx: 3 }, 'm'], ['rect', { x: 12, y: 12, width: 24, height: 16, rx: 1.5 }, 'a'], ['path', { d: 'M4 34h40l-3 6H7z' }, 'm']],
  audio: [['path', { d: 'M10 28v-4a14 14 0 0 1 28 0v4' }, 's'], ['rect', { x: 7, y: 26, width: 9, height: 15, rx: 4 }, 'm'], ['rect', { x: 32, y: 26, width: 9, height: 15, rx: 4 }, 'm'], ['rect', { x: 9.5, y: 29, width: 4, height: 9, rx: 2 }, 'a'], ['rect', { x: 34.5, y: 29, width: 4, height: 9, rx: 2 }, 'a']],
  accessories: [['rect', { x: 17, y: 3, width: 14, height: 9, rx: 2 }, 'a'], ['rect', { x: 17, y: 36, width: 14, height: 9, rx: 2 }, 'a'], ['rect', { x: 12, y: 10, width: 24, height: 28, rx: 8 }, 'm'], ['path', { d: 'M24 18v6l4 3' }, 'd']],
  cameras: [['path', { d: 'M17 12l3-5h8l3 5z' }, 'a'], ['rect', { x: 5, y: 12, width: 38, height: 28, rx: 6 }, 'm'], ['circle', { cx: 24, cy: 26, r: 9 }, 'a'], ['circle', { cx: 24, cy: 26, r: 4.5 }, 'f'], ['circle', { cx: 36, cy: 18, r: 1.8 }, 'f']],
  games: [['path', { d: 'M15 14h18c6 0 10 5 11 12l1 6c1 5-4 8-8 5l-5-5H16l-5 5c-4 3-9 0-8-5l1-6c1-7 5-12 11-12z' }, 'm'], ['path', { d: 'M15 20v8M11 24h8' }, 'd'], ['circle', { cx: 32, cy: 21, r: 2.2 }, 'a'], ['circle', { cx: 36, cy: 26, r: 2.2 }, 'a']],
  drones: [['path', { d: 'M12 12l9 9M36 12l-9 9M12 36l9-9M36 36l-9-9' }, 's'], ['ellipse', { cx: 11, cy: 11, rx: 8, ry: 3 }, 'a'], ['ellipse', { cx: 37, cy: 11, rx: 8, ry: 3 }, 'a'], ['ellipse', { cx: 11, cy: 37, rx: 8, ry: 3 }, 'a'], ['ellipse', { cx: 37, cy: 37, rx: 8, ry: 3 }, 'a'], ['rect', { x: 17, y: 18, width: 14, height: 12, rx: 4 }, 'm'], ['circle', { cx: 24, cy: 24, r: 2.2 }, 'f']],
  tv: [['rect', { x: 4, y: 8, width: 40, height: 27, rx: 4 }, 'm'], ['rect', { x: 8, y: 12, width: 32, height: 19, rx: 2 }, 'a'], ['path', { d: 'M17 42h14M24 35v7' }, 's']],
  box: [['path', { d: 'M24 4l18 9v22L24 44 6 35V13z' }, 'm'], ['path', { d: 'M6 13l18 9 18-9-18-9z' }, 'a'], ['path', { d: 'M24 22v22M15 8.5l18 9' }, 'd']],
  bell: [['path', { d: 'M12 34V22a12 12 0 0 1 24 0v12l4 4H8z' }, 'm'], ['path', { d: 'M19 40a5 5 0 0 0 10 0z' }, 'a'], ['circle', { cx: 24, cy: 8, r: 2.5 }, 'a']],
  card: [['rect', { x: 4, y: 10, width: 40, height: 28, rx: 5 }, 'm'], ['rect', { x: 4, y: 16, width: 40, height: 6 }, 'a'], ['rect', { x: 9, y: 28, width: 12, height: 4, rx: 2 }, 'f']],
  cart: [['path', { d: 'M4 8h5l5 22h24l4-15H12' }, 's'], ['path', { d: 'M12 15h30l-4 15H14z' }, 'a'], ['circle', { cx: 17, cy: 38, r: 3.5 }, 'm'], ['circle', { cx: 35, cy: 38, r: 3.5 }, 'm']],
  chat: [['path', { d: 'M24 6c11 0 19 7 19 16s-8 16-19 16c-2 0-4 0-6-1l-9 5 2-8c-4-3-6-7-6-12C5 13 13 6 24 6z' }, 'm'], ['circle', { cx: 16, cy: 22, r: 2.5 }, 'f'], ['circle', { cx: 24, cy: 22, r: 2.5 }, 'f'], ['circle', { cx: 32, cy: 22, r: 2.5 }, 'f']],
  check: [['circle', { cx: 24, cy: 24, r: 19 }, 'm'], ['path', { d: 'M15 24l6 6 12-13' }, 'd']],
  compare: [['path', { d: 'M24 6v34M14 42h20M10 12h28' }, 's'], ['path', { d: 'M4 26l6-13 6 13a6 6 0 0 1-12 0z' }, 'a'], ['path', { d: 'M32 26l6-13 6 13a6 6 0 0 1-12 0z' }, 'a'], ['circle', { cx: 24, cy: 8, r: 3 }, 'm']],
  delivered: [['path', { d: 'M22 4l16 8v18L22 38 6 30V12z' }, 'm'], ['path', { d: 'M6 12l16 8 16-8-16-8z' }, 'a'], ['circle', { cx: 36, cy: 36, r: 9 }, 'a'], ['path', { d: 'M32 36l3 3 5-6' }, 'd']],
  discount: [['path', { d: 'M24 4h16c2 0 4 2 4 4v16L24 44 4 24z' }, 'm'], ['circle', { cx: 35, cy: 13, r: 3 }, 'a'], ['path', { d: 'M18 30l10-10' }, 'd'], ['circle', { cx: 18, cy: 21, r: 2 }, 'f'], ['circle', { cx: 28, cy: 30, r: 2 }, 'f']],
  flash: [['path', { d: 'M27 3L9 27h13l-3 18 20-26H26z' }, 'm']],
  gift: [['rect', { x: 7, y: 19, width: 34, height: 23, rx: 3 }, 'm'], ['rect', { x: 5, y: 12, width: 38, height: 9, rx: 2.5 }, 'a'], ['rect', { x: 21, y: 12, width: 6, height: 30 }, 'a'], ['path', { d: 'M24 12c-3-6-10-7-10-2 0 3 5 3 10 2zM24 12c3-6 10-7 10-2 0 3-5 3-10 2z' }, 'd']],
  globe: [['circle', { cx: 24, cy: 24, r: 19 }, 'm'], ['path', { d: 'M5 24h38M24 5c-6 6-8 12-8 19s2 13 8 19M24 5c6 6 8 12 8 19s-2 13-8 19' }, 'd']],
  heart: [['path', { d: 'M24 41S6 30 6 18c0-6 4-10 9-10 4 0 7 2 9 6 2-4 5-6 9-6 5 0 9 4 9 10 0 12-18 23-18 23z' }, 'm']],
  hot: [['path', { d: 'M24 44c-9 0-15-6-15-14 0-7 5-11 8-17 1 4 3 6 5 7 0-6 2-12 8-16 0 8 11 14 11 26 0 8-7 14-17 14z' }, 'm'], ['path', { d: 'M24 44c-4 0-7-3-7-7 0-4 4-6 6-10 2 3 8 5 8 10 0 4-3 7-7 7z' }, 'a']],
  lock: [['path', { d: 'M15 21v-6a9 9 0 0 1 18 0v6' }, 's'], ['rect', { x: 8, y: 20, width: 32, height: 24, rx: 6 }, 'm'], ['circle', { cx: 24, cy: 31, r: 3 }, 'f'], ['path', { d: 'M24 33v4' }, 'd']],
  new: [['path', { d: 'M24 4l4 13 13 4-13 4-4 13-4-13-13-4 13-4z' }, 'm'], ['path', { d: 'M38 30l2 6 6 2-6 2-2 6-2-6-6-2 6-2z' }, 'a'], ['path', { d: 'M10 32l1.5 4 4 1.5-4 1.5-1.5 4-1.5-4-4-1.5 4-1.5z' }, 'a']],
  orders: [['rect', { x: 9, y: 7, width: 30, height: 37, rx: 5 }, 'm'], ['rect', { x: 17, y: 3, width: 14, height: 8, rx: 3 }, 'a'], ['path', { d: 'M16 21h16M16 28h16M16 35h10' }, 'd']],
  party: [['path', { d: 'M5 43l10-28 18 18z' }, 'm'], ['path', { d: 'M9 32l7 7M12 23l13 13' }, 'd'], ['path', { d: 'M28 8c2 3 2 6 0 8M38 14c-3 0-5 2-6 5M40 26c-2-1-5-1-7 1' }, 's'], ['circle', { cx: 36, cy: 6, r: 2.5 }, 'a'], ['circle', { cx: 43, cy: 19, r: 2.2 }, 'a'], ['circle', { cx: 22, cy: 6, r: 2 }, 'a']],
  pin: [['path', { d: 'M24 45s-15-13-15-25a15 15 0 0 1 30 0c0 12-15 25-15 25z' }, 'm'], ['circle', { cx: 24, cy: 20, r: 6 }, 'a']],
  receipt: [['path', { d: 'M9 4h30v40l-5-3-5 3-5-3-5 3-5-3-5 3z' }, 'm'], ['path', { d: 'M16 14h16M16 21h16M16 28h10' }, 'd']],
  recent: [['circle', { cx: 24, cy: 24, r: 19 }, 'm'], ['path', { d: 'M24 13v11l7 5' }, 'd']],
  recommend: [['path', { d: 'M14 20l8-14c3 0 5 2 5 5l-1 7h11c3 0 5 3 4 6l-3 13c-1 3-3 5-6 5H14z' }, 'm'], ['rect', { x: 4, y: 20, width: 8, height: 22, rx: 3 }, 'a']],
  region: [['path', { d: 'M4 10l13-5 14 5 13-5v33l-13 5-14-5-13 5z' }, 'm'], ['path', { d: 'M17 5v33M31 10v33' }, 'd'], ['path', { d: 'M31 10l13-5v33l-13 5z' }, 'a']],
  shield: [['path', { d: 'M24 4l17 6v12c0 11-7 19-17 22C14 41 7 33 7 22V10z' }, 'm'], ['path', { d: 'M16 23l6 6 10-11' }, 'd']],
  truck: [['rect', { x: 3, y: 10, width: 26, height: 22, rx: 3 }, 'm'], ['path', { d: 'M29 17h8l7 8v7H29z' }, 'a'], ['circle', { cx: 12, cy: 35, r: 4.5 }, 'm'], ['circle', { cx: 36, cy: 35, r: 4.5 }, 'm'], ['circle', { cx: 12, cy: 35, r: 1.6 }, 'f'], ['circle', { cx: 36, cy: 35, r: 1.6 }, 'f']],
  warning: [['path', { d: 'M24 5l20 36H4z' }, 'm'], ['path', { d: 'M24 18v11' }, 'd'], ['circle', { cx: 24, cy: 35, r: 2 }, 'f']],
  // ---- kategoriyalar uchun qo'shimcha ----
  shirt: [['path', { d: 'M17 6l-9 5-4 9 6 3 2-3v22h24V20l2 3 6-3-4-9-9-5c-1 3-3.5 5-7 5s-6-2-7-5z' }, 'm'], ['path', { d: 'M17 6c1 3 3.5 5 7 5s6-2 7-5' }, 'd']],
  shoe: [['path', { d: 'M4 31c0-7 2-15 6-17l5 4c3 3 7 4 11 4l9 2c5 1 9 4 9 8v1H4z' }, 'm'], ['rect', { x: 4, y: 32, width: 40, height: 7, rx: 3.5 }, 'a'], ['path', { d: 'M15 21l3-3M19 24l3-3' }, 'd']],
  bag: [['path', { d: 'M17 18v-4a7 7 0 0 1 14 0v4' }, 's'], ['path', { d: 'M8 18h32l-3 24H11z' }, 'm'], ['rect', { x: 8, y: 18, width: 32, height: 5 }, 'a']],
  cap: [['path', { d: 'M24 30h19c0 3-3 5-6 5H24z' }, 'a'], ['path', { d: 'M7 30a17 15 0 0 1 34 0z' }, 'm'], ['path', { d: 'M24 15v15' }, 'd']],
  cosmetics: [['rect', { x: 15, y: 24, width: 18, height: 20, rx: 3 }, 'm'], ['rect', { x: 17, y: 16, width: 14, height: 9, rx: 1.5 }, 'a'], ['path', { d: 'M18 16V9c0-3 3-5 6-6 3 1 6 3 6 6v7z' }, 'a'], ['path', { d: 'M19 31h10' }, 'd']],
  apple: [['path', { d: 'M24 15c0-5 3-9 8-10 0 5-3 9-8 10z' }, 'a'], ['path', { d: 'M24 16c-3-3-8-3-11 0-5 4-5 13-1 20 3 5 6 8 9 7 2-1 4-1 6 0 3 1 6-2 9-7 4-7 4-16-1-20-3-3-8-3-11 0z' }, 'm']],
  honey: [['rect', { x: 13, y: 6, width: 22, height: 8, rx: 2 }, 'a'], ['path', { d: 'M12 14h24c3 0 4 2 4 4v20c0 4-3 6-6 6H14c-3 0-6-2-6-6V18c0-2 1-4 4-4z' }, 'm'], ['rect', { x: 13, y: 24, width: 22, height: 11, rx: 3 }, 'a']],
  bread: [['ellipse', { cx: 24, cy: 25, rx: 20, ry: 17 }, 'm'], ['ellipse', { cx: 24, cy: 25, rx: 9, ry: 8 }, 'a'], ['circle', { cx: 24, cy: 25, r: 1.4 }, 'f'], ['circle', { cx: 20, cy: 22, r: 1.2 }, 'f'], ['circle', { cx: 28, cy: 28, r: 1.2 }, 'f'], ['circle', { cx: 28, cy: 22, r: 1.2 }, 'f'], ['circle', { cx: 20, cy: 28, r: 1.2 }, 'f']],
  flower: [['path', { d: 'M24 26v18' }, 's'], ['path', { d: 'M24 39c-6 0-10-4-11-9 6 0 10 3 11 9z' }, 'a'], ['path', { d: 'M24 35c5 0 9-3 10-8-5 0-9 3-10 8z' }, 'a'], ['path', { d: 'M14 9l5 4 5-8 5 8 5-4v9c0 6-4 10-10 10s-10-4-10-10z' }, 'm']],
  basket: [['path', { d: 'M12 20a12 12 0 0 1 24 0' }, 's'], ['circle', { cx: 18, cy: 19, r: 5 }, 'a'], ['circle', { cx: 29, cy: 18, r: 5.5 }, 'a'], ['path', { d: 'M4 21h40l-5 22H9z' }, 'm'], ['path', { d: 'M8 29h32M10 36h28' }, 'd']],
  teddy: [['ellipse', { cx: 24, cy: 40, rx: 12, ry: 7 }, 'm'], ['circle', { cx: 12.5, cy: 11, r: 6 }, 'm'], ['circle', { cx: 35.5, cy: 11, r: 6 }, 'm'], ['circle', { cx: 24, cy: 22, r: 12.5 }, 'm'], ['ellipse', { cx: 24, cy: 27, rx: 6.5, ry: 5 }, 'a'], ['circle', { cx: 19, cy: 19, r: 1.7 }, 'f'], ['circle', { cx: 29, cy: 19, r: 1.7 }, 'f'], ['circle', { cx: 24, cy: 25.5, r: 1.8 }, 'f']],
  car: [['path', { d: 'M5 31v-6c0-2 1-3 3-3l5-8c1-2 3-3 5-3h12c2 0 4 1 5 3l5 8c2 0 3 1 3 3v6c0 1-1 2-2 2H7c-1 0-2-1-2-2z' }, 'm'], ['path', { d: 'M17 14h6v8H12zM26 14h5l5 8H26z' }, 'a'], ['circle', { cx: 14, cy: 33, r: 5.5 }, 'a'], ['circle', { cx: 34, cy: 33, r: 5.5 }, 'a']],
  blocks: [['rect', { x: 5, y: 26, width: 17, height: 16, rx: 3 }, 'm'], ['rect', { x: 26, y: 26, width: 17, height: 16, rx: 3 }, 'a'], ['rect', { x: 15.5, y: 8, width: 17, height: 16, rx: 3 }, 'm']],
  ball: [['circle', { cx: 24, cy: 24, r: 19 }, 'm'], ['path', { d: 'M24 5c-6 5-8 12-8 19s2 14 8 19M5 24h38' }, 'd'], ['path', { d: 'M24 5c7 5 10 12 10 19s-3 14-10 19' }, 'd']],
  sofa: [['rect', { x: 9, y: 12, width: 30, height: 16, rx: 5 }, 'a'], ['path', { d: 'M4 22c0-3 2-5 5-5s5 2 5 5v4h20v-4c0-3 2-5 5-5s5 2 5 5v14H4z' }, 'm'], ['path', { d: 'M8 36v5M40 36v5' }, 's']],
  book: [['path', { d: 'M24 10c-5-4-12-5-19-4v32c7-1 14 0 19 4 5-4 12-5 19-4V6c-7-1-14 0-19 4z' }, 'm'], ['path', { d: 'M24 10v32' }, 'd'], ['path', { d: 'M24 10c5-4 12-5 19-4v32c-7-1-14 0-19 4z' }, 'a']],
};

const attrs = o => Object.entries(o).map(([k, v]) => `${k}="${v}"`).join(' ');
// Uslublar ranglari
const LINE = { ink: '#141414', w: 2.4 };
// ice — ko'k chiziqli, ikkinchi qismi och ko'k bilan to'ldirilgan (Muzli ko'k dizayni)
const ICE = { ink: '#2563EB', fill: '#DBEAFE', w: 2.4 };
const SOFT = { m: ['#DB8659', '#B85C34'], a: ['#A7B868', '#71893A'], f: '#5A3622', d: '#FFF4E6', shadow: '#7A4A24' };
const GLOSSY = [
  { m: ['#FFC24B', '#FF7A1A'], a: ['#FF7EB3', '#E8336D'], f: '#7A2E12', shadow: '#FF6A1A' },
  { m: ['#7FDBFF', '#2E86FF'], a: ['#FFE066', '#FFB020'], f: '#0E3A7A', shadow: '#2E86FF' },
  { m: ['#C4F07A', '#3DBE5A'], a: ['#7FDBFF', '#2E86FF'], f: '#1B5E2A', shadow: '#2FA84F' },
  { m: ['#FF8A8A', '#F0364A'], a: ['#FFE066', '#FFB020'], f: '#7A1220', shadow: '#F0364A' },
  { m: ['#C9A2FF', '#7B4DFF'], a: ['#FF9ED0', '#FF4FA0'], f: '#3B1A8A', shadow: '#7B4DFF' },
];
// Har bir ikonka o'z rangida (nomidan aniqlanadi — har safar bir xil chiqadi)
const pickGlossy = name => GLOSSY[[...name].reduce((h, c) => (h * 31 + c.charCodeAt(0)) >>> 0, 7) % GLOSSY.length];

function render(name, style) {
  const shapes = G[name];
  let defs = '', body = '';
  if (style === 'ice') {
    for (const [t, a, r] of shapes) {
      const st = r === 'f' ? `fill="${ICE.ink}"` : `fill="${r === 'a' || r === 'm' ? ICE.fill : 'none'}" stroke="${ICE.ink}" stroke-width="${r === 'd' ? ICE.w * 0.9 : ICE.w}" stroke-linecap="round" stroke-linejoin="round"`;
      body += `<${t} ${attrs(a)} ${st}/>`;
    }
    return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 48 48">${body}</svg>`;
  }
  if (style === 'line') {
    for (const [t, a, r] of shapes) {
      const st = r === 'f' ? `fill="${LINE.ink}"` : `fill="none" stroke="${LINE.ink}" stroke-width="${r === 'd' ? LINE.w * 0.9 : LINE.w}" stroke-linecap="round" stroke-linejoin="round"`;
      body += `<${t} ${attrs(a)} ${st}/>`;
    }
    return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 48 48">${body}</svg>`;
  }
  const P = style === 'soft' ? SOFT : pickGlossy(name);
  defs = `<linearGradient id="m" x1="0" y1="0" x2=".35" y2="1"><stop offset="0" stop-color="${P.m[0]}"/><stop offset="1" stop-color="${P.m[1]}"/></linearGradient>` +
    `<linearGradient id="a" x1="0" y1="0" x2=".35" y2="1"><stop offset="0" stop-color="${P.a[0]}"/><stop offset="1" stop-color="${P.a[1]}"/></linearGradient>` +
    `<filter id="s" x="-25%" y="-25%" width="150%" height="160%"><feDropShadow dx="0" dy="${style === 'soft' ? 1.4 : 2}" stdDeviation="${style === 'soft' ? 1.2 : 1.6}" flood-color="${P.shadow}" flood-opacity="${style === 'soft' ? 0.28 : 0.4}"/></filter>`;
  for (const [t, a, r] of shapes) {
    const st = r === 'm' ? 'fill="url(#m)"' : r === 'a' ? 'fill="url(#a)"' :
      r === 's' ? 'fill="none" stroke="url(#m)" stroke-width="4.6" stroke-linecap="round" stroke-linejoin="round"' :
      r === 'f' ? `fill="${P.f}"` : `fill="none" stroke="${P.d || '#fff'}" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" opacity=".92"`;
    body += `<${t} ${attrs(a)} ${st}/>`;
  }
  let shine = '';
  if (style === 'glossy') {
    const clip = shapes.filter(s => s[2] === 'm' || s[2] === 'a').map(([t, a]) => `<${t} ${attrs(a)}/>`).join('');
    defs += `<radialGradient id="h" cx=".3" cy=".18" r=".62"><stop offset="0" stop-color="#fff" stop-opacity=".75"/><stop offset="1" stop-color="#fff" stop-opacity="0"/></radialGradient><clipPath id="c">${clip}</clipPath>`;
    shine = `<g clip-path="url(#c)"><ellipse cx="17" cy="11" rx="21" ry="14" fill="url(#h)"/></g>`;
  }
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 48 48"><defs>${defs}</defs><g filter="url(#s)">${body}</g>${shine}</svg>`;
}

const OUT = path.join(__dirname, '..', 'icons', 't');
for (const style of ['line', 'soft', 'glossy', 'ice']) {
  fs.mkdirSync(path.join(OUT, style), { recursive: true });
  for (const name of Object.keys(G)) fs.writeFileSync(path.join(OUT, style, name + '.svg'), render(name, style));
}
console.log(`${Object.keys(G).length} ta ikonka × 3 uslub → icons/t/`);
module.exports = { G, render };
