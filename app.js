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
  esc, icon, money, fmtNum, fmtDate, renderTemplate, triggerPrintHtml, renderCode128Svg,
  draftStore, setBtnLoading, withBtnLoading, debounce, safeUrl, renderViewSkeleton
} from './utils.js';
import { renderDashboard, renderActionCenter, renderOrders, renderPayments, renderShipments, renderReturns, renderCustomers } from './views-core.js';
import { renderProducts, renderCategories, renderBrands, renderInventory, renderSuppliers, renderPurchaseOrders, renderBulkIo } from './views-catalog.js';
import { renderCoupons, renderMarketing, renderHomepage, renderStoreSettings, renderShippingZones, renderReviews, renderSupport, renderPolicies, renderReports, renderAdminUsers, renderActivityLogs } from './views-growth.js';

// ---------- Global Shared Application State ----------
export const state = {
  user: null,
  admin: null,
  store: { ...DEFAULT_STORE_SETTINGS },
  route: 'dashboard',
  returnTo: null,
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

// ---------- Navigation Configuration (5 Collapsible Workflow Groups) ----------
export const NAV_GROUPS = [
  {
    id: 'home',
    label: 'Home',
    items: [
      { id: 'dashboard', label: 'Overview', icon: 'dashboard', perm: 'dashboard', subtitle: 'Simple business snapshot & sales trends' },
      { id: 'action-center', label: 'Action Center', icon: 'bell', perm: 'dashboard', subtitle: 'Daily queue for orders, UPI, COD & low stock', badgeKey: 'urgentTotal' }
    ]
  },
  {
    id: 'sell',
    label: 'Sell',
    items: [
      { id: 'orders', label: 'Orders', icon: 'bag', perm: 'orders', subtitle: 'Fulfillment, cancellations & order edits', badgeKey: 'pendingConfirm' },
      { id: 'payments', label: 'Payments & UPI', icon: 'card', perm: 'payments', subtitle: 'Manual UPI verification & refund tracking', badgeKey: 'pendingUpi' },
      { id: 'shipments', label: 'Shipments', icon: 'truck', perm: 'shipping', subtitle: 'Couriers, tracking URLs & delivery attempts' },
      { id: 'returns', label: 'Returns & Exchanges', icon: 'repeat', perm: 'returns', subtitle: 'Approvals, inspection & safe restocking', badgeKey: 'pendingReturns' },
      { id: 'customers', label: 'Customers', icon: 'users', perm: 'customers', subtitle: 'Profiles, LTV, orders & support history' }
    ]
  },
  {
    id: 'stock',
    label: 'Stock',
    items: [
      { id: 'products', label: 'Products & SKUs', icon: 'box', perm: 'catalog', subtitle: 'Products, pricing, size-level SKUs, barcodes & media' },
      { id: 'inventory', label: 'Inventory & Logs', icon: 'warehouse', perm: 'inventory', subtitle: 'Size-wise stock, alerts & movement audit', badgeKey: 'lowStockCount' },
      { id: 'categories', label: 'Categories', icon: 'layers', perm: 'catalog', subtitle: 'Storefront navigation & category rules' },
      { id: 'brands', label: 'Brands', icon: 'tag', perm: 'catalog', subtitle: 'Manage menswear brands & logos' },
      { id: 'suppliers', label: 'Suppliers', icon: 'building', perm: 'inventory', subtitle: 'Vendor directory & purchase history' },
      { id: 'purchase-orders', label: 'Purchase Orders', icon: 'clipboard', perm: 'inventory', subtitle: 'Incoming stock & goods receiving' },
      { id: 'bulk-io', label: 'Bulk Import / Export', icon: 'upload', perm: 'catalog', subtitle: 'Validated CSV import & dataset exports' }
    ]
  },
  {
    id: 'grow',
    label: 'Grow',
    items: [
      { id: 'coupons', label: 'Coupons', icon: 'percent', perm: 'marketing', subtitle: 'Uppercase codes with exact-doc lookup' },
      { id: 'marketing', label: 'Marketing & Promos', icon: 'sparkles', perm: 'marketing', subtitle: 'Flash sales, bundles, collections & loyalty' },
      { id: 'reviews', label: 'Reviews', icon: 'star', perm: 'reviews', subtitle: 'Moderate customer product reviews', badgeKey: 'pendingReviews' },
      { id: 'reports', label: 'Reports & Analytics', icon: 'chart', perm: 'reports', subtitle: 'Sales, product, inventory, payment & coupon reports' }
    ]
  },
  {
    id: 'store',
    label: 'Store',
    items: [
      { id: 'homepage', label: 'Homepage Editor', icon: 'layout', perm: 'homepage', subtitle: 'Announcements, hero, banners & sections' },
      { id: 'policies', label: 'Policies & Content', icon: 'file', perm: 'policies', subtitle: 'Shipping, return, refund, privacy & terms' },
      { id: 'shipping-zones', label: 'Shipping Zones', icon: 'mapPin', perm: 'shipping', subtitle: 'PIN code rules, fees & delivery checks' },
      { id: 'support', label: 'Support Tickets', icon: 'message', perm: 'support', subtitle: 'Customer enquiries & quick replies', badgeKey: 'openTickets' },
      { id: 'settings', label: 'Store Settings', icon: 'settings', perm: 'settings', subtitle: 'Branding, currency, payments, tax & ops' },
      { id: 'admin-users', label: 'Admin Users & Roles', icon: 'shield', perm: 'manage_admins', subtitle: 'Owner-only RBAC & permission management' },
      { id: 'activity-logs', label: 'Activity Logs', icon: 'history', perm: 'audit_logs', subtitle: 'Immutable admin audit trail' },
      { id: 'test-agent', label: 'Test Data Agent', icon: 'sparkles', perm: 'manage_admins', subtitle: 'Temporary Firestore test seeder (agent.html)', href: './agent.html', badgeText: 'TEMP' }
    ]
  }
];

const FLAT_NAV = NAV_GROUPS.flatMap(g => g.items);

const ROUTE_RENDERERS = {
  dashboard: renderDashboard,
  'action-center': renderActionCenter,
  products: renderProducts,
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
export function toast(message, type = 'info', duration = 4000) {
  const container = document.getElementById('toast-container');
  if (!container) return;
  const displayMs = duration === 0 ? 0 : Math.max(4000, Number(duration) || 4000);
  const el = document.createElement('div');
  el.className = `toast ${type}`;
  el.innerHTML = `<span class="toast-msg">${esc(message)}</span><button type="button" class="toast-close" aria-label="Close notification">×</button>`;
  let closing = false;
  let timer = null;
  const close = () => {
    if (closing) return;
    closing = true;
    if (timer) clearTimeout(timer);
    el.classList.add('toast-exit');
    const removeEl = () => el.remove();
    el.addEventListener('animationend', removeEl, { once: true });
    setTimeout(removeEl, 320);
  };
  el.querySelector('button').onclick = close;
  container.appendChild(el);
  if (displayMs > 0) timer = setTimeout(close, displayMs);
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
    'supportTickets', 'shippingZones', 'inventoryLogs',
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
  const pendingUpi = state.cache.orders.filter(o =>
    String(o.paymentMethod || '').toUpperCase() === 'UPI' &&
    !o.paymentVerified &&
    !['rejected'].includes(String(o.paymentStatus || '').toLowerCase()) &&
    String(o.status || '').toLowerCase() !== 'cancelled'
  ).length;
  const cancelRequests = state.cache.orders.filter(o =>
    String(o.status || '').toLowerCase() !== 'cancelled' &&
    ['requested', 'pending'].includes(String(o.cancellationRequest?.status || '').toLowerCase())
  ).length;
  const pendingConfirm = state.cache.orders.filter(o =>
    String(o.status || 'Pending') === 'Pending' &&
    !(String(o.paymentMethod || '').toUpperCase() === 'UPI' && !o.paymentVerified && String(o.paymentStatus || '').toLowerCase() !== 'rejected') &&
    !['requested', 'pending'].includes(String(o.cancellationRequest?.status || '').toLowerCase())
  ).length;
  const openTickets = state.cache.supportTickets.filter(t => ['Open', 'In Progress'].includes(t.status || 'Open')).length;
  const pendingReturns = state.cache.returns.filter(r => ['Requested', 'Return In Transit', 'Received', 'Inspection'].includes(r.status)).length;
  const lowStockCount = state.cache.products.filter(p => {
    const sm = p.sizeStock || {};
    const rm = p.reorderLevels || {};
    const entries = Object.entries(sm);
    const total = entries.reduce((s, [, q]) => s + Math.max(0, Number(q || 0)), 0);
    return total <= 0 || entries.some(([sz, q]) => Number(q || 0) <= Number(rm[sz] ?? p.defaultReorderLevel ?? 5));
  }).length;
  return {
    pendingUpi,
    pendingConfirm,
    cancelRequests,
    pendingReturns,
    lowStockCount,
    urgentTotal: cancelRequests + pendingConfirm + pendingUpi + pendingReturns + openTickets,
    pendingReviews: state.cache.reviews.filter(r => String(r.status || 'pending').toLowerCase() === 'pending').length,
    openTickets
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

  // Real-time support ticket notifications for Action Center & sidebar badge
  if (hasPermission(state.admin, 'support') || hasPermission(state.admin, 'dashboard')) {
    state.unsubscribers.push(onSnapshot(
      query(collection(db, COLLECTIONS.supportTickets), limit(150)),
      (snap) => {
        state.cache.supportTickets = snap.docs
          .map(d => ({ id: d.id, ...d.data() }))
          .sort((a, b) => (toDate(b.createdAt || b.createdAtMs)?.getTime() || 0) - (toDate(a.createdAt || a.createdAtMs)?.getTime() || 0));
        renderSidebar();
      },
      () => {}
    ));
  }
}

// ---------- Sidebar & Router ----------
const collapsedNavGroups = new Set();

function updateBreadcrumb(item) {
  const grp = NAV_GROUPS.find(g => g.items.some(it => it.id === item.id));
  const grpEl = document.getElementById('topbar-crumb-group');
  if (grpEl) grpEl.textContent = grp ? grp.label : 'Home';
  const titleEl = document.getElementById('page-title');
  if (titleEl) titleEl.textContent = item.label;
  const subEl = document.getElementById('page-subtitle');
  if (subEl) subEl.textContent = item.subtitle;
}

function syncBackButton() {
  const btn = document.getElementById('topbar-back-btn');
  const lbl = document.getElementById('topbar-back-label');
  if (!btn) return;
  const target = state.returnTo;
  if (target && target.route && target.route !== state.route) {
    if (lbl) lbl.textContent = target.label || 'Overview';
    btn.setAttribute('aria-label', `Back to ${target.label || 'Overview'}`);
    btn.classList.remove('hidden');
  } else {
    btn.classList.add('hidden');
  }
}

export function renderSidebar() {
  const nav = document.getElementById('sidebar-nav');
  const badges = computeNavBadges();
  const bellDot = document.getElementById('topbar-bell-dot');
  if (bellDot) bellDot.classList.toggle('hidden', badges.urgentTotal <= 0);
  if (!nav) return;

  nav.innerHTML = NAV_GROUPS.map(group => {
    const visible = group.items.filter(item => hasPermission(state.admin, item.perm));
    if (!visible.length) return '';
    const isCollapsed = collapsedNavGroups.has(group.id);
    return `
      <div class="nav-group ${isCollapsed ? 'collapsed' : ''}">
        <button type="button" class="nav-group-btn" data-group-toggle="${esc(group.id)}" aria-expanded="${!isCollapsed}">
          <span>${esc(group.label)}</span>
          ${icon('chevronDown', 13)}
        </button>
        <div class="nav-group-items">
          ${visible.map(item => {
            const count = item.badgeKey ? badges[item.badgeKey] : 0;
            const active = state.route === item.id;
            const dangerBadge = item.badgeKey === 'pendingUpi' || item.badgeKey === 'lowStockCount';
            const badgeHtml = item.badgeText
              ? `<span class="nav-badge">${esc(item.badgeText)}</span>`
              : (count > 0 ? `<span class="nav-badge ${dangerBadge ? 'danger' : ''}">${count}</span>` : '');
            if (item.href) {
              return `
              <a class="nav-item" href="${esc(item.href)}">
                ${icon(item.icon, 16)}
                <span class="nav-text">${esc(item.label)}</span>
                ${badgeHtml}
              </a>`;
            }
            return `
              <button type="button" class="nav-item ${active ? 'active' : ''}" data-nav="${esc(item.id)}">
                ${icon(item.icon, 16)}
                <span class="nav-text">${esc(item.label)}</span>
                ${badgeHtml}
              </button>`;
          }).join('')}
        </div>
      </div>`;
  }).join('');

  nav.querySelectorAll('[data-group-toggle]').forEach(btn => {
    btn.onclick = () => {
      const gid = btn.dataset.groupToggle;
      if (collapsedNavGroups.has(gid)) collapsedNavGroups.delete(gid);
      else collapsedNavGroups.add(gid);
      renderSidebar();
    };
  });
  nav.querySelectorAll('[data-nav]').forEach(btn => {
    btn.onclick = () => {
      navigate(btn.dataset.nav, { clearReturn: true });
      closeMobileSidebar();
    };
  });
}

function closeMobileSidebar() {
  document.getElementById('sidebar').classList.remove('open');
  document.getElementById('sidebar-backdrop').classList.add('hidden');
}

export async function navigate(routeId, params = {}) {
  closeKebabMenu();
  closeQuickPeek();
  const resolvedId = routeId === 'skus' ? 'products' : routeId;
  const item = FLAT_NAV.find(n => n.id === resolvedId) || FLAT_NAV[0];
  if (!hasPermission(state.admin, item.perm)) {
    toast('You do not have permission to access this module.', 'error');
    return;
  }
  if (item.href) {
    location.href = item.href;
    return;
  }
  const prevRoute = state.route;
  if (params.clearReturn || item.id === 'dashboard') {
    state.returnTo = null;
  } else if (prevRoute === 'dashboard' && item.id !== 'dashboard') {
    state.returnTo = { route: 'dashboard', label: 'Overview' };
  }
  state.route = item.id;
  if (location.hash !== `#${item.id}`) history.replaceState(null, '', `#${item.id}`);
  updateBreadcrumb(item);
  syncBackButton();
  applyDynamicBranding();
  renderSidebar();

  const root = document.getElementById('view-root');
  root.innerHTML = renderViewSkeleton(item.id);

  try {
    const renderer = ROUTE_RENDERERS[item.id] || renderDashboard;
    await renderer(root, { app: appCtx, params });
  } catch (err) {
    console.error(`Error rendering ${item.id}:`, err);
    root.innerHTML = `<div class="alert alert-danger"><strong>Failed to load ${esc(item.label)}:</strong> ${esc(friendlyFirebaseError(err))}</div>`;
  }
}

// ---------- Printable Document Engine (Dynamic Store Branding & Currency) ----------
function buildPrintDocHtml(type, data) {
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
    return `<div class="print-doc ${type === 'Customer Receipt' ? 'receipt' : ''}">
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
  }

  if (type === 'Packing Slip') {
    const items = data.items || [];
    const addr = data.shippingAddress || {};
    const sh = data.shipment || {};
    const isLocal = String(sh.courier || '').trim().toLowerCase() === 'local delivery';
    return `<div class="print-doc">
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
      ${sh.courier ? `<div style="margin-top:12px"><strong>Courier:</strong> ${esc(sh.courier)}${isLocal ? (sh.riderNote ? ` | <strong>Rider:</strong> ${esc(sh.riderNote)}` : '') : ` | <strong>AWB:</strong> ${esc(sh.trackingNumber || '—')}`}</div>` : ''}
      <div style="margin-top:20px;text-align:center">${renderCode128Svg(data.orderNumber || data.id, 38)}</div>
    </div>`;
  }

  if (type === 'Shipping Label') {
    const addr = data.shippingAddress || {};
    const sh = data.shipment || {};
    const isLocal = String(sh.courier || '').trim().toLowerCase() === 'local delivery';
    const isUnpaidCod = String(data.paymentMethod || 'COD').toUpperCase() === 'COD'
      && !data.paymentVerified
      && !['paid', 'collected'].includes(String(data.paymentStatus || '').toLowerCase());
    const codAmount = (sh.codAmount !== undefined && sh.codAmount !== '' && sh.codAmount !== null)
      ? Number(sh.codAmount)
      : Number(data.total || 0);
    const payLabel = isUnpaidCod ? `COD: ${money(codAmount, sym)}` : 'PREPAID';
    const barcodeValue = (!isLocal && sh.trackingNumber) ? sh.trackingNumber : (data.orderNumber || data.id);
    return `<div class="print-doc" style="max-width:440px;border:2px solid #141619">
      <div style="display:flex;justify-content:space-between;border-bottom:2px solid #141619;padding-bottom:10px;margin-bottom:12px">
        <strong style="font-size:18px;letter-spacing:0.1em">${esc(brand)}</strong>
        <strong style="font-size:14px">${esc(payLabel)}</strong>
      </div>
      <div style="font-size:14px;margin-bottom:14px">
        <div style="font-size:10px;text-transform:uppercase;color:#666">Deliver To</div>
        <strong>${esc(data.customerName || addr.name || '')}</strong><br/>
        ${esc(addr.line1 || '')}${addr.line2 ? `<br/>${esc(addr.line2)}` : ''}<br/>
        ${esc(addr.city || '')}${addr.state ? `, ${esc(addr.state)}` : ''} — <strong>${esc(addr.pincode || '')}</strong><br/>
        Phone: ${esc(data.customerPhone || addr.phone || '')}
      </div>
      ${isLocal && sh.riderNote ? `<div style="font-size:11.5px;margin-bottom:10px;padding:6px 8px;border:1px solid #ccc;background:#f7f7f5"><strong>Rider / Contact:</strong> ${esc(sh.riderNote)}</div>` : ''}
      <div style="text-align:center;padding:10px 0;border-top:1px dashed #999;border-bottom:1px dashed #999">
        ${renderCode128Svg(barcodeValue, 50)}
      </div>
      <div style="margin-top:10px;font-size:11px;display:flex;justify-content:space-between">
        <span>Order: ${esc(data.orderNumber || data.id)}</span>
        <span>${esc(sh.courier || 'Standard Shipping')}</span>
      </div>
      ${s.address ? `<div style="margin-top:8px;font-size:10.5px;color:#555">Return: ${esc(s.address)}</div>` : ''}
    </div>`;
  }

  if (type === 'Purchase Order') {
    const items = data.items || [];
    return `<div class="print-doc">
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
  }
  return '';
}

export function printDocument(type, data) {
  const html = buildPrintDocHtml(type, data);
  if (html) triggerPrintHtml(html);
}

export function printDocumentsBatch(type, list = []) {
  const pages = (list || []).map(item => buildPrintDocHtml(type, item)).filter(Boolean);
  if (!pages.length) return toast('No printable documents selected.', 'warning');
  const html = pages.map(p => `<div class="print-page-break">${p}</div>`).join('');
  triggerPrintHtml(html);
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
export function buildWhatsAppUrl(phone, templateKey, vars = {}, fallbackTpl = '') {
  const tpl = state.store?.whatsappTemplates?.[templateKey] ||
    fallbackTpl ||
    'Hi {{customerName}}, reaching out from {{storeName}}.';
  const msg = renderTemplate(tpl, { storeName: storeName(), ...vars });
  const digits = String(phone || '').replace(/\D/g, '');
  if (!digits) return '';
  const full = digits.length === 10 ? `91${digits}` : digits;
  return `https://wa.me/${full}?text=${encodeURIComponent(msg)}`;
}

// ---------- Three-Dot Vertical Kebab Action Menu Engine ----------
let activeKebabPortal = null;
let activeKebabTrigger = null;

export function closeKebabMenu() {
  if (activeKebabPortal) { activeKebabPortal.remove(); activeKebabPortal = null; }
  if (activeKebabTrigger) { activeKebabTrigger.setAttribute('aria-expanded', 'false'); activeKebabTrigger = null; }
}

export function renderKebabTrigger(key, label = 'Row actions') {
  return `<button type="button" class="kebab-trigger" data-kebab="${esc(key)}" aria-haspopup="menu" aria-expanded="false" aria-label="${esc(label)}">${icon('moreVertical', 16)}</button>`;
}

export function openKebabMenu(triggerBtn, items = []) {
  const wasSame = activeKebabTrigger === triggerBtn;
  closeKebabMenu();
  if (wasSame) return;
  const visible = items.filter(Boolean);
  if (!visible.length) return;

  const menu = document.createElement('div');
  menu.className = 'kebab-menu-portal';
  menu.setAttribute('role', 'menu');
  menu.innerHTML = visible.map((it, idx) => {
    if (it.separator) return `<div class="kebab-sep" role="separator"></div>`;
    const cls = `kebab-item ${it.variant || ''}`.trim();
    if (it.href) {
      return `<a class="${cls}" role="menuitem" href="${esc(it.href)}" target="_blank" rel="noopener">${it.icon ? icon(it.icon, 14) : ''}<span>${esc(it.label)}</span></a>`;
    }
    return `<button type="button" class="${cls}" role="menuitem" data-kitem="${idx}" ${it.disabled ? 'disabled' : ''}>${it.icon ? icon(it.icon, 14) : ''}<span>${esc(it.label)}</span></button>`;
  }).join('');

  document.body.appendChild(menu);
  activeKebabPortal = menu;
  activeKebabTrigger = triggerBtn;
  triggerBtn.setAttribute('aria-expanded', 'true');

  // Smart viewport positioning (never clipped inside overflow tables)
  const rect = triggerBtn.getBoundingClientRect();
  const mw = menu.offsetWidth || 200;
  const mh = menu.offsetHeight || 160;
  let left = rect.right - mw;
  let top = rect.bottom + 4;
  if (left < 8) left = 8;
  if (left + mw > window.innerWidth - 8) left = window.innerWidth - mw - 8;
  if (top + mh > window.innerHeight - 8 && rect.top - mh - 4 > 8) {
    top = rect.top - mh - 4;
  }
  menu.style.left = `${left}px`;
  menu.style.top = `${top}px`;

  menu.querySelectorAll('[data-kitem]').forEach(btn => {
    btn.onclick = async (e) => {
      e.stopPropagation();
      const item = visible[Number(btn.dataset.kitem)];
      closeKebabMenu();
      if (item && typeof item.onClick === 'function') {
        await withBtnLoading(triggerBtn, () => item.onClick());
      }
    };
  });
  menu.querySelectorAll('a').forEach(a => a.onclick = () => closeKebabMenu());
}

export function bindKebabMenus(rootEl, getItemsForKey) {
  if (!rootEl) return;
  rootEl.querySelectorAll('[data-kebab]').forEach(btn => {
    btn.onclick = (e) => {
      e.stopPropagation();
      openKebabMenu(btn, getItemsForKey(btn.dataset.kebab) || []);
    };
  });
}

// ---------- Form Draft Engine (Auto-save + Manual Save + Restore Banner) ----------
export function attachFormDraft(container, { key, getData, applyData, bannerHost = null, saveBtn = null }) {
  if (!container || !key) return { clear: () => {}, saveNow: () => {}, destroy: () => {} };
  let active = true;
  let statusPill = null;

  const showSavedState = (ts) => {
    if (!statusPill) {
      statusPill = container.querySelector('[data-draft-status]') ||
        document.getElementById('modal-subtitle');
    }
    const timeStr = new Date(ts).toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit' });
    const badge = container.querySelector('[data-draft-indicator]');
    if (badge) {
      badge.textContent = `Draft saved ${timeStr}`;
      badge.classList.remove('hidden');
    }
  };

  const saveNow = (notify = false) => {
    if (!active) return;
    const saved = draftStore.save(key, getData());
    if (saved) {
      showSavedState(saved.savedAt);
      if (notify) toast('Draft saved locally.', 'success', 2000);
    }
  };

  const autoSave = debounce(() => saveNow(false), 600);
  const onChange = () => autoSave();
  container.addEventListener('input', onChange);
  container.addEventListener('change', onChange);

  if (saveBtn) {
    saveBtn.onclick = async () => {
      await withBtnLoading(saveBtn, async () => {
        saveNow(true);
      }, 'Saving draft…');
    };
  }

  // Show Restore / Discard banner if a saved draft exists
  const existing = draftStore.load(key);
  if (existing && typeof applyData === 'function') {
    const slot = bannerHost || container;
    const banner = document.createElement('div');
    banner.className = 'draft-banner';
    banner.innerHTML = `
      <span><strong>Saved draft found</strong> (${esc(fmtDate(existing.savedAt, true))}). Restore where you left off?</span>
      <div class="btn-row" style="gap:6px">
        <button type="button" class="btn btn-sm btn-primary" data-dr-restore>Restore Draft</button>
        <button type="button" class="btn btn-sm btn-ghost" data-dr-discard>Discard</button>
      </div>`;
    if (bannerHost) bannerHost.innerHTML = '';
    slot.prepend(banner);
    banner.querySelector('[data-dr-restore]').onclick = () => {
      applyData(existing.data);
      banner.remove();
      toast('Draft restored.', 'info', 2200);
    };
    banner.querySelector('[data-dr-discard]').onclick = () => {
      draftStore.clear(key);
      banner.remove();
      toast('Draft discarded.', 'info', 1800);
    };
  }

  return {
    saveNow: () => saveNow(false),
    clear: () => { draftStore.clear(key); const b = container.querySelector('[data-draft-indicator]'); if (b) b.classList.add('hidden'); },
    destroy: () => {
      active = false;
      container.removeEventListener('input', onChange);
      container.removeEventListener('change', onChange);
    }
  };
}

// ---------- Searchable Product Picker (replaces native <select> dropdowns) ----------
export function mountProductPicker(host, {
  products = [],
  selectedId = '',
  onSelect = () => {},
  placeholder = 'Search & select product…',
  allowClear = false,
  clearLabel = '— None —'
} = {}) {
  if (!host) return null;
  let currentId = selectedId || '';
  let isOpen = false;
  let searchTerm = '';

  const renderTrigger = () => {
    const sel = products.find(p => p.id === currentId);
    const img = sel ? safeUrl((sel.images || [])[0] || '') : '';
    host.className = 'prod-picker dropdown';
    host.innerHTML = `
      <button type="button" class="prod-picker-trigger" aria-haspopup="listbox" aria-expanded="${isOpen}">
        <span class="prod-picker-selected">
          ${sel
            ? `${img ? `<img class="prod-picker-thumb" src="${esc(img)}" alt="" />` : `<span class="prod-picker-thumb" style="display:grid;place-items:center;font-size:9px;color:var(--ink-muted)">IMG</span>`}
               <span style="min-width:0;flex:1">
                 <div class="prod-picker-opt-title">${esc(sel.title)}</div>
                 <div class="prod-picker-opt-meta"><span class="mono">${esc(sel.styleCode || '—')}</span><span><span class="swatch" style="background:${esc(sel.colourHex || '#141619')};width:9px;height:9px;margin-right:3px"></span>${esc(sel.colour || 'Std')}</span><span>${esc(fmtMoney(sel.price || 0))}</span></div>
               </span>`
            : `<span class="text-muted text-sm">${esc(placeholder)}</span>`}
        </span>
        <span style="color:var(--ink-muted);display:inline-flex">${icon('chevronDown', 15)}</span>
      </button>`;
    host.querySelector('.prod-picker-trigger').onclick = (e) => {
      e.stopPropagation();
      if (isOpen) closePanel();
      else openPanel();
    };
  };

  let panel = null;
  const closePanel = () => {
    isOpen = false;
    if (panel) { panel.remove(); panel = null; }
    document.removeEventListener('mousedown', onOutside);
    document.removeEventListener('keydown', onEsc);
    const trig = host.querySelector('.prod-picker-trigger');
    if (trig) trig.setAttribute('aria-expanded', 'false');
  };
  const onOutside = (e) => { if (panel && !panel.contains(e.target) && !host.contains(e.target)) closePanel(); };
  const onEsc = (e) => { if (e.key === 'Escape') { e.stopPropagation(); closePanel(); } };

  const renderList = () => {
    if (!panel) return;
    const q = searchTerm.trim().toLowerCase();
    const matches = products.filter(p => {
      if (!q) return true;
      const hay = [p.title, p.styleCode, p.colour, p.categoryName, p.brandName, ...Object.values(p.sizeSkus || {})].join(' ').toLowerCase();
      return hay.includes(q);
    });
    const listBox = panel.querySelector('.prod-picker-list');
    listBox.innerHTML = `
      ${allowClear ? `<button type="button" class="prod-picker-option ${!currentId ? 'selected' : ''}" data-pp-id=""><span class="prod-picker-opt-body"><span class="prod-picker-opt-title text-muted">${esc(clearLabel)}</span></span></button>` : ''}
      ${matches.length ? matches.slice(0, 60).map(p => {
        const img = safeUrl((p.images || [])[0] || '');
        const stk = Number(p.totalStock ?? Object.values(p.sizeStock || {}).reduce((s, n) => s + Number(n || 0), 0));
        return `<button type="button" class="prod-picker-option ${p.id === currentId ? 'selected' : ''}" data-pp-id="${esc(p.id)}">
          ${img ? `<img class="prod-picker-thumb" src="${esc(img)}" alt="" />` : `<span class="prod-picker-thumb" style="display:grid;place-items:center;font-size:9px;color:var(--ink-muted)">IMG</span>`}
          <span class="prod-picker-opt-body">
            <div class="prod-picker-opt-title">${esc(p.title)}</div>
            <div class="prod-picker-opt-meta">
              <span class="mono fw-600">${esc(p.styleCode || '—')}</span>
              <span><span class="swatch" style="background:${esc(p.colourHex || '#141619')};width:9px;height:9px;margin-right:3px"></span>${esc(p.colour || 'Std')}</span>
              <span>${esc(fmtMoney(p.price || 0))}</span>
              <span class="badge ${stk <= 0 ? 'badge-danger' : 'badge-success'}" style="font-size:10px;padding:1px 6px">${fmtNum(stk)} in stock</span>
            </div>
          </span>
        </button>`;
      }).join('') : `<div class="empty-state" style="padding:18px"><p class="text-xs">No matching products found.</p></div>`}
    `;
    listBox.querySelectorAll('[data-pp-id]').forEach(btn => {
      btn.onclick = () => {
        currentId = btn.dataset.ppId;
        const chosen = products.find(x => x.id === currentId) || null;
        closePanel();
        renderTrigger();
        onSelect(chosen, currentId);
      };
    });
  };

  const openPanel = () => {
    isOpen = true;
    searchTerm = '';
    const trig = host.querySelector('.prod-picker-trigger');
    trig?.setAttribute('aria-expanded', 'true');
    const rect = host.getBoundingClientRect();
    panel = document.createElement('div');
    panel.className = 'prod-picker-panel';
    panel.style.position = 'fixed';
    panel.style.width = `${Math.max(280, Math.min(480, Math.max(rect.width, 340)))}px`;
    panel.style.zIndex = '660';
    panel.innerHTML = `
      <div class="prod-picker-search">${icon('search', 14)}<input type="search" placeholder="Search title, style code, colour, SKU…" autocomplete="off" /></div>
      <div class="prod-picker-list" role="listbox"></div>`;
    document.body.appendChild(panel);

    const panelW = panel.offsetWidth;
    let left = rect.left;
    let top = rect.bottom + 4;
    if (left + panelW > window.innerWidth - 10) left = Math.max(10, window.innerWidth - panelW - 10);
    if (top + 310 > window.innerHeight - 10 && rect.top - 310 > 10) top = rect.top - 310;
    panel.style.left = `${left}px`;
    panel.style.top = `${top}px`;

    const inp = panel.querySelector('input');
    inp.oninput = () => { searchTerm = inp.value; renderList(); };
    renderList();
    setTimeout(() => inp.focus(), 10);
    document.addEventListener('mousedown', onOutside);
    document.addEventListener('keydown', onEsc);
  };

  renderTrigger();
  return {
    getValue: () => currentId,
    setValue: (id) => { currentId = id || ''; renderTrigger(); },
    destroy: closePanel
  };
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
  printDocumentsBatch,
  buildWhatsAppUrl,
  setBtnLoading,
  withBtnLoading,
  renderKebabTrigger,
  bindKebabMenus,
  openKebabMenu,
  closeKebabMenu,
  openQuickPeek,
  closeQuickPeek,
  attachFormDraft,
  mountProductPicker,
  log: (action, targetType, targetId, summary, prev = null, next = null) =>
    logActivity(state.admin, action, targetType, targetId, summary, prev, next)
};

// ---------- Floating Quick-Peek Card ----------
export function closeQuickPeek() {
  const el = document.getElementById('quick-peek');
  if (!el) return;
  el.classList.add('hidden');
  el.innerHTML = '';
}
export function openQuickPeek(anchorEl, html, onMount = null) {
  const el = document.getElementById('quick-peek');
  if (!el || !anchorEl) return;
  closeKebabMenu();
  el.innerHTML = html;
  el.classList.remove('hidden');
  const r = anchorEl.getBoundingClientRect();
  const pw = el.offsetWidth || 312;
  const ph = el.offsetHeight || 200;
  let left = Math.min(window.innerWidth - pw - 12, Math.max(12, r.left + 120));
  let top = Math.min(window.innerHeight - ph - 12, Math.max(68, r.top + 8));
  el.style.left = `${left}px`;
  el.style.top = `${top}px`;
  if (typeof onMount === 'function') onMount(el);
}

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
    state.returnTo = null;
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

    const rawHashRoute = location.hash.replace('#', '');
    const hashRoute = rawHashRoute === 'skus' ? 'products' : rawHashRoute;
    const startRoute = FLAT_NAV.some(n => !n.href && n.id === hashRoute && hasPermission(state.admin, n.perm))
      ? hashRoute
      : (FLAT_NAV.find(n => !n.href && hasPermission(state.admin, n.perm))?.id || 'dashboard');
    const startItem = FLAT_NAV.find(n => n.id === startRoute) || FLAT_NAV[0];
    state.route = startItem.id;
    state.returnTo = null;
    updateBreadcrumb(startItem);
    syncBackButton();
    applyDynamicBranding();
    renderSidebar();
    document.getElementById('view-root').innerHTML = renderViewSkeleton(startItem.id);

    showScreen('app-shell');
    attachLiveListeners();
    await refreshCollections();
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
  document.getElementById('topbar-bell-icon').innerHTML = icon('bell', 16);
  document.getElementById('topbar-settings-icon').innerHTML = icon('settings', 16);
  document.querySelector('.qs-icon').innerHTML = icon('search', 14);
  document.getElementById('topbar-back-btn').onclick = () => {
    const dest = state.returnTo?.route || 'dashboard';
    state.returnTo = null;
    navigate(dest, { clearReturn: true });
  };
  document.getElementById('topbar-bell-btn').onclick = () => navigate('action-center');
  document.getElementById('topbar-settings-btn').onclick = () => navigate('settings', { clearReturn: true });

  // Mobile sidebar toggle
  document.getElementById('mobile-menu-btn').onclick = () => {
    document.getElementById('sidebar').classList.add('open');
    document.getElementById('sidebar-backdrop').classList.remove('hidden');
  };
  document.getElementById('sidebar-close-btn').onclick = closeMobileSidebar;
  document.getElementById('sidebar-backdrop').onclick = closeMobileSidebar;

  // Sign out
  const doSignOut = async (e) => {
    await withBtnLoading(e?.currentTarget, async () => {
      await fbSignOut(auth);
      cleanupListeners();
      toast('Signed out successfully.', 'info');
    });
  };
  document.getElementById('signout-btn').onclick = doSignOut;
  document.getElementById('unauth-signout-btn').onclick = doSignOut;

  // Unauthorized helpers
  document.getElementById('unauth-retry-btn').onclick = (e) => {
    if (auth.currentUser) withBtnLoading(e.currentTarget, () => verifyAdminAndBoot(auth.currentUser), 'Checking…');
  };
  document.getElementById('unauth-copy-uid-btn').onclick = async () => {
    const uid = document.getElementById('unauth-uid').textContent;
    try { await navigator.clipboard.writeText(uid); toast('UID copied to clipboard.', 'success'); }
    catch { toast('Copy failed — select UID manually.', 'warning'); }
  };

  // Topbar refresh
  document.getElementById('topbar-refresh-btn').onclick = (e) => withBtnLoading(e.currentTarget, async () => {
    document.getElementById('view-root').innerHTML = renderViewSkeleton(state.route);
    await refreshCollections();
    await navigate(state.route);
    toast('Data refreshed from Firestore.', 'success', 2000);
  });

  // Dismiss kebab menus on outside click or scroll
  document.addEventListener('click', (e) => {
    if (activeKebabPortal && !activeKebabPortal.contains(e.target) && !e.target.closest?.('[data-kebab]')) {
      closeKebabMenu();
    }
    const qp = document.getElementById('quick-peek');
    if (qp && !qp.classList.contains('hidden') && !qp.contains(e.target) && !e.target.closest?.('[data-qp-row]')) {
      closeQuickPeek();
    }
  });
  window.addEventListener('scroll', () => { closeKebabMenu(); closeQuickPeek(); }, true);

  // Modals / Drawers / Command palette
  document.getElementById('modal-close-btn').onclick = () => { closeKebabMenu(); closeModal(); };
  document.getElementById('modal-overlay').onclick = (e) => { if (e.target.id === 'modal-overlay') { closeKebabMenu(); closeModal(); } };
  document.getElementById('drawer-close-btn').onclick = () => { closeKebabMenu(); closeDrawer(); };
  document.getElementById('drawer-overlay').onclick = (e) => { if (e.target.id === 'drawer-overlay') { closeKebabMenu(); closeDrawer(); } };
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
      if (activeKebabPortal) closeKebabMenu();
      else if (!document.getElementById('quick-peek')?.classList.contains('hidden')) closeQuickPeek();
      else if (!document.getElementById('command-modal').classList.contains('hidden')) closeCommandPalette();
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
    await withBtnLoading(btn, async () => {
      try {
        await setPersistence(auth, browserLocalPersistence);
        await signInWithEmailAndPassword(auth, email, pw);
      } catch (err) {
        alert.textContent = friendlyFirebaseError(err);
        alert.classList.remove('hidden');
      }
    }, 'Signing in…');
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
      alert.classList.remove('hidden');
      return;
    }
    await withBtnLoading(btn, async () => {
      try {
        await sendPasswordResetEmail(auth, email);
        alert.className = 'alert alert-success';
        alert.textContent = 'Password reset link sent. Check your inbox (and spam folder).';
      } catch (err) {
        alert.className = 'alert alert-danger';
        alert.textContent = friendlyFirebaseError(err);
      }
    }, 'Sending link…');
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
