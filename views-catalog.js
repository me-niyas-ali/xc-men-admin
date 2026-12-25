// ============================================================================
// XC MEN Admin Console — Catalog, SKU/Barcode, Inventory, POs & Bulk IO
// Includes: Product Details Sidebar, Drafts on all forms, Three-dot kebab menus,
// Menswear Color Picker, {STYLECODE}{COLOR}{SIZE} SKUs, XS→3XL sorting,
// Compact 1-row-per-product SKUs & Inventory with drawers, Searchable Pickers,
// Style Code as first column, PO Details Sidebar, and button loading states.
// ============================================================================

import {
  db, COLLECTIONS, INITIAL_CATEGORIES, doc, setDoc, addDoc, updateDoc, deleteDoc,
  collection, serverTimestamp, adjustProductSizeStock, toDate, friendlyFirebaseError
} from './firebase.js';
import {
  esc, icon, fmtNum, fmtDate, toInputDate, slugify, generateSku, isValidImageUrl,
  safeUrl, badgeClassForStatus, SIZE_SYSTEMS, sortSizes, sortSizeEntries, sizeRank,
  MENSWEAR_COLORS, renderCode128Svg, triggerPrintHtml, parseCsv, downloadCsv,
  debounce, whatsappLink, DEFAULT_PAGE_SIZE, compareAlphaNum, paginate, renderPaginationBar, bindPagination
} from './utils.js';

// ---------- Helpers ----------
function totalStockOf(p) {
  return Number(p?.totalStock ?? Object.values(p?.sizeStock || {}).reduce((s, n) => s + Math.max(0, Number(n || 0)), 0));
}

function buildSkuRows(products, getCostPrice) {
  const rows = [];
  products.forEach(p => {
    const rawSizes = Object.keys(p.sizeStock || {});
    const sizes = sortSizes(rawSizes.length ? rawSizes : ['FS']);
    sizes.forEach(sz => {
      const qty = Number(p.sizeStock?.[sz] ?? 0);
      const reorder = Number(p.reorderLevels?.[sz] ?? p.defaultReorderLevel ?? 5);
      const sku = p.sizeSkus?.[sz] || generateSku(p.styleCode, p.colour, sz);
      const barcode = p.sizeBarcodes?.[sz] || sku;
      const cost = getCostPrice(p.id);
      rows.push({
        productId: p.id, productTitle: p.title || '', styleCode: (p.styleCode || 'UNASSIGNED').toUpperCase(),
        colour: p.colour || 'Standard', colourHex: p.colourHex || '#141619',
        category: p.categoryName || p.category || '', brand: p.brandName || p.brand || '',
        size: sz, sku, barcode, qty, reorder, cost, stockValue: qty * cost,
        price: Number(p.price || 0), active: p.active !== false,
        lastPurchasedAt: p.lastPurchasedAt || p.lastPurchasedAtMs || null,
        updatedAt: p.updatedAt || p.updatedAtMs || null,
        image: (p.images || [])[0] || ''
      });
    });
  });
  return rows;
}

function findDuplicateSkus(products) {
  const map = new Map();
  products.forEach(p => {
    Object.entries(p.sizeSkus || {}).forEach(([sz, sku]) => {
      const key = String(sku || '').trim().toUpperCase();
      if (!key) return;
      if (!map.has(key)) map.set(key, []);
      map.get(key).push({ productId: p.id, title: p.title, colour: p.colour, size: sz });
    });
  });
  return [...map.entries()].filter(([, list]) => list.length > 1);
}

function renderBarcodeLabel(item, app) {
  return `
    <div class="barcode-label">
      <div class="bl-brand">${esc(app.storeName())}</div>
      <div class="bl-title">${esc(item.productTitle)}</div>
      ${renderCode128Svg(item.barcode, 38)}
      <div class="bl-meta"><span>${esc(item.colour)} · ${esc(item.size)}</span><strong>${esc(app.fmtMoney(item.price))}</strong></div>
    </div>`;
}

// ============================================================================
// PRODUCT DETAILS SIDEBAR (Slide-Over Drawer)
// ============================================================================
export function openProductDetailsDrawer(productId, app, onChanged = () => {}) {
  const { state, fmtMoney, getCostPrice } = app;
  const p = state.cache.products.find(x => x.id === productId);
  if (!p) return app.toast('Product not found.', 'error');

  const imgs = (p.images || []).map(safeUrl).filter(Boolean);
  const price = Number(p.price || 0);
  const cost = getCostPrice(p.id);
  const unitProfit = price - cost;
  const marginPct = price > 0 && cost > 0 ? ((unitProfit / price) * 100).toFixed(1) : null;
  const stock = totalStockOf(p);
  const sortedSizes = sortSizes(Object.keys(p.sizeStock || {}));
  const skuItems = buildSkuRows([p], getCostPrice);

  app.openDrawer({
    title: p.title || 'Product Details',
    subtitle: `${(p.styleCode || 'UNASSIGNED').toUpperCase()} · ${p.colour || 'Standard'} · ${p.categoryName || p.category || 'Uncategorized'}`,
    size: 'lg',
    body: `
      <div class="grid-2 mb-4" style="align-items:start">
        <div>
          ${imgs.length
            ? `<img id="pd-main-img" class="pd-gallery-main" src="${esc(imgs[0])}" alt="${esc(p.title)}" />
               ${imgs.length > 1 ? `<div class="pd-thumbs">${imgs.map((u, i) => `<img class="pd-thumb ${i === 0 ? 'active' : ''}" data-pd-thumb="${i}" src="${esc(u)}" alt="Image ${i + 1}" />`).join('')}</div>` : ''}`
            : `<div class="pd-gallery-main" style="display:grid;place-items:center;color:var(--ink-muted);font-weight:600">No Product Image</div>`}
        </div>
        <div style="display:grid;gap:12px">
          <div class="btn-row">
            <span class="style-code-badge">${esc((p.styleCode || 'UNASSIGNED').toUpperCase())}</span>
            <span class="badge ${p.active !== false ? 'badge-success' : 'badge-danger'}">${p.active !== false ? 'Active' : 'Inactive'}</span>
            ${p.featured ? `<span class="badge badge-accent">Featured</span>` : ''}
          </div>
          <div class="kv-grid">
            <div><span>Selling Price</span><strong style="font-size:17px">${esc(fmtMoney(price))}</strong></div>
            <div><span>Cost Price (Pvt)</span><strong>${cost ? esc(fmtMoney(cost)) : 'Not set'}</strong></div>
            <div><span>Est. Gross Margin</span><strong>${marginPct !== null ? `${marginPct}% (${esc(fmtMoney(unitProfit))}/unit)` : '—'}</strong></div>
            <div><span>Total Stock</span><strong class="${stock <= 0 ? 'text-danger' : 'text-success'}">${fmtNum(stock)} unit(s)</strong></div>
            <div><span>Brand</span>${esc(p.brandName || p.brand || '—')}</div>
            <div><span>Colour</span><span class="swatch" style="background:${esc(p.colourHex || '#141619')}"></span><strong>${esc(p.colour || 'Standard')}</strong> <span class="mono text-xs text-muted">${esc(p.colourHex || '')}</span></div>
            <div><span>Fabric</span>${esc(p.fabric || '—')}</div>
            <div><span>Fit</span>${esc(p.fit || '—')}</div>
          </div>
          ${p.description ? `<div class="text-sm text-secondary" style="line-height:1.6">${esc(p.description)}</div>` : ''}
          ${(p.tags || []).length ? `<div class="btn-row">${p.tags.map(t => `<span class="badge">#${esc(t)}</span>`).join('')}</div>` : ''}
        </div>
      </div>

      <div class="panel mb-4">
        <div class="panel-header"><h3>Sizes, SKUs &amp; Barcodes (XS → 3XL)</h3><button type="button" class="btn btn-sm btn-secondary" id="pd-print-labels">${icon('printer', 13)} Print Labels</button></div>
        <div class="table-wrap">
          <table class="data-table compact">
            <thead><tr><th>Size</th><th>SKU</th><th>Barcode</th><th class="num">Stock</th><th class="num">Reorder</th></tr></thead>
            <tbody>
              ${sortedSizes.length ? sortedSizes.map(sz => {
                const q = Number(p.sizeStock?.[sz] ?? 0);
                const ro = Number(p.reorderLevels?.[sz] ?? p.defaultReorderLevel ?? 5);
                const sku = p.sizeSkus?.[sz] || generateSku(p.styleCode, p.colour, sz);
                const bc = p.sizeBarcodes?.[sz] || sku;
                return `<tr>
                  <td><span class="size-pill ${q <= 0 ? 'out' : (q <= ro ? 'low' : 'ok')}">${esc(sz)}</span></td>
                  <td class="mono fw-600 text-xs">${esc(sku)}</td>
                  <td style="width:140px">${renderCode128Svg(bc, 22)}</td>
                  <td class="num fw-600 ${q <= 0 ? 'text-danger' : ''}">${q}</td>
                  <td class="num text-muted">${ro}</td>
                </tr>`;
              }).join('') : `<tr><td colspan="5" class="text-muted text-center" style="padding:14px">No sizes configured.</td></tr>`}
            </tbody>
          </table>
        </div>
      </div>

      <div class="kv-grid text-xs">
        <div><span>URL Slug</span><span class="mono">${esc(p.slug || '—')}</span></div>
        <div><span>Size System</span>${esc(p.sizeSystem || 'Alpha')}</div>
        <div><span>SEO Title</span>${esc(p.seoTitle || '—')}</div>
        <div><span>SEO Description</span>${esc(p.seoDescription || '—')}</div>
        <div><span>Created</span>${esc(fmtDate(p.createdAt || p.createdAtMs, true))}</div>
        <div><span>Updated</span>${esc(fmtDate(p.updatedAt || p.updatedAtMs, true))}</div>
      </div>
    `,
    footer: `
      <button type="button" class="btn btn-secondary" id="pd-stock">${icon('layers', 14)} Manage Size Stock</button>
      <button type="button" class="btn btn-secondary" id="pd-dup">${icon('copy', 14)} Duplicate Product</button>
      <button type="button" class="btn btn-primary" id="pd-edit">${icon('edit', 14)} Edit Product</button>
    `,
    onMount: (body, footer) => {
      body.querySelectorAll('[data-pd-thumb]').forEach(th => {
        th.onclick = () => {
          body.querySelectorAll('[data-pd-thumb]').forEach(x => x.classList.remove('active'));
          th.classList.add('active');
          body.querySelector('#pd-main-img').src = imgs[Number(th.dataset.pdThumb)];
        };
      });
      body.querySelector('#pd-print-labels')?.addEventListener('click', () => {
        triggerPrintHtml(`<div class="print-doc"><div class="barcode-sheet">${skuItems.map(it => renderBarcodeLabel(it, app)).join('')}</div></div>`);
      });
      footer.querySelector('#pd-stock').onclick = () => {
        openProductInventoryDrawer(p.id, app, onChanged);
      };
      footer.querySelector('#pd-edit').onclick = () => {
        app.closeDrawer();
        openProductModal(p, app, onChanged);
      };
      footer.querySelector('#pd-dup').onclick = () => {
        app.closeDrawer();
        openProductModal({
          ...p, id: null, colour: '', colourHex: '#141619', images: [], slug: '',
          title: `${p.title || 'Product'} (Copy)`,
          sizeStock: Object.fromEntries(sortSizes(Object.keys(p.sizeStock || { S: 0, M: 0, L: 0, XL: 0 })).map(k => [k, 0])),
          sizeSkus: {}, sizeBarcodes: {}
        }, app, onChanged, { isDuplicate: true, presetCost: cost || '' });
      };
    }
  });
}

// ---------- Shared Stock Adjust Modal & Size Stock Drawer ----------
export function openStockAdjustModal(productId, size, app, onChanged = () => {}, afterCommit = null) {
  const { state } = app;
  const p = state.cache.products.find(x => x.id === productId);
  if (!p) return;
  const r = buildSkuRows([p], app.getCostPrice).find(x => x.size === size);
  if (!r) return;
  const draftKey = `adjust:${productId}:${size}`;
  let draftCtl = null;
  app.openModal({
    title: `Adjust Stock — ${r.productTitle} (${r.colour} / ${size})`,
    subtitle: `Current stock: ${r.qty} units · SKU: ${r.sku}`,
    body: `
      <div id="ad-draft-slot"></div>
      <div style="display:flex;justify-content:flex-end;margin-bottom:6px"><span class="draft-status-pill hidden" data-draft-indicator></span></div>
      <div class="form-grid">
        <div class="field"><label>Movement Type</label><select id="ad-type"><option value="MANUAL_IN">Stock IN (+)</option><option value="MANUAL_OUT">Stock OUT (−)</option><option value="STOCK_CORRECTION">Set Exact Count (Correction)</option></select></div>
        <div class="field"><label>Quantity</label><input id="ad-qty" type="number" min="0" value="1" /></div>
        <div class="field"><label>Reorder Alert Level</label><input id="ad-reorder" type="number" min="0" value="${r.reorder}" /></div>
        <div class="field"><label>Related Ref (optional)</label><input id="ad-ref" type="text" placeholder="Invoice / PO / Audit ID" /></div>
        <div class="field col-span-2"><label>Mandatory Reason *</label><input id="ad-reason" type="text" placeholder="e.g. Received showroom transfer / Physical count correction" /></div>
      </div>
    `,
    footer: `<button type="button" class="btn btn-secondary" id="ad-draft" style="margin-right:auto">${icon('save', 14)} Save Draft</button><button class="btn btn-secondary" id="ad-no">Cancel</button><button class="btn btn-primary" id="ad-yes">Commit Adjustment</button>`,
    onMount: (mb, mf) => {
      draftCtl = app.attachFormDraft(mb, {
        key: draftKey, bannerHost: mb.querySelector('#ad-draft-slot'), saveBtn: mf.querySelector('#ad-draft'),
        getData: () => ({ type: mb.querySelector('#ad-type').value, qty: mb.querySelector('#ad-qty').value, reorder: mb.querySelector('#ad-reorder').value, ref: mb.querySelector('#ad-ref').value, reason: mb.querySelector('#ad-reason').value }),
        applyData: (d) => { mb.querySelector('#ad-type').value = d.type || 'MANUAL_IN'; mb.querySelector('#ad-qty').value = d.qty ?? 1; mb.querySelector('#ad-reorder').value = d.reorder ?? r.reorder; mb.querySelector('#ad-ref').value = d.ref || ''; mb.querySelector('#ad-reason').value = d.reason || ''; }
      });
      mf.querySelector('#ad-no').onclick = app.closeModal;
      mf.querySelector('#ad-yes').onclick = (e) => app.withBtnLoading(e.currentTarget, async () => {
        const type = mb.querySelector('#ad-type').value;
        const qty = Math.max(0, Math.floor(Number(mb.querySelector('#ad-qty').value || 0)));
        const reorder = Math.max(0, Math.floor(Number(mb.querySelector('#ad-reorder').value || 0)));
        const reason = mb.querySelector('#ad-reason').value.trim();
        const relatedRef = mb.querySelector('#ad-ref').value.trim();
        if (!reason) return app.toast('Reason is mandatory for stock adjustments.', 'warning');
        try {
          const res = await adjustProductSizeStock({
            productId, size,
            delta: type === 'MANUAL_IN' ? qty : (type === 'MANUAL_OUT' ? -qty : 0),
            setAbsolute: type === 'STOCK_CORRECTION' ? qty : null,
            movementType: type, reason, relatedRef, newReorderLevel: reorder,
            adminProfile: state.admin
          });
          draftCtl?.clear();
          await app.log('STOCK_ADJUSTED', 'product', productId, `${size}: ${res.previousStock} → ${res.newStock} (${type}: ${reason})`);
          await app.refresh(['products', 'inventoryLogs']);
          app.closeModal();
          app.toast(`Stock updated: ${res.previousStock} → ${res.newStock}`, 'success');
          await onChanged();
          if (afterCommit) afterCommit();
        } catch (err) { app.toast(friendlyFirebaseError(err), 'error'); }
      }, 'Committing…');
    },
    onClose: () => draftCtl?.destroy()
  });
}

export function openProductInventoryDrawer(productId, app, onChanged = () => {}) {
  const { state, fmtMoney, getCostPrice } = app;
  const p = state.cache.products.find(x => x.id === productId);
  if (!p) return;
  const pRows = buildSkuRows([p], getCostPrice);
  const totalUnits = pRows.reduce((s, r) => s + r.qty, 0);
  const totalVal = pRows.reduce((s, r) => s + r.stockValue, 0);
  const sc = (p.styleCode || 'UNASSIGNED').toUpperCase();

  app.openDrawer({
    title: `Size Stock — ${p.title || 'Product'}`,
    subtitle: `${sc} · ${p.colour || 'Standard'} · ${fmtNum(totalUnits)} unit(s) · Value: ${fmtMoney(totalVal)}`,
    size: 'lg',
    body: `
      <div class="kv-grid mb-4">
        <div><span>Style Code</span><span class="style-code-badge">${esc(sc)}</span></div>
        <div><span>Colour</span><span class="swatch" style="background:${esc(p.colourHex || '#141619')}"></span>${esc(p.colour || 'Standard')}</div>
        <div><span>Total Stock</span><strong>${fmtNum(totalUnits)} unit(s)</strong></div>
        <div><span>Inventory Value</span><strong class="tabular">${esc(fmtMoney(totalVal))}</strong></div>
      </div>
      <div class="panel">
        <div class="panel-header"><h3>Sizes (XS → 3XL)</h3><span class="text-xs text-muted">Click Adjust to record an audited stock movement</span></div>
        <div class="table-wrap">
          <table class="data-table compact">
            <thead><tr><th>Style Code</th><th>Size</th><th>SKU</th><th class="num">Stock</th><th class="num">Reorder</th><th class="num">Cost</th><th class="num">Value</th><th class="text-right">Action</th></tr></thead>
            <tbody>
              ${pRows.length ? pRows.map(r => `
                <tr>
                  <td><span class="style-code-badge">${esc(r.styleCode)}</span></td>
                  <td><span class="size-pill ${r.qty <= 0 ? 'out' : (r.qty <= r.reorder ? 'low' : 'ok')}">${esc(r.size)}</span></td>
                  <td class="mono text-xs">${esc(r.sku)}</td>
                  <td class="num"><span class="badge ${r.qty <= 0 ? 'badge-danger' : (r.qty <= r.reorder ? 'badge-warning' : 'badge-success')}">${r.qty}</span></td>
                  <td class="num text-muted">${r.reorder}</td>
                  <td class="num text-sm">${esc(fmtMoney(r.cost))}</td>
                  <td class="num fw-600">${esc(fmtMoney(r.stockValue))}</td>
                  <td class="text-right"><button type="button" class="btn btn-sm btn-secondary" data-inv-adj="${esc(r.size)}">Adjust</button></td>
                </tr>`).join('') : `<tr><td colspan="8" class="text-center text-muted" style="padding:14px">No sizes configured.</td></tr>`}
            </tbody>
          </table>
        </div>
      </div>
    `,
    footer: `
      <button type="button" class="btn btn-secondary" id="invd-details">${icon('eye', 14)} Product Details</button>
      <button type="button" class="btn btn-primary" id="invd-edit">${icon('edit', 14)} Edit Product</button>
    `,
    onMount: (body, footer) => {
      body.querySelectorAll('[data-inv-adj]').forEach(btn => {
        btn.onclick = () => openStockAdjustModal(p.id, btn.dataset.invAdj, app, onChanged, () => openProductInventoryDrawer(p.id, app, onChanged));
      });
      footer.querySelector('#invd-details').onclick = () => openProductDetailsDrawer(p.id, app, onChanged);
      footer.querySelector('#invd-edit').onclick = () => {
        app.closeDrawer();
        openProductModal(p, app, onChanged);
      };
    }
  });
}

// ============================================================================
// 1. PRODUCT MANAGEMENT
// ============================================================================
let prodUi = { search: '', cat: '', brand: '', status: '', stock: '', sort: 'style_asc', selected: new Set(), page: 1 };

export async function renderProducts(root, { app, params = {} }) {
  if (params.search !== undefined) { prodUi.search = params.search; prodUi.page = 1; }
  const { state, fmtMoney, getCostPrice } = app;
  const pageSize = DEFAULT_PAGE_SIZE;

  let filtered = state.cache.products.filter(p => {
    const q = prodUi.search.trim().toLowerCase();
    if (q) {
      const hay = [p.title, p.styleCode, p.colour, p.categoryName, p.brandName, p.skuPrefix, ...Object.values(p.sizeSkus || {})].join(' ').toLowerCase();
      if (!hay.includes(q)) return false;
    }
    if (prodUi.cat && p.categoryId !== prodUi.cat && p.categoryName !== prodUi.cat) return false;
    if (prodUi.brand && p.brandId !== prodUi.brand && p.brandName !== prodUi.brand) return false;
    if (prodUi.status === 'active' && p.active === false) return false;
    if (prodUi.status === 'inactive' && p.active !== false) return false;
    if (prodUi.status === 'featured' && !p.featured) return false;
    const total = totalStockOf(p);
    if (prodUi.stock === 'in' && total <= 0) return false;
    if (prodUi.stock === 'out' && total > 0) return false;
    if (prodUi.stock === 'low' && (total <= 0 || total > 10)) return false;
    return true;
  });

  filtered.sort((a, b) => {
    if (prodUi.sort === 'price_asc') return Number(a.price || 0) - Number(b.price || 0);
    if (prodUi.sort === 'price_desc') return Number(b.price || 0) - Number(a.price || 0);
    if (prodUi.sort === 'stock_asc') return totalStockOf(a) - totalStockOf(b);
    if (prodUi.sort === 'title') return compareAlphaNum(a.title, b.title) || compareAlphaNum(a.styleCode, b.styleCode);
    if (prodUi.sort === 'newest') return (toDate(b.updatedAt || b.createdAt || b.createdAtMs)?.getTime() || 0) - (toDate(a.updatedAt || a.createdAt || a.createdAtMs)?.getTime() || 0);
    return compareAlphaNum(a.styleCode, b.styleCode) || compareAlphaNum(a.title, b.title);
  });

  const totalPages = Math.max(1, Math.ceil(filtered.length / pageSize));
  prodUi.page = Math.min(prodUi.page, totalPages);
  const rows = filtered.slice((prodUi.page - 1) * pageSize, prodUi.page * pageSize);

  root.innerHTML = `
    <div class="view-header">
      <div class="view-header-meta"><h2>Products</h2><p>${filtered.length} product document(s) · Click a product to open details sidebar.</p></div>
      <div class="btn-row">
        <button class="btn btn-secondary" id="prod-export-btn">${icon('download', 15)} Export CSV</button>
        <button class="btn btn-primary" id="prod-add-btn">${icon('plus', 15)} Add Product</button>
      </div>
    </div>

    <div class="panel">
      ${prodUi.selected.size ? `
        <div class="bulk-bar">
          <span><strong>${prodUi.selected.size}</strong> selected</span>
          <div class="btn-row">
            <button class="btn btn-sm btn-secondary" data-bulk="activate">Activate</button>
            <button class="btn btn-sm btn-secondary" data-bulk="deactivate">Deactivate</button>
            <button class="btn btn-sm btn-secondary" data-bulk="feature">Feature</button>
            <button class="btn btn-sm btn-danger" data-bulk="delete">Delete</button>
            <button class="btn btn-sm btn-ghost" style="color:#fff" id="bulk-clear">Clear</button>
          </div>
        </div>` : ''}
      <div class="toolbar">
        <div class="search-field">${icon('search', 14)}<input id="p-search" type="search" placeholder="Title, style code, SKU, colour…" value="${esc(prodUi.search)}" /></div>
        <select id="p-cat"><option value="">All Categories</option>${[...state.cache.categories].sort((a, b) => compareAlphaNum(a.name, b.name)).map(c => `<option value="${esc(c.id)}" ${prodUi.cat === c.id ? 'selected' : ''}>${esc(c.name)}</option>`).join('')}</select>
        <select id="p-brand"><option value="">All Brands</option>${[...state.cache.brands].sort((a, b) => compareAlphaNum(a.name, b.name)).map(b => `<option value="${esc(b.id)}" ${prodUi.brand === b.id ? 'selected' : ''}>${esc(b.name)}</option>`).join('')}</select>
        <select id="p-status">
          <option value="">All Status</option>
          <option value="active" ${prodUi.status === 'active' ? 'selected' : ''}>Active</option>
          <option value="inactive" ${prodUi.status === 'inactive' ? 'selected' : ''}>Inactive</option>
          <option value="featured" ${prodUi.status === 'featured' ? 'selected' : ''}>Featured</option>
        </select>
        <select id="p-stock">
          <option value="">Any Stock</option>
          <option value="in" ${prodUi.stock === 'in' ? 'selected' : ''}>In Stock</option>
          <option value="low" ${prodUi.stock === 'low' ? 'selected' : ''}>Low (≤10)</option>
          <option value="out" ${prodUi.stock === 'out' ? 'selected' : ''}>Out of Stock</option>
        </select>
        <select id="p-sort">
          <option value="style_asc" ${prodUi.sort === 'style_asc' ? 'selected' : ''}>Style Code A–Z</option>
          <option value="title" ${prodUi.sort === 'title' ? 'selected' : ''}>Name A–Z</option>
          <option value="newest" ${prodUi.sort === 'newest' ? 'selected' : ''}>Newest</option>
          <option value="price_asc" ${prodUi.sort === 'price_asc' ? 'selected' : ''}>Price Low–High</option>
          <option value="price_desc" ${prodUi.sort === 'price_desc' ? 'selected' : ''}>Price High–Low</option>
          <option value="stock_asc" ${prodUi.sort === 'stock_asc' ? 'selected' : ''}>Stock Low–High</option>
        </select>
      </div>
      <div class="table-wrap desktop-only-table">
        <table class="data-table">
          <thead>
            <tr>
              <th class="check"><input type="checkbox" id="p-sel-all" ${rows.length && rows.every(r => prodUi.selected.has(r.id)) ? 'checked' : ''} /></th>
              <th>Style Code</th><th>Product</th><th>Colour</th><th>Category</th><th class="num">Price</th><th class="num">Cost (Pvt)</th><th class="num">Stock</th><th>Status</th><th class="text-right" style="width:56px"></th>
            </tr>
          </thead>
          <tbody>
            ${rows.length ? rows.map(p => {
              const img = safeUrl((p.images || [])[0] || '');
              const stock = totalStockOf(p);
              const cost = getCostPrice(p.id);
              return `<tr>
                <td class="check"><input type="checkbox" data-psel="${esc(p.id)}" ${prodUi.selected.has(p.id) ? 'checked' : ''} /></td>
                <td><span class="style-code-badge">${esc((p.styleCode || '—').toUpperCase())}</span></td>
                <td>
                  <div class="cell-product">
                    ${img ? `<img class="thumb" src="${esc(img)}" alt="${esc(p.title)}" style="cursor:pointer" data-pview="${esc(p.id)}" />` : `<div class="thumb-placeholder" style="cursor:pointer" data-pview="${esc(p.id)}">IMG</div>`}
                    <div style="min-width:0">
                      <div class="fw-600 clamp-2 clickable-title" title="${esc(p.title)}" data-pview="${esc(p.id)}">${esc(p.title)}</div>
                      <div class="text-xs text-muted">${esc(p.brandName || '—')}${p.featured ? ' · <span class="text-accent">Featured</span>' : ''}</div>
                    </div>
                  </div>
                </td>
                <td class="text-sm"><span class="swatch" style="background:${esc(p.colourHex || '#141619')}"></span>${esc(p.colour || 'Standard')}</td>
                <td class="text-sm">${esc(p.categoryName || p.category || '—')}</td>
                <td class="num fw-600">${esc(fmtMoney(p.price || 0))}</td>
                <td class="num text-muted text-sm">${cost ? esc(fmtMoney(cost)) : '—'}</td>
                <td class="num"><span class="badge ${stock <= 0 ? 'badge-danger' : (stock <= 10 ? 'badge-warning' : 'badge-success')}">${fmtNum(stock)}</span></td>
                <td><span class="badge ${p.active !== false ? 'badge-success' : 'badge-danger'}">${p.active !== false ? 'Active' : 'Inactive'}</span></td>
                <td class="text-right">${app.renderKebabTrigger(`prod:${p.id}`)}</td>
              </tr>`;
            }).join('') : `<tr><td colspan="10"><div class="empty-state"><strong>No products yet</strong><p>Add your first XC MEN product or import a catalog CSV.</p></div></td></tr>`}
          </tbody>
        </table>
      </div>
      <div class="mobile-card-list">
        ${rows.length ? rows.map(p => {
          const img = safeUrl((p.images || [])[0] || '');
          const stock = totalStockOf(p);
          const cost = getCostPrice(p.id);
          return `
          <div class="mobile-entity-card ${prodUi.selected.has(p.id) ? 'selected' : ''}">
            <div class="mec-head">
              <div class="mec-head-left">
                <input type="checkbox" data-psel="${esc(p.id)}" ${prodUi.selected.has(p.id) ? 'checked' : ''} aria-label="Select ${esc(p.title)}" />
                ${img ? `<img class="mec-thumb" src="${esc(img)}" alt="${esc(p.title)}" data-pview="${esc(p.id)}" style="cursor:pointer" />` : `<div class="mec-thumb-placeholder" data-pview="${esc(p.id)}" style="cursor:pointer">IMG</div>`}
                <div class="mec-title-wrap">
                  <div class="mec-badges" style="margin-bottom:2px">
                    <span class="style-code-badge">${esc((p.styleCode || '—').toUpperCase())}</span>
                  </div>
                  <strong class="clamp-2 clickable-title text-sm" data-pview="${esc(p.id)}">${esc(p.title)}</strong>
                  <span class="text-xs text-muted">${esc(p.categoryName || p.category || '—')} · ${esc(p.brandName || '—')}</span>
                </div>
              </div>
              <div class="mec-head-right">${app.renderKebabTrigger(`prod:${p.id}`)}</div>
            </div>
            <div class="mec-meta-row">
              <span><span class="swatch" style="background:${esc(p.colourHex || '#141619')}"></span>${esc(p.colour || 'Standard')}</span>
              <span class="tabular fw-700">${esc(fmtMoney(p.price || 0))}${cost ? ` <span class="text-xs text-muted fw-500">(${esc(fmtMoney(cost))})</span>` : ''}</span>
            </div>
            <div class="mec-badges">
              <span class="badge ${p.active !== false ? 'badge-success' : 'badge-danger'}">${p.active !== false ? 'Active' : 'Inactive'}</span>
              <span class="badge ${stock <= 0 ? 'badge-danger' : (stock <= 10 ? 'badge-warning' : 'badge-success')}">${fmtNum(stock)} in stock</span>
              ${p.featured ? `<span class="badge badge-accent">Featured</span>` : ''}
            </div>
          </div>`;
        }).join('') : `<div class="empty-state"><strong>No products yet</strong><p>Add your first XC MEN product or import a catalog CSV.</p></div>`}
      </div>
      <div class="pagination">
        <span>Page ${prodUi.page} of ${totalPages} (${filtered.length} products)</span>
        <div class="btn-row">
          <button class="btn btn-sm btn-secondary" id="p-prev" ${prodUi.page <= 1 ? 'disabled' : ''}>Prev</button>
          <button class="btn btn-sm btn-secondary" id="p-next" ${prodUi.page >= totalPages ? 'disabled' : ''}>Next</button>
        </div>
      </div>
    </div>
  `;

  root.querySelector('#p-search').oninput = debounce((e) => { prodUi.search = e.target.value; prodUi.page = 1; renderProducts(root, { app }); }, 200);
  ['p-cat:cat', 'p-brand:brand', 'p-status:status', 'p-stock:stock', 'p-sort:sort'].forEach(pair => {
    const [id, key] = pair.split(':');
    root.querySelector(`#${id}`).onchange = (e) => { prodUi[key] = e.target.value; prodUi.page = 1; renderProducts(root, { app }); };
  });
  root.querySelector('#p-prev').onclick = () => { prodUi.page--; renderProducts(root, { app }); };
  root.querySelector('#p-next').onclick = () => { prodUi.page++; renderProducts(root, { app }); };
  root.querySelector('#p-sel-all').onchange = (e) => {
    rows.forEach(r => e.target.checked ? prodUi.selected.add(r.id) : prodUi.selected.delete(r.id));
    renderProducts(root, { app });
  };
  root.querySelectorAll('[data-psel]').forEach(cb => cb.onchange = () => {
    cb.checked ? prodUi.selected.add(cb.dataset.psel) : prodUi.selected.delete(cb.dataset.psel);
    renderProducts(root, { app });
  });
  root.querySelectorAll('[data-pview]').forEach(el => {
    el.onclick = () => openProductDetailsDrawer(el.dataset.pview, app, () => renderProducts(root, { app }));
  });
  root.querySelector('#bulk-clear')?.addEventListener('click', () => { prodUi.selected.clear(); renderProducts(root, { app }); });

  root.querySelectorAll('[data-bulk]').forEach(btn => {
    btn.onclick = async () => {
      const ids = [...prodUi.selected];
      const act = btn.dataset.bulk;
      if (act === 'delete') {
        const ok = await app.confirmDialog({ title: 'Delete Selected Products?', message: `Permanently delete <strong>${ids.length}</strong> product document(s)? This cannot be undone.`, confirmText: 'Delete All', danger: true });
        if (!ok) return;
      }
      await app.withBtnLoading(btn, async () => {
        try {
          for (const id of ids) {
            if (act === 'activate') await updateDoc(doc(db, COLLECTIONS.products, id), { active: true, updatedAt: serverTimestamp() });
            if (act === 'deactivate') await updateDoc(doc(db, COLLECTIONS.products, id), { active: false, updatedAt: serverTimestamp() });
            if (act === 'feature') await updateDoc(doc(db, COLLECTIONS.products, id), { featured: true, updatedAt: serverTimestamp() });
            if (act === 'delete') {
              await deleteDoc(doc(db, COLLECTIONS.products, id));
              await deleteDoc(doc(db, COLLECTIONS.productPrivate, id)).catch(() => {});
            }
          }
          await app.log(`PRODUCTS_BULK_${act.toUpperCase()}`, 'products', `${ids.length} items`, `Bulk ${act} on ${ids.length} products`);
          prodUi.selected.clear();
          await app.refresh(['products', 'productPrivate']);
          app.toast(`Bulk ${act} completed (${ids.length}).`, 'success');
          renderProducts(root, { app });
        } catch (err) { app.toast(friendlyFirebaseError(err), 'error'); }
      }, 'Updating…');
    };
  });

  app.bindKebabMenus(root, (key) => {
    const id = key.replace('prod:', '');
    const p = state.cache.products.find(x => x.id === id);
    if (!p) return [];
    return [
      { label: 'View Details', icon: 'eye', onClick: () => openProductDetailsDrawer(p.id, app, () => renderProducts(root, { app })) },
      { label: 'Edit Product', icon: 'edit', onClick: () => openProductModal(p, app, () => renderProducts(root, { app })) },
      { label: 'Duplicate Product', icon: 'copy', onClick: () => openProductModal({ ...p, id: null, title: `${p.title} (Copy)`, colour: '', slug: '' }, app, () => renderProducts(root, { app }), { isDuplicate: true }) },
      { label: 'Print Labels', icon: 'printer', onClick: () => triggerPrintHtml(`<div class="print-doc"><div class="barcode-sheet">${buildSkuRows([p], getCostPrice).map(it => renderBarcodeLabel(it, app)).join('')}</div></div>`) },
      { separator: true },
      {
        label: p.active !== false ? 'Deactivate' : 'Activate', icon: 'check',
        onClick: async () => {
          await updateDoc(doc(db, COLLECTIONS.products, p.id), { active: !(p.active !== false), updatedAt: serverTimestamp() });
          await app.log('PRODUCT_STATUS_TOGGLED', 'product', p.id, `${p.title} → ${p.active !== false ? 'Inactive' : 'Active'}`);
          await app.refresh(['products']);
          renderProducts(root, { app });
        }
      },
      {
        label: 'Delete Product', icon: 'trash', variant: 'danger',
        onClick: async () => {
          const ok = await app.confirmDialog({ title: 'Delete Product', message: `Delete <strong>${esc(p.title)}</strong> (${esc(p.colour || 'Standard')})?`, confirmText: 'Delete', danger: true });
          if (!ok) return;
          await deleteDoc(doc(db, COLLECTIONS.products, p.id));
          await deleteDoc(doc(db, COLLECTIONS.productPrivate, p.id)).catch(() => {});
          await app.log('PRODUCT_DELETED', 'product', p.id, `Deleted ${p.title} (${p.styleCode})`);
          await app.refresh(['products', 'productPrivate']);
          app.toast('Product deleted.', 'success');
          renderProducts(root, { app });
        }
      }
    ];
  });

  root.querySelector('#prod-add-btn').onclick = () => openProductModal(null, app, () => renderProducts(root, { app }));
  root.querySelector('#prod-export-btn').onclick = () => {
    downloadCsv('xcmen-products', ['id', 'title', 'styleCode', 'colour', 'brand', 'category', 'price', 'costPrice', 'totalStock', 'sizeSystem', 'sizes', 'active', 'featured', 'slug'],
      filtered.map(p => ({
        id: p.id, title: p.title || '', styleCode: p.styleCode || '', colour: p.colour || '',
        brand: p.brandName || '', category: p.categoryName || '', price: p.price || 0,
        costPrice: getCostPrice(p.id), totalStock: totalStockOf(p), sizeSystem: p.sizeSystem || 'Alpha',
        sizes: sortSizeEntries(p.sizeStock || {}).map(([k, v]) => `${k}:${v}`).join('|'),
        active: p.active !== false, featured: !!p.featured, slug: p.slug || ''
      })));
    app.toast('Products exported to CSV.', 'success');
  };
}

export function openProductModal(existing, app, onSaved = () => {}, opts = {}) {
  const { state } = app;
  const isEdit = !!(existing && existing.id && !opts.isDuplicate);
  const draftKey = isEdit ? `product:${existing.id}` : 'product:new';
  let images = Array.isArray(existing?.images) ? [...existing.images] : [];
  const initSystem = existing?.sizeSystem || 'Alpha';
  let sizeRows = Object.keys(existing?.sizeStock || {}).length
    ? sortSizes(Object.keys(existing.sizeStock)).map(sz => ({
        size: sz,
        sku: existing.sizeSkus?.[sz] || '',
        stock: Number(existing.sizeStock[sz] ?? 0),
        reorder: Number(existing.reorderLevels?.[sz] ?? existing.defaultReorderLevel ?? 5),
        barcode: existing.sizeBarcodes?.[sz] || ''
      }))
    : sortSizes(SIZE_SYSTEMS[initSystem] || ['XS', 'S', 'M', 'L', 'XL', 'XXL', '3XL']).map(sz => ({ size: sz, sku: '', stock: 0, reorder: 5, barcode: '' }));

  const costVal = existing?.id ? app.getCostPrice(existing.id) : (opts.presetCost ?? '');
  const initHex = existing?.colourHex || '#1b2a4a';
  let draftCtl = null;

  app.openModal({
    title: isEdit ? `Edit Product — ${existing.title}` : 'Add Product',
    subtitle: 'Cost price is saved in private collection product_private (never exposed to storefront).',
    size: 'xl',
    body: `
      <div id="pm-draft-slot"></div>
      <div style="display:flex;justify-content:flex-end;margin-bottom:8px">
        <span class="draft-status-pill hidden" data-draft-indicator></span>
      </div>

      <div class="form-grid">
        <div class="field col-span-2"><label>Product Title *</label><input id="pm-title" type="text" value="${esc(existing?.title || '')}" placeholder="Classic Oxford Shirt – Navy" /></div>
        <div class="field"><label>Style Code * (Uppercase)</label><input id="pm-style" type="text" class="mono" style="text-transform:uppercase" value="${esc(existing?.styleCode || '')}" placeholder="XC101" /></div>
        <div class="field"><label>Category *</label><select id="pm-cat"><option value="">Select category…</option>${state.cache.categories.map(c => `<option value="${esc(c.id)}" ${existing?.categoryId === c.id ? 'selected' : ''}>${esc(c.name)}</option>`).join('')}</select></div>

        <!-- Visual Color Picker -->
        <div class="field col-span-2">
          <label>Colour Name &amp; Color Picker *</label>
          <div class="color-picker-panel">
            <div class="color-picker-top">
              <input id="pm-hex" type="color" value="${esc(initHex)}" title="Pick colour" />
              <input id="pm-colour" type="text" value="${esc(existing?.colour || '')}" placeholder="e.g. Navy, Black, Olive" />
              <input id="pm-hex-txt" type="text" class="mono" data-hex value="${esc(initHex.toUpperCase())}" placeholder="#1B2A4A" maxlength="7" />
            </div>
            <div class="color-swatch-grid" id="pm-swatches">
              ${MENSWEAR_COLORS.map(c => `
                <button type="button" class="color-chip ${(existing?.colour || '').toLowerCase() === c.name.toLowerCase() ? 'selected' : ''}" data-sw-name="${esc(c.name)}" data-sw-hex="${esc(c.hex)}">
                  <span class="color-chip-dot" style="background:${esc(c.hex)}"></span>${esc(c.name)}
                </button>`).join('')}
            </div>
          </div>
        </div>

        <div class="field"><label>Brand</label><select id="pm-brand"><option value="">— No Brand —</option>${state.cache.brands.map(b => `<option value="${esc(b.id)}" ${existing?.brandId === b.id ? 'selected' : ''}>${esc(b.name)}</option>`).join('')}</select></div>
        <div class="field"><label>Selling Price (${esc(app.currency())}) *</label><input id="pm-price" type="number" min="0" step="0.01" value="${esc(existing?.price ?? '')}" /></div>
        <div class="field"><label>Cost Price (Admin Only — Private)</label><input id="pm-cost" type="number" min="0" step="0.01" value="${esc(costVal)}" placeholder="Hidden from storefront" /></div>
        <div class="field"><label>URL Slug</label><input id="pm-slug" type="text" value="${esc(existing?.slug || '')}" placeholder="auto-generated" /></div>
        <div class="field col-span-2"><label>Description</label><textarea id="pm-desc" rows="3" placeholder="Craftsmanship, fabric feel, care details…">${esc(existing?.description || '')}</textarea></div>
      </div>

      <!-- Product Images (Max 5) -->
      <div class="panel mb-3">
        <div class="panel-header"><h3>Product Images (Max 5)</h3><span class="text-xs text-muted">First image is the main storefront image</span></div>
        <div class="panel-body">
          <div style="display:flex;gap:8px;margin-bottom:10px">
            <input id="pm-img-url" type="url" placeholder="https://... image URL" />
            <button type="button" class="btn btn-secondary" id="pm-img-add">${icon('plus', 14)} Add</button>
          </div>
          <div id="pm-img-list"></div>
        </div>
      </div>

      <!-- Sizes, SKUs & Stock -->
      <div class="panel mb-3">
        <div class="panel-header">
          <h3>Sizes, SKUs, Stock &amp; Reorder Levels (XS → 3XL)</h3>
          <div class="btn-row">
            <select id="pm-size-sys" style="width:auto;height:30px;font-size:12px">
              ${Object.keys(SIZE_SYSTEMS).map(s => `<option value="${s}" ${initSystem === s ? 'selected' : ''}>${s}</option>`).join('')}
            </select>
            <button type="button" class="btn btn-sm btn-secondary" id="pm-gen-skus">Auto-Generate SKUs</button>
            <button type="button" class="btn btn-sm btn-secondary" id="pm-add-size">${icon('plus', 13)} Size</button>
          </div>
        </div>
        <div class="panel-body">
          <div class="text-xs text-muted mb-2">SKU format: <code>{STYLECODE}{COLOR}{SIZE}</code> (e.g. <code>XC101NAVYL</code>) · Barcode defaults to SKU</div>
          <div id="pm-size-list"></div>
        </div>
      </div>

      <!-- Optional Attributes & SEO -->
      <div class="form-grid-3">
        <div class="field"><label>Fabric (Optional)</label><input id="pm-fabric" type="text" value="${esc(existing?.fabric || '')}" placeholder="100% Combed Cotton" /></div>
        <div class="field"><label>Fit (Optional)</label><input id="pm-fit" type="text" value="${esc(existing?.fit || '')}" placeholder="Regular / Slim / Relaxed" /></div>
        <div class="field"><label>Tags (comma separated)</label><input id="pm-tags" type="text" value="${esc((existing?.tags || []).join(', '))}" placeholder="new, summer, cotton" /></div>
        <div class="field"><label>SEO Title</label><input id="pm-seo-title" type="text" value="${esc(existing?.seoTitle || '')}" /></div>
        <div class="field col-span-2"><label>SEO Description</label><input id="pm-seo-desc" type="text" value="${esc(existing?.seoDescription || '')}" /></div>
      </div>
      <div class="btn-row mt-2">
        <label class="switch"><input type="checkbox" id="pm-active" ${existing?.active !== false ? 'checked' : ''} /><span class="switch-track"></span><span>Active (Visible on Storefront)</span></label>
        <label class="switch" style="margin-left:16px"><input type="checkbox" id="pm-featured" ${existing?.featured ? 'checked' : ''} /><span class="switch-track"></span><span>Featured Product</span></label>
      </div>
    `,
    footer: `
      <button type="button" class="btn btn-secondary" id="pm-save-draft" style="margin-right:auto">${icon('save', 14)} Save Draft</button>
      <button type="button" class="btn btn-secondary" id="pm-cancel">Cancel</button>
      <button type="button" class="btn btn-primary" id="pm-save">${isEdit ? 'Save Changes' : 'Create Product'}</button>
    `,
    onMount: (mb, mf) => {
      const hexInp = mb.querySelector('#pm-hex');
      const hexTxt = mb.querySelector('#pm-hex-txt');
      const colInp = mb.querySelector('#pm-colour');

      const syncSwatches = () => {
        const cn = colInp.value.trim().toLowerCase();
        mb.querySelectorAll('.color-chip').forEach(ch => {
          ch.classList.toggle('selected', ch.dataset.swName.toLowerCase() === cn || ch.dataset.swHex.toLowerCase() === hexInp.value.toLowerCase());
        });
      };
      hexInp.oninput = () => { hexTxt.value = hexInp.value.toUpperCase(); syncSwatches(); };
      hexTxt.oninput = () => {
        const v = hexTxt.value.trim();
        if (/^#[0-9a-f]{6}$/i.test(v)) { hexInp.value = v; syncSwatches(); }
      };
      colInp.oninput = syncSwatches;
      mb.querySelectorAll('.color-chip').forEach(ch => {
        ch.onclick = () => {
          colInp.value = ch.dataset.swName;
          hexInp.value = ch.dataset.swHex;
          hexTxt.value = ch.dataset.swHex.toUpperCase();
          syncSwatches();
          draftCtl?.saveNow();
        };
      });

      const renderImgs = () => {
        const list = mb.querySelector('#pm-img-list');
        if (!images.length) { list.innerHTML = `<p class="text-xs text-muted" style="margin:0">No images added yet (max 5).</p>`; return; }
        list.innerHTML = `<div class="table-wrap panel" style="margin:0"><table class="data-table compact form-table">
          <thead><tr><th style="width:62px">Image</th><th>Role &amp; URL</th><th class="text-right" style="width:170px">Order / Actions</th></tr></thead>
          <tbody>
          ${images.map((url, i) => `
            <tr>
              <td><img class="thumb sq" src="${esc(safeUrl(url))}" alt="Preview ${i + 1}" onerror="this.style.opacity=0.25" /></td>
              <td style="min-width:0;max-width:280px"><div class="text-xs fw-600">${i === 0 ? '<span class="badge badge-success" style="font-size:10px">Main Image</span>' : `Image ${i + 1}`}</div><div class="text-xs truncate text-muted mono">${esc(url)}</div></td>
              <td class="text-right">
                <div class="btn-row" style="justify-content:flex-end;gap:3px">
                  ${i > 0 ? `<button type="button" class="btn btn-sm btn-ghost" data-imain="${i}">Set Main</button><button type="button" class="icon-btn sm" data-iup="${i}" title="Move up">↑</button>` : ''}
                  ${i < images.length - 1 ? `<button type="button" class="icon-btn sm" data-idn="${i}" title="Move down">↓</button>` : ''}
                  <button type="button" class="icon-btn sm text-danger" data-idel="${i}" title="Remove">×</button>
                </div>
              </td>
            </tr>`).join('')}
          </tbody>
        </table></div>`;
        list.querySelectorAll('[data-imain]').forEach(b => b.onclick = () => { const i = Number(b.dataset.imain); const [m] = images.splice(i, 1); images.unshift(m); renderImgs(); draftCtl?.saveNow(); });
        list.querySelectorAll('[data-iup]').forEach(b => b.onclick = () => { const i = Number(b.dataset.iup); [images[i - 1], images[i]] = [images[i], images[i - 1]]; renderImgs(); draftCtl?.saveNow(); });
        list.querySelectorAll('[data-idn]').forEach(b => b.onclick = () => { const i = Number(b.dataset.idn); [images[i + 1], images[i]] = [images[i], images[i + 1]]; renderImgs(); draftCtl?.saveNow(); });
        list.querySelectorAll('[data-idel]').forEach(b => b.onclick = () => { images.splice(Number(b.dataset.idel), 1); renderImgs(); draftCtl?.saveNow(); });
      };
      renderImgs();

      mb.querySelector('#pm-img-add').onclick = () => {
        const inp = mb.querySelector('#pm-img-url');
        const url = inp.value.trim();
        if (images.length >= 5) return app.toast('Maximum 5 images allowed per product.', 'warning');
        if (!isValidImageUrl(url)) return app.toast('Enter a valid http(s) image URL.', 'warning');
        images.push(url); inp.value = ''; renderImgs(); draftCtl?.saveNow();
      };

      const renderSizes = () => {
        const list = mb.querySelector('#pm-size-list');
        if (!sizeRows.length) {
          list.innerHTML = `<p class="text-xs text-muted" style="margin:0">No sizes added yet. Choose a size system or click <strong>+ Size</strong>.</p>`;
          return;
        }
        list.innerHTML = `<div class="table-wrap panel" style="margin:0"><table class="data-table compact form-table">
          <thead><tr><th style="width:92px">Size</th><th>SKU</th><th class="num" style="width:90px">Stock Qty</th><th class="num" style="width:105px">Reorder Lvl</th><th>Barcode</th><th style="width:44px"></th></tr></thead>
          <tbody>
          ${sizeRows.map((r, i) => `
            <tr>
              <td><input type="text" data-sf="${i}:size" value="${esc(r.size)}" placeholder="Size" class="mono fw-600" /></td>
              <td><input type="text" data-sf="${i}:sku" value="${esc(r.sku)}" placeholder="SKU" class="mono" /></td>
              <td><input type="number" data-sf="${i}:stock" value="${r.stock}" min="0" title="Stock Qty" style="text-align:right" /></td>
              <td><input type="number" data-sf="${i}:reorder" value="${r.reorder}" min="0" title="Reorder Level" style="text-align:right" /></td>
              <td><input type="text" data-sf="${i}:barcode" value="${esc(r.barcode)}" placeholder="Barcode" class="mono" /></td>
              <td class="text-right"><button type="button" class="icon-btn sm text-danger" data-sdel="${i}" title="Remove">×</button></td>
            </tr>`).join('')}
          </tbody>
        </table></div>`;
        list.querySelectorAll('[data-sf]').forEach(el => {
          el.oninput = () => {
            const [idx, field] = el.dataset.sf.split(':');
            sizeRows[Number(idx)][field] = (field === 'stock' || field === 'reorder') ? Math.max(0, Number(el.value || 0)) : el.value;
          };
        });
        list.querySelectorAll('[data-sdel]').forEach(el => el.onclick = () => { sizeRows.splice(Number(el.dataset.sdel), 1); renderSizes(); draftCtl?.saveNow(); });
      };
      renderSizes();

      mb.querySelector('#pm-size-sys').onchange = (e) => {
        const presets = SIZE_SYSTEMS[e.target.value] || [];
        if (presets.length) {
          sizeRows = sortSizes(presets).map(sz => ({ size: sz, sku: '', stock: 0, reorder: 5, barcode: '' }));
          renderSizes();
        }
      };
      mb.querySelector('#pm-add-size').onclick = () => { sizeRows.push({ size: '', sku: '', stock: 0, reorder: 5, barcode: '' }); renderSizes(); };
      mb.querySelector('#pm-gen-skus').onclick = () => {
        const st = mb.querySelector('#pm-style').value.trim().toUpperCase();
        const co = mb.querySelector('#pm-colour').value.trim();
        sizeRows.sort((a, b) => sizeRank(a.size) - sizeRank(b.size));
        sizeRows.forEach(r => {
          if (r.size.trim()) {
            const sku = generateSku(st, co, r.size);
            r.sku = sku;
            r.barcode = sku;
          }
        });
        renderSizes();
        draftCtl?.saveNow();
        app.toast('SKUs & barcodes generated in {STYLECODE}{COLOR}{SIZE} format.', 'info', 2200);
      };

      // Wire Draft Engine (auto-save + manual Save Draft + Restore/Discard banner)
      draftCtl = app.attachFormDraft(mb, {
        key: draftKey,
        bannerHost: mb.querySelector('#pm-draft-slot'),
        saveBtn: mf.querySelector('#pm-save-draft'),
        getData: () => ({
          title: mb.querySelector('#pm-title').value,
          styleCode: mb.querySelector('#pm-style').value,
          colour: colInp.value,
          colourHex: hexInp.value,
          categoryId: mb.querySelector('#pm-cat').value,
          brandId: mb.querySelector('#pm-brand').value,
          price: mb.querySelector('#pm-price').value,
          cost: mb.querySelector('#pm-cost').value,
          slug: mb.querySelector('#pm-slug').value,
          description: mb.querySelector('#pm-desc').value,
          fabric: mb.querySelector('#pm-fabric').value,
          fit: mb.querySelector('#pm-fit').value,
          tags: mb.querySelector('#pm-tags').value,
          seoTitle: mb.querySelector('#pm-seo-title').value,
          seoDescription: mb.querySelector('#pm-seo-desc').value,
          sizeSystem: mb.querySelector('#pm-size-sys').value,
          active: mb.querySelector('#pm-active').checked,
          featured: mb.querySelector('#pm-featured').checked,
          images,
          sizeRows
        }),
        applyData: (d) => {
          mb.querySelector('#pm-title').value = d.title || '';
          mb.querySelector('#pm-style').value = d.styleCode || '';
          colInp.value = d.colour || '';
          if (d.colourHex) { hexInp.value = d.colourHex; hexTxt.value = d.colourHex.toUpperCase(); }
          mb.querySelector('#pm-cat').value = d.categoryId || '';
          mb.querySelector('#pm-brand').value = d.brandId || '';
          mb.querySelector('#pm-price').value = d.price ?? '';
          mb.querySelector('#pm-cost').value = d.cost ?? '';
          mb.querySelector('#pm-slug').value = d.slug || '';
          mb.querySelector('#pm-desc').value = d.description || '';
          mb.querySelector('#pm-fabric').value = d.fabric || '';
          mb.querySelector('#pm-fit').value = d.fit || '';
          mb.querySelector('#pm-tags').value = d.tags || '';
          mb.querySelector('#pm-seo-title').value = d.seoTitle || '';
          mb.querySelector('#pm-seo-desc').value = d.seoDescription || '';
          if (d.sizeSystem) mb.querySelector('#pm-size-sys').value = d.sizeSystem;
          if (d.active !== undefined) mb.querySelector('#pm-active').checked = !!d.active;
          if (d.featured !== undefined) mb.querySelector('#pm-featured').checked = !!d.featured;
          if (Array.isArray(d.images)) { images = [...d.images]; renderImgs(); }
          if (Array.isArray(d.sizeRows)) { sizeRows = d.sizeRows.map(x => ({ ...x })); renderSizes(); }
          syncSwatches();
        }
      });

      mf.querySelector('#pm-cancel').onclick = app.closeModal;
      mf.querySelector('#pm-save').onclick = async (e) => {
        await app.withBtnLoading(e.currentTarget, async () => {
          const title = mb.querySelector('#pm-title').value.trim();
          const styleCode = mb.querySelector('#pm-style').value.trim().toUpperCase();
          const colour = colInp.value.trim();
          const categoryId = mb.querySelector('#pm-cat').value;
          const price = Number(mb.querySelector('#pm-price').value);
          const costRaw = mb.querySelector('#pm-cost').value;
          const costPrice = costRaw === '' ? 0 : Math.max(0, Number(costRaw));

          if (!title || !styleCode || !colour || !categoryId || !Number.isFinite(price) || price < 0) {
            return app.toast('Fill required fields: Title, Style Code, Colour, Category, and valid Price.', 'warning');
          }

          const orderedRows = [...sizeRows].sort((a, b) => sizeRank(a.size) - sizeRank(b.size));
          const sizeStock = {}, sizeSkus = {}, reorderLevels = {}, sizeBarcodes = {};
          const seenInForm = new Set();
          const otherSkus = new Set();
          state.cache.products.forEach(p => {
            if (isEdit && p.id === existing.id) return;
            Object.values(p.sizeSkus || {}).forEach(s => { if (s) otherSkus.add(String(s).toUpperCase()); });
          });

          for (const r of orderedRows) {
            const sz = r.size.trim().toUpperCase();
            if (!sz) continue;
            const sku = (r.sku.trim() || generateSku(styleCode, colour, sz)).toUpperCase();
            if (seenInForm.has(sku) || otherSkus.has(sku)) {
              return app.toast(`Duplicate SKU detected: ${sku}. Every size SKU must be unique.`, 'error');
            }
            seenInForm.add(sku);
            sizeStock[sz] = Math.max(0, Math.floor(Number(r.stock || 0)));
            sizeSkus[sz] = sku;
            reorderLevels[sz] = Math.max(0, Math.floor(Number(r.reorder ?? 5)));
            sizeBarcodes[sz] = (r.barcode.trim() || sku).toUpperCase();
          }
          if (!Object.keys(sizeStock).length) return app.toast('Add at least one size.', 'warning');

          const cat = state.cache.categories.find(c => c.id === categoryId);
          const brandId = mb.querySelector('#pm-brand').value;
          const brand = state.cache.brands.find(b => b.id === brandId);
          const totalStock = Object.values(sizeStock).reduce((s, n) => s + n, 0);
          const slug = mb.querySelector('#pm-slug').value.trim() || slugify(`${title} ${colour}`);
          const cleanColour = colour.toUpperCase().replace(/[^A-Z0-9]/g, '');

          const payload = {
            title, styleCode, colour, colourHex: hexInp.value,
            categoryId, categoryName: cat?.name || '', category: cat?.name || '',
            brandId: brandId || '', brandName: brand?.name || '', brand: brand?.name || '',
            description: mb.querySelector('#pm-desc').value.trim(),
            images: images.slice(0, 5),
            price,
            sizeSystem: mb.querySelector('#pm-size-sys').value,
            sizeStock, sizeSkus, sizeBarcodes, reorderLevels,
            skuPrefix: `${styleCode}${cleanColour}`,
            totalStock, inStock: totalStock > 0,
            fabric: mb.querySelector('#pm-fabric').value.trim(),
            fit: mb.querySelector('#pm-fit').value.trim(),
            tags: mb.querySelector('#pm-tags').value.split(',').map(t => t.trim()).filter(Boolean),
            slug,
            seoTitle: mb.querySelector('#pm-seo-title').value.trim(),
            seoDescription: mb.querySelector('#pm-seo-desc').value.trim(),
            active: mb.querySelector('#pm-active').checked,
            featured: mb.querySelector('#pm-featured').checked,
            updatedAt: serverTimestamp(),
            updatedAtMs: Date.now()
          };

          try {
            const prodId = isEdit ? existing.id : doc(collection(db, COLLECTIONS.products)).id;
            if (isEdit) await updateDoc(doc(db, COLLECTIONS.products, prodId), payload);
            else {
              payload.createdAt = serverTimestamp();
              payload.createdAtMs = Date.now();
              await setDoc(doc(db, COLLECTIONS.products, prodId), payload);
            }
            await setDoc(doc(db, COLLECTIONS.productPrivate, prodId), { costPrice, updatedAt: serverTimestamp() }, { merge: true });
            draftCtl?.clear();
            await app.log(isEdit ? 'PRODUCT_UPDATED' : 'PRODUCT_CREATED', 'product', prodId, `${title} (${styleCode} · ${colour})`, null, { price, styleCode, colour, totalStock });
            await app.refresh(['products', 'productPrivate']);
            app.closeModal();
            app.toast(isEdit ? 'Product updated.' : 'Product created.', 'success');
            onSaved();
          } catch (err) { app.toast(friendlyFirebaseError(err), 'error'); }
        }, isEdit ? 'Saving…' : 'Creating…');
      };
    },
    onClose: () => draftCtl?.destroy()
  });
}

// ============================================================================
// 2. SKU & BARCODE MANAGEMENT (Compact 1-Row-Per-Product Table + Drawer)
// ============================================================================
let skuSearch = '';
let skuPage = 1;

export async function renderSkus(root, { app }) {
  const { state, fmtMoney, getCostPrice } = app;
  const allRows = buildSkuRows(state.cache.products, getCostPrice);
  const duplicates = findDuplicateSkus(state.cache.products);
  const q = skuSearch.trim().toLowerCase();

  // Build 1 row per individual product (no styleCode grouping)
  const prodRows = state.cache.products.map(p => {
    const pSkus = allRows.filter(r => r.productId === p.id);
    const totalUnits = pSkus.reduce((s, r) => s + r.qty, 0);
    return {
      product: p,
      productId: p.id,
      styleCode: (p.styleCode || 'UNASSIGNED').toUpperCase(),
      title: p.title || 'Untitled Product',
      colour: p.colour || 'Standard',
      colourHex: p.colourHex || '#141619',
      category: p.categoryName || p.category || '—',
      image: safeUrl((p.images || [])[0] || ''),
      price: Number(p.price || 0),
      skuCount: pSkus.length,
      totalUnits,
      skus: pSkus
    };
  }).filter(pr => {
    if (!q) return true;
    const hay = [pr.styleCode, pr.title, pr.colour, pr.category, ...pr.skus.map(s => `${s.sku} ${s.barcode} ${s.size}`)].join(' ').toLowerCase();
    return hay.includes(q);
  }).sort((a, b) => compareAlphaNum(a.styleCode, b.styleCode) || compareAlphaNum(a.title, b.title));
  const skuPg = paginate(prodRows, skuPage);
  skuPage = skuPg.page;
  const pagedSkuRows = skuPg.rows;

  const openProductSkuDrawer = (productId) => {
    const p = state.cache.products.find(x => x.id === productId);
    if (!p) return;
    const pSkus = buildSkuRows([p], getCostPrice);
    const sc = (p.styleCode || 'UNASSIGNED').toUpperCase();
    const totalUnits = pSkus.reduce((s, r) => s + r.qty, 0);

    app.openDrawer({
      title: `SKUs & Barcodes — ${p.title || 'Product'}`,
      subtitle: `${sc} · ${p.colour || 'Standard'} · ${pSkus.length} SKU(s) · ${fmtNum(totalUnits)} unit(s)`,
      size: 'lg',
      body: `
        <div class="kv-grid mb-4">
          <div><span>Style Code</span><span class="style-code-badge">${esc(sc)}</span></div>
          <div><span>Colour</span><span class="swatch" style="background:${esc(p.colourHex || '#141619')}"></span>${esc(p.colour || 'Standard')}</div>
          <div><span>Price</span><strong class="tabular">${esc(fmtMoney(p.price || 0))}</strong></div>
          <div><span>Total Stock</span><strong>${fmtNum(totalUnits)} unit(s)</strong></div>
        </div>
        <div class="panel">
          <div class="panel-header"><h3>Size SKUs &amp; Code 128B Barcodes (XS → 3XL)</h3></div>
          <div class="table-wrap">
            <table class="data-table compact">
              <thead><tr><th>Style Code</th><th>Size</th><th>SKU</th><th>Barcode</th><th class="num">Stock</th><th class="num">Price</th><th class="text-right">Print</th></tr></thead>
              <tbody>
                ${pSkus.length ? pSkus.map(r => `
                  <tr>
                    <td><span class="style-code-badge">${esc(r.styleCode)}</span></td>
                    <td><span class="size-pill ${r.qty <= 0 ? 'out' : (r.qty <= r.reorder ? 'low' : 'ok')}">${esc(r.size)}</span></td>
                    <td class="mono fw-600 text-xs">${esc(r.sku)}</td>
                    <td style="width:165px">${renderCode128Svg(r.barcode, 28)}</td>
                    <td class="num"><span class="badge ${r.qty <= 0 ? 'badge-danger' : (r.qty <= r.reorder ? 'badge-warning' : 'badge-success')}">${r.qty}</span></td>
                    <td class="num">${esc(fmtMoney(r.price))}</td>
                    <td class="text-right"><button type="button" class="btn btn-sm btn-secondary" data-sku-print="${esc(r.size)}">${icon('printer', 12)} Label</button></td>
                  </tr>`).join('') : `<tr><td colspan="7" class="text-center text-muted" style="padding:14px">No SKUs configured.</td></tr>`}
              </tbody>
            </table>
          </div>
        </div>
      `,
      footer: `
        <button type="button" class="btn btn-secondary" id="skud-edit">${icon('edit', 14)} Edit Product</button>
        <button type="button" class="btn btn-primary" id="skud-print-all">${icon('printer', 14)} Print All Labels</button>
      `,
      onMount: (body, footer) => {
        body.querySelectorAll('[data-sku-print]').forEach(btn => {
          btn.onclick = () => {
            const item = pSkus.find(r => r.size === btn.dataset.skuPrint);
            if (item) triggerPrintHtml(`<div class="print-doc"><div class="barcode-sheet">${renderBarcodeLabel(item, app)}</div></div>`);
          };
        });
        footer.querySelector('#skud-print-all').onclick = () => {
          if (!pSkus.length) return app.toast('No SKUs to print.', 'warning');
          triggerPrintHtml(`<div class="print-doc"><div class="barcode-sheet">${pSkus.map(it => renderBarcodeLabel(it, app)).join('')}</div></div>`);
        };
        footer.querySelector('#skud-edit').onclick = () => {
          app.closeDrawer();
          openProductModal(p, app, () => renderSkus(root, { app }));
        };
      }
    });
  };

  root.innerHTML = `
    <div class="view-header">
      <div class="view-header-meta"><h2>SKUs &amp; Barcodes</h2><p>${allRows.length} unique size-level SKUs across ${state.cache.products.length} product(s) · Click a row to view XS → 3XL SKUs &amp; Code 128B barcodes.</p></div>
      <div class="btn-row">
        <button class="btn btn-secondary" id="sku-scan-btn">${icon('camera', 15)} Scan Barcode</button>
        <button class="btn btn-primary" id="sku-print-sheet">${icon('printer', 15)} Print Label Sheet</button>
      </div>
    </div>

    ${duplicates.length ? `<div class="alert alert-danger"><strong>Duplicate SKU Alert:</strong> ${duplicates.map(([k, list]) => `<code class="mono">${esc(k)}</code> (${list.length} occurrences)`).join(', ')} — edit products to ensure uniqueness.</div>` : `<div class="alert alert-success">All ${allRows.length} size-level SKUs are unique across the catalog.</div>`}

    <div class="panel mb-3">
      <div class="toolbar" style="border-radius:var(--radius);border-bottom:0">
        <div class="search-field">${icon('search', 14)}<input id="sku-search" type="search" placeholder="Scan or type style code, product, SKU, barcode…" value="${esc(skuSearch)}" /></div>
        <span class="text-xs text-muted">Tip: USB barcode scanners work directly in this search box (press Enter to lookup).</span>
      </div>
    </div>

    <div class="panel">
      <div class="table-wrap desktop-only-table">
        <table class="data-table">
          <thead><tr><th>Style Code</th><th>Product</th><th>Colour</th><th>Category</th><th class="num">SKUs</th><th class="num">Total Stock</th><th class="num">Price</th><th class="text-right" style="width:52px"></th></tr></thead>
          <tbody>
            ${pagedSkuRows.length ? pagedSkuRows.map(pr => `
              <tr class="clickable-row" data-skurow="${esc(pr.productId)}" style="cursor:pointer">
                <td><span class="style-code-badge">${esc(pr.styleCode)}</span></td>
                <td>
                  <div class="cell-product">
                    ${pr.image ? `<img class="thumb" src="${esc(pr.image)}" alt="${esc(pr.title)}" />` : `<div class="thumb-placeholder">IMG</div>`}
                    <span class="fw-600 clickable-title clamp-2" title="${esc(pr.title)}">${esc(pr.title)}</span>
                  </div>
                </td>
                <td class="text-sm"><span class="swatch" style="background:${esc(pr.colourHex)}"></span>${esc(pr.colour)}</td>
                <td class="text-sm">${esc(pr.category)}</td>
                <td class="num fw-600">${pr.skuCount}</td>
                <td class="num"><span class="badge ${pr.totalUnits <= 0 ? 'badge-danger' : (pr.totalUnits <= 10 ? 'badge-warning' : 'badge-success')}">${fmtNum(pr.totalUnits)}</span></td>
                <td class="num fw-600">${esc(fmtMoney(pr.price))}</td>
                <td class="text-right">${app.renderKebabTrigger(`skup:${pr.productId}`)}</td>
              </tr>`).join('') : `<tr><td colspan="8"><div class="empty-state"><strong>No matching products / SKUs</strong></div></td></tr>`}
          </tbody>
        </table>
      </div>
      <div class="mobile-card-list">
        ${pagedSkuRows.length ? pagedSkuRows.map(pr => `
          <div class="mobile-entity-card" data-skurow="${esc(pr.productId)}" style="cursor:pointer">
            <div class="mec-head">
              <div class="mec-head-left">
                ${pr.image ? `<img class="mec-thumb" src="${esc(pr.image)}" alt="${esc(pr.title)}" />` : `<div class="mec-thumb-placeholder">IMG</div>`}
                <div class="mec-title-wrap">
                  <div class="mec-badges" style="margin-bottom:2px"><span class="style-code-badge">${esc(pr.styleCode)}</span></div>
                  <strong class="clamp-2 text-sm">${esc(pr.title)}</strong>
                  <span class="text-xs text-muted">${esc(pr.category)}</span>
                </div>
              </div>
              <div class="mec-head-right">${app.renderKebabTrigger(`skup:${pr.productId}`)}</div>
            </div>
            <div class="mec-meta-row">
              <span><span class="swatch" style="background:${esc(pr.colourHex)}"></span>${esc(pr.colour)}</span>
              <strong class="tabular text-sm">${esc(fmtMoney(pr.price))}</strong>
            </div>
            <div class="mec-badges">
              <span class="badge">${pr.skuCount} SKU(s)</span>
              <span class="badge ${pr.totalUnits <= 0 ? 'badge-danger' : (pr.totalUnits <= 10 ? 'badge-warning' : 'badge-success')}">${fmtNum(pr.totalUnits)} units</span>
            </div>
          </div>`).join('') : `<div class="empty-state"><strong>No matching products / SKUs</strong></div>`}
      </div>
      ${renderPaginationBar('sku', skuPg, 'product(s)')}
    </div>
  `;

  const searchInp = root.querySelector('#sku-search');
  searchInp.oninput = debounce((e) => { skuSearch = e.target.value; skuPage = 1; renderSkus(root, { app }); }, 200);
  bindPagination(root, 'sku', () => skuPage, (p) => { skuPage = p; }, () => renderSkus(root, { app }));
  searchInp.onkeydown = (e) => {
    if (e.key === 'Enter') {
      const term = searchInp.value.trim().toUpperCase();
      const match = allRows.find(r => r.sku.toUpperCase() === term || r.barcode.toUpperCase() === term);
      if (match) {
        app.toast(`Found: ${match.productTitle} (${match.colour} · ${match.size}) — Stock: ${match.qty}`, 'success', 4500);
        openProductSkuDrawer(match.productId);
      } else if (term) app.toast(`No SKU/barcode found for "${term}"`, 'warning');
    }
  };

  root.querySelectorAll('[data-skurow]').forEach(tr => tr.onclick = (e) => {
    if (e.target.closest('.kebab-btn') || e.target.closest('.kebab-menu') || e.target.closest('button')) return;
    openProductSkuDrawer(tr.dataset.skurow);
  });

  app.bindKebabMenus(root, (key) => {
    const prodId = key.replace('skup:', '');
    const p = state.cache.products.find(x => x.id === prodId);
    if (!p) return [];
    const pSkus = buildSkuRows([p], getCostPrice);
    return [
      { label: 'View SKUs & Barcodes', icon: 'eye', onClick: () => openProductSkuDrawer(p.id) },
      { label: 'Print Product Labels', icon: 'printer', onClick: () => triggerPrintHtml(`<div class="print-doc"><div class="barcode-sheet">${pSkus.map(it => renderBarcodeLabel(it, app)).join('')}</div></div>`) },
      { label: 'Edit Product', icon: 'edit', onClick: () => openProductModal(p, app, () => renderSkus(root, { app })) }
    ];
  });

  root.querySelector('#sku-print-sheet').onclick = () => {
    const subset = prodRows.flatMap(pr => pr.skus).slice(0, 60);
    if (!subset.length) return app.toast('No SKUs to print.', 'warning');
    triggerPrintHtml(`<div class="print-doc"><div class="barcode-sheet">${subset.map(it => renderBarcodeLabel(it, app)).join('')}</div></div>`);
  };

  root.querySelector('#sku-scan-btn').onclick = () => {
    let stream = null;
    app.openModal({
      title: 'Barcode Scanner',
      subtitle: 'Uses native camera BarcodeDetector where supported, or enter/scan manually.',
      body: `
        <div id="scan-status" class="alert alert-info">Initializing camera…</div>
        <video id="scan-video" class="scanner-video hidden" autoplay playsinline muted></video>
        <div class="field mt-3"><label>Manual / USB Scanner Input</label><input id="scan-manual" type="text" placeholder="Scan or paste SKU barcode…" /></div>
      `,
      footer: `<button class="btn btn-primary" id="scan-lookup">Lookup SKU</button>`,
      onMount: async (mb, mf) => {
        const lookup = (code) => {
          const term = String(code || '').trim().toUpperCase();
          const hit = allRows.find(r => r.barcode.toUpperCase() === term || r.sku.toUpperCase() === term);
          if (hit) {
            skuSearch = hit.sku; app.closeModal();
            app.toast(`Scanned: ${hit.productTitle} (${hit.colour}/${hit.size}) · Qty: ${hit.qty}`, 'success', 5000);
            renderSkus(root, { app }).then(() => openProductSkuDrawer(hit.productId));
          } else app.toast(`No product matches barcode "${term}"`, 'warning');
        };
        mf.querySelector('#scan-lookup').onclick = () => lookup(mb.querySelector('#scan-manual').value);
        mb.querySelector('#scan-manual').onkeydown = (e) => { if (e.key === 'Enter') lookup(e.target.value); };
        const status = mb.querySelector('#scan-status');
        if (!('BarcodeDetector' in window) || !navigator.mediaDevices?.getUserMedia) {
          status.className = 'alert alert-warning';
          status.textContent = 'Camera BarcodeDetector is not supported by this browser. Use a USB scanner or type the SKU below.';
          return;
        }
        try {
          stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' } });
          const video = mb.querySelector('#scan-video');
          video.srcObject = stream; video.classList.remove('hidden');
          status.textContent = 'Point camera at a Code 128 barcode…';
          const detector = new BarcodeDetector({ formats: ['code_128', 'ean_13', 'qr_code'] });
          const tick = async () => {
            if (!stream) return;
            try { const found = await detector.detect(video); if (found.length) { lookup(found[0].rawValue); return; } } catch {}
            requestAnimationFrame(tick);
          };
          tick();
        } catch {
          status.className = 'alert alert-warning';
          status.textContent = 'Camera access denied or unavailable. Use manual/USB barcode input below.';
        }
      },
      onClose: () => { if (stream) { stream.getTracks().forEach(t => t.stop()); stream = null; } }
    });
  };
}

// ============================================================================
// 4. CATEGORY MANAGEMENT (Kebab + Draft + Loading states)
// ============================================================================
let catPage = 1;
export async function renderCategories(root, { app }) {
  const { state } = app;
  const cats = [...state.cache.categories].sort((a, b) => compareAlphaNum(a.name, b.name));
  const catPg = paginate(cats, catPage);
  catPage = catPg.page;
  const pagedCats = catPg.rows;
  const prodCount = (id, name) => {
    const list = state.cache.products.filter(p => p.categoryId === id || p.categoryName === name);
    return { total: list.length, active: list.filter(p => p.active !== false).length, inactive: list.filter(p => p.active === false).length };
  };

  root.innerHTML = `
    <div class="view-header">
      <div class="view-header-meta"><h2>Categories</h2><p>Only active categories appear in the customer storefront.</p></div>
      <div class="btn-row">
        <button class="btn btn-secondary" id="cat-seed-btn">Seed Initial 9 Categories</button>
        <button class="btn btn-primary" id="cat-add-btn">${icon('plus', 15)} Add Category</button>
      </div>
    </div>
    <div class="panel">
      <div class="table-wrap desktop-only-table">
        <table class="data-table">
          <thead><tr><th>Order</th><th>Category</th><th>Slug</th><th class="num">Products (Act / Inact)</th><th>Status</th><th class="text-right" style="width:56px"></th></tr></thead>
          <tbody>
            ${pagedCats.length ? pagedCats.map((c, idx) => {
              const cnt = prodCount(c.id, c.name);
              return `<tr>
                <td class="mono text-xs">${c.sortOrder ?? catPg.start + idx + 1}</td>
                <td><div class="cell-product">${c.imageUrl ? `<img class="thumb sq" src="${esc(safeUrl(c.imageUrl))}" alt="${esc(c.name)}" />` : `<div class="thumb-placeholder sq">CAT</div>`}<div><strong>${esc(c.name)}</strong><div class="text-xs text-muted truncate" style="max-width:240px">${esc(c.description || '')}</div></div></div></td>
                <td class="mono text-xs">${esc(c.slug || '')}</td>
                <td class="num">${cnt.total} <span class="text-muted text-xs">(${cnt.active} / ${cnt.inactive})</span></td>
                <td><span class="badge ${c.active !== false ? 'badge-success' : 'badge-danger'}">${c.active !== false ? 'Active' : 'Inactive'}</span></td>
                <td class="text-right">${app.renderKebabTrigger(`cat:${c.id}`)}</td>
              </tr>`;
            }).join('') : `<tr><td colspan="6"><div class="empty-state"><strong>No categories configured</strong><p>Click "Seed Initial 9 Categories" to populate menswear categories.</p></div></td></tr>`}
          </tbody>
        </table>
      </div>
      <div class="mobile-card-list">
        ${pagedCats.length ? pagedCats.map((c, idx) => {
          const cnt = prodCount(c.id, c.name);
          return `
          <div class="mobile-entity-card">
            <div class="mec-head">
              <div class="mec-head-left">
                ${c.imageUrl ? `<img class="mec-thumb" style="height:46px" src="${esc(safeUrl(c.imageUrl))}" alt="${esc(c.name)}" />` : `<div class="mec-thumb-placeholder" style="height:46px">CAT</div>`}
                <div class="mec-title-wrap">
                  <strong>${esc(c.name)}</strong>
                  <span class="mono text-xs text-muted">#${c.sortOrder ?? catPg.start + idx + 1} · ${esc(c.slug || '')}</span>
                </div>
              </div>
              <div class="mec-head-right">${app.renderKebabTrigger(`cat:${c.id}`)}</div>
            </div>
            ${c.description ? `<div class="text-xs text-muted clamp-2">${esc(c.description)}</div>` : ''}
            <div class="mec-badges">
              <span class="badge ${c.active !== false ? 'badge-success' : 'badge-danger'}">${c.active !== false ? 'Active' : 'Inactive'}</span>
              <span class="badge">${cnt.total} product(s) (${cnt.active} act / ${cnt.inactive} inact)</span>
            </div>
          </div>`;
        }).join('') : `<div class="empty-state"><strong>No categories configured</strong><p>Click "Seed Initial 9 Categories" to populate menswear categories.</p></div>`}
      </div>
      ${renderPaginationBar('cat', catPg, 'category(s)')}
    </div>
  `;
  bindPagination(root, 'cat', () => catPage, (p) => { catPage = p; }, () => renderCategories(root, { app }));

  root.querySelector('#cat-seed-btn').onclick = (e) => app.withBtnLoading(e.currentTarget, async () => {
    try {
      let added = 0;
      for (const c of INITIAL_CATEGORIES) {
        if (!cats.some(x => x.slug === c.slug || x.name.toLowerCase() === c.name.toLowerCase())) {
          await setDoc(doc(db, COLLECTIONS.categories, c.slug), {
            ...c, imageUrl: '', active: true, createdAt: serverTimestamp(), updatedAt: serverTimestamp()
          });
          added++;
        }
      }
      await app.log('CATEGORIES_SEEDED', 'categories', 'initial-9', `Seeded ${added} initial categories`);
      await app.refresh(['categories']);
      app.toast(`Added ${added} initial categories.`, 'success');
      renderCategories(root, { app });
    } catch (err) { app.toast(friendlyFirebaseError(err), 'error'); }
  }, 'Seeding…');

  const openCatModal = (cat = null) => {
    const draftKey = cat ? `category:${cat.id}` : 'category:new';
    let draftCtl = null;
    app.openModal({
      title: cat ? `Edit Category — ${cat.name}` : 'Add Category',
      body: `
        <div id="ct-draft-slot"></div>
        <div style="display:flex;justify-content:flex-end;margin-bottom:6px"><span class="draft-status-pill hidden" data-draft-indicator></span></div>
        <div class="field"><label>Category Name *</label><input id="ct-name" type="text" value="${esc(cat?.name || '')}" /></div>
        <div class="form-grid">
          <div class="field"><label>Slug</label><input id="ct-slug" type="text" value="${esc(cat?.slug || '')}" placeholder="auto" /></div>
          <div class="field"><label>Sort Order</label><input id="ct-order" type="number" value="${cat?.sortOrder ?? cats.length + 1}" /></div>
        </div>
        <div class="field"><label>Category Image URL</label><input id="ct-img" type="url" value="${esc(cat?.imageUrl || '')}" /></div>
        <div class="field"><label>Description</label><textarea id="ct-desc" rows="2">${esc(cat?.description || '')}</textarea></div>
        <label class="switch"><input type="checkbox" id="ct-active" ${cat?.active !== false ? 'checked' : ''} /><span class="switch-track"></span><span>Active (Visible on Storefront)</span></label>
      `,
      footer: `<button type="button" class="btn btn-secondary" id="ct-draft" style="margin-right:auto">${icon('save', 14)} Save Draft</button><button class="btn btn-secondary" id="ct-no">Cancel</button><button class="btn btn-primary" id="ct-yes">Save Category</button>`,
      onMount: (mb, mf) => {
        draftCtl = app.attachFormDraft(mb, {
          key: draftKey, bannerHost: mb.querySelector('#ct-draft-slot'), saveBtn: mf.querySelector('#ct-draft'),
          getData: () => ({ name: mb.querySelector('#ct-name').value, slug: mb.querySelector('#ct-slug').value, order: mb.querySelector('#ct-order').value, imageUrl: mb.querySelector('#ct-img').value, desc: mb.querySelector('#ct-desc').value, active: mb.querySelector('#ct-active').checked }),
          applyData: (d) => { mb.querySelector('#ct-name').value = d.name || ''; mb.querySelector('#ct-slug').value = d.slug || ''; mb.querySelector('#ct-order').value = d.order ?? 1; mb.querySelector('#ct-img').value = d.imageUrl || ''; mb.querySelector('#ct-desc').value = d.desc || ''; mb.querySelector('#ct-active').checked = d.active !== false; }
        });
        mf.querySelector('#ct-no').onclick = app.closeModal;
        mf.querySelector('#ct-yes').onclick = (e) => app.withBtnLoading(e.currentTarget, async () => {
          const name = mb.querySelector('#ct-name').value.trim();
          if (!name) return app.toast('Name is required.', 'warning');
          const slug = mb.querySelector('#ct-slug').value.trim() || slugify(name);
          const payload = {
            name, slug, sortOrder: Number(mb.querySelector('#ct-order').value || 1),
            imageUrl: mb.querySelector('#ct-img').value.trim(),
            description: mb.querySelector('#ct-desc').value.trim(),
            active: mb.querySelector('#ct-active').checked,
            updatedAt: serverTimestamp()
          };
          try {
            if (cat) await updateDoc(doc(db, COLLECTIONS.categories, cat.id), payload);
            else await setDoc(doc(db, COLLECTIONS.categories, slug), { ...payload, createdAt: serverTimestamp() });
            draftCtl?.clear();
            await app.log(cat ? 'CATEGORY_UPDATED' : 'CATEGORY_CREATED', 'category', slug, name);
            await app.refresh(['categories']);
            app.closeModal(); app.toast('Category saved.', 'success');
            renderCategories(root, { app });
          } catch (err) { app.toast(friendlyFirebaseError(err), 'error'); }
        }, 'Saving…');
      },
      onClose: () => draftCtl?.destroy()
    });
  };

  root.querySelector('#cat-add-btn').onclick = () => openCatModal(null);

  app.bindKebabMenus(root, (key) => {
    const id = key.replace('cat:', '');
    const idx = cats.findIndex(x => x.id === id);
    const c = cats[idx];
    if (!c) return [];
    const move = async (dir) => {
      const swap = idx + dir;
      if (swap < 0 || swap >= cats.length) return;
      await updateDoc(doc(db, COLLECTIONS.categories, cats[idx].id), { sortOrder: swap + 1 });
      await updateDoc(doc(db, COLLECTIONS.categories, cats[swap].id), { sortOrder: idx + 1 });
      await app.refresh(['categories']); renderCategories(root, { app });
    };
    return [
      { label: 'Edit Category', icon: 'edit', onClick: () => openCatModal(c) },
      { label: 'Move Up', icon: 'arrowUp', disabled: idx === 0, onClick: () => move(-1) },
      { label: 'Move Down', icon: 'arrowDown', disabled: idx === cats.length - 1, onClick: () => move(1) },
      { label: c.active !== false ? 'Deactivate' : 'Activate', icon: 'check', onClick: async () => { await updateDoc(doc(db, COLLECTIONS.categories, c.id), { active: !(c.active !== false) }); await app.refresh(['categories']); renderCategories(root, { app }); } },
      { separator: true },
      {
        label: 'Delete Category', icon: 'trash', variant: 'danger',
        onClick: async () => {
          const used = state.cache.products.filter(p => p.categoryId === c.id || p.categoryName === c.name);
          if (used.length) {
            const others = cats.filter(x => x.id !== c.id);
            if (!others.length) return app.toast('Cannot delete the only category containing products.', 'error');
            return app.openModal({
              title: `Cannot Delete "${c.name}" Directly`,
              body: `<p><strong>${used.length}</strong> product(s) still belong to this category. Reassign them before deleting:</p>
                <div class="field"><label>Reassign Products To</label><select id="re-cat">${others.map(o => `<option value="${esc(o.id)}">${esc(o.name)}</option>`).join('')}</select></div>`,
              footer: `<button class="btn btn-secondary" id="re-no">Cancel</button><button class="btn btn-danger" id="re-yes">Reassign &amp; Delete</button>`,
              onMount: (mb, mf) => {
                mf.querySelector('#re-no').onclick = app.closeModal;
                mf.querySelector('#re-yes').onclick = (e) => app.withBtnLoading(e.currentTarget, async () => {
                  const target = others.find(o => o.id === mb.querySelector('#re-cat').value);
                  for (const p of used) await updateDoc(doc(db, COLLECTIONS.products, p.id), { categoryId: target.id, categoryName: target.name, category: target.name });
                  await deleteDoc(doc(db, COLLECTIONS.categories, c.id));
                  await app.log('CATEGORY_DELETED', 'category', c.id, `Deleted after reassigning ${used.length} products to ${target.name}`);
                  await app.refresh(['categories', 'products']);
                  app.closeModal(); app.toast('Products reassigned and category deleted.', 'success');
                  renderCategories(root, { app });
                }, 'Deleting…');
              }
            });
          }
          const ok = await app.confirmDialog({ title: 'Delete Category', message: `Delete <strong>${esc(c.name)}</strong>?`, confirmText: 'Delete', danger: true });
          if (!ok) return;
          await deleteDoc(doc(db, COLLECTIONS.categories, c.id));
          await app.log('CATEGORY_DELETED', 'category', c.id, c.name);
          await app.refresh(['categories']); renderCategories(root, { app });
        }
      }
    ];
  });
}

// ============================================================================
// 5. BRAND MANAGEMENT (With Search Bar + Kebab + Draft)
// ============================================================================
let brandSearch = '';
let brandPage = 1;

export async function renderBrands(root, { app }) {
  const { state } = app;
  const q = brandSearch.trim().toLowerCase();
  const brands = state.cache.brands.filter(b => !q || [b.name, b.description].join(' ').toLowerCase().includes(q)).sort((a, b) => compareAlphaNum(a.name, b.name));
  const brandPg = paginate(brands, brandPage);
  brandPage = brandPg.page;
  const pagedBrands = brandPg.rows;

  root.innerHTML = `
    <div class="view-header">
      <div class="view-header-meta"><h2>Brands</h2><p>${brands.length} of ${state.cache.brands.length} brand(s)</p></div>
      <button class="btn btn-primary" id="br-add-btn">${icon('plus', 15)} Add Brand</button>
    </div>
    <div class="panel">
      <div class="toolbar">
        <div class="search-field">${icon('search', 14)}<input id="br-search" type="search" placeholder="Search brand name or description…" value="${esc(brandSearch)}" /></div>
      </div>
      <div class="table-wrap desktop-only-table">
        <table class="data-table">
          <thead><tr><th>Brand</th><th>Description</th><th class="num">Products</th><th>Status</th><th class="text-right" style="width:56px"></th></tr></thead>
          <tbody>
            ${pagedBrands.length ? pagedBrands.map(b => {
              const cnt = state.cache.products.filter(p => p.brandId === b.id || p.brandName === b.name).length;
              return `<tr>
                <td><div class="cell-product">${b.logoUrl ? `<img class="thumb sq" src="${esc(safeUrl(b.logoUrl))}" alt="${esc(b.name)}" />` : `<div class="thumb-placeholder sq">BR</div>`}<strong>${esc(b.name)}</strong></div></td>
                <td class="text-sm text-muted">${esc(b.description || '—')}</td>
                <td class="num">${cnt}</td>
                <td><span class="badge ${b.active !== false ? 'badge-success' : 'badge-danger'}">${b.active !== false ? 'Active' : 'Inactive'}</span></td>
                <td class="text-right">${app.renderKebabTrigger(`brand:${b.id}`)}</td>
              </tr>`;
            }).join('') : `<tr><td colspan="5"><div class="empty-state"><strong>No matching brands</strong><p>Add your house label or adjust your search.</p></div></td></tr>`}
          </tbody>
        </table>
      </div>
      <div class="mobile-card-list">
        ${pagedBrands.length ? pagedBrands.map(b => {
          const cnt = state.cache.products.filter(p => p.brandId === b.id || p.brandName === b.name).length;
          return `
          <div class="mobile-entity-card">
            <div class="mec-head">
              <div class="mec-head-left">
                ${b.logoUrl ? `<img class="mec-thumb" style="height:46px" src="${esc(safeUrl(b.logoUrl))}" alt="${esc(b.name)}" />` : `<div class="mec-thumb-placeholder" style="height:46px">BR</div>`}
                <div class="mec-title-wrap">
                  <strong>${esc(b.name)}</strong>
                  ${b.description ? `<span class="text-xs text-muted clamp-2">${esc(b.description)}</span>` : '<span class="text-xs text-muted">No description</span>'}
                </div>
              </div>
              <div class="mec-head-right">${app.renderKebabTrigger(`brand:${b.id}`)}</div>
            </div>
            <div class="mec-badges">
              <span class="badge ${b.active !== false ? 'badge-success' : 'badge-danger'}">${b.active !== false ? 'Active' : 'Inactive'}</span>
              <span class="badge">${cnt} product(s)</span>
            </div>
          </div>`;
        }).join('') : `<div class="empty-state"><strong>No matching brands</strong><p>Add your house label or adjust your search.</p></div>`}
      </div>
      ${renderPaginationBar('br', brandPg, 'brand(s)')}
    </div>
  `;

  root.querySelector('#br-search').oninput = debounce((e) => { brandSearch = e.target.value; brandPage = 1; renderBrands(root, { app }); }, 200);
  bindPagination(root, 'br', () => brandPage, (p) => { brandPage = p; }, () => renderBrands(root, { app }));

  const openBrandModal = (b = null) => {
    const draftKey = b ? `brand:${b.id}` : 'brand:new';
    let draftCtl = null;
    app.openModal({
      title: b ? `Edit Brand — ${b.name}` : 'Add Brand',
      body: `
        <div id="br-draft-slot"></div>
        <div style="display:flex;justify-content:flex-end;margin-bottom:6px"><span class="draft-status-pill hidden" data-draft-indicator></span></div>
        <div class="field"><label>Brand Name *</label><input id="br-name" type="text" value="${esc(b?.name || '')}" /></div>
        <div class="field"><label>Logo URL</label><input id="br-logo" type="url" value="${esc(b?.logoUrl || '')}" /></div>
        <div class="field"><label>Description</label><textarea id="br-desc" rows="2">${esc(b?.description || '')}</textarea></div>
        <div class="field"><label>Sort Order</label><input id="br-ord" type="number" value="${b?.sortOrder ?? state.cache.brands.length + 1}" /></div>
        <label class="switch"><input type="checkbox" id="br-act" ${b?.active !== false ? 'checked' : ''} /><span class="switch-track"></span><span>Active</span></label>
      `,
      footer: `<button type="button" class="btn btn-secondary" id="br-draft" style="margin-right:auto">${icon('save', 14)} Save Draft</button><button class="btn btn-secondary" id="br-no">Cancel</button><button class="btn btn-primary" id="br-yes">Save Brand</button>`,
      onMount: (mb, mf) => {
        draftCtl = app.attachFormDraft(mb, {
          key: draftKey, bannerHost: mb.querySelector('#br-draft-slot'), saveBtn: mf.querySelector('#br-draft'),
          getData: () => ({ name: mb.querySelector('#br-name').value, logoUrl: mb.querySelector('#br-logo').value, description: mb.querySelector('#br-desc').value, sortOrder: mb.querySelector('#br-ord').value, active: mb.querySelector('#br-act').checked }),
          applyData: (d) => { mb.querySelector('#br-name').value = d.name || ''; mb.querySelector('#br-logo').value = d.logoUrl || ''; mb.querySelector('#br-desc').value = d.description || ''; mb.querySelector('#br-ord').value = d.sortOrder ?? 1; mb.querySelector('#br-act').checked = d.active !== false; }
        });
        mf.querySelector('#br-no').onclick = app.closeModal;
        mf.querySelector('#br-yes').onclick = (e) => app.withBtnLoading(e.currentTarget, async () => {
          const name = mb.querySelector('#br-name').value.trim();
          if (!name) return app.toast('Brand name required.', 'warning');
          const id = b ? b.id : slugify(name);
          const payload = {
            name, logoUrl: mb.querySelector('#br-logo').value.trim(),
            description: mb.querySelector('#br-desc').value.trim(),
            sortOrder: Number(mb.querySelector('#br-ord').value || 1),
            active: mb.querySelector('#br-act').checked, updatedAt: serverTimestamp()
          };
          try {
            if (b) await updateDoc(doc(db, COLLECTIONS.brands, id), payload);
            else await setDoc(doc(db, COLLECTIONS.brands, id), { ...payload, createdAt: serverTimestamp() });
            draftCtl?.clear();
            await app.log(b ? 'BRAND_UPDATED' : 'BRAND_CREATED', 'brand', id, name);
            await app.refresh(['brands']);
            app.closeModal(); app.toast('Brand saved.', 'success'); renderBrands(root, { app });
          } catch (err) { app.toast(friendlyFirebaseError(err), 'error'); }
        }, 'Saving…');
      },
      onClose: () => draftCtl?.destroy()
    });
  };
  root.querySelector('#br-add-btn').onclick = () => openBrandModal(null);

  app.bindKebabMenus(root, (key) => {
    const b = state.cache.brands.find(x => x.id === key.replace('brand:', ''));
    if (!b) return [];
    return [
      { label: 'Edit Brand', icon: 'edit', onClick: () => openBrandModal(b) },
      { label: b.active !== false ? 'Deactivate' : 'Activate', icon: 'check', onClick: async () => { await updateDoc(doc(db, COLLECTIONS.brands, b.id), { active: !(b.active !== false) }); await app.refresh(['brands']); renderBrands(root, { app }); } },
      { separator: true },
      {
        label: 'Delete Brand', icon: 'trash', variant: 'danger',
        onClick: async () => {
          const used = state.cache.products.filter(p => p.brandId === b.id || p.brandName === b.name).length;
          if (used) return app.toast(`Cannot delete "${b.name}" — ${used} product(s) still reference it.`, 'error');
          if (!await app.confirmDialog({ title: 'Delete Brand', message: `Delete <strong>${esc(b.name)}</strong>?`, confirmText: 'Delete', danger: true })) return;
          await deleteDoc(doc(db, COLLECTIONS.brands, b.id));
          await app.log('BRAND_DELETED', 'brand', b.id, b.name);
          await app.refresh(['brands']); renderBrands(root, { app });
        }
      }
    ];
  });
}

// ============================================================================
// 6. INVENTORY & STOCK LOGS (Compact 1-Row-Per-Product Ledger + Drawer)
// ============================================================================
let invTab = 'stock';
let invSearch = '';
let invPage = 1;

export async function renderInventory(root, { app }) {
  const { state, fmtMoney, getCostPrice } = app;
  const prodById = Object.fromEntries(state.cache.products.map(p => [p.id, p]));
  const rows = buildSkuRows(state.cache.products, getCostPrice);
  const q = invSearch.trim().toLowerCase();
  const filteredRows = rows.filter(r => !q || [r.productTitle, r.styleCode, r.sku, r.colour, r.category, r.size].join(' ').toLowerCase().includes(q));
  const alertRows = filteredRows.filter(r => r.qty <= r.reorder).sort((a, b) => compareAlphaNum(a.styleCode, b.styleCode) || sizeRank(a.size) - sizeRank(b.size) || compareAlphaNum(a.sku, b.sku));
  const allAlertsCount = rows.filter(r => r.qty <= r.reorder).length;

  // Build 1 row per individual product (no styleCode grouping)
  const prodSummaries = state.cache.products.map(p => {
    const pRows = rows.filter(r => r.productId === p.id);
    const totalUnits = pRows.reduce((s, r) => s + r.qty, 0);
    const totalVal = pRows.reduce((s, r) => s + r.stockValue, 0);
    const lowCnt = pRows.filter(r => r.qty <= r.reorder).length;
    const outCnt = pRows.filter(r => r.qty <= 0).length;
    return {
      product: p,
      productId: p.id,
      styleCode: (p.styleCode || 'UNASSIGNED').toUpperCase(),
      title: p.title || 'Untitled Product',
      colour: p.colour || 'Standard',
      colourHex: p.colourHex || '#141619',
      category: p.categoryName || p.category || '—',
      image: safeUrl((p.images || [])[0] || ''),
      sizeCount: pRows.length,
      totalUnits,
      totalVal,
      lowCnt,
      outCnt,
      updatedAt: p.updatedAt || p.updatedAtMs || null,
      rows: pRows
    };
  }).filter(s => !q || [s.title, s.styleCode, s.colour, s.category, ...s.rows.map(r => r.sku)].join(' ').toLowerCase().includes(q))
    .sort((a, b) => compareAlphaNum(a.styleCode, b.styleCode) || compareAlphaNum(a.title, b.title));

  const logs = state.cache.inventoryLogs.filter(l => {
    const sc = l.styleCode || prodById[l.productId]?.styleCode || '';
    return !q || [sc, l.productTitle, l.sku, l.reason, l.movementType, l.adminEmail].join(' ').toLowerCase().includes(q);
  });
  const invPg = paginate(invTab === 'logs' ? logs : (invTab === 'alerts' ? alertRows : prodSummaries), invPage);
  invPage = invPg.page;
  const pagedLogs = invTab === 'logs' ? invPg.rows : [];
  const pagedAlerts = invTab === 'alerts' ? invPg.rows : [];
  const pagedSummaries = invTab === 'stock' ? invPg.rows : [];

  root.innerHTML = `
    <div class="view-header">
      <div class="view-header-meta"><h2>Inventory &amp; Stock Logs</h2><p>Compact 1-row-per-product Stock Ledger — click a product row to manage size-level stock (XS → 3XL). Every change writes an immutable <code>inventory_logs</code> entry.</p></div>
      <div class="btn-row"><button class="btn btn-secondary" id="inv-export">${icon('download', 15)} Export CSV</button></div>
    </div>

    <div class="tabs">
      <button class="tab-btn ${invTab === 'stock' ? 'active' : ''}" data-itab="stock">Stock Ledger <span class="tab-count">${state.cache.products.length}</span></button>
      <button class="tab-btn ${invTab === 'alerts' ? 'active' : ''}" data-itab="alerts">Low / Out Alerts <span class="tab-count">${allAlertsCount}</span></button>
      <button class="tab-btn ${invTab === 'logs' ? 'active' : ''}" data-itab="logs">Movement History <span class="tab-count">${state.cache.inventoryLogs.length}</span></button>
    </div>

    <div class="panel mb-3">
      <div class="toolbar" style="border-radius:var(--radius);border-bottom:0">
        <div class="search-field">${icon('search', 14)}<input id="inv-search" type="search" placeholder="Search style code, product, SKU, colour, reason…" value="${esc(invSearch)}" /></div>
      </div>
    </div>

    ${invTab === 'logs' ? `
      <div class="panel">
        <div class="table-wrap desktop-only-table">
          <table class="data-table">
            <thead><tr><th>Style Code</th><th>Timestamp</th><th>Type</th><th>Product / SKU</th><th>Size</th><th class="num">Prev</th><th class="num">Change</th><th class="num">New</th><th>Reason / Admin</th></tr></thead>
            <tbody>
              ${pagedLogs.length ? pagedLogs.map(l => {
                const sc = (l.styleCode || prodById[l.productId]?.styleCode || '—').toUpperCase();
                return `
                <tr>
                  <td><span class="style-code-badge">${esc(sc)}</span></td>
                  <td class="text-xs">${esc(fmtDate(l.createdAtMs || l.timestamp, true))}</td>
                  <td><span class="badge ${l.change > 0 ? 'badge-success' : 'badge-warning'}">${esc(l.movementType)}</span></td>
                  <td><div class="fw-600 text-sm clamp-2" title="${esc(l.productTitle)}">${esc(l.productTitle)}</div><div class="mono text-xs text-muted">${esc(l.sku)}</div></td>
                  <td><span class="size-pill">${esc(l.size)}</span></td>
                  <td class="num">${l.previousStock}</td>
                  <td class="num fw-600 ${l.change > 0 ? 'text-success' : 'text-danger'}">${l.change > 0 ? '+' : ''}${l.change}</td>
                  <td class="num fw-600">${l.newStock}</td>
                  <td class="text-xs">${esc(l.reason)}<div class="text-muted">${esc(l.adminEmail || l.adminName || '')}${l.relatedRef ? ` · Ref: ${esc(l.relatedRef)}` : ''}</div></td>
                </tr>`;
              }).join('') : `<tr><td colspan="9"><div class="empty-state"><strong>No stock movements recorded yet</strong></div></td></tr>`}
            </tbody>
          </table>
        </div>
        <div class="mobile-card-list">
          ${pagedLogs.length ? pagedLogs.map(l => {
            const sc = (l.styleCode || prodById[l.productId]?.styleCode || '—').toUpperCase();
            return `
            <div class="mobile-entity-card">
              <div class="mec-head">
                <div class="mec-title-wrap">
                  <div class="mec-badges" style="margin-bottom:2px">
                    <span class="style-code-badge">${esc(sc)}</span>
                    <span class="size-pill">${esc(l.size)}</span>
                    <span class="badge ${l.change > 0 ? 'badge-success' : 'badge-warning'}">${esc(l.movementType)}</span>
                  </div>
                  <strong class="clamp-2 text-sm">${esc(l.productTitle)}</strong>
                  <span class="mono text-xs text-muted">${esc(l.sku)}</span>
                </div>
                <strong class="tabular text-sm ${l.change > 0 ? 'text-success' : 'text-danger'}">${l.change > 0 ? '+' : ''}${l.change}</strong>
              </div>
              <div class="mec-meta-row text-xs text-muted">
                <span>${l.previousStock} → <strong class="text-ink">${l.newStock}</strong></span>
                <span>${esc(fmtDate(l.createdAtMs || l.timestamp, true))}</span>
              </div>
              <div class="text-xs text-muted">${esc(l.reason)}${l.adminEmail || l.adminName ? ` · ${esc(l.adminEmail || l.adminName)}` : ''}${l.relatedRef ? ` · Ref: ${esc(l.relatedRef)}` : ''}</div>
            </div>`;
          }).join('') : `<div class="empty-state"><strong>No stock movements recorded yet</strong></div>`}
        </div>
        ${renderPaginationBar('inv', invPg, 'log entry(s)')}
      </div>
    ` : invTab === 'alerts' ? `
      <div class="panel">
        <div class="table-wrap desktop-only-table">
          <table class="data-table">
            <thead><tr><th>Style Code</th><th>Product</th><th>SKU</th><th>Colour</th><th>Size</th><th class="num">Stock</th><th class="num">Reorder</th><th class="num">Cost</th><th class="num">Value</th><th class="text-right" style="width:52px"></th></tr></thead>
            <tbody>
              ${pagedAlerts.length ? pagedAlerts.map(r => `
                <tr>
                  <td><span class="style-code-badge">${esc(r.styleCode)}</span></td>
                  <td><span class="fw-600 clickable-title clamp-2" title="${esc(r.productTitle)}" data-iview="${esc(r.productId)}">${esc(r.productTitle)}</span></td>
                  <td class="mono text-xs">${esc(r.sku)}</td>
                  <td class="text-sm"><span class="swatch" style="background:${esc(r.colourHex)}"></span>${esc(r.colour)}</td>
                  <td><span class="size-pill ${r.qty <= 0 ? 'out' : 'low'}">${esc(r.size)}</span></td>
                  <td class="num"><span class="badge ${r.qty <= 0 ? 'badge-danger' : 'badge-warning'}">${r.qty}</span></td>
                  <td class="num text-muted">${r.reorder}</td>
                  <td class="num text-sm">${esc(fmtMoney(r.cost))}</td>
                  <td class="num fw-600">${esc(fmtMoney(r.stockValue))}</td>
                  <td class="text-right">${app.renderKebabTrigger(`inv:${r.productId}::${r.size}`)}</td>
                </tr>`).join('') : `<tr><td colspan="10"><div class="empty-state"><strong>No low-stock alerts!</strong><p>All sizes are currently above their reorder levels.</p></div></td></tr>`}
            </tbody>
          </table>
        </div>
        <div class="mobile-card-list">
          ${pagedAlerts.length ? pagedAlerts.map(r => `
            <div class="mobile-entity-card">
              <div class="mec-head">
                <div class="mec-title-wrap">
                  <div class="mec-badges" style="margin-bottom:2px">
                    <span class="style-code-badge">${esc(r.styleCode)}</span>
                    <span class="size-pill ${r.qty <= 0 ? 'out' : 'low'}">${esc(r.size)}</span>
                  </div>
                  <strong class="clamp-2 clickable-title text-sm" data-iview="${esc(r.productId)}">${esc(r.productTitle)}</strong>
                  <span class="mono text-xs text-muted">${esc(r.sku)}</span>
                </div>
                <div class="mec-head-right">${app.renderKebabTrigger(`inv:${r.productId}::${r.size}`)}</div>
              </div>
              <div class="mec-meta-row text-xs">
                <span><span class="swatch" style="background:${esc(r.colourHex)}"></span>${esc(r.colour)}</span>
                <span class="tabular">Val: <strong>${esc(fmtMoney(r.stockValue))}</strong></span>
              </div>
              <div class="mec-badges">
                <span class="badge ${r.qty <= 0 ? 'badge-danger' : 'badge-warning'}">Stock: ${r.qty}</span>
                <span class="badge">Reorder: ${r.reorder}</span>
              </div>
            </div>`).join('') : `<div class="empty-state"><strong>No low-stock alerts!</strong><p>All sizes are currently above their reorder levels.</p></div>`}
        </div>
        ${renderPaginationBar('inv', invPg, 'alert(s)')}
      </div>
    ` : `
      <div class="panel">
        <div class="table-wrap desktop-only-table">
          <table class="data-table">
            <thead><tr><th>Style Code</th><th>Product</th><th>Colour</th><th>Category</th><th class="num">Sizes</th><th class="num">Total Stock</th><th>Alerts</th><th class="num">Stock Value</th><th>Updated</th><th class="text-right" style="width:52px"></th></tr></thead>
            <tbody>
              ${pagedSummaries.length ? pagedSummaries.map(s => `
                <tr class="clickable-row" data-invrow="${esc(s.productId)}" style="cursor:pointer">
                  <td><span class="style-code-badge">${esc(s.styleCode)}</span></td>
                  <td>
                    <div class="cell-product">
                      ${s.image ? `<img class="thumb" src="${esc(s.image)}" alt="${esc(s.title)}" />` : `<div class="thumb-placeholder">IMG</div>`}
                      <span class="fw-600 clickable-title clamp-2" title="${esc(s.title)}">${esc(s.title)}</span>
                    </div>
                  </td>
                  <td class="text-sm"><span class="swatch" style="background:${esc(s.colourHex)}"></span>${esc(s.colour)}</td>
                  <td class="text-sm">${esc(s.category)}</td>
                  <td class="num text-muted">${s.sizeCount}</td>
                  <td class="num"><span class="badge ${s.totalUnits <= 0 ? 'badge-danger' : (s.lowCnt > 0 ? 'badge-warning' : 'badge-success')}">${fmtNum(s.totalUnits)}</span></td>
                  <td>${s.outCnt ? `<span class="badge badge-danger">${s.outCnt} out</span>` : s.lowCnt ? `<span class="badge badge-warning">${s.lowCnt} low</span>` : `<span class="badge badge-success">OK</span>`}</td>
                  <td class="num fw-600">${esc(fmtMoney(s.totalVal))}</td>
                  <td class="text-xs text-muted">${esc(fmtDate(s.updatedAt))}</td>
                  <td class="text-right">${app.renderKebabTrigger(`invp:${s.productId}`)}</td>
                </tr>`).join('') : `<tr><td colspan="10"><div class="empty-state"><strong>No inventory rows</strong></div></td></tr>`}
            </tbody>
          </table>
        </div>
        <div class="mobile-card-list">
          ${pagedSummaries.length ? pagedSummaries.map(s => `
            <div class="mobile-entity-card" data-invrow="${esc(s.productId)}" style="cursor:pointer">
              <div class="mec-head">
                <div class="mec-head-left">
                  ${s.image ? `<img class="mec-thumb" src="${esc(s.image)}" alt="${esc(s.title)}" />` : `<div class="mec-thumb-placeholder">IMG</div>`}
                  <div class="mec-title-wrap">
                    <div class="mec-badges" style="margin-bottom:2px"><span class="style-code-badge">${esc(s.styleCode)}</span></div>
                    <strong class="clamp-2 text-sm">${esc(s.title)}</strong>
                    <span class="text-xs text-muted">${esc(s.category)} · ${s.sizeCount} size(s)</span>
                  </div>
                </div>
                <div class="mec-head-right">${app.renderKebabTrigger(`invp:${s.productId}`)}</div>
              </div>
              <div class="mec-meta-row text-xs">
                <span><span class="swatch" style="background:${esc(s.colourHex)}"></span>${esc(s.colour)}</span>
                <strong class="tabular text-sm">${esc(fmtMoney(s.totalVal))}</strong>
              </div>
              <div class="mec-badges">
                <span class="badge ${s.totalUnits <= 0 ? 'badge-danger' : (s.lowCnt > 0 ? 'badge-warning' : 'badge-success')}">${fmtNum(s.totalUnits)} units</span>
                ${s.outCnt ? `<span class="badge badge-danger">${s.outCnt} out</span>` : s.lowCnt ? `<span class="badge badge-warning">${s.lowCnt} low</span>` : `<span class="badge badge-success">OK</span>`}
              </div>
            </div>`).join('') : `<div class="empty-state"><strong>No inventory rows</strong></div>`}
        </div>
        ${renderPaginationBar('inv', invPg, 'product(s)')}
      </div>
    `}
  `;

  root.querySelectorAll('[data-itab]').forEach(b => b.onclick = () => { invTab = b.dataset.itab; invPage = 1; renderInventory(root, { app }); });
  root.querySelector('#inv-search').oninput = debounce((e) => { invSearch = e.target.value; invPage = 1; renderInventory(root, { app }); }, 200);
  bindPagination(root, 'inv', () => invPage, (p) => { invPage = p; }, () => renderInventory(root, { app }));
  root.querySelector('#inv-export').onclick = () => {
    downloadCsv('xcmen-inventory', ['styleCode', 'productTitle', 'sku', 'colour', 'category', 'size', 'qty', 'reorder', 'cost', 'stockValue'], rows);
    app.toast('Inventory exported to CSV.', 'success');
  };
  root.querySelectorAll('[data-iview]').forEach(el => el.onclick = () => openProductDetailsDrawer(el.dataset.iview, app, () => renderInventory(root, { app })));
  root.querySelectorAll('[data-invrow]').forEach(tr => tr.onclick = (e) => {
    if (e.target.closest('.kebab-btn') || e.target.closest('.kebab-menu') || e.target.closest('button')) return;
    openProductInventoryDrawer(tr.dataset.invrow, app, () => renderInventory(root, { app }));
  });

  app.bindKebabMenus(root, (key) => {
    if (key.startsWith('invp:')) {
      const productId = key.replace('invp:', '');
      return [
        { label: 'Manage Size Stock', icon: 'layers', onClick: () => openProductInventoryDrawer(productId, app, () => renderInventory(root, { app })) },
        { label: 'View Product Details', icon: 'eye', onClick: () => openProductDetailsDrawer(productId, app, () => renderInventory(root, { app })) }
      ];
    }
    const [productId, size] = key.replace('inv:', '').split('::');
    return [
      { label: `Adjust Stock (${size})`, icon: 'edit', onClick: () => openStockAdjustModal(productId, size, app, () => renderInventory(root, { app })) },
      { label: 'Manage All Sizes', icon: 'layers', onClick: () => openProductInventoryDrawer(productId, app, () => renderInventory(root, { app })) },
      { label: 'View Product Details', icon: 'eye', onClick: () => openProductDetailsDrawer(productId, app, () => renderInventory(root, { app })) }
    ];
  });
}

// ============================================================================
// 7. SUPPLIERS (With Search Bar + Kebab + Draft)
// ============================================================================
let supSearch = '';
let supPage = 1;

export async function renderSuppliers(root, { app }) {
  const { state } = app;
  const q = supSearch.trim().toLowerCase();
  const list = state.cache.suppliers.filter(s => !q || [s.name, s.contactPerson, s.phone, s.whatsapp, s.email, s.notes].join(' ').toLowerCase().includes(q)).sort((a, b) => compareAlphaNum(a.name, b.name));
  const supPg = paginate(list, supPage);
  supPage = supPg.page;
  const pagedSups = supPg.rows;

  root.innerHTML = `
    <div class="view-header">
      <div class="view-header-meta"><h2>Suppliers</h2><p>${list.length} of ${state.cache.suppliers.length} vendor(s)</p></div>
      <div class="btn-row">
        <button class="btn btn-secondary" id="sup-export">${icon('download', 15)} Export CSV</button>
        <button class="btn btn-primary" id="sup-add">${icon('plus', 15)} Add Supplier</button>
      </div>
    </div>
    <div class="panel">
      <div class="toolbar">
        <div class="search-field">${icon('search', 14)}<input id="sup-search" type="search" placeholder="Search supplier, contact, phone, email…" value="${esc(supSearch)}" /></div>
      </div>
      <div class="table-wrap desktop-only-table">
        <table class="data-table">
          <thead><tr><th>Supplier</th><th>Contact Person</th><th>Phone / WhatsApp</th><th>Email</th><th>PO Count</th><th>Status</th><th class="text-right" style="width:56px"></th></tr></thead>
          <tbody>
            ${pagedSups.length ? pagedSups.map(s => {
              const pos = state.cache.purchaseOrders.filter(po => po.supplierId === s.id).length;
              return `<tr>
                <td><strong>${esc(s.name)}</strong></td>
                <td>${esc(s.contactPerson || '—')}</td>
                <td class="text-sm">${esc(s.phone || '—')}</td>
                <td class="text-sm">${esc(s.email || '—')}</td>
                <td>${pos}</td>
                <td><span class="badge ${s.active !== false ? 'badge-success' : 'badge-danger'}">${s.active !== false ? 'Active' : 'Inactive'}</span></td>
                <td class="text-right">${app.renderKebabTrigger(`sup:${s.id}`)}</td>
              </tr>`;
            }).join('') : `<tr><td colspan="7"><div class="empty-state"><strong>No matching suppliers</strong></div></td></tr>`}
          </tbody>
        </table>
      </div>
      <div class="mobile-card-list">
        ${pagedSups.length ? pagedSups.map(s => {
          const pos = state.cache.purchaseOrders.filter(po => po.supplierId === s.id).length;
          return `
          <div class="mobile-entity-card">
            <div class="mec-head">
              <div class="mec-title-wrap">
                <strong>${esc(s.name)}</strong>
                <span class="text-xs text-muted">${esc(s.contactPerson || 'No contact person')}</span>
              </div>
              <div class="mec-head-right">${app.renderKebabTrigger(`sup:${s.id}`)}</div>
            </div>
            <div class="mec-meta-row text-xs text-muted">
              <span>${esc(s.phone || s.whatsapp || 'No phone')}</span>
              <span class="truncate">${esc(s.email || '')}</span>
            </div>
            <div class="mec-badges">
              <span class="badge ${s.active !== false ? 'badge-success' : 'badge-danger'}">${s.active !== false ? 'Active' : 'Inactive'}</span>
              <span class="badge">${pos} PO(s)</span>
            </div>
          </div>`;
        }).join('') : `<div class="empty-state"><strong>No matching suppliers</strong></div>`}
      </div>
      ${renderPaginationBar('sup', supPg, 'supplier(s)')}
    </div>
  `;

  root.querySelector('#sup-search').oninput = debounce((e) => { supSearch = e.target.value; supPage = 1; renderSuppliers(root, { app }); }, 200);
  bindPagination(root, 'sup', () => supPage, (p) => { supPage = p; }, () => renderSuppliers(root, { app }));

  const openSupModal = (s = null) => {
    const draftKey = s ? `supplier:${s.id}` : 'supplier:new';
    let draftCtl = null;
    app.openModal({
      title: s ? `Edit Supplier — ${s.name}` : 'Add Supplier',
      body: `
        <div id="sp-draft-slot"></div>
        <div style="display:flex;justify-content:flex-end;margin-bottom:6px"><span class="draft-status-pill hidden" data-draft-indicator></span></div>
        <div class="form-grid">
          <div class="field col-span-2"><label>Supplier Name *</label><input id="sp-name" type="text" value="${esc(s?.name || '')}" /></div>
          <div class="field"><label>Contact Person</label><input id="sp-contact" type="text" value="${esc(s?.contactPerson || '')}" /></div>
          <div class="field"><label>Phone</label><input id="sp-phone" type="tel" value="${esc(s?.phone || '')}" /></div>
          <div class="field"><label>WhatsApp</label><input id="sp-wa" type="tel" value="${esc(s?.whatsapp || '')}" /></div>
          <div class="field"><label>Email</label><input id="sp-email" type="email" value="${esc(s?.email || '')}" /></div>
          <div class="field col-span-2"><label>Address</label><textarea id="sp-addr" rows="2">${esc(s?.address || '')}</textarea></div>
          <div class="field col-span-2"><label>Notes</label><textarea id="sp-notes" rows="2">${esc(s?.notes || '')}</textarea></div>
        </div>
        <label class="switch"><input type="checkbox" id="sp-act" ${s?.active !== false ? 'checked' : ''} /><span class="switch-track"></span><span>Active</span></label>
      `,
      footer: `<button type="button" class="btn btn-secondary" id="sp-draft" style="margin-right:auto">${icon('save', 14)} Save Draft</button><button class="btn btn-secondary" id="sp-no">Cancel</button><button class="btn btn-primary" id="sp-yes">Save Supplier</button>`,
      onMount: (mb, mf) => {
        draftCtl = app.attachFormDraft(mb, {
          key: draftKey, bannerHost: mb.querySelector('#sp-draft-slot'), saveBtn: mf.querySelector('#sp-draft'),
          getData: () => ({ name: mb.querySelector('#sp-name').value, contactPerson: mb.querySelector('#sp-contact').value, phone: mb.querySelector('#sp-phone').value, whatsapp: mb.querySelector('#sp-wa').value, email: mb.querySelector('#sp-email').value, address: mb.querySelector('#sp-addr').value, notes: mb.querySelector('#sp-notes').value, active: mb.querySelector('#sp-act').checked }),
          applyData: (d) => { mb.querySelector('#sp-name').value = d.name || ''; mb.querySelector('#sp-contact').value = d.contactPerson || ''; mb.querySelector('#sp-phone').value = d.phone || ''; mb.querySelector('#sp-wa').value = d.whatsapp || ''; mb.querySelector('#sp-email').value = d.email || ''; mb.querySelector('#sp-addr').value = d.address || ''; mb.querySelector('#sp-notes').value = d.notes || ''; mb.querySelector('#sp-act').checked = d.active !== false; }
        });
        mf.querySelector('#sp-no').onclick = app.closeModal;
        mf.querySelector('#sp-yes').onclick = (e) => app.withBtnLoading(e.currentTarget, async () => {
          const name = mb.querySelector('#sp-name').value.trim();
          if (!name) return app.toast('Supplier name required.', 'warning');
          const payload = {
            name, contactPerson: mb.querySelector('#sp-contact').value.trim(),
            phone: mb.querySelector('#sp-phone').value.trim(), whatsapp: mb.querySelector('#sp-wa').value.trim(),
            email: mb.querySelector('#sp-email').value.trim(), address: mb.querySelector('#sp-addr').value.trim(),
            notes: mb.querySelector('#sp-notes').value.trim(), active: mb.querySelector('#sp-act').checked,
            updatedAt: serverTimestamp()
          };
          try {
            if (s) await updateDoc(doc(db, COLLECTIONS.suppliers, s.id), payload);
            else await addDoc(collection(db, COLLECTIONS.suppliers), { ...payload, createdAt: serverTimestamp() });
            draftCtl?.clear();
            await app.log(s ? 'SUPPLIER_UPDATED' : 'SUPPLIER_CREATED', 'supplier', s?.id || name, name);
            await app.refresh(['suppliers']);
            app.closeModal(); app.toast('Supplier saved.', 'success'); renderSuppliers(root, { app });
          } catch (err) { app.toast(friendlyFirebaseError(err), 'error'); }
        }, 'Saving…');
      },
      onClose: () => draftCtl?.destroy()
    });
  };
  root.querySelector('#sup-add').onclick = () => openSupModal(null);
  root.querySelector('#sup-export').onclick = () => downloadCsv('xcmen-suppliers', ['id', 'name', 'contactPerson', 'phone', 'whatsapp', 'email', 'address'], list);

  app.bindKebabMenus(root, (key) => {
    const s = state.cache.suppliers.find(x => x.id === key.replace('sup:', ''));
    if (!s) return [];
    const myPos = state.cache.purchaseOrders.filter(po => po.supplierId === s.id);
    const wa = whatsappLink(s.whatsapp || s.phone, `Hi ${s.contactPerson || s.name}, reaching out from ${app.storeName()}.`);
    return [
      { label: `Purchase History (${myPos.length})`, icon: 'clipboard', onClick: () => app.openDrawer({
        title: s.name, subtitle: s.contactPerson || s.phone || s.email || '',
        body: `
          <div class="kv-grid mb-4"><div><span>Phone</span>${esc(s.phone || '—')}</div><div><span>WhatsApp</span>${esc(s.whatsapp || '—')}</div><div><span>Email</span>${esc(s.email || '—')}</div><div><span>Address</span>${esc(s.address || '—')}</div></div>
          <h3 style="margin:0 0 8px;font-size:13.5px">Purchase Orders (${myPos.length})</h3>
          ${myPos.length ? `<div class="panel"><table class="data-table compact"><tbody>${myPos.map(po => `<tr><td class="mono fw-600">${esc(po.poNumber)}</td><td>${esc(fmtDate(po.orderDate || po.createdAt))}</td><td><span class="badge ${badgeClassForStatus(po.status)}">${esc(po.status)}</span></td><td class="num">${esc(app.fmtMoney(po.totalCost || 0))}</td></tr>`).join('')}</tbody></table></div>` : `<p class="text-sm text-muted">No purchase orders linked yet.</p>`}
        `
      }) },
      { label: 'Edit Supplier', icon: 'edit', onClick: () => openSupModal(s) },
      ...(wa ? [{ label: 'WhatsApp Supplier', icon: 'message', href: wa }] : []),
      { separator: true },
      {
        label: 'Delete Supplier', icon: 'trash', variant: 'danger',
        onClick: async () => {
          if (myPos.length) return app.toast('Cannot delete supplier linked to purchase orders.', 'error');
          if (await app.confirmDialog({ title: 'Delete Supplier', message: `Delete <strong>${esc(s.name)}</strong>?`, confirmText: 'Delete', danger: true })) {
            await deleteDoc(doc(db, COLLECTIONS.suppliers, s.id));
            await app.refresh(['suppliers']); renderSuppliers(root, { app });
          }
        }
      }
    ];
  });
}

// ============================================================================
// 8. PURCHASE ORDERS (PO Details Sidebar + Searchable Picker + Kebab + Draft)
// ============================================================================
let poSearch = '';
let poPage = 1;

export async function renderPurchaseOrders(root, { app }) {
  const { state, fmtMoney } = app;
  const prodById = Object.fromEntries(state.cache.products.map(p => [p.id, p]));
  const q = poSearch.trim().toLowerCase();
  const pos = state.cache.purchaseOrders.filter(po => {
    if (!q) return true;
    const itemText = (po.items || []).map(i => `${i.styleCode || prodById[i.productId]?.styleCode || ''} ${i.productTitle} ${i.colour} ${i.size}`).join(' ');
    return [po.poNumber, po.supplierName, po.status, po.notes, itemText].join(' ').toLowerCase().includes(q);
  });
  const poPg = paginate(pos, poPage);
  poPage = poPg.page;
  const pagedPos = poPg.rows;

  root.innerHTML = `
    <div class="view-header">
      <div class="view-header-meta"><h2>Purchase Orders</h2><p>${pos.length} of ${state.cache.purchaseOrders.length} PO(s) · Click a PO # to inspect items &amp; supplier details. Inventory increases strictly on receipt.</p></div>
      <div class="btn-row">
        <button class="btn btn-secondary" id="po-export">${icon('download', 15)} Export CSV</button>
        <button class="btn btn-primary" id="po-add">${icon('plus', 15)} New Purchase Order</button>
      </div>
    </div>
    <div class="panel">
      <div class="toolbar">
        <div class="search-field">${icon('search', 14)}<input id="po-search" type="search" placeholder="Search PO #, style code, supplier, status, product…" value="${esc(poSearch)}" /></div>
      </div>
      <div class="table-wrap desktop-only-table">
        <table class="data-table">
          <thead><tr><th>PO #</th><th>Supplier</th><th>Date</th><th>Expected</th><th class="num">Units</th><th class="num">Total</th><th>Status</th><th class="text-right" style="width:56px"></th></tr></thead>
          <tbody>
            ${pagedPos.length ? pagedPos.map(po => {
              const totalOrd = (po.items || []).reduce((s, i) => s + Number(i.orderedQty || 0), 0);
              const totalRec = (po.items || []).reduce((s, i) => s + Number(i.receivedQty || 0), 0);
              return `<tr>
                <td><span class="mono fw-600 clickable-title" data-poview="${esc(po.id)}">${esc(po.poNumber || po.id.slice(0,8))}</span></td>
                <td>${esc(po.supplierName || '—')}</td>
                <td class="text-sm">${esc(fmtDate(po.orderDate || po.createdAt))}</td>
                <td class="text-sm">${esc(fmtDate(po.expectedDeliveryDate))}</td>
                <td class="num">${totalRec} / ${totalOrd}</td>
                <td class="num fw-600">${esc(fmtMoney(po.totalCost || 0))}</td>
                <td><span class="badge ${badgeClassForStatus(po.status)}">${esc(po.status || 'Draft')}</span></td>
                <td class="text-right">${app.renderKebabTrigger(`po:${po.id}`)}</td>
              </tr>`;
            }).join('') : `<tr><td colspan="8"><div class="empty-state"><strong>No matching purchase orders</strong></div></td></tr>`}
          </tbody>
        </table>
      </div>
      <div class="mobile-card-list">
        ${pagedPos.length ? pagedPos.map(po => {
          const totalOrd = (po.items || []).reduce((s, i) => s + Number(i.orderedQty || 0), 0);
          const totalRec = (po.items || []).reduce((s, i) => s + Number(i.receivedQty || 0), 0);
          return `
          <div class="mobile-entity-card">
            <div class="mec-head">
              <div class="mec-title-wrap">
                <strong class="mono clickable-title" data-poview="${esc(po.id)}">${esc(po.poNumber || po.id.slice(0,8))}</strong>
                <span class="text-xs text-muted">${esc(po.supplierName || '—')}</span>
              </div>
              <div class="mec-head-right">
                <strong class="tabular text-sm">${esc(fmtMoney(po.totalCost || 0))}</strong>
                ${app.renderKebabTrigger(`po:${po.id}`)}
              </div>
            </div>
            <div class="mec-meta-row text-xs text-muted">
              <span>Order: ${esc(fmtDate(po.orderDate || po.createdAt))}</span>
              <span>ETA: ${esc(fmtDate(po.expectedDeliveryDate))}</span>
            </div>
            <div class="mec-badges">
              <span class="badge ${badgeClassForStatus(po.status)}">${esc(po.status || 'Draft')}</span>
              <span class="badge">${totalRec} / ${totalOrd} units received</span>
            </div>
          </div>`;
        }).join('') : `<div class="empty-state"><strong>No matching purchase orders</strong></div>`}
      </div>
      ${renderPaginationBar('po', poPg, 'PO(s)')}
    </div>
  `;

  root.querySelector('#po-search').oninput = debounce((e) => { poSearch = e.target.value; poPage = 1; renderPurchaseOrders(root, { app }); }, 200);
  bindPagination(root, 'po', () => poPage, (p) => { poPage = p; }, () => renderPurchaseOrders(root, { app }));
  root.querySelector('#po-export').onclick = () => downloadCsv('xcmen-purchase-orders', ['poNumber', 'supplierName', 'orderDate', 'expectedDeliveryDate', 'totalCost', 'status'], pos);

  const openReceiveModal = (po) => {
    app.openModal({
      title: `Receive Stock — ${po.poNumber}`,
      subtitle: 'Enter units physically received today. Only received quantities are added to inventory.',
      size: 'lg',
      body: `
        <div class="table-wrap">
          <table class="data-table compact">
            <thead><tr><th>Style Code</th><th>Product</th><th>Size</th><th class="num">Ordered</th><th class="num">Already Rec.</th><th class="num">Receive Now</th></tr></thead>
            <tbody>
              ${(po.items || []).map((it, i) => {
                const rem = Math.max(0, Number(it.orderedQty || 0) - Number(it.receivedQty || 0));
                const sc = (it.styleCode || prodById[it.productId]?.styleCode || '—').toUpperCase();
                return `<tr>
                  <td><span class="style-code-badge">${esc(sc)}</span></td>
                  <td><div class="clamp-2" title="${esc(it.productTitle)} (${esc(it.colour || '')})">${esc(it.productTitle)} <span class="text-xs text-muted">(${esc(it.colour || 'Standard')})</span></div></td>
                  <td><span class="size-pill">${esc(it.size)}</span></td>
                  <td class="num">${it.orderedQty}</td>
                  <td class="num">${it.receivedQty || 0}</td>
                  <td class="num" style="width:110px"><input type="number" data-rec="${i}" min="0" max="${rem}" value="${rem}" style="height:32px" /></td>
                </tr>`;
              }).join('')}
            </tbody>
          </table>
        </div>
        <label class="checkbox-label mt-3"><input type="checkbox" id="rec-update-cost" /><span>Update product private cost price to PO unit cost</span></label>
      `,
      footer: `<button class="btn btn-secondary" id="rc-no">Cancel</button><button class="btn btn-success" id="rc-yes">Receive &amp; Log Stock IN</button>`,
      onMount: (mb, mf) => {
        mf.querySelector('#rc-no').onclick = app.closeModal;
        mf.querySelector('#rc-yes').onclick = (e) => app.withBtnLoading(e.currentTarget, async () => {
          const updCost = mb.querySelector('#rec-update-cost').checked;
          try {
            const nextItems = [...(po.items || [])];
            let anyReceived = false;
            for (let i = 0; i < nextItems.length; i++) {
              const qty = Math.max(0, Math.floor(Number(mb.querySelector(`[data-rec="${i}"]`).value || 0)));
              if (qty <= 0) continue;
              anyReceived = true;
              const it = nextItems[i];
              await adjustProductSizeStock({
                productId: it.productId, size: it.size, delta: qty,
                movementType: 'PURCHASE_IN', reason: `Received from ${po.poNumber} (${po.supplierName})`,
                relatedRef: po.poNumber, adminProfile: state.admin,
                markPurchased: true, updateCostPrice: updCost ? Number(it.unitCost) : null
              });
              nextItems[i] = { ...it, receivedQty: Number(it.receivedQty || 0) + qty };
            }
            if (!anyReceived) return app.toast('Enter at least 1 unit to receive.', 'warning');
            const allDone = nextItems.every(it => Number(it.receivedQty || 0) >= Number(it.orderedQty || 0));
            const status = allDone ? 'Received' : 'Partially Received';
            await updateDoc(doc(db, COLLECTIONS.purchaseOrders, po.id), { items: nextItems, status, updatedAt: serverTimestamp() });
            await app.log('PO_RECEIVED', 'purchase_order', po.id, `${po.poNumber} marked ${status}`);
            await app.refresh(['purchaseOrders', 'products', 'productPrivate', 'inventoryLogs']);
            app.closeModal(); app.toast(`Stock received! PO status: ${status}`, 'success');
            renderPurchaseOrders(root, { app });
          } catch (err) { app.toast(friendlyFirebaseError(err), 'error'); }
        }, 'Receiving…');
      }
    });
  };

  const openPurchaseOrderDrawer = (poId) => {
    const po = state.cache.purchaseOrders.find(x => x.id === poId);
    if (!po) return;
    const sup = state.cache.suppliers.find(s => s.id === po.supplierId);
    const items = po.items || [];
    const totalOrd = items.reduce((s, i) => s + Number(i.orderedQty || 0), 0);
    const totalRec = items.reduce((s, i) => s + Number(i.receivedQty || 0), 0);
    const canReceive = !['Received', 'Cancelled'].includes(po.status);
    const wa = sup ? whatsappLink(sup.whatsapp || sup.phone, `Hi ${sup.contactPerson || sup.name}, following up on Purchase Order ${po.poNumber} from ${app.storeName()}.`) : '';

    app.openDrawer({
      title: `Purchase Order — ${po.poNumber || po.id.slice(0, 8)}`,
      subtitle: `${po.supplierName || 'Supplier'} · ${totalRec} / ${totalOrd} units received`,
      size: 'lg',
      body: `
        <div class="mb-3" style="display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:8px">
          <span class="badge ${badgeClassForStatus(po.status)}">${esc(po.status || 'Draft')}</span>
          <strong style="font-size:18px" class="tabular">${esc(fmtMoney(po.totalCost || 0))}</strong>
        </div>

        <div class="kv-grid mb-4">
          <div><span>Order Date</span>${esc(fmtDate(po.orderDate || po.createdAt))}</div>
          <div><span>Expected Delivery</span>${esc(fmtDate(po.expectedDeliveryDate))}</div>
          <div><span>Supplier</span>${esc(po.supplierName || sup?.name || '—')}</div>
          <div><span>Contact</span>${esc(sup?.contactPerson || sup?.phone || sup?.email || '—')}</div>
          <div><span>Phone / Email</span>${sup?.phone ? `<a href="tel:${esc(sup.phone)}">${esc(sup.phone)}</a>` : '—'}${sup?.email ? ` · ${esc(sup.email)}` : ''}</div>
          <div><span>Progress</span>${totalRec} / ${totalOrd} unit(s) received</div>
        </div>

        ${(sup && (wa || sup.phone)) ? `
          <div class="btn-row mb-4">
            ${wa ? `<a class="btn btn-sm btn-secondary" href="${esc(wa)}" target="_blank" rel="noopener">${icon('message', 13)} WhatsApp Supplier</a>` : ''}
            ${sup.phone ? `<a class="btn btn-sm btn-secondary" href="tel:${esc(sup.phone)}">${icon('phone', 13)} Call Supplier</a>` : ''}
          </div>` : ''}

        <div class="panel mb-4">
          <div class="panel-header"><h3>Line Items (${items.length})</h3><span class="text-xs text-muted">${totalOrd} ordered · ${totalRec} received</span></div>
          <div class="table-wrap">
            <table class="data-table compact">
              <thead><tr><th>Style Code</th><th>Product</th><th>Colour</th><th>Size</th><th class="num">Ordered</th><th class="num">Received</th><th class="num">Remaining</th><th class="num">Unit Cost</th><th class="num">Line Total</th></tr></thead>
              <tbody>
                ${items.length ? items.map(it => {
                  const sc = (it.styleCode || prodById[it.productId]?.styleCode || '—').toUpperCase();
                  const ord = Number(it.orderedQty || 0);
                  const rec = Number(it.receivedQty || 0);
                  const rem = Math.max(0, ord - rec);
                  const uc = Number(it.unitCost || 0);
                  return `<tr>
                    <td><span class="style-code-badge">${esc(sc)}</span></td>
                    <td><div class="clamp-2 fw-600" title="${esc(it.productTitle)}">${esc(it.productTitle || '—')}</div></td>
                    <td class="text-xs">${esc(it.colour || 'Standard')}</td>
                    <td><span class="size-pill">${esc(it.size || '—')}</span></td>
                    <td class="num">${ord}</td>
                    <td class="num text-success fw-600">${rec}</td>
                    <td class="num ${rem > 0 ? 'text-warning fw-600' : 'text-muted'}">${rem}</td>
                    <td class="num">${esc(fmtMoney(uc))}</td>
                    <td class="num fw-600">${esc(fmtMoney(ord * uc))}</td>
                  </tr>`;
                }).join('') : `<tr><td colspan="9" class="text-center text-muted" style="padding:14px">No items on this PO.</td></tr>`}
              </tbody>
              <tfoot>
                <tr><td colspan="8" class="text-right fw-700">Total Purchase Cost</td><td class="num fw-700">${esc(fmtMoney(po.totalCost || 0))}</td></tr>
              </tfoot>
            </table>
          </div>
        </div>

        ${po.notes ? `<div class="panel"><div class="panel-header"><h3>Notes</h3></div><div class="panel-body text-sm" style="white-space:pre-wrap">${esc(po.notes)}</div></div>` : ''}
      `,
      footer: `
        <button type="button" class="btn btn-secondary" id="pod-print">${icon('printer', 14)} Print PO</button>
        ${canReceive ? `<button type="button" class="btn btn-success" id="pod-receive">${icon('check', 14)} Receive Stock</button>` : ''}
      `,
      onMount: (_body, footer) => {
        footer.querySelector('#pod-print').onclick = () => app.printDocument('Purchase Order', po);
        footer.querySelector('#pod-receive')?.addEventListener('click', () => {
          app.closeDrawer();
          openReceiveModal(po);
        });
      }
    });
  };

  root.querySelectorAll('[data-poview]').forEach(el => {
    el.onclick = () => openPurchaseOrderDrawer(el.dataset.poview);
  });

  app.bindKebabMenus(root, (key) => {
    const po = state.cache.purchaseOrders.find(x => x.id === key.replace('po:', ''));
    if (!po) return [];
    return [
      { label: 'View PO Details', icon: 'eye', onClick: () => openPurchaseOrderDrawer(po.id) },
      ...(!['Received', 'Cancelled'].includes(po.status) ? [{ label: 'Receive Stock', icon: 'check', variant: 'success', onClick: () => openReceiveModal(po) }] : []),
      { label: 'Print Purchase Order', icon: 'printer', onClick: () => app.printDocument('Purchase Order', po) }
    ];
  });

  root.querySelector('#po-add').onclick = () => {
    if (!state.cache.suppliers.length) return app.toast('Create a supplier first.', 'warning');
    if (!state.cache.products.length) return app.toast('Create a product first.', 'warning');
    const firstProd = state.cache.products[0];
    const firstSz = sortSizes(Object.keys(firstProd.sizeStock || { M: 0 }))[0] || 'M';
    let items = [{ productId: firstProd.id, size: firstSz, orderedQty: 10, unitCost: app.getCostPrice(firstProd.id) || 0 }];
    let pickers = [];
    let draftCtl = null;

    app.openModal({
      title: 'Create Purchase Order',
      size: 'xl',
      body: `
        <div id="po-draft-slot"></div>
        <div style="display:flex;justify-content:flex-end;margin-bottom:6px"><span class="draft-status-pill hidden" data-draft-indicator></span></div>
        <div class="form-grid">
          <div class="field"><label>Supplier *</label><select id="po-sup">${state.cache.suppliers.map(s => `<option value="${esc(s.id)}">${esc(s.name)}</option>`).join('')}</select></div>
          <div class="field"><label>Status</label><select id="po-status"><option>Draft</option><option selected>Ordered</option></select></div>
          <div class="field"><label>Order Date</label><input id="po-date" type="date" value="${toInputDate(new Date())}" /></div>
          <div class="field"><label>Expected Delivery</label><input id="po-eta" type="date" /></div>
        </div>
        <div class="panel mb-3">
          <div class="panel-header"><h3>Line Items (Searchable Product List)</h3><button type="button" class="btn btn-sm btn-secondary" id="po-add-line">${icon('plus', 13)} Add Line</button></div>
          <div class="panel-body" id="po-lines"></div>
        </div>
        <div class="field"><label>Notes</label><textarea id="po-notes" rows="2"></textarea></div>
      `,
      footer: `<button type="button" class="btn btn-secondary" id="po-draft" style="margin-right:auto">${icon('save', 14)} Save Draft</button><button class="btn btn-secondary" id="po-no">Cancel</button><button class="btn btn-primary" id="po-yes">Create PO</button>`,
      onMount: (mb, mf) => {
        const destroyPickers = () => { pickers.forEach(p => p?.destroy()); pickers = []; };
        const renderTotal = () => {
          const el = mb.querySelector('#po-total-line');
          if (el) el.textContent = fmtMoney(items.reduce((s, it) => s + Number(it.orderedQty || 0) * Number(it.unitCost || 0), 0));
        };
        const renderLines = () => {
          destroyPickers();
          const box = mb.querySelector('#po-lines');
          const totalCost = items.reduce((s, it) => s + Number(it.orderedQty || 0) * Number(it.unitCost || 0), 0);
          box.innerHTML = `<div class="table-wrap"><table class="data-table compact form-table">
            <thead><tr><th style="width:104px">Style Code</th><th style="min-width:220px">Product</th><th style="width:86px">Size</th><th class="num" style="width:84px">Qty</th><th class="num" style="width:104px">Unit Cost</th><th class="num" style="width:104px">Line Total</th><th style="width:42px"></th></tr></thead>
            <tbody>
            ${items.map((it, i) => {
              const p = prodById[it.productId];
              return `
              <tr>
                <td><span class="style-code-badge" data-plsc="${i}">${esc((p?.styleCode || '—').toUpperCase())}</span></td>
                <td><div id="po-pk-${i}"></div></td>
                <td><input type="text" data-pl="${i}:size" value="${esc(it.size)}" placeholder="Size" class="mono" /></td>
                <td><input type="number" data-pl="${i}:orderedQty" value="${it.orderedQty}" min="1" placeholder="Qty" style="text-align:right" /></td>
                <td><input type="number" data-pl="${i}:unitCost" value="${it.unitCost}" min="0" step="0.01" placeholder="Cost" style="text-align:right" /></td>
                <td class="num fw-600" data-plt="${i}">${esc(fmtMoney(Number(it.orderedQty || 0) * Number(it.unitCost || 0)))}</td>
                <td class="text-right"><button type="button" class="icon-btn sm text-danger" data-pldel="${i}" title="Remove">×</button></td>
              </tr>`;
            }).join('')}
            </tbody>
            <tfoot><tr><td colspan="5" class="text-right fw-700">Total Purchase Cost</td><td class="num fw-700" id="po-total-line">${esc(fmtMoney(totalCost))}</td><td></td></tr></tfoot>
          </table></div>`;

          items.forEach((it, i) => {
            const pk = app.mountProductPicker(box.querySelector(`#po-pk-${i}`), {
              products: state.cache.products,
              selectedId: it.productId,
              placeholder: 'Search product…',
              onSelect: (p) => {
                if (!p) return;
                items[i].productId = p.id;
                items[i].size = sortSizes(Object.keys(p.sizeStock || { M: 0 }))[0] || 'M';
                items[i].unitCost = app.getCostPrice(p.id) || items[i].unitCost || 0;
                renderLines();
                draftCtl?.saveNow();
              }
            });
            pickers.push(pk);
          });
          box.querySelectorAll('[data-pl]').forEach(el => {
            el.oninput = el.onchange = () => {
              const [idx, k] = el.dataset.pl.split(':');
              const n = Number(idx);
              items[n][k] = (k === 'orderedQty' || k === 'unitCost') ? Number(el.value || 0) : el.value;
              const lt = box.querySelector(`[data-plt="${n}"]`);
              if (lt) lt.textContent = fmtMoney(Number(items[n].orderedQty || 0) * Number(items[n].unitCost || 0));
              renderTotal();
            };
          });
          box.querySelectorAll('[data-pldel]').forEach(el => el.onclick = () => { items.splice(Number(el.dataset.pldel), 1); renderLines(); draftCtl?.saveNow(); });
        };
        renderLines();

        draftCtl = app.attachFormDraft(mb, {
          key: 'po:new', bannerHost: mb.querySelector('#po-draft-slot'), saveBtn: mf.querySelector('#po-draft'),
          getData: () => ({ supplierId: mb.querySelector('#po-sup').value, status: mb.querySelector('#po-status').value, orderDate: mb.querySelector('#po-date').value, eta: mb.querySelector('#po-eta').value, notes: mb.querySelector('#po-notes').value, items }),
          applyData: (d) => {
            if (d.supplierId) mb.querySelector('#po-sup').value = d.supplierId;
            if (d.status) mb.querySelector('#po-status').value = d.status;
            if (d.orderDate) mb.querySelector('#po-date').value = d.orderDate;
            if (d.eta) mb.querySelector('#po-eta').value = d.eta;
            mb.querySelector('#po-notes').value = d.notes || '';
            if (Array.isArray(d.items) && d.items.length) { items = d.items.map(x => ({ ...x })); renderLines(); }
          }
        });

        mb.querySelector('#po-add-line').onclick = () => {
          items.push({ productId: firstProd.id, size: firstSz, orderedQty: 5, unitCost: app.getCostPrice(firstProd.id) || 0 });
          renderLines();
        };
        mf.querySelector('#po-no').onclick = app.closeModal;
        mf.querySelector('#po-yes').onclick = (e) => app.withBtnLoading(e.currentTarget, async () => {
          const supId = mb.querySelector('#po-sup').value;
          const sup = state.cache.suppliers.find(s => s.id === supId);
          const clean = items.filter(i => i.productId && i.orderedQty > 0).map(i => {
            const p = state.cache.products.find(x => x.id === i.productId);
            return {
              productId: i.productId,
              styleCode: (p?.styleCode || '').toUpperCase(),
              productTitle: p?.title || '',
              colour: p?.colour || '',
              size: i.size.trim().toUpperCase(),
              orderedQty: i.orderedQty,
              receivedQty: 0,
              unitCost: i.unitCost
            };
          });
          if (!clean.length) return app.toast('Add at least one valid line item.', 'warning');
          const totalCost = clean.reduce((s, i) => s + i.orderedQty * i.unitCost, 0);
          const poNumber = `PO-${Date.now().toString().slice(-6)}`;
          try {
            const ref = await addDoc(collection(db, COLLECTIONS.purchaseOrders), {
              poNumber, supplierId: supId, supplierName: sup?.name || '',
              orderDate: mb.querySelector('#po-date').value, expectedDeliveryDate: mb.querySelector('#po-eta').value,
              status: mb.querySelector('#po-status').value, notes: mb.querySelector('#po-notes').value.trim(),
              items: clean, totalCost, createdAt: serverTimestamp(), createdAtMs: Date.now(), updatedAt: serverTimestamp()
            });
            draftCtl?.clear();
            await app.log('PO_CREATED', 'purchase_order', ref.id, `${poNumber} for ${sup?.name} (${fmtMoney(totalCost)})`);
            await app.refresh(['purchaseOrders']);
            app.closeModal(); app.toast(`Purchase order ${poNumber} created.`, 'success');
            renderPurchaseOrders(root, { app });
          } catch (err) { app.toast(friendlyFirebaseError(err), 'error'); }
        }, 'Creating PO…');
      },
      onClose: () => { pickers.forEach(p => p?.destroy()); draftCtl?.destroy(); }
    });
  };
}

// ============================================================================
// 9. BULK IMPORT & EXPORT
// ============================================================================
const TEMPLATE_HEADERS = ['title', 'styleCode', 'colour', 'colourHex', 'category', 'brand', 'price', 'costPrice', 'sizeSystem', 'sizesAndStock', 'skus', 'description', 'images', 'active', 'featured', 'fabric', 'fit'];

export async function renderBulkIo(root, { app }) {
  const { state, getCostPrice } = app;
  let preview = null;

  root.innerHTML = `
    <div class="view-header">
      <div class="view-header-meta"><h2>Bulk Import &amp; Export</h2><p>Validated product CSV import (SKUs auto-generated as <code>{STYLECODE}{COLOR}{SIZE}</code>) and full dataset exports.</p></div>
    </div>

    <div class="grid-2">
      <div class="panel">
        <div class="panel-header"><h3>1. Import Products via CSV</h3><button class="btn btn-sm btn-secondary" id="bio-tpl">${icon('download', 13)} Download Template</button></div>
        <div class="panel-body">
          <div id="bio-drop" class="dropzone">
            <strong>Click to upload or drag &amp; drop CSV</strong>
            <p class="text-xs text-muted mt-1">Format: <code>sizesAndStock</code> like <code>XS:5|S:10|M:15|L:8|XL:6</code>, <code>images</code> separated by <code>|</code></p>
            <input id="bio-file" type="file" accept=".csv,text/csv" class="hidden" />
          </div>
          <div id="bio-preview" class="mt-4"></div>
        </div>
      </div>

      <div class="panel">
        <div class="panel-header"><h3>2. Export Datasets (CSV)</h3></div>
        <div class="panel-body" style="display:grid;gap:8px">
          ${[
            ['products', 'Products Catalog', `${state.cache.products.length} docs`],
            ['inventory', 'Size-Level Inventory', `${buildSkuRows(state.cache.products, getCostPrice).length} SKUs`],
            ['categories', 'Categories', `${state.cache.categories.length} docs`],
            ['brands', 'Brands', `${state.cache.brands.length} docs`],
            ['orders', 'Orders', `${state.cache.orders.length} docs`],
            ['customers', 'Customers (Sanitized)', `${state.cache.users.length} docs`],
            ['suppliers', 'Suppliers', `${state.cache.suppliers.length} docs`],
            ['purchase_orders', 'Purchase Orders', `${state.cache.purchaseOrders.length} docs`],
            ['returns', 'Returns & Exchanges', `${state.cache.returns.length} docs`]
          ].map(([k, lbl, cnt]) => `
            <div class="bulk-export-row">
              <div><strong>${esc(lbl)}</strong> <span class="text-xs text-muted">(${esc(cnt)})</span></div>
              <button class="btn btn-sm btn-secondary" data-exp="${k}">${icon('download', 13)} Export</button>
            </div>`).join('')}
        </div>
      </div>
    </div>
  `;

  root.querySelector('#bio-tpl').onclick = () => {
    downloadCsv('xcmen-product-import-template', TEMPLATE_HEADERS, [{
      title: 'Classic Oxford Shirt – Navy', styleCode: 'XC101', colour: 'Navy', colourHex: '#1b2a4a',
      category: 'Shirts', brand: 'XC MEN', price: 1499, costPrice: 620, sizeSystem: 'Alpha',
      sizesAndStock: 'XS:4|S:10|M:20|L:15|XL:8|XXL:5|3XL:2', skus: '', description: 'Breathable 100% cotton oxford shirt.',
      images: 'https://example.com/navy-1.jpg|https://example.com/navy-2.jpg', active: 'true', featured: 'true',
      fabric: '100% Cotton', fit: 'Regular'
    }]);
  };

  root.querySelectorAll('[data-exp]').forEach(btn => btn.onclick = () => {
    const k = btn.dataset.exp;
    if (k === 'products') downloadCsv('xcmen-products', ['id', 'title', 'styleCode', 'colour', 'categoryName', 'brandName', 'price', 'totalStock', 'active'], state.cache.products);
    if (k === 'inventory') downloadCsv('xcmen-inventory', ['productTitle', 'styleCode', 'sku', 'colour', 'size', 'qty', 'reorder', 'cost', 'stockValue'], buildSkuRows(state.cache.products, getCostPrice));
    if (k === 'categories') downloadCsv('xcmen-categories', ['id', 'name', 'slug', 'sortOrder', 'active'], state.cache.categories);
    if (k === 'brands') downloadCsv('xcmen-brands', ['id', 'name', 'active'], state.cache.brands);
    if (k === 'orders') downloadCsv('xcmen-orders', ['id', 'orderNumber', 'customerName', 'customerPhone', 'total', 'paymentMethod', 'paymentStatus', 'status'], state.cache.orders);
    if (k === 'customers') downloadCsv('xcmen-customers', ['id', 'name', 'email', 'phone', 'status'], state.cache.users);
    if (k === 'suppliers') downloadCsv('xcmen-suppliers', ['id', 'name', 'contactPerson', 'phone', 'email'], state.cache.suppliers);
    if (k === 'purchase_orders') downloadCsv('xcmen-purchase-orders', ['poNumber', 'supplierName', 'totalCost', 'status'], state.cache.purchaseOrders);
    if (k === 'returns') downloadCsv('xcmen-returns', ['id', 'orderId', 'type', 'productTitle', 'size', 'status', 'restocked'], state.cache.returns);
    app.toast(`Exported ${k}.csv`, 'success');
  });

  const handleFile = async (file) => {
    if (!file) return;
    const text = await file.text();
    const { records } = parseCsv(text);
    const existingSkus = new Set();
    const existingPairs = new Set();
    state.cache.products.forEach(p => {
      existingPairs.add(`${(p.styleCode || '').toUpperCase()}::${(p.colour || '').toLowerCase()}`);
      Object.values(p.sizeSkus || {}).forEach(s => existingSkus.add(String(s).toUpperCase()));
    });

    const catByName = Object.fromEntries(state.cache.categories.map(c => [c.name.toLowerCase(), c]));
    const brandByName = Object.fromEntries(state.cache.brands.map(b => [b.name.toLowerCase(), b]));
    const seenPairs = new Set();
    const seenSkus = new Set();

    preview = records.map(r => {
      const errs = [];
      const title = (r.title || '').trim();
      const styleCode = (r.styleCode || '').trim().toUpperCase();
      const colour = (r.colour || '').trim();
      const price = Number(r.price);
      const costPrice = r.costPrice === '' ? 0 : Number(r.costPrice);
      const cat = catByName[(r.category || '').trim().toLowerCase()];

      if (!title) errs.push('Missing title');
      if (!styleCode) errs.push('Missing styleCode');
      if (!colour) errs.push('Missing colour');
      if (!cat) errs.push(`Unknown category "${r.category}"`);
      if (!Number.isFinite(price) || price < 0) errs.push('Invalid price');
      if (!Number.isFinite(costPrice) || costPrice < 0) errs.push('Invalid costPrice');

      const pairKey = `${styleCode}::${colour.toLowerCase()}`;
      if (styleCode && colour && (existingPairs.has(pairKey) || seenPairs.has(pairKey))) errs.push('Duplicate style+colour');
      seenPairs.add(pairKey);

      const sizeStock = {}, sizeSkus = {}, sizeBarcodes = {}, reorderLevels = {};
      (r.sizesAndStock || '').split('|').filter(Boolean).forEach(part => {
        const [sz, qty] = part.split(':').map(x => x.trim());
        if (!sz || !Number.isFinite(Number(qty)) || Number(qty) < 0) errs.push(`Bad size:stock "${part}"`);
        else {
          const S = sz.toUpperCase();
          const sku = generateSku(styleCode, colour, S);
          if (existingSkus.has(sku) || seenSkus.has(sku)) errs.push(`Duplicate SKU ${sku}`);
          seenSkus.add(sku);
          sizeStock[S] = Math.floor(Number(qty));
          sizeSkus[S] = sku; sizeBarcodes[S] = sku; reorderLevels[S] = 5;
        }
      });
      if (!Object.keys(sizeStock).length) errs.push('No valid sizesAndStock');

      const images = (r.images || '').split('|').map(x => x.trim()).filter(Boolean).slice(0, 5);
      const brand = brandByName[(r.brand || '').trim().toLowerCase()];
      return { row: r.__rowNumber, raw: r, valid: !errs.length, errors: errs, payload: {
        title, styleCode, colour, colourHex: r.colourHex || '#141619',
        categoryId: cat?.id || '', categoryName: cat?.name || '', category: cat?.name || '',
        brandId: brand?.id || '', brandName: brand?.name || '', brand: brand?.name || '',
        price, sizeSystem: r.sizeSystem || 'Alpha', sizeStock, sizeSkus, sizeBarcodes, reorderLevels,
        skuPrefix: `${styleCode}${colour.toUpperCase().replace(/[^A-Z0-9]/g, '')}`,
        totalStock: Object.values(sizeStock).reduce((s, n) => s + n, 0),
        inStock: Object.values(sizeStock).reduce((s, n) => s + n, 0) > 0,
        description: r.description || '', images,
        active: String(r.active).toLowerCase() !== 'false',
        featured: String(r.featured).toLowerCase() === 'true',
        fabric: r.fabric || '', fit: r.fit || '', slug: slugify(`${title} ${colour}`)
      }, costPrice };
    });

    const validCount = preview.filter(p => p.valid).length;
    const failCount = preview.length - validCount;
    const box = root.querySelector('#bio-preview');
    box.innerHTML = `
      <div class="alert ${failCount ? 'alert-warning' : 'alert-success'}">
        Parsed <strong>${preview.length}</strong> row(s): <strong>${validCount} valid</strong>, <strong>${failCount} invalid</strong> (invalid rows will NOT be imported).
      </div>
      <div class="table-wrap panel mb-3" style="max-height:260px">
        <table class="data-table compact">
          <thead><tr><th>Row</th><th>Product</th><th>Status / Errors</th></tr></thead>
          <tbody>
            ${preview.map(p => `<tr><td>${p.row}</td><td>${esc(p.raw.title || '—')} <span class="mono text-xs">${esc(p.raw.styleCode)}</span></td><td>${p.valid ? '<span class="badge badge-success">Valid</span>' : `<span class="badge badge-danger">${esc(p.errors.join('; '))}</span>`}</td></tr>`).join('')}
          </tbody>
        </table>
      </div>
      <div class="btn-row">
        <button class="btn btn-primary" id="bio-commit" ${!validCount ? 'disabled' : ''}>Confirm Import (${validCount} Valid Rows)</button>
        ${failCount ? `<button class="btn btn-secondary" id="bio-err-dl">Download Error Report</button>` : ''}
      </div>
    `;

    box.querySelector('#bio-err-dl')?.addEventListener('click', () => {
      downloadCsv('xcmen-import-errors', ['row', 'title', 'styleCode', 'errors'], preview.filter(p => !p.valid).map(p => ({ row: p.row, title: p.raw.title, styleCode: p.raw.styleCode, errors: p.errors.join('; ') })));
    });
    box.querySelector('#bio-commit')?.addEventListener('click', (e) => app.withBtnLoading(e.currentTarget, async () => {
      let okCount = 0;
      for (const item of preview.filter(p => p.valid)) {
        const ref = doc(collection(db, COLLECTIONS.products));
        await setDoc(ref, { ...item.payload, createdAt: serverTimestamp(), createdAtMs: Date.now(), updatedAt: serverTimestamp(), updatedAtMs: Date.now() });
        await setDoc(doc(db, COLLECTIONS.productPrivate, ref.id), { costPrice: item.costPrice, updatedAt: serverTimestamp() });
        okCount++;
      }
      await app.log('BULK_IMPORT', 'products', `${okCount} imported`, `CSV import: ${okCount} succeeded, ${failCount} skipped`);
      await app.refresh(['products', 'productPrivate']);
      app.toast(`Imported ${okCount} product(s). Skipped ${failCount} invalid row(s).`, okCount ? 'success' : 'warning', 5000);
      renderBulkIo(root, { app });
    }, 'Importing…'));
  };

  const drop = root.querySelector('#bio-drop');
  const fileInp = root.querySelector('#bio-file');
  drop.onclick = () => fileInp.click();
  fileInp.onchange = () => handleFile(fileInp.files[0]);
  drop.ondragover = (e) => { e.preventDefault(); drop.classList.add('dragover'); };
  drop.ondragleave = () => drop.classList.remove('dragover');
  drop.ondrop = (e) => { e.preventDefault(); drop.classList.remove('dragover'); handleFile(e.dataTransfer.files[0]); };
}
