/* =====================================================================
   TECHSTORE — LIQUID GLASS harakat dvigateli (liquid.css bilan birga)
   • Faqat ko'rinish: biznes mantiqqa tegmaydi, mavjud funksiyalarni chaqirmaydi.
   • Hammasi hodisa delegatsiyasi orqali — keyin qo'shilgan kartalar ham ishlaydi.
   • Faqat transform/opacity va CSS o'zgaruvchilari; doimiy aylanuvchi sikl yo'q.
   • prefers-reduced-motion yoqilgan bo'lsa — kirish animatsiyalari o'chadi.
   ===================================================================== */
(function () {
  'use strict';
  var root = document.documentElement;
  var reduce = window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches;
  var isNeon = function () { return (root.getAttribute('data-theme') || 'neon') === 'neon'; };
  var inAdmin = function (el) { return !!(el && el.closest && el.closest('#admin, #adminLock, #addModal, #editModal, #chekModal, .admin-scope')); };

  /* ---------- 0. Qurilma darajasi: shisha effekti qurilma kuchiga qarab bosqichma-bosqich ----------
     lg-t-high — to'liq xiralashtirish (iOS va kuchli Android)
     lg-t-mid  — faqat katta suzuvchi qatlamlarda (menyu, pastki panel, oyna) yengilroq xiralik
     lg-t-low  — xiralik yo'q, o'sha ranglardagi yarim shaffof shisha (ko'rinish bir xil qoladi)
     Daraja birinchi aylantirishlarda kadr tezligi o'lchanib, sekin bo'lsa bir pog'ona pasaytiriladi va eslab qolinadi. */
  var TIERS = ['low', 'mid', 'high'];
  var TIER_KEY = 'lg_tier_v1';
  function supportsBlur() {
    try { return !!(window.CSS && CSS.supports && (CSS.supports('backdrop-filter', 'blur(1px)') || CSS.supports('-webkit-backdrop-filter', 'blur(1px)'))); } catch (e) { return false; }
  }
  function baseTier() {
    if (!supportsBlur()) return 'low';
    var ua = navigator.userAgent || '';
    if (!/Android/i.test(ua)) return 'high';
    var cores = navigator.hardwareConcurrency || 4, mem = navigator.deviceMemory || 4;
    var t = (cores >= 8 && mem >= 6) ? 'high' : (cores >= 6 && mem >= 3) ? 'mid' : (cores >= 4 && mem >= 4) ? 'mid' : 'low';
    var c = navigator.connection;
    if (c && c.saveData && t !== 'low') t = TIERS[TIERS.indexOf(t) - 1];   // trafik tejash rejimi — yengilroq
    return t;
  }
  var tier = baseTier();
  try { var saved = localStorage.getItem(TIER_KEY); if (saved && TIERS.indexOf(saved) >= 0 && TIERS.indexOf(saved) < TIERS.indexOf(tier)) tier = saved; } catch (e) {}
  function applyTier(t) {
    tier = t;
    root.classList.remove('lg-t-high', 'lg-t-mid', 'lg-t-low');
    root.classList.add('lg-t-' + t);
  }
  applyTier(tier);
  // Kadr tezligini o'lchash: aylantirish paytida 1.5 soniya; uzun kadrlar ko'p bo'lsa — bir pog'ona pastga
  var probes = 0, probing = false;
  function probe() {
    if (probing || probes >= 3 || tier === 'low' || document.hidden) return;
    probing = true; probes++;
    var last = 0, n = 0, slow = 0, t0 = performance.now();
    (function step(now) {
      if (last) { var d = now - last; n++; if (d > 28) slow++; }
      last = now;
      if (now - t0 < 1500) { requestAnimationFrame(step); return; }
      probing = false;
      if (n >= 30 && slow / n > 0.3) {
        var down = TIERS[TIERS.indexOf(tier) - 1];
        applyTier(down);
        try { localStorage.setItem(TIER_KEY, down); } catch (e) {}
      }
    })(t0);
  }
  document.addEventListener('scroll', function () { if (isNeon()) probe(); }, { passive: true, capture: true });

  /* ---------- 1. Bosish: siqilish + barmoq ostida yorug'lik ---------- */
  var PRESS_SEL = '.prod-card, .pd-sim, .cat-chip, .home-header .cart-btn, .home-header .avatar, .pd-icon-btn, .slide-cta, .cart-item, .pd-variant, .slider-banner';
  var pressed = null;
  function setSpot(el, x, y) {
    var r = el.getBoundingClientRect();
    if (!r.width || !r.height) return;
    el.style.setProperty('--lg-mx', ((x - r.left) / r.width * 100).toFixed(1) + '%');
    el.style.setProperty('--lg-my', ((y - r.top) / r.height * 100).toFixed(1) + '%');
  }
  function release() {
    if (!pressed) return;
    var el = pressed; pressed = null;
    el.classList.remove('lg-press');
  }
  document.addEventListener('pointerdown', function (e) {
    if (!isNeon()) return;
    var el = e.target.closest && e.target.closest(PRESS_SEL);
    if (!el || inAdmin(el)) return;
    // Kichik tugma bosilsa (sevimli, savatga) — kartaning o'zi siqilmaydi
    if (el.matches('.prod-card, .pd-sim') && e.target.closest('.fav-btn-card, .hs-fav, .add-btn, button')) return;
    el.classList.add('lg-pressable');
    setSpot(el, e.clientX, e.clientY);
    pressed = el;
    el.classList.add('lg-press');
  }, { passive: true });
  ['pointerup', 'pointercancel', 'dragstart'].forEach(function (t) { document.addEventListener(t, release, { passive: true }); });
  // Aylantirish boshlansa — bosilgan holat bekor (tasodifiy siqilib qolmasin)
  document.addEventListener('scroll', release, { passive: true, capture: true });

  /* Sichqoncha bor qurilmada: kartalar ustida yorug'lik kursorga ergashadi (rAF bilan, kadrga 1 marta) */
  if (window.matchMedia && matchMedia('(hover: hover) and (pointer: fine)').matches) {
    var hoverEl = null, hx = 0, hy = 0, raf = 0;
    document.addEventListener('pointermove', function (e) {
      if (!isNeon()) return;
      var el = e.target.closest && e.target.closest('.prod-card, .pd-sim.hs-card, .slider-banner, .search-bar');
      if (!el || inAdmin(el)) { hoverEl = null; return; }
      hoverEl = el; hx = e.clientX; hy = e.clientY;
      if (!raf) raf = requestAnimationFrame(function () { raf = 0; if (hoverEl) setSpot(hoverEl, hx, hy); });
    }, { passive: true });
  }

  /* ---------- 2. Sevimli va savat tugmalari: javob animatsiyasi ---------- */
  function replay(el, cls, ms) {
    el.classList.remove(cls); void el.offsetWidth; el.classList.add(cls);
    clearTimeout(el['_t' + cls]);
    el['_t' + cls] = setTimeout(function () { el.classList.remove(cls); }, ms);
  }
  document.addEventListener('click', function (e) {
    if (!isNeon() || reduce) return;
    var t = e.target.closest && e.target.closest('.fav-btn-card, .hs-fav, .pd-hero-fav, #detailFavBtnHeader, .add-btn');
    if (!t || inAdmin(t)) return;
    // Mavjud ishlovchi avval ishlasin, keyin animatsiya (holat sinfi to'g'ri bo'lsin)
    setTimeout(function () { replay(t, t.classList.contains('add-btn') ? 'lg-added' : 'lg-pop', 650); }, 0);
  }, true);

  /* Savat belgisi soni o'zgarsa — yengil "sakrash" */
  // Pastki menyudagi savat belgisi: nuqta o'rniga ixcham son (ko'rinish/yashirinishini index.html o'zi boshqaradi)
  function syncTabBadge(animate) {
    var src = document.getElementById('cartBadge'), tb = document.getElementById('cartTabBadge');
    if (!src || !tb) return;
    var n = parseInt(src.textContent, 10) || 0;
    var txt = n > 99 ? '99+' : n > 0 ? String(n) : '';
    if (tb.textContent === txt) return;
    tb.textContent = txt;
    if (animate && n > 0 && !reduce) replay(tb, 'lg-bump', 400);
  }
  function watchBadge(id) {
    var b = document.getElementById(id);
    if (!b || !window.MutationObserver) return;
    var last = b.textContent;
    syncTabBadge(false);
    new MutationObserver(function () {
      if (b.textContent === last) return;
      var grew = (parseInt(b.textContent, 10) || 0) > (parseInt(last, 10) || 0);
      last = b.textContent;
      syncTabBadge(true);
      if (grew && !reduce) replay(b, 'lg-bump', 520);
    }).observe(b, { childList: true, characterData: true, subtree: true });
  }

  /* ---------- 3. Kartalar ekranga kirganda paydo bo'lishi ---------- */
  var io = null;
  if (!reduce && 'IntersectionObserver' in window) {
    io = new IntersectionObserver(function (entries) {
      var n = 0;
      entries.forEach(function (en) {
        if (!en.isIntersecting) return;
        var el = en.target;
        io.unobserve(el);
        el.style.setProperty('--lg-delay', Math.min(n++ * 45, 240) + 'ms');
        requestAnimationFrame(function () { el.classList.add('lg-in'); });
        setTimeout(function () { el.classList.remove('lg-reveal', 'lg-in'); el.style.removeProperty('--lg-delay'); }, 1000);
      });
    }, { rootMargin: '0px 0px -6% 0px', threshold: 0.01 });
  }
  function prepCards(scope) {
    if (!io || !isNeon()) return;
    var vh = window.innerHeight || 800;
    (scope || document).querySelectorAll('.prod-card:not([data-lg]), .pd-sim.hs-card:not([data-lg])').forEach(function (c) {
      c.setAttribute('data-lg', '1');
      if (inAdmin(c)) return;
      var r = c.getBoundingClientRect();
      // Ekranda turgan kartalarga mavjud kirish animatsiyasi yetarli — faqat pastdagilar kutadi
      if (r.width && r.top < vh && r.bottom > 0) return;
      if (!r.width) return;   // yashirin sahifadagi kartalar — ochilganda o'zi animatsiya qiladi
      c.classList.add('lg-reveal');
      io.observe(c);
    });
  }
  function watchLists() {
    if (!window.MutationObserver) return;
    ['productsGrid', 'homeSections', 'pdSimilar'].forEach(function (id) {
      var el = document.getElementById(id);
      if (!el) return;
      var pend = 0;
      new MutationObserver(function () {
        if (pend) return;
        pend = requestAnimationFrame(function () { pend = 0; prepCards(el); });
      }).observe(el, { childList: true, subtree: true });
    });
  }

  /* ---------- 4. Savat: son va jami summa silliq almashadi ---------- */
  function watchCart() {
    var box = document.getElementById('cartContent');
    if (!box || !window.MutationObserver) return;
    var prev = {}, prevTotal = '';
    function snap() {
      var cur = {};
      box.querySelectorAll('.cart-item[data-key]').forEach(function (row) {
        var q = row.querySelector('.qty-num');
        if (!q) return;
        var k = row.getAttribute('data-key'), v = parseInt(q.textContent, 10) || 0;
        cur[k] = v;
        if (!reduce && prev[k] != null && prev[k] !== v) {
          q.classList.add(v > prev[k] ? 'lg-up' : 'lg-down');
          var price = row.querySelector('.cart-item-price');
          if (price) price.classList.add('lg-tick');
        }
      });
      var tot = document.getElementById('cartTotal');
      if (tot && !reduce && prevTotal && tot.textContent !== prevTotal) tot.classList.add('lg-tick');
      prevTotal = tot ? tot.textContent : '';
      prev = cur;
    }
    snap();
    new MutationObserver(snap).observe(box, { childList: true });
  }

  /* ---------- 5. Harakatlanuvchi aks: menyuda bo'lim almashganda kapsula ustidan yorug'lik o'tadi ---------- */
  function watchNav() {
    var nav = document.querySelector('.tab-nav');
    if (!nav || !window.MutationObserver) return;
    var cur = nav.querySelector('.tab-btn.active');
    new MutationObserver(function () {
      var a = nav.querySelector('.tab-btn.active');
      if (a === cur) return;
      cur = a;
      if (a && !reduce && isNeon()) replay(a, 'lg-sweep', 1300);
    }).observe(nav, { attributes: true, subtree: true, attributeFilter: ['class'] });
  }

  function init() {
    watchCart();
    watchNav();
    watchBadge('cartBadge');
    watchLists();
    prepCards(document);
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init); else init();
})();
