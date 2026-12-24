// ============================================================================
// XC MEN Admin Console — Catalog, SKU/Barcode, Colourways, Inventory & Bulk IO
// ============================================================================

import {
  db, COLLECTIONS, INITIAL_CATEGORIES, doc, setDoc, addDoc, updateDoc, deleteDoc,
  collection, serverTimestamp, adjustProductSizeStock, toDate, friendlyFirebaseError
} from './firebase.js';
import {
  esc, icon, fmtNum, fmtDate, toInputDate, slugify, generateSku, isValidImageUrl,
  safeUrl, badgeClassForStatus, SIZE_SYSTEMS, renderCode128Svg, triggerPrintHtml,
  parseCsv, downloadCsv, debounce
} from './utils.js';

// ---------- Helper: Flatten all size-level SKU rows ----------
function buildSkuRows(products, getCostPrice) {
  const rows = [];
  products.forEach(p => {
    const sizes = Object.keys(p.sizeStock || {});
    if (!sizes.length) sizes.push('FS');
    sizes.forEach(sz => {
      const qty = Number(p.sizeStock?.[sz] ?? 0);
      const reorder = Number(p.reorderLevels?.[sz] ?? p.defaultReorderLevel ?? 5);
      const sku = p.sizeSkus?.[sz] || generateSku(p.styleCode, p.colour, sz);
      const barcode = p.sizeBarcodes?.[sz] || sku;
      const cost = getCostPrice(p.id);
      rows.push({
        productId: p.id, productTitle: p.title || '', styleCode: (p.styleCode || '').toUpperCase(),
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

// ============================================================================
// 1. PRODUCT MANAGEMENT
// ============================================================================
let prodUi = { search: '', cat: '', brand: '', status: '', stock: '', sort: 'newest', selected: new Set(), page: 1 };

export async function renderProducts(root, { app, params = {} }) {
  if (params.search !== undefined) { prodUi.search = params.search; prodUi.page = 1; }
  const { state, fmtMoney, getCostPrice } = app;
  const pageSize = 20;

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
    const total = Number(p.totalStock ?? Object.values(p.sizeStock || {}).reduce((s, n) => s + Number(n || 0), 0));
    if (prodUi.stock === 'in' && total <= 0) return false;
    if (prodUi.stock === 'out' && total > 0) return false;
    if (prodUi.stock === 'low' && (total <= 0 || total > 10)) return false;
    return true;
  });

  filtered.sort((a, b) => {
    if (prodUi.sort === 'price_asc') return Number(a.price || 0) - Number(b.price || 0);
    if (prodUi.sort === 'price_desc') return Number(b.price || 0) - Number(a.price || 0);
    if (prodUi.sort === 'stock_asc') return Number(a.totalStock || 0) - Number(b.totalStock || 0);
    if (prodUi.sort === 'title') return String(a.title || '').localeCompare(String(b.title || ''));
    return (toDate(b.updatedAt || b.createdAt || b.createdAtMs)?.getTime() || 0) - (toDate(a.updatedAt || a.createdAt || a.createdAtMs)?.getTime() || 0);
  });

  const totalPages = Math.max(1, Math.ceil(filtered.length / pageSize));
  prodUi.page = Math.min(prodUi.page, totalPages);
  const rows = filtered.slice((prodUi.page - 1) * pageSize, prodUi.page * pageSize);

  root.innerHTML = `
    <div class="view-header">
      <div class="view-header-meta"><h2>Products</h2><p>${filtered.length} product colourway document(s) · Cost price is isolated in private storage.</p></div>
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
        <select id="p-cat"><option value="">All Categories</option>${state.cache.categories.map(c => `<option value="${esc(c.id)}" ${prodUi.cat === c.id ? 'selected' : ''}>${esc(c.name)}</option>`).join('')}</select>
        <select id="p-brand"><option value="">All Brands</option>${state.cache.brands.map(b => `<option value="${esc(b.id)}" ${prodUi.brand === b.id ? 'selected' : ''}>${esc(b.name)}</option>`).join('')}</select>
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
          <option value="newest" ${prodUi.sort === 'newest' ? 'selected' : ''}>Newest</option>
          <option value="title" ${prodUi.sort === 'title' ? 'selected' : ''}>Name A–Z</option>
          <option value="price_asc" ${prodUi.sort === 'price_asc' ? 'selected' : ''}>Price Low–High</option>
          <option value="price_desc" ${prodUi.sort === 'price_desc' ? 'selected' : ''}>Price High–Low</option>
          <option value="stock_asc" ${prodUi.sort === 'stock_asc' ? 'selected' : ''}>Stock Low–High</option>
        </select>
      </div>
      <div class="table-wrap">
        <table class="data-table">
          <thead>
            <tr>
              <th class="check"><input type="checkbox" id="p-sel-all" ${rows.length && rows.every(r => prodUi.selected.has(r.id)) ? 'checked' : ''} /></th>
              <th>Product</th><th>Style / Colour</th><th>Category</th><th class="num">Price</th><th class="num">Cost (Pvt)</th><th class="num">Stock</th><th>Status</th><th class="text-right">Actions</th>
            </tr>
          </thead>
          <tbody>
            ${rows.length ? rows.map(p => {
              const img = safeUrl((p.images || [])[0] || '');
              const stock = Number(p.totalStock ?? Object.values(p.sizeStock || {}).reduce((s, n) => s + Number(n || 0), 0));
              const cost = getCostPrice(p.id);
              return `<tr>
                <td class="check"><input type="checkbox" data-psel="${esc(p.id)}" ${prodUi.selected.has(p.id) ? 'checked' : ''} /></td>
                <td>
                  <div class="cell-product">
                    ${img ? `<img class="thumb" src="${esc(img)}" alt="${esc(p.title)}" />` : `<div class="thumb-placeholder">IMG</div>`}
                    <div style="min-width:0">
                      <div class="fw-600 truncate" style="max-width:220px">${esc(p.title)}</div>
                      <div class="text-xs text-muted">${esc(p.brandName || '—')}${p.featured ? ' · <span class="text-accent">Featured</span>' : ''}</div>
                    </div>
                  </div>
                </td>
                <td>
                  <div class="mono fw-600">${esc(p.styleCode || '—')}</div>
                  <div class="text-xs text-muted"><span class="swatch" style="background:${esc(p.colourHex || '#141619')}"></span>${esc(p.colour || 'Standard')}</div>
                </td>
                <td class="text-sm">${esc(p.categoryName || p.category || '—')}</td>
                <td class="num fw-600">${esc(fmtMoney(p.price || 0))}</td>
                <td class="num text-muted text-sm">${cost ? esc(fmtMoney(cost)) : '—'}</td>
                <td class="num"><span class="badge ${stock <= 0 ? 'badge-danger' : (stock <= 10 ? 'badge-warning' : 'badge-success')}">${fmtNum(stock)}</span></td>
                <td><span class="badge ${p.active !== false ? 'badge-success' : 'badge-danger'}">${p.active !== false ? 'Active' : 'Inactive'}</span></td>
                <td class="text-right">
                  <div class="btn-row" style="justify-content:flex-end;gap:4px">
                    <button class="icon-btn sm" data-pedit="${esc(p.id)}" title="Edit">${icon('edit', 14)}</button>
                    <button class="icon-btn sm" data-pdup="${esc(p.id)}" title="Duplicate / New Colourway">${icon('copy', 14)}</button>
                    <button class="icon-btn sm" data-ptog="${esc(p.id)}" title="${p.active !== false ? 'Deactivate' : 'Activate'}">${icon('check', 14)}</button>
                    <button class="icon-btn sm text-danger" data-pdel="${esc(p.id)}" title="Delete">${icon('trash', 14)}</button>
                  </div>
                </td>
              </tr>`;
            }).join('') : `<tr><td colspan="9"><div class="empty-state"><strong>No products yet</strong><p>Add your first XC MEN product or import a catalog CSV.</p></div></td></tr>`}
          </tbody>
        </table>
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
  root.querySelector('#bulk-clear')?.addEventListener('click', () => { prodUi.selected.clear(); renderProducts(root, { app }); });

  root.querySelectorAll('[data-bulk]').forEach(btn => {
    btn.onclick = async () => {
      const ids = [...prodUi.selected];
      const act = btn.dataset.bulk;
      if (act === 'delete') {
        const ok = await app.confirmDialog({ title: 'Delete Selected Products?', message: `Permanently delete <strong>${ids.length}</strong> product document(s)? This cannot be undone.`, confirmText: 'Delete All', danger: true });
        if (!ok) return;
      }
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
    };
  });

  root.querySelector('#prod-add-btn').onclick = () => openProductModal(null, app, () => renderProducts(root, { app }));
  root.querySelectorAll('[data-pedit]').forEach(b => b.onclick = () => {
    const p = state.cache.products.find(x => x.id === b.dataset.pedit);
    openProductModal(p, app, () => renderProducts(root, { app }));
  });
  root.querySelectorAll('[data-pdup]').forEach(b => b.onclick = () => {
    const p = state.cache.products.find(x => x.id === b.dataset.pdup);
    openProductModal({ ...p, id: null, title: `${p.title} (Copy)`, colour: '', slug: '' }, app, () => renderProducts(root, { app }), { isDuplicate: true });
  });
  root.querySelectorAll('[data-ptog]').forEach(b => b.onclick = async () => {
    const p = state.cache.products.find(x => x.id === b.dataset.ptog);
    try {
      await updateDoc(doc(db, COLLECTIONS.products, p.id), { active: !(p.active !== false), updatedAt: serverTimestamp() });
      await app.log('PRODUCT_STATUS_TOGGLED', 'product', p.id, `${p.title} → ${p.active !== false ? 'Inactive' : 'Active'}`);
      await app.refresh(['products']);
      renderProducts(root, { app });
    } catch (err) { app.toast(friendlyFirebaseError(err), 'error'); }
  });
  root.querySelectorAll('[data-pdel]').forEach(b => b.onclick = async () => {
    const p = state.cache.products.find(x => x.id === b.dataset.pdel);
    const ok = await app.confirmDialog({ title: 'Delete Product', message: `Delete <strong>${esc(p.title)}</strong> (${esc(p.colour || 'Standard')})?`, confirmText: 'Delete', danger: true });
    if (!ok) return;
    try {
      await deleteDoc(doc(db, COLLECTIONS.products, p.id));
      await deleteDoc(doc(db, COLLECTIONS.productPrivate, p.id)).catch(() => {});
      await app.log('PRODUCT_DELETED', 'product', p.id, `Deleted ${p.title} (${p.styleCode})`);
      await app.refresh(['products', 'productPrivate']);
      app.toast('Product deleted.', 'success');
      renderProducts(root, { app });
    } catch (err) { app.toast(friendlyFirebaseError(err), 'error'); }
  });
  root.querySelector('#prod-export-btn').onclick = () => {
    downloadCsv('xcmen-products', ['id', 'title', 'styleCode', 'colour', 'brand', 'category', 'price', 'costPrice', 'totalStock', 'sizeSystem', 'sizes', 'active', 'featured', 'slug'],
      filtered.map(p => ({
        id: p.id, title: p.title || '', styleCode: p.styleCode || '', colour: p.colour || '',
        brand: p.brandName || '', category: p.categoryName || '', price: p.price || 0,
        costPrice: getCostPrice(p.id), totalStock: p.totalStock || 0, sizeSystem: p.sizeSystem || 'Alpha',
        sizes: Object.entries(p.sizeStock || {}).map(([k, v]) => `${k}:${v}`).join('|'),
        active: p.active !== false, featured: !!p.featured, slug: p.slug || ''
      })));
    app.toast('Products exported to CSV.', 'success');
  };
}

export function openProductModal(existing, app, onSaved = () => {}, opts = {}) {
  const { state } = app;
  const isEdit = !!(existing && existing.id && !opts.isDuplicate);
  let images = Array.isArray(existing?.images) ? [...existing.images] : [];
  const initSystem = existing?.sizeSystem || 'Alpha';
  let sizeRows = Object.keys(existing?.sizeStock || {}).length
    ? Object.keys(existing.sizeStock).map(sz => ({
        size: sz,
        sku: existing.sizeSkus?.[sz] || '',
        stock: Number(existing.sizeStock[sz] ?? 0),
        reorder: Number(existing.reorderLevels?.[sz] ?? existing.defaultReorderLevel ?? 5),
        barcode: existing.sizeBarcodes?.[sz] || ''
      }))
    : (SIZE_SYSTEMS[initSystem] || ['S', 'M', 'L', 'XL']).map(sz => ({ size: sz, sku: '', stock: 0, reorder: 5, barcode: '' }));

  const costVal = existing?.id ? app.getCostPrice(existing.id) : (opts.presetCost ?? '');

  app.openModal({
    title: isEdit ? `Edit Product — ${existing.title}` : (opts.isColourway ? 'Add New Colourway Product' : 'Add Product'),
    subtitle: 'Cost price is saved in private collection product_private (never exposed to storefront).',
    size: 'xl',
    body: `
      <div class="form-grid">
        <div class="field col-span-2"><label>Product Title *</label><input id="pm-title" type="text" value="${esc(existing?.title || '')}" placeholder="Classic Oxford Shirt – Navy" /></div>
        <div class="field"><label>Style Code * (Uppercase — links colourways)</label><input id="pm-style" type="text" class="mono" style="text-transform:uppercase" value="${esc(existing?.styleCode || '')}" placeholder="XC101" /></div>
        <div class="field"><label>Colour Name *</label><div style="display:flex;gap:8px"><input id="pm-colour" type="text" value="${esc(existing?.colour || '')}" placeholder="Navy" /><input id="pm-hex" type="color" value="${esc(existing?.colourHex || '#1e3a5f')}" title="Colour swatch" /></div></div>
        <div class="field"><label>Category *</label><select id="pm-cat"><option value="">Select category…</option>${state.cache.categories.map(c => `<option value="${esc(c.id)}" ${existing?.categoryId === c.id ? 'selected' : ''}>${esc(c.name)}</option>`).join('')}</select></div>
        <div class="field"><label>Brand</label><select id="pm-brand"><option value="">— No Brand —</option>${state.cache.brands.map(b => `<option value="${esc(b.id)}" ${existing?.brandId === b.id ? 'selected' : ''}>${esc(b.name)}</option>`).join('')}</select></div>
        <div class="field"><label>Selling Price (${esc(app.currency())}) *</label><input id="pm-price" type="number" min="0" step="0.01" value="${esc(existing?.price ?? '')}" /></div>
        <div class="field"><label>Cost Price (Admin Only — Private)</label><input id="pm-cost" type="number" min="0" step="0.01" value="${esc(costVal)}" placeholder="Hidden from storefront" /></div>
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
          <div id="pm-img-list" class="image-list-editor"></div>
        </div>
      </div>

      <!-- Sizes, SKUs & Stock -->
      <div class="panel mb-3">
        <div class="panel-header">
          <h3>Sizes, SKUs, Stock &amp; Reorder Levels</h3>
          <div class="btn-row">
            <select id="pm-size-sys" style="width:auto;height:30px;font-size:12px">
              ${Object.keys(SIZE_SYSTEMS).map(s => `<option value="${s}" ${initSystem === s ? 'selected' : ''}>${s}</option>`).join('')}
            </select>
            <button type="button" class="btn btn-sm btn-secondary" id="pm-gen-skus">Auto-Generate SKUs</button>
            <button type="button" class="btn btn-sm btn-secondary" id="pm-add-size">${icon('plus', 13)} Size</button>
          </div>
        </div>
        <div class="panel-body">
          <div class="text-xs text-muted mb-2">Columns: Size · Unique Size-Level SKU · Stock Qty · Reorder Alert · Barcode (defaults to SKU)</div>
          <div id="pm-size-list" class="size-grid"></div>
        </div>
      </div>

      <!-- Optional Attributes & SEO -->
      <div class="form-grid-3">
        <div class="field"><label>Fabric (Optional)</label><input id="pm-fabric" type="text" value="${esc(existing?.fabric || '')}" placeholder="100% Combed Cotton" /></div>
        <div class="field"><label>Fit (Optional)</label><input id="pm-fit" type="text" value="${esc(existing?.fit || '')}" placeholder="Regular / Slim / Relaxed" /></div>
        <div class="field"><label>Tags (comma separated)</label><input id="pm-tags" type="text" value="${esc((existing?.tags || []).join(', '))}" placeholder="new, summer, cotton" /></div>
        <div class="field"><label>URL Slug</label><input id="pm-slug" type="text" value="${esc(existing?.slug || '')}" placeholder="auto-generated" /></div>
        <div class="field"><label>SEO Title</label><input id="pm-seo-title" type="text" value="${esc(existing?.seoTitle || '')}" /></div>
        <div class="field"><label>SEO Description</label><input id="pm-seo-desc" type="text" value="${esc(existing?.seoDescription || '')}" /></div>
      </div>
      <div class="btn-row mt-2">
        <label class="switch"><input type="checkbox" id="pm-active" ${existing?.active !== false ? 'checked' : ''} /><span class="switch-track"></span><span>Active (Visible on Storefront)</span></label>
        <label class="switch" style="margin-left:16px"><input type="checkbox" id="pm-featured" ${existing?.featured ? 'checked' : ''} /><span class="switch-track"></span><span>Featured Product</span></label>
      </div>
    `,
    footer: `<button class="btn btn-secondary" id="pm-cancel">Cancel</button><button class="btn btn-primary" id="pm-save">${isEdit ? 'Save Changes' : 'Create Product'}</button>`,
    onMount: (mb, mf) => {
      const renderImgs = () => {
        const list = mb.querySelector('#pm-img-list');
        if (!images.length) { list.innerHTML = `<p class="text-xs text-muted" style="margin:0">No images added yet (max 5).</p>`; return; }
        list.innerHTML = images.map((url, i) => `
          <div class="image-row ${i === 0 ? 'is-main' : ''}">
            <img class="thumb sq" src="${esc(safeUrl(url))}" alt="Preview ${i + 1}" onerror="this.style.opacity=0.25" />
            <div style="min-width:0"><div class="text-xs fw-600">${i === 0 ? 'Main Image' : `Image ${i + 1}`}</div><div class="text-xs truncate text-muted mono">${esc(url)}</div></div>
            <div class="btn-row" style="gap:2px">
              ${i > 0 ? `<button type="button" class="btn btn-sm btn-ghost" data-imain="${i}">Set Main</button><button type="button" class="icon-btn sm" data-iup="${i}">↑</button>` : ''}
              ${i < images.length - 1 ? `<button type="button" class="icon-btn sm" data-idn="${i}">↓</button>` : ''}
              <button type="button" class="icon-btn sm text-danger" data-idel="${i}">×</button>
            </div>
          </div>`).join('');
        list.querySelectorAll('[data-imain]').forEach(b => b.onclick = () => { const i = Number(b.dataset.imain); const [m] = images.splice(i, 1); images.unshift(m); renderImgs(); });
        list.querySelectorAll('[data-iup]').forEach(b => b.onclick = () => { const i = Number(b.dataset.iup); [images[i - 1], images[i]] = [images[i], images[i - 1]]; renderImgs(); });
        list.querySelectorAll('[data-idn]').forEach(b => b.onclick = () => { const i = Number(b.dataset.idn); [images[i + 1], images[i]] = [images[i], images[i + 1]]; renderImgs(); });
        list.querySelectorAll('[data-idel]').forEach(b => b.onclick = () => { images.splice(Number(b.dataset.idel), 1); renderImgs(); });
      };
      renderImgs();

      mb.querySelector('#pm-img-add').onclick = () => {
        const inp = mb.querySelector('#pm-img-url');
        const url = inp.value.trim();
        if (images.length >= 5) return app.toast('Maximum 5 images allowed per product.', 'warning');
        if (!isValidImageUrl(url)) return app.toast('Enter a valid http(s) image URL.', 'warning');
        images.push(url); inp.value = ''; renderImgs();
      };

      const renderSizes = () => {
        const list = mb.querySelector('#pm-size-list');
        list.innerHTML = sizeRows.map((r, i) => `
          <div class="size-row">
            <input type="text" data-sf="${i}:size" value="${esc(r.size)}" placeholder="Size" class="mono fw-600" />
            <input type="text" data-sf="${i}:sku" value="${esc(r.sku)}" placeholder="SKU" class="mono" />
            <input type="number" data-sf="${i}:stock" value="${r.stock}" min="0" title="Stock Qty" />
            <input type="number" data-sf="${i}:reorder" value="${r.reorder}" min="0" title="Reorder Level" />
            <input type="text" data-sf="${i}:barcode" value="${esc(r.barcode)}" placeholder="Barcode" class="mono" />
            <button type="button" class="icon-btn sm text-danger" data-sdel="${i}" title="Remove">×</button>
          </div>`).join('');
        list.querySelectorAll('[data-sf]').forEach(el => {
          el.oninput = () => {
            const [idx, field] = el.dataset.sf.split(':');
            sizeRows[Number(idx)][field] = (field === 'stock' || field === 'reorder') ? Math.max(0, Number(el.value || 0)) : el.value;
          };
        });
        list.querySelectorAll('[data-sdel]').forEach(el => el.onclick = () => { sizeRows.splice(Number(el.dataset.sdel), 1); renderSizes(); });
      };
      renderSizes();

      mb.querySelector('#pm-size-sys').onchange = (e) => {
        const presets = SIZE_SYSTEMS[e.target.value] || [];
        if (presets.length) {
          sizeRows = presets.map(sz => ({ size: sz, sku: '', stock: 0, reorder: 5, barcode: '' }));
          renderSizes();
        }
      };
      mb.querySelector('#pm-add-size').onclick = () => { sizeRows.push({ size: '', sku: '', stock: 0, reorder: 5, barcode: '' }); renderSizes(); };
      mb.querySelector('#pm-gen-skus').onclick = () => {
        const st = mb.querySelector('#pm-style').value.trim().toUpperCase();
        const co = mb.querySelector('#pm-colour').value.trim();
        sizeRows.forEach(r => {
          if (r.size.trim()) {
            r.sku = generateSku(st, co, r.size);
            if (!r.barcode) r.barcode = r.sku;
          }
        });
        renderSizes();
        app.toast('Unique size-level SKUs generated.', 'info', 2000);
      };

      mf.querySelector('#pm-cancel').onclick = app.closeModal;
      mf.querySelector('#pm-save').onclick = async () => {
        const title = mb.querySelector('#pm-title').value.trim();
        const styleCode = mb.querySelector('#pm-style').value.trim().toUpperCase();
        const colour = mb.querySelector('#pm-colour').value.trim();
        const categoryId = mb.querySelector('#pm-cat').value;
        const price = Number(mb.querySelector('#pm-price').value);
        const costRaw = mb.querySelector('#pm-cost').value;
        const costPrice = costRaw === '' ? 0 : Math.max(0, Number(costRaw));

        if (!title || !styleCode || !colour || !categoryId || !Number.isFinite(price) || price < 0) {
          return app.toast('Fill required fields: Title, Style Code, Colour, Category, and valid Price.', 'warning');
        }

        // Duplicate colourway check for same styleCode
        const dupColour = state.cache.products.find(p =>
          p.id !== (isEdit ? existing.id : null) &&
          (p.styleCode || '').toUpperCase() === styleCode &&
          (p.colour || '').toLowerCase() === colour.toLowerCase()
        );
        if (dupColour) return app.toast(`Colourway "${colour}" already exists for style ${styleCode}.`, 'warning');

        // Build size maps & detect duplicate SKUs
        const sizeStock = {}, sizeSkus = {}, reorderLevels = {}, sizeBarcodes = {};
        const seenInForm = new Set();
        const otherSkus = new Set();
        state.cache.products.forEach(p => {
          if (isEdit && p.id === existing.id) return;
          Object.values(p.sizeSkus || {}).forEach(s => { if (s) otherSkus.add(String(s).toUpperCase()); });
        });

        for (const r of sizeRows) {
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

        // Public product payload (NO costPrice!)
        const payload = {
          title, styleCode, colour, colourHex: mb.querySelector('#pm-hex').value,
          categoryId, categoryName: cat?.name || '', category: cat?.name || '',
          brandId: brandId || '', brandName: brand?.name || '', brand: brand?.name || '',
          description: mb.querySelector('#pm-desc').value.trim(),
          images: images.slice(0, 5),
          price,
          sizeSystem: mb.querySelector('#pm-size-sys').value,
          sizeStock, sizeSkus, sizeBarcodes, reorderLevels,
          skuPrefix: `XC-${styleCode}-${colour.toUpperCase().slice(0, 4)}`,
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
          let prodId = isEdit ? existing.id : doc(collection(db, COLLECTIONS.products)).id;
          if (isEdit) {
            await updateDoc(doc(db, COLLECTIONS.products, prodId), payload);
          } else {
            payload.createdAt = serverTimestamp();
            payload.createdAtMs = Date.now();
            await setDoc(doc(db, COLLECTIONS.products, prodId), payload);
          }
          // Store cost price strictly in private collection
          await setDoc(doc(db, COLLECTIONS.productPrivate, prodId), {
            costPrice, updatedAt: serverTimestamp()
          }, { merge: true });

          await app.log(isEdit ? 'PRODUCT_UPDATED' : 'PRODUCT_CREATED', 'product', prodId, `${title} (${styleCode} · ${colour})`, null, { price, styleCode, colour, totalStock });
          await app.refresh(['products', 'productPrivate']);
          app.closeModal();
          app.toast(isEdit ? 'Product updated.' : 'Product created.', 'success');
          onSaved();
        } catch (err) { app.toast(friendlyFirebaseError(err), 'error'); }
      };
    }
  });
}

// ============================================================================
// 2. SKU & BARCODE MANAGEMENT (+ SCANNER & LABEL PRINTING)
// ============================================================================
let skuSearch = '';

export async function renderSkus(root, { app }) {
  const { state, fmtMoney, getCostPrice } = app;
  const allRows = buildSkuRows(state.cache.products, getCostPrice);
  const duplicates = findDuplicateSkus(state.cache.products);
  const q = skuSearch.trim().toLowerCase();
  const rows = allRows.filter(r => !q || [r.sku, r.barcode, r.styleCode, r.productTitle, r.colour, r.size].join(' ').toLowerCase().includes(q));

  root.innerHTML = `
    <div class="view-header">
      <div class="view-header-meta"><h2>SKUs &amp; Barcodes</h2><p>${allRows.length} unique size-level SKUs · Standard scannable Code 128B vector barcodes.</p></div>
      <div class="btn-row">
        <button class="btn btn-secondary" id="sku-scan-btn">${icon('camera', 15)} Scan Barcode</button>
        <button class="btn btn-primary" id="sku-print-sheet">${icon('printer', 15)} Print Label Sheet</button>
      </div>
    </div>

    ${duplicates.length ? `<div class="alert alert-danger"><strong>Duplicate SKU Alert:</strong> ${duplicates.map(([k, list]) => `<code class="mono">${esc(k)}</code> (${list.length} occurrences)`).join(', ')} — edit products to ensure uniqueness.</div>` : `<div class="alert alert-success">All ${allRows.length} size-level SKUs are unique across the catalog.</div>`}

    <div class="panel">
      <div class="toolbar">
        <div class="search-field">${icon('search', 14)}<input id="sku-search" type="search" placeholder="Scan or type SKU, barcode, style code…" value="${esc(skuSearch)}" /></div>
        <span class="text-xs text-muted">Tip: USB barcode scanners work directly in this search box (press Enter to lookup).</span>
      </div>
      <div class="table-wrap">
        <table class="data-table">
          <thead><tr><th>Barcode</th><th>SKU</th><th>Product</th><th>Style / Colour</th><th>Size</th><th class="num">Stock</th><th class="num">Price</th><th class="text-right">Label</th></tr></thead>
          <tbody>
            ${rows.slice(0, 120).map(r => `
              <tr>
                <td style="width:165px">${renderCode128Svg(r.barcode, 28)}</td>
                <td class="mono fw-600">${esc(r.sku)}</td>
                <td>${esc(r.productTitle)}</td>
                <td class="text-sm"><span class="mono">${esc(r.styleCode)}</span> · ${esc(r.colour)}</td>
                <td><strong>${esc(r.size)}</strong></td>
                <td class="num"><span class="badge ${r.qty <= 0 ? 'badge-danger' : (r.qty <= r.reorder ? 'badge-warning' : 'badge-success')}">${r.qty}</span></td>
                <td class="num">${esc(fmtMoney(r.price))}</td>
                <td class="text-right"><button class="btn btn-sm btn-secondary" data-blabel="${esc(r.sku)}">Print</button></td>
              </tr>`).join('') || `<tr><td colspan="8"><div class="empty-state"><strong>No matching SKUs</strong></div></td></tr>`}
          </tbody>
        </table>
      </div>
    </div>
  `;

  const searchInp = root.querySelector('#sku-search');
  searchInp.oninput = debounce((e) => { skuSearch = e.target.value; renderSkus(root, { app }); }, 200);
  searchInp.onkeydown = (e) => {
    if (e.key === 'Enter') {
      const term = searchInp.value.trim().toUpperCase();
      const match = allRows.find(r => r.sku.toUpperCase() === term || r.barcode.toUpperCase() === term);
      if (match) {
        app.toast(`Found: ${match.productTitle} (${match.colour} · ${match.size}) — Stock: ${match.qty}`, 'success', 4500);
      } else if (term) {
        app.toast(`No SKU/barcode found for "${term}"`, 'warning');
      }
    }
  };

  const labelHtml = (item) => `
    <div class="barcode-label">
      <div class="bl-brand">${esc(app.storeName())}</div>
      <div class="bl-title">${esc(item.productTitle)}</div>
      ${renderCode128Svg(item.barcode, 38)}
      <div class="bl-meta"><span>${esc(item.colour)} · ${esc(item.size)}</span><strong>${esc(app.fmtMoney(item.price))}</strong></div>
    </div>`;

  root.querySelectorAll('[data-blabel]').forEach(btn => btn.onclick = () => {
    const item = allRows.find(r => r.sku === btn.dataset.blabel);
    if (item) triggerPrintHtml(`<div class="print-doc"><div class="barcode-sheet">${Array(3).fill(labelHtml(item)).join('')}</div></div>`);
  });

  root.querySelector('#sku-print-sheet').onclick = () => {
    const subset = rows.slice(0, 60);
    if (!subset.length) return app.toast('No SKUs to print.', 'warning');
    triggerPrintHtml(`<div class="print-doc"><div class="barcode-sheet">${subset.map(labelHtml).join('')}</div></div>`);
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
            skuSearch = hit.sku;
            app.closeModal();
            app.toast(`Scanned: ${hit.productTitle} (${hit.colour}/${hit.size}) · Qty: ${hit.qty}`, 'success', 5000);
            renderSkus(root, { app });
          } else {
            app.toast(`No product matches barcode "${term}"`, 'warning');
          }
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
          video.srcObject = stream;
          video.classList.remove('hidden');
          status.textContent = 'Point camera at a Code 128 barcode…';
          const detector = new BarcodeDetector({ formats: ['code_128', 'ean_13', 'qr_code'] });
          const tick = async () => {
            if (!stream) return;
            try {
              const found = await detector.detect(video);
              if (found.length) { lookup(found[0].rawValue); return; }
            } catch {}
            requestAnimationFrame(tick);
          };
          tick();
        } catch (err) {
          status.className = 'alert alert-warning';
          status.textContent = 'Camera access denied or unavailable. Use manual/USB barcode input below.';
        }
      },
      onClose: () => { if (stream) { stream.getTracks().forEach(t => t.stop()); stream = null; } }
    });
  };
}

// ============================================================================
// 3. COLOURWAY MANAGEMENT (Separate product docs linked by uppercase styleCode)
// ============================================================================
let cwSearch = '';

export async function renderColourways(root, { app }) {
  const { state, fmtMoney } = app;
  const groups = new Map();
  state.cache.products.forEach(p => {
    const code = (p.styleCode || 'UNASSIGNED').toUpperCase();
    if (!groups.has(code)) groups.set(code, []);
    groups.get(code).push(p);
  });

  const q = cwSearch.trim().toLowerCase();
  const entries = [...groups.entries()].filter(([code, list]) =>
    !q || code.toLowerCase().includes(q) || list.some(p => (p.title || '').toLowerCase().includes(q) || (p.colour || '').toLowerCase().includes(q))
  ).sort((a, b) => b[1].length - a[1].length || a[0].localeCompare(b[0]));

  root.innerHTML = `
    <div class="view-header">
      <div class="view-header-meta"><h2>Colourway Management</h2><p>Each colourway is an independent product document sharing the same uppercase <code>styleCode</code>.</p></div>
      <div class="btn-row">
        <button class="btn btn-secondary" id="cw-link-btn">${icon('link', 15)} Link Existing Product</button>
      </div>
    </div>

    <div class="panel mb-3">
      <div class="toolbar" style="border-radius:var(--radius);border-bottom:0">
        <div class="search-field">${icon('search', 14)}<input id="cw-search" type="search" placeholder="Search style code, product, or colour…" value="${esc(cwSearch)}" /></div>
        <span class="text-xs text-muted">${entries.length} style group(s) · Storefront shows "More Colors" automatically for groups with 2+ active colourways.</span>
      </div>
    </div>

    ${entries.length ? entries.map(([code, list]) => {
      const sizes = [...new Set(list.flatMap(p => Object.keys(p.sizeStock || {})))];
      return `
        <div class="colourway-group">
          <div class="colourway-group-head">
            <div>
              <strong class="mono" style="font-size:15px">${esc(code)}</strong>
              <span class="badge ${list.length > 1 ? 'badge-accent' : ''}" style="margin-left:8px">${list.length} colourway${list.length > 1 ? 's' : ''}</span>
            </div>
            <button class="btn btn-sm btn-primary" data-cw-add="${esc(code)}">${icon('plus', 13)} Add Colourway to ${esc(code)}</button>
          </div>
          <div class="colourway-cards">
            ${list.map(p => {
              const img = safeUrl((p.images || [])[0] || '');
              const stock = Number(p.totalStock ?? Object.values(p.sizeStock || {}).reduce((s, n) => s + Number(n || 0), 0));
              return `
                <div class="colourway-card">
                  ${img ? `<img class="colourway-card-img" src="${esc(img)}" alt="${esc(p.title)}" />` : `<div class="colourway-card-img" style="display:grid;place-items:center;color:var(--ink-muted);font-size:12px">No Image</div>`}
                  <div class="colourway-card-body">
                    <div class="fw-600 text-sm">${esc(p.title)}</div>
                    <div class="text-xs"><span class="swatch" style="background:${esc(p.colourHex || '#141619')}"></span><strong>${esc(p.colour || 'Standard')}</strong> · ${esc(fmtMoney(p.price || 0))}</div>
                    <div class="text-xs text-muted">Total stock: <strong>${stock}</strong> · <span class="badge ${p.active !== false ? 'badge-success' : 'badge-danger'}">${p.active !== false ? 'Active' : 'Inactive'}</span></div>
                    <div class="btn-row mt-2">
                      <button class="btn btn-sm btn-secondary" data-cw-edit="${esc(p.id)}">Edit</button>
                      ${list.length > 1 ? `<button class="btn btn-sm btn-ghost text-danger" data-cw-unlink="${esc(p.id)}">Unlink</button>` : ''}
                    </div>
                  </div>
                </div>`;
            }).join('')}
          </div>
          <div class="table-wrap" style="border-top:1px solid var(--border)">
            <table class="data-table compact">
              <thead><tr><th>Colourway (Derived View)</th>${sizes.map(s => `<th class="num">${esc(s)}</th>`).join('')}<th class="num">Total</th></tr></thead>
              <tbody>
                ${list.map(p => `<tr>
                  <td><span class="swatch" style="background:${esc(p.colourHex || '#141619')}"></span>${esc(p.colour || 'Standard')}</td>
                  ${sizes.map(s => {
                    const q = p.sizeStock?.[s];
                    return `<td class="num">${q === undefined ? '—' : `<span class="${q <= 0 ? 'text-danger' : ''}">${q}</span>`}</td>`;
                  }).join('')}
                  <td class="num fw-600">${Object.values(p.sizeStock || {}).reduce((s, n) => s + Number(n || 0), 0)}</td>
                </tr>`).join('')}
              </tbody>
            </table>
          </div>
        </div>`;
    }).join('') : `<div class="panel"><div class="empty-state"><strong>No style groups found</strong><p>Create products with uppercase style codes (e.g. XC101) to link colourways.</p></div></div>`}
  `;

  root.querySelector('#cw-search').oninput = debounce((e) => { cwSearch = e.target.value; renderColourways(root, { app }); }, 200);
  root.querySelectorAll('[data-cw-edit]').forEach(b => b.onclick = () => {
    const p = state.cache.products.find(x => x.id === b.dataset.cwEdit);
    openProductModal(p, app, () => renderColourways(root, { app }));
  });
  root.querySelectorAll('[data-cw-add]').forEach(b => b.onclick = () => {
    const base = groups.get(b.dataset.cwAdd)?.[0];
    openProductModal({
      ...base, id: null, colour: '', colourHex: '#141619', images: [], slug: '',
      title: (base?.title || '').replace(/\s*[–-]\s*[^–-]+$/, ''),
      sizeStock: Object.fromEntries(Object.keys(base?.sizeStock || { S: 0, M: 0, L: 0, XL: 0 }).map(k => [k, 0])),
      sizeSkus: {}, sizeBarcodes: {}
    }, app, () => renderColourways(root, { app }), { isColourway: true, presetCost: base ? app.getCostPrice(base.id) : '' });
  });
  root.querySelectorAll('[data-cw-unlink]').forEach(b => b.onclick = async () => {
    const p = state.cache.products.find(x => x.id === b.dataset.cwUnlink);
    const newCode = `${p.styleCode}-SEP${Math.random().toString(36).slice(2, 5).toUpperCase()}`;
    const ok = await app.confirmDialog({ title: 'Unlink Colourway?', message: `Assign a separate style code <code>${newCode}</code> to <strong>${esc(p.title)}</strong> so it is no longer grouped with ${esc(p.styleCode)}?`, confirmText: 'Unlink' });
    if (!ok) return;
    try {
      await updateDoc(doc(db, COLLECTIONS.products, p.id), { styleCode: newCode, updatedAt: serverTimestamp() });
      await app.log('COLOURWAY_UNLINKED', 'product', p.id, `${p.styleCode} → ${newCode}`);
      await app.refresh(['products']);
      renderColourways(root, { app });
    } catch (err) { app.toast(friendlyFirebaseError(err), 'error'); }
  });
  root.querySelector('#cw-link-btn').onclick = () => {
    app.openModal({
      title: 'Link Existing Product to Style Code',
      body: `
        <div class="field"><label>Select Product</label><select id="lk-prod">${state.cache.products.map(p => `<option value="${esc(p.id)}">${esc(p.title)} (${esc(p.styleCode || '—')} · ${esc(p.colour || 'Std')})</option>`).join('')}</select></div>
        <div class="field"><label>Target Uppercase Style Code</label><input id="lk-code" type="text" class="mono" style="text-transform:uppercase" placeholder="XC101" /></div>
      `,
      footer: `<button class="btn btn-secondary" id="lk-no">Cancel</button><button class="btn btn-primary" id="lk-yes">Link Product</button>`,
      onMount: (mb, mf) => {
        mf.querySelector('#lk-no').onclick = app.closeModal;
        mf.querySelector('#lk-yes').onclick = async () => {
          const id = mb.querySelector('#lk-prod').value;
          const code = mb.querySelector('#lk-code').value.trim().toUpperCase();
          if (!code) return app.toast('Enter a style code.', 'warning');
          try {
            await updateDoc(doc(db, COLLECTIONS.products, id), { styleCode: code, updatedAt: serverTimestamp() });
            await app.log('COLOURWAY_LINKED', 'product', id, `Linked to styleCode ${code}`);
            await app.refresh(['products']);
            app.closeModal(); app.toast('Product linked to colourway group.', 'success');
            renderColourways(root, { app });
          } catch (err) { app.toast(friendlyFirebaseError(err), 'error'); }
        };
      }
    });
  };
}

// ============================================================================
// 4. CATEGORY MANAGEMENT
// ============================================================================
export async function renderCategories(root, { app }) {
  const { state } = app;
  const cats = state.cache.categories;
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
      <div class="table-wrap">
        <table class="data-table">
          <thead><tr><th>Order</th><th>Category</th><th>Slug</th><th class="num">Products (Act / Inact)</th><th>Status</th><th class="text-right">Actions</th></tr></thead>
          <tbody>
            ${cats.length ? cats.map((c, idx) => {
              const cnt = prodCount(c.id, c.name);
              return `<tr>
                <td style="width:90px">
                  <div class="btn-row" style="gap:2px">
                    <span class="mono text-xs" style="width:18px">${idx + 1}</span>
                    <button class="icon-btn sm" data-cmove="${esc(c.id)}:-1" ${idx === 0 ? 'disabled' : ''}>↑</button>
                    <button class="icon-btn sm" data-cmove="${esc(c.id)}:1" ${idx === cats.length - 1 ? 'disabled' : ''}>↓</button>
                  </div>
                </td>
                <td><div class="cell-product">${c.imageUrl ? `<img class="thumb sq" src="${esc(safeUrl(c.imageUrl))}" alt="${esc(c.name)}" />` : `<div class="thumb-placeholder sq">CAT</div>`}<div><strong>${esc(c.name)}</strong><div class="text-xs text-muted truncate" style="max-width:240px">${esc(c.description || '')}</div></div></div></td>
                <td class="mono text-xs">${esc(c.slug || '')}</td>
                <td class="num">${cnt.total} <span class="text-muted text-xs">(${cnt.active} / ${cnt.inactive})</span></td>
                <td><span class="badge ${c.active !== false ? 'badge-success' : 'badge-danger'}">${c.active !== false ? 'Active' : 'Inactive'}</span></td>
                <td class="text-right">
                  <button class="icon-btn sm" data-cedit="${esc(c.id)}">${icon('edit', 14)}</button>
                  <button class="icon-btn sm text-danger" data-cdel="${esc(c.id)}">${icon('trash', 14)}</button>
                </td>
              </tr>`;
            }).join('') : `<tr><td colspan="6"><div class="empty-state"><strong>No categories configured</strong><p>Click "Seed Initial 9 Categories" to create Shirts, T-shirts, Pants, Jeans, Shorts, Hoodies, Jackets, Socks &amp; Underwears.</p></div></td></tr>`}
          </tbody>
        </table>
      </div>
    </div>
  `;

  root.querySelector('#cat-seed-btn').onclick = async () => {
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
  };

  const openCatModal = (cat = null) => {
    app.openModal({
      title: cat ? `Edit Category — ${cat.name}` : 'Add Category',
      body: `
        <div class="field"><label>Category Name *</label><input id="ct-name" type="text" value="${esc(cat?.name || '')}" /></div>
        <div class="form-grid">
          <div class="field"><label>Slug</label><input id="ct-slug" type="text" value="${esc(cat?.slug || '')}" placeholder="auto" /></div>
          <div class="field"><label>Sort Order</label><input id="ct-order" type="number" value="${cat?.sortOrder ?? cats.length + 1}" /></div>
        </div>
        <div class="field"><label>Category Image URL</label><input id="ct-img" type="url" value="${esc(cat?.imageUrl || '')}" /></div>
        <div class="field"><label>Description</label><textarea id="ct-desc" rows="2">${esc(cat?.description || '')}</textarea></div>
        <label class="switch"><input type="checkbox" id="ct-active" ${cat?.active !== false ? 'checked' : ''} /><span class="switch-track"></span><span>Active (Visible on Storefront)</span></label>
      `,
      footer: `<button class="btn btn-secondary" id="ct-no">Cancel</button><button class="btn btn-primary" id="ct-yes">Save Category</button>`,
      onMount: (mb, mf) => {
        mf.querySelector('#ct-no').onclick = app.closeModal;
        mf.querySelector('#ct-yes').onclick = async () => {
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
            await app.log(cat ? 'CATEGORY_UPDATED' : 'CATEGORY_CREATED', 'category', slug, name);
            await app.refresh(['categories']);
            app.closeModal(); app.toast('Category saved.', 'success');
            renderCategories(root, { app });
          } catch (err) { app.toast(friendlyFirebaseError(err), 'error'); }
        };
      }
    });
  };

  root.querySelector('#cat-add-btn').onclick = () => openCatModal(null);
  root.querySelectorAll('[data-cedit]').forEach(b => b.onclick = () => openCatModal(cats.find(x => x.id === b.dataset.cedit)));
  root.querySelectorAll('[data-cmove]').forEach(b => b.onclick = async () => {
    const [id, dir] = b.dataset.cmove.split(':');
    const idx = cats.findIndex(x => x.id === id);
    const swap = idx + Number(dir);
    if (swap < 0 || swap >= cats.length) return;
    await updateDoc(doc(db, COLLECTIONS.categories, cats[idx].id), { sortOrder: swap + 1 });
    await updateDoc(doc(db, COLLECTIONS.categories, cats[swap].id), { sortOrder: idx + 1 });
    await app.refresh(['categories']);
    renderCategories(root, { app });
  });
  root.querySelectorAll('[data-cdel]').forEach(b => b.onclick = async () => {
    const c = cats.find(x => x.id === b.dataset.cdel);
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
          mf.querySelector('#re-yes').onclick = async () => {
            const target = others.find(o => o.id === mb.querySelector('#re-cat').value);
            try {
              for (const p of used) await updateDoc(doc(db, COLLECTIONS.products, p.id), { categoryId: target.id, categoryName: target.name, category: target.name });
              await deleteDoc(doc(db, COLLECTIONS.categories, c.id));
              await app.log('CATEGORY_DELETED', 'category', c.id, `Deleted after reassigning ${used.length} products to ${target.name}`);
              await app.refresh(['categories', 'products']);
              app.closeModal(); app.toast('Products reassigned and category deleted.', 'success');
              renderCategories(root, { app });
            } catch (err) { app.toast(friendlyFirebaseError(err), 'error'); }
          };
        }
      });
    }
    const ok = await app.confirmDialog({ title: 'Delete Category', message: `Delete <strong>${esc(c.name)}</strong>?`, confirmText: 'Delete', danger: true });
    if (!ok) return;
    await deleteDoc(doc(db, COLLECTIONS.categories, c.id));
    await app.log('CATEGORY_DELETED', 'category', c.id, c.name);
    await app.refresh(['categories']);
    renderCategories(root, { app });
  });
}

// ============================================================================
// 5. BRAND MANAGEMENT
// ============================================================================
export async function renderBrands(root, { app }) {
  const { state } = app;
  const brands = state.cache.brands;
  root.innerHTML = `
    <div class="view-header">
      <div class="view-header-meta"><h2>Brands</h2><p>Manage brand identities, logos, and product counts.</p></div>
      <button class="btn btn-primary" id="br-add-btn">${icon('plus', 15)} Add Brand</button>
    </div>
    <div class="panel">
      <div class="table-wrap">
        <table class="data-table">
          <thead><tr><th>Brand</th><th>Description</th><th class="num">Products</th><th>Status</th><th class="text-right">Actions</th></tr></thead>
          <tbody>
            ${brands.length ? brands.map(b => {
              const cnt = state.cache.products.filter(p => p.brandId === b.id || p.brandName === b.name).length;
              return `<tr>
                <td><div class="cell-product">${b.logoUrl ? `<img class="thumb sq" src="${esc(safeUrl(b.logoUrl))}" alt="${esc(b.name)}" />` : `<div class="thumb-placeholder sq">BR</div>`}<strong>${esc(b.name)}</strong></div></td>
                <td class="text-sm text-muted">${esc(b.description || '—')}</td>
                <td class="num">${cnt}</td>
                <td><span class="badge ${b.active !== false ? 'badge-success' : 'badge-danger'}">${b.active !== false ? 'Active' : 'Inactive'}</span></td>
                <td class="text-right">
                  <button class="icon-btn sm" data-bedit="${esc(b.id)}">${icon('edit', 14)}</button>
                  <button class="icon-btn sm text-danger" data-bdel="${esc(b.id)}">${icon('trash', 14)}</button>
                </td>
              </tr>`;
            }).join('') : `<tr><td colspan="5"><div class="empty-state"><strong>No brands yet</strong><p>Add your house label (e.g. XC MEN) or partner brands.</p></div></td></tr>`}
          </tbody>
        </table>
      </div>
    </div>
  `;

  const openBrandModal = (b = null) => {
    app.openModal({
      title: b ? `Edit Brand — ${b.name}` : 'Add Brand',
      body: `
        <div class="field"><label>Brand Name *</label><input id="br-name" type="text" value="${esc(b?.name || '')}" /></div>
        <div class="field"><label>Logo URL</label><input id="br-logo" type="url" value="${esc(b?.logoUrl || '')}" /></div>
        <div class="field"><label>Description</label><textarea id="br-desc" rows="2">${esc(b?.description || '')}</textarea></div>
        <div class="field"><label>Sort Order</label><input id="br-ord" type="number" value="${b?.sortOrder ?? brands.length + 1}" /></div>
        <label class="switch"><input type="checkbox" id="br-act" ${b?.active !== false ? 'checked' : ''} /><span class="switch-track"></span><span>Active</span></label>
      `,
      footer: `<button class="btn btn-secondary" id="br-no">Cancel</button><button class="btn btn-primary" id="br-yes">Save Brand</button>`,
      onMount: (mb, mf) => {
        mf.querySelector('#br-no').onclick = app.closeModal;
        mf.querySelector('#br-yes').onclick = async () => {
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
            await app.log(b ? 'BRAND_UPDATED' : 'BRAND_CREATED', 'brand', id, name);
            await app.refresh(['brands']);
            app.closeModal(); renderBrands(root, { app });
          } catch (err) { app.toast(friendlyFirebaseError(err), 'error'); }
        };
      }
    });
  };
  root.querySelector('#br-add-btn').onclick = () => openBrandModal(null);
  root.querySelectorAll('[data-bedit]').forEach(el => el.onclick = () => openBrandModal(brands.find(x => x.id === el.dataset.bedit)));
  root.querySelectorAll('[data-bdel]').forEach(el => el.onclick = async () => {
    const b = brands.find(x => x.id === el.dataset.bdel);
    const used = state.cache.products.filter(p => p.brandId === b.id || p.brandName === b.name).length;
    if (used) return app.toast(`Cannot delete "${b.name}" — ${used} product(s) still reference it.`, 'error');
    const ok = await app.confirmDialog({ title: 'Delete Brand', message: `Delete <strong>${esc(b.name)}</strong>?`, confirmText: 'Delete', danger: true });
    if (!ok) return;
    await deleteDoc(doc(db, COLLECTIONS.brands, b.id));
    await app.log('BRAND_DELETED', 'brand', b.id, b.name);
    await app.refresh(['brands']); renderBrands(root, { app });
  });
}

// ============================================================================
// 6. INVENTORY & STOCK MOVEMENT HISTORY
// ============================================================================
let invTab = 'stock';
let invSearch = '';

export async function renderInventory(root, { app }) {
  const { state, fmtMoney, getCostPrice } = app;
  const rows = buildSkuRows(state.cache.products, getCostPrice);
  const q = invSearch.trim().toLowerCase();
  const filtered = rows.filter(r => !q || [r.productTitle, r.styleCode, r.sku, r.colour, r.category, r.size].join(' ').toLowerCase().includes(q));
  const alertRows = filtered.filter(r => r.qty <= r.reorder);
  const logs = state.cache.inventoryLogs.filter(l => !q || [l.productTitle, l.sku, l.reason, l.movementType, l.adminEmail].join(' ').toLowerCase().includes(q));

  root.innerHTML = `
    <div class="view-header">
      <div class="view-header-meta"><h2>Inventory &amp; Stock Logs</h2><p>Every stock change is atomic and requires a mandatory reason recorded in <code>inventory_logs</code>.</p></div>
      <div class="btn-row"><button class="btn btn-secondary" id="inv-export">${icon('download', 15)} Export CSV</button></div>
    </div>

    <div class="tabs">
      <button class="tab-btn ${invTab === 'stock' ? 'active' : ''}" data-itab="stock">Stock Ledger <span class="tab-count">${rows.length}</span></button>
      <button class="tab-btn ${invTab === 'alerts' ? 'active' : ''}" data-itab="alerts">Low / Out Alerts <span class="tab-count">${rows.filter(r => r.qty <= r.reorder).length}</span></button>
      <button class="tab-btn ${invTab === 'logs' ? 'active' : ''}" data-itab="logs">Movement History <span class="tab-count">${state.cache.inventoryLogs.length}</span></button>
    </div>

    <div class="panel">
      <div class="toolbar">
        <div class="search-field">${icon('search', 14)}<input id="inv-search" type="search" placeholder="Search product, SKU, reason…" value="${esc(invSearch)}" /></div>
      </div>
      <div class="table-wrap">
        ${invTab === 'logs' ? `
          <table class="data-table">
            <thead><tr><th>Timestamp</th><th>Type</th><th>Product / SKU</th><th>Size</th><th class="num">Prev</th><th class="num">Change</th><th class="num">New</th><th>Reason / Admin</th></tr></thead>
            <tbody>
              ${logs.length ? logs.map(l => `
                <tr>
                  <td class="text-xs">${esc(fmtDate(l.createdAtMs || l.timestamp, true))}</td>
                  <td><span class="badge ${l.change > 0 ? 'badge-success' : 'badge-warning'}">${esc(l.movementType)}</span></td>
                  <td><div class="fw-600 text-sm">${esc(l.productTitle)}</div><div class="mono text-xs text-muted">${esc(l.sku)}</div></td>
                  <td>${esc(l.size)}</td>
                  <td class="num">${l.previousStock}</td>
                  <td class="num fw-600 ${l.change > 0 ? 'text-success' : 'text-danger'}">${l.change > 0 ? '+' : ''}${l.change}</td>
                  <td class="num fw-600">${l.newStock}</td>
                  <td class="text-xs">${esc(l.reason)}<div class="text-muted">${esc(l.adminEmail || l.adminName || '')}${l.relatedRef ? ` · Ref: ${esc(l.relatedRef)}` : ''}</div></td>
                </tr>`).join('') : `<tr><td colspan="8"><div class="empty-state"><strong>No stock movements recorded yet</strong></div></td></tr>`}
            </tbody>
          </table>
        ` : `
          <table class="data-table">
            <thead><tr><th>Product</th><th>SKU</th><th>Colour / Size</th><th class="num">Stock</th><th class="num">Reorder</th><th class="num">Cost</th><th class="num">Stock Value</th><th>Last Updated</th><th class="text-right">Adjust</th></tr></thead>
            <tbody>
              ${(invTab === 'alerts' ? alertRows : filtered).slice(0, 150).map(r => `
                <tr>
                  <td><div class="fw-600">${esc(r.productTitle)}</div><div class="text-xs text-muted">${esc(r.styleCode)} · ${esc(r.category)}</div></td>
                  <td class="mono text-xs">${esc(r.sku)}</td>
                  <td class="text-sm">${esc(r.colour)} / <strong>${esc(r.size)}</strong></td>
                  <td class="num"><span class="badge ${r.qty <= 0 ? 'badge-danger' : (r.qty <= r.reorder ? 'badge-warning' : 'badge-success')}">${r.qty}</span></td>
                  <td class="num text-muted">${r.reorder}</td>
                  <td class="num text-sm">${esc(fmtMoney(r.cost))}</td>
                  <td class="num fw-600">${esc(fmtMoney(r.stockValue))}</td>
                  <td class="text-xs text-muted">${esc(fmtDate(r.updatedAt))}</td>
                  <td class="text-right"><button class="btn btn-sm btn-secondary" data-adj="${esc(r.productId)}::${esc(r.size)}">Adjust</button></td>
                </tr>`).join('') || `<tr><td colspan="9"><div class="empty-state"><strong>${invTab === 'alerts' ? 'No low-stock alerts!' : 'No inventory rows'}</strong></div></td></tr>`}
            </tbody>
          </table>
        `}
      </div>
    </div>
  `;

  root.querySelectorAll('[data-itab]').forEach(b => b.onclick = () => { invTab = b.dataset.itab; renderInventory(root, { app }); });
  root.querySelector('#inv-search').oninput = debounce((e) => { invSearch = e.target.value; renderInventory(root, { app }); }, 200);
  root.querySelector('#inv-export').onclick = () => {
    downloadCsv('xcmen-inventory', ['productTitle', 'styleCode', 'sku', 'colour', 'category', 'size', 'qty', 'reorder', 'cost', 'stockValue'], rows);
    app.toast('Inventory exported to CSV.', 'success');
  };
  root.querySelectorAll('[data-adj]').forEach(btn => {
    btn.onclick = () => {
      const [productId, size] = btn.dataset.adj.split('::');
      const r = rows.find(x => x.productId === productId && x.size === size);
      app.openModal({
        title: `Adjust Stock — ${r.productTitle} (${r.colour} / ${size})`,
        subtitle: `Current stock: ${r.qty} units · SKU: ${r.sku}`,
        body: `
          <div class="form-grid">
            <div class="field"><label>Movement Type</label><select id="ad-type"><option value="MANUAL_IN">Stock IN (+)</option><option value="MANUAL_OUT">Stock OUT (−)</option><option value="STOCK_CORRECTION">Set Exact Count (Correction)</option></select></div>
            <div class="field"><label>Quantity</label><input id="ad-qty" type="number" min="0" value="1" /></div>
            <div class="field"><label>Reorder Alert Level</label><input id="ad-reorder" type="number" min="0" value="${r.reorder}" /></div>
            <div class="field"><label>Related Ref (optional)</label><input id="ad-ref" type="text" placeholder="Invoice / PO / Audit ID" /></div>
            <div class="field col-span-2"><label>Mandatory Reason *</label><input id="ad-reason" type="text" placeholder="e.g. Received showroom transfer / Physical count correction" /></div>
          </div>
        `,
        footer: `<button class="btn btn-secondary" id="ad-no">Cancel</button><button class="btn btn-primary" id="ad-yes">Commit Adjustment</button>`,
        onMount: (mb, mf) => {
          mf.querySelector('#ad-no').onclick = app.closeModal;
          mf.querySelector('#ad-yes').onclick = async () => {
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
              await app.log('STOCK_ADJUSTED', 'product', productId, `${size}: ${res.previousStock} → ${res.newStock} (${type}: ${reason})`);
              await app.refresh(['products', 'inventoryLogs']);
              app.closeModal(); app.toast(`Stock updated: ${res.previousStock} → ${res.newStock}`, 'success');
              renderInventory(root, { app });
            } catch (err) { app.toast(friendlyFirebaseError(err), 'error'); }
          };
        }
      });
    };
  });
}

// ============================================================================
// 7. SUPPLIERS
// ============================================================================
export async function renderSuppliers(root, { app }) {
  const { state } = app;
  const list = state.cache.suppliers;
  root.innerHTML = `
    <div class="view-header">
      <div class="view-header-meta"><h2>Suppliers</h2><p>Manage garment vendors, contacts &amp; purchase order history.</p></div>
      <div class="btn-row">
        <button class="btn btn-secondary" id="sup-export">${icon('download', 15)} Export CSV</button>
        <button class="btn btn-primary" id="sup-add">${icon('plus', 15)} Add Supplier</button>
      </div>
    </div>
    <div class="panel">
      <div class="table-wrap">
        <table class="data-table">
          <thead><tr><th>Supplier</th><th>Contact Person</th><th>Phone / WhatsApp</th><th>Email</th><th>PO Count</th><th>Status</th><th class="text-right">Actions</th></tr></thead>
          <tbody>
            ${list.length ? list.map(s => {
              const pos = state.cache.purchaseOrders.filter(po => po.supplierId === s.id).length;
              return `<tr>
                <td><strong>${esc(s.name)}</strong></td>
                <td>${esc(s.contactPerson || '—')}</td>
                <td class="text-sm">${esc(s.phone || '—')}</td>
                <td class="text-sm">${esc(s.email || '—')}</td>
                <td>${pos}</td>
                <td><span class="badge ${s.active !== false ? 'badge-success' : 'badge-danger'}">${s.active !== false ? 'Active' : 'Inactive'}</span></td>
                <td class="text-right">
                  <button class="icon-btn sm" data-sedit="${esc(s.id)}">${icon('edit', 14)}</button>
                  <button class="icon-btn sm text-danger" data-sdel="${esc(s.id)}">${icon('trash', 14)}</button>
                </td>
              </tr>`;
            }).join('') : `<tr><td colspan="7"><div class="empty-state"><strong>No suppliers yet</strong></div></td></tr>`}
          </tbody>
        </table>
      </div>
    </div>
  `;

  const openSupModal = (s = null) => {
    app.openModal({
      title: s ? `Edit Supplier — ${s.name}` : 'Add Supplier',
      body: `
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
      footer: `<button class="btn btn-secondary" id="sp-no">Cancel</button><button class="btn btn-primary" id="sp-yes">Save Supplier</button>`,
      onMount: (mb, mf) => {
        mf.querySelector('#sp-no').onclick = app.closeModal;
        mf.querySelector('#sp-yes').onclick = async () => {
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
            await app.log(s ? 'SUPPLIER_UPDATED' : 'SUPPLIER_CREATED', 'supplier', s?.id || name, name);
            await app.refresh(['suppliers']);
            app.closeModal(); renderSuppliers(root, { app });
          } catch (err) { app.toast(friendlyFirebaseError(err), 'error'); }
        };
      }
    });
  };
  root.querySelector('#sup-add').onclick = () => openSupModal(null);
  root.querySelectorAll('[data-sedit]').forEach(el => el.onclick = () => openSupModal(list.find(x => x.id === el.dataset.sedit)));
  root.querySelectorAll('[data-sdel]').forEach(el => el.onclick = async () => {
    const s = list.find(x => x.id === el.dataset.sdel);
    const hasPo = state.cache.purchaseOrders.some(po => po.supplierId === s.id);
    if (hasPo) return app.toast('Cannot delete supplier linked to purchase orders.', 'error');
    if (await app.confirmDialog({ title: 'Delete Supplier', message: `Delete <strong>${esc(s.name)}</strong>?`, confirmText: 'Delete', danger: true })) {
      await deleteDoc(doc(db, COLLECTIONS.suppliers, s.id));
      await app.refresh(['suppliers']); renderSuppliers(root, { app });
    }
  });
  root.querySelector('#sup-export').onclick = () => downloadCsv('xcmen-suppliers', ['id', 'name', 'contactPerson', 'phone', 'whatsapp', 'email', 'address'], list);
}

// ============================================================================
// 8. PURCHASE ORDERS (Stock ONLY increases on Receive!)
// ============================================================================
export async function renderPurchaseOrders(root, { app }) {
  const { state, fmtMoney } = app;
  const pos = state.cache.purchaseOrders;

  root.innerHTML = `
    <div class="view-header">
      <div class="view-header-meta"><h2>Purchase Orders</h2><p>Inventory increases strictly when stock is marked received — generating <code>PURCHASE_IN</code> logs.</p></div>
      <div class="btn-row">
        <button class="btn btn-secondary" id="po-export">${icon('download', 15)} Export CSV</button>
        <button class="btn btn-primary" id="po-add">${icon('plus', 15)} New Purchase Order</button>
      </div>
    </div>
    <div class="panel">
      <div class="table-wrap">
        <table class="data-table">
          <thead><tr><th>PO #</th><th>Supplier</th><th>Date</th><th>Expected</th><th class="num">Units</th><th class="num">Total</th><th>Status</th><th class="text-right">Actions</th></tr></thead>
          <tbody>
            ${pos.length ? pos.map(po => {
              const totalOrd = (po.items || []).reduce((s, i) => s + Number(i.orderedQty || 0), 0);
              const totalRec = (po.items || []).reduce((s, i) => s + Number(i.receivedQty || 0), 0);
              return `<tr>
                <td class="mono fw-600">${esc(po.poNumber || po.id.slice(0,8))}</td>
                <td>${esc(po.supplierName || '—')}</td>
                <td class="text-sm">${esc(fmtDate(po.orderDate || po.createdAt))}</td>
                <td class="text-sm">${esc(fmtDate(po.expectedDeliveryDate))}</td>
                <td class="num">${totalRec} / ${totalOrd}</td>
                <td class="num fw-600">${esc(fmtMoney(po.totalCost || 0))}</td>
                <td><span class="badge ${badgeClassForStatus(po.status)}">${esc(po.status || 'Draft')}</span></td>
                <td class="text-right">
                  <div class="btn-row" style="justify-content:flex-end;gap:4px">
                    ${!['Received','Cancelled'].includes(po.status) ? `<button class="btn btn-sm btn-success" data-porec="${esc(po.id)}">Receive</button>` : ''}
                    <button class="btn btn-sm btn-secondary" data-poprint="${esc(po.id)}">${icon('printer', 13)}</button>
                  </div>
                </td>
              </tr>`;
            }).join('') : `<tr><td colspan="8"><div class="empty-state"><strong>No purchase orders yet</strong></div></td></tr>`}
          </tbody>
        </table>
      </div>
    </div>
  `;

  root.querySelector('#po-export').onclick = () => downloadCsv('xcmen-purchase-orders', ['poNumber', 'supplierName', 'orderDate', 'expectedDeliveryDate', 'totalCost', 'status'], pos);
  root.querySelectorAll('[data-poprint]').forEach(b => b.onclick = () => app.printDocument('Purchase Order', pos.find(x => x.id === b.dataset.poprint)));

  root.querySelector('#po-add').onclick = () => {
    if (!state.cache.suppliers.length) return app.toast('Create a supplier first.', 'warning');
    if (!state.cache.products.length) return app.toast('Create a product first.', 'warning');
    const items = [{ productId: state.cache.products[0].id, size: Object.keys(state.cache.products[0].sizeStock || { M: 0 })[0] || 'M', orderedQty: 10, unitCost: app.getCostPrice(state.cache.products[0].id) || 0 }];
    app.openModal({
      title: 'Create Purchase Order',
      size: 'lg',
      body: `
        <div class="form-grid">
          <div class="field"><label>Supplier *</label><select id="po-sup">${state.cache.suppliers.map(s => `<option value="${esc(s.id)}">${esc(s.name)}</option>`).join('')}</select></div>
          <div class="field"><label>Status</label><select id="po-status"><option>Draft</option><option selected>Ordered</option></select></div>
          <div class="field"><label>Order Date</label><input id="po-date" type="date" value="${toInputDate(new Date())}" /></div>
          <div class="field"><label>Expected Delivery</label><input id="po-eta" type="date" /></div>
        </div>
        <div class="panel mb-3">
          <div class="panel-header"><h3>Line Items</h3><button type="button" class="btn btn-sm btn-secondary" id="po-add-line">${icon('plus', 13)} Add Line</button></div>
          <div class="panel-body" id="po-lines"></div>
        </div>
        <div class="field"><label>Notes</label><textarea id="po-notes" rows="2"></textarea></div>
      `,
      footer: `<button class="btn btn-secondary" id="po-no">Cancel</button><button class="btn btn-primary" id="po-yes">Create PO</button>`,
      onMount: (mb, mf) => {
        const renderLines = () => {
          const box = mb.querySelector('#po-lines');
          box.innerHTML = items.map((it, i) => `
            <div style="display:grid;grid-template-columns:2fr 70px 80px 95px auto;gap:8px;margin-bottom:8px;align-items:center">
              <select data-pl="${i}:productId">${state.cache.products.map(p => `<option value="${esc(p.id)}" ${p.id === it.productId ? 'selected' : ''}>${esc(p.title)} (${esc(p.colour || 'Std')})</option>`).join('')}</select>
              <input type="text" data-pl="${i}:size" value="${esc(it.size)}" placeholder="Size" />
              <input type="number" data-pl="${i}:orderedQty" value="${it.orderedQty}" min="1" placeholder="Qty" />
              <input type="number" data-pl="${i}:unitCost" value="${it.unitCost}" min="0" step="0.01" placeholder="Cost" />
              <button type="button" class="icon-btn sm text-danger" data-pldel="${i}">×</button>
            </div>`).join('') + `<div class="text-right fw-700 mt-2">Total: ${esc(fmtMoney(items.reduce((s, it) => s + Number(it.orderedQty || 0) * Number(it.unitCost || 0), 0)))}</div>`;
          box.querySelectorAll('[data-pl]').forEach(el => {
            el.oninput = el.onchange = () => {
              const [idx, k] = el.dataset.pl.split(':');
              items[Number(idx)][k] = (k === 'orderedQty' || k === 'unitCost') ? Number(el.value || 0) : el.value;
            };
          });
          box.querySelectorAll('[data-pldel]').forEach(el => el.onclick = () => { items.splice(Number(el.dataset.pldel), 1); renderLines(); });
        };
        renderLines();
        mb.querySelector('#po-add-line').onclick = () => { items.push({ productId: state.cache.products[0].id, size: 'M', orderedQty: 5, unitCost: 0 }); renderLines(); };
        mf.querySelector('#po-no').onclick = app.closeModal;
        mf.querySelector('#po-yes').onclick = async () => {
          const supId = mb.querySelector('#po-sup').value;
          const sup = state.cache.suppliers.find(s => s.id === supId);
          const clean = items.filter(i => i.productId && i.orderedQty > 0).map(i => {
            const p = state.cache.products.find(x => x.id === i.productId);
            return { productId: i.productId, productTitle: p?.title || '', colour: p?.colour || '', size: i.size.trim().toUpperCase(), orderedQty: i.orderedQty, receivedQty: 0, unitCost: i.unitCost };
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
            await app.log('PO_CREATED', 'purchase_order', ref.id, `${poNumber} for ${sup?.name} (${fmtMoney(totalCost)})`);
            await app.refresh(['purchaseOrders']);
            app.closeModal(); app.toast(`Purchase order ${poNumber} created.`, 'success');
            renderPurchaseOrders(root, { app });
          } catch (err) { app.toast(friendlyFirebaseError(err), 'error'); }
        };
      }
    });
  };

  root.querySelectorAll('[data-porec]').forEach(btn => {
    btn.onclick = () => {
      const po = pos.find(x => x.id === btn.dataset.porec);
      app.openModal({
        title: `Receive Stock — ${po.poNumber}`,
        subtitle: 'Enter units physically received today. Only received quantities are added to inventory.',
        size: 'lg',
        body: `
          <div class="table-wrap">
            <table class="data-table compact">
              <thead><tr><th>Product</th><th>Size</th><th class="num">Ordered</th><th class="num">Already Rec.</th><th class="num">Receive Now</th></tr></thead>
              <tbody>
                ${(po.items || []).map((it, i) => {
                  const rem = Math.max(0, Number(it.orderedQty || 0) - Number(it.receivedQty || 0));
                  return `<tr>
                    <td>${esc(it.productTitle)} (${esc(it.colour)})</td>
                    <td>${esc(it.size)}</td>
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
          mf.querySelector('#rc-yes').onclick = async () => {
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
          };
        }
      });
    };
  });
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
      <div class="view-header-meta"><h2>Bulk Import &amp; Export</h2><p>Validated product CSV import (never silently imports invalid rows) and full dataset exports.</p></div>
    </div>

    <div class="grid-2">
      <div class="panel">
        <div class="panel-header"><h3>1. Import Products via CSV</h3><button class="btn btn-sm btn-secondary" id="bio-tpl">${icon('download', 13)} Download Template</button></div>
        <div class="panel-body">
          <div id="bio-drop" class="dropzone">
            <strong>Click to upload or drag &amp; drop CSV</strong>
            <p class="text-xs text-muted mt-1">Format: <code>sizesAndStock</code> like <code>S:10|M:15|L:8</code>, <code>images</code> separated by <code>|</code></p>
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
            <div style="display:flex;align-items:center;justify-content:space-between;padding:8px 12px;border:1px solid var(--border);border-radius:8px">
              <div><strong>${esc(lbl)}</strong> <span class="text-xs text-muted">(${esc(cnt)})</span></div>
              <button class="btn btn-sm btn-secondary" data-exp="${k}">${icon('download', 13)} Export</button>
            </div>`).join('')}
        </div>
      </div>
    </div>
  `;

  root.querySelector('#bio-tpl').onclick = () => {
    downloadCsv('xcmen-product-import-template', TEMPLATE_HEADERS, [{
      title: 'Classic Oxford Shirt – Navy', styleCode: 'XC101', colour: 'Navy', colourHex: '#1e3a5f',
      category: 'Shirts', brand: 'XC MEN', price: 1499, costPrice: 620, sizeSystem: 'Alpha',
      sizesAndStock: 'S:10|M:20|L:15|XL:8', skus: '', description: 'Breathable 100% cotton oxford shirt.',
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
    box.querySelector('#bio-commit')?.addEventListener('click', async () => {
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
    });
  };

  const drop = root.querySelector('#bio-drop');
  const fileInp = root.querySelector('#bio-file');
  drop.onclick = () => fileInp.click();
  fileInp.onchange = () => handleFile(fileInp.files[0]);
  drop.ondragover = (e) => { e.preventDefault(); drop.classList.add('dragover'); };
  drop.ondragleave = () => drop.classList.remove('dragover');
  drop.ondrop = (e) => { e.preventDefault(); drop.classList.remove('dragover'); handleFile(e.dataTransfer.files[0]); };
}
