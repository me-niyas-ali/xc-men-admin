// ============================================================================
// XC MEN Admin Console — Firebase Service Layer & RBAC Definitions
// Zero-build ES module using official Firebase JS SDK v10.14.1 CDN.
// Shares exact Firebase project & Firestore schema with XC MEN Storefront.
// ============================================================================

import { initializeApp } from 'https://www.gstatic.com/firebasejs/10.14.1/firebase-app.js';
import {
  getAuth,
  signInWithEmailAndPassword,
  signOut as fbSignOut,
  sendPasswordResetEmail,
  onAuthStateChanged,
  setPersistence,
  browserLocalPersistence
} from 'https://www.gstatic.com/firebasejs/10.14.1/firebase-auth.js';
import {
  getFirestore,
  collection,
  doc,
  getDoc,
  getDocs,
  setDoc,
  addDoc,
  updateDoc,
  deleteDoc,
  query,
  where,
  orderBy,
  limit,
  onSnapshot,
  writeBatch,
  runTransaction,
  serverTimestamp,
  Timestamp
} from 'https://www.gstatic.com/firebasejs/10.14.1/firebase-firestore.js';

export const FIREBASE_CONFIG = {
  apiKey: "AIzaSyAV7EED0T_6Ss7GBub3LcdTUjTKBO2Z2uio",
  authDomain: "us-fabi-store.firebaseapp.com",
  projectId: "us-fabi-store",
  storageBucket: "us-fabi-store.firebasestorage.app",
  messagingSenderId: "558884106591",
  appId: "1:558884106591:web:5dcaea4c8ffe71d2e106ea"
};

export const app = initializeApp(FIREBASE_CONFIG);
export const auth = getAuth(app);
export const db = getFirestore(app);

// Re-export Firestore/Auth primitives used by view modules
export {
  signInWithEmailAndPassword,
  fbSignOut,
  sendPasswordResetEmail,
  onAuthStateChanged,
  setPersistence,
  browserLocalPersistence,
  collection,
  doc,
  getDoc,
  getDocs,
  setDoc,
  addDoc,
  updateDoc,
  deleteDoc,
  query,
  where,
  orderBy,
  limit,
  onSnapshot,
  writeBatch,
  runTransaction,
  serverTimestamp,
  Timestamp
};

// Shared Firestore collections
export const COLLECTIONS = {
  settings: 'settings',
  products: 'products',
  productPrivate: 'product_private',
  categories: 'categories',
  brands: 'brands',
  users: 'users',
  orders: 'orders',
  coupons: 'coupons',
  reviews: 'reviews',
  returns: 'returns',
  notifications: 'notifications',
  inventoryLogs: 'inventory_logs',
  suppliers: 'suppliers',
  purchaseOrders: 'purchase_orders',
  adminUsers: 'admin_users',
  supportTickets: 'support_tickets',
  activityLogs: 'activity_logs',
  shippingZones: 'shipping_zones'
};

// Initial 9 menswear categories requested for XC MEN
export const INITIAL_CATEGORIES = [
  { name: 'Shirts', slug: 'shirts', sortOrder: 1, description: 'Formal, casual, linen, and overshirts.' },
  { name: 'T-shirts', slug: 't-shirts', sortOrder: 2, description: 'Everyday tees, polos, and heavyweight basics.' },
  { name: 'Pants', slug: 'pants', sortOrder: 3, description: 'Chinos, tailored trousers, and cargo pants.' },
  { name: 'Jeans', slug: 'jeans', sortOrder: 4, description: 'Slim, straight, tapered, and relaxed denim.' },
  { name: 'Shorts', slug: 'shorts', sortOrder: 5, description: 'Chino, athletic, and lounge shorts.' },
  { name: 'Hoodies', slug: 'hoodies', sortOrder: 6, description: 'Pullover hoodies, zip-ups, and fleece.' },
  { name: 'Jackets', slug: 'jackets', sortOrder: 7, description: 'Bombers, denim jackets, and outerwear.' },
  { name: 'Socks', slug: 'socks', sortOrder: 8, description: 'Crew, ankle, and performance socks.' },
  { name: 'Underwears', slug: 'underwears', sortOrder: 9, description: 'Boxer briefs, trunks, and cotton essentials.' }
];

// Default store settings fallback (`settings/store`)
export const DEFAULT_STORE_SETTINGS = {
  storeName: 'XC MEN',
  logoUrl: '',
  description: 'Modern menswear crafted for everyday confidence.',
  address: '',
  supportPhone: '',
  supportWhatsApp: '',
  supportEmail: '',
  supportHours: 'Mon–Sat, 10:00 AM – 7:00 PM IST',
  currencyCode: 'INR',
  currencySymbol: '₹',
  codEnabled: true,
  upiEnabled: true,
  upiId: '',
  upiAccountName: 'XC MEN',
  freeShippingThreshold: 1499,
  flatShippingFee: 99,
  shippingPolicySummary: 'Dispatched within 24–48 business hours. Estimated delivery 3–7 days.',
  deliveryInfo: 'Pan-India delivery available on serviceable PIN codes.',
  taxRate: 5,
  taxInclusive: true,
  gstNumber: '',
  invoiceFooter: 'Thank you for shopping with us.',
  maintenanceMode: false,
  notificationPrefs: {
    orderAlerts: true,
    lowStockAlerts: true,
    upiVerificationAlerts: true,
    returnAlerts: true
  },
  whatsappTemplates: {
    orderConfirmed: 'Hi {{customerName}}, your {{storeName}} order #{{orderId}} for {{total}} is confirmed! We will share tracking shortly.',
    orderShipped: 'Hi {{customerName}}, your {{storeName}} order #{{orderId}} has shipped via {{courier}}. Tracking: {{trackingNumber}}',
    supportReply: 'Hi {{customerName}}, reaching out from {{storeName}} regarding your enquiry #{{ticketId}}.'
  }
};

// Granular Permission Definitions & Role Presets
export const ALL_PERMISSIONS = [
  { key: 'dashboard', label: 'Dashboard & KPIs' },
  { key: 'catalog', label: 'Products, Colourways, Categories, Brands & SKUs' },
  { key: 'inventory', label: 'Inventory, Stock Logs, Suppliers & Purchase Orders' },
  { key: 'orders', label: 'Orders, Cancellations & Invoices' },
  { key: 'payments', label: 'UPI Verification & Refunds' },
  { key: 'shipping', label: 'Shipments & Shipping Zones' },
  { key: 'returns', label: 'Returns & Exchanges' },
  { key: 'customers', label: 'Customers & Exports' },
  { key: 'marketing', label: 'Coupons, Flash Sales & Promotions' },
  { key: 'homepage', label: 'Homepage CMS Editor' },
  { key: 'policies', label: 'Policies & Content Pages' },
  { key: 'reviews', label: 'Review Moderation' },
  { key: 'notifications', label: 'Customer Notifications' },
  { key: 'support', label: 'Support Tickets & Enquiries' },
  { key: 'reports', label: 'Reports & Analytics' },
  { key: 'settings', label: 'Store Settings & Branding' },
  { key: 'audit_logs', label: 'View Admin Activity Logs' },
  { key: 'delete_records', label: 'Delete Catalog / Operational Records' },
  { key: 'manage_admins', label: 'Manage Admin Users & Roles' }
];

export const ROLE_PRESETS = {
  owner: ['*'],
  manager: ALL_PERMISSIONS.map(p => p.key).filter(k => k !== 'manage_admins'),
  catalog: ['dashboard', 'catalog', 'inventory', 'reports'],
  orders: ['dashboard', 'orders', 'payments', 'shipping', 'returns', 'customers', 'support', 'reports'],
  marketing: ['dashboard', 'marketing', 'homepage', 'policies', 'reviews', 'notifications', 'reports'],
  support: ['dashboard', 'orders', 'returns', 'customers', 'support', 'reviews']
};

export function hasPermission(adminProfile, perm) {
  if (!adminProfile || !adminProfile.active) return false;
  if (adminProfile.role === 'owner') return true;
  const perms = Array.isArray(adminProfile.permissions)
    ? adminProfile.permissions
    : (ROLE_PRESETS[adminProfile.role] || []);
  return perms.includes('*') || perms.includes(perm);
}

// ---------- Audit Log Helper (Immutable `activity_logs`) ----------
export async function logActivity(adminProfile, action, targetType, targetId, summary, previousValue = null, newValue = null) {
  if (!adminProfile?.uid) return;
  try {
    await addDoc(collection(db, COLLECTIONS.activityLogs), {
      adminId: adminProfile.uid,
      adminEmail: adminProfile.email || '',
      adminName: adminProfile.displayName || adminProfile.email || 'Admin',
      adminRole: adminProfile.role || '',
      action,
      targetType,
      targetId: String(targetId || ''),
      summary: String(summary || ''),
      previousValue: previousValue === undefined ? null : sanitizeForFirestore(previousValue),
      newValue: newValue === undefined ? null : sanitizeForFirestore(newValue),
      timestamp: serverTimestamp(),
      createdAtMs: Date.now()
    });
  } catch (err) {
    console.warn('Activity log write failed:', err);
  }
}

export function sanitizeForFirestore(val) {
  if (val === undefined) return null;
  if (val === null || typeof val !== 'object') return val;
  if (val instanceof Date || val instanceof Timestamp) return val;
  if (Array.isArray(val)) return val.slice(0, 50).map(sanitizeForFirestore);
  const out = {};
  for (const [k, v] of Object.entries(val)) {
    if (v === undefined || typeof v === 'function') continue;
    // Strip any accidental secret fields
    if (/password|token|secret|credential/i.test(k)) continue;
    out[k] = sanitizeForFirestore(v);
  }
  return out;
}

// ---------- Atomic Stock Adjustment + Inventory Log ----------
// Always runs inside a Firestore transaction so concurrent updates never clobber stock.
export async function adjustProductSizeStock({
  productId,
  size,
  delta,
  setAbsolute = null,
  movementType,
  reason,
  relatedRef = '',
  adminProfile,
  updateCostPrice = null,
  markPurchased = false,
  newReorderLevel = null
}) {
  if (!productId || !size) throw new Error('Product ID and size are required.');
  if (!reason || !String(reason).trim()) throw new Error('A mandatory reason is required for every stock modification.');

  const prodRef = doc(db, COLLECTIONS.products, productId);
  const privRef = doc(db, COLLECTIONS.productPrivate, productId);
  const logRef = doc(collection(db, COLLECTIONS.inventoryLogs));

  return await runTransaction(db, async (tx) => {
    const prodSnap = await tx.get(prodRef);
    if (!prodSnap.exists()) throw new Error(`Product ${productId} not found.`);
    const prod = prodSnap.data();

    const sizeStock = { ...(prod.sizeStock || {}) };
    const sizeSkus = { ...(prod.sizeSkus || {}) };
    const reorderLevels = { ...(prod.reorderLevels || {}) };

    const previousStock = Number(sizeStock[size] ?? 0);
    const nextStock = setAbsolute !== null ? Number(setAbsolute) : previousStock + Number(delta);
    if (!Number.isFinite(nextStock) || nextStock < 0) {
      throw new Error(`Invalid stock result (${nextStock}) for ${prod.title} / ${size}. Stock cannot be negative.`);
    }
    const change = nextStock - previousStock;

    sizeStock[size] = nextStock;
    if (newReorderLevel !== null && Number.isFinite(Number(newReorderLevel))) {
      reorderLevels[size] = Math.max(0, Number(newReorderLevel));
    }

    const totalStock = Object.values(sizeStock).reduce((sum, n) => sum + Math.max(0, Number(n || 0)), 0);
    const productUpdates = {
      sizeStock,
      reorderLevels,
      totalStock,
      inStock: totalStock > 0,
      updatedAt: serverTimestamp(),
      updatedAtMs: Date.now()
    };
    if (markPurchased) {
      productUpdates.lastPurchasedAt = serverTimestamp();
      productUpdates.lastPurchasedAtMs = Date.now();
    }
    tx.update(prodRef, productUpdates);

    if (updateCostPrice !== null && Number.isFinite(Number(updateCostPrice))) {
      tx.set(privRef, {
        costPrice: Math.max(0, Number(updateCostPrice)),
        updatedAt: serverTimestamp()
      }, { merge: true });
    }

    tx.set(logRef, {
      productId,
      productTitle: prod.title || '',
      styleCode: prod.styleCode || '',
      sku: sizeSkus[size] || prod.skuPrefix || '',
      colour: prod.colour || '',
      size,
      previousStock,
      change,
      newStock: nextStock,
      movementType,
      reason: String(reason).trim(),
      relatedRef: String(relatedRef || ''),
      adminId: adminProfile?.uid || '',
      adminEmail: adminProfile?.email || '',
      adminName: adminProfile?.displayName || adminProfile?.email || 'Admin',
      timestamp: serverTimestamp(),
      createdAtMs: Date.now()
    });

    return { previousStock, change, newStock: nextStock, totalStock };
  });
}

// ---------- Date/Timestamp Converter ----------
export function toDate(val) {
  if (!val) return null;
  if (val instanceof Date) return isNaN(val.getTime()) ? null : val;
  if (typeof val?.toDate === 'function') return val.toDate();
  if (typeof val?.seconds === 'number') return new Date(val.seconds * 1000);
  if (typeof val === 'number') return new Date(val);
  const d = new Date(val);
  return isNaN(d.getTime()) ? null : d;
}

export function friendlyFirebaseError(err) {
  const code = err?.code || '';
  const map = {
    'auth/invalid-credential': 'Invalid email or password.',
    'auth/wrong-password': 'Incorrect password.',
    'auth/user-not-found': 'No admin account found with this email.',
    'auth/invalid-email': 'Please enter a valid email address.',
    'auth/too-many-requests': 'Too many attempts. Please wait a few minutes and try again.',
    'auth/network-request-failed': 'Network error. Check your connection and try again.',
    'permission-denied': 'Permission denied by Firestore Security Rules for your role.',
    'unavailable': 'Firestore is temporarily unavailable. Please retry.'
  };
  return map[code] || err?.message || 'An unexpected error occurred.';
}
