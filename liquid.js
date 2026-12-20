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
  function watchBadge(id) {
    var b = document.getElementById(id);
    if (!b || !window.MutationObserver) return;
    var last = b.textContent;
    new MutationObserver(function () {
      if (b.textContent === last) return;
      var grew = (parseInt(b.textContent, 10) || 0) > (parseInt(last, 10) || 0);
      last = b.textContent;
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

  function init() {
    watchBadge('cartBadge');
    watchLists();
    prepCards(document);
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init); else init();
})();
