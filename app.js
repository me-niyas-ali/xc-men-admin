// ============================================================================
// XC MEN Admin Console — Core App Controller, Router, Cache & UI Primitives
// ============================================================================

import {
  auth, db, COLLECTIONS, DEFAULT_STORE_SETTINGS, hasPermission,
  signInWithEmailAndPassword, fbSignOut, sendPasswordResetEmail,
  onAuthStateChanged, setPersistence, browserLocalPersistence,
  collection, doc, getDoc, getDocs, onSnapshot, query, orderBy, limit,
  toDate, friendlyFirebaseError, logActivity
} from './firebase.js';
import {
  esc, icon, money, fmtDate, renderTemplate, triggerPrintHtml, renderCode128Svg
} from './utils.js';
import { renderDashboard, renderOrders, renderPayments, renderShipments, renderReturns, renderCustomers } from './views-core.js';
import { renderProducts, renderSkus, renderColourways, renderCategories, renderBrands, renderInventory, renderSuppliers, renderPurchaseOrders, renderBulkIo } from './views-catalog.js';
import { renderCoupons, renderMarketing, renderHomepage, renderStoreSettings, renderShippingZones, renderReviews, renderNotifications, renderSupport, renderPolicies, renderReports, renderAdminUsers, renderActivityLogs } from './views-growth.js';

// ---------- Global Shared Application State ----------
export const state = {
  user: null,
  admin: null,
  store: { ...DEFAULT_STORE_SETTINGS },
  route: 'dashboard',
  unsubscribers: [],
  loaded: false,
  cache: {
    products: [],
    productPrivate: {}, // keyed by productId
    categories: [],
    brands: [],
    orders: [],
    returns: [],
    users: [],
    coupons: [],
    suppliers: [],
    purchaseOrders: [],
    reviews: [],
    notifications: [],
    supportTickets: [],
    shippingZones: [],
    inventoryLogs: [],
    adminUsers: [],
    activityLogs: [],
    homepage: null,
    policies: null,
    marketing: null
  }
};

// ---------- Navigation Configuration ----------
export const NAV_GROUPS = [
  {
    label: 'Overview',
    items: [
      { id: 'dashboard', label: 'Dashboard', icon: 'dashboard', perm: 'dashboard', subtitle: 'Business KPIs, trends & storefront telemetry' }
    ]
  },
  {
    label: 'Catalog',
    items: [
      { id: 'products', label: 'Products', icon: 'box', perm: 'catalog', subtitle: 'Manage products, pricing, SEO & media' },
      { id: 'colourways', label: 'Colourways', icon: 'palette', perm: 'catalog', subtitle: 'Link separate product docs by style code' },
      { id: 'skus', label: 'SKUs & Barcodes', icon: 'barcode', perm: 'catalog', subtitle: 'Size-level SKUs, Code 128 labels & scanner' },
      { id: 'categories', label: 'Categories', icon: 'layers', perm: 'catalog', subtitle: 'Storefront navigation & category rules' },
      { id: 'brands', label: 'Brands', icon: 'tag', perm: 'catalog', subtitle: 'Manage menswear brands & logos' },
      { id: 'inventory', label: 'Inventory & Logs', icon: 'warehouse', perm: 'inventory', subtitle: 'Size-wise stock, alerts & movement audit' },
      { id: 'suppliers', label: 'Suppliers', icon: 'building', perm: 'inventory', subtitle: 'Vendor directory & purchase history' },
      { id: 'purchase-orders', label: 'Purchase Orders', icon: 'clipboard', perm: 'inventory', subtitle: 'Incoming stock & goods receiving' },
      { id: 'bulk-io', label: 'Bulk Import / Export', icon: 'upload', perm: 'catalog', subtitle: 'Validated CSV import & dataset exports' }
    ]
  },
  {
    label: 'Operations',
    items: [
      { id: 'orders', label: 'Orders', icon: 'bag', perm: 'orders', subtitle: 'Fulfillment, cancellations & order edits' },
      { id: 'payments', label: 'Payments & UPI', icon: 'card', perm: 'payments', subtitle: 'Manual UPI verification & refund tracking', badgeKey: 'pendingUpi' },
      { id: 'shipments', label: 'Shipments', icon: 'truck', perm: 'shipping', subtitle: 'Couriers, tracking URLs & delivery attempts' },
      { id: 'returns', label: 'Returns & Exchanges', icon: 'repeat', perm: 'returns', subtitle: 'Approvals, inspection & safe restocking', badgeKey: 'pendingReturns' },
      { id: 'customers', label: 'Customers', icon: 'users', perm: 'customers', subtitle: 'Profiles, LTV, orders & support history' }
    ]
  },
  {
    label: 'Growth',
    items: [
      { id: 'coupons', label: 'Coupons', icon: 'percent', perm: 'marketing', subtitle: 'Uppercase codes with exact-doc lookup' },
      { id: 'marketing', label: 'Marketing & Promos', icon: 'sparkles', perm: 'marketing', subtitle: 'Flash sales, bundles, collections & loyalty' },
      { id: 'reviews', label: 'Reviews', icon: 'star', perm: 'reviews', subtitle: 'Moderate customer product reviews', badgeKey: 'pendingReviews' },
      { id: 'reports', label: 'Reports & Analytics', icon: 'chart', perm: 'reports', subtitle: 'Sales, product, inventory, payment & coupon reports' }
    ]
  },
  {
    label: 'Storefront & Support',
    items: [
      { id: 'homepage', label: 'Homepage Editor', icon: 'layout', perm: 'homepage', subtitle: 'Announcements, hero, banners & sections' },
      { id: 'policies', label: 'Policies & Content', icon: 'file', perm: 'policies', subtitle: 'Shipping, return, refund, privacy & terms' },
      { id: 'shipping-zones', label: 'Shipping Zones', icon: 'mapPin', perm: 'shipping', subtitle: 'PIN code rules, fees & delivery checks' },
      { id: 'notifications', label: 'Notifications', icon: 'bell', perm: 'notifications', subtitle: 'Alert queues, subscriptions & preferences' },
      { id: 'support', label: 'Support Tickets', icon: 'message', perm: 'support', subtitle: 'Customer enquiries & quick replies', badgeKey: 'openTickets' }
    ]
  },
  {
    label: 'System',
    items: [
      { id: 'settings', label: 'Store Settings', icon: 'settings', perm: 'settings', subtitle: 'Branding, currency, payments, tax & ops' },
      { id: 'admin-users', label: 'Admin Users & Roles', icon: 'shield', perm: 'manage_admins', subtitle: 'Owner-only RBAC & permission management' },
      { id: 'activity-logs', label: 'Activity Logs', icon: 'history', perm: 'audit_logs', subtitle: 'Immutable admin audit trail' }
    ]
  }
];

const FLAT_NAV = NAV_GROUPS.flatMap(g => g.items);

const ROUTE_RENDERERS = {
  dashboard: renderDashboard,
  products: renderProducts,
  colourways: renderColourways,
  skus: renderSkus,
  categories: renderCategories,
  brands: renderBrands,
  inventory: renderInventory,
  suppliers: renderSuppliers,
  'purchase-orders': renderPurchaseOrders,
  'bulk-io': renderBulkIo,
  orders: renderOrders,
  payments: renderPayments,
  shipments: renderShipments,
  returns: renderReturns,
  customers: renderCustomers,
  coupons: renderCoupons,
  marketing: renderMarketing,
  homepage: renderHomepage,
  policies: renderPolicies,
  'shipping-zones': renderShippingZones,
  reviews: renderReviews,
  notifications: renderNotifications,
  support: renderSupport,
  reports: renderReports,
  settings: renderStoreSettings,
  'admin-users': renderAdminUsers,
  'activity-logs': renderActivityLogs
};

// ---------- Helpers ----------
export function storeName() {
  return (state.store?.storeName || '').trim() || 'XC MEN';
}
export function currency() {
  return (state.store?.currencySymbol || '').trim() || '₹';
}
export function fmtMoney(val) {
  return money(val, currency());
}

export function applyDynamicBranding() {
  const name = storeName();
  const words = name.replace(/[^A-Za-z0-9\s.]/g, ' ').split(/[\s.]+/).filter(Boolean);
  const monogram = words.length >= 2 ? (words[0][0] + words[1][0]).toUpperCase() : name.slice(0, 2).toUpperCase();
  document.querySelectorAll('[data-brand-name]').forEach(el => { el.textContent = name; });
  document.querySelectorAll('[data-brand-monogram]').forEach(el => { el.textContent = monogram || 'XC'; });
  const navItem = FLAT_NAV.find(n => n.id === state.route);
  document.title = `${navItem ? navItem.label + ' · ' : ''}${name} — Admin Console`;
}

export function setSyncStatus(mode = 'live', label = 'Live') {
  const pill = document.getElementById('sync-status');
  if (!pill) return;
  pill.className = `sync-pill ${mode === 'live' ? '' : mode}`;
  pill.querySelector('.sync-text').textContent = label;
}

// ---------- UI Primitives: Toast, Modal, Confirm, Drawer ----------
export function toast(message, type = 'info', duration = 3600) {
  const container = document.getElementById('toast-container');
  if (!container) return;
  const el = document.createElement('div');
  el.className = `toast ${type}`;
  el.innerHTML = `<span>${esc(message)}</span><button type="button" style="border:0;background:none;color:inherit;cursor:pointer;font-size:16px;padding:0 2px" aria-label="Dismiss">×</button>`;
  const close = () => el.remove();
  el.querySelector('button').onclick = close;
  container.appendChild(el);
  if (duration > 0) setTimeout(close, duration);
}

let modalCleanup = null;
export function openModal({ title, subtitle = '', body = '', footer = '', size = '', onMount = null, onClose = null }) {
  const overlay = document.getElementById('modal-overlay');
  const dialog = document.getElementById('modal-dialog');
  dialog.className = `modal-dialog ${size}`.trim();
  document.getElementById('modal-title').textContent = title || '';
  const sub = document.getElementById('modal-subtitle');
  sub.textContent = subtitle;
  sub.classList.toggle('hidden', !subtitle);
  const bodyEl = document.getElementById('modal-body');
  const footerEl = document.getElementById('modal-footer');
  bodyEl.innerHTML = body;
  footerEl.innerHTML = footer;
  footerEl.classList.toggle('hidden', !footer);
  overlay.classList.remove('hidden');
  modalCleanup = onClose;
  if (typeof onMount === 'function') onMount(bodyEl, footerEl);
}

export function closeModal() {
  document.getElementById('modal-overlay').classList.add('hidden');
  if (typeof modalCleanup === 'function') {
    const fn = modalCleanup; modalCleanup = null; fn();
  }
}

export function confirmDialog({ title = 'Confirm action', message, confirmText = 'Confirm', danger = false }) {
  return new Promise((resolve) => {
    let settled = false;
    const finish = (val) => { if (!settled) { settled = true; closeModal(); resolve(val); } };
    openModal({
      title,
      body: `<p style="margin:0;line-height:1.6">${message}</p>`,
      footer: `
        <button type="button" class="btn btn-secondary" id="cf-cancel">Cancel</button>
        <button type="button" class="btn ${danger ? 'btn-danger' : 'btn-primary'}" id="cf-ok">${esc(confirmText)}</button>
      `,
      onMount: (_, footer) => {
        footer.querySelector('#cf-cancel').onclick = () => finish(false);
        footer.querySelector('#cf-ok').onclick = () => finish(true);
      },
      onClose: () => { if (!settled) { settled = true; resolve(false); } }
    });
  });
}

let drawerCleanup = null;
export function openDrawer({ title, subtitle = '', body = '', footer = '', size = '', onMount = null, onClose = null }) {
  const overlay = document.getElementById('drawer-overlay');
  const panel = document.getElementById('drawer-panel');
  panel.className = `drawer-panel ${size}`.trim();
  document.getElementById('drawer-title').textContent = title || '';
  const sub = document.getElementById('drawer-subtitle');
  sub.textContent = subtitle;
  sub.classList.toggle('hidden', !subtitle);
  const bodyEl = document.getElementById('drawer-body');
  const footerEl = document.getElementById('drawer-footer');
  bodyEl.innerHTML = body;
  footerEl.innerHTML = footer;
  footerEl.classList.toggle('hidden', !footer);
  overlay.classList.remove('hidden');
  drawerCleanup = onClose;
  if (typeof onMount === 'function') onMount(bodyEl, footerEl);
}

export function closeDrawer() {
  document.getElementById('drawer-overlay').classList.add('hidden');
  if (typeof drawerCleanup === 'function') {
    const fn = drawerCleanup; drawerCleanup = null; fn();
  }
}

// ---------- Data Loading & Cache ----------
async function safeGetDocs(colName, opts = []) {
  try {
    const ref = collection(db, colName);
    const q = opts.length ? query(ref, ...opts) : ref;
    const snap = await getDocs(q);
    return snap.docs.map(d => ({ id: d.id, ...d.data() }));
  } catch (err) {
    console.warn(`Failed loading ${colName}:`, err?.message || err);
    return [];
  }
}

export async function refreshCollections(names = null) {
  setSyncStatus('syncing', 'Syncing');
  const all = names || [
    'products', 'productPrivate', 'categories', 'brands', 'orders', 'returns',
    'users', 'coupons', 'suppliers', 'purchaseOrders', 'reviews',
    'notifications', 'supportTickets', 'shippingZones', 'inventoryLogs',
    'adminUsers', 'activityLogs'
  ];

  const tasks = [];
  const load = (key, fn) => { if (all.includes(key)) tasks.push(fn()); };

  load('products', async () => { state.cache.products = await safeGetDocs(COLLECTIONS.products); });
  load('productPrivate', async () => {
    const list = await safeGetDocs(COLLECTIONS.productPrivate);
    const map = {};
    list.forEach(d => { map[d.id] = d; });
    state.cache.productPrivate = map;
  });
  load('categories', async () => {
    const list = await safeGetDocs(COLLECTIONS.categories);
    state.cache.categories = list.sort((a, b) => (a.sortOrder ?? 999) - (b.sortOrder ?? 999) || String(a.name).localeCompare(String(b.name)));
  });
  load('brands', async () => {
    const list = await safeGetDocs(COLLECTIONS.brands);
    state.cache.brands = list.sort((a, b) => (a.sortOrder ?? 999) - (b.sortOrder ?? 999) || String(a.name).localeCompare(String(b.name)));
  });
  load('orders', async () => {
    const list = await safeGetDocs(COLLECTIONS.orders);
    state.cache.orders = list.sort((a, b) => (toDate(b.createdAt || b.createdAtMs)?.getTime() || 0) - (toDate(a.createdAt || a.createdAtMs)?.getTime() || 0));
  });
  load('returns', async () => {
    const list = await safeGetDocs(COLLECTIONS.returns);
    state.cache.returns = list.sort((a, b) => (toDate(b.createdAt || b.createdAtMs)?.getTime() || 0) - (toDate(a.createdAt || a.createdAtMs)?.getTime() || 0));
  });
  load('users', async () => { state.cache.users = await safeGetDocs(COLLECTIONS.users); });
  load('coupons', async () => { state.cache.coupons = await safeGetDocs(COLLECTIONS.coupons); });
  load('suppliers', async () => { state.cache.suppliers = await safeGetDocs(COLLECTIONS.suppliers); });
  load('purchaseOrders', async () => {
    const list = await safeGetDocs(COLLECTIONS.purchaseOrders);
    state.cache.purchaseOrders = list.sort((a, b) => (toDate(b.createdAt || b.createdAtMs)?.getTime() || 0) - (toDate(a.createdAt || a.createdAtMs)?.getTime() || 0));
  });
  load('reviews', async () => {
    const list = await safeGetDocs(COLLECTIONS.reviews);
    state.cache.reviews = list.sort((a, b) => (toDate(b.createdAt || b.createdAtMs)?.getTime() || 0) - (toDate(a.createdAt || a.createdAtMs)?.getTime() || 0));
  });
  load('notifications', async () => {
    const list = await safeGetDocs(COLLECTIONS.notifications, [limit(200)]);
    state.cache.notifications = list.sort((a, b) => (toDate(b.createdAt || b.createdAtMs)?.getTime() || 0) - (toDate(a.createdAt || a.createdAtMs)?.getTime() || 0));
  });
  load('supportTickets', async () => {
    const list = await safeGetDocs(COLLECTIONS.supportTickets);
    state.cache.supportTickets = list.sort((a, b) => (toDate(b.createdAt || b.createdAtMs)?.getTime() || 0) - (toDate(a.createdAt || a.createdAtMs)?.getTime() || 0));
  });
  load('shippingZones', async () => { state.cache.shippingZones = await safeGetDocs(COLLECTIONS.shippingZones); });
  load('inventoryLogs', async () => {
    const list = await safeGetDocs(COLLECTIONS.inventoryLogs, [orderBy('createdAtMs', 'desc'), limit(250)]);
    state.cache.inventoryLogs = list;
  });
  load('adminUsers', async () => {
    if (hasPermission(state.admin, 'manage_admins')) {
      state.cache.adminUsers = await safeGetDocs(COLLECTIONS.adminUsers);
    }
  });
  load('activityLogs', async () => {
    if (hasPermission(state.admin, 'audit_logs')) {
      state.cache.activityLogs = await safeGetDocs(COLLECTIONS.activityLogs, [orderBy('createdAtMs', 'desc'), limit(250)]);
    }
  });

  await Promise.all(tasks);
  state.loaded = true;
  renderSidebar();
  setSyncStatus('live', 'Live');
}

export function getCostPrice(productId) {
  const priv = state.cache.productPrivate[productId];
  if (priv && priv.costPrice !== undefined) return Number(priv.costPrice || 0);
  const p = state.cache.products.find(x => x.id === productId);
  return Number(p?.costPrice || 0);
}

// Compute live attention badge counts
function computeNavBadges() {
  return {
    pendingUpi: state.cache.orders.filter(o =>
      String(o.paymentMethod || '').toUpperCase() === 'UPI' &&
      !o.paymentVerified &&
      String(o.paymentStatus || '').toLowerCase() !== 'rejected' &&
      String(o.status || '').toLowerCase() !== 'cancelled'
    ).length,
    pendingReturns: state.cache.returns.filter(r => ['Requested', 'Return In Transit', 'Received', 'Inspection'].includes(r.status)).length,
    pendingReviews: state.cache.reviews.filter(r => String(r.status || 'pending').toLowerCase() === 'pending').length,
    openTickets: state.cache.supportTickets.filter(t => ['Open', 'In Progress'].includes(t.status)).length
  };
}

// ---------- Live Listeners (with cleanup) ----------
function cleanupListeners() {
  state.unsubscribers.forEach(unsub => { try { unsub(); } catch {} });
  state.unsubscribers = [];
}

function attachLiveListeners() {
  cleanupListeners();

  // Dynamic store settings (`settings/store`) — live branding everywhere
  state.unsubscribers.push(onSnapshot(
    doc(db, COLLECTIONS.settings, 'store'),
    (snap) => {
      state.store = snap.exists()
        ? { ...DEFAULT_STORE_SETTINGS, ...snap.data() }
        : { ...DEFAULT_STORE_SETTINGS };
      applyDynamicBranding();
    },
    (err) => console.warn('Store settings listener error:', err)
  ));

  // Real-time orders updates
  if (hasPermission(state.admin, 'orders') || hasPermission(state.admin, 'payments') || hasPermission(state.admin, 'dashboard')) {
    state.unsubscribers.push(onSnapshot(
      query(collection(db, COLLECTIONS.orders), limit(250)),
      (snap) => {
        state.cache.orders = snap.docs
          .map(d => ({ id: d.id, ...d.data() }))
          .sort((a, b) => (toDate(b.createdAt || b.createdAtMs)?.getTime() || 0) - (toDate(a.createdAt || a.createdAtMs)?.getTime() || 0));
        renderSidebar();
      },
      () => {}
    ));
  }

  // Real-time returns badge updates
  if (hasPermission(state.admin, 'returns') || hasPermission(state.admin, 'dashboard')) {
    state.unsubscribers.push(onSnapshot(
      query(collection(db, COLLECTIONS.returns), limit(150)),
      (snap) => {
        state.cache.returns = snap.docs
          .map(d => ({ id: d.id, ...d.data() }))
          .sort((a, b) => (toDate(b.createdAt || b.createdAtMs)?.getTime() || 0) - (toDate(a.createdAt || a.createdAtMs)?.getTime() || 0));
        renderSidebar();
      },
      () => {}
    ));
  }
}

// ---------- Sidebar & Router ----------
export function renderSidebar() {
  const nav = document.getElementById('sidebar-nav');
  if (!nav) return;
  const badges = computeNavBadges();
  nav.innerHTML = NAV_GROUPS.map(group => {
    const visible = group.items.filter(item => hasPermission(state.admin, item.perm));
    if (!visible.length) return '';
    return `
      <div class="nav-group">
        <div class="nav-group-label">${esc(group.label)}</div>
        ${visible.map(item => {
          const count = item.badgeKey ? badges[item.badgeKey] : 0;
          const active = state.route === item.id;
          return `
            <button type="button" class="nav-item ${active ? 'active' : ''}" data-nav="${esc(item.id)}">
              ${icon(item.icon, 16)}
              <span class="nav-text">${esc(item.label)}</span>
              ${count > 0 ? `<span class="nav-badge ${item.badgeKey === 'pendingUpi' ? 'danger' : ''}">${count}</span>` : ''}
            </button>`;
        }).join('')}
      </div>`;
  }).join('');

  nav.querySelectorAll('[data-nav]').forEach(btn => {
    btn.onclick = () => {
      navigate(btn.dataset.nav);
      closeMobileSidebar();
    };
  });
}

function closeMobileSidebar() {
  document.getElementById('sidebar').classList.remove('open');
  document.getElementById('sidebar-backdrop').classList.add('hidden');
}

export async function navigate(routeId, params = {}) {
  const item = FLAT_NAV.find(n => n.id === routeId) || FLAT_NAV[0];
  if (!hasPermission(state.admin, item.perm)) {
    toast('You do not have permission to access this module.', 'error');
    return;
  }
  state.route = item.id;
  if (location.hash !== `#${item.id}`) history.replaceState(null, '', `#${item.id}`);
  document.getElementById('page-title').textContent = item.label;
  document.getElementById('page-subtitle').textContent = item.subtitle;
  applyDynamicBranding();
  renderSidebar();

  const root = document.getElementById('view-root');
  root.innerHTML = `<div class="panel"><div class="panel-body"><div class="skeleton" style="width:40%;height:20px;margin-bottom:12px"></div><div class="skeleton" style="width:100%;height:120px"></div></div></div>`;

  try {
    const renderer = ROUTE_RENDERERS[item.id] || renderDashboard;
    await renderer(root, { app: appCtx, params });
  } catch (err) {
    console.error(`Error rendering ${item.id}:`, err);
    root.innerHTML = `<div class="alert alert-danger"><strong>Failed to load ${esc(item.label)}:</strong> ${esc(friendlyFirebaseError(err))}</div>`;
  }
}

// ---------- Printable Document Engine (Dynamic Store Branding & Currency) ----------
export function printDocument(type, data) {
  const s = state.store || DEFAULT_STORE_SETTINGS;
  const brand = storeName();
  const sym = currency();
  const headerHtml = `
    <div class="print-head">
      <div>
        <div class="print-brand">${esc(brand)}</div>
        ${s.address ? `<div style="margin-top:4px;max-width:280px">${esc(s.address)}</div>` : ''}
        <div style="margin-top:4px;color:#555">${[s.supportPhone, s.supportEmail].filter(Boolean).map(esc).join(' · ')}</div>
        ${s.gstNumber ? `<div style="margin-top:2px;font-weight:600">GSTIN: ${esc(s.gstNumber)}</div>` : ''}
      </div>
      <div style="text-align:right">
        <div style="font-size:15px;font-weight:800;text-transform:uppercase">${esc(type)}</div>
        <div style="margin-top:4px">Ref: <strong>${esc(data.orderNumber || data.poNumber || data.id || '')}</strong></div>
        <div>Date: ${esc(fmtDate(data.createdAt || data.orderDate || new Date(), true))}</div>
      </div>
    </div>`;

  if (type === 'Order Invoice' || type === 'Customer Receipt') {
    const items = data.items || [];
    const addr = data.shippingAddress || {};
    const html = `<div class="print-doc ${type === 'Customer Receipt' ? 'receipt' : ''}">
      ${headerHtml}
      <div style="display:flex;justify-content:space-between;gap:16px;margin-bottom:14px;flex-wrap:wrap">
        <div>
          <strong>Billed / Shipped To:</strong><br/>
          ${esc(data.customerName || addr.name || 'Customer')}<br/>
          ${[addr.line1, addr.line2, addr.city, addr.state, addr.pincode].filter(Boolean).map(esc).join(', ')}<br/>
          ${data.customerPhone || addr.phone ? `Phone: ${esc(data.customerPhone || addr.phone)}` : ''}
        </div>
        <div style="text-align:${type === 'Customer Receipt' ? 'left' : 'right'}">
          <strong>Payment:</strong> ${esc(data.paymentMethod || 'COD')}<br/>
          Status: ${esc(data.paymentStatus || 'Pending')}<br/>
          ${data.utr ? `UTR: ${esc(data.utr)}<br/>` : ''}
          Order Status: ${esc(data.status || 'Pending')}
        </div>
      </div>
      <table class="print-table">
        <thead><tr><th>Item</th><th>Size / Colour</th><th class="num">Qty</th><th class="num">Rate</th><th class="num">Amount</th></tr></thead>
        <tbody>
          ${items.map(it => {
            const activeQty = Math.max(0, Number(it.quantity || 0) - Number(it.cancelledQty || 0));
            return `<tr>
              <td>${esc(it.title || it.productTitle || 'Product')}${it.cancelledQty ? ` <em>(${it.cancelledQty} cancelled)</em>` : ''}</td>
              <td>${esc(it.size || '—')} / ${esc(it.colour || '—')}</td>
              <td class="num">${activeQty}</td>
              <td class="num">${esc(money(it.unitPrice ?? it.price ?? 0, sym))}</td>
              <td class="num">${esc(money(activeQty * Number(it.unitPrice ?? it.price ?? 0), sym))}</td>
            </tr>`;
          }).join('')}
        </tbody>
      </table>
      <div class="print-totals">
        <div><span>Subtotal</span><span>${esc(money(data.subtotal || 0, sym))}</span></div>
        ${Number(data.discount || 0) > 0 ? `<div><span>Coupon Discount ${data.couponCode ? `(${esc(data.couponCode)})` : ''}</span><span>-${esc(money(data.discount, sym))}</span></div>` : ''}
        <div><span>Shipping</span><span>${esc(money(data.shippingFee || 0, sym))}</span></div>
        ${Number(data.taxAmount || 0) > 0 ? `<div><span>Tax (${s.taxRate || 0}% ${s.taxInclusive ? 'incl.' : 'excl.'})</span><span>${esc(money(data.taxAmount, sym))}</span></div>` : ''}
        <div class="grand"><span>Total</span><span>${esc(money(data.total || 0, sym))}</span></div>
        ${Number(data.refundedAmount || 0) > 0 ? `<div style="color:#b42318"><span>Refunded</span><span>-${esc(money(data.refundedAmount, sym))}</span></div>` : ''}
      </div>
      <div style="margin-top:24px;padding-top:10px;border-top:1px solid #ddd;text-align:center;color:#555;font-size:11.5px">
        ${esc(s.invoiceFooter || `Thank you for shopping with ${brand}.`)}
      </div>
    </div>`;
    triggerPrintHtml(html);
    return;
  }

  if (type === 'Packing Slip') {
    const items = data.items || [];
    const addr = data.shippingAddress || {};
    const html = `<div class="print-doc">
      ${headerHtml}
      <div style="margin-bottom:14px">
        <strong>Ship To:</strong> ${esc(data.customerName || addr.name || '')} — ${esc(data.customerPhone || addr.phone || '')}<br/>
        ${[addr.line1, addr.line2, addr.city, addr.state, addr.pincode].filter(Boolean).map(esc).join(', ')}
      </div>
      <table class="print-table">
        <thead><tr><th>Check</th><th>SKU</th><th>Product</th><th>Colour</th><th>Size</th><th class="num">Qty</th></tr></thead>
        <tbody>
          ${items.filter(it => Number(it.quantity || 0) - Number(it.cancelledQty || 0) > 0).map(it => `
            <tr>
              <td style="width:32px">☐</td>
              <td style="font-family:monospace">${esc(it.sku || '—')}</td>
              <td>${esc(it.title || it.productTitle || '')}</td>
              <td>${esc(it.colour || '—')}</td>
              <td><strong>${esc(it.size || '—')}</strong></td>
              <td class="num"><strong>${Number(it.quantity || 0) - Number(it.cancelledQty || 0)}</strong></td>
            </tr>`).join('')}
        </tbody>
      </table>
      ${data.shipment?.courier ? `<div style="margin-top:12px"><strong>Courier:</strong> ${esc(data.shipment.courier)} | <strong>AWB:</strong> ${esc(data.shipment.trackingNumber || '—')}</div>` : ''}
      <div style="margin-top:20px;text-align:center">${renderCode128Svg(data.orderNumber || data.id, 38)}</div>
    </div>`;
    triggerPrintHtml(html);
    return;
  }

  if (type === 'Shipping Label') {
    const addr = data.shippingAddress || {};
    const html = `<div class="print-doc" style="max-width:440px;border:2px solid #141619">
      <div style="display:flex;justify-content:space-between;border-bottom:2px solid #141619;padding-bottom:10px;margin-bottom:12px">
        <strong style="font-size:18px;letter-spacing:0.1em">${esc(brand)}</strong>
        <strong style="font-size:14px">${esc(data.paymentMethod || 'COD') === 'COD' ? `COD: ${money(data.total || 0, sym)}` : 'PREPAID'}</strong>
      </div>
      <div style="font-size:14px;margin-bottom:14px">
        <div style="font-size:10px;text-transform:uppercase;color:#666">Deliver To</div>
        <strong>${esc(data.customerName || addr.name || '')}</strong><br/>
        ${esc(addr.line1 || '')}${addr.line2 ? `<br/>${esc(addr.line2)}` : ''}<br/>
        ${esc(addr.city || '')}, ${esc(addr.state || '')} — <strong>${esc(addr.pincode || '')}</strong><br/>
        Phone: ${esc(data.customerPhone || addr.phone || '')}
      </div>
      <div style="text-align:center;padding:10px 0;border-top:1px dashed #999;border-bottom:1px dashed #999">
        ${renderCode128Svg(data.shipment?.trackingNumber || data.orderNumber || data.id, 50)}
      </div>
      <div style="margin-top:10px;font-size:11px;display:flex;justify-content:space-between">
        <span>Order: ${esc(data.orderNumber || data.id)}</span>
        <span>${esc(data.shipment?.courier || 'Standard Shipping')}</span>
      </div>
      ${s.address ? `<div style="margin-top:8px;font-size:10.5px;color:#555">Return: ${esc(s.address)}</div>` : ''}
    </div>`;
    triggerPrintHtml(html);
    return;
  }

  if (type === 'Purchase Order') {
    const items = data.items || [];
    const html = `<div class="print-doc">
      ${headerHtml}
      <div style="margin-bottom:14px">
        <strong>Supplier:</strong> ${esc(data.supplierName || '')}<br/>
        Status: <strong>${esc(data.status || 'Draft')}</strong> · Expected Delivery: ${esc(fmtDate(data.expectedDeliveryDate))}
      </div>
      <table class="print-table">
        <thead><tr><th>Product</th><th>Colour / Size</th><th class="num">Ordered</th><th class="num">Received</th><th class="num">Unit Cost</th><th class="num">Total</th></tr></thead>
        <tbody>
          ${items.map(it => `<tr>
            <td>${esc(it.productTitle || '')}</td>
            <td>${esc(it.colour || '—')} / ${esc(it.size || '—')}</td>
            <td class="num">${it.orderedQty || 0}</td>
            <td class="num">${it.receivedQty || 0}</td>
            <td class="num">${esc(money(it.unitCost || 0, sym))}</td>
            <td class="num">${esc(money((it.orderedQty || 0) * Number(it.unitCost || 0), sym))}</td>
          </tr>`).join('')}
        </tbody>
      </table>
      <div class="print-totals">
        <div class="grand"><span>PO Total</span><span>${esc(money(data.totalCost || 0, sym))}</span></div>
      </div>
      ${data.notes ? `<div style="margin-top:14px"><strong>Notes:</strong> ${esc(data.notes)}</div>` : ''}
    </div>`;
    triggerPrintHtml(html);
  }
}

// ---------- Command Palette ----------
function openCommandPalette() {
  const modal = document.getElementById('command-modal');
  const input = document.getElementById('command-input');
  modal.classList.remove('hidden');
  input.value = '';
  renderCommandResults('');
  setTimeout(() => input.focus(), 20);
}

function closeCommandPalette() {
  document.getElementById('command-modal').classList.add('hidden');
}

function renderCommandResults(q) {
  const box = document.getElementById('command-results');
  const term = q.trim().toLowerCase();
  const items = [];

  FLAT_NAV.filter(n => hasPermission(state.admin, n.perm)).forEach(n => {
    if (!term || n.label.toLowerCase().includes(term) || n.subtitle.toLowerCase().includes(term)) {
      items.push({ label: n.label, meta: 'Module', action: () => navigate(n.id) });
    }
  });

  if (term) {
    state.cache.products.filter(p =>
      (p.title || '').toLowerCase().includes(term) ||
      (p.styleCode || '').toLowerCase().includes(term) ||
      Object.values(p.sizeSkus || {}).some(s => String(s).toLowerCase().includes(term))
    ).slice(0, 6).forEach(p => {
      items.push({ label: `${p.title} (${p.colour || 'Standard'})`, meta: `Product · ${p.styleCode || ''}`, action: () => navigate('products', { search: p.styleCode || p.title }) });
    });

    state.cache.orders.filter(o =>
      (o.id || '').toLowerCase().includes(term) ||
      (o.orderNumber || '').toLowerCase().includes(term) ||
      (o.customerName || '').toLowerCase().includes(term)
    ).slice(0, 5).forEach(o => {
      items.push({ label: `Order ${o.orderNumber || o.id} — ${o.customerName || ''}`, meta: `${fmtMoney(o.total)} · ${o.status}`, action: () => navigate('orders', { search: o.orderNumber || o.id }) });
    });
  }

  box.innerHTML = items.length
    ? items.slice(0, 14).map((it, idx) => `<button type="button" class="command-item" data-cmd="${idx}"><span>${esc(it.label)}</span><small>${esc(it.meta)}</small></button>`).join('')
    : `<div class="empty-state" style="padding:24px"><p>No matching modules, products, or orders.</p></div>`;

  box.querySelectorAll('[data-cmd]').forEach(btn => {
    btn.onclick = () => {
      closeCommandPalette();
      items[Number(btn.dataset.cmd)].action();
    };
  });
}

// ---------- WhatsApp Link using Dynamic Store Name ----------
export function buildWhatsAppUrl(phone, templateKey, vars = {}) {
  const tpl = state.store?.whatsappTemplates?.[templateKey] ||
    'Hi {{customerName}}, reaching out from {{storeName}}.';
  const msg = renderTemplate(tpl, { storeName: storeName(), ...vars });
  const digits = String(phone || '').replace(/\D/g, '');
  if (!digits) return '';
  const full = digits.length === 10 ? `91${digits}` : digits;
  return `https://wa.me/${full}?text=${encodeURIComponent(msg)}`;
}

// Shared context passed to every view renderer
export const appCtx = {
  state,
  storeName,
  currency,
  fmtMoney,
  getCostPrice,
  hasPermission: (perm) => hasPermission(state.admin, perm),
  refresh: refreshCollections,
  navigate,
  toast,
  openModal,
  closeModal,
  confirmDialog,
  openDrawer,
  closeDrawer,
  printDocument,
  buildWhatsAppUrl,
  log: (action, targetType, targetId, summary, prev = null, next = null) =>
    logActivity(state.admin, action, targetType, targetId, summary, prev, next)
};

// ---------- Auth Verification & Shell Transitions ----------
function showScreen(id) {
  ['boot-screen', 'auth-screen', 'unauthorized-screen', 'app-shell'].forEach(s => {
    document.getElementById(s).classList.toggle('hidden', s !== id);
  });
}

async function verifyAdminAndBoot(user) {
  state.user = user;
  if (!user) {
    cleanupListeners();
    state.admin = null;
    state.loaded = false;
    showScreen('auth-screen');
    return;
  }

  try {
    // Read locked admin_users/{uid} record (plus check custom claims if present)
    const tokenResult = await user.getIdTokenResult(false);
    const claims = tokenResult?.claims || {};
    let adminData = null;

    try {
      const snap = await getDoc(doc(db, COLLECTIONS.adminUsers, user.uid));
      if (snap.exists()) adminData = snap.data();
    } catch (e) {
      console.warn('Could not read admin_users doc:', e?.code || e?.message);
    }

    const activeByClaim = claims.admin === true || claims.role === 'owner';
    const activeByDoc = adminData && adminData.active === true;

    if (!activeByClaim && !activeByDoc) {
      state.admin = null;
      document.getElementById('unauth-email').textContent = user.email || '—';
      document.getElementById('unauth-uid').textContent = user.uid;
      document.getElementById('unauth-reason').innerHTML = adminData && adminData.active === false
        ? 'Your administrator account is currently <strong>deactivated</strong>. Contact the Store Owner to restore access.'
        : 'Your Firebase account is authenticated, but it does not have an active administrator record in <code>admin_users</code>.';
      showScreen('unauthorized-screen');
      return;
    }

    state.admin = {
      uid: user.uid,
      email: user.email || adminData?.email || '',
      displayName: adminData?.displayName || user.displayName || (user.email || 'Admin').split('@')[0],
      role: claims.role === 'owner' ? 'owner' : (adminData?.role || (activeByClaim ? 'owner' : 'support')),
      permissions: Array.isArray(adminData?.permissions) ? adminData.permissions : (claims.role === 'owner' ? ['*'] : undefined),
      active: true
    };

    // Update sidebar profile card
    document.getElementById('admin-display-name').textContent = state.admin.displayName;
    document.getElementById('admin-role-label').textContent = state.admin.role;
    document.getElementById('admin-avatar').textContent = (state.admin.displayName || 'A').charAt(0).toUpperCase();

    showScreen('app-shell');
    attachLiveListeners();
    await refreshCollections();

    const hashRoute = location.hash.replace('#', '');
    const startRoute = FLAT_NAV.some(n => n.id === hashRoute && hasPermission(state.admin, n.perm))
      ? hashRoute
      : (FLAT_NAV.find(n => hasPermission(state.admin, n.perm))?.id || 'dashboard');
    await navigate(startRoute);
  } catch (err) {
    console.error('Auth verification failed:', err);
    toast(friendlyFirebaseError(err), 'error');
    showScreen('auth-screen');
  }
}

// ---------- Wire Static DOM Controls & Keyboard Shortcuts ----------
function bindGlobalEvents() {
  // Static icons
  document.getElementById('mobile-menu-btn').innerHTML = icon('menu', 18);
  document.getElementById('signout-btn').innerHTML = icon('logout', 16);
  document.getElementById('topbar-refresh-btn').innerHTML = icon('refresh', 16);
  document.querySelector('.qs-icon').innerHTML = icon('search', 14);

  // Mobile sidebar toggle
  document.getElementById('mobile-menu-btn').onclick = () => {
    document.getElementById('sidebar').classList.add('open');
    document.getElementById('sidebar-backdrop').classList.remove('hidden');
  };
  document.getElementById('sidebar-close-btn').onclick = closeMobileSidebar;
  document.getElementById('sidebar-backdrop').onclick = closeMobileSidebar;

  // Sign out
  const doSignOut = async () => {
    await fbSignOut(auth);
    cleanupListeners();
    toast('Signed out successfully.', 'info');
  };
  document.getElementById('signout-btn').onclick = doSignOut;
  document.getElementById('unauth-signout-btn').onclick = doSignOut;

  // Unauthorized helpers
  document.getElementById('unauth-retry-btn').onclick = () => auth.currentUser && verifyAdminAndBoot(auth.currentUser);
  document.getElementById('unauth-copy-uid-btn').onclick = async () => {
    const uid = document.getElementById('unauth-uid').textContent;
    try { await navigator.clipboard.writeText(uid); toast('UID copied to clipboard.', 'success'); }
    catch { toast('Copy failed — select UID manually.', 'warning'); }
  };

  // Topbar refresh
  document.getElementById('topbar-refresh-btn').onclick = async () => {
    await refreshCollections();
    await navigate(state.route);
    toast('Data refreshed from Firestore.', 'success', 2000);
  };

  // Modals / Drawers / Command palette
  document.getElementById('modal-close-btn').onclick = closeModal;
  document.getElementById('modal-overlay').onclick = (e) => { if (e.target.id === 'modal-overlay') closeModal(); };
  document.getElementById('drawer-close-btn').onclick = closeDrawer;
  document.getElementById('drawer-overlay').onclick = (e) => { if (e.target.id === 'drawer-overlay') closeDrawer(); };
  document.getElementById('quick-search-btn').onclick = openCommandPalette;
  document.getElementById('command-close-btn').onclick = closeCommandPalette;
  document.getElementById('command-modal').onclick = (e) => { if (e.target.id === 'command-modal') closeCommandPalette(); };
  document.getElementById('command-input').oninput = (e) => renderCommandResults(e.target.value);

  // Keyboard shortcuts
  document.addEventListener('keydown', (e) => {
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k' && state.admin) {
      e.preventDefault();
      openCommandPalette();
    }
    if (e.key === 'Escape') {
      if (!document.getElementById('command-modal').classList.contains('hidden')) closeCommandPalette();
      else if (!document.getElementById('modal-overlay').classList.contains('hidden')) closeModal();
      else if (!document.getElementById('drawer-overlay').classList.contains('hidden')) closeDrawer();
    }
  });

  // Auth form events
  document.getElementById('toggle-password-btn').onclick = () => {
    const inp = document.getElementById('login-password');
    const btn = document.getElementById('toggle-password-btn');
    const isPw = inp.type === 'password';
    inp.type = isPw ? 'text' : 'password';
    btn.textContent = isPw ? 'Hide' : 'Show';
    btn.setAttribute('aria-label', isPw ? 'Hide password' : 'Show password');
  };
  document.getElementById('show-reset-btn').onclick = () => {
    document.getElementById('login-view').classList.add('hidden');
    document.getElementById('reset-view').classList.remove('hidden');
    document.getElementById('reset-email').value = document.getElementById('login-email').value;
  };
  document.getElementById('back-to-login-btn').onclick = () => {
    document.getElementById('reset-view').classList.add('hidden');
    document.getElementById('login-view').classList.remove('hidden');
  };

  document.getElementById('login-form').onsubmit = async (e) => {
    e.preventDefault();
    const email = document.getElementById('login-email').value.trim();
    const pw = document.getElementById('login-password').value;
    const alert = document.getElementById('auth-alert');
    const btn = document.getElementById('login-submit-btn');
    alert.classList.add('hidden');
    if (!email || !pw) {
      alert.textContent = 'Please enter both email and password.';
      alert.classList.remove('hidden');
      return;
    }
    btn.disabled = true;
    btn.textContent = 'Signing in…';
    try {
      await setPersistence(auth, browserLocalPersistence);
      await signInWithEmailAndPassword(auth, email, pw);
    } catch (err) {
      alert.textContent = friendlyFirebaseError(err);
      alert.classList.remove('hidden');
    } finally {
      btn.disabled = false;
      btn.textContent = 'Sign in to Console';
    }
  };

  document.getElementById('reset-form').onsubmit = async (e) => {
    e.preventDefault();
    const email = document.getElementById('reset-email').value.trim();
    const alert = document.getElementById('reset-alert');
    const btn = document.getElementById('reset-submit-btn');
    alert.classList.add('hidden');
    if (!email) {
      alert.className = 'alert alert-danger';
      alert.textContent = 'Enter your email address.';
      return;
    }
    btn.disabled = true;
    try {
      await sendPasswordResetEmail(auth, email);
      alert.className = 'alert alert-success';
      alert.textContent = 'Password reset link sent. Check your inbox (and spam folder).';
    } catch (err) {
      alert.className = 'alert alert-danger';
      alert.textContent = friendlyFirebaseError(err);
    } finally {
      btn.disabled = false;
    }
  };

  // Offline/online status awareness
  window.addEventListener('offline', () => setSyncStatus('offline', 'Offline'));
  window.addEventListener('online', () => setSyncStatus('live', 'Live'));
}

// ---------- Boot ----------
bindGlobalEvents();
// Attempt public branding load right away for auth screen title
getDoc(doc(db, COLLECTIONS.settings, 'store')).then(snap => {
  if (snap.exists()) { state.store = { ...DEFAULT_STORE_SETTINGS, ...snap.data() }; applyDynamicBranding(); }
}).catch(() => {});

onAuthStateChanged(auth, verifyAdminAndBoot);

// Safety fallback: never leave the boot splash spinning indefinitely
setTimeout(() => {
  const boot = document.getElementById('boot-screen');
  if (boot && !boot.classList.contains('hidden')) {
    showScreen('auth-screen');
  }
}, 6000);
