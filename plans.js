// Platforma tariflari: har bir tarifda qaysi imkoniyatlar ochiq (asosiy do'kon — TechStore — hammasiga ega).
// Narxlar standart qiymat: bosh admin ularni admin paneldan o'zgartira oladi (platform/config/prices).
const PLANS = {
  start: { name: 'Start', price: 500000 },
  ideal: { name: 'Ideal', price: 700000 },
  pro: { name: 'Professional', price: 900000 },
};

const IDEAL = ['autoPayment', 'variants', 'reviews', 'compare', 'reminders', 'btsTracking', 'ru', 'reports', 'unlimitedProducts'];
const PLAN_FEATURES = {
  start: [],
  ideal: IDEAL,
  pro: [...IDEAL, 'assistant', 'ai', 'model3d', 'cutout', 'autopost', 'priority'],
};

const PLAN_LIMITS = {
  start: { products: 50 },
  ideal: { products: Infinity },
  pro: { products: Infinity },
};

// Imkoniyat qaysi eng arzon tarifda ochilishi (xabarlarda "… tarifida mavjud" deyish uchun)
function minPlanFor(feature) {
  return ['start', 'ideal', 'pro'].find(p => PLAN_FEATURES[p].includes(feature)) || 'pro';
}

const TRIAL_DAYS = 7;

module.exports = { PLANS, PLAN_FEATURES, PLAN_LIMITS, minPlanFor, TRIAL_DAYS };
