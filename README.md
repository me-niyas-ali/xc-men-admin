# XC MEN — Admin Management System

Production-ready, mobile-friendly, **zero-build** e-commerce administration console built for **XC MEN** (`us-fabi-store`). Deployable directly to **GitHub Pages** without Node.js, npm, or build tooling.

---

## 1. Architecture Overview

| File | Purpose |
|---|---|
| `index.html` | Single-page application shell, auth gate, unauthorized screen, responsive sidebar, modal/drawer hosts, command palette (`Ctrl+K`), print container |
| `styles.css` | Vanilla CSS design system (obsidian sidebar, warm alabaster canvas, bronze accents, responsive mobile drawer, tables, barcode sheet, `@media print` layouts) |
| `firebase.js` | Firebase v10.14.1 modular ES SDK, `FIREBASE_CONFIG`, shared collection registry, default `settings/store`, initial 9 categories, RBAC matrix, immutable `activity_logs` writer, transactional stock adjustment |
| `utils.js` | XSS escaping, INR formatting, Code 128B vector SVG barcode generator, RFC-4180 CSV parser/exporter, responsive pure-SVG charts, WhatsApp template engine, date-range calculator |
| `app.js` | Router, auth verification, live `settings/store` branding sync, order/returns badge listeners, reusable Modal/Confirm/Drawer/Toast primitives, Command Palette, Print Document Engine |
| `views-core.js` | Dashboard (20 KPIs, 7 date presets, trends & rankings), Orders (full & partial cancellation, restock guard, audited edits), Payments & manual UPI verification, Refunds, Shipments, Returns & Exchanges, Customers |
| `views-catalog.js` | Products CRUD (5 images, private cost isolation, independent product per colour), SKUs & Barcodes (compact product table + drawer + camera `BarcodeDetector` & USB scanner), Categories (with 9-category seeder & safe reassignment), Brands, Atomic Inventory & Logs, Suppliers, Purchase Orders (details drawer + receive-only stock increase), Validated Bulk CSV Import/Export |
| `views-growth.js` | Coupons (exact uppercase doc lookup), Marketing & Promotions, Homepage CMS (live preview + announcement carousel), Store Settings, Shipping Zones (+ live PIN checker), Reviews Moderation, Notifications, Support Tickets, Dynamic Policies Editor, Reports & Analytics (6 tabs + CSV), Owner & Manager Admin Users, Immutable Activity Logs |
| `firestore.rules` | Production Firestore Security Rules enforcing RBAC, public/private boundaries, exact-doc coupon lookup, moderated reviews, immutable audit & inventory logs |

---

## 2. Shared Firestore Data Model

| Collection / Doc | Ownership | Public Read | Notes |
|---|---|---|---|
| `settings/store` | Admin (`settings`) | Yes | Live store name, logo, currency (`₹`), COD/UPI config, shipping (`₹99` KL / `₹199` outside), 7-day return window, tax, GST, WhatsApp templates |
| `settings/homepage` | Admin (`homepage`) | Yes | Announcement bar, hero section, promotional banners, featured categories, section visibility/limits |
| `settings/policies` | Admin (`policies`) | Yes | Shipping, returns, refunds, exchanges, privacy, terms (supports `{{storeName}}` variables) |
| `settings/marketing` | Admin (`marketing`) | Yes | Flash sales, bundles, BXGY, curated collections, loyalty/referral schema |
| `products/{id}` | Admin (`catalog` / `inventory`) | Active only | Separate independent product document per colour (no grouping/colourway linking). **NO `costPrice` stored here.** |
| `product_private/{id}` | Admin (`catalog` / `inventory`) | **Never** | Stores `costPrice` & private internal fields so public product queries never leak margins |
| `categories/{slug}` | Admin (`catalog`) | Active only | Initial 9: Shirts, T-shirts, Pants, Jeans, Shorts, Hoodies, Jackets, Socks, Underwears |
| `brands/{slug}` | Admin (`catalog`) | Active only | Brand directory with logo, description, sortOrder, active |
| `coupons/{UPPER_CODE}` | Admin (`marketing`) | Exact `get` only | **Public `list` denied** to prevent scraping; storefront validates by exact doc read |
| `shipping_zones/{id}` | Admin (`settings` / `shipping`) | Active only | Supported & blocked PIN codes, fees, free threshold, ETA |
| `users/{uid}` | Customer (self) / Admin (`customers`) | **Never** | Cannot write `role`, `isAdmin`, `permissions`, `loyaltyPoints`, `totalSpent` from client |
| `orders/{id}` | Customer (create `Pending`) / Admin (`orders`/`payments`/`shipping`) | Owner only | `statusHistory`, `editHistory`, `shipment`, `refunds`, `stockRestored` guard |
| `returns/{id}` | Customer (create `Requested`) / Admin (`returns`) | Owner only | `restocked` guard prevents duplicate stock restoration |
| `reviews/{id}` | Customer (create `pending`) / Admin (`reviews`) | Approved only | Public sees `status == 'approved'` only |
| `inventory_logs/{id}` | Admin (append-only) | **Never** | Immutable movement audit (`PURCHASE_IN`, `MANUAL_IN`, `MANUAL_OUT`, `ORDER_DEDUCTION`, `ORDER_RESTOCK`, `RETURN_RESTOCK`, `STOCK_CORRECTION`) |
| `suppliers/{id}` | Admin (`inventory`) | **Never** | Vendor contacts & PO links |
| `purchase_orders/{id}` | Admin (`inventory`) | **Never** | Partial/full goods receiving only increases stock on actual receipt |
| `notifications/{id}` | Admin / Backend | Owner only | In-app notification records (external dispatch requires backend integration) |
| `support_tickets/{id}` | Customer (create) / Admin (`support`) | Owner only | Enquiry triage & resolution history |
| `admin_users/{uid}` | **Owner only** | Self / Owner | Configurable RBAC role & granular `permissions[]`; non-owners cannot modify |
| `activity_logs/{id}` | Active Admin (append-only) | Owner / `audit_logs` | Strictly immutable audit trail (no update/delete) |

---

## 3. Admin Roles & Permission Model

| Role | Default Permissions |
|---|---|
| `owner` | Full access (`*`), including `manage_admins`, `audit_logs`, `delete_records` |
| `manager` | All operational permissions except `manage_admins` |
| `catalog` | `dashboard`, `catalog`, `inventory`, `reports` |
| `orders` | `dashboard`, `orders`, `payments`, `shipping`, `returns`, `customers`, `support`, `reports` |
| `marketing` | `dashboard`, `marketing`, `homepage`, `policies`, `reviews`, `notifications`, `reports` |
| `support` | `dashboard`, `orders`, `returns`, `customers`, `support`, `reviews` |

Per-user granular permission overrides are supported inside **Admin Users & Roles**.

---

## 4. Trusted Backend / Cloud Functions Recommendations

Direct client-side Firestore writes are acceptable for admin operations protected by strict Security Rules, but **customer checkout and privileged flows require Cloud Functions (Node.js)** for tamper-proof guarantees:

1. **`placeOrder` (Callable)** — Recomputes authoritative subtotal, tax, shipping fee, and coupon discount server-side; atomically decrements `products/{id}.sizeStock` and increments `coupons/{CODE}.usedCount`; rejects out-of-stock or unserviceable PIN codes; writes `ORDER_DEDUCTION` log.
2. **`syncAdminClaims` (Firestore Trigger on `admin_users/{uid}`)** — Mirrors `role`, `active`, and `admin: true` into Firebase Auth Custom Claims for defense-in-depth alongside Firestore Security Rules.
3. **`dispatchNotification` (Firestore Trigger on `notifications/{id}`)** — Sends real Email/SMS/WhatsApp via Resend/Twilio/WhatsApp Business API and updates `deliveryStatus` **only** after provider confirmation.
4. **`redeemLoyaltyPoints` / `processReferral` (Callable)** — Validates point balance, expiry, and order eligibility atomically to prevent double-spend abuse.
5. **`initiateGatewayRefund` (Callable, optional)** — If Razorpay/Stripe is added later, executes real payment-gateway refunds and writes verified refund reference IDs.

---

## 5. Bootstrapping the First Owner Admin

1. In **Firebase Console → Authentication → Users**, create your owner account (email + password). Copy the **UID**.
2. In **Firebase Console → Firestore Database**, create document `admin_users/{UID}`:
   ```json
   {
     "uid": "<YOUR_UID>",
     "email": "owner@xcmen.in",
     "displayName": "Store Owner",
     "role": "owner",
     "permissions": ["*"],
     "active": true
   }
   ```
3. Deploy `firestore.rules` in **Firebase Console → Firestore → Rules** (or via Firebase CLI: `firebase deploy --only firestore:rules`).
4. Sign in to the Admin Console with that email & password.
5. Go to **Categories → Seed Initial 9 Categories** to populate Shirts, T-shirts, Pants, Jeans, Shorts, Hoodies, Jackets, Socks & Underwears.
6. Go to **Store Settings** to confirm branding, UPI ID, shipping fee, tax rate, and WhatsApp templates.

---

## 6. Deploying to GitHub Pages (Zero Build)

1. Push the contents of this directory (`index.html`, `styles.css`, `firebase.js`, `utils.js`, `app.js`, `views-core.js`, `views-catalog.js`, `views-growth.js`) to a GitHub repository (e.g., `xc-men-admin`).
2. In **GitHub → Settings → Pages**, select branch `main` and folder `/ (root)`.
3. In **Firebase Console → Authentication → Settings → Authorized domains**, add `<your-username>.github.io`.

---

## 7. Integration Testing Checklist (Admin ↔ Storefront)

1. Admin logs in with valid credentials; unauthorized accounts see Access Not Authorized.
2. Admin changes store name in `settings/store` → Storefront header, footer, title, invoices, receipts, WhatsApp templates & policies update live.
3. Admin seeds/creates a category → Storefront displays only active categories.
4. Admin creates a product with up to 5 images & cost price → Storefront displays product **without** exposing `costPrice`.
5. Admin creates separate product documents per colour (each with its own images, price, SKUs & size stock).
6. Admin checks SKUs & Barcodes → Code 128B SVGs render cleanly & duplicates trigger alert.
7. Admin adjusts size-wise stock with mandatory reason → `inventory_logs` entry written & storefront reflects stock instantly.
8. Admin creates a PO and marks partial/full receipt → Stock increases ONLY on receipt with `PURCHASE_IN` log.
9. Admin creates coupon `XCMEN10` → Storefront validates via exact `getDoc('coupons/XCMEN10')`; public `list` is rejected.
10. Customer places order → Admin receives live badge update, confirms order, verifies UPI manually (never auto-verified), assigns courier + tracking URL.
11. Storefront displays live tracking details.
12. Admin tests partial cancellation & full cancellation → Totals recalculate & `stockRestored` prevents duplicate restock.
13. Return/exchange workflow → Stock restores ONLY when status is Received/Inspection/Completed, condition is Resalable, and `restocked` is false.
14. Refund recorded with external reference → Reports update Net Sales & Refund Ledger.
15. Activity logs show immutable trail with Previous/New diffs.
