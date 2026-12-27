// ============================================================================
// XC MEN Admin Console — Growth, Storefront CMS, Settings, Reports & System
// ============================================================================

import {
  db, COLLECTIONS, DEFAULT_STORE_SETTINGS, ALL_PERMISSIONS, ROLE_PRESETS,
  doc, getDoc, setDoc, addDoc, updateDoc, deleteDoc, collection, serverTimestamp,
  toDate, friendlyFirebaseError
} from './firebase.js';
import {
  esc, icon, fmtNum, fmtDate, toInputDate, badgeClassForStatus,
  renderTemplate, whatsappLink, downloadCsv, bindLiveSearch, safeUrl, computeDateRange,
  PRESET_POLICIES, compareAlphaNum, paginate, renderPaginationBar, bindPagination,
  INDIAN_STATES, normalizeIndianState, lookupPostalPin, matchShippingZone
} from './utils.js';

// ============================================================================
// 1. COUPONS (`coupons/{UPPERCASE_CODE}` for exact-doc storefront validation)
// ============================================================================
let cpPage = 1;
export async function renderCoupons(root, { app }) {
  const { state, fmtMoney } = app;
  const list = [...state.cache.coupons].sort((a, b) => compareAlphaNum(a.code || a.id, b.code || b.id));
  const cpPg = paginate(list, cpPage);
  cpPage = cpPg.page;
  const pagedCps = cpPg.rows;

  root.innerHTML = `
    <div class="view-header">
      <div class="view-header-meta"><h2>Coupons</h2><p>Stored under uppercase doc ID <code>coupons/{CODE}</code> so the storefront validates via exact-document reads (no public list).</p></div>
      <button class="btn btn-primary" id="cp-add">${icon('plus', 15)} Create Coupon</button>
    </div>
    <div class="panel">
      <div class="table-wrap desktop-only-table">
        <table class="data-table">
          <thead><tr><th>Code</th><th>Discount</th><th>Min Order</th><th>Usage</th><th>Expiry</th><th>Status</th><th class="text-right" style="width:56px"></th></tr></thead>
          <tbody>
            ${pagedCps.length ? pagedCps.map(c => {
              const expired = c.expiryDate && new Date(c.expiryDate + 'T23:59:59') < new Date();
              return `<tr>
                <td class="mono fw-700">${esc(c.code || c.id)}</td>
                <td>${c.discountType === 'percentage' ? `${c.discountValue}%${c.maxDiscount ? ` (max ${esc(fmtMoney(c.maxDiscount))})` : ''}` : esc(fmtMoney(c.discountValue || 0))}</td>
                <td>${esc(fmtMoney(c.minOrderValue || 0))}</td>
                <td>${Number(c.usedCount || 0)} / ${Number(c.usageLimit || 0) === 0 ? '∞' : c.usageLimit}</td>
                <td class="text-sm">${c.expiryDate ? `${esc(fmtDate(c.expiryDate))}${expired ? ' <span class="badge badge-danger">Expired</span>' : ''}` : 'No expiry'}</td>
                <td><span class="badge ${c.active !== false && !expired ? 'badge-success' : 'badge-danger'}">${c.active !== false ? 'Active' : 'Inactive'}</span></td>
                <td class="text-right">${app.renderKebabTrigger(`cp:${c.id}`)}</td>
              </tr>`;
            }).join('') : `<tr><td colspan="7"><div class="empty-state"><strong>No coupons created</strong></div></td></tr>`}
          </tbody>
        </table>
      </div>
      <div class="mobile-card-list">
        ${pagedCps.length ? pagedCps.map(c => {
          const expired = c.expiryDate && new Date(c.expiryDate + 'T23:59:59') < new Date();
          return `
          <div class="mobile-entity-card">
            <div class="mec-head">
              <div class="mec-title-wrap">
                <strong class="mono">${esc(c.code || c.id)}</strong>
                <span class="text-xs text-muted">${c.discountType === 'percentage' ? `${c.discountValue}% off${c.maxDiscount ? ` (max ${esc(fmtMoney(c.maxDiscount))})` : ''}` : `${esc(fmtMoney(c.discountValue || 0))} off`}</span>
              </div>
              <div class="mec-head-right">${app.renderKebabTrigger(`cp:${c.id}`)}</div>
            </div>
            <div class="mec-meta-row text-xs text-muted">
              <span>Min: ${esc(fmtMoney(c.minOrderValue || 0))}</span>
              <span>Used: ${Number(c.usedCount || 0)} / ${Number(c.usageLimit || 0) === 0 ? '∞' : c.usageLimit}</span>
            </div>
            <div class="mec-badges">
              <span class="badge ${c.active !== false && !expired ? 'badge-success' : 'badge-danger'}">${c.active !== false ? 'Active' : 'Inactive'}</span>
              ${c.expiryDate ? `<span class="badge ${expired ? 'badge-danger' : ''}">${expired ? 'Expired · ' : 'Exp: '}${esc(fmtDate(c.expiryDate))}</span>` : `<span class="badge">No expiry</span>`}
            </div>
          </div>`;
        }).join('') : `<div class="empty-state"><strong>No coupons created</strong></div>`}
      </div>
      ${renderPaginationBar('cp', cpPg, 'coupon(s)')}
    </div>
  `;
  bindPagination(root, 'cp', () => cpPage, (p) => { cpPage = p; }, () => renderCoupons(root, { app }));

  const openCouponModal = (c = null) => {
    const draftKey = c ? `coupon:${c.id}` : 'coupon:new';
    let draftCtl = null;
    app.openModal({
      title: c ? `Edit Coupon — ${c.id}` : 'Create Coupon',
      size: 'lg',
      body: `
        <div id="cp-draft-slot"></div>
        <div style="display:flex;justify-content:flex-end;margin-bottom:6px"><span class="draft-status-pill hidden" data-draft-indicator></span></div>
        <div class="form-grid">
          <div class="field"><label>Coupon Code * (Uppercase)</label><input id="cp-code" class="mono" style="text-transform:uppercase" value="${esc(c?.code || c?.id || '')}" ${c ? 'disabled' : ''} placeholder="XCMEN10" /></div>
          <div class="field"><label>Discount Type</label><select id="cp-type"><option value="percentage" ${c?.discountType === 'percentage' ? 'selected' : ''}>Percentage (%)</option><option value="flat" ${c?.discountType === 'flat' ? 'selected' : ''}>Flat Amount</option></select></div>
          <div class="field"><label>Discount Value *</label><input id="cp-val" type="number" min="1" value="${esc(c?.discountValue ?? 10)}" /></div>
          <div class="field"><label>Max Discount Cap (for %)</label><input id="cp-max" type="number" min="0" value="${esc(c?.maxDiscount ?? '')}" placeholder="Optional" /></div>
          <div class="field"><label>Minimum Order Value</label><input id="cp-min" type="number" min="0" value="${esc(c?.minOrderValue ?? 0)}" /></div>
          <div class="field"><label>Expiry Date</label><input id="cp-exp" type="date" value="${esc(c?.expiryDate || '')}" /></div>
          <div class="field"><label>Total Usage Limit (0 = Unlimited)</label><input id="cp-lim" type="number" min="0" value="${esc(c?.usageLimit ?? 0)}" /></div>
          <div class="field"><label>Per-Customer Limit (0 = Unlimited)</label><input id="cp-per" type="number" min="0" value="${esc(c?.perCustomerLimit ?? 1)}" /></div>
          <div class="field col-span-2"><label>Applicable Categories (comma separated, blank = all)</label><input id="cp-cats" value="${esc((c?.applicableCategories || []).join(', '))}" placeholder="Shirts, T-shirts" /></div>
        </div>
        <label class="switch"><input type="checkbox" id="cp-act" ${c?.active !== false ? 'checked' : ''} /><span class="switch-track"></span><span>Active</span></label>
      `,
      footer: `<button type="button" class="btn btn-secondary" id="cp-draft" style="margin-right:auto">${icon('save', 14)} Save Draft</button><button class="btn btn-secondary" id="cp-no">Cancel</button><button class="btn btn-primary" id="cp-yes">Save Coupon</button>`,
      onMount: (mb, mf) => {
        draftCtl = app.attachFormDraft(mb, {
          key: draftKey, bannerHost: mb.querySelector('#cp-draft-slot'), saveBtn: mf.querySelector('#cp-draft'),
          getData: () => ({ code: mb.querySelector('#cp-code').value, type: mb.querySelector('#cp-type').value, val: mb.querySelector('#cp-val').value, max: mb.querySelector('#cp-max').value, min: mb.querySelector('#cp-min').value, exp: mb.querySelector('#cp-exp').value, lim: mb.querySelector('#cp-lim').value, per: mb.querySelector('#cp-per').value, cats: mb.querySelector('#cp-cats').value, act: mb.querySelector('#cp-act').checked }),
          applyData: (d) => { if (!c) mb.querySelector('#cp-code').value = d.code || ''; if (d.type) mb.querySelector('#cp-type').value = d.type; mb.querySelector('#cp-val').value = d.val ?? 10; mb.querySelector('#cp-max').value = d.max ?? ''; mb.querySelector('#cp-min').value = d.min ?? 0; mb.querySelector('#cp-exp').value = d.exp || ''; mb.querySelector('#cp-lim').value = d.lim ?? 0; mb.querySelector('#cp-per').value = d.per ?? 1; mb.querySelector('#cp-cats').value = d.cats || ''; mb.querySelector('#cp-act').checked = d.act !== false; }
        });
        mf.querySelector('#cp-no').onclick = app.closeModal;
        mf.querySelector('#cp-yes').onclick = (e) => app.withBtnLoading(e.currentTarget, async () => {
          const code = mb.querySelector('#cp-code').value.trim().toUpperCase().replace(/[^A-Z0-9_-]/g, '');
          const discountValue = Number(mb.querySelector('#cp-val').value || 0);
          if (!code || discountValue <= 0) return app.toast('Valid code and discount value required.', 'warning');
          const payload = {
            code, discountType: mb.querySelector('#cp-type').value, discountValue,
            maxDiscount: mb.querySelector('#cp-max').value ? Number(mb.querySelector('#cp-max').value) : null,
            minOrderValue: Math.max(0, Number(mb.querySelector('#cp-min').value || 0)),
            expiryDate: mb.querySelector('#cp-exp').value || '',
            usageLimit: Math.max(0, Math.floor(Number(mb.querySelector('#cp-lim').value || 0))),
            perCustomerLimit: Math.max(0, Math.floor(Number(mb.querySelector('#cp-per').value || 0))),
            applicableCategories: mb.querySelector('#cp-cats').value.split(',').map(x => x.trim()).filter(Boolean),
            active: mb.querySelector('#cp-act').checked,
            usedCount: c?.usedCount || 0,
            updatedAt: serverTimestamp()
          };
          try {
            await setDoc(doc(db, COLLECTIONS.coupons, code), c ? payload : { ...payload, createdAt: serverTimestamp() }, { merge: true });
            draftCtl?.clear();
            await app.log(c ? 'COUPON_UPDATED' : 'COUPON_CREATED', 'coupon', code, `${payload.discountType} ${discountValue}`);
            await app.refresh(['coupons']); app.closeModal(); app.toast('Coupon saved.', 'success'); renderCoupons(root, { app });
          } catch (err) { app.toast(friendlyFirebaseError(err), 'error'); }
        }, 'Saving…');
      },
      onClose: () => draftCtl?.destroy()
    });
  };
  root.querySelector('#cp-add').onclick = () => openCouponModal(null);

  app.bindKebabMenus(root, (key) => {
    const c = list.find(x => x.id === key.replace('cp:', ''));
    if (!c) return [];
    return [
      { label: 'Edit Coupon', icon: 'edit', onClick: () => openCouponModal(c) },
      { label: c.active !== false ? 'Deactivate' : 'Activate', icon: 'check', onClick: async () => { await updateDoc(doc(db, COLLECTIONS.coupons, c.id), { active: !(c.active !== false) }); await app.refresh(['coupons']); renderCoupons(root, { app }); } },
      { separator: true },
      {
        label: 'Delete Coupon', icon: 'trash', variant: 'danger',
        onClick: async () => {
          if (await app.confirmDialog({ title: 'Delete Coupon', message: `Delete coupon <code>${esc(c.id)}</code>?`, confirmText: 'Delete', danger: true })) {
            await deleteDoc(doc(db, COLLECTIONS.coupons, c.id));
            await app.log('COUPON_DELETED', 'coupon', c.id, `Deleted coupon ${c.id}`);
            await app.refresh(['coupons']); renderCoupons(root, { app });
          }
        }
      }
    ];
  });
}

// ============================================================================
// 2. MARKETING & PROMOTIONS (`settings/marketing`)
// ============================================================================
let mktTab = 'flash';

const DEFAULT_COLLECTION_CONFIGS = [
  { key: 'trending', label: 'Trending Now', layout: 'list', visible: true, limit: 8, builtin: true },
  { key: 'bestsellers', label: 'Bestsellers', layout: 'grid', visible: true, limit: 8, builtin: true },
  { key: 'newArrivals', label: 'New Arrivals', layout: 'list', visible: true, limit: 8, builtin: true },
  { key: 'sale', label: 'Sale', layout: 'grid', visible: true, limit: 8, builtin: true },
  { key: 'featured', label: 'Featured', layout: 'grid', visible: true, limit: 8, builtin: true },
  { key: 'limitedStock', label: 'Limited Stock', layout: 'list', visible: true, limit: 8, builtin: true }
];

function slugCollectionKey(label) {
  return String(label || '').trim().toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || `col-${Date.now()}`;
}

function normalizeCollectionConfigs(m) {
  const builtinKeys = new Set(DEFAULT_COLLECTION_CONFIGS.map(c => c.key));
  const existing = Array.isArray(m?.collectionConfigs) ? m.collectionConfigs : [];
  const out = [];
  const seen = new Set();

  existing.forEach(raw => {
    if (!raw || !raw.key || seen.has(raw.key)) return;
    seen.add(raw.key);
    const base = DEFAULT_COLLECTION_CONFIGS.find(d => d.key === raw.key);
    out.push({
      key: String(raw.key),
      label: String(raw.label || base?.label || raw.key).trim(),
      layout: raw.layout === 'grid' ? 'grid' : (raw.layout === 'list' ? 'list' : (base?.layout || 'grid')),
      visible: raw.visible !== false,
      limit: Math.min(24, Math.max(2, Number(raw.limit || base?.limit || 8))),
      builtin: builtinKeys.has(raw.key)
    });
  });

  DEFAULT_COLLECTION_CONFIGS.forEach(def => {
    if (!seen.has(def.key)) {
      seen.add(def.key);
      out.push({ ...def });
    }
  });

  Object.keys(m?.collections || {}).forEach(k => {
    if (!seen.has(k)) {
      seen.add(k);
      out.push({ key: k, label: k.replace(/[-_]+/g, ' ').replace(/\b\w/g, ch => ch.toUpperCase()), layout: 'grid', visible: true, limit: 8, builtin: false });
    }
  });

  return out;
}

export async function renderMarketing(root, { app }) {
  const { state } = app;
  if (!state.cache.marketing) {
    const snap = await getDoc(doc(db, COLLECTIONS.settings, 'marketing'));
    state.cache.marketing = snap.exists() ? snap.data() : {
      flashSales: [], discounts: [], bundles: [], bxgy: [],
      collections: { newArrivals: [], bestsellers: [], trending: [], sale: [], featured: [], limitedStock: [] },
      collectionConfigs: DEFAULT_COLLECTION_CONFIGS.map(c => ({ ...c }))
    };
  }
  const m = state.cache.marketing;
  if (mktTab === 'loyalty') mktTab = 'flash';
  const products = state.cache.products || [];
  const labelForCodeOrId = (token) => {
    const t = String(token || '').trim();
    const p = products.find(x => x.id === t || (x.styleCode && x.styleCode.toUpperCase() === t.toUpperCase()));
    return p ? `${p.title}${p.styleCode ? ` (${p.styleCode})` : ''}` : t;
  };
  const saveMkt = (msg, btn = null) => app.withBtnLoading(btn, async () => {
    try {
      const { loyalty: _removedLoyalty, ...cleanMkt } = m;
      state.cache.marketing = cleanMkt;
      await setDoc(doc(db, COLLECTIONS.settings, 'marketing'), { ...cleanMkt, updatedAt: serverTimestamp() });
      await app.log('MARKETING_UPDATED', 'settings', 'marketing', msg);
      app.toast(msg, 'success');
      renderMarketing(root, { app });
    } catch (err) { app.toast(friendlyFirebaseError(err), 'error'); }
  }, 'Saving…');

  root.innerHTML = `
    <div class="view-header">
      <div class="view-header-meta"><h2>Marketing &amp; Promotions</h2><p>Flash sales, bundles, Buy X Get Y, and ordered storefront collection sections (Grid or List view) stored in <code>settings/marketing</code>.</p></div>
    </div>
    <div class="tabs">
      ${[['flash','Flash Sales'],['bundles','Bundles & BXGY'],['collections','Collections']].map(([k, lbl]) =>
        `<button class="tab-btn ${mktTab === k ? 'active' : ''}" data-mtab="${k}">${lbl}</button>`).join('')}
    </div>
    <div class="panel"><div class="panel-body" id="mkt-body"></div></div>
  `;
  root.querySelectorAll('[data-mtab]').forEach(b => b.onclick = () => { mktTab = b.dataset.mtab; renderMarketing(root, { app }); });
  const body = root.querySelector('#mkt-body');

  if (mktTab === 'flash') {
    let selectedCodes = [];
    body.innerHTML = `
      <div class="form-grid-3">
        <div class="field"><label>Campaign Name</label><input id="fs-name" placeholder="Weekend Drop" /></div>
        <div class="field"><label>Discount (%)</label><input id="fs-disc" type="number" min="1" max="90" value="20" /></div>
        <div class="field"><label>End Date</label><input id="fs-end" type="date" /></div>
      </div>
      <div class="field">
        <label>Select Eligible Products (Searchable — leave empty for all products)</label>
        <div id="fs-prod-picker"></div>
        <div id="fs-chips" class="prod-chip-list"></div>
      </div>
      <button class="btn btn-primary btn-sm mb-4" id="fs-add">${icon('plus', 14)} Add Flash Sale</button>
      <div class="table-wrap"><table class="data-table compact"><thead><tr><th>Campaign</th><th class="num">Discount</th><th>Ends</th><th>Products / Styles</th><th>Status</th><th class="text-right">Action</th></tr></thead><tbody>
        ${(m.flashSales || []).map((f, i) => `<tr>
          <td><strong>${esc(f.name)}</strong></td>
          <td class="num">${f.discount}%</td>
          <td>${esc(f.endDate || '—')}</td>
          <td class="text-xs">${esc((f.styleCodes || []).map(labelForCodeOrId).join(', ') || 'All products')}</td>
          <td><span class="badge ${f.active !== false ? 'badge-success' : 'badge-danger'}">${f.active !== false ? 'Active' : 'Paused'}</span></td>
          <td class="text-right" style="white-space:nowrap">
            <button type="button" class="btn btn-sm btn-ghost" data-fstog="${i}">${f.active !== false ? 'Pause' : 'Resume'}</button>
            <button type="button" class="btn btn-sm btn-ghost text-danger" data-fsdel="${i}">Remove</button>
          </td>
        </tr>`).join('') || `<tr><td colspan="6" class="text-muted text-center" style="padding:18px">No flash sales configured.</td></tr>`}
      </tbody></table></div>`;

    const renderChips = () => {
      const box = body.querySelector('#fs-chips');
      box.innerHTML = selectedCodes.map((code, idx) => `
        <span class="prod-chip-item">${esc(labelForCodeOrId(code))}<button type="button" data-fsc-del="${idx}" title="Remove">×</button></span>`).join('');
      box.querySelectorAll('[data-fsc-del]').forEach(b => b.onclick = () => { selectedCodes.splice(Number(b.dataset.fscDel), 1); renderChips(); });
    };
    const pk = app.mountProductPicker(body.querySelector('#fs-prod-picker'), {
      products,
      placeholder: 'Search products to add to flash sale…',
      onSelect: (p) => {
        if (!p) return;
        const code = (p.styleCode || p.id).toUpperCase();
        if (!selectedCodes.includes(code)) { selectedCodes.push(code); renderChips(); }
        pk?.setValue('');
      }
    });
    renderChips();

    body.querySelector('#fs-add').onclick = (e) => {
      const name = body.querySelector('#fs-name').value.trim();
      if (!name) return app.toast('Campaign name required.', 'warning');
      m.flashSales = [...(m.flashSales || []), {
        name, discount: Number(body.querySelector('#fs-disc').value || 10),
        startDate: toInputDate(new Date()), endDate: body.querySelector('#fs-end').value,
        styleCodes: [...selectedCodes], active: true
      }];
      saveMkt(`Added flash sale: ${name}`, e.currentTarget);
    };
    body.querySelectorAll('[data-fstog]').forEach(b => b.onclick = (e) => {
      const idx = Number(b.dataset.fstog);
      m.flashSales[idx].active = m.flashSales[idx].active === false;
      saveMkt(m.flashSales[idx].active ? 'Flash sale resumed' : 'Flash sale paused', e.currentTarget);
    });
    body.querySelectorAll('[data-fsdel]').forEach(b => b.onclick = (e) => { m.flashSales.splice(Number(b.dataset.fsdel), 1); saveMkt('Removed flash sale', e.currentTarget); });
  } else if (mktTab === 'bundles') {
    let bnCodes = [];
    let bxCodes = [];
    body.innerHTML = `
      <div class="alert alert-info text-xs mb-3"><strong>Live on Storefront:</strong> Active Bundle Offers and Buy X Get Y rules apply automatically in Cart &amp; Checkout. Leave eligible products empty to apply storewide. If both apply to overlapping items, the larger discount is applied.</div>
      <div class="grid-2">
        <div>
          <h3 style="margin:0 0 10px;font-size:14px">Bundle Offer (Buy 2+ Save)</h3>
          <div class="form-grid">
            <div class="field col-span-2"><label>Offer Title</label><input id="bn-title" placeholder="Buy 2 Tees, Save ₹200" /></div>
            <div class="field"><label>Min Qty</label><input id="bn-qty" type="number" min="2" value="2" /></div>
            <div class="field"><label>Discount Value</label><input id="bn-val" type="number" min="1" value="15" /></div>
            <div class="field col-span-2"><label>Type</label><select id="bn-type"><option value="percentage">Percentage (%)</option><option value="flat">Flat ${esc(app.currency())}</option></select></div>
          </div>
          <div class="field">
            <label>Eligible Products (Optional — empty = all products)</label>
            <div id="bn-picker"></div>
            <div id="bn-chips" class="prod-chip-list"></div>
          </div>
          <button class="btn btn-primary btn-sm mb-3" id="bn-add">${icon('plus', 14)} Add Bundle</button>
          <div class="table-wrap panel"><table class="data-table compact">
            <thead><tr><th>Offer</th><th class="num">Min Qty</th><th class="num">Discount</th><th>Scope</th><th>Status</th><th class="text-right">Action</th></tr></thead>
            <tbody>
              ${(m.bundles || []).length ? m.bundles.map((x, i) => `<tr>
                <td><strong>${esc(x.title)}</strong></td>
                <td class="num">${x.minQty}+</td>
                <td class="num">${x.discountType === 'percentage' ? `${x.discountValue}%` : esc(app.fmtMoney(x.discountValue))}</td>
                <td class="text-xs">${esc((x.styleCodes || []).map(labelForCodeOrId).join(', ') || 'All')}</td>
                <td><span class="badge ${x.active !== false ? 'badge-success' : 'badge-danger'}">${x.active !== false ? 'Active' : 'Paused'}</span></td>
                <td class="text-right" style="white-space:nowrap">
                  <button type="button" class="btn btn-sm btn-ghost" data-bntog="${i}">${x.active !== false ? 'Pause' : 'Resume'}</button>
                  <button type="button" class="btn btn-sm btn-ghost text-danger" data-bndel="${i}">Remove</button>
                </td>
              </tr>`).join('') : `<tr><td colspan="6" class="text-center text-muted" style="padding:14px">No bundle offers yet.</td></tr>`}
            </tbody>
          </table></div>
        </div>
        <div>
          <h3 style="margin:0 0 10px;font-size:14px">Buy X Get Y</h3>
          <div class="form-grid">
            <div class="field col-span-2"><label>Title</label><input id="bx-title" placeholder="Buy 2 Get 1 Free Socks" /></div>
            <div class="field"><label>Buy X Qty</label><input id="bx-x" type="number" min="1" value="2" /></div>
            <div class="field"><label>Get Y Free</label><input id="bx-y" type="number" min="1" value="1" /></div>
          </div>
          <div class="field">
            <label>Eligible Products (Optional — empty = all products)</label>
            <div id="bx-picker"></div>
            <div id="bx-chips" class="prod-chip-list"></div>
          </div>
          <button class="btn btn-primary btn-sm mb-3" id="bx-add">${icon('plus', 14)} Add BXGY Rule</button>
          <div class="table-wrap panel"><table class="data-table compact">
            <thead><tr><th>Rule</th><th class="num">Buy X</th><th class="num">Get Y</th><th>Scope</th><th>Status</th><th class="text-right">Action</th></tr></thead>
            <tbody>
              ${(m.bxgy || []).length ? m.bxgy.map((x, i) => `<tr>
                <td><strong>${esc(x.title)}</strong></td>
                <td class="num">${x.buyQty}</td>
                <td class="num">${x.getQty}</td>
                <td class="text-xs">${esc((x.styleCodes || []).map(labelForCodeOrId).join(', ') || 'All')}</td>
                <td><span class="badge ${x.active !== false ? 'badge-success' : 'badge-danger'}">${x.active !== false ? 'Active' : 'Paused'}</span></td>
                <td class="text-right" style="white-space:nowrap">
                  <button type="button" class="btn btn-sm btn-ghost" data-bxtog="${i}">${x.active !== false ? 'Pause' : 'Resume'}</button>
                  <button type="button" class="btn btn-sm btn-ghost text-danger" data-bxdel="${i}">Remove</button>
                </td>
              </tr>`).join('') : `<tr><td colspan="6" class="text-center text-muted" style="padding:14px">No BXGY rules yet.</td></tr>`}
            </tbody>
          </table></div>
        </div>
      </div>`;

    const drawChips = (boxId, arr, attr) => {
      const box = body.querySelector(boxId);
      box.innerHTML = arr.map((code, idx) => `<span class="prod-chip-item">${esc(labelForCodeOrId(code))}<button type="button" data-${attr}="${idx}" title="Remove">×</button></span>`).join('');
      box.querySelectorAll(`[data-${attr}]`).forEach(b => b.onclick = () => { arr.splice(Number(b.dataset[attr]), 1); drawChips(boxId, arr, attr); });
    };
    const bnPk = app.mountProductPicker(body.querySelector('#bn-picker'), {
      products,
      placeholder: 'Search products for bundle…',
      onSelect: (p) => {
        if (!p) return;
        const code = (p.styleCode || p.id).toUpperCase();
        if (!bnCodes.includes(code)) { bnCodes.push(code); drawChips('#bn-chips', bnCodes, 'bnc'); }
        bnPk?.setValue('');
      }
    });
    const bxPk = app.mountProductPicker(body.querySelector('#bx-picker'), {
      products,
      placeholder: 'Search products for BXGY…',
      onSelect: (p) => {
        if (!p) return;
        const code = (p.styleCode || p.id).toUpperCase();
        if (!bxCodes.includes(code)) { bxCodes.push(code); drawChips('#bx-chips', bxCodes, 'bxc'); }
        bxPk?.setValue('');
      }
    });

    body.querySelector('#bn-add').onclick = (e) => {
      const title = body.querySelector('#bn-title').value.trim();
      if (!title) return app.toast('Bundle title required.', 'warning');
      m.bundles = [...(m.bundles || []), {
        title,
        minQty: Math.max(2, Number(body.querySelector('#bn-qty').value || 2)),
        discountValue: Math.max(1, Number(body.querySelector('#bn-val').value || 1)),
        discountType: body.querySelector('#bn-type').value,
        styleCodes: [...bnCodes],
        active: true
      }];
      saveMkt('Bundle offer saved', e.currentTarget);
    };
    body.querySelector('#bx-add').onclick = (e) => {
      const title = body.querySelector('#bx-title').value.trim();
      if (!title) return app.toast('BXGY title required.', 'warning');
      m.bxgy = [...(m.bxgy || []), {
        title,
        buyQty: Math.max(1, Number(body.querySelector('#bx-x').value || 1)),
        getQty: Math.max(1, Number(body.querySelector('#bx-y').value || 1)),
        styleCodes: [...bxCodes],
        active: true
      }];
      saveMkt('Buy X Get Y rule saved', e.currentTarget);
    };
    body.querySelectorAll('[data-bntog]').forEach(b => b.onclick = (e) => {
      const idx = Number(b.dataset.bntog);
      m.bundles[idx].active = m.bundles[idx].active === false;
      saveMkt(m.bundles[idx].active ? 'Bundle resumed' : 'Bundle paused', e.currentTarget);
    });
    body.querySelectorAll('[data-bxtog]').forEach(b => b.onclick = (e) => {
      const idx = Number(b.dataset.bxtog);
      m.bxgy[idx].active = m.bxgy[idx].active === false;
      saveMkt(m.bxgy[idx].active ? 'BXGY rule resumed' : 'BXGY rule paused', e.currentTarget);
    });
    body.querySelectorAll('[data-bndel]').forEach(b => b.onclick = (e) => { m.bundles.splice(Number(b.dataset.bndel), 1); saveMkt('Bundle removed', e.currentTarget); });
    body.querySelectorAll('[data-bxdel]').forEach(b => b.onclick = (e) => { m.bxgy.splice(Number(b.dataset.bxdel), 1); saveMkt('BXGY removed', e.currentTarget); });
  } else {
    let draftCfg = normalizeCollectionConfigs(m).map(c => ({ ...c }));
    const draftCols = Object.fromEntries(draftCfg.map(c => [c.key, [...(m.collections?.[c.key] || [])]]));

    const syncDraftFromDom = () => {
      draftCfg.forEach((cfg, idx) => {
        const lblInp = body.querySelector(`[data-col-lbl="${idx}"]`);
        const laySel = body.querySelector(`[data-col-lay="${idx}"]`);
        const limInp = body.querySelector(`[data-col-lim="${idx}"]`);
        const visChk = body.querySelector(`[data-col-vis="${idx}"]`);
        if (lblInp) cfg.label = lblInp.value.trim() || cfg.label;
        if (laySel) cfg.layout = laySel.value === 'list' ? 'list' : 'grid';
        if (limInp) cfg.limit = Math.min(24, Math.max(2, Number(limInp.value || cfg.limit || 8)));
        if (visChk) cfg.visible = visChk.checked;
      });
    };

    const drawCollections = () => {
      body.innerHTML = `
        <div class="alert alert-info text-xs mb-3">Each visible collection renders as its own section on the storefront homepage in the exact order below, using your chosen <strong>Grid</strong> or <strong>List</strong> layout.</div>
        <div class="form-grid-3 mb-3" style="align-items:end">
          <div class="field" style="margin:0"><label>New Custom Collection Title</label><input id="col-new-lbl" placeholder="e.g. Winter Essentials" /></div>
          <div class="field" style="margin:0"><label>Default Layout</label><select id="col-new-lay"><option value="grid">Grid View</option><option value="list">List View</option></select></div>
          <div class="btn-row">
            <input id="col-new-lim" type="number" min="2" max="24" value="8" class="tabular" style="width:76px;height:38px;border:1px solid var(--border);border-radius:8px;padding:0 10px;text-align:right" title="Max items" />
            <button type="button" class="btn btn-secondary btn-sm" id="col-add-btn" style="height:38px">${icon('plus', 14)} Add Collection</button>
          </div>
        </div>
        <div class="table-wrap panel mb-3"><table class="data-table compact form-table">
          <thead><tr><th style="width:92px">Order</th><th style="min-width:170px">Section Heading</th><th style="width:118px">Layout</th><th style="width:78px">Limit</th><th style="width:76px">Show</th><th style="min-width:210px">Add Product (Search)</th><th style="min-width:180px">Assigned Products</th><th style="width:68px" class="text-right">Del</th></tr></thead>
          <tbody>
            ${draftCfg.map((c, idx) => `<tr>
              <td style="white-space:nowrap">
                <span class="tabular text-xs text-muted fw-700" style="margin-right:4px">#${idx + 1}</span>
                <button type="button" class="btn btn-sm btn-ghost" data-col-up="${idx}" ${idx === 0 ? 'disabled' : ''} title="Move Up" style="padding:2px 6px">↑</button>
                <button type="button" class="btn btn-sm btn-ghost" data-col-dn="${idx}" ${idx === draftCfg.length - 1 ? 'disabled' : ''} title="Move Down" style="padding:2px 6px">↓</button>
              </td>
              <td>
                <input data-col-lbl="${idx}" value="${esc(c.label)}" style="width:100%" />
                <div class="text-xs text-muted mono mt-1">${esc(c.key)}${c.builtin ? ' · built-in' : ' · custom'}</div>
              </td>
              <td>
                <select data-col-lay="${idx}" style="width:100%">
                  <option value="grid" ${c.layout === 'grid' ? 'selected' : ''}>Grid View</option>
                  <option value="list" ${c.layout === 'list' ? 'selected' : ''}>List View</option>
                </select>
              </td>
              <td><input data-col-lim="${idx}" type="number" min="2" max="24" value="${c.limit}" class="tabular" style="width:64px;text-align:right" /></td>
              <td><label class="switch hp-switch-sm" style="margin:0"><input type="checkbox" data-col-vis="${idx}" ${c.visible !== false ? 'checked' : ''} /><span class="switch-track"></span></label></td>
              <td><div id="col-pk-${esc(c.key)}"></div></td>
              <td><div id="col-ch-${esc(c.key)}" class="prod-chip-list" style="margin:0"></div></td>
              <td class="text-right">${c.builtin ? '<span class="text-xs text-muted">—</span>' : `<button type="button" class="btn btn-sm btn-ghost text-danger" data-col-rm="${idx}" title="Delete custom collection">×</button>`}</td>
            </tr>`).join('')}
          </tbody>
        </table></div>
        <button type="button" class="btn btn-primary" id="col-save">Save Collections</button>`;

      draftCfg.forEach((cfg) => {
        const k = cfg.key;
        const renderColChips = () => {
          const box = body.querySelector(`#col-ch-${k}`);
          if (!box) return;
          const items = draftCols[k] || [];
          if (!items.length) {
            box.innerHTML = `<span class="text-xs text-muted">${cfg.builtin ? 'Auto fallback' : 'None assigned'}</span>`;
            return;
          }
          box.innerHTML = items.map((val, i) => `
            <span class="prod-chip-item">${esc(labelForCodeOrId(val))}<button type="button" data-cdel="${esc(k)}:${i}" title="Remove">×</button></span>`).join('');
          box.querySelectorAll('[data-cdel]').forEach(b => b.onclick = () => {
            const [ck, i] = b.dataset.cdel.split(':');
            draftCols[ck].splice(Number(i), 1);
            renderColChips();
          });
        };
        renderColChips();
        const pk = app.mountProductPicker(body.querySelector(`#col-pk-${k}`), {
          products,
          placeholder: 'Search & add product…',
          onSelect: (p) => {
            if (!p) return;
            const token = p.styleCode ? p.styleCode.toUpperCase() : p.id;
            if (!draftCols[k]) draftCols[k] = [];
            if (!draftCols[k].includes(token)) { draftCols[k].push(token); renderColChips(); }
            pk?.setValue('');
          }
        });
      });

      body.querySelectorAll('[data-col-up]').forEach(b => b.onclick = () => {
        syncDraftFromDom();
        const idx = Number(b.dataset.colUp);
        if (idx <= 0) return;
        const [item] = draftCfg.splice(idx, 1);
        draftCfg.splice(idx - 1, 0, item);
        drawCollections();
      });
      body.querySelectorAll('[data-col-dn]').forEach(b => b.onclick = () => {
        syncDraftFromDom();
        const idx = Number(b.dataset.colDn);
        if (idx >= draftCfg.length - 1) return;
        const [item] = draftCfg.splice(idx, 1);
        draftCfg.splice(idx + 1, 0, item);
        drawCollections();
      });
      body.querySelectorAll('[data-col-rm]').forEach(b => b.onclick = () => {
        syncDraftFromDom();
        const idx = Number(b.dataset.colRm);
        const removed = draftCfg[idx];
        if (!removed || removed.builtin) return;
        draftCfg.splice(idx, 1);
        delete draftCols[removed.key];
        drawCollections();
      });
      body.querySelector('#col-add-btn').onclick = () => {
        syncDraftFromDom();
        const label = body.querySelector('#col-new-lbl').value.trim();
        if (!label) return app.toast('Enter a collection title.', 'warning');
        let key = slugCollectionKey(label);
        if (draftCfg.some(c => c.key === key)) {
          let n = 2;
          while (draftCfg.some(c => c.key === `${key}-${n}`)) n++;
          key = `${key}-${n}`;
        }
        draftCfg.push({
          key,
          label,
          layout: body.querySelector('#col-new-lay').value === 'list' ? 'list' : 'grid',
          visible: true,
          limit: Math.min(24, Math.max(2, Number(body.querySelector('#col-new-lim').value || 8))),
          builtin: false
        });
        draftCols[key] = [];
        drawCollections();
      };
      body.querySelector('#col-save').onclick = (e) => {
        syncDraftFromDom();
        m.collectionConfigs = draftCfg.map(({ builtin: _b, ...rest }, idx) => ({ ...rest, order: idx + 1 }));
        m.collections = Object.fromEntries(draftCfg.map(c => [c.key, draftCols[c.key] || []]));
        saveMkt('Storefront collections & order saved', e.currentTarget);
      };
    };

    drawCollections();
  }
}

// ============================================================================
// 3. HOMEPAGE CMS EDITOR (`settings/homepage`)
// ============================================================================
let hpTab = 'hero';

export async function renderHomepage(root, { app }) {
  const { state, fmtMoney } = app;
  if (!state.cache.homepage) {
    const snap = await getDoc(doc(db, COLLECTIONS.settings, 'homepage'));
    state.cache.homepage = snap.exists() ? snap.data() : {
      announcements: [{ text: 'Free shipping on orders above ₹1,499.00', active: true }],
      announcementDurationSec: 4,
      hero: { eyebrow: 'NEW SEASON', headline: 'Essentials Built For Everyday', subheadline: 'Refined menswear crafted for comfort and durability.', imageUrl: '', ctaText: 'Shop Collection', ctaUrl: '#catalog', active: true },
      banners: [],
      featuredCategoryIds: [],
      sections: {
        trending: { heading: 'Trending Now', visible: true, limit: 8 },
        newArrivals: { heading: 'New Arrivals', visible: true, limit: 8 },
        bestsellers: { heading: 'Bestsellers', visible: true, limit: 8 }
      }
    };
  }
  const hp = structuredClone(state.cache.homepage);
  const startMobilePreview = typeof window !== 'undefined' && window.innerWidth <= 640;
  const activeAnnCount = (hp.announcements || []).filter(a => a.active !== false && String(a.text || '').trim()).length;
  const activeBanCount = (hp.banners || []).filter(b => b.active !== false).length;
  const catCount = (hp.featuredCategoryIds || []).length;
  const secVisCount = ['trending', 'newArrivals', 'bestsellers'].filter(k => hp.sections?.[k]?.visible !== false).length;

  root.innerHTML = `
    <div class="view-header hp-studio-header">
      <div class="view-header-meta"><h2>Homepage Editor</h2><p>Controls <code>settings/homepage</code> — storefront reflects changes immediately without redeployment.</p></div>
      <div class="btn-row">
        <span class="draft-status-pill hidden" data-draft-indicator></span>
        <button type="button" class="btn btn-secondary" id="hp-draft">${icon('save', 14)} Save Draft</button>
        <button class="btn btn-primary" id="hp-save">Save &amp; Publish Homepage</button>
      </div>
    </div>
    <div id="hp-draft-slot"></div>

    <div class="hp-studio">
      <!-- Left Pane: Section Switcher & Compact Editor Controls -->
      <div class="hp-studio-editor">
        <div class="hp-sec-tabs" role="tablist" aria-label="Homepage sections">
          <button type="button" role="tab" class="hp-sec-tab ${hpTab === 'hero' ? 'active' : ''}" data-hptab="hero">
            <span class="hp-status-dot ${hp.hero?.active !== false ? 'on' : ''}" id="hp-tab-dot-hero"></span>Hero
          </button>
          <button type="button" role="tab" class="hp-sec-tab ${hpTab === 'announcements' ? 'active' : ''}" data-hptab="announcements">
            Announcements <span class="hp-tab-cnt" id="hp-tab-cnt-ann">${activeAnnCount}</span>
          </button>
          <button type="button" role="tab" class="hp-sec-tab ${hpTab === 'banners' ? 'active' : ''}" data-hptab="banners">
            Banners <span class="hp-tab-cnt" id="hp-tab-cnt-ban">${activeBanCount}</span>
          </button>
          <button type="button" role="tab" class="hp-sec-tab ${hpTab === 'categories' ? 'active' : ''}" data-hptab="categories">
            Categories <span class="hp-tab-cnt" id="hp-tab-cnt-cat">${catCount}</span>
          </button>
          <button type="button" role="tab" class="hp-sec-tab ${hpTab === 'sections' ? 'active' : ''}" data-hptab="sections">
            Sections <span class="hp-tab-cnt" id="hp-tab-cnt-sec">${secVisCount}/3</span>
          </button>
          <button type="button" role="tab" class="hp-sec-tab ${hpTab === 'all' ? 'active' : ''}" data-hptab="all">All</button>
        </div>

        <div class="hp-editor-stack ${hpTab === 'all' ? 'show-all' : ''}">
          <div class="panel hp-sec-panel ${hpTab === 'hero' || hpTab === 'all' ? 'is-active' : ''}" data-hppanel="hero">
            <div class="panel-header">
              <h3>Hero Section</h3>
              <label class="switch"><input type="checkbox" id="hp-hero-act" ${hp.hero?.active !== false ? 'checked' : ''} /><span class="switch-track"></span><span>Active</span></label>
            </div>
            <div class="panel-body">
              <div class="hp-form-grid">
                <div class="field"><label>Eyebrow</label><input id="hp-h-eye" value="${esc(hp.hero?.eyebrow || '')}" /></div>
                <div class="field"><label>Headline</label><input id="hp-h-head" value="${esc(hp.hero?.headline || '')}" /></div>
                <div class="field hp-col-full"><label>Subheadline</label><input id="hp-h-sub" value="${esc(hp.hero?.subheadline || '')}" /></div>
                <div class="field hp-col-full"><label>Hero Image URL</label><input id="hp-h-img" type="url" value="${esc(hp.hero?.imageUrl || '')}" /></div>
                <div class="field"><label>CTA Text</label><input id="hp-h-ctat" value="${esc(hp.hero?.ctaText || '')}" /></div>
                <div class="field"><label>CTA Destination</label><input id="hp-h-ctau" value="${esc(hp.hero?.ctaUrl || '')}" /></div>
              </div>
            </div>
          </div>

          <div class="panel hp-sec-panel ${hpTab === 'announcements' || hpTab === 'all' ? 'is-active' : ''}" data-hppanel="announcements">
            <div class="panel-header">
              <h3>Announcement Bar</h3>
              <button type="button" class="btn btn-sm btn-secondary" id="hp-add-ann">${icon('plus', 13)} Message</button>
            </div>
            <div class="panel-body">
              <div class="hp-dur-row">
                <div class="field hp-ann-dur-field" style="margin:0"><label>Rotation Duration (seconds)</label><input id="hp-ann-dur" type="number" min="2" value="${hp.announcementDurationSec ?? 4}" /></div>
              </div>
              <div id="hp-ann-list" class="hp-list-stack"></div>
            </div>
          </div>

          <div class="panel hp-sec-panel ${hpTab === 'banners' || hpTab === 'all' ? 'is-active' : ''}" data-hppanel="banners">
            <div class="panel-header">
              <h3>Promotional Banners</h3>
              <button type="button" class="btn btn-sm btn-secondary" id="hp-add-ban">${icon('plus', 13)} Add Banner</button>
            </div>
            <div class="panel-body">
              <div id="hp-ban-list" class="hp-list-stack"></div>
            </div>
          </div>

          <div class="panel hp-sec-panel ${hpTab === 'categories' || hpTab === 'all' ? 'is-active' : ''}" data-hppanel="categories">
            <div class="panel-header">
              <h3>Featured Categories</h3>
              <span class="badge" id="hp-cat-badge">${catCount} selected</span>
            </div>
            <div class="table-wrap">
              <table class="data-table compact">
                <thead><tr><th style="width:44px">Show</th><th>Category</th><th class="text-right">Status</th></tr></thead>
                <tbody>
                  ${state.cache.categories.length ? [...state.cache.categories].sort((a, b) => compareAlphaNum(a.name, b.name)).map(c => `<tr>
                    <td><input type="checkbox" data-fcat="${esc(c.id)}" ${(hp.featuredCategoryIds || []).includes(c.id) ? 'checked' : ''} /></td>
                    <td><strong>${esc(c.name)}</strong></td>
                    <td class="text-right"><span class="badge ${c.active !== false ? 'badge-success' : 'badge-danger'}">${c.active !== false ? 'Active' : 'Inactive'}</span></td>
                  </tr>`).join('') : `<tr><td colspan="3" class="text-muted text-center" style="padding:14px">Add categories first.</td></tr>`}
                </tbody>
              </table>
            </div>
          </div>

          <div class="panel hp-sec-panel ${hpTab === 'sections' || hpTab === 'all' ? 'is-active' : ''}" data-hppanel="sections">
            <div class="panel-header">
              <h3>Product Sections</h3>
              <span class="badge" id="hp-sec-badge">${secVisCount}/3 visible</span>
            </div>
            <div class="panel-body">
              <div class="alert alert-info text-xs mb-3">To reorder storefront collection sections, add custom collections, or choose <strong>Grid</strong> vs <strong>List</strong> layout, go to <strong>Marketing &amp; Promos → Collections</strong>.</div>
              <div class="hp-list-stack">
                ${[['trending','Trending'],['newArrivals','New Arrivals'],['bestsellers','Bestsellers']].map(([k, lbl]) => `
                  <div class="hp-prodsec-card">
                    <div class="hp-prodsec-head">
                      <strong>${lbl}</strong>
                      <label class="switch hp-switch-sm"><input type="checkbox" data-sec-v="${k}" ${hp.sections?.[k]?.visible !== false ? 'checked' : ''} /><span class="switch-track"></span><span>Show</span></label>
                    </div>
                    <div class="hp-prodsec-grid">
                      <div class="field" style="margin:0"><label>Heading</label><input data-sec-h="${k}" value="${esc(hp.sections?.[k]?.heading || lbl)}" /></div>
                      <div class="field" style="margin:0"><label>Limit</label><input data-sec-l="${k}" type="number" min="2" max="24" value="${hp.sections?.[k]?.limit ?? 8}" class="tabular" style="text-align:right" /></div>
                    </div>
                  </div>`).join('')}
              </div>
            </div>
          </div>
        </div>
      </div>

      <!-- Right Pane: Sticky Live Storefront Preview (1:1 match with XC Men Storefront) -->
      <div class="hp-studio-preview">
        <div class="panel hp-preview-panel">
          <div class="panel-header">
            <h3>${icon('eye', 15)} Live Storefront Preview</h3>
            <div class="hp-preview-toolbar">
              <span class="text-xs text-muted">Syncs live as you edit</span>
              <div class="hp-vp-toggle" role="group" aria-label="Preview viewport">
                <button type="button" class="hp-vp-btn ${!startMobilePreview ? 'active' : ''}" data-hpvp="desktop">Desktop</button>
                <button type="button" class="hp-vp-btn ${startMobilePreview ? 'active' : ''}" data-hpvp="mobile">Mobile</button>
              </div>
            </div>
          </div>
          <div class="panel-body hp-preview-panel-body">
            <div class="hp-preview-stage">
              <div id="hp-live-preview" class="hp-preview-frame ${startMobilePreview ? 'is-mobile' : ''}"></div>
            </div>
          </div>
        </div>
      </div>
    </div>
  `;

  let heroSlideTimer = null;
  let heroSlideIdx = 0;
  let annSlideTimer = null;
  let annResetTimer = null;
  let previewViewport = startMobilePreview ? 'mobile' : 'desktop';
  const clearHeroTimer = () => { if (heroSlideTimer) { clearInterval(heroSlideTimer); heroSlideTimer = null; } };
  const clearAnnTimers = () => {
    if (annSlideTimer) { clearTimeout(annSlideTimer); annSlideTimer = null; }
    if (annResetTimer) { clearTimeout(annResetTimer); annResetTimer = null; }
  };

  const startPreviewAnnSlider = () => {
    clearAnnTimers();
    const track = root.querySelector('#hp-prev-mob-track');
    if (!track) return;
    const totalSlides = Number(track.dataset.count || 0);
    const pauseDuration = Math.max(2, Number(root.querySelector('#hp-ann-dur')?.value || 4)) * 1000;
    const slideDuration = 700;
    let currentSlide = 0;
    track.style.transition = 'none';
    track.style.transform = 'translateX(0)';
    if (previewViewport !== 'mobile' || totalSlides <= 1) return;

    const nextSlide = () => {
      if (!document.body.contains(track) || previewViewport !== 'mobile') { clearAnnTimers(); return; }
      currentSlide++;
      track.style.transition = `transform ${slideDuration}ms cubic-bezier(.22,.61,.36,1)`;
      track.style.transform = `translateX(-${currentSlide * 100}%)`;
      if (currentSlide === totalSlides) {
        annResetTimer = setTimeout(() => {
          track.style.transition = 'none';
          currentSlide = 0;
          track.style.transform = 'translateX(0)';
        }, slideDuration);
      }
      annSlideTimer = setTimeout(nextSlide, pauseDuration + slideDuration);
    };
    annSlideTimer = setTimeout(nextSlide, pauseDuration);
  };

  const catInitial = (name = '') => String(name || 'X').replace(/[^A-Za-z0-9]/g, '').slice(0, 2).toUpperCase();

  const syncSectionTabs = () => {
    const stack = root.querySelector('.hp-editor-stack');
    stack?.classList.toggle('show-all', hpTab === 'all');
    root.querySelectorAll('[data-hptab]').forEach(btn => {
      const active = btn.dataset.hptab === hpTab;
      btn.classList.toggle('active', active);
      btn.setAttribute('aria-selected', String(active));
    });
    root.querySelectorAll('[data-hppanel]').forEach(panel => {
      panel.classList.toggle('is-active', hpTab === 'all' || panel.dataset.hppanel === hpTab);
    });
  };
  root.querySelectorAll('[data-hptab]').forEach(btn => {
    btn.onclick = () => {
      hpTab = btn.dataset.hptab;
      syncSectionTabs();
    };
  });

  const syncTabBadges = () => {
    const heroOn = root.querySelector('#hp-hero-act')?.checked !== false;
    const annCnt = (hp.announcements || []).filter(a => a.active !== false && String(a.text || '').trim()).length;
    const banCnt = (hp.banners || []).filter(b => b.active !== false).length;
    const fcatCnt = root.querySelectorAll('[data-fcat]:checked').length;
    const secCnt = ['trending', 'newArrivals', 'bestsellers'].filter(k => root.querySelector(`[data-sec-v="${k}"]`)?.checked !== false).length;
    root.querySelector('#hp-tab-dot-hero')?.classList.toggle('on', heroOn);
    const annEl = root.querySelector('#hp-tab-cnt-ann'); if (annEl) annEl.textContent = String(annCnt);
    const banEl = root.querySelector('#hp-tab-cnt-ban'); if (banEl) banEl.textContent = String(banCnt);
    const catEl = root.querySelector('#hp-tab-cnt-cat'); if (catEl) catEl.textContent = String(fcatCnt);
    const secEl = root.querySelector('#hp-tab-cnt-sec'); if (secEl) secEl.textContent = `${secCnt}/3`;
    const catBadge = root.querySelector('#hp-cat-badge'); if (catBadge) catBadge.textContent = `${fcatCnt} selected`;
    const secBadge = root.querySelector('#hp-sec-badge'); if (secBadge) secBadge.textContent = `${secCnt}/3 visible`;
  };

  root.querySelectorAll('[data-hpvp]').forEach(btn => {
    btn.onclick = () => {
      previewViewport = btn.dataset.hpvp;
      root.querySelectorAll('[data-hpvp]').forEach(b => b.classList.toggle('active', b.dataset.hpvp === previewViewport));
      const frame = root.querySelector('#hp-live-preview');
      frame?.classList.toggle('is-mobile', previewViewport === 'mobile');
      const lbl = root.querySelector('#hp-prev-chrome-label');
      if (lbl) lbl.textContent = `${app.storeName()} — Live Storefront Preview (${previewViewport === 'mobile' ? '375px Mobile' : 'Desktop'})`;
      startPreviewAnnSlider();
    };
  });

  const renderPreview = () => {
    clearHeroTimer();
    clearAnnTimers();
    const pv = root.querySelector('#hp-live-preview');
    if (!pv) return;
    pv.classList.toggle('is-mobile', previewViewport === 'mobile');
    syncTabBadges();

    const activeAnns = (hp.announcements || []).filter(a => a.active !== false && String(a.text || '').trim()).map(a => String(a.text).trim());
    const heroActive = root.querySelector('#hp-hero-act').checked;
    const eye = root.querySelector('#hp-h-eye').value.trim();
    const head = root.querySelector('#hp-h-head').value.trim() || 'Essentials Built For Everyday';
    const sub = root.querySelector('#hp-h-sub').value.trim();
    const hImg = safeUrl(root.querySelector('#hp-h-img').value.trim());
    const ctaT = root.querySelector('#hp-h-ctat').value.trim() || 'Shop Now';
    const activeBans = (hp.banners || []).filter(b => b.active !== false);
    const featCatIds = [...root.querySelectorAll('[data-fcat]:checked')].map(el => el.dataset.fcat);
    const allCats = (state.cache.categories || []).filter(c => c.active !== false);
    const featCats = featCatIds.length ? allCats.filter(c => featCatIds.includes(c.id)) : allCats;
    const sampleProds = (state.cache.products || []).filter(p => p.active !== false);
    const fallbackProd = sampleProds.find(p => p.featured && (p.images || []).length) || sampleProds.find(p => (p.images || []).length) || sampleProds[0] || null;

    // Build Hero + Banners slides just like xc-men-store
    const slides = [];
    if (heroActive) {
      slides.push({
        badge: eye || 'New In',
        tag: 'XC STUDIO',
        headline: head,
        subheadline: sub,
        imageUrl: hImg || safeUrl((fallbackProd?.images || [])[0] || ''),
        ctaText: ctaT,
        featuredProd: fallbackProd
      });
    }
    activeBans.forEach((b, idx) => {
      const refProd = sampleProds[(idx + 1) % Math.max(1, sampleProds.length)] || fallbackProd;
      slides.push({
        badge: 'Featured',
        tag: `DROP 0${idx + 1}`,
        headline: b.heading || 'Season Edit',
        subheadline: b.description || 'Explore curated picks for everyday wear.',
        imageUrl: safeUrl(b.imageUrl || '') || safeUrl((refProd?.images || [])[0] || ''),
        ctaText: b.ctaText || 'Explore',
        featuredProd: refProd
      });
    });
    if (heroSlideIdx >= slides.length) heroSlideIdx = 0;

    // Dual Desktop infinite marquee + Mobile seamless snap-slide carousel
    const marqueeHtml = activeAnns.length ? (() => {
      const rep = [];
      while (rep.length < Math.max(4, activeAnns.length * 2)) rep.push(...activeAnns);
      const group = rep.map(t => `<span>${esc(t)}</span><span class="hp-prev-marquee-star" aria-hidden="true">✦</span>`).join('');
      const mobSlides = activeAnns.length > 1
        ? [...activeAnns, activeAnns[0]].map((t, i) => `<div class="hp-prev-mob-slide"${i === activeAnns.length ? ' aria-hidden="true"' : ''}><span>${esc(t)}</span></div>`).join('')
        : `<div class="hp-prev-mob-slide"><span>${esc(activeAnns[0])}</span></div>`;
      return `<div class="hp-prev-marquee" title="Desktop: continuous marquee · Mobile: snap-slide carousel">
        <div class="hp-prev-marquee-track">
          <div class="hp-prev-marquee-group">${group}</div>
          <div class="hp-prev-marquee-group" aria-hidden="true">${group}</div>
        </div>
        <div class="hp-prev-mob-slider">
          <div class="hp-prev-mob-track" id="hp-prev-mob-track" data-count="${activeAnns.length}">${mobSlides}</div>
        </div>
      </div>`;
    })() : `<div class="hp-prev-ann-empty">Announcement bar hidden (no active messages)</div>`;

    // Product shelf sections matching storefront order
    const sectionsOrder = [['trending', 'Trending Now', 'New In'], ['bestsellers', 'Best Selling', 'Best Seller'], ['newArrivals', 'New Arrivals', 'New In']];
    const sectionsHtml = sectionsOrder.map(([k, lbl, pillLabel]) => {
      const visible = root.querySelector(`[data-sec-v="${k}"]`)?.checked;
      if (!visible) return '';
      const heading = root.querySelector(`[data-sec-h="${k}"]`)?.value.trim() || lbl;
      const limit = Number(root.querySelector(`[data-sec-l="${k}"]`)?.value || 8);
      const cards = sampleProds.slice(0, Math.min(4, limit));
      return `
        <div class="hp-prev-section">
          <div class="hp-prev-sec-head">
            <div class="hp-prev-sec-title">
              <strong>${esc(heading)}</strong>
              <span class="hp-prev-see-all">See all ›</span>
            </div>
            <div class="hp-prev-arrows"><span>‹</span><span>›</span></div>
          </div>
          <div class="hp-prev-prod-grid">
            ${cards.length ? cards.map(p => {
              const img = safeUrl(p.images?.[0] || '');
              return `<div class="hp-prev-prod-card">
                <div class="hp-prev-prod-img" style="${img ? `background-image:url('${esc(img)}')` : ''}">
                  <span class="hp-prev-card-pill">${p.featured ? 'Best Seller' : pillLabel}</span>
                </div>
                <span class="hp-prev-heart">♡</span>
                <div class="hp-prev-prod-meta">
                  <div class="hp-prev-prod-info">
                    <div class="t truncate" title="${esc(p.title)}">${esc(p.title)}</div>
                    <div class="p tabular">${esc(fmtMoney(p.price || 0))}</div>
                  </div>
                  <span class="hp-prev-qadd">+</span>
                </div>
              </div>`;
            }).join('') : [1, 2, 3, 4].map(n => `<div class="hp-prev-prod-card"><div class="hp-prev-prod-img"><span class="hp-prev-card-pill">${pillLabel}</span></div><span class="hp-prev-heart">♡</span><div class="hp-prev-prod-meta"><div class="hp-prev-prod-info"><div class="t">Sample Item ${n}</div><div class="p tabular">₹1,499.00</div></div><span class="hp-prev-qadd">+</span></div></div>`).join('')}
          </div>
        </div>`;
    }).join('');

    // Prices Under dark cards
    const priceTiers = [
      { label: allCats[0]?.name || 'Shirts', max: 999, prod: sampleProds.find(p => p.categoryId === allCats[0]?.id) || sampleProds[0] },
      { label: allCats[1]?.name || 'T-shirts', max: 1999, prod: sampleProds.find(p => p.categoryId === allCats[1]?.id) || sampleProds[1] || sampleProds[0] },
      { label: allCats[2]?.name || 'Pants', max: 2999, prod: sampleProds.find(p => p.categoryId === allCats[2]?.id) || sampleProds[2] || sampleProds[0] },
      { label: 'All Menswear', max: 4999, prod: sampleProds[3] || sampleProds[0] }
    ];

    const curSlide = slides[heroSlideIdx] || null;
    const fp = curSlide?.featuredProd;
    const fpImg = fp ? safeUrl((fp.images || [])[0] || '') : '';
    const store = app.state.store || {};
    const freeAt = Number(store.freeShippingThreshold ?? 1499);
    const retDays = Number(store.returnWindowDays ?? 7);

    pv.innerHTML = `
      <div class="hp-prev-chrome">
        <span class="hp-prev-dots"><span></span><span></span><span></span></span>
        <span class="truncate" id="hp-prev-chrome-label">${esc(app.storeName())} — Live Storefront Preview (${previewViewport === 'mobile' ? '375px Mobile' : 'Desktop'})</span>
        <span>${activeAnns.length} ann · ${slides.length} slide(s) · ${featCats.length} cat(s)</span>
      </div>

      <div class="hp-prev-nav">
        <span class="hp-prev-brand">${esc(app.storeName())}</span>
        <div class="hp-prev-links">
          <span class="hp-prev-link active">Home</span>
          <span class="hp-prev-link">Categories</span>
          <span class="hp-prev-link">Wishlist</span>
          <span class="hp-prev-link">Account</span>
        </div>
        <div class="hp-prev-hdr-right">
          <span class="hp-prev-search-pill">⌕ <span>Search styles...</span></span>
          <span class="hp-prev-icon-sq hp-prev-wish-mob">♡</span>
          <span class="hp-prev-icon-sq">Bag<span class="hp-prev-bag-badge">2</span></span>
        </div>
      </div>

      ${marqueeHtml}

      <div class="hp-prev-body">
        <div class="hp-prev-mob-search">
          <span>⌕ Search for brands, styles...</span>
          <span class="hp-prev-mob-filter">☰</span>
        </div>

        ${curSlide ? `
          <div class="hp-prev-hero ${curSlide.imageUrl ? '' : 'no-img'}">
            ${curSlide.imageUrl ? `<img class="hp-prev-hero-img" src="${esc(curSlide.imageUrl)}" alt="${esc(curSlide.headline)}" /><div class="hp-prev-hero-scrim"></div>` : ''}
            <div class="hp-prev-hero-content">
              <div class="hp-prev-hero-pills">
                <span class="hp-prev-eye">${esc(curSlide.badge)}</span>
                <span class="hp-prev-tag">${esc(curSlide.tag)}</span>
              </div>
              <h4>${esc(curSlide.headline)}</h4>
              ${curSlide.subheadline ? `<p>${esc(curSlide.subheadline)}</p>` : ''}
              <div class="hp-prev-hero-actions">
                <span class="hp-prev-cta">${esc(curSlide.ctaText)} →</span>
                ${fp ? `<span class="hp-prev-cta-sec">View Look</span>` : ''}
              </div>
            </div>
            ${fp ? `
              <div class="hp-prev-hero-float">
                ${fpImg ? `<img src="${esc(fpImg)}" alt="${esc(fp.title)}" />` : ''}
                <div style="min-width:0">
                  <small>Featured Pick</small>
                  <strong class="truncate">${esc(fp.title)}</strong>
                  <strong class="tabular">${esc(fmtMoney(fp.price || 0))}</strong>
                </div>
              </div>` : ''}
            ${slides.length > 1 ? `
              <div class="hp-prev-hero-ctrl">
                ${slides.map((_, i) => `<button type="button" class="hp-prev-hdot ${i === heroSlideIdx ? 'active' : ''}" data-hp-hdot="${i}" aria-label="Slide ${i + 1}"></button>`).join('')}
                <button type="button" class="hp-prev-cbtn" id="hp-hero-prev" aria-label="Previous slide">‹</button>
                <button type="button" class="hp-prev-cbtn" id="hp-hero-next" aria-label="Next slide">›</button>
              </div>` : ''}
          </div>` : `<div class="hp-prev-ann-empty" style="border-radius:10px">Hero section is turned OFF and no active banners.</div>`}

        <div class="hp-prev-section">
          <div class="hp-prev-sec-head">
            <div class="hp-prev-sec-title"><strong>Category</strong><span class="hp-prev-see-all">See all ›</span></div>
            <div class="hp-prev-arrows"><span>‹</span><span>›</span></div>
          </div>
          <div class="hp-prev-cats">
            <div class="hp-prev-cat-tile"><div class="hp-prev-cat-box dark">★</div><span>New In</span></div>
            ${featCats.map(c => {
              const cImg = safeUrl(c.imageUrl || c.image || '');
              return `<div class="hp-prev-cat-tile"><div class="hp-prev-cat-box">${cImg ? `<img src="${esc(cImg)}" alt="${esc(c.name)}" />` : esc(catInitial(c.name))}</div><span class="truncate" style="max-width:100%">${esc(c.name)}</span></div>`;
            }).join('')}
          </div>
        </div>

        ${sectionsHtml}

        <div class="hp-prev-section">
          <div class="hp-prev-sec-head">
            <div class="hp-prev-sec-title"><strong>Prices Under</strong></div>
            <div class="hp-prev-arrows"><span>‹</span><span>›</span></div>
          </div>
          <div class="hp-prev-prices">
            ${priceTiers.map(t => {
              const tImg = safeUrl((t.prod?.images || [])[0] || '');
              return `<div class="hp-prev-price-card">
                ${tImg ? `<img src="${esc(tImg)}" alt="${esc(t.label)}" />` : ''}
                <div><small>${esc(t.label)}</small><small style="opacity:0.6">Under</small><strong class="tabular">${esc(fmtMoney(t.max))}</strong></div>
                <span class="cta">Shop now →</span>
              </div>`;
            }).join('')}
          </div>
        </div>

        <div class="hp-prev-trust">
          <div class="hp-prev-trust-item"><strong>Pan-India Delivery</strong><span>${esc(fmtMoney(store.flatShippingFee ?? 99))} KL · ${esc(fmtMoney(store.outsideKeralaShippingFee ?? 199))} outside</span></div>
          <div class="hp-prev-trust-item"><strong>Strict ${retDays}-Day Returns</strong><span>Unused &amp; tags intact</span></div>
          <div class="hp-prev-trust-item"><strong>COD &amp; Manual UPI</strong><span>Admin-verified</span></div>
          <div class="hp-prev-trust-item"><strong>Free Shipping</strong><span>${freeAt > 0 ? `Above ${esc(fmtMoney(freeAt))}` : 'All orders'}</span></div>
        </div>
      </div>

      <div class="hp-prev-footer">
        <strong>${esc(app.storeName())}</strong>
        <span>© ${new Date().getFullYear()} · COD · Manual UPI · ${retDays}-Day Returns</span>
      </div>

      <div class="hp-prev-mob-nav" aria-hidden="true">
        <span class="hp-prev-mp active">Home</span>
        <span class="hp-prev-mp">Shop</span>
        <span class="hp-prev-mp">Saved</span>
        <span class="hp-prev-mp">Account</span>
      </div>
    `;

    startPreviewAnnSlider();

    // Interactive slide controls (Hero + Banners)
    if (slides.length > 1) {
      pv.querySelector('#hp-hero-prev')?.addEventListener('click', () => { heroSlideIdx = (heroSlideIdx - 1 + slides.length) % slides.length; renderPreview(); });
      pv.querySelector('#hp-hero-next')?.addEventListener('click', () => { heroSlideIdx = (heroSlideIdx + 1) % slides.length; renderPreview(); });
      pv.querySelectorAll('[data-hp-hdot]').forEach(d => d.addEventListener('click', () => { heroSlideIdx = Number(d.dataset.hpHdot); renderPreview(); }));
      heroSlideTimer = setInterval(() => {
        if (!document.body.contains(pv)) { clearHeroTimer(); return; }
        heroSlideIdx = (heroSlideIdx + 1) % slides.length;
        renderPreview();
      }, 5000);
    }
  };

  const renderAnns = () => {
    const box = root.querySelector('#hp-ann-list');
    const anns = hp.announcements || [];
    if (!anns.length) {
      box.innerHTML = `<p class="text-xs text-muted" style="margin:0">No announcement messages yet.</p>`;
      renderPreview();
      return;
    }
    box.innerHTML = anns.map((a, i) => `
      <div class="hp-ann-card">
        <div class="hp-ann-card-head">
          <span class="hp-item-idx">Message ${i + 1}</span>
          <div class="hp-ban-controls">
            <label class="switch hp-switch-sm" style="margin-right:4px"><input type="checkbox" data-ann-act="${i}" ${a.active !== false ? 'checked' : ''} /><span class="switch-track"></span><span>Active</span></label>
            <button type="button" class="icon-btn sm text-danger" data-ann-del="${i}" title="Remove">×</button>
          </div>
        </div>
        <div class="field" style="margin:0">
          <input data-ann="${i}" type="text" value="${esc(a.text || '')}" placeholder="e.g. Free shipping above ₹1,499.00" />
        </div>
      </div>`).join('');
    box.querySelectorAll('[data-ann]').forEach(el => el.oninput = () => { hp.announcements[Number(el.dataset.ann)].text = el.value; renderPreview(); });
    box.querySelectorAll('[data-ann-act]').forEach(el => el.onchange = () => { hp.announcements[Number(el.dataset.annAct)].active = el.checked; renderPreview(); });
    box.querySelectorAll('[data-ann-del]').forEach(el => el.onclick = () => { hp.announcements.splice(Number(el.dataset.annDel), 1); renderAnns(); });
    renderPreview();
  };
  renderAnns();
  root.querySelector('#hp-add-ann').onclick = () => { hp.announcements = [...(hp.announcements || []), { text: '', active: true }]; renderAnns(); };

  const renderBans = () => {
    const box = root.querySelector('#hp-ban-list');
    const banners = hp.banners || [];
    if (!banners.length) {
      box.innerHTML = `<p class="text-xs text-muted" style="margin:0">No promotional banners added yet.</p>`;
      renderPreview();
      return;
    }
    box.innerHTML = banners.map((b, i) => `
      <div class="hp-ban-card">
        <div class="hp-ban-card-head">
          <span class="hp-item-idx">Banner #${i + 1}</span>
          <div class="hp-ban-controls">
            <label class="switch hp-switch-sm" style="margin-right:6px"><input type="checkbox" data-ban-act="${i}" ${b.active !== false ? 'checked' : ''} /><span class="switch-track"></span><span>On</span></label>
            <button type="button" class="icon-btn sm" data-ban-mv="${i}:-1" ${i === 0 ? 'disabled' : ''} title="Move up">↑</button>
            <button type="button" class="icon-btn sm" data-ban-mv="${i}:1" ${i === banners.length - 1 ? 'disabled' : ''} title="Move down">↓</button>
            <button type="button" class="icon-btn sm text-danger" data-ban-del="${i}" title="Remove banner">×</button>
          </div>
        </div>
        <div class="hp-form-grid">
          <div class="field"><label>Heading</label><input data-ban="${i}:heading" value="${esc(b.heading || '')}" placeholder="Mid-Season Edit" /></div>
          <div class="field"><label>Description</label><input data-ban="${i}:description" value="${esc(b.description || '')}" placeholder="Up to 30% off" /></div>
          <div class="field hp-col-full"><label>Image URL</label><input data-ban="${i}:imageUrl" type="url" value="${esc(b.imageUrl || '')}" placeholder="https://..." /></div>
          <div class="field"><label>CTA</label><input data-ban="${i}:ctaText" value="${esc(b.ctaText || '')}" placeholder="Shop Now" /></div>
          <div class="field"><label>Dest URL</label><input data-ban="${i}:ctaUrl" value="${esc(b.ctaUrl || '')}" placeholder="#catalog" /></div>
        </div>
      </div>`).join('');
    box.querySelectorAll('[data-ban]').forEach(el => el.oninput = () => {
      const [idx, k] = el.dataset.ban.split(':');
      hp.banners[Number(idx)][k] = el.value;
      renderPreview();
    });
    box.querySelectorAll('[data-ban-act]').forEach(el => el.onchange = () => { hp.banners[Number(el.dataset.banAct)].active = el.checked; renderPreview(); });
    box.querySelectorAll('[data-ban-mv]').forEach(el => el.onclick = () => {
      const [idx, d] = el.dataset.banMv.split(':').map(Number);
      const sw = idx + d;
      if (sw < 0 || sw >= hp.banners.length) return;
      [hp.banners[idx], hp.banners[sw]] = [hp.banners[sw], hp.banners[idx]];
      renderBans();
    });
    box.querySelectorAll('[data-ban-del]').forEach(el => el.onclick = () => { hp.banners.splice(Number(el.dataset.banDel), 1); renderBans(); });
    renderPreview();
  };
  renderBans();
  root.querySelector('#hp-add-ban').onclick = () => {
    hp.banners = [...(hp.banners || []), { heading: '', description: '', imageUrl: '', ctaText: 'Explore', ctaUrl: '#catalog', active: true, sortOrder: (hp.banners?.length || 0) + 1 }];
    renderBans();
  };

  // Bind live preview updates for static inputs
  ['#hp-ann-dur', '#hp-hero-act', '#hp-h-eye', '#hp-h-head', '#hp-h-sub', '#hp-h-img', '#hp-h-ctat', '#hp-h-ctau'].forEach(sel => {
    const el = root.querySelector(sel);
    el?.addEventListener('input', renderPreview);
    el?.addEventListener('change', renderPreview);
  });
  root.querySelectorAll('[data-fcat],[data-sec-h],[data-sec-l],[data-sec-v]').forEach(el => {
    el.addEventListener('input', renderPreview);
    el.addEventListener('change', renderPreview);
  });
  renderPreview();

  const hpDraft = app.attachFormDraft(root, {
    key: 'settings:homepage',
    bannerHost: root.querySelector('#hp-draft-slot'),
    saveBtn: root.querySelector('#hp-draft'),
    getData: () => ({
      dur: root.querySelector('#hp-ann-dur').value,
      hero: {
        active: root.querySelector('#hp-hero-act').checked,
        eyebrow: root.querySelector('#hp-h-eye').value,
        headline: root.querySelector('#hp-h-head').value,
        subheadline: root.querySelector('#hp-h-sub').value,
        imageUrl: root.querySelector('#hp-h-img').value,
        ctaText: root.querySelector('#hp-h-ctat').value,
        ctaUrl: root.querySelector('#hp-h-ctau').value
      },
      announcements: hp.announcements,
      banners: hp.banners,
      featuredCategoryIds: [...root.querySelectorAll('[data-fcat]:checked')].map(el => el.dataset.fcat)
    }),
    applyData: (d) => {
      if (d.dur) root.querySelector('#hp-ann-dur').value = d.dur;
      if (d.hero) {
        root.querySelector('#hp-hero-act').checked = d.hero.active !== false;
        root.querySelector('#hp-h-eye').value = d.hero.eyebrow || '';
        root.querySelector('#hp-h-head').value = d.hero.headline || '';
        root.querySelector('#hp-h-sub').value = d.hero.subheadline || '';
        root.querySelector('#hp-h-img').value = d.hero.imageUrl || '';
        root.querySelector('#hp-h-ctat').value = d.hero.ctaText || '';
        root.querySelector('#hp-h-ctau').value = d.hero.ctaUrl || '';
      }
      if (Array.isArray(d.announcements)) { hp.announcements = d.announcements; renderAnns(); }
      if (Array.isArray(d.banners)) { hp.banners = d.banners; renderBans(); }
      renderPreview();
    }
  });

  root.querySelector('#hp-save').onclick = (e) => app.withBtnLoading(e.currentTarget, async () => {
    hp.announcementDurationSec = Number(root.querySelector('#hp-ann-dur').value || 4);
    hp.hero = {
      active: root.querySelector('#hp-hero-act').checked,
      eyebrow: root.querySelector('#hp-h-eye').value.trim(),
      headline: root.querySelector('#hp-h-head').value.trim(),
      subheadline: root.querySelector('#hp-h-sub').value.trim(),
      imageUrl: root.querySelector('#hp-h-img').value.trim(),
      ctaText: root.querySelector('#hp-h-ctat').value.trim(),
      ctaUrl: root.querySelector('#hp-h-ctau').value.trim()
    };
    hp.banners = (hp.banners || []).map((b, i) => ({ ...b, sortOrder: i + 1 }));
    hp.featuredCategoryIds = [...root.querySelectorAll('[data-fcat]:checked')].map(el => el.dataset.fcat);
    ['trending', 'newArrivals', 'bestsellers'].forEach(k => {
      hp.sections[k] = {
        heading: root.querySelector(`[data-sec-h="${k}"]`).value.trim(),
        limit: Number(root.querySelector(`[data-sec-l="${k}"]`).value || 8),
        visible: root.querySelector(`[data-sec-v="${k}"]`).checked
      };
    });
    try {
      await setDoc(doc(db, COLLECTIONS.settings, 'homepage'), { ...hp, updatedAt: serverTimestamp() });
      state.cache.homepage = hp;
      hpDraft.clear();
      await app.log('HOMEPAGE_UPDATED', 'settings', 'homepage', 'Published homepage layout updates');
      app.toast('Homepage saved & live for storefront.', 'success');
    } catch (err) { app.toast(friendlyFirebaseError(err), 'error'); }
  }, 'Publishing…');
}

// ============================================================================
// 4. STORE SETTINGS (`settings/store` — Live Dynamic Store Name!)
// ============================================================================
export async function renderStoreSettings(root, { app }) {
  const s = { ...DEFAULT_STORE_SETTINGS, ...app.state.store };

  root.innerHTML = `
    <div class="view-header">
      <div class="view-header-meta"><h2>Store Settings</h2><p>Saved to <code>settings/store</code>. Changing the Store Name updates headers, titles, invoices, receipts, WhatsApp templates &amp; policies live.</p></div>
      <div class="btn-row">
        <span class="draft-status-pill hidden" data-draft-indicator></span>
        <button type="button" class="btn btn-secondary" id="st-draft">${icon('save', 14)} Save Draft</button>
        <button class="btn btn-primary" id="st-save">Save Store Settings</button>
      </div>
    </div>
    <div id="st-draft-slot"></div>

    <div class="grid-2">
      <div class="panel">
        <div class="panel-header"><h3>Branding &amp; Support</h3></div>
        <div class="panel-body">
          <div class="field"><label>Store Name * (Fallback: XC MEN)</label><input id="st-name" value="${esc(s.storeName || 'XC MEN')}" /></div>
          <div class="field"><label>Logo URL</label><input id="st-logo" type="url" value="${esc(s.logoUrl || '')}" /></div>
          <div class="field"><label>Store Description</label><textarea id="st-desc" rows="2">${esc(s.description || '')}</textarea></div>
          <div class="field"><label>Store Address (Printed on invoices)</label><textarea id="st-addr" rows="2">${esc(s.address || '')}</textarea></div>
          <div class="form-grid">
            <div class="field"><label>Support Phone</label><input id="st-phone" value="${esc(s.supportPhone || '')}" /></div>
            <div class="field"><label>WhatsApp Number</label><input id="st-wa" value="${esc(s.supportWhatsApp || '')}" /></div>
            <div class="field"><label>Support Email</label><input id="st-email" type="email" value="${esc(s.supportEmail || '')}" /></div>
            <div class="field"><label>Support Hours</label><input id="st-hours" value="${esc(s.supportHours || '')}" /></div>
          </div>
        </div>
      </div>

      <div class="panel">
        <div class="panel-header"><h3>Currency, Payments, Shipping &amp; Tax</h3></div>
        <div class="panel-body">
          <div class="form-grid">
            <div class="field"><label>Currency Code</label><input id="st-cur-code" value="${esc(s.currencyCode || 'INR')}" /></div>
            <div class="field"><label>Currency Symbol</label><input id="st-cur-sym" value="${esc(s.currencySymbol || '₹')}" /></div>
            <div class="field"><label>Free Shipping Threshold</label><input id="st-free-sh" type="number" min="0" step="0.01" value="${s.freeShippingThreshold ?? 1499}" /></div>
            <div class="field"><label>Home State (Default: Kerala)</label><input id="st-home-state" value="${esc(s.homeState || 'Kerala')}" /></div>
            <div class="field"><label>Shipping Inside Kerala (Default ₹99.00)</label><input id="st-flat-sh" type="number" min="0" step="0.01" value="${s.flatShippingFee ?? 99}" /></div>
            <div class="field"><label>Shipping Outside Kerala (Default ₹199.00)</label><input id="st-out-sh" type="number" min="0" step="0.01" value="${s.outsideKeralaShippingFee ?? 199}" /></div>
            <div class="field"><label>Strict Return Window (Days)</label><input id="st-ret-days" type="number" min="1" max="30" value="${s.returnWindowDays ?? 7}" /></div>
            <div class="field"><label>UPI ID</label><input id="st-upi-id" value="${esc(s.upiId || '')}" placeholder="store@upi" /></div>
            <div class="field"><label>UPI Account Name</label><input id="st-upi-name" value="${esc(s.upiAccountName || '')}" /></div>
            <div class="field"><label>Tax Rate (%)</label><input id="st-tax" type="number" min="0" step="0.1" value="${s.taxRate ?? 5}" /></div>
            <div class="field"><label>GSTIN / Invoice Tax ID</label><input id="st-gst" value="${esc(s.gstNumber || '')}" /></div>
          </div>
          <div class="btn-row mb-3">
            <label class="switch"><input type="checkbox" id="st-cod" ${s.codEnabled !== false ? 'checked' : ''} /><span class="switch-track"></span><span>Enable COD</span></label>
            <label class="switch"><input type="checkbox" id="st-upi" ${s.upiEnabled !== false ? 'checked' : ''} /><span class="switch-track"></span><span>Enable Manual UPI</span></label>
            <label class="switch"><input type="checkbox" id="st-tax-inc" ${s.taxInclusive !== false ? 'checked' : ''} /><span class="switch-track"></span><span>Tax Inclusive</span></label>
          </div>
          <div class="field"><label>Invoice Footer Note</label><input id="st-inv-foot" value="${esc(s.invoiceFooter || '')}" /></div>
          <label class="switch"><input type="checkbox" id="st-maint" ${s.maintenanceMode ? 'checked' : ''} /><span class="switch-track"></span><span class="text-danger fw-600">Maintenance Mode (Storefront)</span></label>
        </div>
      </div>
    </div>

    <div class="panel mt-4">
      <div class="panel-header"><h3>WhatsApp Message Templates</h3><span class="text-xs text-muted">Supports <code>{{storeName}}</code>, <code>{{customerName}}</code>, <code>{{orderId}}</code>, <code>{{total}}</code></span></div>
      <div class="panel-body">
        <div class="field"><label>Order Confirmed Template</label><textarea id="st-wa-conf" rows="2">${esc(s.whatsappTemplates?.orderConfirmed || DEFAULT_STORE_SETTINGS.whatsappTemplates.orderConfirmed)}</textarea></div>
        <div class="field"><label>Order Shipped Template</label><textarea id="st-wa-ship" rows="2">${esc(s.whatsappTemplates?.orderShipped || DEFAULT_STORE_SETTINGS.whatsappTemplates.orderShipped)}</textarea></div>
      </div>
    </div>
  `;

  const readStoreForm = () => ({
    storeName: root.querySelector('#st-name').value.trim() || 'XC MEN',
    logoUrl: root.querySelector('#st-logo').value.trim(),
    description: root.querySelector('#st-desc').value.trim(),
    address: root.querySelector('#st-addr').value.trim(),
    supportPhone: root.querySelector('#st-phone').value.trim(),
    supportWhatsApp: root.querySelector('#st-wa').value.trim(),
    supportEmail: root.querySelector('#st-email').value.trim(),
    supportHours: root.querySelector('#st-hours').value.trim(),
    currencyCode: root.querySelector('#st-cur-code').value.trim() || 'INR',
    currencySymbol: root.querySelector('#st-cur-sym').value.trim() || '₹',
    freeShippingThreshold: Number(root.querySelector('#st-free-sh').value || 0),
    homeState: root.querySelector('#st-home-state').value.trim() || 'Kerala',
    flatShippingFee: Number(root.querySelector('#st-flat-sh').value || 99),
    outsideKeralaShippingFee: Number(root.querySelector('#st-out-sh').value || 199),
    returnWindowDays: Math.max(1, Math.floor(Number(root.querySelector('#st-ret-days').value || 7))),
    upiId: root.querySelector('#st-upi-id').value.trim(),
    upiAccountName: root.querySelector('#st-upi-name').value.trim(),
    taxRate: Number(root.querySelector('#st-tax').value || 0),
    gstNumber: root.querySelector('#st-gst').value.trim(),
    codEnabled: root.querySelector('#st-cod').checked,
    upiEnabled: root.querySelector('#st-upi').checked,
    taxInclusive: root.querySelector('#st-tax-inc').checked,
    invoiceFooter: root.querySelector('#st-inv-foot').value.trim(),
    maintenanceMode: root.querySelector('#st-maint').checked,
    whatsappTemplates: {
      ...DEFAULT_STORE_SETTINGS.whatsappTemplates,
      orderConfirmed: root.querySelector('#st-wa-conf').value.trim(),
      orderShipped: root.querySelector('#st-wa-ship').value.trim()
    }
  });

  const stDraft = app.attachFormDraft(root, {
    key: 'settings:store', bannerHost: root.querySelector('#st-draft-slot'), saveBtn: root.querySelector('#st-draft'),
    getData: readStoreForm,
    applyData: (d) => {
      root.querySelector('#st-name').value = d.storeName || 'XC MEN';
      root.querySelector('#st-logo').value = d.logoUrl || '';
      root.querySelector('#st-desc').value = d.description || '';
      root.querySelector('#st-addr').value = d.address || '';
      root.querySelector('#st-phone').value = d.supportPhone || '';
      root.querySelector('#st-wa').value = d.supportWhatsApp || '';
      root.querySelector('#st-email').value = d.supportEmail || '';
      root.querySelector('#st-hours').value = d.supportHours || '';
      root.querySelector('#st-cur-code').value = d.currencyCode || 'INR';
      root.querySelector('#st-cur-sym').value = d.currencySymbol || '₹';
      root.querySelector('#st-free-sh').value = d.freeShippingThreshold ?? 1499;
      root.querySelector('#st-home-state').value = d.homeState || 'Kerala';
      root.querySelector('#st-flat-sh').value = d.flatShippingFee ?? 99;
      root.querySelector('#st-out-sh').value = d.outsideKeralaShippingFee ?? 199;
      root.querySelector('#st-ret-days').value = d.returnWindowDays ?? 7;
      root.querySelector('#st-upi-id').value = d.upiId || '';
      root.querySelector('#st-upi-name').value = d.upiAccountName || '';
      root.querySelector('#st-tax').value = d.taxRate ?? 5;
      root.querySelector('#st-gst').value = d.gstNumber || '';
      root.querySelector('#st-cod').checked = d.codEnabled !== false;
      root.querySelector('#st-upi').checked = d.upiEnabled !== false;
      root.querySelector('#st-tax-inc').checked = d.taxInclusive !== false;
      root.querySelector('#st-inv-foot').value = d.invoiceFooter || '';
      root.querySelector('#st-maint').checked = !!d.maintenanceMode;
      if (d.whatsappTemplates) {
        root.querySelector('#st-wa-conf').value = d.whatsappTemplates.orderConfirmed || '';
        root.querySelector('#st-wa-ship').value = d.whatsappTemplates.orderShipped || '';
      }
    }
  });

  root.querySelector('#st-save').onclick = (e) => app.withBtnLoading(e.currentTarget, async () => {
    const prevName = app.state.store.storeName;
    const payload = { ...readStoreForm(), updatedAt: serverTimestamp() };
    try {
      await setDoc(doc(db, COLLECTIONS.settings, 'store'), payload, { merge: true });
      stDraft.clear();
      await app.log('STORE_SETTINGS_UPDATED', 'settings', 'store', `Store name: ${prevName} → ${payload.storeName}`, { storeName: prevName }, { storeName: payload.storeName });
      app.toast(`Settings saved! Store name is now "${payload.storeName}".`, 'success');
    } catch (err) { app.toast(friendlyFirebaseError(err), 'error'); }
  }, 'Saving…');
}

// ============================================================================
// 5. SHIPPING ZONES & PIN CODE RESTRICTIONS (Kebab + Draft + Loader)
// ============================================================================
let szPage = 1;
export async function renderShippingZones(root, { app }) {
  const { state, fmtMoney } = app;
  const zones = [...state.cache.shippingZones].sort((a, b) => compareAlphaNum(a.name, b.name));
  const szPg = paginate(zones, szPage);
  szPage = szPg.page;
  const pagedZones = szPg.rows;

  root.innerHTML = `
    <div class="view-header">
      <div class="view-header-meta"><h2>Shipping Zones &amp; PIN Restrictions</h2><p>Match by <strong>Blocked PIN → Exact PIN → District → State → Default</strong> (local India Post directory · 19,586 PINs).</p></div>
      <button class="btn btn-primary" id="sz-add">${icon('plus', 15)} Add Shipping Zone</button>
    </div>

    <div class="panel mb-3">
      <div class="panel-body pin-test-row">
        <strong class="text-sm">Test PIN Serviceability:</strong>
        <input id="pin-test" type="text" inputmode="numeric" maxlength="6" placeholder="Enter 6-digit PIN (e.g. 682016)" />
        <button class="btn btn-sm btn-secondary" id="pin-check-btn">Check</button>
        <span id="pin-result" class="text-sm"></span>
      </div>
    </div>

    <div class="panel">
      <div class="table-wrap desktop-only-table">
        <table class="data-table">
          <thead><tr><th>Zone Name</th><th>States / Districts</th><th>Supported / Blocked PINs</th><th class="num">Fee</th><th class="num">Free Above</th><th>ETA</th><th>Status</th><th class="text-right" style="width:56px"></th></tr></thead>
          <tbody>
            ${pagedZones.length ? pagedZones.map(z => {
              const statesTxt = (z.states || []).length ? `${z.states.length > 3 ? `${z.states.slice(0, 3).join(', ')} +${z.states.length - 3}` : z.states.join(', ')}` : '';
              const distTxt = (z.districts || []).join(', ');
              const scopeHtml = [
                statesTxt ? `<div class="text-xs"><strong>States:</strong> ${esc(statesTxt)}</div>` : '',
                distTxt ? `<div class="text-xs text-muted truncate" style="max-width:210px"><strong>Districts:</strong> ${esc(distTxt)}</div>` : ''
              ].filter(Boolean).join('') || `<span class="text-xs text-muted">${(z.supportedPins || []).length ? 'Exact PINs only' : 'All India'}</span>`;
              return `<tr>
              <td><strong>${esc(z.name)}</strong></td>
              <td style="max-width:220px">${scopeHtml}</td>
              <td style="max-width:170px">
                <div class="mono text-xs truncate">${esc((z.supportedPins || []).join(', ') || '—')}</div>
                ${(z.blockedPins || []).length ? `<div class="mono text-xs text-danger truncate">Blocked: ${esc(z.blockedPins.join(', '))}</div>` : ''}
              </td>
              <td class="num">${esc(fmtMoney(z.shippingFee || 0))}</td>
              <td class="num">${esc(fmtMoney(z.freeThreshold || 0))}</td>
              <td class="text-sm">${esc(z.eta || '3–7 days')}</td>
              <td><span class="badge ${z.active !== false ? 'badge-success' : 'badge-danger'}">${z.active !== false ? 'Active' : 'Inactive'}</span></td>
              <td class="text-right">${app.renderKebabTrigger(`zn:${z.id}`)}</td>
            </tr>`;
            }).join('') : `<tr><td colspan="8"><div class="empty-state"><strong>No shipping zones defined</strong><p>Store defaults apply (₹99 Kerala · ₹199 outside Kerala) until you add custom zones.</p></div></td></tr>`}
          </tbody>
        </table>
      </div>
      <div class="mobile-card-list">
        ${pagedZones.length ? pagedZones.map(z => `
          <div class="mobile-entity-card">
            <div class="mec-head">
              <div class="mec-title-wrap">
                <strong>${esc(z.name)}</strong>
                <span class="text-xs text-muted">ETA: ${esc(z.eta || '3–7 days')}</span>
              </div>
              <div class="mec-head-right">${app.renderKebabTrigger(`zn:${z.id}`)}</div>
            </div>
            <div class="mec-meta-row text-xs">
              <span>Fee: <strong>${esc(fmtMoney(z.shippingFee || 0))}</strong></span>
              <span>Free above: <strong>${esc(fmtMoney(z.freeThreshold || 0))}</strong></span>
            </div>
            ${(z.states || []).length ? `<div class="text-xs truncate"><strong>States:</strong> ${esc(z.states.join(', '))}</div>` : ''}
            ${(z.districts || []).length ? `<div class="text-xs text-muted truncate"><strong>Districts:</strong> ${esc(z.districts.join(', '))}</div>` : ''}
            ${(z.supportedPins || []).length ? `<div class="text-xs text-muted mono truncate">PINs: ${esc(z.supportedPins.join(', '))}</div>` : ''}
            ${(z.blockedPins || []).length ? `<div class="text-xs text-danger mono truncate">Blocked: ${esc(z.blockedPins.join(', '))}</div>` : ''}
            <div class="mec-badges">
              <span class="badge ${z.active !== false ? 'badge-success' : 'badge-danger'}">${z.active !== false ? 'Active' : 'Inactive'}</span>
            </div>
          </div>`).join('') : `<div class="empty-state"><strong>No shipping zones defined</strong></div>`}
      </div>
      ${renderPaginationBar('sz', szPg, 'zone(s)')}
    </div>
  `;
  bindPagination(root, 'sz', () => szPage, (p) => { szPage = p; }, () => renderShippingZones(root, { app }));

  const runAdminPinCheck = async () => {
    const pin = root.querySelector('#pin-test').value.trim().replace(/\s+/g, '');
    const out = root.querySelector('#pin-result');
    const btn = root.querySelector('#pin-check-btn');
    if (!/^\d{6}$/.test(pin)) { out.innerHTML = `<span class="badge badge-danger">Enter a valid 6-digit PIN</span>`; return; }
    btn.disabled = true; btn.textContent = 'Checking…';
    out.innerHTML = `<span class="text-xs text-muted">Looking up PIN directory…</span>`;
    try {
      const meta = await lookupPostalPin(pin);
      const hit = matchShippingZone(pin, zones, app.state.store || {}, meta);
      const places = Array.isArray(meta.places) ? meta.places : [];
      const locBase = meta.valid ? [meta.district, meta.state].filter(Boolean).join(', ') : '';
      const areaHtml = places.length
        ? `<span class="text-xs text-muted" title="${esc(places.join(', '))}"> · Areas (${places.length}): ${esc(places.slice(0, 5).join(', '))}${places.length > 5 ? ` +${places.length - 5} more` : ''}</span>`
        : '';
      if (!hit.valid) {
        out.innerHTML = `<span class="badge badge-danger">${esc(hit.message)}</span>`;
      } else if (!hit.serviceable) {
        out.innerHTML = `<span class="badge badge-danger">${esc(hit.rule)}: ${esc(hit.zone?.name || 'Blocked')}</span>${locBase ? ` <span class="text-xs text-muted">${esc(locBase)}</span>` : ''}${areaHtml}`;
      } else {
        const label = hit.zone ? `${hit.zone.name} (${hit.rule})` : `Store Default`;
        const offline = !meta.apiOk ? ' · offline fallback' : '';
        out.innerHTML = `<span class="badge badge-success">${esc(label)} · ${esc(fmtMoney(hit.fee))} · ${esc(hit.eta)}</span>${locBase ? ` <span class="text-xs text-muted">${esc(locBase)}${offline}</span>` : `<span class="text-xs text-muted">${offline}</span>`}${areaHtml}`;
      }
    } finally {
      btn.disabled = false; btn.textContent = 'Check';
    }
  };
  root.querySelector('#pin-check-btn').onclick = runAdminPinCheck;
  root.querySelector('#pin-test').onkeydown = (e) => { if (e.key === 'Enter') runAdminPinCheck(); };

  const openZoneModal = (z = null) => {
    const draftKey = z ? `zone:${z.id}` : 'zone:new';
    const selectedStates = new Set((z?.states || []).map(s => normalizeIndianState(s)));
    let draftCtl = null;
    app.openModal({
      title: z ? `Edit Zone — ${z.name}` : 'Add Shipping Zone',
      size: 'lg',
      body: `
        <div id="zn-draft-slot"></div>
        <div style="display:flex;justify-content:flex-end;margin-bottom:6px"><span class="draft-status-pill hidden" data-draft-indicator></span></div>
        <div class="form-grid">
          <div class="field col-span-2"><label>Zone Name *</label><input id="zn-name" value="${esc(z?.name || '')}" placeholder="e.g. Kerala Express / South India" /></div>
          <div class="field"><label>Shipping Fee</label><input id="zn-fee" type="number" min="0" value="${z?.shippingFee ?? 99}" /></div>
          <div class="field"><label>Free Shipping Threshold</label><input id="zn-free" type="number" min="0" value="${z?.freeThreshold ?? 1499}" /></div>
          <div class="field col-span-2"><label>Estimated Delivery Info</label><input id="zn-eta" value="${esc(z?.eta || '3–7 business days')}" /></div>
          <div class="field col-span-2">
            <div class="state-chip-toolbar">
              <label style="margin:0">States / UTs <span class="text-xs text-muted" id="zn-state-cnt">(${selectedStates.size} selected)</span></label>
              <div class="btn-row" style="gap:4px">
                <button type="button" class="btn btn-sm btn-secondary" id="zn-st-kl">Kerala Only</button>
                <button type="button" class="btn btn-sm btn-secondary" id="zn-st-clr">Clear</button>
              </div>
            </div>
            <div class="state-chip-grid" id="zn-states">
              ${INDIAN_STATES.map(st => `<label class="state-chip"><input type="checkbox" data-zn-st="${esc(st)}" ${selectedStates.has(st) ? 'checked' : ''} /><span>${esc(st)}</span></label>`).join('')}
            </div>
            <span class="hint">Leave States, Districts, and Supported PINs blank only if this is a catch-all All-India zone.</span>
          </div>
          <div class="field col-span-2"><label>Districts (Optional, comma separated — e.g. Ernakulam, Thrissur)</label><input id="zn-dist" value="${esc((z?.districts || []).join(', '))}" placeholder="Ernakulam, Kozhikode" /></div>
          <div class="field col-span-2"><label>Exact Supported PIN Codes (Optional override, comma separated)</label><textarea id="zn-sup" rows="2" placeholder="682016, 682001">${esc((z?.supportedPins || []).join(', '))}</textarea></div>
          <div class="field col-span-2"><label>Blocked PIN Codes (Highest priority, comma separated)</label><textarea id="zn-blk" rows="2" placeholder="e.g. remote non-serviceable PINs">${esc((z?.blockedPins || []).join(', '))}</textarea></div>
        </div>
        <label class="switch"><input type="checkbox" id="zn-act" ${z?.active !== false ? 'checked' : ''} /><span class="switch-track"></span><span>Active</span></label>
      `,
      footer: `<button type="button" class="btn btn-secondary" id="zn-draft" style="margin-right:auto">${icon('save', 14)} Save Draft</button><button class="btn btn-secondary" id="zn-no">Cancel</button><button class="btn btn-primary" id="zn-yes">Save Zone</button>`,
      onMount: (mb, mf) => {
        const readStates = () => [...mb.querySelectorAll('[data-zn-st]:checked')].map(el => el.dataset.znSt);
        const syncStCount = () => { const el = mb.querySelector('#zn-state-cnt'); if (el) el.textContent = `(${readStates().length} selected)`; };
        mb.querySelectorAll('[data-zn-st]').forEach(el => el.onchange = syncStCount);
        mb.querySelector('#zn-st-kl').onclick = () => {
          mb.querySelectorAll('[data-zn-st]').forEach(el => { el.checked = el.dataset.znSt === 'Kerala'; });
          syncStCount();
        };
        mb.querySelector('#zn-st-clr').onclick = () => {
          mb.querySelectorAll('[data-zn-st]').forEach(el => { el.checked = false; });
          syncStCount();
        };
        draftCtl = app.attachFormDraft(mb, {
          key: draftKey, bannerHost: mb.querySelector('#zn-draft-slot'), saveBtn: mf.querySelector('#zn-draft'),
          getData: () => ({
            name: mb.querySelector('#zn-name').value, fee: mb.querySelector('#zn-fee').value,
            free: mb.querySelector('#zn-free').value, eta: mb.querySelector('#zn-eta').value,
            states: readStates(), districts: mb.querySelector('#zn-dist').value,
            sup: mb.querySelector('#zn-sup').value, blk: mb.querySelector('#zn-blk').value,
            act: mb.querySelector('#zn-act').checked
          }),
          applyData: (d) => {
            mb.querySelector('#zn-name').value = d.name || '';
            mb.querySelector('#zn-fee').value = d.fee ?? 99;
            mb.querySelector('#zn-free').value = d.free ?? 1499;
            mb.querySelector('#zn-eta').value = d.eta || '';
            if (Array.isArray(d.states)) {
              const set = new Set(d.states.map(s => normalizeIndianState(s)));
              mb.querySelectorAll('[data-zn-st]').forEach(el => { el.checked = set.has(el.dataset.znSt); });
              syncStCount();
            }
            mb.querySelector('#zn-dist').value = d.districts || '';
            mb.querySelector('#zn-sup').value = d.sup || '';
            mb.querySelector('#zn-blk').value = d.blk || '';
            mb.querySelector('#zn-act').checked = d.act !== false;
          }
        });
        mf.querySelector('#zn-no').onclick = app.closeModal;
        mf.querySelector('#zn-yes').onclick = (e) => app.withBtnLoading(e.currentTarget, async () => {
          const name = mb.querySelector('#zn-name').value.trim(); if (!name) return app.toast('Zone name required.', 'warning');
          const payload = {
            name, shippingFee: Number(mb.querySelector('#zn-fee').value || 0),
            freeThreshold: Number(mb.querySelector('#zn-free').value || 0),
            eta: mb.querySelector('#zn-eta').value.trim(),
            states: readStates(),
            districts: mb.querySelector('#zn-dist').value.split(',').map(x => x.trim()).filter(Boolean),
            supportedPins: mb.querySelector('#zn-sup').value.split(',').map(x => x.trim()).filter(Boolean),
            blockedPins: mb.querySelector('#zn-blk').value.split(',').map(x => x.trim()).filter(Boolean),
            active: mb.querySelector('#zn-act').checked, updatedAt: serverTimestamp()
          };
          if (z) await updateDoc(doc(db, COLLECTIONS.shippingZones, z.id), payload);
          else await addDoc(collection(db, COLLECTIONS.shippingZones), { ...payload, createdAt: serverTimestamp() });
          draftCtl?.clear();
          await app.refresh(['shippingZones']); app.closeModal(); app.toast('Shipping zone saved.', 'success'); renderShippingZones(root, { app });
        }, 'Saving…');
      },
      onClose: () => draftCtl?.destroy()
    });
  };
  root.querySelector('#sz-add').onclick = () => openZoneModal(null);

  app.bindKebabMenus(root, (key) => {
    const z = zones.find(x => x.id === key.replace('zn:', ''));
    if (!z) return [];
    return [
      { label: 'Edit Zone', icon: 'edit', onClick: () => openZoneModal(z) },
      { label: z.active !== false ? 'Deactivate' : 'Activate', icon: 'check', onClick: async () => { await updateDoc(doc(db, COLLECTIONS.shippingZones, z.id), { active: !(z.active !== false) }); await app.refresh(['shippingZones']); renderShippingZones(root, { app }); } },
      { separator: true },
      {
        label: 'Delete Zone', icon: 'trash', variant: 'danger',
        onClick: async () => {
          if (await app.confirmDialog({ title: 'Delete Zone', message: `Delete shipping zone <strong>${esc(z.name)}</strong>?`, confirmText: 'Delete', danger: true })) {
            await deleteDoc(doc(db, COLLECTIONS.shippingZones, z.id));
            await app.refresh(['shippingZones']); renderShippingZones(root, { app });
          }
        }
      }
    ];
  });
}

// ============================================================================
// 6. REVIEWS MODERATION (Kebab menu)
// ============================================================================
let revTab = 'pending';
let revPage = 1;
export async function renderReviews(root, { app }) {
  const { state } = app;
  const rows = state.cache.reviews.filter(r => String(r.status || 'pending').toLowerCase() === revTab);
  const revPg = paginate(rows, revPage);
  revPage = revPg.page;
  const pagedRows = revPg.rows;
  root.innerHTML = `
    <div class="view-header"><div class="view-header-meta"><h2>Reviews Moderation</h2><p>Only <strong>approved</strong> reviews are displayed publicly on the storefront.</p></div></div>
    <div class="tabs">
      ${['pending','approved','rejected'].map(st => `<button class="tab-btn ${revTab === st ? 'active' : ''}" data-rt="${st}">${st[0].toUpperCase() + st.slice(1)} <span class="tab-count">${state.cache.reviews.filter(r => String(r.status || 'pending').toLowerCase() === st).length}</span></button>`).join('')}
    </div>
    <div class="panel"><div class="table-wrap desktop-only-table"><table class="data-table">
      <thead><tr><th>Product</th><th>Customer</th><th>Rating</th><th>Review</th><th class="text-right" style="width:56px"></th></tr></thead>
      <tbody>
        ${pagedRows.length ? pagedRows.map(r => `
          <td class="fw-600">${esc(r.productTitle || r.productId || '—')}</td>
          <td>${esc(r.customerName || 'Customer')}</td>
          <td class="text-accent fw-700">${'★'.repeat(Math.min(5, Math.max(1, Number(r.rating || 5))))}</td>
          <td class="text-sm" style="max-width:340px">${esc(r.comment || r.text || '')}</td>
          <td class="text-right">${app.renderKebabTrigger(`rv:${r.id}`)}</td>
        </tr>`).join('') : `<tr><td colspan="5"><div class="empty-state"><strong>No ${revTab} reviews</strong></div></td></tr>`}
      </tbody>
    </table></div>
    <div class="mobile-card-list">
      ${pagedRows.length ? pagedRows.map(r => `
        <div class="mobile-entity-card">
          <div class="mec-head">
            <div class="mec-title-wrap">
              <strong class="clamp-2 text-sm">${esc(r.productTitle || r.productId || '—')}</strong>
              <span class="text-xs text-muted">${esc(r.customerName || 'Customer')}</span>
            </div>
            <div class="mec-head-right">
              <span class="text-accent fw-700 text-xs">${'★'.repeat(Math.min(5, Math.max(1, Number(r.rating || 5))))}</span>
              ${app.renderKebabTrigger(`rv:${r.id}`)}
            </div>
          </div>
          <div class="text-sm">${esc(r.comment || r.text || '')}</div>
        </div>`).join('') : `<div class="empty-state"><strong>No ${revTab} reviews</strong></div>`}
    ${renderPaginationBar('rev', revPg, 'review(s)')}</div>`;
  bindPagination(root, 'rev', () => revPage, (p) => { revPage = p; }, () => renderReviews(root, { app }));
  root.querySelectorAll('[data-rt]').forEach(b => b.onclick = () => { revTab = b.dataset.rt; revPage = 1; renderReviews(root, { app }); });
  app.bindKebabMenus(root, (key) => {
    const id = key.replace('rv:', '');
    return [
      ...(revTab !== 'approved' ? [{ label: 'Approve Review', icon: 'check', variant: 'success', onClick: async () => { await updateDoc(doc(db, COLLECTIONS.reviews, id), { status: 'approved', moderatedBy: state.admin.email, updatedAt: serverTimestamp() }); await app.log('REVIEW_MODERATED', 'review', id, 'Review marked approved'); await app.refresh(['reviews']); renderReviews(root, { app }); } }] : []),
      ...(revTab !== 'rejected' ? [{ label: 'Reject Review', icon: 'edit', onClick: async () => { await updateDoc(doc(db, COLLECTIONS.reviews, id), { status: 'rejected', moderatedBy: state.admin.email, updatedAt: serverTimestamp() }); await app.log('REVIEW_MODERATED', 'review', id, 'Review marked rejected'); await app.refresh(['reviews']); renderReviews(root, { app }); } }] : []),
      { separator: true },
      { label: 'Delete Review', icon: 'trash', variant: 'danger', onClick: async () => { await deleteDoc(doc(db, COLLECTIONS.reviews, id)); await app.refresh(['reviews']); renderReviews(root, { app }); } }
    ];
  });
}

// ============================================================================
// 7. POLICIES & CONTENT EDITOR (`settings/policies` — Draft + Loader)
// ============================================================================
const POLICY_KEYS = [
  ['shipping', 'Shipping Policy'],
  ['returns', 'Returns Policy'],
  ['refunds', 'Refunds Policy'],
  ['exchanges', 'Exchanges Policy'],
  ['privacy', 'Privacy Policy'],
  ['terms', 'Terms & Conditions']
];
let activePolicy = 'shipping';

export async function renderPolicies(root, { app }) {
  const { state } = app;
  if (!state.cache.policies) {
    const snap = await getDoc(doc(db, COLLECTIONS.settings, 'policies'));
    state.cache.policies = snap.exists() ? snap.data() : {};
  }
  const pol = state.cache.policies;
  const savedCur = pol[activePolicy] || { content: '', updatedAt: null };
  const usingPresetFallback = !String(savedCur.content || '').trim();
  const displayContent = usingPresetFallback ? (PRESET_POLICIES[activePolicy] || '') : savedCur.content;

  root.innerHTML = `
    <div class="view-header">
      <div class="view-header-meta"><h2>Policies &amp; Content</h2><p>Dynamic variables supported: <code>{{storeName}}</code>, <code>{{supportEmail}}</code>, <code>{{supportPhone}}</code>, <code>{{currency}}</code>.</p></div>
      <div class="btn-row" style="flex-wrap:wrap">
        <span class="draft-status-pill hidden" data-draft-indicator></span>
        <button type="button" class="btn btn-secondary" id="pol-load-preset">Load Preset</button>
        <button type="button" class="btn btn-secondary" id="pol-load-all">Publish All Presets</button>
        <button type="button" class="btn btn-secondary" id="pol-draft">${icon('save', 14)} Save Draft</button>
        <button class="btn btn-secondary" id="pol-preview">Preview Live</button>
        <button class="btn btn-primary" id="pol-save">Save Policy</button>
      </div>
    </div>
    <div id="pol-draft-slot"></div>
    ${usingPresetFallback ? `<div class="alert alert-info text-xs mb-3"><strong>Preset loaded:</strong> This policy isn't published yet — review/customize the text below (includes Kerala ₹99 / outside ₹199 shipping and strict 7-day new/unused/tags-intact return rules) and click <strong>Save Policy</strong> to publish.</div>` : ''}
    <div class="tabs">
      ${POLICY_KEYS.map(([k, lbl]) => `<button class="tab-btn ${activePolicy === k ? 'active' : ''}" data-pk="${k}">${lbl}</button>`).join('')}
    </div>
    <div class="panel"><div class="panel-body">
      <div class="text-xs text-muted mb-2">Last published: ${esc(fmtDate(savedCur.updatedAt, true))}</div>
      <textarea id="pol-text" rows="16" placeholder="Write policy content using {{storeName}} so renaming the store updates policies automatically…">${esc(displayContent)}</textarea>
    </div></div>`;

  const polDraft = app.attachFormDraft(root, {
    key: `settings:policies:${activePolicy}`, bannerHost: root.querySelector('#pol-draft-slot'), saveBtn: root.querySelector('#pol-draft'),
    getData: () => ({ content: root.querySelector('#pol-text').value }),
    applyData: (d) => { root.querySelector('#pol-text').value = d.content || ''; }
  });

  root.querySelectorAll('[data-pk]').forEach(b => b.onclick = () => { activePolicy = b.dataset.pk; renderPolicies(root, { app }); });
  root.querySelector('#pol-load-preset').onclick = () => {
    root.querySelector('#pol-text').value = PRESET_POLICIES[activePolicy] || '';
    app.toast('Preset loaded into editor. Click Save Policy to publish.', 'info');
  };
  root.querySelector('#pol-load-all').onclick = async (e) => {
    const btn = e.currentTarget;
    const ok = await app.confirmDialog({
      title: 'Publish all 6 preset policies?',
      message: 'This will save Shipping (₹99 KL / ₹199 outside), Returns (strict 7-day, new/unused/tags intact), Refunds, Exchanges, Privacy, and Terms & Conditions to Firestore using dynamic store variables.',
      confirmText: 'Publish All 6'
    });
    if (!ok) return;
    app.withBtnLoading(btn, async () => {
      const nowIso = new Date().toISOString();
      const next = { ...pol, updatedAt: serverTimestamp() };
      POLICY_KEYS.forEach(([k]) => { next[k] = { content: PRESET_POLICIES[k] || '', updatedAt: nowIso }; });
      try {
        await setDoc(doc(db, COLLECTIONS.settings, 'policies'), next, { merge: true });
        state.cache.policies = next;
        polDraft.clear();
        await app.log('POLICIES_PRESET_PUBLISHED', 'settings', 'policies', 'Published all 6 preset policies & terms');
        app.toast('All 6 preset policies published!', 'success');
        renderPolicies(root, { app });
      } catch (err) { app.toast(friendlyFirebaseError(err), 'error'); }
    }, 'Publishing…');
  };

  const renderVars = (txt) => renderTemplate(txt, {
    storeName: app.storeName(), supportEmail: state.store.supportEmail || 'support@xcmen.in',
    supportPhone: state.store.supportPhone || '', currency: app.currency()
  });
  root.querySelector('#pol-preview').onclick = () => app.openModal({
    title: `${POLICY_KEYS.find(x => x[0] === activePolicy)[1]} — Live Preview`,
    size: 'lg',
    body: `<div style="white-space:pre-wrap;line-height:1.7">${esc(renderVars(root.querySelector('#pol-text').value))}</div>`
  });
  root.querySelector('#pol-save').onclick = (e) => app.withBtnLoading(e.currentTarget, async () => {
    const content = root.querySelector('#pol-text').value;
    const next = { ...pol, [activePolicy]: { content, updatedAt: new Date().toISOString() }, updatedAt: serverTimestamp() };
    await setDoc(doc(db, COLLECTIONS.settings, 'policies'), next, { merge: true });
    state.cache.policies = next;
    polDraft.clear();
    await app.log('POLICY_UPDATED', 'settings', `policies.${activePolicy}`, `Updated ${activePolicy} policy`);
    app.toast('Policy saved & live on storefront.', 'success');
    renderPolicies(root, { app });
  }, 'Saving…');
}

// ============================================================================
// 9. REPORTS & ANALYTICS (With Live Search Bars on All Tables)
// ============================================================================
let repTab = 'sales';
let repSearch = '';
let repPage = 1;
export async function renderReports(root, { app }) {
  const { state, fmtMoney, getCostPrice } = app;
  const orders = state.cache.orders;
  const valid = orders.filter(o => o.status !== 'Cancelled');
  const sum = (arr, fn) => arr.reduce((s, x) => s + Number(fn(x) || 0), 0);
  const q = repSearch.trim().toLowerCase();

  const tabs = [['sales','Sales'],['products','Products'],['inventory','Inventory'],['customers','Customers'],['payments','Payments'],['coupons','Coupons']];
  root.innerHTML = `
    <div class="view-header">
      <div class="view-header-meta"><h2>Reports &amp; Analytics</h2><p>Calculated directly from live Firestore collections with explicit metric definitions.</p></div>
      <button class="btn btn-secondary" id="rep-csv">${icon('download', 15)} Export Active Report CSV</button>
    </div>
    <div class="tabs">${tabs.map(([k, l]) => `<button class="tab-btn ${repTab === k ? 'active' : ''}" data-rtab="${k}">${l}</button>`).join('')}</div>
    <div id="rep-body"></div>`;
  root.querySelectorAll('[data-rtab]').forEach(b => b.onclick = () => { repTab = b.dataset.rtab; repSearch = ''; repPage = 1; renderReports(root, { app }); });

  const body = root.querySelector('#rep-body');
  let exportData = { name: 'report', headers: [], rows: [] };
  const bindSearch = (placeholder) => {
    const inp = body.querySelector('#rep-search');
    if (!inp) return;
    inp.placeholder = placeholder;
    inp.value = repSearch;
    bindLiveSearch(body, 'rep-search', { onSearch: (v) => { repSearch = v; repPage = 1; return renderReports(root, { app }); } });
  };

  if (repTab === 'sales') {
    const rev = sum(valid, o => o.total);
    const disc = sum(valid, o => o.discount);
    const ship = sum(valid, o => o.shippingFee);
    const ref = sum(orders, o => o.refundedAmount);
    const net = Math.max(0, rev - ref);
    const aov = valid.length ? rev / valid.length : 0;
    const filteredOrders = orders.filter(o => !q || [o.orderNumber, o.id, o.customerName, o.customerPhone, o.status, o.paymentMethod].join(' ').toLowerCase().includes(q));
    const repPg = paginate(filteredOrders, repPage);
    repPage = repPg.page;
    const pagedOrd = repPg.rows;
    body.innerHTML = `
      <div class="kpi-grid mb-3">
        <div class="kpi-card"><span class="kpi-label">Gross Order Revenue</span><span class="kpi-value">${esc(fmtMoney(rev))}</span></div>
        <div class="kpi-card"><span class="kpi-label">Net Sales</span><span class="kpi-value">${esc(fmtMoney(net))}</span></div>
        <div class="kpi-card"><span class="kpi-label">Total Discounts</span><span class="kpi-value">${esc(fmtMoney(disc))}</span></div>
        <div class="kpi-card"><span class="kpi-label">Refunds Recorded</span><span class="kpi-value">${esc(fmtMoney(ref))}</span></div>
        <div class="kpi-card"><span class="kpi-label">Shipping Revenue</span><span class="kpi-value">${esc(fmtMoney(ship))}</span></div>
        <div class="kpi-card"><span class="kpi-label">Avg Order Value</span><span class="kpi-value">${esc(fmtMoney(aov))}</span></div>
      </div>
      <div class="alert alert-neutral text-xs mb-3"><strong>Formulas:</strong> Gross Revenue = Σ(order.total where status ≠ Cancelled) · Net Sales = Gross Revenue − Σ(refundedAmount) · AOV = Gross Revenue ÷ Valid Order Count.</div>
      <div class="panel">
        <div class="toolbar"><div class="search-field">${icon('search', 14)}<input id="rep-search" type="search" /></div></div>
        <div class="table-wrap"><table class="data-table compact">
          <thead><tr><th>Order</th><th>Date</th><th>Customer</th><th>Status</th><th>Payment</th><th class="num">Discount</th><th class="num">Shipping</th><th class="num">Total</th><th class="num">Refunded</th></tr></thead>
          <tbody>
            ${pagedOrd.length ? pagedOrd.map(o => `<tr>
              <td class="mono fw-600">${esc(o.orderNumber || o.id.slice(0, 10))}</td>
              <td class="text-xs">${esc(fmtDate(o.createdAt || o.createdAtMs))}</td>
              <td>${esc(o.customerName || '—')}</td>
              <td><span class="badge ${badgeClassForStatus(o.status)}">${esc(o.status || 'Pending')}</span></td>
              <td class="text-xs">${esc(o.paymentMethod || 'COD')}</td>
              <td class="num">${esc(fmtMoney(o.discount || 0))}</td>
              <td class="num">${esc(fmtMoney(o.shippingFee || 0))}</td>
              <td class="num fw-600">${esc(fmtMoney(o.total || 0))}</td>
              <td class="num text-danger">${esc(fmtMoney(o.refundedAmount || 0))}</td>
            </tr>`).join('') : `<tr><td colspan="9" class="text-center text-muted" style="padding:18px">No matching orders.</td></tr>`}
          </tbody>
        </table></div>
        ${renderPaginationBar('rep', repPg, 'order(s)')}
      </div>`;
    bindPagination(body, 'rep', () => repPage, (p) => { repPage = p; }, () => renderReports(root, { app }));
    bindSearch('Search order ID, customer, status, payment…');
    exportData = { name: 'xcmen-sales-report', headers: ['orderId', 'date', 'customer', 'status', 'subtotal', 'discount', 'shippingFee', 'total', 'refundedAmount'], rows: filteredOrders.map(o => ({ orderId: o.orderNumber || o.id, date: fmtDate(o.createdAt || o.createdAtMs), customer: o.customerName || '', status: o.status, subtotal: o.subtotal || 0, discount: o.discount || 0, shippingFee: o.shippingFee || 0, total: o.total || 0, refundedAmount: o.refundedAmount || 0 })) };
  } else if (repTab === 'products') {
    const prodById = Object.fromEntries(state.cache.products.map(p => [p.id, p]));
    const perf = {};
    state.cache.products.forEach(p => { perf[p.id] = { title: p.title, style: (p.styleCode || '').toUpperCase(), colour: p.colour, units: 0, revenue: 0 }; });
    valid.forEach(o => (o.items || []).forEach(it => {
      const qty = Math.max(0, Number(it.quantity || 0) - Number(it.cancelledQty || 0));
      if (!perf[it.productId]) perf[it.productId] = { title: it.title || 'Item', style: (it.styleCode || prodById[it.productId]?.styleCode || '').toUpperCase(), colour: it.colour || '', units: 0, revenue: 0 };
      perf[it.productId].units += qty;
      perf[it.productId].revenue += qty * Number(it.unitPrice ?? it.price ?? 0);
    }));
    const list = Object.values(perf)
      .filter(x => !q || [x.title, x.style, x.colour].join(' ').toLowerCase().includes(q))
      .sort((a, b) => compareAlphaNum(a.style, b.style) || compareAlphaNum(a.title, b.title));
    const repPg = paginate(list, repPage);
    repPage = repPg.page;
    const pagedProd = repPg.rows;
    body.innerHTML = `<div class="panel">
      <div class="toolbar"><div class="search-field">${icon('search', 14)}<input id="rep-search" type="search" /></div></div>
      <div class="table-wrap"><table class="data-table"><thead><tr><th>Style Code</th><th>Product</th><th>Colour</th><th class="num">Units Sold</th><th class="num">Revenue</th></tr></thead><tbody>${pagedProd.length ? pagedProd.map(x => `<tr><td><span class="style-code-badge">${esc(x.style || '—')}</span></td><td><div class="clamp-2 fw-600" title="${esc(x.title)}">${esc(x.title)}</div></td><td>${esc(x.colour || '—')}</td><td class="num">${x.units}</td><td class="num fw-600">${esc(fmtMoney(x.revenue))}</td></tr>`).join('') : `<tr><td colspan="5" class="text-center text-muted" style="padding:18px">No matching products.</td></tr>`}</tbody></table></div>
      ${renderPaginationBar('rep', repPg, 'product(s)')}
    </div>`;
    bindPagination(body, 'rep', () => repPage, (p) => { repPage = p; }, () => renderReports(root, { app }));
    bindSearch('Search style code, product name, or colour…');
    exportData = { name: 'xcmen-product-performance', headers: ['style', 'title', 'colour', 'units', 'revenue'], rows: list };
  } else if (repTab === 'inventory') {
    const list = state.cache.products.map(p => {
      const units = Number(p.totalStock ?? Object.values(p.sizeStock || {}).reduce((s, n) => s + Number(n || 0), 0));
      const cost = getCostPrice(p.id);
      return { styleCode: (p.styleCode || '').toUpperCase(), title: p.title, colour: p.colour, units, cost, valuation: units * cost };
    }).filter(x => !q || [x.title, x.styleCode, x.colour].join(' ').toLowerCase().includes(q))
      .sort((a, b) => compareAlphaNum(a.styleCode, b.styleCode) || compareAlphaNum(a.title, b.title));
    const repPg = paginate(list, repPage);
    repPage = repPg.page;
    const pagedInv = repPg.rows;
    body.innerHTML = `<div class="panel">
      <div class="toolbar"><div class="search-field">${icon('search', 14)}<input id="rep-search" type="search" /></div></div>
      <div class="table-wrap"><table class="data-table"><thead><tr><th>Style Code</th><th>Product</th><th>Colour</th><th class="num">Units</th><th class="num">Unit Cost</th><th class="num">Valuation</th></tr></thead><tbody>${pagedInv.length ? pagedInv.map(x => `<tr><td><span class="style-code-badge">${esc(x.styleCode || '—')}</span></td><td><div class="clamp-2 fw-600" title="${esc(x.title)}">${esc(x.title)}</div></td><td>${esc(x.colour || '—')}</td><td class="num">${x.units}</td><td class="num">${esc(fmtMoney(x.cost))}</td><td class="num fw-600">${esc(fmtMoney(x.valuation))}</td></tr>`).join('') : `<tr><td colspan="6" class="text-center text-muted" style="padding:18px">No matching inventory items.</td></tr>`}</tbody></table></div>
      ${renderPaginationBar('rep', repPg, 'item(s)')}
    </div>`;
    bindPagination(body, 'rep', () => repPage, (p) => { repPage = p; }, () => renderReports(root, { app }));
    bindSearch('Search style code, product, or colour…');
    exportData = { name: 'xcmen-inventory-report', headers: ['styleCode', 'title', 'colour', 'units', 'cost', 'valuation'], rows: list };
  } else if (repTab === 'customers') {
    const stats = {};
    orders.forEach(o => {
      const k = o.userId || o.customerEmail || o.customerPhone;
      if (!k) return;
      if (!stats[k]) stats[k] = { count: 0, spent: 0 };
      stats[k].count++;
      if (o.status !== 'Cancelled') stats[k].spent += Number(o.total || 0);
    });
    const returning = Object.values(stats).filter(s => s.count > 1).length;
    const custRows = state.cache.users.map(u => {
      const st = stats[u.id] || stats[u.email] || stats[u.phone] || { count: 0, spent: 0 };
      return { id: u.id, name: u.name || u.displayName || 'Customer', email: u.email || '', phone: u.phone || '', orders: st.count, spent: st.spent, segment: st.count > 1 ? 'Returning' : (st.count === 1 ? 'New' : 'Lead') };
    }).filter(u => !q || [u.name, u.email, u.phone, u.segment].join(' ').toLowerCase().includes(q))
      .sort((a, b) => compareAlphaNum(a.name, b.name));
    const repPg = paginate(custRows, repPage);
    repPage = repPg.page;
    const pagedCust = repPg.rows;
    body.innerHTML = `
      <div class="kpi-grid mb-3"><div class="kpi-card"><span class="kpi-label">Registered Customers</span><span class="kpi-value">${state.cache.users.length}</span></div><div class="kpi-card"><span class="kpi-label">Ordering Customers</span><span class="kpi-value">${Object.keys(stats).length}</span></div><div class="kpi-card"><span class="kpi-label">Returning (2+ Orders)</span><span class="kpi-value">${returning}</span></div></div>
      <div class="panel">
        <div class="toolbar"><div class="search-field">${icon('search', 14)}<input id="rep-search" type="search" /></div></div>
        <div class="table-wrap"><table class="data-table compact">
          <thead><tr><th>Customer</th><th>Phone</th><th>Type</th><th class="num">Orders</th><th class="num">Total Spend</th></tr></thead>
          <tbody>
            ${pagedCust.length ? pagedCust.map(u => `<tr><td><strong>${esc(u.name)}</strong><div class="text-xs text-muted">${esc(u.email)}</div></td><td>${esc(u.phone || '—')}</td><td><span class="badge ${u.segment === 'Returning' ? 'badge-success' : ''}">${u.segment}</span></td><td class="num">${u.orders}</td><td class="num fw-600">${esc(fmtMoney(u.spent))}</td></tr>`).join('') : `<tr><td colspan="5" class="text-center text-muted" style="padding:18px">No matching customers.</td></tr>`}
          </tbody>
        </table></div>
        ${renderPaginationBar('rep', repPg, 'customer(s)')}
      </div>`;
    bindPagination(body, 'rep', () => repPage, (p) => { repPage = p; }, () => renderReports(root, { app }));
    bindSearch('Search customer name, email, phone, or type…');
    exportData = { name: 'xcmen-customer-report', headers: ['id', 'name', 'email', 'phone', 'orders', 'spent', 'segment'], rows: custRows };
  } else if (repTab === 'payments') {
    const cod = sum(valid.filter(o => o.paymentMethod === 'COD'), o => o.total);
    const codCollected = sum(valid.filter(o => o.paymentMethod === 'COD' && o.paymentVerified), o => o.total);
    const upi = sum(valid.filter(o => o.paymentMethod === 'UPI'), o => o.total);
    const ver = sum(valid.filter(o => o.paymentMethod === 'UPI' && o.paymentVerified), o => o.total);
    const payRows = orders.filter(o => !q || [o.orderNumber, o.id, o.customerName, o.paymentMethod, o.paymentStatus, o.utr].join(' ').toLowerCase().includes(q));
    const repPg = paginate(payRows, repPage);
    repPage = repPg.page;
    const pagedPay = repPg.rows;
    body.innerHTML = `
      <div class="kpi-grid mb-3"><div class="kpi-card"><span class="kpi-label">COD Total</span><span class="kpi-value">${esc(fmtMoney(cod))}</span></div><div class="kpi-card"><span class="kpi-label">COD Collected (Paid)</span><span class="kpi-value">${esc(fmtMoney(codCollected))}</span></div><div class="kpi-card"><span class="kpi-label">UPI Total</span><span class="kpi-value">${esc(fmtMoney(upi))}</span></div><div class="kpi-card"><span class="kpi-label">UPI Verified</span><span class="kpi-value">${esc(fmtMoney(ver))}</span></div><div class="kpi-card"><span class="kpi-label">Refunds</span><span class="kpi-value">${esc(fmtMoney(sum(orders, o => o.refundedAmount)))}</span></div></div>
      <div class="panel">
        <div class="toolbar"><div class="search-field">${icon('search', 14)}<input id="rep-search" type="search" /></div></div>
        <div class="table-wrap"><table class="data-table compact">
          <thead><tr><th>Order</th><th>Customer</th><th>Method</th><th>Status</th><th>UTR / Ref</th><th class="num">Total</th><th class="num">Refunded</th></tr></thead>
          <tbody>
            ${pagedPay.length ? pagedPay.map(o => `<tr><td class="mono fw-600">${esc(o.orderNumber || o.id.slice(0, 10))}</td><td>${esc(o.customerName || '—')}</td><td>${esc(o.paymentMethod || 'COD')}</td><td><span class="badge ${o.paymentVerified ? 'badge-success' : badgeClassForStatus(o.paymentStatus)}">${esc(o.paymentStatus || 'Pending')}</span></td><td class="mono text-xs">${esc(o.utr || '—')}</td><td class="num fw-600">${esc(fmtMoney(o.total || 0))}</td><td class="num text-danger">${esc(fmtMoney(o.refundedAmount || 0))}</td></tr>`).join('') : `<tr><td colspan="7" class="text-center text-muted" style="padding:18px">No matching payments.</td></tr>`}
          </tbody>
        </table></div>
        ${renderPaginationBar('rep', repPg, 'payment(s)')}
      </div>`;
    bindPagination(body, 'rep', () => repPage, (p) => { repPage = p; }, () => renderReports(root, { app }));
    bindSearch('Search order ID, customer, COD/UPI, status, or UTR…');
    exportData = { name: 'xcmen-payment-report', headers: ['orderId', 'paymentMethod', 'paymentStatus', 'paymentVerified', 'total', 'refundedAmount'], rows: payRows.map(o => ({ orderId: o.orderNumber || o.id, paymentMethod: o.paymentMethod, paymentStatus: o.paymentStatus, paymentVerified: !!o.paymentVerified, total: o.total || 0, refundedAmount: o.refundedAmount || 0 })) };
  } else {
    const cpMap = {};
    valid.filter(o => o.couponCode).forEach(o => {
      const k = o.couponCode.toUpperCase();
      if (!cpMap[k]) cpMap[k] = { code: k, uses: 0, discountTotal: 0 };
      cpMap[k].uses++; cpMap[k].discountTotal += Number(o.discount || 0);
    });
    const list = Object.values(cpMap).filter(x => !q || x.code.toLowerCase().includes(q)).sort((a, b) => compareAlphaNum(a.code, b.code));
    const repPg = paginate(list, repPage);
    repPage = repPg.page;
    const pagedCp = repPg.rows;
    body.innerHTML = `<div class="panel">
      <div class="toolbar"><div class="search-field">${icon('search', 14)}<input id="rep-search" type="search" /></div></div>
      <div class="table-wrap"><table class="data-table"><thead><tr><th>Coupon Code</th><th class="num">Uses</th><th class="num">Total Discount</th></tr></thead><tbody>${pagedCp.length ? pagedCp.map(x => `<tr><td class="mono fw-700">${esc(x.code)}</td><td class="num">${x.uses}</td><td class="num">${esc(fmtMoney(x.discountTotal))}</td></tr>`).join('') : `<tr><td colspan="3" class="text-center text-muted" style="padding:20px">No matching coupon redemptions.</td></tr>`}</tbody></table></div>
      ${renderPaginationBar('rep', repPg, 'coupon(s)')}
    </div>`;
    bindPagination(body, 'rep', () => repPage, (p) => { repPage = p; }, () => renderReports(root, { app }));
    bindSearch('Search coupon code…');
    exportData = { name: 'xcmen-coupon-report', headers: ['code', 'uses', 'discountTotal'], rows: list };
  }
  root.querySelector('#rep-csv').onclick = () => { downloadCsv(exportData.name, exportData.headers, exportData.rows); app.toast('Report CSV downloaded.', 'success'); };
}

// ============================================================================
// 10. ADMIN USERS & ROLES (Owner & Manager ONLY, Kebab + Draft + Loader)
// ============================================================================
let admPage = 1;
export async function renderAdminUsers(root, { app }) {
  const { state } = app;
  const admins = [...state.cache.adminUsers].sort((a, b) => compareAlphaNum(a.displayName || a.email || '', b.displayName || b.email || ''));
  const admPg = paginate(admins, admPage);
  admPage = admPg.page;
  const pagedAdmins = admPg.rows;
  const allowedRoles = ['owner', 'manager'];
  const roleLabel = (r) => r === 'owner' ? 'Owner' : 'Manager';

  root.innerHTML = `
    <div class="view-header">
      <div class="view-header-meta"><h2>Admin Users &amp; Roles</h2><p>Two roles only: <strong>Owner</strong> (full access) &amp; <strong>Manager</strong> (configurable operational permissions). Enforced by Firestore Rules.</p></div>
      <button class="btn btn-primary" id="adm-add">${icon('plus', 15)} Authorize Admin</button>
    </div>
    <div class="alert alert-neutral text-xs">Users cannot self-register as admins. First create their Firebase Auth user in Firebase Console, then authorize their UID here as <strong>Owner</strong> or <strong>Manager</strong>.</div>
    <div class="panel"><div class="table-wrap desktop-only-table"><table class="data-table">
      <thead><tr><th>Admin</th><th>UID</th><th>Role</th><th>Permissions</th><th>Status</th><th class="text-right" style="width:56px"></th></tr></thead>
      <tbody>
        ${pagedAdmins.map(a => `<tr>
          <td><strong>${esc(a.displayName || 'Admin')}</strong><div class="text-xs text-muted">${esc(a.email || '')}</div></td>
          <td class="mono text-xs">${esc(a.id.slice(0, 12))}…</td>
          <td><span class="badge ${a.role === 'owner' ? 'badge-dark' : 'badge-info'}">${roleLabel(a.role)}</span></td>
          <td class="text-xs text-muted">${a.role === 'owner' || (a.permissions || []).includes('*') ? 'Full Access (*)' : `${(a.permissions || []).length} permission(s)`}</td>
          <td><span class="badge ${a.active ? 'badge-success' : 'badge-danger'}">${a.active ? 'Active' : 'Inactive'}</span></td>
          <td class="text-right">${app.renderKebabTrigger(`adm:${a.id}`)}</td>
        </tr>`).join('')}
      </tbody>
    </table></div>
    <div class="mobile-card-list">
      ${pagedAdmins.map(a => `
        <div class="mobile-entity-card">
          <div class="mec-head">
            <div class="mec-title-wrap">
              <strong>${esc(a.displayName || 'Admin')}</strong>
              <span class="text-xs text-muted truncate">${esc(a.email || '')}</span>
            </div>
            <div class="mec-head-right">${app.renderKebabTrigger(`adm:${a.id}`)}</div>
          </div>
          <div class="text-xs text-muted mono">UID: ${esc(a.id.slice(0, 16))}…</div>
          <div class="mec-badges">
            <span class="badge ${a.role === 'owner' ? 'badge-dark' : 'badge-info'}">${roleLabel(a.role)}</span>
            <span class="badge ${a.active ? 'badge-success' : 'badge-danger'}">${a.active ? 'Active' : 'Inactive'}</span>
            <span class="badge">${a.role === 'owner' || (a.permissions || []).includes('*') ? 'Full Access' : `${(a.permissions || []).length} perms`}</span>
          </div>
        </div>`).join('')}
    ${renderPaginationBar('adm', admPg, 'admin(s)')}</div>`;
  bindPagination(root, 'adm', () => admPage, (p) => { admPage = p; }, () => renderAdminUsers(root, { app }));

  const openAdmModal = (a = null) => {
    const initRole = allowedRoles.includes(a?.role) ? a.role : 'manager';
    const selectedPerms = new Set(a?.permissions || ROLE_PRESETS[initRole] || []);
    const draftKey = a ? `admin:${a.id}` : 'admin:new';
    let draftCtl = null;
    app.openModal({
      title: a ? `Edit Admin — ${a.email}` : 'Authorize Admin Account',
      size: 'lg',
      body: `
        <div id="am-draft-slot"></div>
        <div style="display:flex;justify-content:flex-end;margin-bottom:6px"><span class="draft-status-pill hidden" data-draft-indicator></span></div>
        <div class="form-grid">
          <div class="field"><label>Firebase Auth UID *</label><input id="am-uid" class="mono" value="${esc(a?.id || '')}" ${a ? 'disabled' : ''} placeholder="Paste UID from Firebase Auth" /></div>
          <div class="field"><label>Email *</label><input id="am-email" type="email" value="${esc(a?.email || '')}" /></div>
          <div class="field"><label>Display Name</label><input id="am-name" value="${esc(a?.displayName || '')}" /></div>
          <div class="field"><label>Admin Role</label><select id="am-role"><option value="owner" ${initRole === 'owner' ? 'selected' : ''}>Owner (Full System Access)</option><option value="manager" ${initRole === 'manager' ? 'selected' : ''}>Manager</option></select></div>
        </div>
        <label class="form-label mb-2" style="display:block">Manager Permissions (Owner always has full access)</label>
        <div class="perm-grid mb-3">
          ${ALL_PERMISSIONS.filter(p => p.key !== 'manage_admins').map(p => `<label class="checkbox-label text-xs"><input type="checkbox" data-aperm="${p.key}" ${initRole === 'owner' || selectedPerms.has('*') || selectedPerms.has(p.key) ? 'checked' : ''} ${initRole === 'owner' ? 'disabled' : ''} /><span>${esc(p.label)}</span></label>`).join('')}
        </div>
        <label class="switch"><input type="checkbox" id="am-act" ${a?.active !== false ? 'checked' : ''} /><span class="switch-track"></span><span>Active Administrator</span></label>`,
      footer: `<button type="button" class="btn btn-secondary" id="am-draft" style="margin-right:auto">${icon('save', 14)} Save Draft</button><button class="btn btn-secondary" id="am-no">Cancel</button><button class="btn btn-primary" id="am-yes">Save Admin Role</button>`,
      onMount: (mb, mf) => {
        const syncPermsDisabled = (role) => {
          const isOwner = role === 'owner';
          mb.querySelectorAll('[data-aperm]').forEach(cb => {
            cb.disabled = isOwner;
            if (isOwner) cb.checked = true;
          });
        };
        draftCtl = app.attachFormDraft(mb, {
          key: draftKey, bannerHost: mb.querySelector('#am-draft-slot'), saveBtn: mf.querySelector('#am-draft'),
          getData: () => ({ uid: mb.querySelector('#am-uid').value, email: mb.querySelector('#am-email').value, name: mb.querySelector('#am-name').value, role: mb.querySelector('#am-role').value, active: mb.querySelector('#am-act').checked, perms: [...mb.querySelectorAll('[data-aperm]:checked')].map(el => el.dataset.aperm) }),
          applyData: (d) => { if (!a) mb.querySelector('#am-uid').value = d.uid || ''; mb.querySelector('#am-email').value = d.email || ''; mb.querySelector('#am-name').value = d.name || ''; if (allowedRoles.includes(d.role)) { mb.querySelector('#am-role').value = d.role; syncPermsDisabled(d.role); } mb.querySelector('#am-act').checked = d.active !== false; if (Array.isArray(d.perms) && mb.querySelector('#am-role').value !== 'owner') mb.querySelectorAll('[data-aperm]').forEach(cb => { cb.checked = d.perms.includes(cb.dataset.aperm); }); }
        });
        mb.querySelector('#am-role').onchange = (e) => {
          const role = e.target.value;
          const preset = ROLE_PRESETS[role] || [];
          syncPermsDisabled(role);
          if (role !== 'owner') {
            mb.querySelectorAll('[data-aperm]').forEach(cb => { cb.checked = preset.includes(cb.dataset.aperm); });
          }
        };
        mf.querySelector('#am-no').onclick = app.closeModal;
        mf.querySelector('#am-yes').onclick = (e) => app.withBtnLoading(e.currentTarget, async () => {
          const uid = mb.querySelector('#am-uid').value.trim();
          const role = mb.querySelector('#am-role').value === 'owner' ? 'owner' : 'manager';
          if (!uid) return app.toast('Firebase Auth UID is required.', 'warning');
          const perms = role === 'owner' ? ['*'] : [...mb.querySelectorAll('[data-aperm]:checked')].map(el => el.dataset.aperm);
          try {
            await setDoc(doc(db, COLLECTIONS.adminUsers, uid), {
              uid, email: mb.querySelector('#am-email').value.trim(),
              displayName: mb.querySelector('#am-name').value.trim(),
              role, permissions: perms, active: mb.querySelector('#am-act').checked,
              updatedAt: serverTimestamp(), updatedBy: state.admin.uid
            }, { merge: true });
            draftCtl?.clear();
            await app.log('ADMIN_ROLE_CHANGED', 'admin_user', uid, `${role} (${mb.querySelector('#am-act').checked ? 'active' : 'inactive'})`, a, { role, perms });
            await app.refresh(['adminUsers']); app.closeModal(); app.toast('Admin role saved.', 'success'); renderAdminUsers(root, { app });
          } catch (err) { app.toast(friendlyFirebaseError(err), 'error'); }
        }, 'Saving…');
      },
      onClose: () => draftCtl?.destroy()
    });
  };
  root.querySelector('#adm-add').onclick = () => openAdmModal(null);
  app.bindKebabMenus(root, (key) => {
    const a = admins.find(x => x.id === key.replace('adm:', ''));
    return a ? [{ label: 'Edit Role & Permissions', icon: 'shield', onClick: () => openAdmModal(a) }] : [];
  });
}

// ============================================================================
// 11. ACTIVITY LOGS (Immutable Read-Only Audit Trail, Kebab menu)
// ============================================================================
let alSearch = '';
let alPage = 1;
export async function renderActivityLogs(root, { app }) {
  const { state } = app;
  const q = alSearch.trim().toLowerCase();
  const logs = state.cache.activityLogs.filter(l => !q || [l.action, l.adminEmail, l.targetType, l.targetId, l.summary].join(' ').toLowerCase().includes(q));
  const alPg = paginate(logs, alPage);
  alPage = alPg.page;
  const pagedLogs = alPg.rows;
  root.innerHTML = `
    <div class="view-header"><div class="view-header-meta"><h2>Admin Activity Logs</h2><p>Append-only audit trail. Logs cannot be edited or deleted from client applications.</p></div></div>
    <div class="panel">
      <div class="toolbar"><div class="search-field">${icon('search', 14)}<input id="al-search" type="search" placeholder="Search action, admin, target…" value="${esc(alSearch)}" /></div></div>
      <div class="table-wrap desktop-only-table"><table class="data-table">
        <thead><tr><th>Time</th><th>Admin</th><th>Action</th><th>Target</th><th>Summary</th><th class="text-right" style="width:56px"></th></tr></thead>
        <tbody>
          ${pagedLogs.length ? pagedLogs.map((l, i) => `<tr>
            <td class="text-xs">${esc(fmtDate(l.createdAtMs || l.timestamp, true))}</td>
            <td class="text-sm">${esc(l.adminName || l.adminEmail || l.adminId)}<div class="text-xs text-muted">${esc(l.adminRole || '')}</div></td>
            <td><span class="badge mono" style="font-size:10.5px">${esc(l.action)}</span></td>
            <td class="text-xs mono">${esc(l.targetType)}/${esc(String(l.targetId || '').slice(0, 14))}</td>
            <td class="text-sm">${esc(l.summary || '')}</td>
            <td class="text-right">${(l.previousValue || l.newValue) ? app.renderKebabTrigger(`al:${alPg.start + i}`) : '—'}</td>
          </tr>`).join('') : `<tr><td colspan="6"><div class="empty-state"><strong>No audit logs yet</strong></div></td></tr>`}
        </tbody>
      </table></div>
      <div class="mobile-card-list">
        ${pagedLogs.length ? pagedLogs.map((l, i) => `
          <div class="mobile-entity-card">
            <div class="mec-head">
              <div class="mec-title-wrap">
                <span class="badge mono" style="font-size:10.5px;width:fit-content">${esc(l.action)}</span>
                <span class="text-xs text-muted">${esc(l.adminName || l.adminEmail || l.adminId)}${l.adminRole ? ` (${esc(l.adminRole)})` : ''}</span>
              </div>
              ${(l.previousValue || l.newValue) ? `<div class="mec-head-right">${app.renderKebabTrigger(`al:${alPg.start + i}`)}</div>` : ''}
            </div>
            <div class="text-sm">${esc(l.summary || '')}</div>
            <div class="mec-meta-row text-xs text-muted">
              <span class="mono truncate">${esc(l.targetType)}/${esc(String(l.targetId || '').slice(0, 14))}</span>
              <span>${esc(fmtDate(l.createdAtMs || l.timestamp, true))}</span>
            </div>
          </div>`).join('') : `<div class="empty-state"><strong>No audit logs yet</strong></div>`}
      </div>
      ${renderPaginationBar('al', alPg, 'log entry(s)')}
    </div>`;
  bindLiveSearch(root, 'al-search', { onSearch: (v) => { alSearch = v; alPage = 1; return renderActivityLogs(root, { app }); } });
  bindPagination(root, 'al', () => alPage, (p) => { alPage = p; }, () => renderActivityLogs(root, { app }));
  app.bindKebabMenus(root, (key) => {
    const l = logs[Number(key.replace('al:', ''))];
    return l ? [{
      label: 'View Audit Diff', icon: 'eye',
      onClick: () => app.openModal({
        title: `Audit Diff — ${l.action}`, size: 'lg',
        body: `<div class="diff-box"><div><strong class="text-xs">PREVIOUS</strong><pre>${esc(JSON.stringify(l.previousValue, null, 2) || 'null')}</pre></div><div><strong class="text-xs">NEW</strong><pre>${esc(JSON.stringify(l.newValue, null, 2) || 'null')}</pre></div></div>`
      })
    }] : [];
  });
}
