// Yordamchi admin asboblari: soxta Telegram klienti bilan (tarmoqsiz)
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createAssistant } = require('../assistant');

function makeAssistant(extra = {}) {
  let saved = null;
  const sent = [];
  const a = createAssistant({
    loadConfig: async () => saved, saveConfig: async (c) => { saved = c; },
    getShopInfo: () => ({ botUsername: 'Tech_uzbot', adminIds: ['777'], platform: { prices: { start: 250000, ideal: 350000, pro: 500000 }, trialDays: 3 } }),
    store: { listProducts: async () => [], listOrders: async () => ({}), getStats: async () => ({}) },
    notifyAdminsViaBot: async (t) => { sent.push({ to: 'bot', t }); },
    ...extra,
  });
  const client = {
    sendMessage: async (peer, o) => { sent.push({ to: String(peer?.id ?? peer), t: o.message }); return { id: 1 }; },
    getEntity: async (u) => ({ id: 999, className: 'User', firstName: 'Ali', username: String(u).replace('@', '') }),
    invoke: async () => ({}), markAsRead: async () => {}, getMessages: async () => [],
  };
  a._internals.setClient(client); a._internals.setState('connected');
  const admin = a._internals.getChat('777', { id: 777, firstName: 'Admin' }); admin.role = 'admin';
  return { a, admin, sent, saved: () => saved };
}

test('friendlyError Telegram kodlarini tushunarli qiladi', () => {
  const { friendlyError } = require('../assistant')._test;
  assert.match(friendlyError('A wait of 125 seconds is required (FLOOD_WAIT_125)'), /3 daqiqa/);
  assert.match(friendlyError('PEER_FLOOD'), /spam himoyasi/);
  assert.equal(friendlyError('boshqa xato'), 'boshqa xato');
});

test('quruq va\'da aniqlanadi, oddiy javob emas', () => {
  const { PROMISE_RE } = require('../assistant')._test;
  assert.ok(PROMISE_RE.test('Hozir qidiruvdan kanallarni topib, ularga yozib chiqaman.'));
  assert.ok(!PROMISE_RE.test('Bugun 3 ta buyurtma bor, jami 5 400 000 so\'m.'));
});

test('schedule_task / list_tasks / cancel_task', async () => {
  const { a, admin } = makeAssistant();
  const ex = a._internals.executeTool;
  const r = await ex(admin, 'schedule_task', { instruction: 'Hisobot yubor', in_minutes: 30, repeat: 'daily' });
  assert.equal(r.scheduled, true);
  const l = await ex(admin, 'list_tasks', {});
  assert.equal(l.count, 1);
  assert.equal(l.tasks[0].repeat, 'daily');
  const bad = await ex(admin, 'schedule_task', { instruction: 'x', at: '2000-01-01 10:00' });
  assert.ok(bad.error);
  assert.equal((await ex(admin, 'cancel_task', { id: r.id })).cancelled, true);
  assert.equal((await ex(admin, 'list_tasks', {})).count, 0);
});

test('xavfli amal tasdiq kodisiz bajarilmaydi, kod adminga alohida boradi', async () => {
  let deleted = 0;
  const { a, admin, sent } = makeAssistant({ store: { listProducts: async () => [], listOrders: async () => ({}), deleteProduct: async () => { deleted++; return { ok: true }; }, getProduct: async () => ({ id: 1, name: 'X' }) } });
  const run = (inp) => a._internals.runToolCall(admin, 'delete_product', inp, [], { sideEffects: 0 });
  const r1 = await run({ product_id: 1 });
  assert.equal(r1.needs_code, true);
  assert.equal(deleted, 0);
  const codeMsg = sent.find(m => /Tasdiq kodi: (\d{4})/.test(m.t));
  assert.ok(codeMsg, 'kod adminga yuborilishi kerak');
  assert.ok(!JSON.stringify(r1).match(/\d{4}/), 'kod AI natijasida bo\'lmasligi kerak');
  const code = codeMsg.t.match(/(\d{4})/)[1];
  const bad = await run({ product_id: 1, confirm_code: '0000' === code ? '1111' : '0000' });
  assert.equal(bad.needs_code, true);
  assert.equal(deleted, 0);
  const code2 = sent.filter(m => /Tasdiq kodi/.test(m.t)).pop().t.match(/(\d{4})/)[1];
  await run({ product_id: 1, confirm_code: code2 });
  assert.equal(deleted, 1);
});

test('suhbatni admin oladi va qaytaradi', async () => {
  const { a } = makeAssistant();
  const c = a._internals.getChat('555', { id: 555, firstName: 'Ali', username: 'ali_uz' }); c.role = 'customer'; c.lastActivity = Date.now();
  const admin = a._internals.getChat('777', { id: 777, firstName: 'Admin' }); admin.role = 'admin';
  const r = await a._internals.executeTool(admin, 'takeover_chat', { who: '@ali_uz', on: true });
  assert.equal(r.manual, true);
  assert.equal(a.listChats()[0].manual, true);
  a.setTakeover('555', false);
  assert.equal(a.listChats()[0].manual, false);
});

test('platforma mijozlari holati va lead_status', async () => {
  const { a } = makeAssistant();
  const cfg = a._internals.getConfig();
  cfg.outreach = { day: 'x', count: 0, sent: {}, prospects: { '42': { username: '@shop', channel: 'Shop', ts: Date.now() } } };
  const p = a._internals.getChat('42', { id: 42, firstName: 'Shop' }); p.role = 'prospect';
  assert.equal(a.listProspects()[0].status, 'yozildi');
  a.markProspect('42', 'repliedAt');
  assert.equal(a.listProspects()[0].status, 'javob berdi');
  await a._internals.executeTool(p, 'lead_status', { status: 'not_interested' });
  assert.equal(a.listProspects()[0].status, 'rad etdi');
  assert.equal(a.listProspects(['42'])[0].status, "do'kon ochdi");
  // Platforma mijozi buyurtma asboblaridan foydalana olmaydi
  assert.ok((await a._internals.executeTool(p, 'create_order', {})).error);
});

test('kunlik AI limiti faqat xaridorlarga ta\'sir qiladi', () => {
  const { a } = makeAssistant();
  a._internals.getConfig().dailyAiLimit = 2;
  assert.equal(a._internals.useAiQuota('customer'), true);
  assert.equal(a._internals.useAiQuota('customer'), true);
  assert.equal(a._internals.useAiQuota('customer'), false);
  assert.equal(a._internals.useAiQuota('admin'), true);
});

test('ertalabki hisobot matni', async () => {
  const now = Date.now();
  const { a } = makeAssistant({ store: { listProducts: async () => [{ id: 1, name: 'AirPods', stock: 1, price: 1 }], listOrders: async () => ({ a: { createdAt: now - 86400e3, status: 'paid', total: 5000000, orderNum: '#1', items: [{ name: 'AirPods', qty: 1 }] } }) } });
  const t = await a._internals.morningReportText();
  assert.match(t, /Xayrli tong/);
  assert.match(t, /AirPods \(1\)/);
});

test('yetkazilgan buyurtma bo\'yicha fikr so\'raladi va saqlanadi', async () => {
  const reviews = [];
  const orders = { o1: { orderNum: '#1042', userId: '555', status: 'delivered', items: [{ name: 'AirPods 4' }], fulfillment: { deliveredAt: Date.now() - 3 * 86400e3 } } };
  const { a, sent } = makeAssistant({ store: { listProducts: async () => [], listOrders: async () => orders,
    addOrderReview: async (id, u, rating, text) => { reviews.push({ id, u, rating, text }); return { ok: true }; } } });
  const c = a._internals.getChat('555', { id: 555, firstName: 'Ali' }); c.role = 'customer';
  await a._internals.askFeedback();
  assert.ok(sent.some(m => /#1042.*AirPods 4.*yoqdimi/.test(m.t)));
  await a._internals.askFeedback();
  assert.equal(sent.filter(m => /yoqdimi/.test(m.t)).length, 1, 'ikkinchi marta so\'ralmaydi');
  const r = await a._internals.executeTool(c, 'save_review', { order_number: '1042', rating: 5, text: 'Zo\'r' });
  assert.equal(r.saved, true);
  assert.equal(reviews[0].rating, 5);
  const other = a._internals.getChat('556', { id: 556, firstName: 'Vali' }); other.role = 'customer';
  assert.ok((await a._internals.executeTool(other, 'save_review', { order_number: '1042', rating: 1 })).error, 'boshqa odam buyurtmasiga fikr yoza olmaydi');
});
