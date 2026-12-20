// ===== DO'KON DIZAYNLARI: tanlangan mavzuni qo'llash (ranglar themes.css da) =====
// Mavzu sahifa chizilishidan oldin qo'yiladi (window.SHOP_THEME ni server beradi), shuning uchun eski dizayn miltillamaydi.
(function () {
  var THEMES = {
    neon: { name: 'Neon tun', desc: "Elektronika va gadjetlar", bg: '#080D1B', icons: 'webp', fonts: null },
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
  var WEBP = ' accessories all audio bell box cameras card cart chat check compare delivered discount drones flash games gift globe heart hot laptops lock new orders party phone phones pin receipt recent recommend region shield truck tv warning store addhome fullscreen code users stats settings ';
  var ADMIN_SEL = '#admin, #adminLock, #addModal, #editModal, #chekModal, .admin-scope';
  // ?v= — ikonkalar 7 kun keshlanadi; rasmlar almashtirilganda versiyani oshiring (2 — iOS uslubidagi to'plam)
  var WEBP_V = '?v=2';
  function neonSrc(name) { return WEBP.indexOf(' ' + name + ' ') >= 0 || missing['glossy/' + name] ? 'icons/' + name + '.webp' + WEBP_V : 'icons/t/glossy/' + name + '.svg'; }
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
    if (!m || img.hasAttribute('data-keep-src')) return;   // brend logotiplari (Click va h.k.) almashtirilmaydi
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
    // Qaysi to'plamda yo'qligi so'ralgan manzildan olinadi (neon dizayn yaltiroq to'plamdan so'raydi) —
    // aks holda rasm SVG <-> WEBP orasida cheksiz almashinib, serverga to'xtovsiz 404 so'rov ketardi
    var set = /icons\/t\/([a-z]+)\//.exec(img.getAttribute('src') || '');
    missing[(set ? set[1] : THEMES[cur].icons) + '/' + m[2]] = 1;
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
  // ===== Pastki menyu linzasi uchun WebGL shader ("optik linza") =====
  // Brauzer HTML'ni to'g'ridan-to'g'ri shader'ga bera olmaydi, shuning uchun menyuning tasviri (fon, ikonkalar,
  // yozuvlar, belgi nuqtalar) canvas'ga chiziladi va shader uni linza ichida real vaqtda buzadi:
  // markazda kattalashtirish, chetida kuchli sinish (siqilish), kamalak (xromatik) ajralish, qirralarda yorug'lik.
  // Faqat CSS'da --lens-shader: 1 bo'lgan dizaynda (neon) va WebGL bor joyda; aks holda oddiy CSS linza qoladi.
  function makeLensShader(nav, lens) {
    var cv = document.createElement('canvas');
    cv.className = 'th-lens-gl';
    var gl = cv.getContext('webgl', { premultipliedAlpha: false, alpha: true, antialias: false }) || cv.getContext('experimental-webgl');
    if (!gl) return null;
    var VS = 'attribute vec2 p;varying vec2 v;void main(){v=p*0.5+0.5;gl_Position=vec4(p,0.,1.);}';
    // Tomchi shakli: qutining (L) markazida cho'zilgan kapsula — D = (—, yarim uzunlik, yarim balandlik, oldinga qarab qalinlashish).
    // A — optika kuchi (0: tinch kapsula, 1: to'liq tomchi). Soya ham shu yerda chiziladi (CSS box-shadow quti shaklini beradi).
    var FS = [
      'precision mediump float;',
      'uniform sampler2D t;uniform vec2 ts;uniform vec4 L;uniform vec4 D;uniform float A;uniform vec3 bg;varying vec2 v;',
      'vec4 S(vec2 px){vec2 u=px/ts;if(u.x<0.||u.y<0.||u.x>1.||u.y>1.)return vec4(bg,1.);vec4 c=texture2D(t,u);return vec4(mix(bg,c.rgb,c.a),1.);}',
      // Qirragacha masofa (ichkarida musbat, px) va tashqi normal; oldingi tomon (D.w belgisi bo'yicha) biroz qalinroq — tomchi
      'float sd(vec2 q,out vec2 n){float rr=D.z*(1.+D.w*clamp(q.x/max(D.y,1.),-1.,1.));float a=max(D.y-rr,0.);',
      ' float dx=max(abs(q.x)-a,0.);float d=length(vec2(dx,q.y));n=d>0.001?vec2(sign(q.x)*dx,q.y)/d:vec2(0.,1.);return rr-d;}',
      'void main(){',
      ' vec2 p=vec2(v.x,1.-v.y)*L.zw;vec2 q=p-L.zw*0.5;vec2 n;float e=sd(q,n);',
      ' vec2 n2;float es=sd(q-vec2(0.,2.5),n2);float sh=0.30*smoothstep(-8.,0.,es)*smoothstep(-8.,-1.,es);',  // yumshoq soya pastda
      ' float B=min(24.,D.z*0.9);float k=clamp(1.-e/B,0.,1.);k=k*k*(3.-2.*k);',   // qirra halqasi
      ' float mg=1.+0.12*A;vec2 base=L.xy+L.zw*0.5+q/mg;',                         // markazda 1.12x kattalashtirish
      ' float kr=clamp(1.-e/B,0.,1.);vec2 o=-n*kr*sqrt(kr)*5.*A;',                                                       // chetda sinish ichkariga: qirra yonidagi tasvir biroz kattalashadi (tashqariga — oq o'roq berardi); qirrada ~1,4x, ichkariga silliq so'nadi — harflar buklanmaydi
      ' vec3 c=vec3(S(base+o*1.015).r,S(base+o).g,S(base+o*0.985).b);',           // deyarli sezilmas xromatik ajralish
      ' c=mix(c,vec3(0.30,0.38,0.70),0.12);c+=vec3(0.015,0.018,0.03)*smoothstep(0.,1.,-q.y/max(D.z,1.)+0.4);',                                       // muzli shisha tusi
      ' c=mix(c,vec3(0.03,0.04,0.08),0.10*k*k*A);',                                 // chetda yengil chuqurlik
      ' float men=smoothstep(4.5,2.2,e)*smoothstep(0.9,2.2,e);c*=1.-0.10*men*A;',   // menisk: qirra ichidagi nozik qorong'i chiziq
      ' vec2 lt=normalize(vec2(-0.45,-0.89));',
      ' float sp=pow(max(dot(n,lt),0.),4.)*smoothstep(8.,1.,e)*smoothstep(0.,1.2,e);c+=sp*0.30*vec3(0.88,0.93,1.0);',  // kumush-ko'k yaltirash (chap-yuqori)
      ' float ca=pow(max(dot(n,-lt),0.),3.)*smoothstep(6.,1.5,e)*smoothstep(0.5,2.,e);c+=ca*0.10*vec3(0.85,0.90,1.0);', // qarama-qarshi tomonda yig'ilgan yorug'lik
      ' float band=smoothstep(8.,1.,e)*smoothstep(0.,1.4,e);c+=band*0.15*vec3(0.88,0.92,1.0);c+=smoothstep(14.,3.,e)*0.05*vec3(0.80,0.86,1.0);',               // butun aylana bo'ylab yumshoq ichki nur
      ' float top=max(-n.y,0.);float bot=max(n.y,0.);float rim=smoothstep(1.1,0.,e);c+=rim*(0.62*top+0.36*bot+0.30);', // ingichka kumush qirra
      ' float al=smoothstep(0.,1.2,e);float oa=al+sh*(1.-al);',
      ' gl_FragColor=vec4(c*al/max(oa,0.001),oa);}'
    ].join('\n');
    function sh(type, src) { var s = gl.createShader(type); gl.shaderSource(s, src); gl.compileShader(s); return gl.getShaderParameter(s, gl.COMPILE_STATUS) ? s : null; }
    var vs = sh(gl.VERTEX_SHADER, VS), fs = sh(gl.FRAGMENT_SHADER, FS);
    if (!vs || !fs) return null;
    var pr = gl.createProgram(); gl.attachShader(pr, vs); gl.attachShader(pr, fs); gl.linkProgram(pr);
    if (!gl.getProgramParameter(pr, gl.LINK_STATUS)) return null;
    gl.useProgram(pr);
    var buf = gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER, buf);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
    var ap = gl.getAttribLocation(pr, 'p'); gl.enableVertexAttribArray(ap); gl.vertexAttribPointer(ap, 2, gl.FLOAT, false, 0, 0);
    var tex = gl.createTexture(); gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    var U = { t: gl.getUniformLocation(pr, 't'), ts: gl.getUniformLocation(pr, 'ts'), L: gl.getUniformLocation(pr, 'L'), D: gl.getUniformLocation(pr, 'D'), A: gl.getUniformLocation(pr, 'A'), bg: gl.getUniformLocation(pr, 'bg') };
    gl.uniform1i(U.t, 0);
    lens.appendChild(cv);

    var M = 24, snap = document.createElement('canvas'), sctx = snap.getContext('2d'), imgs = {}, dpr = 1, bgc = [0.05, 0.08, 0.16];
    function rgb(str) { var m = /rgba?\(([^)]+)\)/.exec(str || ''); if (!m) return null; var a = m[1].split(',').map(parseFloat); return a; }
    // Ikonka (SVG) rasm sifatida — rangi va qalinligi hisoblangan qiymatlar bilan
    function iconImg(svg) {
      var cs = getComputedStyle(svg), c = svg.cloneNode(true);
      c.setAttribute('xmlns', 'http://www.w3.org/2000/svg');
      c.setAttribute('style', 'stroke:' + cs.stroke + ';fill:' + cs.fill + ';fill-opacity:' + cs.fillOpacity + ';stroke-width:' + cs.strokeWidth + ';stroke-linecap:round;stroke-linejoin:round');
      var src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(new XMLSerializer().serializeToString(c));
      var im = imgs[src];
      if (!im) { im = imgs[src] = new Image(); im.onload = function () { if (state) { build(); upload(); } }; im.src = src; }
      return im;
    }
    var bgImg = null, bgSrc = '';
    function pageBg() {
      var m = /url\(["']?([^"')]+)["']?\)/.exec(getComputedStyle(document.body, '::before').backgroundImage || '');
      if (!m) return null;
      if (m[1] !== bgSrc) { bgSrc = m[1]; bgImg = new Image(); bgImg.onload = function () { if (state) { build(); upload(); } }; bgImg.src = bgSrc; }
      return bgImg;
    }
    var state = null;
    function build() {
      var nr = nav.getBoundingClientRect(), W = Math.ceil(nr.width + M * 2), H = Math.ceil(nr.height + M * 2);
      dpr = Math.min(window.devicePixelRatio || 1, 3);
      snap.width = Math.round(W * dpr); snap.height = Math.round(H * dpr);
      sctx.setTransform(dpr, 0, 0, dpr, 0, 0); sctx.clearRect(0, 0, W, H);
      var bgi = pageBg();
      if (bgi && bgi.complete && bgi.naturalWidth) {
        var vw = window.innerWidth, vh = window.innerHeight, sc = Math.max(vw / bgi.naturalWidth, vh / bgi.naturalHeight);
        var iw = bgi.naturalWidth * sc, ih = bgi.naturalHeight * sc;
        // Fon menyu shishasidagidek xiralashtiriladi (backdrop blur 12px) — linza ichi menyu bilan bir xil ko'rinadi
        var bf = getComputedStyle(document.body, '::before').filter, nb = /blur\(([\d.]+)px\)/.exec(getComputedStyle(nav).backdropFilter || '');
        sctx.save(); sctx.filter = ((bf && bf !== 'none') ? bf + ' ' : '') + 'blur(' + (nb ? nb[1] : 12) + 'px)';
        sctx.drawImage(bgi, (vw - iw) / 2 - nr.left + M, (vh - ih) / 2 - nr.top + M, iw, ih);
        sctx.restore();
      }
      var ns = getComputedStyle(nav), b = rgb(ns.backgroundColor);
      var c0 = b && b[3] !== 0 ? b : [14, 22, 40, 0.85], ca = c0.length > 3 ? c0[3] : 1;
      bgc = [c0[0] / 255 * 0.85 + 0.01, c0[1] / 255 * 0.85 + 0.02, c0[2] / 255 * 0.85 + 0.05];
      // Menyu foni (kapsula) — o'z shaffofligi bilan: linza ichida ham shisha orqasidagi rangli fon ko'rinadi
      var rad = Math.min(nr.height / 2, parseFloat(ns.borderTopLeftRadius) || 0);
      sctx.fillStyle = 'rgba(' + Math.round(bgc[0] * 255) + ',' + Math.round(bgc[1] * 255) + ',' + Math.round(bgc[2] * 255) + ',' + Math.min(1, Math.max(ca, 0.35) + 0.2) + ')';
      sctx.beginPath(); if (sctx.roundRect) sctx.roundRect(M, M, nr.width, nr.height, rad); else sctx.rect(M, M, nr.width, nr.height); sctx.fill();
      [].forEach.call(nav.querySelectorAll(':scope > .tab-btn'), function (btn) {
        if (!btn.offsetWidth) return;
        var bs = getComputedStyle(btn);
        // Ikonka
        var svg = btn.querySelector('.ti svg');
        if (svg) { var r = svg.getBoundingClientRect(), im = iconImg(svg); if (im.complete && im.naturalWidth) sctx.drawImage(im, r.left - nr.left + M, r.top - nr.top + M, r.width, r.height); }
        // Yozuv
        [].forEach.call(btn.childNodes, function (n) {
          if (n.nodeType !== 3 || !n.textContent.trim()) return;
          var rg = document.createRange(); rg.selectNodeContents(n); var tr = rg.getBoundingClientRect();
          sctx.font = bs.fontWeight + ' ' + bs.fontSize + ' ' + bs.fontFamily; sctx.fillStyle = bs.color; sctx.textBaseline = 'middle'; sctx.textAlign = 'center';
          sctx.fillText(n.textContent.trim(), tr.left + tr.width / 2 - nr.left + M, tr.top + tr.height / 2 - nr.top + M);
        });
        // Belgi nuqtalar (masalan, savatdagi qizil nuqta)
        [].forEach.call(btn.querySelectorAll('span'), function (s) {
          var r = s.getBoundingClientRect(), col = getComputedStyle(s).backgroundColor, cc = rgb(col);
          if (!r.width || r.width > 24 || !cc || cc[3] === 0) return;
          sctx.fillStyle = col; sctx.beginPath(); sctx.arc(r.left + r.width / 2 - nr.left + M, r.top + r.height / 2 - nr.top + M, r.width / 2, 0, 7); sctx.fill();
        });
      });
      state = { nr: nr, W: W, H: H };
    }
    function upload() {
      gl.bindTexture(gl.TEXTURE_2D, tex);
      gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, snap);
    }
    return {
      // box: tomchi qutisi (CSS px) — surish davomida o'lchami o'zgarmaydi, shakl shader ichida o'zgaradi
      start: function (box) {
        build(); upload();
        cv.width = Math.round(box.w * dpr); cv.height = Math.round(box.h * dpr);
        gl.viewport(0, 0, cv.width, cv.height);
        nav.classList.add('th-gl');
      },
      refresh: function () { if (state) { build(); upload(); } },
      draw: function (g) {
        if (!state) return;
        // Qutining chap-yuqori burchagi menyu tasviri koordinatalarida (CSS px)
        var x = M + nav.clientLeft + g.sx, y = M + nav.clientTop + g.top;
        gl.uniform2f(U.ts, state.W, state.H);
        gl.uniform4f(U.L, x, y, g.w, g.h);
        gl.uniform4f(U.D, 0, g.hl, g.r, g.tap);
        gl.uniform1f(U.A, g.a);
        gl.uniform3f(U.bg, bgc[0], bgc[1], bgc[2]);
        gl.clearColor(0, 0, 0, 0); gl.clear(gl.COLOR_BUFFER_BIT);
        gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
      },
      stop: function () { nav.classList.remove('th-gl'); state = null; }
    };
  }

  function lensSetup() {
    var nav = document.querySelector('.tab-nav');
    if (!nav || nav.__lens) return;
    var lens = document.createElement('span');
    lens.className = 'th-lens';
    nav.insertBefore(lens, nav.firstChild);
    nav.__lens = lens;
    function btns() { return [].filter.call(nav.querySelectorAll('.tab-btn'), function (b) { return b.offsetWidth > 0 && !b.closest('.th-mag'); }); }
    // --lens-out (CSS): linza menyudan yuqori va pastga qancha chiqib turadi (0 — tugma o'lchamida)
    function out() { return parseFloat(getComputedStyle(nav).getPropertyValue('--lens-out')) || 0; }
    function put(b, x) {
      if (!b) return;
      // Tinch holatda linza tugma o'lchamida; menyudan chiqib turuvchi katta pufakcha faqat bosib turilganda/surilganda (measure)
      var o = 0, padX = 0;
      lens.style.width = (b.offsetWidth + padX * 2) + 'px';
      lens.style.height = (o ? nav.offsetHeight + o * 2 : b.offsetHeight) + 'px';
      lens.style.top = (o ? -o - nav.clientTop : b.offsetTop) + 'px';
      var lx = x == null ? b.offsetLeft - padX : x;
      if (o) lx = Math.max(-o, Math.min(nav.clientWidth - (b.offsetWidth + padX * 2) + o, lx));  // yon tomonlarga ham ko'pi bilan o px
      lens.style.setProperty('--lx', lx + 'px');
    }
    function sync() { if (!nav.classList.contains('th-drag')) put(nav.querySelector(':scope > .tab-btn.active')); }
    new MutationObserver(sync).observe(nav, { subtree: true, attributes: true, attributeFilter: ['class'] });
    window.addEventListener('load', sync);
    window.addEventListener('resize', sync);
    document.addEventListener('themechange', function () { setTimeout(sync, 0); });
    setTimeout(sync, 0);

    var shader = null, shaderTried = false;
    function wantShader() { return getComputedStyle(nav).getPropertyValue('--lens-shader').trim() === '1'; }
    var start = null, drag = false, under = null, swallow = false;
    function at(x) {
      var list = btns(), best = null, d = 1e9;
      list.forEach(function (b) { var r = b.getBoundingClientRect(), c = Math.abs(r.left + r.width / 2 - x); if (c < d) { d = c; best = b; } });
      return best;
    }
    function haptic() { try { Telegram.WebApp.HapticFeedback.selectionChanged(); } catch (e) {} }
    nav.addEventListener('pointerdown', function (e) {
      if (getComputedStyle(lens).display === 'none') return;
      if (settling) finish();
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
    // Silliqlik uchun: o'lchamlar surish boshida bir marta o'qiladi, har kadrda (requestAnimationFrame) faqat transform/uniform yoziladi.
    // Kadrlar faqat surish va qo'yib yuborilgandan keyingi qisqa "joyiga tushish" paytida chiziladi — tinch holatda hech narsa ishlamaydi.
    var geo = null, px = 0, raf = 0, settling = false, settleT0 = 0;
    var RM = window.matchMedia ? window.matchMedia('(prefers-reduced-motion: reduce)') : null;
    function reduced() { return !!(RM && RM.matches); }
    function measure() {
      var list = btns(), nr = nav.getBoundingClientRect();
      if (!list.length) return null;
      var ref = list.filter(function (b) { return b.classList.contains('active'); })[0] || list[0];
      var g = { list: list, left: nr.left + nav.clientLeft, w: ref.offsetWidth + 24, h: nav.offsetHeight + 2 * (out() || 6), top: -(out() || 6) - nav.clientTop,
        c: list.map(function (b) { return b.offsetLeft + b.offsetWidth / 2; }), bw: list.map(function (b) { return b.offsetWidth; }) };
      g.min = list[0].offsetLeft - 14;
      g.max = list[list.length - 1].offsetLeft + list[list.length - 1].offsetWidth - g.w + 14;
      g.cmin = g.min + g.w / 2; g.cmax = g.max + g.w / 2;
      // WebGL qutisi: tomchi cho'zilishi va soyasi uchun joy (o'lchami surish davomida o'zgarmaydi)
      g.pad = 8; g.bxW = Math.ceil(g.w * 1.5 + g.pad * 2); g.bxH = g.h + g.pad * 2;
      return g;
    }
    // ===== Tomchi fizikasi =====
    // Linzaning chap va o'ng qirrasi — alohida prujinalar. Harakat yo'nalishidagi (oldingi) qirra qattiqroq va barmoqqa tez ergashadi,
    // orqadagisi yumshoqroq va kechikadi: tomchi harakat yo'nalishida tabiiy cho'ziladi, yo'nalish o'zgarsa rollari silliq almashadi.
    // Hajm saqlanadi (cho'zilsa — ingichkalashadi), oldingi tomoni biroz qalinroq. Vaqtga asoslangan: 60/120 Hz da bir xil (4 ms qadamlar).
    var STEP = 1 / 240, lastT = 0;
    // Barmoq tezligi (px/s) — qo'yib yuborilganda "otish" yo'nalishini hisobga olish uchun
    var fv = 0, fx = 0, ft = 0;
    function nearest(cx) {
      var best = 0, bd = 1e9;
      geo.c.forEach(function (c, k) { var d = Math.abs(cx - c); if (d < bd) { bd = d; best = k; } });
      return geo.list[best];
    }
    function clamp(v, a, b) { return v < a ? a : v > b ? b : v; }
    function frame(ts) {
      raf = 0;
      if (!geo || (!drag && !settling)) return;
      var now = ts || performance.now(), dt = lastT ? Math.min((now - lastT) / 1000, 1 / 30) : 1 / 60;
      lastT = now;
      var red = reduced(), tc, hw, gt;
      if (drag) { tc = clamp(px - geo.left, geo.cmin, geo.cmax); hw = geo.w / 2; gt = 1; }
      else { tc = geo.tc; hw = geo.thw; gt = geo.gl ? 0 : 1; }
      var tL = tc - hw, tR = tc + hw;
      // Oldingi qirra: ω≈31, orqadagi: ω≈15. Qo'yib yuborilganda — ikkalasi teng, yengil (bir marta) joyiga tushish
      var m = clamp(geo.cv / 650, -1, 1), wR, wL, z;
      if (red) { wR = wL = 30; z = 1; }
      else if (drag) { wR = 23 + 8 * m; wL = 23 - 8 * m; z = 0.8; }
      else { wR = wL = 21; z = 0.72; }
      for (var t = dt; t > 1e-6; t -= STEP) {
        var h = Math.min(STEP, t);
        geo.vL += (wL * wL * (tL - geo.eL) - 2 * z * wL * geo.vL) * h; geo.eL += geo.vL * h;
        geo.vR += (wR * wR * (tR - geo.eR) - 2 * z * wR * geo.vR) * h; geo.eR += geo.vR * h;
        geo.vg += (400 * (gt - geo.g) - 2 * 0.9 * 20 * geo.vg) * h; geo.g += geo.vg * h;
      }
      if (red) { geo.g = gt; geo.vg = 0; }
      // Kenglik chegarasi: ko'pi bilan 1,45 marta (orqadagi qirra tortiladi), kamida 0,72 marta
      var wd = geo.eR - geo.eL, maxW = 2 * hw * (red ? 1 : 1.45), minW = 2 * hw * (red ? 1 : 0.72);
      if (geo.gl && !drag) minW = Math.min(minW, 2 * hw);
      if (wd > maxW || wd < minW) {
        var nw = clamp(wd, minW, maxW);
        if (m >= 0) { geo.eL = geo.eR - nw; geo.vL = geo.vR; } else { geo.eR = geo.eL + nw; geo.vR = geo.vL; }
        wd = nw;
      }
      var cx = (geo.eL + geo.eR) / 2;
      geo.cv += ((geo.vL + geo.vR) / 2 - geo.cv) * Math.min(1, dt * 12);
      // Hajm saqlanishi va oldingi tomonning qalinlashishi (silliqlangan — titramaydi)
      var g = clamp(geo.g, 0, 1.1), nomW = geo.gl ? geo.rw + (geo.w - geo.rw) * g : geo.w;
      var sy = red ? 1 : clamp(1 - (wd / nomW - 1) * 0.45, 0.84, 1.06);
      var tapT = red ? 0 : clamp(geo.cv / 2600, -1, 1) * 0.10;
      geo.tap += (tapT - geo.tap) * Math.min(1, dt * 12);
      if (geo.gl) {
        var bl = cx - geo.bxW / 2, rh = (geo.rh + (geo.h - geo.rh) * g) / 2;
        lens.style.transform = 'translate3d(' + bl.toFixed(2) + 'px,0,0)';
        shader.draw({ sx: bl, top: geo.top - geo.pad, w: geo.bxW, h: geo.bxH, hl: wd / 2, r: rh * sy, tap: geo.tap, a: clamp(g, 0, 1) });
      } else {
        lens.style.transform = 'translate3d(' + (cx - geo.w / 2).toFixed(2) + 'px,0,0) scale(' + (wd / geo.w).toFixed(3) + ',' + sy.toFixed(3) + ')';
      }
      // Linza yaqinlashgan sari tugma kattalashib yuqoriga ko'tariladi (WebGL'siz rejimda; WebGL'da kattalashtirishni linza o'zi beradi)
      if (!geo.gl) geo.list.forEach(function (b, k) {
        var d = Math.abs(cx - geo.c[k]), q = Math.max(0, Math.min(1, 1 - d / ((geo.w + geo.bw[k]) / 2)));
        q = q * q * (3 - 2 * q);
        b.style.transform = drag && q > 0.002 ? 'scale(' + (1 + 0.14 * q).toFixed(3) + ')' : '';
      });
      if (drag) {
        // Tanlov barmoq ostidagi tugma bo'yicha (linza kechiksa ham)
        var nb = nearest(px - geo.left);
        if (nb !== under) { under = nb; haptic(); }
      } else {
        var done = Math.abs(geo.eL - tL) < 0.25 && Math.abs(geo.eR - tR) < 0.25 && Math.abs(geo.vL) < 6 && Math.abs(geo.vR) < 6 && Math.abs(geo.g - gt) < 0.01 && Math.abs(geo.vg) < 0.05;
        if (done || now - settleT0 > 900) { finish(); return; }
      }
      raf = requestAnimationFrame(frame);
    }
    nav.addEventListener('pointermove', function (e) {
      if (!start) return;
      var tn = e.timeStamp || performance.now();
      if (ft && tn > ft) fv = fv * 0.6 + ((e.clientX - fx) / ((tn - ft) / 1000)) * 0.4;  // silliqlangan barmoq tezligi
      fx = e.clientX; ft = tn;
      px = e.clientX;
      if (!drag && Math.abs(e.clientX - start.x) > 6) beginDrag(e);
    });
    function beginDrag(e) {
      if (drag) return;
      if (settling) finish();
      geo = measure(); if (!geo) return;
      drag = true; nav.classList.add('th-drag');
      geo.gl = false;
      if (wantShader()) {
        if (!shaderTried) { shaderTried = true; try { shader = makeLensShader(nav, lens); } catch (_) { shader = null; } }
        if (shader) { try { shader.start({ w: geo.bxW, h: geo.bxH }); geo.gl = true; } catch (_) { geo.gl = false; } }
      }
      try { nav.setPointerCapture(e.pointerId); } catch (_) {}
      // Tomchi tinch kapsuladan o'sib chiqadi va barmoq tomon oqib keladi
      var act = geo.list.filter(function (b) { return b.classList.contains('active'); })[0];
      var ac = act ? act.offsetLeft + act.offsetWidth / 2 : px - geo.left;
      geo.rw = act ? act.offsetWidth : geo.w; geo.rh = act ? act.offsetHeight : geo.h;
      var hw0 = geo.gl && !reduced() ? geo.rw / 2 : geo.w / 2;
      geo.eL = ac - hw0; geo.eR = ac + hw0; geo.vL = geo.vR = 0; geo.cv = 0; geo.tap = 0;
      geo.g = geo.gl && !reduced() ? 0 : 1; geo.vg = 0;
      if (geo.gl) { lens.style.width = geo.bxW + 'px'; lens.style.height = geo.bxH + 'px'; lens.style.top = (geo.top - geo.pad) + 'px'; }
      else { lens.style.width = geo.w + 'px'; lens.style.height = geo.h + 'px'; lens.style.top = geo.top + 'px'; }
      lastT = 0; fv = 0; fx = e.clientX; ft = 0;
      px = e.clientX;
      under = nearest(px - geo.left); haptic();  // darhol: tez bosishda ham ostidagi tugma aniqlanadi
      if (raf) cancelAnimationFrame(raf);
      frame();
    }
    // Joyiga tushish tugadi: WebGL tomchi aynan tinch kapsula o'lchamida — CSS kapsulaga sakrashsiz topshiriladi
    function finish() {
      if (raf) { cancelAnimationFrame(raf); raf = 0; }
      var g = geo; settling = false; geo = null;
      if (g) g.list.forEach(function (b) { b.style.transform = ''; });
      var a = nav.querySelector(':scope > .tab-btn.active');
      if (g && g.gl) {
        lens.style.transition = 'none';
        nav.classList.remove('th-press', 'th-drag');
        lens.style.transform = '';
        shader.stop();
        put(a);
        void lens.offsetWidth;
        lens.style.transition = '';
      } else {
        // CSS rejimi: avvalgidek — linza o'z o'tish animatsiyasi bilan tinch o'lchamiga qaytadi
        nav.classList.remove('th-press', 'th-drag');
        if (g) lens.style.setProperty('--lx', (((g.eL + g.eR) / 2) - g.w / 2) + 'px');
        lens.style.transform = '';
        put(a);
      }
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
      swallow = true; setTimeout(function () { swallow = false; }, 400);
      // Otish: tez surib qo'yib yuborilsa, harakat yo'nalishi hisobga olinadi — lekin yarim tugmadan kam masofa:
      // tugma ustida qo'yilsa hech qachon keyingisiga o'tib ketmaydi, faqat ikki tugma oralig'ida yo'nalishni hal qiladi
      if (!cancel && ft && performance.now() - ft < 90 && Math.abs(fv) > 500 && under) {
        var cap = under.offsetWidth * 0.45, fl = at(px + Math.max(-cap, Math.min(cap, fv * 0.08)));
        if (fl) under = fl;
      }
      fv = 0; ft = 0;
      if (!under) under = at(start.x);
      start = null; drag = false;
      var go = !cancel && under && !under.classList.contains('active');
      var tb = go ? under : (nav.querySelector(':scope > .tab-btn.active') || under);
      if (go) under.click();  // sahifa darhol ochiladi; tomchi esa yangi joyiga oqib boradi
      if (!geo || !tb || reduced()) { finish(); return; }
      geo.tc = tb.offsetLeft + tb.offsetWidth / 2;
      geo.thw = geo.gl ? tb.offsetWidth / 2 : geo.w / 2;
      geo.rw = tb.offsetWidth; geo.rh = tb.offsetHeight;
      settling = true; settleT0 = performance.now();
      if (go && geo.gl) requestAnimationFrame(function () { if (settling && shader) shader.refresh(); });  // faol tugma ranglari yangilansin
      if (!raf) raf = requestAnimationFrame(frame);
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

  // Android WebView: og'ir xiralashtirishlar CSS'da o'chiriladi (themes.css: html.android)
  try { if (/Android/i.test(navigator.userAgent)) document.documentElement.classList.add('android'); } catch (e) {}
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
