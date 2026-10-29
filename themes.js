// ===== DO'KON DIZAYNLARI: tanlangan mavzuni qo'llash (ranglar themes.css da) =====
// Mavzu sahifa chizilishidan oldin qo'yiladi (window.SHOP_THEME ni server beradi), shuning uchun eski dizayn miltillamaydi.
(function () {
  var THEMES = {
    neon: { name: 'Neon tun', desc: "Elektronika va gadjetlar", bg: '#050833', icons: 'webp', fonts: null },
    minimal: { name: 'Oq minimal', desc: 'Kiyim, poyabzal, kosmetika', bg: '#F3F2EE', icons: 'line', fonts: 'Inter:wght@300;400;500;600;700;800' },
    warm: { name: 'Iliq tabiiy', desc: "Oziq-ovqat, gul, qo'l ishi", bg: '#F7F0E5', icons: 'soft', fonts: 'Lora:ital,wght@0,500;0,600;0,700;1,600&family=Inter:wght@400;500;600;700;800' },
    ice: { name: "Muzli ko'k", desc: 'Texnika, gadjet, zamonaviy do\'kon', bg: '#EEF3FA', icons: 'ice', fonts: 'Inter:wght@400;500;600;700;800' },
    bright: { name: 'Yorqin bozor', desc: "O'yinchoq, uy-ro'zg'or, sovg'a", bg: '#EFEBF3', icons: 'glossy', fonts: 'Nunito:wght@500;600;700;800;900' },
  };
  var root = document.documentElement;
  var cur = 'neon', curAccent = '';

  function hexRgb(h) {
    var m = /^#?([0-9a-f]{6})$/i.exec(String(h || ''));
    if (!m) return null;
    var n = parseInt(m[1], 16);
    return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
  }
  function loadFonts(t) {
    if (!t.fonts) return;
    var id = 'th-font-' + cur;
    if (document.getElementById(id)) return;
    var l = document.createElement('link');
    l.id = id; l.rel = 'stylesheet';
    l.href = 'https://fonts.googleapis.com/css2?family=' + t.fonts + '&display=swap';
    document.head.appendChild(l);
  }
  // Ikonka: neon — asl 3D rasmlar, boshqalari — shu dizayn uslubidagi SVG to'plam
  var missing = {};
  // Asl 3D (webp) ikonkalar; neon dizaynda yo'q nomlar (kiyim, oziq-ovqat...) yaltiroq SVG to'plamidan olinadi
  var WEBP = ' accessories all audio bell box cameras card cart chat check compare delivered discount drones flash games gift globe heart hot laptops lock new orders party phone phones pin receipt recent recommend region shield truck tv warning store addhome fullscreen code ';
  var ADMIN_SEL = '#admin, #adminLock, #addModal, #editModal, #chekModal, .admin-scope';
  // ?v= — ikonkalar 7 kun keshlanadi; rasmlar almashtirilganda versiyani oshiring (2 — iOS uslubidagi to'plam)
  var WEBP_V = '?v=2';
  function neonSrc(name) { return WEBP.indexOf(' ' + name + ' ') >= 0 ? 'icons/' + name + '.webp' + WEBP_V : 'icons/t/glossy/' + name + '.svg'; }
  function iconSrc(name) {
    var t = THEMES[cur];
    if (!t || t.icons === 'webp') return neonSrc(name);
    return missing[t.icons + '/' + name] ? 'icons/' + name + '.webp' : 'icons/t/' + t.icons + '/' + name + '.svg';
  }
  var ICON_RE = /(^|\/)icons\/(?:t\/[a-z]+\/)?([a-z0-9-]+)\.(?:webp|svg)(\?.*)?$/;
  function fixImg(img) {
    var src = img.getAttribute('src');
    if (!src) return;
    var m = ICON_RE.exec(src);
    if (!m) return;
    // Admin panel har doim neon ko'rinishda — u yerda asl ikonkalar
    var want = img.closest && img.closest(ADMIN_SEL) ? neonSrc(m[2]) : iconSrc(m[2]);
    // Bir marta almashtiramiz; rasm ochilmay boshqa kod (xato bo'lsa) o'zgartirsa — qayta tegmaymiz
    if (src === want || img.__thSet === want) return;
    img.__thSet = want;
    img.setAttribute('src', want);
  }
  function fixAll(node) {
    if (!node || node.nodeType !== 1) return;
    if (node.tagName === 'IMG') fixImg(node);
    var list = node.querySelectorAll ? node.querySelectorAll('img[src*="icons/"]') : [];
    for (var i = 0; i < list.length; i++) fixImg(list[i]);
  }
  // Dizayn to'plamida yo'q ikonka — jimgina asl rasmga qaytamiz (ilovaning boshqa "rasm ochilmadi" ishlovchilari ishlamasin)
  document.addEventListener('error', function (e) {
    var img = e.target;
    if (!img || img.tagName !== 'IMG' || !img.__thSet) return;
    var m = ICON_RE.exec(img.getAttribute('src') || '');
    if (!m || !/\.svg/.test(img.getAttribute('src'))) return;
    e.stopImmediatePropagation();
    missing[THEMES[cur].icons + '/' + m[2]] = 1;
    img.__thSet = 'icons/' + m[2] + '.webp';
    img.setAttribute('src', img.__thSet);
  }, true);
  var obs = null;
  function watch() {
    if (obs || !document.body) return;
    obs = new MutationObserver(function (muts) {
      for (var i = 0; i < muts.length; i++) {
        var m = muts[i];
        if (m.type === 'attributes') fixImg(m.target);
        else if (m.type === 'characterData') swapNode(m.target);
        else for (var j = 0; j < m.addedNodes.length; j++) { fixAll(m.addedNodes[j]); swapTree(m.addedNodes[j]); }
      }
    });
    obs.observe(document.body, { childList: true, subtree: true, characterData: true, attributes: true, attributeFilter: ['src'] });
  }

  // Har bir dizaynning o'z matnlari (faqat o'zbekcha interfeysda; ruschada tarjimalar ishlaydi)
  var TEXTS = {
    minimal: { "Yangi qo'shilganlar": 'Yangi kelganlar', 'Mahsulotlar': 'Barcha mahsulotlar', "Ko'p sotilganlar": "Ko'p tanlanganlar", 'Mahsulot qidirish...': 'Qidirish', "Savat bo'sh": "Savatingiz bo'sh" },
    warm: { "Yangi qo'shilganlar": 'Yangi kelganlar', 'Mahsulotlar': 'Barcha mahsulotlar', "Ko'p sotilganlar": 'Eng sevimlilar', 'Mahsulot qidirish...': 'Nima qidiryapsiz?', "Savat bo'sh": "Savatingiz hali bo'sh" },
    bright: { "Yangi qo'shilganlar": 'Yangi kelganlar 🎉', 'Mahsulotlar': 'Hammasi shu yerda', "Ko'p sotilganlar": "Eng ko'p sotilganlar 🔥", 'Mahsulot qidirish...': 'Nimani qidiramiz?', "Savat bo'sh": 'Savat hali bo\'sh 🛒' },
  };
  function langRu() { try { return localStorage.getItem('ts_lang') === 'ru'; } catch (e) { return false; } }
  var textNodes = [];   // almashtirilgan matnlar: asl holiga qaytarish uchun
  function swapNode(n) {
    var map = TEXTS[cur];
    if (n.nodeType === 3) {
      if (n.__thOrig !== undefined) { if (n.nodeValue !== n.__thNew) n.__thOrig = undefined; else return; }
      var k = n.nodeValue.trim();
      if (map && map[k] && !langRu() && !(n.parentElement && n.parentElement.closest(ADMIN_SEL))) {
        n.__thOrig = n.nodeValue; n.__thNew = n.nodeValue.replace(k, map[k]); n.nodeValue = n.__thNew; textNodes.push(n);
      }
    } else if (n.nodeType === 1 && n.tagName === 'INPUT') {
      var ph = n.getAttribute('data-th-ph') || n.getAttribute('placeholder');
      if (!ph) return;
      if (map && map[ph] && !langRu()) { n.setAttribute('data-th-ph', ph); n.setAttribute('placeholder', map[ph]); }
      else if (n.hasAttribute('data-th-ph')) { n.setAttribute('placeholder', n.getAttribute('data-th-ph')); n.removeAttribute('data-th-ph'); }
    }
  }
  function swapTree(root) {
    if (!root) return;
    if (root.nodeType === 3) return swapNode(root);
    if (root.nodeType !== 1) return;
    var w = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    var n; while ((n = w.nextNode())) swapNode(n);
    if (root.tagName === 'INPUT') swapNode(root);
    var ins = root.querySelectorAll ? root.querySelectorAll('input[placeholder]') : [];
    for (var i = 0; i < ins.length; i++) swapNode(ins[i]);
  }
  function restoreTexts() {
    textNodes.forEach(function (n) { if (n.__thOrig !== undefined && n.nodeValue === n.__thNew) n.nodeValue = n.__thOrig; n.__thOrig = undefined; });
    textNodes = [];
  }
  window.refreshThemeTexts = function () { restoreTexts(); if (document.body) swapTree(document.body); };

  function setTgColors(bg) {
    try {
      var tg = window.Telegram && Telegram.WebApp;
      if (!tg) return;
      tg.setHeaderColor && tg.setHeaderColor((THEMES[cur] && THEMES[cur].header) || bg);
      tg.setBackgroundColor && tg.setBackgroundColor(bg);
      tg.setBottomBarColor && tg.setBottomBarColor(bg);
    } catch (e) {}
  }

  function apply(id, opts) {
    opts = opts || {};
    if (!THEMES[id]) id = 'neon';
    cur = id;
    root.setAttribute('data-theme', id);
    var t = THEMES[id];
    loadFonts(t);
    // Do'kon egasining brend rangi (ixtiyoriy): urg'u rangi va gradient almashadi
    var acc = hexRgb(opts.accent);
    curAccent = acc ? opts.accent : '';
    ['--accent', '--ac-rgb', '--grad', '--ac3-rgb'].forEach(function (k) { root.style.removeProperty(k); });
    if (acc) {
      var dk = acc.map(function (c) { return Math.round(c * 0.78); });
      root.style.setProperty('--accent', opts.accent);
      root.style.setProperty('--ac-rgb', acc.join(' '));
      root.style.setProperty('--ac3-rgb', acc.join(' '));
      root.style.setProperty('--grad', 'linear-gradient(135deg, ' + opts.accent + ' 0%, rgb(' + dk.join(',') + ') 100%)');
    }
    root.style.backgroundColor = t.bg;
    setTgColors(t.bg);
    if (document.body) { fixAll(document.body); restoreTexts(); swapTree(document.body); }
    watch();
    try { document.dispatchEvent(new CustomEvent('themechange', { detail: { id: id } })); } catch (e) {}
  }

  // Barcha dizaynlar: pastki menyuda iOS'dagidek suyuq shisha "linza" — bosilgan tugmaga sakrab o'tadi, barmoq bilan surib tanlash mumkin
  function lensSetup() {
    var nav = document.querySelector('.tab-nav');
    if (!nav || nav.__lens) return;
    var lens = document.createElement('span');
    lens.className = 'th-lens';
    nav.insertBefore(lens, nav.firstChild);
    nav.__lens = lens;
    function btns() { return [].filter.call(nav.querySelectorAll('.tab-btn'), function (b) { return b.offsetWidth > 0 && !b.closest('.th-mag'); }); }
    function put(b, x) {
      if (!b) return;
      lens.style.width = b.offsetWidth + 'px';
      lens.style.height = b.offsetHeight + 'px';
      lens.style.top = b.offsetTop + 'px';
      lens.style.setProperty('--lx', (x == null ? b.offsetLeft : x) + 'px');
    }
    function sync() { if (!nav.classList.contains('th-drag')) put(nav.querySelector(':scope > .tab-btn.active')); }
    new MutationObserver(sync).observe(nav, { subtree: true, attributes: true, attributeFilter: ['class'] });
    window.addEventListener('load', sync);
    window.addEventListener('resize', sync);
    document.addEventListener('themechange', function () { setTimeout(sync, 0); });
    setTimeout(sync, 0);

    var start = null, drag = false, under = null, swallow = false;
    function at(x) {
      var list = btns(), best = null, d = 1e9;
      list.forEach(function (b) { var r = b.getBoundingClientRect(), c = Math.abs(r.left + r.width / 2 - x); if (c < d) { d = c; best = b; } });
      return best;
    }
    function haptic() { try { Telegram.WebApp.HapticFeedback.selectionChanged(); } catch (e) {} }
    nav.addEventListener('pointerdown', function (e) {
      if (getComputedStyle(lens).display === 'none') return;
      start = { x: e.clientX, y: e.clientY }; drag = false; under = at(e.clientX);
      nav.classList.add('th-press');
      // Bosib turilsa (≈0,13 s) — linza kattalashadi va ostidagi tugma ko'tariladi (surmasdan ham).
      // Tez bosishda katta linza chiqmaydi: linza yangi tugmaga yumshoq "sakrab" o'tadi (silliq, qotmaydi)
      clearTimeout(holdT);
      var pid = e.pointerId, cx0 = e.clientX;
      holdT = setTimeout(function () { if (start && !drag) beginDrag({ pointerId: pid, clientX: px || cx0 }); }, 130);
      px = e.clientX;
    });
    var holdT = 0;
    // Silliqlik uchun: o'lchamlar surish boshida bir marta o'qiladi, har kadrda (requestAnimationFrame) faqat transform yoziladi
    var geo = null, px = 0, raf = 0;
    function measure() {
      var list = btns(), nr = nav.getBoundingClientRect();
      if (!list.length) return null;
      var ref = list.filter(function (b) { return b.classList.contains('active'); })[0] || list[0];
      var g = { list: list, left: nr.left + nav.clientLeft, w: ref.offsetWidth + 16, h: ref.offsetHeight + 16, top: ref.offsetTop - 8,
        c: list.map(function (b) { return b.offsetLeft + b.offsetWidth / 2; }), bw: list.map(function (b) { return b.offsetWidth; }) };
      g.min = list[0].offsetLeft - 14;
      g.max = list[list.length - 1].offsetLeft + list[list.length - 1].offsetWidth - g.w + 14;
      return g;
    }
    // Prujina fizikasi: linza barmoqqa "suyuqlik"dek ergashadi — tezlikka qarab cho'ziladi, to'xtaganda ozgina tebranib joyiga tushadi
    var K = 0.2, D = 0.7;
    function nearest(cx) {
      var best = 0, bd = 1e9;
      geo.c.forEach(function (c, k) { var d = Math.abs(cx - c); if (d < bd) { bd = d; best = k; } });
      return geo.list[best];
    }
    function frame() {
      raf = 0;
      if (!geo || !drag) return;
      var tx = Math.max(geo.min, Math.min(geo.max, px - geo.left - geo.w / 2));
      geo.sv = (geo.sv + (tx - geo.sx) * K) * D;
      geo.sx += geo.sv;
      if (Math.abs(tx - geo.sx) < 0.05 && Math.abs(geo.sv) < 0.05) { geo.sx = tx; geo.sv = 0; }
      var st = Math.min(Math.abs(geo.sv) / 40, 0.2), cx = geo.sx + geo.w / 2;
      lens.style.transform = 'translate3d(' + geo.sx.toFixed(2) + 'px,0,0) scale(' + (1 + st).toFixed(3) + ',' + (1 - st * 0.45).toFixed(3) + ')';
      // Suv tomchisi effekti: linza chetidagi halqada menyuning kattalashtirilgan nusxasi — narsalar chetda "egilib" ko'rinadi
      if (geo.mag) {
        geo.mag.style.transformOrigin = (geo.sx + geo.w / 2).toFixed(2) + 'px ' + (geo.top + geo.h / 2) + 'px';
        geo.mag.style.transform = 'translate3d(' + (-geo.sx).toFixed(2) + 'px,' + (-geo.top) + 'px,0) scale(1.32)';
      }
      geo.x = geo.sx;
      // Linza yaqinlashgan sari tugma kattalashib yuqoriga ko'tariladi; linza markaziga kelganda butunlay uning ustida turadi
      geo.list.forEach(function (b, k) {
        var d = Math.abs(cx - geo.c[k]), t = Math.max(0, Math.min(1, 1 - d / ((geo.w + geo.bw[k]) / 2)));
        t = t * t * (3 - 2 * t);
        b.style.transform = t > 0.002 ? 'translate3d(0,' + (-9 * t).toFixed(2) + 'px,0) scale(' + (1 + 0.3 * t).toFixed(3) + ')' : '';
      });
      // Tanlov barmoq ostidagi tugma bo'yicha (linza kechiksa ham)
      var nb = nearest(px - geo.left);
      if (nb !== under) { under = nb; haptic(); }
      raf = requestAnimationFrame(frame);
    }
    nav.addEventListener('pointermove', function (e) {
      if (!start) return;
      px = e.clientX;
      if (!drag && Math.abs(e.clientX - start.x) > 6) beginDrag(e);
    });
    function beginDrag(e) {
      if (drag) return;
      geo = measure(); if (!geo) return;
      drag = true; nav.classList.add('th-drag');
      lens.style.width = geo.w + 'px'; lens.style.height = geo.h + 'px'; lens.style.top = geo.top + 'px';
      // Linza ichidagi menyu nusxasi (faqat ko'rinish uchun: bosilmaydi, id'lar olib tashlanadi)
      var mag = lens.__mag;
      if (!mag) { mag = document.createElement('div'); mag.className = 'th-mag'; mag.setAttribute('aria-hidden', 'true'); lens.appendChild(mag); lens.__mag = mag; }
      var cs = getComputedStyle(nav);
      mag.style.width = nav.clientWidth + 'px'; mag.style.height = nav.clientHeight + 'px';
      mag.style.padding = cs.paddingTop + ' ' + cs.paddingRight + ' ' + cs.paddingBottom + ' ' + cs.paddingLeft;
      mag.innerHTML = geo.list.map(function (b) { return b.outerHTML; }).join('');
      [].forEach.call(mag.querySelectorAll('[id],[onclick]'), function (el) { el.removeAttribute('id'); el.removeAttribute('onclick'); });
      geo.mag = mag;
      try { nav.setPointerCapture(e.pointerId); } catch (_) {}
      // Linza o'zining hozirgi joyidan barmoq tomon prujinadek uchib keladi
      var act = geo.list.filter(function (b) { return b.classList.contains('active'); })[0];
      geo.sx = act ? act.offsetLeft - (geo.w - act.offsetWidth) / 2 : px - geo.left - geo.w / 2; geo.sv = 0;
      px = e.clientX;
      under = nearest(px - geo.left); haptic();  // darhol: tez bosishda ham ostidagi tugma aniqlanadi
      if (raf) cancelAnimationFrame(raf);
      frame();
    }
    function end(e, cancel) {
      if (!start) return;
      clearTimeout(holdT);
      if (!drag) {
        // Oddiy bosish: brauzerning o'z click'i sahifani ochadi; linza yumshoq sakrab o'tadi
        nav.classList.remove('th-press', 'th-hop'); void lens.offsetWidth; nav.classList.add('th-hop');
        setTimeout(function () { nav.classList.remove('th-hop'); }, 520);
        start = null;
        return;
      }
      nav.classList.remove('th-press', 'th-drag');
      if (raf) { cancelAnimationFrame(raf); raf = 0; }
      if (geo && geo.x != null) lens.style.setProperty('--lx', geo.x + 'px');  // linza qo'yib yuborilgan joydan sakrab o'tsin
      lens.style.transform = '';
      if (geo) geo.list.forEach(function (b) { b.style.transform = ''; });
      if (lens.__mag) lens.__mag.innerHTML = '';
      geo = null;
      if (drag) {
        swallow = true; setTimeout(function () { swallow = false; }, 400);
        if (!under && start) under = at(start.x);
        if (!cancel && under && !under.classList.contains('active')) under.click();
        else sync();
      }
      start = null; drag = false;
    }
    nav.addEventListener('pointerup', function (e) { end(e, false); });
    nav.addEventListener('pointercancel', function (e) { end(e, true); });
    window.addEventListener('pointerup', function (e) { end(e, false); });
    window.addEventListener('touchend', function (e) { end(e, false); });
    window.addEventListener('touchcancel', function (e) { end(e, true); });
    // Surib tanlangandan keyin brauzerning qo'shimcha "click"ini yutamiz (ikki marta o'tmasin)
    nav.addEventListener('click', function (e) {
      if (!e.isTrusted) return;
      if (swallow) { e.stopPropagation(); e.preventDefault(); swallow = false; return; }
      // Oddiy bosish: avval linza harakatini boshlaymiz, sahifani esa keyingi kadrda ochamiz —
      // og'ir sahifa chizilishi animatsiyani "qotirmasin" (CSS animatsiya alohida oqimda davom etadi)
      var b = e.target.closest && e.target.closest('.tab-btn');
      if (!b || b.classList.contains('active') || getComputedStyle(lens).display === 'none') return;
      e.stopPropagation(); e.preventDefault();
      put(b);
      requestAnimationFrame(function () { requestAnimationFrame(function () { b.click(); }); });
    }, true);
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', lensSetup); else lensSetup();

  window.THEMES = THEMES;
  window.themeIcon = iconSrc;
  window.themeBg = function () { return THEMES[cur].bg; };
  window.themeHeader = function () { return THEMES[cur].header || THEMES[cur].bg; };
  window.applyTheme = apply;
  window.currentTheme = function () { return { id: cur, accent: curAccent }; };
  // Ko'rib chiqish: saqlamasdan qo'llaydi (admin "Ko'rib chiqish" tugmasi va testlar uchun)
  window.previewTheme = function (id, accent) { apply(id, { accent: accent }); };

  var init = window.SHOP_THEME || {};
  if (window.__QA_THEME) init = { id: window.__QA_THEME };
  apply(init.id || 'neon', { accent: init.accent });
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', function () { apply(cur, { accent: curAccent }); });
})();
