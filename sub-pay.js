// Platformadagi do'kon egasi uchun tarif to'lovi oynasi.
// Do'konning o'z Mini App'ida (bepul/obuna muddati tugaydigan kuni — yopib bo'lmaydi) va to'xtagan do'kon
// sahifasida ishlatiladi. Ma'lumot /s/<id>/__platform/sub dan olinadi: server faqat do'kon egasiga javob beradi.
(function () {
  var CSS = '.sbp{position:fixed;inset:0;z-index:100001;background:rgba(5,6,24,.92);-webkit-backdrop-filter:blur(8px);backdrop-filter:blur(8px);display:flex;align-items:flex-end;justify-content:center;font-family:Manrope,system-ui,-apple-system,sans-serif;color:#e8ebff}' +
    '.sbp-sheet{width:100%;max-width:520px;max-height:94vh;overflow-y:auto;background:#10132e;border-radius:26px 26px 0 0;padding:22px 18px calc(22px + env(safe-area-inset-bottom));box-sizing:border-box;border-top:1px solid rgba(167,139,250,.25)}' +
    '.sbp-x{float:right;width:34px;height:34px;border-radius:12px;border:1px solid rgba(255,255,255,.12);background:rgba(255,255,255,.06);color:#fff;font-size:16px;cursor:pointer}' +
    '.sbp h3{font-size:20px;font-weight:800;margin:4px 0 6px;text-align:center}.sbp-ico{font-size:40px;text-align:center}' +
    '.sbp-lead{font-size:13.5px;color:#a3abd0;line-height:1.5;text-align:center;margin:0 0 12px}' +
    '.sbp-warn{font-size:12.5px;line-height:1.5;color:#fecaca;background:rgba(248,113,113,.1);border:1px solid rgba(248,113,113,.25);border-radius:14px;padding:10px 12px;margin:0 0 14px}' +
    '.sbp-lbl{font-size:11px;font-weight:800;letter-spacing:.06em;text-transform:uppercase;color:#8d95c4;margin:14px 2px 8px}' +
    '.sbp-plans{display:grid;gap:8px}.sbp-plan{display:flex;justify-content:space-between;align-items:center;gap:10px;padding:13px 14px;border-radius:14px;border:1.5px solid rgba(255,255,255,.1);background:rgba(255,255,255,.04);cursor:pointer;font-size:15px}' +
    '.sbp-plan b{font-weight:800}.sbp-plan span{color:#8fa0ff;font-weight:800;white-space:nowrap}.sbp-plan.on{border-color:#6B7FFF;background:rgba(107,127,255,.14)}' +
    '.sbp-chips{display:flex;gap:8px;flex-wrap:wrap}.sbp-chip{padding:9px 15px;border-radius:12px;border:1.5px solid rgba(255,255,255,.12);background:rgba(255,255,255,.04);color:#e8ebff;font-weight:700;font-size:13px;cursor:pointer;font-family:inherit}.sbp-chip.on{border-color:#6B7FFF;background:rgba(107,127,255,.15)}' +
    '.sbp-btn{width:100%;height:50px;margin-top:16px;border:none;border-radius:15px;background:linear-gradient(135deg,#6B7FFF,#A78BFA);color:#fff;font:800 15px Manrope,system-ui,sans-serif;cursor:pointer}.sbp-btn:disabled{opacity:.6}' +
    '.sbp-pay{text-align:center;padding:16px;border-radius:18px;background:rgba(255,255,255,.04);border:1px dashed rgba(167,139,250,.45);margin-top:8px}' +
    '.sbp-pay small{display:block;font-size:12px;color:#a3abd0}.sbp-sum{font-size:28px;font-weight:800;color:#8fa0ff;margin:4px 0 10px;cursor:pointer}.sbp-card{font-size:17px;font-weight:800;letter-spacing:1px;cursor:pointer}' +
    '.sbp-wait{display:flex;align-items:center;justify-content:center;gap:8px;font-size:13px;color:#a3abd0;margin-top:14px}.sbp-dot{width:8px;height:8px;border-radius:50%;background:#6B7FFF;animation:sbpP 1.2s infinite}' +
    '@keyframes sbpP{50%{opacity:.25}}.sbp-ok{text-align:center;padding:30px 0}.sbp-ok div{font-size:48px}.sbp-toast{position:fixed;left:50%;bottom:30px;transform:translateX(-50%);background:#1d2250;color:#fff;padding:10px 16px;border-radius:12px;font-size:13px;z-index:100002}';
  var esc = function (v) { return String(v == null ? '' : v).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); };
  var som = function (n) { return String(Math.round(Number(n) || 0)).replace(/\B(?=(\d{3})+(?!\d))/g, ' '); };
  var MON = ['yanvar', 'fevral', 'mart', 'aprel', 'may', 'iyun', 'iyul', 'avgust', 'sentabr', 'oktabr', 'noyabr', 'dekabr'];
  var when = function (ts) { var d = new Date(ts); if (!ts || isNaN(d)) return ''; return d.getDate() + '-' + MON[d.getMonth()] + ', ' + String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0'); };
  function initData() { try { return (window.Telegram && Telegram.WebApp && Telegram.WebApp.initData) || ''; } catch (e) { return ''; } }
  function toast(t) { var d = document.createElement('div'); d.className = 'sbp-toast'; d.textContent = t; document.body.appendChild(d); setTimeout(function () { d.remove(); }, 1800); }
  function copy(v) {
    var ok = function () { toast('Nusxalandi'); };
    try { if (navigator.clipboard && navigator.clipboard.writeText) return navigator.clipboard.writeText(v).then(ok, function () { toast(v); }); } catch (e) {}
    toast(v);
  }

  var st = { base: '', info: null, plan: '', months: 1, blocking: false, root: null, timer: null, expiredPage: false, startExp: 0 };
  function api(kind, body) {
    return fetch(st.base + '/__platform/' + kind, {
      method: body ? 'POST' : 'GET',
      headers: Object.assign({ 'X-Telegram-Init-Data': initData() }, body ? { 'Content-Type': 'application/json' } : {}),
      body: body ? JSON.stringify(body) : undefined,
    }).then(function (r) { return r.json().then(function (d) { if (!r.ok) throw new Error(d.error || 'Xatolik'); return d; }); });
  }
  function mount() {
    if (st.root) return st.root;
    if (!document.getElementById('sbp-css')) { var s = document.createElement('style'); s.id = 'sbp-css'; s.textContent = CSS; document.head.appendChild(s); }
    var root = document.createElement('div'); root.className = 'sbp'; root.innerHTML = '<div class="sbp-sheet" id="sbpSheet"></div>';
    root.addEventListener('click', function (e) { if (e.target === root && !st.blocking) close(); });
    document.body.appendChild(root); st.root = root; return root;
  }
  function close() { clearInterval(st.timer); st.timer = null; if (st.root) { st.root.remove(); st.root = null; } }
  function sheet() { return document.getElementById('sbpSheet'); }
  function header() {
    var i = st.info, sh = i.shop, what = sh.paidUntil ? 'obuna' : 'bepul sinov';
    var title = i.expired ? 'Do\'kon to\'xtatilgan' : 'Tarifni to\'lash vaqti keldi';
    var lead = i.expired
      ? esc(sh.name) + ' — ' + what + ' muddati tugagan. Mijozlar do\'konni ocha olmayapti.'
      : esc(sh.name) + ' — ' + what + ' muddati <b>' + esc(when(sh.expiresAt)) + '</b> da tugaydi.';
    return (st.blocking ? '' : '<button class="sbp-x" onclick="SubPay.close()">✕</button>') +
      '<div class="sbp-ico">' + (i.expired ? '⛔' : '⏰') + '</div><h3>' + title + '</h3><p class="sbp-lead">' + lead + '</p>' +
      '<div class="sbp-warn">To\'lov qilinmasa, do\'kon ' + (i.expired ? '' : 'to\'xtaydi va ') + '<b>' + esc(when(i.deleteAt)) + '</b> da barcha ma\'lumotlari (mahsulotlar, buyurtmalar) bilan <b>butunlay o\'chiriladi</b>. To\'lasangiz, do\'kon avvalgidek ishlayveradi.</div>';
  }
  function renderChoose() {
    var i = st.info;
    sheet().innerHTML = header() +
      '<div class="sbp-lbl">Tarif</div><div class="sbp-plans">' + i.plans.map(function (p) {
        return '<div class="sbp-plan' + (p.id === st.plan ? ' on' : '') + '" onclick="SubPay._plan(\'' + p.id + '\')"><b>' + esc(p.name) + '</b><span>' + som(p.price) + ' so\'m/oy</span></div>';
      }).join('') + '</div>' +
      '<div class="sbp-lbl">Necha oyga</div><div class="sbp-chips">' + i.months.map(function (m) {
        return '<button class="sbp-chip' + (m === st.months ? ' on' : '') + '" onclick="SubPay._months(' + m + ')">' + m + ' oy</button>';
      }).join('') + '</div>' +
      '<button class="sbp-btn" id="sbpGo" onclick="SubPay._invoice()">To\'lovga o\'tish</button>';
  }
  function renderInvoice(inv) {
    var c = inv.card || {};
    sheet().innerHTML = header() +
      '<div class="sbp-lbl">To\'lov: ' + esc(inv.planName) + ' · ' + inv.months + ' oy</div>' +
      '<div class="sbp-pay"><small>Aynan shu summani o\'tkazing (bossangiz nusxalanadi)</small>' +
      '<div class="sbp-sum" onclick="SubPay._copy(\'' + Math.round(inv.amount) + '\')">' + som(inv.amount) + ' so\'m</div>' +
      '<small>Karta</small><div class="sbp-card" onclick="SubPay._copy(\'' + esc(String(c.number || '').replace(/\s/g, '')) + '\')">' + esc(c.number || '—') + '</div><small>' + esc(c.owner || '') + '</small></div>' +
      '<div class="sbp-wait"><i class="sbp-dot"></i>To\'lov kutilmoqda — tushishi bilan avtomatik tasdiqlanadi</div>' +
      '<button class="sbp-btn" style="background:rgba(255,255,255,.08)" onclick="SubPay._change()">Tarif yoki muddatni o\'zgartirish</button>';
    poll();
  }
  function renderPaid() {
    clearInterval(st.timer);
    sheet().innerHTML = '<div class="sbp-ok"><div>✅</div><h3>To\'lov qabul qilindi!</h3><p class="sbp-lead">Do\'kon ' + esc(when(st.info.shop.expiresAt)) + ' gacha faol. Rahmat!</p></div>';
    setTimeout(function () { if (st.expiredPage) location.reload(); else close(); }, 2200);
  }
  function poll() {
    clearInterval(st.timer);
    st.timer = setInterval(function () {
      api('sub').then(function (d) {
        st.info = d;
        if (d.shop.expiresAt > st.startExp && !d.expired && !d.pendingInvoice) renderPaid();
      }).catch(function () {});
    }, 8000);
  }
  function open(d, blocking) {
    st.info = d; st.blocking = !!blocking; st.plan = d.shop.plan; st.startExp = d.shop.expiresAt;
    mount();
    if (d.suspended) { sheet().innerHTML = header().replace(/<div class="sbp-warn">[\s\S]*<\/div>$/, '') + '<p class="sbp-lead">Do\'kon platforma tomonidan to\'xtatilgan — admin bilan bog\'laning.</p>'; return; }
    if (d.pendingInvoice) renderInvoice(d.pendingInvoice); else renderChoose();
  }

  window.SubPay = {
    // Avtomatik: egasi bo'lsa va muddat bugun tugasa (yoki to'xtagan bo'lsa) — yopib bo'lmaydigan oyna; ?pay=1 — oddiy oyna
    auto: function (opts) {
      opts = opts || {};
      st.base = opts.base || window.SHOP_BASE || '';
      st.expiredPage = !!opts.expiredPage;
      if (!st.base || !initData()) return;
      var wantPay = /[?&]pay=1\b/.test(location.search);
      api('sub').then(function (d) {
        if (!d || !d.owner) return;
        if (d.expired || d.dueSoon) open(d, true);
        else if (wantPay) open(d, false);
      }).catch(function () { /* egasi emas — hech narsa ko'rsatilmaydi */ });
    },
    open: function () { st.base = st.base || window.SHOP_BASE || ''; return api('sub').then(function (d) { open(d, d.expired || d.dueSoon); }); },
    close: function () { if (!st.blocking) close(); },
    _plan: function (id) { st.plan = id; renderChoose(); },
    _months: function (m) { st.months = m; renderChoose(); },
    _copy: copy,
    _change: function () { renderChoose(); },
    _invoice: function () {
      var b = document.getElementById('sbpGo'); if (b) { b.disabled = true; b.textContent = 'Tayyorlanmoqda...'; }
      api('invoice', { plan: st.plan, months: st.months }).then(function (d) { renderInvoice(d.invoice); })
        .catch(function (e) { toast(e.message); if (b) { b.disabled = false; b.textContent = 'To\'lovga o\'tish'; } });
    },
  };
})();
