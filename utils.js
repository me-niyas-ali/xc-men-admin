// ============================================================================
// XC MEN Admin Console — Pure JS Utilities
// Escaping, Formatting, Icons, Code 128B Barcode SVG, RFC-4180 CSV,
// Responsive Pure-SVG Charts, WhatsApp Template Engine, Print Documents.
// ============================================================================

// ---------- Security Escaping ----------
export function esc(val) {
  if (val === null || val === undefined) return '';
  return String(val)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function safeUrl(url) {
  const s = String(url || '').trim();
  if (!s) return '';
  if (/^(https?:\/\/|data:image\/|\/)/i.test(s)) return s;
  return '';
}

export function isValidImageUrl(url) {
  const s = String(url || '').trim();
  if (!s) return false;
  try {
    const u = new URL(s);
    return u.protocol === 'https:' || u.protocol === 'http:';
  } catch {
    return /^data:image\/(png|jpe?g|webp|gif);base64,/i.test(s);
  }
}

// ---------- Formatting ----------
export function money(amount, symbol = '₹') {
  const n = Number(amount || 0);
  const abs = Math.abs(n).toLocaleString('en-IN', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2
  });
  return `${n < 0 ? '-' : ''}${symbol}${abs}`;
}

export function fmtNum(n) {
  return Number(n || 0).toLocaleString('en-IN');
}

export function fmtDate(val, includeTime = false) {
  if (!val) return '—';
  const d = val instanceof Date ? val : (typeof val?.toDate === 'function' ? val.toDate() : new Date(val?.seconds ? val.seconds * 1000 : val));
  if (isNaN(d.getTime())) return '—';
  const opts = includeTime
    ? { day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' }
    : { day: '2-digit', month: 'short', year: 'numeric' };
  return d.toLocaleString('en-IN', opts);
}

export function toInputDate(val) {
  if (!val) return '';
  const d = val instanceof Date ? val : (typeof val?.toDate === 'function' ? val.toDate() : new Date(val?.seconds ? val.seconds * 1000 : val));
  if (isNaN(d.getTime())) return '';
  const pad = (x) => String(x).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

export function slugify(text) {
  return String(text || '')
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9\s-]/g, '')
    .replace(/\s+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '');
}

export function generateSku(styleCode, colour, size) {
  const st = String(styleCode || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
  const co = String(colour || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
  const sz = String(size || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
  return `${st || 'STYLE'}${co || 'STD'}${sz || 'FS'}`;
}

export function generateOrderId() {
  const d = new Date();
  const y = String(d.getFullYear()).slice(-2);
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  const rand = Math.random().toString(36).slice(2, 6).toUpperCase();
  return `XC${y}${m}${day}-${rand}`;
}

export function renderTemplate(tpl, vars = {}) {
  return String(tpl || '').replace(/\{\{(\w+)\}\}/g, (_, k) => vars[k] ?? '');
}

export function whatsappLink(phone, message) {
  const digits = String(phone || '').replace(/\D/g, '');
  if (!digits) return '';
  const full = digits.length === 10 ? `91${digits}` : digits;
  return `https://wa.me/${full}?text=${encodeURIComponent(message || '')}`;
}

export function debounce(fn, ms = 220) {
  let t;
  return (...args) => {
    clearTimeout(t);
    t = setTimeout(() => fn(...args), ms);
  };
}

export function badgeClassForStatus(status) {
  const s = String(status || '').toLowerCase();
  if (['delivered', 'completed', 'approved', 'verified', 'active', 'received', 'resolved', 'paid', 'collected'].includes(s)) return 'badge-success';
  if (['pending', 'requested', 'awaiting verification', 'pending collection', 'partially received', 'waiting for customer', 'inspection', 'processing', 'ordered', 'low stock'].includes(s)) return 'badge-warning';
  if (['cancelled', 'rejected', 'out of stock', 'failed', 'inactive', 'closed', 'delivery attempt failed', 'rto'].includes(s)) return 'badge-danger';
  if (['confirmed', 'shipped', 'in transit', 'out for delivery', 'return in transit', 'exchange processing', 'refund processing', 'in progress', 'open'].includes(s)) return 'badge-info';
  return '';
}

export const COURIER_OPTIONS = ['Delhivery', 'DTDC', 'India Post', 'Local Delivery', 'Other'];

export function isLocalDelivery(courier) {
  return String(courier || '').trim().toLowerCase() === 'local delivery';
}

export const RETURN_WINDOW_DAYS = 7;

export function getReturnWindowInfo(order, windowDays = RETURN_WINDOW_DAYS) {
  const days = Math.max(1, Number(windowDays || RETURN_WINDOW_DAYS));
  const rawDelivered = order?.deliveredAt
    || order?.shipment?.deliveredAt
    || (order?.statusHistory || []).slice().reverse().find(h => String(h.status || '').toLowerCase() === 'delivered')?.at
    || (order?.shipment?.events || []).slice().reverse().find(e => String(e.status || '').toLowerCase() === 'delivered')?.at
    || null;
  if (!rawDelivered) {
    const isDelivered = String(order?.status || '').toLowerCase() === 'delivered';
    return { delivered: isDelivered, deliveredDate: null, deadlineDate: null, expired: false, eligible: isDelivered, daysLeft: isDelivered ? days : null, windowDays: days };
  }
  const deliveredDate = rawDelivered instanceof Date
    ? rawDelivered
    : (typeof rawDelivered?.toDate === 'function' ? rawDelivered.toDate() : new Date(rawDelivered?.seconds ? rawDelivered.seconds * 1000 : rawDelivered));
  if (isNaN(deliveredDate.getTime())) {
    return { delivered: true, deliveredDate: null, deadlineDate: null, expired: false, eligible: true, daysLeft: days, windowDays: days };
  }
  const deadlineMs = deliveredDate.getTime() + days * 86400000;
  const remainingMs = deadlineMs - Date.now();
  const expired = remainingMs <= 0;
  const daysLeft = expired ? 0 : Math.ceil(remainingMs / 86400000);
  return {
    delivered: true,
    deliveredDate,
    deadlineDate: new Date(deadlineMs),
    expired,
    eligible: !expired,
    daysLeft,
    windowDays: days
  };
}

export function calcShippingFeeByState(stateName, store = {}) {
  const home = String(store.homeState || 'Kerala').trim().toLowerCase();
  const st = String(stateName || '').trim().toLowerCase();
  const insideFee = Number(store.flatShippingFee ?? 99);
  const outsideFee = Number(store.outsideKeralaShippingFee ?? 199);
  if (!st || st === home || st.includes(home)) return insideFee;
  return outsideFee;
}

export const INDIAN_STATES = [
  'Kerala', 'Andaman and Nicobar Islands', 'Andhra Pradesh', 'Arunachal Pradesh', 'Assam', 'Bihar',
  'Chandigarh', 'Chhattisgarh', 'Dadra and Nagar Haveli and Daman and Diu', 'Delhi', 'Goa', 'Gujarat',
  'Haryana', 'Himachal Pradesh', 'Jammu and Kashmir', 'Jharkhand', 'Karnataka', 'Ladakh', 'Lakshadweep',
  'Madhya Pradesh', 'Maharashtra', 'Manipur', 'Meghalaya', 'Mizoram', 'Nagaland', 'Odisha', 'Puducherry',
  'Punjab', 'Rajasthan', 'Sikkim', 'Tamil Nadu', 'Telangana', 'Tripura', 'Uttar Pradesh', 'Uttarakhand', 'West Bengal'
];

const STATE_ALIASES = {
  'pondicherry': 'Puducherry',
  'orissa': 'Odisha',
  'uttaranchal': 'Uttarakhand',
  'nct of delhi': 'Delhi',
  'new delhi': 'Delhi',
  'delhi': 'Delhi',
  'jammu & kashmir': 'Jammu and Kashmir',
  'j&k': 'Jammu and Kashmir',
  'andaman & nicobar islands': 'Andaman and Nicobar Islands',
  'andaman & nicobar': 'Andaman and Nicobar Islands',
  'dadra & nagar haveli': 'Dadra and Nagar Haveli and Daman and Diu',
  'dadra and nagar haveli': 'Dadra and Nagar Haveli and Daman and Diu',
  'daman & diu': 'Dadra and Nagar Haveli and Daman and Diu',
  'daman and diu': 'Dadra and Nagar Haveli and Daman and Diu',
  'telengana': 'Telangana',
  'westbengal': 'West Bengal'
};

export function normalizeIndianState(raw = '') {
  const s = String(raw || '').trim().replace(/\s+/g, ' ');
  if (!s) return '';
  const low = s.toLowerCase();
  if (STATE_ALIASES[low]) return STATE_ALIASES[low];
  const exact = INDIAN_STATES.find(st => st.toLowerCase() === low);
  return exact || s;
}

const pinMemCache = new Map();
const pinShardCache = new Map();
const PIN_BASE_URL = new URL('./data/pins/', import.meta.url);
const VALID_PIN_PREFIXES = new Set(['11','12','13','14','15','16','17','18','19','20','21','22','23','24','25','26','27','28','30','31','32','33','34','36','37','38','39','40','41','42','43','44','45','46','47','48','49','50','51','52','53','56','57','58','59','60','61','62','63','64','67','68','69','70','71','72','73','74','75','76','77','78','79','80','81','82','83','84','85','90']);

async function loadPinShard(prefix) {
  if (!VALID_PIN_PREFIXES.has(prefix)) return {};
  if (pinShardCache.has(prefix)) return pinShardCache.get(prefix);
  try {
    const res = await fetch(`${PIN_BASE_URL}${prefix}.json`);
    if (res.status === 404) {
      pinShardCache.set(prefix, {});
      return {};
    }
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = await res.json();
    const map = data && typeof data === 'object' ? data : {};
    pinShardCache.set(prefix, map);
    return map;
  } catch {
    return null;
  }
}

export async function lookupPostalPin(rawPin) {
  const pin = String(rawPin || '').trim().replace(/\s+/g, '');
  if (!/^\d{6}$/.test(pin)) {
    return { valid: false, apiOk: false, pin, places: [], error: 'Enter a valid 6-digit PIN code.' };
  }
  const cached = pinMemCache.get(pin);
  if (cached) return cached;

  const shard = await loadPinShard(pin.slice(0, 2));
  if (shard === null) {
    return { valid: null, apiOk: false, pin, places: [], error: 'PIN directory unavailable — using offline zone check.' };
  }
  const row = shard[pin];
  if (!Array.isArray(row)) {
    const invalid = { valid: false, apiOk: true, source: 'local', pin, places: [], error: 'PIN code not found in India Post directory.' };
    pinMemCache.set(pin, invalid);
    return invalid;
  }
  const [rawDist = '', rawState = '', rawPlaces = []] = row;
  const places = Array.isArray(rawPlaces) ? rawPlaces.filter(Boolean) : [];
  const data = {
    valid: true,
    apiOk: true,
    source: 'local',
    pin,
    postOffice: places[0] || '',
    places,
    city: String(rawDist || '').trim(),
    district: String(rawDist || '').trim(),
    state: normalizeIndianState(rawState || '')
  };
  pinMemCache.set(pin, data);
  return data;
}

export function matchShippingZone(rawPin, zones = [], store = {}, pinMeta = null) {
  const pin = String(rawPin || '').trim().replace(/\s+/g, '');
  if (!/^\d{6}$/.test(pin)) {
    return { valid: false, serviceable: false, rule: 'Invalid Format', message: 'Enter a valid 6-digit PIN code.' };
  }
  if (pinMeta && pinMeta.apiOk && pinMeta.valid === false) {
    return { valid: false, serviceable: false, rule: 'Invalid PIN', pinMeta, message: pinMeta.error || 'PIN code not found in India Post directory.' };
  }

  const active = (zones || []).filter(z => z.active !== false);
  const metaState = normalizeIndianState(pinMeta?.state || '');
  const metaDist = String(pinMeta?.district || pinMeta?.city || '').trim().toLowerCase();
  const inferredKerala = /^(67|68|69)/.test(pin);
  const stateForMatch = metaState || (inferredKerala ? normalizeIndianState(store.homeState || 'Kerala') : '');
  const stateLow = stateForMatch.toLowerCase();

  const hasPins = (z) => (z.supportedPins || []).length > 0;
  const hasDists = (z) => (z.districts || []).length > 0;
  const hasStates = (z) => (z.states || []).length > 0;
  const hasBlocked = (z) => (z.blockedPins || []).length > 0;

  const blocked = active.find(z => (z.blockedPins || []).map(String).includes(pin));
  if (blocked) {
    return { valid: true, serviceable: false, zone: blocked, rule: 'Blocked PIN', pinMeta, message: `Not serviceable for PIN ${pin} (${blocked.name}).` };
  }

  let match = null;
  let rule = '';
  const exactPin = active.find(z => (z.supportedPins || []).map(String).includes(pin));
  if (exactPin) { match = exactPin; rule = 'Exact PIN'; }
  if (!match && metaDist) {
    const distMatch = active.find(z => (z.districts || []).some(d => String(d || '').trim().toLowerCase() === metaDist));
    if (distMatch) { match = distMatch; rule = 'District'; }
  }
  if (!match && stateLow) {
    const stateMatch = active.find(z => (z.states || []).some(s => normalizeIndianState(s).toLowerCase() === stateLow));
    if (stateMatch) { match = stateMatch; rule = 'State'; }
  }
  if (!match) {
    const catchAll = active.find(z => !hasPins(z) && !hasDists(z) && !hasStates(z) && !hasBlocked(z));
    if (catchAll) { match = catchAll; rule = 'All-India Zone'; }
  }

  const locLabel = [pinMeta?.district || pinMeta?.city, metaState].filter(Boolean).join(', ');
  if (match) {
    const eta = match.eta || '3–7 business days';
    return {
      valid: true, serviceable: true, zone: match, rule, pinMeta,
      fee: Number(match.shippingFee ?? store.flatShippingFee ?? 99),
      freeThreshold: Number(match.freeThreshold ?? store.freeShippingThreshold ?? 1499),
      eta,
      message: `Delivery available${locLabel ? ` to ${locLabel}` : ''} • Est. ${eta}`
    };
  }

  const keralaPin = metaState ? metaState.toLowerCase() === normalizeIndianState(store.homeState || 'Kerala').toLowerCase() : inferredKerala;
  const fee = keralaPin ? Number(store.flatShippingFee ?? 99) : Number(store.outsideKeralaShippingFee ?? 199);
  const eta = keralaPin ? '2–4 business days' : '4–7 business days';
  return {
    valid: true, serviceable: true, zone: null, rule: 'Store Default', pinMeta,
    fee, freeThreshold: Number(store.freeShippingThreshold ?? 1499), eta, isKerala: keralaPin,
    message: `Delivery available (${locLabel || (keralaPin ? 'Kerala' : 'Rest of India')}) • Est. ${eta}`
  };
}

export const PRESET_POLICIES = {
  shipping: `{{storeName}} — Shipping Policy

We ship orders across India to serviceable PIN codes.

1. Dispatch Time
• Orders are processed and dispatched within 24–48 business hours after confirmation (and UPI payment verification, where applicable).
• Orders placed on Sundays or public holidays are processed on the next business day.

2. Shipping Charges
• Inside Kerala: {{currency}}99.00 flat shipping fee.
• Outside Kerala (Rest of India): {{currency}}199.00 flat shipping fee.
• Free shipping applies automatically when your order meets the store's active free-shipping threshold.

3. Estimated Delivery Time
• Inside Kerala: 2–4 business days after dispatch.
• Outside Kerala: 4–7 business days after dispatch.
• Delivery timelines may vary slightly during peak sale seasons, weather disruptions, or remote PIN code servicing.

4. Order Tracking
• Once dispatched, courier and tracking details are shared via WhatsApp / your account order page.
• For local deliveries, our delivery partner will contact you directly prior to arrival.

5. Failed Delivery & RTO
• Please ensure your phone number and full delivery address with landmark and PIN code are accurate.
• Orders returned to origin (RTO) due to repeated failed attempts or refusal may incur re-shipping charges.

Need help? Contact {{storeName}} at {{supportEmail}} or {{supportPhone}}.`,

  returns: `{{storeName}} — Returns Policy

We follow a strict 7-day return policy from the date of delivery.

1. Return Window
• Return requests must be raised strictly within 7 calendar days from the date of delivery.
• After 7 days from delivery, the return and cancel options are automatically disabled and no return requests will be accepted.

2. Condition Requirements (Strictly Enforced)
To qualify for a return, every item MUST be:
• Brand new and completely unused / unworn.
• Unwashed and free from stains, odour, perfume, or alterations.
• With all original brand tags, price labels, and original packaging intact.

3. Non-Returnable Items
• Innerwear / Underwears and Socks cannot be returned for hygiene reasons unless delivered damaged or incorrect.
• Clearance / final-sale items marked non-returnable at checkout.
• Items that fail quality inspection (used, washed, damaged after delivery, or missing tags).

4. How to Request a Return
• Submit a return request from your order details page within 7 days of delivery with clear photos if the item is defective or incorrect.
• Once approved, return pickup or self-ship instructions will be shared.
• Stock restoration and refund approval happen only after the parcel is received and passes physical inspection.

Questions? Reach us at {{supportEmail}} or {{supportPhone}}.`,

  refunds: `{{storeName}} — Refunds Policy

1. Eligibility & Inspection
• Refunds apply to eligible cancellations and approved returns received within our strict 7-day return policy (new, unused, with all original tags intact).
• Returned items are inspected upon arrival. Items showing signs of wear, washing, damage, or missing tags are not eligible for a refund.

2. Refund Method & Timeline
• Prepaid / UPI Orders: Refunded to the original payment method / customer UPI ID within 5–7 business days after inspection approval.
• Cash on Delivery (COD) Orders: Refunded via UPI or bank transfer once valid account/UPI details are confirmed.
• Shipping fees are non-refundable unless the return is due to a wrong, missing, or defective item sent by {{storeName}}.

3. Partial Refunds & Adjustments
• For partial cancellations or partial returns, the refund is calculated on the active item value after adjusting applicable coupon discounts.

4. Proof of Refund
• All manual refunds are recorded with an external bank / UPI transaction reference (UTR) for full transparency.

For refund assistance, contact {{supportEmail}} or {{supportPhone}}.`,

  exchanges: `{{storeName}} — Exchanges Policy

1. Exchange Window
• Exchange requests must be submitted strictly within 7 calendar days from the date of delivery.
• After 7 days from delivery, exchange, return, and cancel requests are disabled.

2. Eligibility Criteria
• The item must be brand new, unused, unwashed, and returned with all original tags and packaging intact.
• Exchanges are subject to size and product stock availability at the time of approval.

3. Size & Product Exchanges
• You may request a different size or alternate colour/product, subject to availability.
• If your requested size or item is out of stock, you may choose an eligible store refund or alternate product of equal value.

4. Processing Time
• Once the original item is received and passes inspection, the replacement item is dispatched within 24–48 business hours.

Need help picking the right size? Contact {{storeName}} at {{supportEmail}} or {{supportPhone}}.`,

  privacy: `{{storeName}} — Privacy Policy

{{storeName}} respects your privacy and is committed to protecting your personal information.

1. Information We Collect
• Contact and delivery details: Name, email address, phone/WhatsApp number, and shipping address.
• Order details: Items purchased, sizes, colours, payment method, and UPI UTR reference (never your UPI PIN or bank password).
• Support & review submissions you voluntarily provide.

2. How We Use Your Information
• To process, verify, pack, ship, and deliver your orders.
• To send order confirmations, tracking updates, return status updates, and respond to support enquiries.
• To prevent fraud, enforce our 7-day return policy, and improve our storefront experience.

3. Data Security & Sharing
• Authentication and database access are secured via Google Firebase Security Rules.
• We never sell or rent your personal data to third parties. Information is shared only with delivery partners as required to fulfill your order.
• Passwords and authentication credentials are never stored in plain text or visible to store staff.

4. Your Rights & Contact
• You may request correction or deletion of your account profile details by contacting us at {{supportEmail}} or {{supportPhone}}.`,

  terms: `{{storeName}} — Terms & Conditions

By accessing or placing an order on {{storeName}}, you agree to the following terms:

1. Products & Pricing
• All prices are displayed in {{currency}} and include applicable taxes unless stated otherwise.
• We make every effort to display accurate product images, colours, and size charts; minor lighting or screen variations may occur.
• We reserve the right to update prices, stock availability, and promotions without prior notice.

2. Orders & Payments
• We accept Cash on Delivery (COD) and Manual UPI payments (subject to availability).
• Manual UPI orders are confirmed only after our team verifies the UTR/reference against our bank statement.
• {{storeName}} reserves the right to cancel any order in case of pricing errors, suspected fraud, or stock unavailability (with a full refund if prepaid).

3. Shipping & Delivery
• Default shipping fees: {{currency}}99.00 inside Kerala and {{currency}}199.00 outside Kerala (free shipping thresholds apply when active).
• Delivery timelines are estimates and begin after dispatch confirmation.

4. Cancellations & Strict 7-Day Returns
• Orders may only be cancelled prior to dispatch (or per active admin eligibility).
• Returns and exchanges are strictly accepted within 7 calendar days from the date of delivery. Items must be new, unused, unwashed, and have all original tags and packaging intact. After 7 days, cancel and return actions are permanently disabled.

5. Intellectual Property & Liability
• All store branding, logos, photographs, and content belong to {{storeName}} and may not be reproduced without written permission.
• To the fullest extent permitted by law, {{storeName}} is not liable for indirect or consequential damages beyond the order value.

6. Governing Law
• These terms are governed by the laws of India, subject to the jurisdiction of courts in Kerala.

Contact: {{supportEmail}} · {{supportPhone}}`
};

export function fmtRelativeAge(val) {
  if (!val) return '';
  const d = val instanceof Date ? val : (typeof val?.toDate === 'function' ? val.toDate() : new Date(val?.seconds ? val.seconds * 1000 : val));
  if (isNaN(d.getTime())) return '';
  const diffMs = Date.now() - d.getTime();
  if (diffMs < 0) return 'just now';
  const mins = Math.floor(diffMs / 60000);
  if (mins < 1) return 'just now';
  if (mins < 60) return `${mins}m ago`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return `${hrs}h ago`;
  const days = Math.floor(hrs / 24);
  if (days < 30) return `${days}d ago`;
  const months = Math.floor(days / 30);
  return `${months}mo ago`;
}

// ---------- Size System Presets & Canonical Ordering (XS → 3XL) ----------
export const SIZE_SYSTEMS = {
  Alpha: ['XS', 'S', 'M', 'L', 'XL', 'XXL', '3XL'],
  Waist: ['28', '30', '32', '34', '36', '38', '40'],
  Numeric: ['38', '39', '40', '42', '44', '46'],
  'Free Size': ['FS'],
  Custom: []
};

const ALPHA_RANK = {
  'XXS': 0, '2XS': 0,
  'XS': 1,
  'S': 2,
  'M': 3,
  'L': 4,
  'XL': 5,
  'XXL': 6, '2XL': 6,
  'XXXL': 7, '3XL': 7,
  '4XL': 8, 'XXXXL': 8,
  '5XL': 9
};

export function sizeRank(sz) {
  const s = String(sz || '').trim().toUpperCase();
  if (s in ALPHA_RANK) return ALPHA_RANK[s];
  if (/^\d+(\.\d+)?$/.test(s)) return 100 + Number(s);
  if (s === 'FS' || s === 'FREE' || s === 'FREE SIZE' || s === 'ONE SIZE') return 500;
  return 600;
}

export function sortSizes(sizes) {
  return [...sizes].sort((a, b) => {
    const ra = sizeRank(a);
    const rb = sizeRank(b);
    if (ra !== rb) return ra - rb;
    return String(a).localeCompare(String(b));
  });
}

export function sortSizeEntries(obj) {
  const entries = Object.entries(obj || {});
  return entries.sort(([a], [b]) => {
    const ra = sizeRank(a);
    const rb = sizeRank(b);
    if (ra !== rb) return ra - rb;
    return String(a).localeCompare(String(b));
  });
}

// ---------- Curated Menswear Color Picker Presets ----------
export const MENSWEAR_COLORS = [
  { name: 'Black', hex: '#141619' },
  { name: 'White', hex: '#f8f9fa' },
  { name: 'Off White', hex: '#f1ede4' },
  { name: 'Charcoal', hex: '#3b3f46' },
  { name: 'Grey', hex: '#8b929a' },
  { name: 'Navy', hex: '#1b2a4a' },
  { name: 'Royal Blue', hex: '#1e4fa3' },
  { name: 'Sky Blue', hex: '#7ba7d7' },
  { name: 'Olive', hex: '#55603e' },
  { name: 'Forest Green', hex: '#234232' },
  { name: 'Sage', hex: '#8fa088' },
  { name: 'Beige', hex: '#d8c8b0' },
  { name: 'Khaki', hex: '#b59f7a' },
  { name: 'Brown', hex: '#5c3c28' },
  { name: 'Maroon', hex: '#631d28' },
  { name: 'Burgundy', hex: '#4f1727' },
  { name: 'Rust', hex: '#a44a2a' },
  { name: 'Mustard', hex: '#c89228' }
];

// ---------- LocalStorage Draft Engine ----------
const DRAFT_PREFIX = 'xcmen_draft:';
export const draftStore = {
  save(key, data) {
    try {
      const payload = { data, savedAt: Date.now() };
      localStorage.setItem(DRAFT_PREFIX + key, JSON.stringify(payload));
      return payload;
    } catch {
      return null;
    }
  },
  load(key) {
    try {
      const raw = localStorage.getItem(DRAFT_PREFIX + key);
      if (!raw) return null;
      const parsed = JSON.parse(raw);
      return parsed && parsed.data !== undefined ? parsed : null;
    } catch {
      return null;
    }
  },
  clear(key) {
    try { localStorage.removeItem(DRAFT_PREFIX + key); } catch {}
  },
  exists(key) {
    try { return localStorage.getItem(DRAFT_PREFIX + key) !== null; } catch { return false; }
  }
};

// ---------- Button Loading Indicator & Disabled State ----------
export function setBtnLoading(btn, loading, loadingLabel = '') {
  if (!btn) return;
  if (loading) {
    if (btn.dataset.origHtml === undefined) btn.dataset.origHtml = btn.innerHTML;
    btn.disabled = true;
    btn.classList.add('is-loading');
    btn.setAttribute('aria-busy', 'true');
    if (btn.classList.contains('icon-btn')) return;
    const text = loadingLabel || btn.dataset.loadingText || btn.textContent.trim() || 'Working…';
    btn.innerHTML = `<span class="btn-spinner" aria-hidden="true"></span><span>${esc(text)}</span>`;
  } else {
    btn.disabled = false;
    btn.classList.remove('is-loading');
    btn.removeAttribute('aria-busy');
    if (btn.dataset.origHtml !== undefined) {
      btn.innerHTML = btn.dataset.origHtml;
      delete btn.dataset.origHtml;
    }
  }
}

export async function withBtnLoading(btn, fn, loadingLabel = '') {
  if (!btn) return await fn();
  if (btn.disabled) return;
  setBtnLoading(btn, true, loadingLabel);
  try {
    return await fn();
  } finally {
    if (document.body.contains(btn)) setBtnLoading(btn, false);
  }
}

// ---------- Crisp Inline SVG Icons ----------
const ICON_PATHS = {
  dashboard: '<rect x="3" y="3" width="7" height="7" rx="1"/><rect x="14" y="3" width="7" height="7" rx="1"/><rect x="14" y="14" width="7" height="7" rx="1"/><rect x="3" y="14" width="7" height="7" rx="1"/>',
  box: '<path d="M21 8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16Z"/><path d="m3.3 7 8.7 5 8.7-5"/><path d="M12 22V12"/>',
  palette: '<circle cx="13.5" cy="6.5" r=".5" fill="currentColor"/><circle cx="17.5" cy="10.5" r=".5" fill="currentColor"/><circle cx="8.5" cy="7.5" r=".5" fill="currentColor"/><circle cx="6.5" cy="12.5" r=".5" fill="currentColor"/><path d="M12 2C6.5 2 2 6.5 2 12s4.5 10 10 10c.93 0 1.65-.75 1.65-1.69 0-.44-.18-.84-.44-1.12-.29-.29-.44-.65-.44-1.12a1.64 1.64 0 0 1 1.67-1.67h2c3.05 0 5.55-2.5 5.55-5.55C21.97 6.01 17.46 2 12 2z"/>',
  barcode: '<path d="M3 5v14"/><path d="M8 5v14"/><path d="M12 5v14"/><path d="M17 5v14"/><path d="M21 5v14"/>',
  layers: '<polygon points="12 2 2 7 12 12 22 7 12 2"/><polyline points="2 17 12 22 22 17"/><polyline points="2 12 12 17 22 12"/>',
  tag: '<path d="M12 2H2v10l9.29 9.29c.94.94 2.48.94 3.42 0l6.58-6.58c.94-.94.94-2.48 0-3.42L12 2Z"/><path d="M7 7h.01"/>',
  warehouse: '<path d="M22 8.35V20a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V8.35A2 2 0 0 1 3.26 6.5l8-3.2a2 2 0 0 1 1.48 0l8 3.2A2 2 0 0 1 22 8.35Z"/><path d="M6 18h12"/><path d="M6 14h12"/>',
  truck: '<path d="M14 18V6a2 2 0 0 0-2-2H4a2 2 0 0 0-2 2v11a1 1 0 0 0 1 1h2"/><path d="M15 18H9"/><path d="M19 18h2a1 1 0 0 0 1-1v-3.65a1 1 0 0 0-.22-.62l-3.48-4.35A1 1 0 0 0 17.52 8H14"/><circle cx="17" cy="18" r="2"/><circle cx="7" cy="18" r="2"/>',
  bag: '<path d="M6 2 3 6v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2V6l-3-4Z"/><path d="M3 6h18"/><path d="M16 10a4 4 0 0 1-8 0"/>',
  card: '<rect width="20" height="14" x="2" y="5" rx="2"/><line x1="2" x2="22" y1="10" y2="10"/>',
  repeat: '<path d="m17 2 4 4-4 4"/><path d="M3 11v-1a4 4 0 0 1 4-4h14"/><path d="m7 22-4-4 4-4"/><path d="M21 13v1a4 4 0 0 1-4 4H3"/>',
  users: '<path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M22 21v-2a4 4 0 0 0-3-3.87"/><path d="M16 3.13a4 4 0 0 1 0 7.75"/>',
  percent: '<line x1="19" x2="5" y1="5" y2="19"/><circle cx="6.5" cy="6.5" r="2.5"/><circle cx="17.5" cy="17.5" r="2.5"/>',
  sparkles: '<path d="m12 3-1.9 5.8a2 2 0 0 1-1.3 1.3L3 12l5.8 1.9a2 2 0 0 1 1.3 1.3L12 21l1.9-5.8a2 2 0 0 1 1.3-1.3L21 12l-5.8-1.9a2 2 0 0 1-1.3-1.3Z"/>',
  layout: '<rect width="18" height="18" x="3" y="3" rx="2"/><path d="M3 9h18"/><path d="M9 21V9"/>',
  file: '<path d="M14.5 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7.5L14.5 2z"/><polyline points="14 2 14 8 20 8"/>',
  star: '<polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2"/>',
  bell: '<path d="M6 8a6 6 0 0 1 12 0c0 7 3 9 3 9H3s3-2 3-9"/><path d="M10.3 21a1.94 1.94 0 0 0 3.4 0"/>',
  message: '<path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/>',
  chart: '<line x1="18" x2="18" y1="20" y2="10"/><line x1="12" x2="12" y1="20" y2="4"/><line x1="6" x2="6" y1="20" y2="14"/>',
  settings: '<circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 0 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 0 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 0 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 0 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"/>',
  shield: '<path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/>',
  history: '<path d="M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8"/><path d="M3 3v5h5"/><path d="M12 7v5l4 2"/>',
  upload: '<path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="17 8 12 3 7 8"/><line x1="12" x2="12" y1="3" y2="15"/>',
  download: '<path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" x2="12" y1="15" y2="3"/>',
  search: '<circle cx="11" cy="11" r="8"/><path d="m21 21-4.3-4.3"/>',
  menu: '<line x1="4" x2="20" y1="12" y2="12"/><line x1="4" x2="20" y1="6" y2="6"/><line x1="4" x2="20" y1="18" y2="18"/>',
  refresh: '<path d="M21 12a9 9 0 0 0-9-9 9.75 9.75 0 0 0-6.74 2.74L3 8"/><path d="M3 3v5h5"/><path d="M3 12a9 9 0 0 0 9 9 9.75 9.75 0 0 0 6.74-2.74L21 16"/><path d="M16 16h5v5"/>',
  logout: '<path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4"/><polyline points="16 17 21 12 16 7"/><line x1="21" x2="9" y1="12" y2="12"/>',
  plus: '<path d="M5 12h14"/><path d="M12 5v14"/>',
  edit: '<path d="M17 3a2.85 2.83 0 1 1 4 4L7.5 20.5 2 22l1.5-5.5Z"/>',
  trash: '<path d="M3 6h18"/><path d="M19 6v14c0 1-1 2-2 2H7c-1 0-2-1-2-2V6"/><path d="M8 6V4c0-1 1-2 2-2h4c1 0 2 1 2 2v2"/>',
  copy: '<rect width="14" height="14" x="8" y="8" rx="2"/><path d="M4 16c-1.1 0-2-.9-2-2V4c0-1.1.9-2 2-2h10c1.1 0 2 .9 2 2"/>',
  printer: '<polyline points="6 9 6 2 18 2 18 9"/><path d="M6 18H4a2 2 0 0 1-2-2v-5a2 2 0 0 1 2-2h16a2 2 0 0 1 2 2v5a2 2 0 0 1-2 2h-2"/><rect width="12" height="8" x="6" y="14"/>',
  mapPin: '<path d="M20 10c0 6-8 12-8 12s-8-6-8-12a8 8 0 0 1 16 0Z"/><circle cx="12" cy="10" r="3"/>',
  building: '<rect width="16" height="20" x="4" y="2" rx="2"/><path d="M9 22v-4h6v4"/><path d="M8 6h.01"/><path d="M16 6h.01"/><path d="M12 6h.01"/><path d="M12 10h.01"/><path d="M12 14h.01"/><path d="M16 10h.01"/><path d="M16 14h.01"/><path d="M8 10h.01"/><path d="M8 14h.01"/>',
  clipboard: '<rect width="8" height="4" x="8" y="2" rx="1"/><path d="M16 4h2a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h2"/>',
  check: '<polyline points="20 6 9 17 4 12"/>',
  camera: '<path d="M14.5 4h-5L7 7H4a2 2 0 0 0-2 2v9a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2V9a2 2 0 0 0-2-2h-3l-2.5-3z"/><circle cx="12" cy="13" r="3"/>',
  arrowUp: '<path d="m18 15-6-6-6 6"/>',
  arrowDown: '<path d="m6 9 6 6 6-6"/>',
  chevronDown: '<path d="m6 9 6 6 6-6"/>',
  moreVertical: '<circle cx="12" cy="5" r="1.4" fill="currentColor" stroke="none"/><circle cx="12" cy="12" r="1.4" fill="currentColor" stroke="none"/><circle cx="12" cy="19" r="1.4" fill="currentColor" stroke="none"/>',
  eye: '<path d="M2 12s3-7 10-7 10 7 10 7-3 7-10 7-10-7-10-7Z"/><circle cx="12" cy="12" r="3"/>',
  save: '<path d="M19 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11l5 5v11a2 2 0 0 1-2 2z"/><polyline points="17 21 17 13 7 13 7 21"/><polyline points="7 3 7 8 15 8"/>',
  alertTriangle: '<path d="m21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3Z"/><path d="M12 9v4"/><path d="M12 17h.01"/>',
  link: '<path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71"/><path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71"/>',
  arrowUpRight: '<path d="M7 17 17 7"/><path d="M8 7h9v9"/>',
  wallet: '<rect width="20" height="14" x="2" y="5" rx="2"/><path d="M16 12h4"/>',
  clock: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
  checkCircle: '<path d="M22 11.1V12a10 10 0 1 1-5.9-9.1"/><path d="m22 4-10 10-3-3"/>',
  xCircle: '<circle cx="12" cy="12" r="9"/><path d="m15 9-6 6M9 9l6 6"/>'
};

export function icon(name, size = 16) {
  const path = ICON_PATHS[name] || ICON_PATHS.box;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${path}</svg>`;
}

// ---------- RFC-4180 CSV Parser & Generator ----------
export function parseCsv(text) {
  const rows = [];
  let row = [];
  let cur = '';
  let inQuotes = false;
  const src = String(text || '').replace(/^\uFEFF/, '');
  for (let i = 0; i < src.length; i++) {
    const ch = src[i];
    const next = src[i + 1];
    if (inQuotes) {
      if (ch === '"' && next === '"') { cur += '"'; i++; }
      else if (ch === '"') { inQuotes = false; }
      else { cur += ch; }
    } else {
      if (ch === '"') { inQuotes = true; }
      else if (ch === ',') { row.push(cur.trim()); cur = ''; }
      else if (ch === '\n' || (ch === '\r' && next === '\n')) {
        row.push(cur.trim());
        if (row.some(c => c !== '')) rows.push(row);
        row = []; cur = '';
        if (ch === '\r') i++;
      } else if (ch === '\r') {
        row.push(cur.trim());
        if (row.some(c => c !== '')) rows.push(row);
        row = []; cur = '';
      } else {
        cur += ch;
      }
    }
  }
  row.push(cur.trim());
  if (row.some(c => c !== '')) rows.push(row);
  if (!rows.length) return { headers: [], records: [] };
  const headers = rows[0].map(h => h.trim());
  const records = rows.slice(1).map((vals, idx) => {
    const obj = { __rowNumber: idx + 2 };
    headers.forEach((h, i) => { obj[h] = vals[i] ?? ''; });
    return obj;
  });
  return { headers, records };
}

export function toCsv(headers, rows) {
  const escapeCell = (v) => {
    const s = v === null || v === undefined ? '' : String(v);
    if (/[",\n\r]/.test(s)) return `"${s.replace(/"/g, '""')}"`;
    return s;
  };
  return [
    headers.map(escapeCell).join(','),
    ...rows.map(r => headers.map(h => escapeCell(r[h])).join(','))
  ].join('\r\n');
}

export function downloadCsv(filename, headers, rows) {
  const csv = '\uFEFF' + toCsv(headers, rows);
  const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename.endsWith('.csv') ? filename : `${filename}.csv`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

// ---------- Real Scannable Code 128B Barcode SVG Generator ----------
// Standard ISO/IEC 15417 Code 128 subset B patterns (107 entries: 0..106)
const CODE128_PATTERNS = [
  '212222','222122','222221','121223','121322','131222','122213','122312','132212','221213',
  '221312','231212','112232','122132','122231','113222','123122','123221','223211','221132',
  '221231','213212','223112','312131','311222','321122','321221','312212','322112','322211',
  '212123','212321','232121','111323','131123','131321','112313','132113','132311','211313',
  '231113','231311','112133','112331','132131','113123','113321','133121','313121','211331',
  '231131','213113','213311','213131','311123','311321','331121','312113','312311','332111',
  '314111','221411','431111','111224','111422','121124','121421','141122','141221','112214',
  '112412','122114','122411','142112','142211','241211','221114','413111','241112','134111',
  '111242','121142','121241','114212','124112','124211','411212','421112','421211','212141',
  '214121','412121','111143','111341','131141','114113','114311','411113','411311','113141',
  '114131','311141','411131','211412','211214','211232','2331112'
];

export function renderCode128Svg(value, height = 46) {
  const clean = String(value || 'XC-000').replace(/[^\x20-\x7E]/g, '') || 'XC-000';
  const codes = [104]; // Start Code B
  let checksum = 104;
  for (let i = 0; i < clean.length; i++) {
    const c = clean.charCodeAt(i) - 32;
    codes.push(c);
    checksum += c * (i + 1);
  }
  codes.push(checksum % 103);
  codes.push(106); // Stop

  const bars = [];
  let x = 10; // Quiet zone
  for (const code of codes) {
    const pat = CODE128_PATTERNS[code];
    for (let i = 0; i < pat.length; i++) {
      const w = Number(pat[i]) * 2;
      if (i % 2 === 0) bars.push(`<rect x="${x}" y="0" width="${w}" height="${height}" fill="#141619"/>`);
      x += w;
    }
  }
  const totalW = x + 10;
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${totalW} ${height + 16}" preserveAspectRatio="xMidYMid meet" role="img" aria-label="Barcode ${esc(clean)}">${bars.join('')}<text x="${totalW / 2}" y="${height + 12}" text-anchor="middle" font-family="JetBrains Mono, monospace" font-size="10.5" fill="#141619">${esc(clean)}</text></svg>`;
}

// ---------- Responsive Pure-SVG Charts ----------
export function renderLineChartSvg(points, { valuePrefix = '', color = '#141619', areaColor = 'rgba(180,123,43,0.14)', height = 200 } = {}) {
  if (!points || !points.length) {
    return `<div class="empty-state" style="padding:28px"><p>No trend data in selected date range.</p></div>`;
  }
  const W = 560, H = height, padL = 48, padR = 14, padT = 16, padB = 30;
  const maxVal = Math.max(1, ...points.map(p => Number(p.value || 0)));
  const niceMax = Math.ceil(maxVal / Math.pow(10, Math.floor(Math.log10(maxVal)) || 1)) * Math.pow(10, Math.floor(Math.log10(maxVal)) || 1);
  const plotW = W - padL - padR;
  const plotH = H - padT - padB;
  const stepX = points.length > 1 ? plotW / (points.length - 1) : 0;

  const coords = points.map((p, i) => {
    const x = points.length > 1 ? padL + i * stepX : padL + plotW / 2;
    const y = padT + plotH - (Number(p.value || 0) / niceMax) * plotH;
    return { x, y, ...p };
  });

  const linePath = coords.map((c, i) => `${i === 0 ? 'M' : 'L'} ${c.x.toFixed(1)} ${c.y.toFixed(1)}`).join(' ');
  const areaPath = `${linePath} L ${coords[coords.length - 1].x.toFixed(1)} ${(padT + plotH).toFixed(1)} L ${coords[0].x.toFixed(1)} ${(padT + plotH).toFixed(1)} Z`;

  const gridLines = [0, 0.25, 0.5, 0.75, 1].map(f => {
    const y = padT + plotH - f * plotH;
    const val = Math.round(niceMax * f);
    const label = val >= 1000 ? `${(val / 1000).toFixed(val >= 10000 ? 0 : 1)}k` : String(val);
    return `<line x1="${padL}" y1="${y.toFixed(1)}" x2="${W - padR}" y2="${y.toFixed(1)}" stroke="#ecece6" stroke-width="1"/>
            <text x="${padL - 8}" y="${(y + 4).toFixed(1)}" text-anchor="end" font-size="10" fill="#767d87" font-family="JetBrains Mono, monospace">${esc(valuePrefix)}${label}</text>`;
  }).join('');

  const labelStep = Math.max(1, Math.ceil(points.length / 7));
  const xLabels = coords.filter((_, i) => i % labelStep === 0 || i === coords.length - 1)
    .map(c => `<text x="${c.x.toFixed(1)}" y="${H - 8}" text-anchor="middle" font-size="10" fill="#767d87">${esc(c.label)}</text>`).join('');

  const dots = coords.length <= 32
    ? coords.map(c => `<circle cx="${c.x.toFixed(1)}" cy="${c.y.toFixed(1)}" r="3.2" fill="#fff" stroke="${color}" stroke-width="1.8"><title>${esc(c.label)}: ${esc(valuePrefix)}${fmtNum(c.value)}</title></circle>`).join('')
    : '';

  return `<svg viewBox="0 0 ${W} ${H}" preserveAspectRatio="xMidYMid meet">
    ${gridLines}
    <path d="${areaPath}" fill="${areaColor}"/>
    <path d="${linePath}" fill="none" stroke="${color}" stroke-width="2.2" stroke-linejoin="round" stroke-linecap="round"/>
    ${dots}
    ${xLabels}
  </svg>`;
}

export function renderBarChartSvg(points, { color = '#b47b2b', height = 190 } = {}) {
  if (!points || !points.length) {
    return `<div class="empty-state" style="padding:28px"><p>No data available.</p></div>`;
  }
  const W = 560, H = height, padL = 34, padR = 12, padT = 14, padB = 30;
  const maxVal = Math.max(1, ...points.map(p => Number(p.value || 0)));
  const plotW = W - padL - padR;
  const plotH = H - padT - padB;
  const slot = plotW / points.length;
  const barW = Math.max(4, Math.min(28, slot * 0.62));
  const labelStep = Math.max(1, Math.ceil(points.length / 8));

  const grid = [0, 0.5, 1].map(f => {
    const y = padT + plotH - f * plotH;
    return `<line x1="${padL}" y1="${y.toFixed(1)}" x2="${W - padR}" y2="${y.toFixed(1)}" stroke="#ecece6"/>
            <text x="${padL - 6}" y="${(y + 4).toFixed(1)}" text-anchor="end" font-size="10" fill="#767d87">${Math.round(maxVal * f)}</text>`;
  }).join('');

  const bars = points.map((p, i) => {
    const h = (Number(p.value || 0) / maxVal) * plotH;
    const x = padL + i * slot + (slot - barW) / 2;
    const y = padT + plotH - h;
    const lbl = (i % labelStep === 0 || i === points.length - 1)
      ? `<text x="${(x + barW / 2).toFixed(1)}" y="${H - 8}" text-anchor="middle" font-size="10" fill="#767d87">${esc(p.label)}</text>` : '';
    return `<rect x="${x.toFixed(1)}" y="${y.toFixed(1)}" width="${barW.toFixed(1)}" height="${Math.max(1, h).toFixed(1)}" rx="3" fill="${color}"><title>${esc(p.label)}: ${fmtNum(p.value)}</title></rect>${lbl}`;
  }).join('');

  return `<svg viewBox="0 0 ${W} ${H}" preserveAspectRatio="xMidYMid meet">${grid}${bars}</svg>`;
}

export function renderDonutSvg(segments) {
  const total = segments.reduce((s, x) => s + Math.max(0, Number(x.value || 0)), 0);
  const r = 54, cx = 70, cy = 70, circ = 2 * Math.PI * r;
  if (!total) {
    return `<svg width="140" height="140" viewBox="0 0 140 140"><circle cx="70" cy="70" r="54" fill="none" stroke="#ecece6" stroke-width="18"/><text x="70" y="74" text-anchor="middle" font-size="12" fill="#767d87">No data</text></svg>`;
  }
  let offset = 0;
  const arcs = segments.filter(s => s.value > 0).map(seg => {
    const len = (seg.value / total) * circ;
    const out = `<circle cx="${cx}" cy="${cy}" r="${r}" fill="none" stroke="${seg.color}" stroke-width="18" stroke-dasharray="${len.toFixed(2)} ${circ.toFixed(2)}" stroke-dashoffset="${(-offset).toFixed(2)}" transform="rotate(-90 ${cx} ${cy})"><title>${esc(seg.label)}: ${fmtNum(seg.value)}</title></circle>`;
    offset += len;
    return out;
  }).join('');
  return `<svg width="140" height="140" viewBox="0 0 140 140">${arcs}<text x="70" y="68" text-anchor="middle" font-size="11" fill="#767d87">Total</text><text x="70" y="84" text-anchor="middle" font-size="14" font-weight="700" fill="#141619">${fmtNum(total)}</text></svg>`;
}

export function renderRankBars(items, { valueFormatter = fmtNum, barClass = '' } = {}) {
  if (!items || !items.length) return `<p class="text-muted text-sm" style="margin:8px 0">No data recorded yet.</p>`;
  const max = Math.max(1, ...items.map(i => Number(i.value || 0)));
  return `<div class="bar-list">${items.map(i => `
    <div class="bar-row">
      <div class="bar-row-head">
        <span class="truncate bar-row-label" title="${esc(i.label)}">${esc(i.label)}</span>
        <strong class="tabular bar-row-val">${esc(valueFormatter(i.value))}</strong>
      </div>
      <div class="bar-track"><div class="bar-fill ${barClass}" style="width:${Math.max(3, (Number(i.value || 0) / max) * 100).toFixed(1)}%"></div></div>
    </div>`).join('')}</div>`;
}

// ---------- Print Trigger Helper ----------
export function triggerPrintHtml(html) {
  const root = document.getElementById('print-root');
  if (!root) return;
  root.innerHTML = html;
  window.print();
}

// ---------- Date Range Helper ----------
export function computeDateRange(preset, customStart = '', customEnd = '') {
  const now = new Date();
  const startOfDay = (d) => new Date(d.getFullYear(), d.getMonth(), d.getDate(), 0, 0, 0, 0);
  const endOfDay = (d) => new Date(d.getFullYear(), d.getMonth(), d.getDate(), 23, 59, 59, 999);

  if (preset === 'today') return { start: startOfDay(now), end: endOfDay(now), label: 'Today' };
  if (preset === 'yesterday') {
    const y = new Date(now); y.setDate(y.getDate() - 1);
    return { start: startOfDay(y), end: endOfDay(y), label: 'Yesterday' };
  }
  if (preset === '7d') {
    const s = new Date(now); s.setDate(s.getDate() - 6);
    return { start: startOfDay(s), end: endOfDay(now), label: 'Last 7 days' };
  }
  if (preset === '30d') {
    const s = new Date(now); s.setDate(s.getDate() - 29);
    return { start: startOfDay(s), end: endOfDay(now), label: 'Last 30 days' };
  }
  if (preset === 'this_month') {
    return { start: new Date(now.getFullYear(), now.getMonth(), 1), end: endOfDay(now), label: 'This month' };
  }
  if (preset === 'last_month') {
    const s = new Date(now.getFullYear(), now.getMonth() - 1, 1);
    const e = new Date(now.getFullYear(), now.getMonth(), 0, 23, 59, 59, 999);
    return { start: s, end: e, label: 'Last month' };
  }
  if (preset === 'custom' && customStart && customEnd) {
    return {
      start: startOfDay(new Date(customStart + 'T00:00:00')),
      end: endOfDay(new Date(customEnd + 'T00:00:00')),
      label: `${customStart} to ${customEnd}`
    };
  }
  return { start: null, end: null, label: 'All time' };
}

// ---------- Natural Alphanumeric Sorting & Pagination (12 / page) ----------
export const DEFAULT_PAGE_SIZE = 12;

export function compareAlphaNum(a, b) {
  return String(a ?? '').localeCompare(String(b ?? ''), undefined, { numeric: true, sensitivity: 'base' });
}

export function paginate(items, page = 1, pageSize = DEFAULT_PAGE_SIZE) {
  const list = Array.isArray(items) ? items : [];
  const total = list.length;
  const totalPages = Math.max(1, Math.ceil(total / pageSize));
  const safePage = Math.min(Math.max(1, Number(page) || 1), totalPages);
  const start = (safePage - 1) * pageSize;
  const rows = list.slice(start, start + pageSize);
  return { page: safePage, totalPages, total, start, end: start + rows.length, rows };
}

function buildPageList(cur, total) {
  if (total <= 7) return Array.from({ length: total }, (_, i) => i + 1);
  const pages = [1];
  const left = Math.max(2, cur - 1);
  const right = Math.min(total - 1, cur + 1);
  if (left > 2) pages.push('…');
  for (let p = left; p <= right; p++) pages.push(p);
  if (right < total - 1) pages.push('…');
  pages.push(total);
  return pages;
}

export function renderPaginationBar(id, pg, noun = 'item(s)') {
  if (!pg || pg.total <= 0) return '';
  if (pg.totalPages <= 1) {
    return `<div class="pagination"><span>Showing ${pg.total} ${esc(noun)}</span><span class="text-xs text-muted">Page 1 of 1</span></div>`;
  }
  const nums = buildPageList(pg.page, pg.totalPages);
  return `
    <div class="pagination" role="navigation" aria-label="Table pagination">
      <span>Showing ${pg.start + 1}–${pg.end} of ${pg.total} ${esc(noun)} · Page ${pg.page} of ${pg.totalPages}</span>
      <div class="pagination-controls">
        <button type="button" class="btn btn-sm btn-secondary" id="${esc(id)}-prev" ${pg.page <= 1 ? 'disabled' : ''}>← Prev</button>
        <div class="pagination-pages">
          ${nums.map(n => n === '…'
            ? `<span class="pg-ellipsis" aria-hidden="true">…</span>`
            : `<button type="button" class="pg-num ${n === pg.page ? 'active' : ''}" data-pg-${esc(id)}="${n}" aria-label="Page ${n}" aria-current="${n === pg.page ? 'page' : 'false'}">${n}</button>`
          ).join('')}
        </div>
        <button type="button" class="btn btn-sm btn-secondary" id="${esc(id)}-next" data-total-pages="${pg.totalPages}" ${pg.page >= pg.totalPages ? 'disabled' : ''}>Next →</button>
      </div>
    </div>`;
}

export function bindPagination(root, id, getPage, setPage, rerender) {
  root.querySelector(`#${id}-prev`)?.addEventListener('click', () => {
    const cur = getPage();
    if (cur > 1) { setPage(cur - 1); rerender(); }
  });
  root.querySelector(`#${id}-next`)?.addEventListener('click', (e) => {
    const cur = getPage();
    const total = Number(e.currentTarget?.dataset?.totalPages || 0);
    if (!total || cur < total) { setPage(cur + 1); rerender(); }
  });
  root.querySelectorAll(`[data-pg-${id}]`).forEach(btn => {
    btn.addEventListener('click', () => {
      const target = Number(btn.getAttribute(`data-pg-${id}`));
      if (target && target !== getPage()) { setPage(target); rerender(); }
    });
  });
}

// ---------- Search Focus Preservation & Live Search Binding ----------
export function rerenderKeepingFocus(inputEl, fn) {
  const saved = (inputEl && document.activeElement === inputEl && inputEl.id)
    ? { id: inputEl.id, start: inputEl.selectionStart, end: inputEl.selectionEnd }
    : null;
  const restore = () => {
    if (!saved) return;
    const next = document.getElementById(saved.id);
    if (!next) return;
    next.focus();
    try {
      const len = next.value.length;
      next.setSelectionRange(Math.min(saved.start ?? len, len), Math.min(saved.end ?? len, len));
    } catch {}
  };
  const res = fn();
  if (res && typeof res.finally === 'function') return res.finally(restore);
  restore();
  return res;
}

export function bindLiveSearch(root, inputId, { btnId = null, onSearch, delay = 200, onEnter = null } = {}) {
  const inp = root.querySelector(`#${inputId}`);
  if (!inp) return;
  let timer = null;
  const cancel = () => { if (timer) { clearTimeout(timer); timer = null; } };
  const focusEnd = () => {
    const el = document.getElementById(inputId);
    if (!el) return;
    el.focus();
    try { el.setSelectionRange(el.value.length, el.value.length); } catch {}
  };

  inp.addEventListener('input', (e) => {
    const val = e.target.value;
    cancel();
    timer = setTimeout(() => {
      if (!inp.isConnected) return;
      rerenderKeepingFocus(inp, () => onSearch(val));
    }, delay);
  });

  inp.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      cancel();
      if (onEnter) onEnter(inp.value);
      else rerenderKeepingFocus(inp, () => onSearch(inp.value));
    }
  });

  if (btnId) {
    root.querySelector(`#${btnId}`)?.addEventListener('click', () => {
      cancel();
      const res = onSearch(inp.value);
      if (res && typeof res.finally === 'function') res.finally(focusEnd);
      else focusEnd();
    });
  }
}

// ---------- Shimmer Skeletons (Dashboard, Tables & Editors) ----------
const skelBar = (w = '100%', h = 14, cls = '') =>
  `<span class="skeleton ${cls}" style="width:${w};height:${h}px"></span>`;

const skelRankBars = (count = 5) => {
  const widths = ['92%', '74%', '58%', '41%', '29%', '20%'];
  return `<div class="skel-rank-list">${Array.from({ length: count }, (_, i) => `
    <div class="skel-rank-item">
      <div class="skel-row-between">${skelBar(i % 2 ? '38%' : '46%', 11)}${skelBar('22%', 11)}</div>
      ${skelBar(widths[i % widths.length], 8, 'skeleton-pill')}
    </div>`).join('')}</div>`;
};

export function renderDashboardSkeleton() {
  const barHeights = [34, 52, 41, 68, 56, 82, 62, 48, 76, 90, 64, 72];
  return `
    <div class="ox-ov-wrap" role="status" aria-busy="true" aria-label="Loading overview">
      <span class="sr-only">Loading store overview…</span>
      <div class="view-header" style="margin-bottom:0">
        <div class="skel-col" style="gap:8px;max-width:340px">
          ${skelBar('68%', 26)}
          ${skelBar('90%', 13)}
        </div>
        <div class="skel-row">${skelBar('140px', 38)}${skelBar('120px', 38)}</div>
      </div>

      <div class="ox-kpi-grid">
        ${[0, 1, 2, 3].map(() => `
          <div class="ox-kpi-card static">
            <div class="ox-kpi-top">
              <div class="ox-kpi-title">${skelBar('34px', 34)}${skelBar('92px', 13)}</div>
              ${skelBar('16px', 16)}
            </div>
            <div class="ox-kpi-bottom">${skelBar('54%', 26)}${skelBar('64px', 22, 'skeleton-pill')}</div>
          </div>`).join('')}
      </div>

      <div class="ox-ov-split">
        <div class="panel">
          <div class="panel-header">
            <div class="skel-col" style="gap:7px;max-width:220px">${skelBar('58%', 16)}${skelBar('82%', 11)}</div>
            <div class="skel-seg-group">${skelBar('54px', 26)}${skelBar('58px', 26)}</div>
          </div>
          <div class="panel-body">
            <div class="skel-chart-area" style="height:228px" aria-hidden="true">
              ${barHeights.map(pct => `<span class="skeleton skel-chart-bar" style="height:${pct}%"></span>`).join('')}
            </div>
          </div>
        </div>
        <div class="panel">
          <div class="panel-header">${skelBar('130px', 16)}${skelBar('62px', 22, 'skeleton-pill')}</div>
          <div class="ox-att-list">
            ${[0, 1, 2, 3].map(() => `
              <div class="ox-att-row" style="cursor:default">
                <div class="ox-att-left" style="flex:1">${skelBar('34px', 34)}<div class="skel-col" style="gap:6px">${skelBar('68%', 13)}${skelBar('46%', 11)}</div></div>
                ${skelBar('48px', 12)}
              </div>`).join('')}
          </div>
        </div>
      </div>

      <div class="ox-ov-split-eq">
        <div class="panel">
          <div class="panel-header">${skelBar('156px', 16)}${skelBar('76px', 22)}</div>
          <div class="panel-body skel-col" style="gap:14px">
            ${[0, 1, 2, 3].map(() => `
              <div class="skel-row" style="gap:12px">
                ${skelBar('38px', 38, 'skeleton-circle')}
                <div class="skel-col" style="gap:7px"><div class="skel-row-between">${skelBar('56%', 13)}${skelBar('22%', 13)}</div>${skelBar('84%', 6, 'skeleton-pill')}</div>
              </div>`).join('')}
          </div>
        </div>
        <div class="panel">
          <div class="panel-body skel-col" style="gap:20px">
            <div class="skel-col" style="gap:10px">${skelBar('48%', 15)}${skelBar('100%', 9, 'skeleton-pill')}${skelBar('62%', 12)}</div>
            <div class="skel-col" style="gap:10px;padding-top:16px;border-top:1px solid var(--border)">${skelBar('42%', 15)}${skelBar('100%', 9, 'skeleton-pill')}${skelBar('70%', 12)}</div>
          </div>
        </div>
      </div>
    </div>`;
}

export function renderOrdersSkeleton() {
  return `
    <div class="skel-view" role="status" aria-busy="true" aria-label="Loading orders">
      <span class="sr-only">Loading orders…</span>
      <div class="view-header" style="margin-bottom:0">
        <div class="skel-col" style="gap:8px;max-width:300px">${skelBar('66%', 26)}${skelBar('88%', 12)}</div>
        <div class="skel-row">${skelBar('112px', 38)}${skelBar('118px', 38)}${skelBar('118px', 38)}</div>
      </div>
      <div class="ox-kpi-grid">
        ${Array.from({ length: 8 }, () => `
          <div class="ox-kpi-card static">
            <div class="ox-kpi-top"><div class="ox-kpi-title">${skelBar('34px', 34)}${skelBar('84px', 13)}</div>${skelBar('16px', 16)}</div>
            <div class="ox-kpi-bottom">${skelBar('44%', 26)}${skelBar('64px', 22, 'skeleton-pill')}</div>
          </div>`).join('')}
      </div>
      <div class="panel">
        <div class="toolbar">${skelBar('260px', 34)}${skelBar('132px', 34)}${skelBar('132px', 34)}</div>
        <div class="desktop-only-table">
          <div class="skel-table-head skel-cols-6">${['60%', '72%', '56%', '54%', '50%', '34%'].map(w => skelBar(w, 10)).join('')}</div>
          ${Array.from({ length: 6 }, () => `
            <div class="skel-table-row skel-cols-6">
              ${skelBar('74%', 13)}
              <div class="skel-col" style="gap:6px">${skelBar('82%', 13)}${skelBar('52%', 10)}</div>
              ${skelBar('68%', 12)}${skelBar('72%', 22, 'skeleton-pill')}${skelBar('64%', 13)}
              <div style="display:flex;justify-content:flex-end">${skelBar('32px', 32, 'skeleton-circle')}</div>
            </div>`).join('')}
        </div>
      </div>
    </div>`;
}

export function renderTableSkeleton({ withTabs = false, rows = 8 } = {}) {
  return `
    <div class="skel-view" role="status" aria-busy="true" aria-label="Loading view">
      <span class="sr-only">Loading content…</span>
      <div class="view-header">
        <div class="skel-col" style="gap:8px;max-width:300px">${skelBar('62%', 22)}${skelBar('88%', 12)}</div>
        <div class="skel-row">${skelBar('104px', 34)}${skelBar('124px', 34)}</div>
      </div>
      ${withTabs ? `<div class="skel-tabs">${[96, 108, 86, 94].map(w => skelBar(`${w}px`, 34, 'skeleton-pill')).join('')}</div>` : ''}
      <div class="panel">
        <div class="toolbar">
          ${skelBar('260px', 34)}
          ${skelBar('132px', 34)}
          ${skelBar('132px', 34)}
        </div>
        <div class="desktop-only-table">
          <div class="skel-table-head skel-cols-6">
            ${['60%', '72%', '56%', '54%', '50%', '34%'].map(w => skelBar(w, 10)).join('')}
          </div>
          ${Array.from({ length: rows }, () => `
            <div class="skel-table-row skel-cols-6">
              ${skelBar('74%', 13)}
              <div class="skel-col" style="gap:6px">${skelBar('82%', 13)}${skelBar('52%', 10)}</div>
              ${skelBar('68%', 12)}
              ${skelBar('72%', 22, 'skeleton-pill')}
              ${skelBar('64%', 13)}
              <div style="display:flex;justify-content:flex-end">${skelBar('26px', 26)}</div>
            </div>`).join('')}
        </div>
        <div class="mobile-card-list">
          ${Array.from({ length: 5 }, () => `
            <div class="skel-mob-card">
              <div class="skel-row-between">${skelBar('36%', 13)}${skelBar('28%', 20, 'skeleton-pill')}</div>
              ${skelBar('78%', 13)}
              <div class="skel-row-between">${skelBar('46%', 11)}${skelBar('22%', 13)}</div>
            </div>`).join('')}
        </div>
        <div class="skel-foot-bar">
          ${skelBar('168px', 12)}
          <div class="skel-row">${skelBar('74px', 30)}${skelBar('58px', 30)}</div>
        </div>
      </div>
    </div>`;
}

export function renderEditorSkeleton({ withTabs = true } = {}) {
  return `
    <div class="skel-view" role="status" aria-busy="true" aria-label="Loading view">
      <span class="sr-only">Loading content…</span>
      <div class="view-header">
        <div class="skel-col" style="gap:8px;max-width:300px">${skelBar('60%', 22)}${skelBar('86%', 12)}</div>
        <div class="skel-row">${skelBar('116px', 34)}</div>
      </div>
      ${withTabs ? `<div class="skel-tabs">${[104, 92, 118, 86].map(w => skelBar(`${w}px`, 34, 'skeleton-pill')).join('')}</div>` : ''}
      <div class="skel-form-grid">
        ${[0, 1].map(() => `
          <div class="panel">
            <div class="panel-header">${skelBar('46%', 16)}</div>
            <div class="panel-body skel-col" style="gap:14px">
              ${[0, 1, 2, 3].map(() => `<div class="skel-field">${skelBar('32%', 11)}${skelBar('100%', 36)}</div>`).join('')}
            </div>
          </div>`).join('')}
      </div>
    </div>`;
}

export function renderViewSkeleton(routeId) {
  if (routeId === 'dashboard') return renderDashboardSkeleton();
  if (routeId === 'orders') return renderOrdersSkeleton();
  if (routeId === 'action-center') return renderTableSkeleton({ withTabs: true, rows: 6 });
  if (['settings', 'homepage', 'policies', 'marketing', 'bulk-io', 'reports'].includes(routeId)) {
    return renderEditorSkeleton({ withTabs: routeId !== 'settings' });
  }
  const tabbed = ['orders', 'payments', 'shipments', 'inventory', 'returns', 'reviews'].includes(routeId);
  return renderTableSkeleton({ withTabs: tabbed });
}
