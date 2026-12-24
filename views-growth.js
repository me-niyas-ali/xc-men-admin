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
  renderTemplate, whatsappLink, downloadCsv, debounce, safeUrl, computeDateRange
} from './utils.js';

// ============================================================================
// 1. COUPONS (`coupons/{UPPERCASE_CODE}` for exact-doc storefront validation)
// ============================================================================
export async function renderCoupons(root, { app }) {
  const { state, fmtMoney } = app;
  const list = state.cache.coupons;

  root.innerHTML = `
    <div class="view-header">
      <div class="view-header-meta"><h2>Coupons</h2><p>Stored under uppercase doc ID <code>coupons/{CODE}</code> so the storefront validates via exact-document reads (no public list).</p></div>
      <button class="btn btn-primary" id="cp-add">${icon('plus', 15)} Create Coupon</button>
    </div>
    <div class="panel">
      <div class="table-wrap">
        <table class="data-table">
          <thead><tr><th>Code</th><th>Discount</th><th>Min Order</th><th>Usage</th><th>Expiry</th><th>Status</th><th class="text-right" style="width:56px"></th></tr></thead>
          <tbody>
            ${list.length ? list.map(c => {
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
    </div>
  `;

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

export async function renderMarketing(root, { app }) {
  const { state } = app;
  if (!state.cache.marketing) {
    const snap = await getDoc(doc(db, COLLECTIONS.settings, 'marketing'));
    state.cache.marketing = snap.exists() ? snap.data() : {
      flashSales: [], discounts: [], bundles: [], bxgy: [],
      collections: { newArrivals: [], bestsellers: [], trending: [], sale: [], featured: [], limitedStock: [] },
      loyalty: { enabled: false, pointsPer100: 5, pointValue: 1, referralReward: 100, minRedeemPoints: 100, expiryDays: 180 }
    };
  }
  const m = state.cache.marketing;
  const saveMkt = (msg, btn = null) => app.withBtnLoading(btn, async () => {
    try {
      await setDoc(doc(db, COLLECTIONS.settings, 'marketing'), { ...m, updatedAt: serverTimestamp() });
      await app.log('MARKETING_UPDATED', 'settings', 'marketing', msg);
      app.toast(msg, 'success');
      renderMarketing(root, { app });
    } catch (err) { app.toast(friendlyFirebaseError(err), 'error'); }
  }, 'Saving…');

  root.innerHTML = `
    <div class="view-header">
      <div class="view-header-meta"><h2>Marketing &amp; Promotions</h2><p>Flash sales, bundles, Buy X Get Y, curated collections &amp; loyalty schema stored in <code>settings/marketing</code>.</p></div>
    </div>
    <div class="tabs">
      ${[['flash','Flash Sales'],['bundles','Bundles & BXGY'],['collections','Collections'],['loyalty','Referral & Loyalty']].map(([k, lbl]) =>
        `<button class="tab-btn ${mktTab === k ? 'active' : ''}" data-mtab="${k}">${lbl}</button>`).join('')}
    </div>
    <div class="panel"><div class="panel-body" id="mkt-body"></div></div>
  `;
  root.querySelectorAll('[data-mtab]').forEach(b => b.onclick = () => { mktTab = b.dataset.mtab; renderMarketing(root, { app }); });
  const body = root.querySelector('#mkt-body');

  if (mktTab === 'flash') {
    body.innerHTML = `
      <div class="form-grid-3">
        <div class="field"><label>Campaign Name</label><input id="fs-name" placeholder="Weekend Drop" /></div>
        <div class="field"><label>Discount (%)</label><input id="fs-disc" type="number" min="1" max="90" value="20" /></div>
        <div class="field"><label>End Date</label><input id="fs-end" type="date" /></div>
      </div>
      <div class="field"><label>Eligible Product Style Codes (comma separated, blank = all)</label><input id="fs-codes" placeholder="XC101, XC204" /></div>
      <button class="btn btn-primary btn-sm mb-4" id="fs-add">${icon('plus', 14)} Add Flash Sale</button>
      <div class="table-wrap"><table class="data-table compact"><thead><tr><th>Campaign</th><th>Discount</th><th>Ends</th><th>Styles</th><th>Status</th><th></th></tr></thead><tbody>
        ${(m.flashSales || []).map((f, i) => `<tr><td><strong>${esc(f.name)}</strong></td><td>${f.discount}%</td><td>${esc(f.endDate || '—')}</td><td class="mono text-xs">${esc((f.styleCodes || []).join(', ') || 'All')}</td><td><span class="badge ${f.active ? 'badge-success' : 'badge-danger'}">${f.active ? 'Active' : 'Paused'}</span></td><td class="text-right"><button class="btn btn-sm btn-ghost text-danger" data-fsdel="${i}">Remove</button></td></tr>`).join('') || `<tr><td colspan="6" class="text-muted text-center" style="padding:18px">No flash sales configured.</td></tr>`}
      </tbody></table></div>`;
    body.querySelector('#fs-add').onclick = (e) => {
      const name = body.querySelector('#fs-name').value.trim();
      if (!name) return app.toast('Campaign name required.', 'warning');
      m.flashSales = [...(m.flashSales || []), {
        name, discount: Number(body.querySelector('#fs-disc').value || 10),
        startDate: toInputDate(new Date()), endDate: body.querySelector('#fs-end').value,
        styleCodes: body.querySelector('#fs-codes').value.split(',').map(x => x.trim().toUpperCase()).filter(Boolean), active: true
      }];
      saveMkt(`Added flash sale: ${name}`, e.currentTarget);
    };
    body.querySelectorAll('[data-fsdel]').forEach(b => b.onclick = (e) => { m.flashSales.splice(Number(b.dataset.fsdel), 1); saveMkt('Removed flash sale', e.currentTarget); });
  } else if (mktTab === 'bundles') {
    body.innerHTML = `
      <div class="grid-2">
        <div>
          <h3 style="margin:0 0 10px;font-size:14px">Bundle Offer (Buy 2+ Save)</h3>
          <div class="form-grid">
            <div class="field"><label>Offer Title</label><input id="bn-title" placeholder="Buy 2 Tees, Save ₹200" /></div>
            <div class="field"><label>Min Qty</label><input id="bn-qty" type="number" min="2" value="2" /></div>
            <div class="field"><label>Discount Value</label><input id="bn-val" type="number" min="1" value="15" /></div>
            <div class="field"><label>Type</label><select id="bn-type"><option value="percentage">%</option><option value="flat">Flat ${esc(app.currency())}</option></select></div>
          </div>
          <button class="btn btn-primary btn-sm mb-3" id="bn-add">Add Bundle</button>
          ${(m.bundles || []).map((x, i) => `<div class="alert alert-neutral" style="display:flex;justify-content:space-between"><span><strong>${esc(x.title)}</strong> (Buy ${x.minQty}+ → ${x.discountValue}${x.discountType === 'percentage' ? '%' : app.currency()})</span><button class="link-btn text-danger" data-bndel="${i}">Remove</button></div>`).join('')}
        </div>
        <div>
          <h3 style="margin:0 0 10px;font-size:14px">Buy X Get Y</h3>
          <div class="form-grid">
            <div class="field col-span-2"><label>Title</label><input id="bx-title" placeholder="Buy 2 Get 1 Free Socks" /></div>
            <div class="field"><label>Buy X Qty</label><input id="bx-x" type="number" min="1" value="2" /></div>
            <div class="field"><label>Get Y Free</label><input id="bx-y" type="number" min="1" value="1" /></div>
          </div>
          <button class="btn btn-primary btn-sm mb-3" id="bx-add">Add BXGY Rule</button>
          ${(m.bxgy || []).map((x, i) => `<div class="alert alert-neutral" style="display:flex;justify-content:space-between"><span><strong>${esc(x.title)}</strong> (Buy ${x.buyQty} Get ${x.getQty})</span><button class="link-btn text-danger" data-bxdel="${i}">Remove</button></div>`).join('')}
        </div>
      </div>`;
    body.querySelector('#bn-add').onclick = (e) => {
      const title = body.querySelector('#bn-title').value.trim(); if (!title) return;
      m.bundles = [...(m.bundles || []), { title, minQty: Number(body.querySelector('#bn-qty').value), discountValue: Number(body.querySelector('#bn-val').value), discountType: body.querySelector('#bn-type').value, active: true }];
      saveMkt('Bundle offer saved', e.currentTarget);
    };
    body.querySelector('#bx-add').onclick = (e) => {
      const title = body.querySelector('#bx-title').value.trim(); if (!title) return;
      m.bxgy = [...(m.bxgy || []), { title, buyQty: Number(body.querySelector('#bx-x').value), getQty: Number(body.querySelector('#bx-y').value), active: true }];
      saveMkt('Buy X Get Y rule saved', e.currentTarget);
    };
    body.querySelectorAll('[data-bndel]').forEach(b => b.onclick = (e) => { m.bundles.splice(Number(b.dataset.bndel), 1); saveMkt('Bundle removed', e.currentTarget); });
    body.querySelectorAll('[data-bxdel]').forEach(b => b.onclick = (e) => { m.bxgy.splice(Number(b.dataset.bxdel), 1); saveMkt('BXGY removed', e.currentTarget); });
  } else if (mktTab === 'collections') {
    const colKeys = [['newArrivals','New Arrivals'],['bestsellers','Bestsellers'],['trending','Trending'],['sale','Sale'],['featured','Featured'],['limitedStock','Limited Stock']];
    body.innerHTML = colKeys.map(([k, lbl]) => `
      <div class="field"><label>${lbl} — Style Codes or Product IDs (comma separated)</label>
      <input data-col="${k}" value="${esc((m.collections?.[k] || []).join(', '))}" placeholder="XC101, XC102" /></div>`).join('')
      + `<button class="btn btn-primary" id="col-save">Save Collections</button>`;
    body.querySelector('#col-save').onclick = (e) => {
      m.collections = {};
      body.querySelectorAll('[data-col]').forEach(inp => { m.collections[inp.dataset.col] = inp.value.split(',').map(x => x.trim()).filter(Boolean); });
      saveMkt('Curated collections updated', e.currentTarget);
    };
  } else {
    const l = m.loyalty || {};
    body.innerHTML = `
      <div class="alert alert-warning"><strong>Security Notice:</strong> Loyalty point accrual, referral reward issuance, expiry, and redemption must be executed inside a trusted Cloud Function to prevent client-side abuse or double redemption.</div>
      <div class="form-grid">
        <div class="field"><label>Points Earned per 100 Spent</label><input id="ly-earn" type="number" value="${l.pointsPer100 ?? 5}" /></div>
        <div class="field"><label>Value per Point (${esc(app.currency())})</label><input id="ly-val" type="number" step="0.1" value="${l.pointValue ?? 1}" /></div>
        <div class="field"><label>Referral Reward (${esc(app.currency())})</label><input id="ly-ref" type="number" value="${l.referralReward ?? 100}" /></div>
        <div class="field"><label>Min Points to Redeem</label><input id="ly-min" type="number" value="${l.minRedeemPoints ?? 100}" /></div>
        <div class="field"><label>Point Expiry (Days)</label><input id="ly-exp" type="number" value="${l.expiryDays ?? 180}" /></div>
      </div>
      <label class="switch mb-3"><input type="checkbox" id="ly-en" ${l.enabled ? 'checked' : ''} /><span class="switch-track"></span><span>Enable Loyalty &amp; Referral Schema Config</span></label><br/>
      <button class="btn btn-primary" id="ly-save">Save Loyalty Config</button>`;
    body.querySelector('#ly-save').onclick = (e) => {
      m.loyalty = {
        enabled: body.querySelector('#ly-en').checked,
        pointsPer100: Number(body.querySelector('#ly-earn').value || 0),
        pointValue: Number(body.querySelector('#ly-val').value || 0),
        referralReward: Number(body.querySelector('#ly-ref').value || 0),
        minRedeemPoints: Number(body.querySelector('#ly-min').value || 0),
        expiryDays: Number(body.querySelector('#ly-exp').value || 180)
      };
      saveMkt('Loyalty & referral settings saved', e.currentTarget);
    };
  }
}

// ============================================================================
// 3. HOMEPAGE CMS EDITOR (`settings/homepage`)
// ============================================================================
export async function renderHomepage(root, { app }) {
  const { state } = app;
  if (!state.cache.homepage) {
    const snap = await getDoc(doc(db, COLLECTIONS.settings, 'homepage'));
    state.cache.homepage = snap.exists() ? snap.data() : {
      announcements: [{ text: 'Free shipping on orders above ₹1,499', active: true }],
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

  root.innerHTML = `
    <div class="view-header">
      <div class="view-header-meta"><h2>Homepage Editor</h2><p>Controls <code>settings/homepage</code> — storefront reflects changes immediately without redeployment.</p></div>
      <button class="btn btn-primary" id="hp-save">Save &amp; Publish Homepage</button>
    </div>

    <div class="panel mb-3">
      <div class="panel-header"><h3>Announcement Bar</h3><button class="btn btn-sm btn-secondary" id="hp-add-ann">${icon('plus', 13)} Message</button></div>
      <div class="panel-body">
        <div class="field" style="max-width:220px"><label>Rotation Duration (seconds)</label><input id="hp-ann-dur" type="number" min="2" value="${hp.announcementDurationSec ?? 4}" /></div>
        <div id="hp-ann-list" style="display:grid;gap:8px"></div>
      </div>
    </div>

    <div class="panel mb-3">
      <div class="panel-header"><h3>Hero Section</h3><label class="switch"><input type="checkbox" id="hp-hero-act" ${hp.hero?.active !== false ? 'checked' : ''} /><span class="switch-track"></span><span>Active</span></label></div>
      <div class="panel-body">
        <div class="form-grid">
          <div class="field"><label>Eyebrow</label><input id="hp-h-eye" value="${esc(hp.hero?.eyebrow || '')}" /></div>
          <div class="field"><label>Headline</label><input id="hp-h-head" value="${esc(hp.hero?.headline || '')}" /></div>
          <div class="field col-span-2"><label>Subheadline</label><input id="hp-h-sub" value="${esc(hp.hero?.subheadline || '')}" /></div>
          <div class="field col-span-2"><label>Hero Image URL</label><input id="hp-h-img" type="url" value="${esc(hp.hero?.imageUrl || '')}" /></div>
          <div class="field"><label>CTA Text</label><input id="hp-h-ctat" value="${esc(hp.hero?.ctaText || '')}" /></div>
          <div class="field"><label>CTA Destination</label><input id="hp-h-ctau" value="${esc(hp.hero?.ctaUrl || '')}" /></div>
        </div>
      </div>
    </div>

    <div class="panel mb-3">
      <div class="panel-header"><h3>Promotional Banners</h3><button class="btn btn-sm btn-secondary" id="hp-add-ban">${icon('plus', 13)} Add Banner</button></div>
      <div class="panel-body"><div id="hp-ban-list" style="display:grid;gap:12px"></div></div>
    </div>

    <div class="grid-2">
      <div class="panel">
        <div class="panel-header"><h3>Featured Categories</h3></div>
        <div class="panel-body" style="display:grid;gap:8px">
          ${state.cache.categories.map(c => `<label class="checkbox-label"><input type="checkbox" data-fcat="${esc(c.id)}" ${(hp.featuredCategoryIds || []).includes(c.id) ? 'checked' : ''} /><span>${esc(c.name)}</span></label>`).join('') || '<p class="text-muted text-sm">Add categories first.</p>'}
        </div>
      </div>
      <div class="panel">
        <div class="panel-header"><h3>Product Sections</h3></div>
        <div class="panel-body">
          ${[['trending','Trending'],['newArrivals','New Arrivals'],['bestsellers','Bestsellers']].map(([k, lbl]) => `
            <div style="display:grid;grid-template-columns:1fr 74px auto;gap:8px;align-items:end;margin-bottom:10px">
              <div class="field mb-0"><label>${lbl} Heading</label><input data-sec-h="${k}" value="${esc(hp.sections?.[k]?.heading || lbl)}" /></div>
              <div class="field mb-0"><label>Limit</label><input data-sec-l="${k}" type="number" min="2" max="24" value="${hp.sections?.[k]?.limit ?? 8}" /></div>
              <label class="checkbox-label" style="padding-bottom:9px"><input type="checkbox" data-sec-v="${k}" ${hp.sections?.[k]?.visible !== false ? 'checked' : ''} /><span>Show</span></label>
            </div>`).join('')}
        </div>
      </div>
    </div>
  `;

  const renderAnns = () => {
    const box = root.querySelector('#hp-ann-list');
    box.innerHTML = (hp.announcements || []).map((a, i) => `
      <div style="display:flex;gap:8px;align-items:center">
        <input data-ann="${i}" value="${esc(a.text || '')}" />
        <label class="checkbox-label"><input type="checkbox" data-ann-act="${i}" ${a.active !== false ? 'checked' : ''} /><span>On</span></label>
        <button class="icon-btn sm text-danger" data-ann-del="${i}">×</button>
      </div>`).join('');
    box.querySelectorAll('[data-ann]').forEach(el => el.oninput = () => { hp.announcements[Number(el.dataset.ann)].text = el.value; });
    box.querySelectorAll('[data-ann-act]').forEach(el => el.onchange = () => { hp.announcements[Number(el.dataset.annAct)].active = el.checked; });
    box.querySelectorAll('[data-ann-del]').forEach(el => el.onclick = () => { hp.announcements.splice(Number(el.dataset.annDel), 1); renderAnns(); });
  };
  renderAnns();
  root.querySelector('#hp-add-ann').onclick = () => { hp.announcements = [...(hp.announcements || []), { text: '', active: true }]; renderAnns(); };

  const renderBans = () => {
    const box = root.querySelector('#hp-ban-list');
    const banners = hp.banners || [];
    if (!banners.length) {
      box.innerHTML = `<p class="text-xs text-muted" style="margin:0">No promotional banners added yet.</p>`;
      return;
    }
    box.innerHTML = banners.map((b, i) => `
      <div style="border:1px solid var(--border);border-radius:8px;padding:12px;background:var(--bg-subtle)">
        <div class="form-grid-3">
          <div class="field mb-2"><label>Heading</label><input data-ban="${i}:heading" value="${esc(b.heading || '')}" placeholder="Mid-Season Edit" /></div>
          <div class="field mb-2"><label>CTA Text</label><input data-ban="${i}:ctaText" value="${esc(b.ctaText || '')}" placeholder="Shop Now" /></div>
          <div class="field mb-2"><label>Destination URL</label><input data-ban="${i}:ctaUrl" value="${esc(b.ctaUrl || '')}" placeholder="#category/shirts" /></div>
          <div class="field col-span-2 mb-2"><label>Image URL</label><input data-ban="${i}:imageUrl" type="url" value="${esc(b.imageUrl || '')}" placeholder="https://..." /></div>
          <div class="field mb-2"><label>Description</label><input data-ban="${i}:description" value="${esc(b.description || '')}" placeholder="Up to 30% off" /></div>
        </div>
        <div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:8px">
          <label class="checkbox-label"><input type="checkbox" data-ban-act="${i}" ${b.active !== false ? 'checked' : ''} /><span>Active (Order ${i + 1})</span></label>
          <div class="btn-row" style="gap:4px">
            <button type="button" class="icon-btn sm" data-ban-mv="${i}:-1" ${i === 0 ? 'disabled' : ''}>↑</button>
            <button type="button" class="icon-btn sm" data-ban-mv="${i}:1" ${i === banners.length - 1 ? 'disabled' : ''}>↓</button>
            <button type="button" class="icon-btn sm text-danger" data-ban-del="${i}">×</button>
          </div>
        </div>
      </div>`).join('');
    box.querySelectorAll('[data-ban]').forEach(el => el.oninput = () => {
      const [idx, k] = el.dataset.ban.split(':');
      hp.banners[Number(idx)][k] = el.value;
    });
    box.querySelectorAll('[data-ban-act]').forEach(el => el.onchange = () => { hp.banners[Number(el.dataset.banAct)].active = el.checked; });
    box.querySelectorAll('[data-ban-mv]').forEach(el => el.onclick = () => {
      const [idx, d] = el.dataset.banMv.split(':').map(Number);
      const sw = idx + d;
      if (sw < 0 || sw >= hp.banners.length) return;
      [hp.banners[idx], hp.banners[sw]] = [hp.banners[sw], hp.banners[idx]];
      renderBans();
    });
    box.querySelectorAll('[data-ban-del]').forEach(el => el.onclick = () => { hp.banners.splice(Number(el.dataset.banDel), 1); renderBans(); });
  };
  renderBans();
  root.querySelector('#hp-add-ban').onclick = () => {
    hp.banners = [...(hp.banners || []), { heading: '', description: '', imageUrl: '', ctaText: 'Explore', ctaUrl: '#catalog', active: true, sortOrder: (hp.banners?.length || 0) + 1 }];
    renderBans();
  };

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

  const hpDraftBtn = document.createElement('button');
  hpDraftBtn.type = 'button';
  hpDraftBtn.className = 'btn btn-secondary';
  hpDraftBtn.innerHTML = `${icon('save', 14)} Save Draft`;
  root.querySelector('#hp-save').before(hpDraftBtn);
  const hpDraftSlot = document.createElement('div');
  root.querySelector('.view-header').after(hpDraftSlot);
  const hpDraft = app.attachFormDraft(root, {
    key: 'settings:homepage',
    bannerHost: hpDraftSlot,
    saveBtn: hpDraftBtn,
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
    }
  });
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
            <div class="field"><label>Free Shipping Threshold</label><input id="st-free-sh" type="number" min="0" value="${s.freeShippingThreshold ?? 1499}" /></div>
            <div class="field"><label>Flat Shipping Fee</label><input id="st-flat-sh" type="number" min="0" value="${s.flatShippingFee ?? 99}" /></div>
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
    flatShippingFee: Number(root.querySelector('#st-flat-sh').value || 0),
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
      root.querySelector('#st-flat-sh').value = d.flatShippingFee ?? 99;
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
export async function renderShippingZones(root, { app }) {
  const { state, fmtMoney } = app;
  const zones = state.cache.shippingZones;

  root.innerHTML = `
    <div class="view-header">
      <div class="view-header-meta"><h2>Shipping Zones &amp; PIN Restrictions</h2><p>Configure zone fees, free shipping thresholds, supported &amp; blocked PIN codes.</p></div>
      <button class="btn btn-primary" id="sz-add">${icon('plus', 15)} Add Shipping Zone</button>
    </div>

    <div class="panel mb-3">
      <div class="panel-body" style="display:flex;gap:10px;align-items:center;flex-wrap:wrap">
        <strong class="text-sm">Test PIN Serviceability:</strong>
        <input id="pin-test" type="text" maxlength="10" placeholder="Enter PIN code (e.g. 682001)" style="max-width:220px;height:34px" />
        <button class="btn btn-sm btn-secondary" id="pin-check-btn">Check</button>
        <span id="pin-result" class="text-sm"></span>
      </div>
    </div>

    <div class="panel">
      <div class="table-wrap">
        <table class="data-table">
          <thead><tr><th>Zone Name</th><th>Supported PINs</th><th>Blocked PINs</th><th class="num">Fee</th><th class="num">Free Above</th><th>ETA</th><th>Status</th><th class="text-right" style="width:56px"></th></tr></thead>
          <tbody>
            ${zones.length ? zones.map(z => `<tr>
              <td><strong>${esc(z.name)}</strong></td>
              <td class="mono text-xs truncate" style="max-width:160px">${esc((z.supportedPins || []).join(', ') || 'All')}</td>
              <td class="mono text-xs text-danger truncate" style="max-width:130px">${esc((z.blockedPins || []).join(', ') || 'None')}</td>
              <td class="num">${esc(fmtMoney(z.shippingFee || 0))}</td>
              <td class="num">${esc(fmtMoney(z.freeThreshold || 0))}</td>
              <td class="text-sm">${esc(z.eta || '3–7 days')}</td>
              <td><span class="badge ${z.active !== false ? 'badge-success' : 'badge-danger'}">${z.active !== false ? 'Active' : 'Inactive'}</span></td>
              <td class="text-right">${app.renderKebabTrigger(`zn:${z.id}`)}</td>
            </tr>`).join('') : `<tr><td colspan="8"><div class="empty-state"><strong>No shipping zones defined</strong></div></td></tr>`}
          </tbody>
        </table>
      </div>
    </div>
  `;

  root.querySelector('#pin-check-btn').onclick = () => {
    const pin = root.querySelector('#pin-test').value.trim();
    const out = root.querySelector('#pin-result');
    if (!pin) return;
    const active = zones.filter(z => z.active !== false);
    const blocked = active.find(z => (z.blockedPins || []).includes(pin));
    if (blocked) { out.innerHTML = `<span class="badge badge-danger">Blocked by ${esc(blocked.name)}</span>`; return; }
    const hit = active.find(z => (z.supportedPins || []).includes(pin)) || active.find(z => !(z.supportedPins || []).length);
    out.innerHTML = hit
      ? `<span class="badge badge-success">Serviceable via ${esc(hit.name)} (${esc(fmtMoney(hit.shippingFee))}, ETA: ${esc(hit.eta || '3–7 days')})</span>`
      : `<span class="badge badge-danger">Not serviceable</span>`;
  };

  const openZoneModal = (z = null) => {
    const draftKey = z ? `zone:${z.id}` : 'zone:new';
    let draftCtl = null;
    app.openModal({
      title: z ? `Edit Zone — ${z.name}` : 'Add Shipping Zone',
      body: `
        <div id="zn-draft-slot"></div>
        <div style="display:flex;justify-content:flex-end;margin-bottom:6px"><span class="draft-status-pill hidden" data-draft-indicator></span></div>
        <div class="form-grid">
          <div class="field col-span-2"><label>Zone Name *</label><input id="zn-name" value="${esc(z?.name || '')}" placeholder="South India Express" /></div>
          <div class="field"><label>Shipping Fee</label><input id="zn-fee" type="number" min="0" value="${z?.shippingFee ?? 99}" /></div>
          <div class="field"><label>Free Shipping Threshold</label><input id="zn-free" type="number" min="0" value="${z?.freeThreshold ?? 1499}" /></div>
          <div class="field col-span-2"><label>Estimated Delivery Info</label><input id="zn-eta" value="${esc(z?.eta || '3–7 business days')}" /></div>
          <div class="field col-span-2"><label>Supported PIN Codes (comma separated, blank = all)</label><textarea id="zn-sup" rows="2">${esc((z?.supportedPins || []).join(', '))}</textarea></div>
          <div class="field col-span-2"><label>Blocked PIN Codes (comma separated)</label><textarea id="zn-blk" rows="2">${esc((z?.blockedPins || []).join(', '))}</textarea></div>
        </div>
        <label class="switch"><input type="checkbox" id="zn-act" ${z?.active !== false ? 'checked' : ''} /><span class="switch-track"></span><span>Active</span></label>
      `,
      footer: `<button type="button" class="btn btn-secondary" id="zn-draft" style="margin-right:auto">${icon('save', 14)} Save Draft</button><button class="btn btn-secondary" id="zn-no">Cancel</button><button class="btn btn-primary" id="zn-yes">Save Zone</button>`,
      onMount: (mb, mf) => {
        draftCtl = app.attachFormDraft(mb, {
          key: draftKey, bannerHost: mb.querySelector('#zn-draft-slot'), saveBtn: mf.querySelector('#zn-draft'),
          getData: () => ({ name: mb.querySelector('#zn-name').value, fee: mb.querySelector('#zn-fee').value, free: mb.querySelector('#zn-free').value, eta: mb.querySelector('#zn-eta').value, sup: mb.querySelector('#zn-sup').value, blk: mb.querySelector('#zn-blk').value, act: mb.querySelector('#zn-act').checked }),
          applyData: (d) => { mb.querySelector('#zn-name').value = d.name || ''; mb.querySelector('#zn-fee').value = d.fee ?? 99; mb.querySelector('#zn-free').value = d.free ?? 1499; mb.querySelector('#zn-eta').value = d.eta || ''; mb.querySelector('#zn-sup').value = d.sup || ''; mb.querySelector('#zn-blk').value = d.blk || ''; mb.querySelector('#zn-act').checked = d.act !== false; }
        });
        mf.querySelector('#zn-no').onclick = app.closeModal;
        mf.querySelector('#zn-yes').onclick = (e) => app.withBtnLoading(e.currentTarget, async () => {
          const name = mb.querySelector('#zn-name').value.trim(); if (!name) return app.toast('Zone name required.', 'warning');
          const payload = {
            name, shippingFee: Number(mb.querySelector('#zn-fee').value || 0),
            freeThreshold: Number(mb.querySelector('#zn-free').value || 0),
            eta: mb.querySelector('#zn-eta').value.trim(),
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
export async function renderReviews(root, { app }) {
  const { state } = app;
  const rows = state.cache.reviews.filter(r => String(r.status || 'pending').toLowerCase() === revTab);
  root.innerHTML = `
    <div class="view-header"><div class="view-header-meta"><h2>Reviews Moderation</h2><p>Only <strong>approved</strong> reviews are displayed publicly on the storefront.</p></div></div>
    <div class="tabs">
      ${['pending','approved','rejected'].map(st => `<button class="tab-btn ${revTab === st ? 'active' : ''}" data-rt="${st}">${st[0].toUpperCase() + st.slice(1)} <span class="tab-count">${state.cache.reviews.filter(r => String(r.status || 'pending').toLowerCase() === st).length}</span></button>`).join('')}
    </div>
    <div class="panel"><div class="table-wrap"><table class="data-table">
      <thead><tr><th>Product</th><th>Customer</th><th>Rating</th><th>Review</th><th class="text-right" style="width:56px"></th></tr></thead>
      <tbody>
        ${rows.length ? rows.map(r => `<tr>
          <td class="fw-600">${esc(r.productTitle || r.productId || '—')}</td>
          <td>${esc(r.customerName || 'Customer')}</td>
          <td class="text-accent fw-700">${'★'.repeat(Math.min(5, Math.max(1, Number(r.rating || 5))))}</td>
          <td class="text-sm" style="max-width:340px">${esc(r.comment || r.text || '')}</td>
          <td class="text-right">${app.renderKebabTrigger(`rv:${r.id}`)}</td>
        </tr>`).join('') : `<tr><td colspan="5"><div class="empty-state"><strong>No ${revTab} reviews</strong></div></td></tr>`}
      </tbody>
    </table></div></div>`;
  root.querySelectorAll('[data-rt]').forEach(b => b.onclick = () => { revTab = b.dataset.rt; renderReviews(root, { app }); });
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
// 7. CUSTOMER NOTIFICATIONS (Draft + Loader)
// ============================================================================
export async function renderNotifications(root, { app }) {
  const { state } = app;
  const list = state.cache.notifications;
  root.innerHTML = `
    <div class="view-header">
      <div class="view-header-meta"><h2>Notifications &amp; Subscriptions</h2><p>In-app queue and alert records for orders, shipments, back-in-stock, price-drops &amp; returns.</p></div>
      <button class="btn btn-primary" id="nf-add">${icon('plus', 15)} Queue Notification</button>
    </div>
    <div class="alert alert-info text-xs"><strong>Delivery Transparency:</strong> Creating a record queues an in-app notification in Firestore. External Email, SMS, or WhatsApp dispatch requires a connected backend provider (Cloud Functions + Twilio/Resend/WhatsApp Business API). No delivery is claimed as sent without provider confirmation.</div>
    <div class="panel"><div class="table-wrap"><table class="data-table">
      <thead><tr><th>Type</th><th>Recipient</th><th>Message</th><th>Delivery Status</th><th>Date</th></tr></thead>
      <tbody>
        ${list.length ? list.map(n => `<tr>
          <td><span class="badge">${esc(n.type || 'order')}</span></td>
          <td class="text-sm">${esc(n.recipient || n.userId || 'All')}</td>
          <td class="text-sm">${esc(n.message || n.title || '')}</td>
          <td><span class="badge badge-warning">${esc(n.deliveryStatus || 'Queued (In-App)')}</span></td>
          <td class="text-xs text-muted">${esc(fmtDate(n.createdAt || n.createdAtMs, true))}</td>
        </tr>`).join('') : `<tr><td colspan="5"><div class="empty-state"><strong>No notification records yet</strong></div></td></tr>`}
      </tbody>
    </table></div></div>`;
  root.querySelector('#nf-add').onclick = () => {
    let draftCtl = null;
    app.openModal({
      title: 'Queue Customer Notification',
      body: `
        <div id="nf-draft-slot"></div>
        <div style="display:flex;justify-content:flex-end;margin-bottom:6px"><span class="draft-status-pill hidden" data-draft-indicator></span></div>
        <div class="field"><label>Type</label><select id="nf-t"><option>order_update</option><option>shipment_update</option><option>back_in_stock</option><option>price_drop</option><option>return_update</option><option>refund_update</option></select></div>
        <div class="field"><label>Customer UID / Email</label><input id="nf-r" placeholder="user@example.com or UID" /></div>
        <div class="field"><label>Message</label><textarea id="nf-m" rows="3"></textarea></div>
      `,
      footer: `<button type="button" class="btn btn-secondary" id="nf-draft" style="margin-right:auto">${icon('save', 14)} Save Draft</button><button class="btn btn-secondary" id="nf-no">Cancel</button><button class="btn btn-primary" id="nf-yes">Queue Record</button>`,
      onMount: (mb, mf) => {
        draftCtl = app.attachFormDraft(mb, {
          key: 'notification:new', bannerHost: mb.querySelector('#nf-draft-slot'), saveBtn: mf.querySelector('#nf-draft'),
          getData: () => ({ t: mb.querySelector('#nf-t').value, r: mb.querySelector('#nf-r').value, m: mb.querySelector('#nf-m').value }),
          applyData: (d) => { if (d.t) mb.querySelector('#nf-t').value = d.t; mb.querySelector('#nf-r').value = d.r || ''; mb.querySelector('#nf-m').value = d.m || ''; }
        });
        mf.querySelector('#nf-no').onclick = app.closeModal;
        mf.querySelector('#nf-yes').onclick = (e) => app.withBtnLoading(e.currentTarget, async () => {
          const message = mb.querySelector('#nf-m').value.trim(); if (!message) return app.toast('Message is required.', 'warning');
          await addDoc(collection(db, COLLECTIONS.notifications), {
            type: mb.querySelector('#nf-t').value, recipient: mb.querySelector('#nf-r').value.trim(),
            userId: mb.querySelector('#nf-r').value.trim(), message, deliveryStatus: 'Queued (In-App)',
            read: false, createdAt: serverTimestamp(), createdAtMs: Date.now()
          });
          draftCtl?.clear();
          await app.refresh(['notifications']); app.closeModal(); app.toast('Notification queued.', 'success'); renderNotifications(root, { app });
        }, 'Queueing…');
      },
      onClose: () => draftCtl?.destroy()
    });
  };
}

// ============================================================================
// 8. CUSTOMER SUPPORT & ENQUIRIES (Kebab + Draft + Loader)
// ============================================================================
const TICKET_STATUSES = ['Open', 'In Progress', 'Waiting for Customer', 'Resolved', 'Closed'];
export async function renderSupport(root, { app }) {
  const { state } = app;
  const list = state.cache.supportTickets;
  root.innerHTML = `
    <div class="view-header">
      <div class="view-header-meta"><h2>Support Tickets &amp; Enquiries</h2><p>Manage customer enquiries with dynamic WhatsApp &amp; email quick actions.</p></div>
      <button class="btn btn-primary" id="tk-add">${icon('plus', 15)} Log Enquiry</button>
    </div>
    <div class="panel"><div class="table-wrap"><table class="data-table">
      <thead><tr><th>Ticket</th><th>Customer</th><th>Category / Order</th><th>Message</th><th>Status</th><th class="text-right" style="width:56px"></th></tr></thead>
      <tbody>
        ${list.length ? list.map(t => `<tr>
          <td class="mono text-xs">${esc(t.id.slice(0, 8))}</td>
          <td><strong>${esc(t.customerName || 'Customer')}</strong><div class="text-xs text-muted">${esc(t.customerPhone || t.customerEmail || '')}</div></td>
          <td class="text-sm">${esc(t.category || 'General')}${t.orderRef ? `<div class="mono text-xs">#${esc(t.orderRef)}</div>` : ''}</td>
          <td class="text-sm truncate" style="max-width:260px">${esc(t.message || '')}</td>
          <td><span class="badge ${badgeClassForStatus(t.status)}">${esc(t.status || 'Open')}</span></td>
          <td class="text-right">${app.renderKebabTrigger(`tk:${t.id}`)}</td>
        </tr>`).join('') : `<tr><td colspan="6"><div class="empty-state"><strong>No support tickets open</strong></div></td></tr>`}
      </tbody>
    </table></div></div>`;
  root.querySelector('#tk-add').onclick = () => {
    let draftCtl = null;
    app.openModal({
      title: 'Log Customer Enquiry',
      body: `
        <div id="tkn-draft-slot"></div>
        <div style="display:flex;justify-content:flex-end;margin-bottom:6px"><span class="draft-status-pill hidden" data-draft-indicator></span></div>
        <div class="form-grid">
          <div class="field"><label>Customer Name</label><input id="tkn-name" /></div>
          <div class="field"><label>Phone / WhatsApp</label><input id="tkn-phone" /></div>
          <div class="field"><label>Email</label><input id="tkn-email" type="email" /></div>
          <div class="field"><label>Order Ref (Optional)</label><input id="tkn-ord" /></div>
        </div>
        <div class="field"><label>Category</label><select id="tkn-cat"><option>Order Status</option><option>Sizing & Fit</option><option>Returns & Exchange</option><option>Payment / UPI</option><option>Other</option></select></div>
        <div class="field"><label>Message</label><textarea id="tkn-msg" rows="3"></textarea></div>`,
      footer: `<button type="button" class="btn btn-secondary" id="tkn-draft" style="margin-right:auto">${icon('save', 14)} Save Draft</button><button class="btn btn-secondary" id="tkn-no">Cancel</button><button class="btn btn-primary" id="tkn-yes">Create Ticket</button>`,
      onMount: (mb, mf) => {
        draftCtl = app.attachFormDraft(mb, {
          key: 'ticket:new', bannerHost: mb.querySelector('#tkn-draft-slot'), saveBtn: mf.querySelector('#tkn-draft'),
          getData: () => ({ name: mb.querySelector('#tkn-name').value, phone: mb.querySelector('#tkn-phone').value, email: mb.querySelector('#tkn-email').value, ord: mb.querySelector('#tkn-ord').value, cat: mb.querySelector('#tkn-cat').value, msg: mb.querySelector('#tkn-msg').value }),
          applyData: (d) => { mb.querySelector('#tkn-name').value = d.name || ''; mb.querySelector('#tkn-phone').value = d.phone || ''; mb.querySelector('#tkn-email').value = d.email || ''; mb.querySelector('#tkn-ord').value = d.ord || ''; if (d.cat) mb.querySelector('#tkn-cat').value = d.cat; mb.querySelector('#tkn-msg').value = d.msg || ''; }
        });
        mf.querySelector('#tkn-no').onclick = app.closeModal;
        mf.querySelector('#tkn-yes').onclick = (e) => app.withBtnLoading(e.currentTarget, async () => {
          await addDoc(collection(db, COLLECTIONS.supportTickets), {
            customerName: mb.querySelector('#tkn-name').value.trim(), customerPhone: mb.querySelector('#tkn-phone').value.trim(),
            customerEmail: mb.querySelector('#tkn-email').value.trim(), orderRef: mb.querySelector('#tkn-ord').value.trim(),
            category: mb.querySelector('#tkn-cat').value, message: mb.querySelector('#tkn-msg').value.trim(),
            status: 'Open', assignedTo: state.admin.email, createdAt: serverTimestamp(), createdAtMs: Date.now()
          });
          draftCtl?.clear();
          await app.refresh(['supportTickets']); app.closeModal(); app.toast('Ticket logged.', 'success'); renderSupport(root, { app });
        }, 'Creating…');
      },
      onClose: () => draftCtl?.destroy()
    });
  };

  const openTicketModal = (t) => {
    const wa = app.buildWhatsAppUrl(t.customerPhone, 'supportReply', { customerName: t.customerName || 'Customer', ticketId: t.id.slice(0, 6) });
    let draftCtl = null;
    app.openModal({
      title: `Ticket #${t.id.slice(0, 8)} — ${t.customerName || 'Customer'}`,
      body: `
        <div id="tkm-draft-slot"></div>
        <div style="display:flex;justify-content:flex-end;margin-bottom:6px"><span class="draft-status-pill hidden" data-draft-indicator></span></div>
        <div class="alert alert-neutral">${esc(t.message || '')}</div>
        <div class="btn-row mb-3">
          ${wa ? `<a class="btn btn-sm btn-secondary" href="${esc(wa)}" target="_blank" rel="noopener">WhatsApp Customer</a>` : ''}
          ${t.customerEmail ? `<a class="btn btn-sm btn-secondary" href="mailto:${esc(t.customerEmail)}?subject=${encodeURIComponent(app.storeName() + ' Support #' + t.id.slice(0,6))}">Email Customer</a>` : ''}
        </div>
        <div class="field"><label>Status</label><select id="tkm-st">${TICKET_STATUSES.map(s => `<option ${t.status === s ? 'selected' : ''}>${s}</option>`).join('')}</select></div>
        <div class="field"><label>Internal Notes / Resolution</label><textarea id="tkm-notes" rows="3">${esc(t.notes || '')}</textarea></div>`,
      footer: `<button type="button" class="btn btn-secondary" id="tkm-draft" style="margin-right:auto">${icon('save', 14)} Save Draft</button><button class="btn btn-secondary" id="tkm-no">Cancel</button><button class="btn btn-primary" id="tkm-yes">Update Ticket</button>`,
      onMount: (mb, mf) => {
        draftCtl = app.attachFormDraft(mb, {
          key: `ticket:${t.id}`, bannerHost: mb.querySelector('#tkm-draft-slot'), saveBtn: mf.querySelector('#tkm-draft'),
          getData: () => ({ st: mb.querySelector('#tkm-st').value, notes: mb.querySelector('#tkm-notes').value }),
          applyData: (d) => { if (d.st) mb.querySelector('#tkm-st').value = d.st; mb.querySelector('#tkm-notes').value = d.notes || ''; }
        });
        mf.querySelector('#tkm-no').onclick = app.closeModal;
        mf.querySelector('#tkm-yes').onclick = (e) => app.withBtnLoading(e.currentTarget, async () => {
          await updateDoc(doc(db, COLLECTIONS.supportTickets, t.id), {
            status: mb.querySelector('#tkm-st').value, notes: mb.querySelector('#tkm-notes').value.trim(), updatedAt: serverTimestamp()
          });
          draftCtl?.clear();
          await app.refresh(['supportTickets']); app.closeModal(); app.toast('Ticket updated.', 'success'); renderSupport(root, { app });
        }, 'Updating…');
      },
      onClose: () => draftCtl?.destroy()
    });
  };

  app.bindKebabMenus(root, (key) => {
    const t = list.find(x => x.id === key.replace('tk:', ''));
    if (!t) return [];
    const wa = app.buildWhatsAppUrl(t.customerPhone, 'supportReply', { customerName: t.customerName || 'Customer', ticketId: t.id.slice(0, 6) });
    return [
      { label: 'Manage Ticket', icon: 'edit', onClick: () => openTicketModal(t) },
      ...(wa ? [{ label: 'WhatsApp Customer', icon: 'message', href: wa }] : []),
      ...(t.customerEmail ? [{ label: 'Email Customer', icon: 'file', href: `mailto:${t.customerEmail}` }] : [])
    ];
  });
}

// ============================================================================
// 9. POLICIES & CONTENT EDITOR (`settings/policies` — Draft + Loader)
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
  const cur = pol[activePolicy] || { content: '', updatedAt: null };

  root.innerHTML = `
    <div class="view-header">
      <div class="view-header-meta"><h2>Policies &amp; Content</h2><p>Dynamic variables supported: <code>{{storeName}}</code>, <code>{{supportEmail}}</code>, <code>{{supportPhone}}</code>, <code>{{currency}}</code>.</p></div>
      <div class="btn-row">
        <span class="draft-status-pill hidden" data-draft-indicator></span>
        <button type="button" class="btn btn-secondary" id="pol-draft">${icon('save', 14)} Save Draft</button>
        <button class="btn btn-secondary" id="pol-preview">Preview Live</button>
        <button class="btn btn-primary" id="pol-save">Save Policy</button>
      </div>
    </div>
    <div id="pol-draft-slot"></div>
    <div class="tabs">
      ${POLICY_KEYS.map(([k, lbl]) => `<button class="tab-btn ${activePolicy === k ? 'active' : ''}" data-pk="${k}">${lbl}</button>`).join('')}
    </div>
    <div class="panel"><div class="panel-body">
      <div class="text-xs text-muted mb-2">Last updated: ${esc(fmtDate(cur.updatedAt, true))}</div>
      <textarea id="pol-text" rows="14" placeholder="Write policy content using {{storeName}} so renaming the store updates policies automatically…">${esc(cur.content || '')}</textarea>
    </div></div>`;

  const polDraft = app.attachFormDraft(root, {
    key: `settings:policies:${activePolicy}`, bannerHost: root.querySelector('#pol-draft-slot'), saveBtn: root.querySelector('#pol-draft'),
    getData: () => ({ content: root.querySelector('#pol-text').value }),
    applyData: (d) => { root.querySelector('#pol-text').value = d.content || ''; }
  });

  root.querySelectorAll('[data-pk]').forEach(b => b.onclick = () => { activePolicy = b.dataset.pk; renderPolicies(root, { app }); });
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
  }, 'Saving…');
}

// ============================================================================
// 10. REPORTS & ANALYTICS
// ============================================================================
let repTab = 'sales';
export async function renderReports(root, { app }) {
  const { state, fmtMoney, getCostPrice } = app;
  const orders = state.cache.orders;
  const valid = orders.filter(o => o.status !== 'Cancelled');
  const sum = (arr, fn) => arr.reduce((s, x) => s + Number(fn(x) || 0), 0);

  const tabs = [['sales','Sales'],['products','Products'],['inventory','Inventory'],['customers','Customers'],['payments','Payments'],['coupons','Coupons']];
  root.innerHTML = `
    <div class="view-header">
      <div class="view-header-meta"><h2>Reports &amp; Analytics</h2><p>Calculated directly from live Firestore collections with explicit metric definitions.</p></div>
      <button class="btn btn-secondary" id="rep-csv">${icon('download', 15)} Export Active Report CSV</button>
    </div>
    <div class="tabs">${tabs.map(([k, l]) => `<button class="tab-btn ${repTab === k ? 'active' : ''}" data-rtab="${k}">${l}</button>`).join('')}</div>
    <div id="rep-body"></div>`;
  root.querySelectorAll('[data-rtab]').forEach(b => b.onclick = () => { repTab = b.dataset.rtab; renderReports(root, { app }); });

  const body = root.querySelector('#rep-body');
  let exportData = { name: 'report', headers: [], rows: [] };

  if (repTab === 'sales') {
    const rev = sum(valid, o => o.total);
    const disc = sum(valid, o => o.discount);
    const ship = sum(valid, o => o.shippingFee);
    const ref = sum(orders, o => o.refundedAmount);
    const net = Math.max(0, rev - ref);
    const aov = valid.length ? rev / valid.length : 0;
    body.innerHTML = `
      <div class="kpi-grid mb-3">
        <div class="kpi-card"><span class="kpi-label">Gross Order Revenue</span><span class="kpi-value">${esc(fmtMoney(rev))}</span></div>
        <div class="kpi-card"><span class="kpi-label">Net Sales</span><span class="kpi-value">${esc(fmtMoney(net))}</span></div>
        <div class="kpi-card"><span class="kpi-label">Total Discounts</span><span class="kpi-value">${esc(fmtMoney(disc))}</span></div>
        <div class="kpi-card"><span class="kpi-label">Refunds Recorded</span><span class="kpi-value">${esc(fmtMoney(ref))}</span></div>
        <div class="kpi-card"><span class="kpi-label">Shipping Revenue</span><span class="kpi-value">${esc(fmtMoney(ship))}</span></div>
        <div class="kpi-card"><span class="kpi-label">Avg Order Value</span><span class="kpi-value">${esc(fmtMoney(aov))}</span></div>
      </div>
      <div class="alert alert-neutral text-xs"><strong>Formulas:</strong> Gross Revenue = Σ(order.total where status ≠ Cancelled) · Net Sales = Gross Revenue − Σ(refundedAmount) · AOV = Gross Revenue ÷ Valid Order Count.</div>`;
    exportData = { name: 'xcmen-sales-report', headers: ['orderId', 'date', 'status', 'subtotal', 'discount', 'shippingFee', 'total', 'refundedAmount'], rows: orders.map(o => ({ orderId: o.orderNumber || o.id, date: fmtDate(o.createdAt || o.createdAtMs), status: o.status, subtotal: o.subtotal || 0, discount: o.discount || 0, shippingFee: o.shippingFee || 0, total: o.total || 0, refundedAmount: o.refundedAmount || 0 })) };
  } else if (repTab === 'products') {
    const perf = {};
    state.cache.products.forEach(p => { perf[p.id] = { title: p.title, style: p.styleCode, colour: p.colour, units: 0, revenue: 0 }; });
    valid.forEach(o => (o.items || []).forEach(it => {
      const q = Math.max(0, Number(it.quantity || 0) - Number(it.cancelledQty || 0));
      if (!perf[it.productId]) perf[it.productId] = { title: it.title || 'Item', style: '', colour: it.colour || '', units: 0, revenue: 0 };
      perf[it.productId].units += q;
      perf[it.productId].revenue += q * Number(it.unitPrice ?? it.price ?? 0);
    }));
    const list = Object.values(perf).sort((a, b) => b.revenue - a.revenue);
    body.innerHTML = `<div class="panel"><div class="table-wrap"><table class="data-table"><thead><tr><th>Product</th><th>Style / Colour</th><th class="num">Units Sold</th><th class="num">Revenue</th></tr></thead><tbody>${list.map(x => `<tr><td>${esc(x.title)}</td><td>${esc(x.style)} · ${esc(x.colour)}</td><td class="num">${x.units}</td><td class="num fw-600">${esc(fmtMoney(x.revenue))}</td></tr>`).join('')}</tbody></table></div></div>`;
    exportData = { name: 'xcmen-product-performance', headers: ['title', 'style', 'colour', 'units', 'revenue'], rows: list };
  } else if (repTab === 'inventory') {
    const list = state.cache.products.map(p => {
      const units = Number(p.totalStock ?? Object.values(p.sizeStock || {}).reduce((s, n) => s + Number(n || 0), 0));
      const cost = getCostPrice(p.id);
      return { title: p.title, styleCode: p.styleCode, colour: p.colour, units, cost, valuation: units * cost };
    });
    body.innerHTML = `<div class="panel"><div class="table-wrap"><table class="data-table"><thead><tr><th>Product</th><th>Colour</th><th class="num">Units</th><th class="num">Unit Cost</th><th class="num">Valuation</th></tr></thead><tbody>${list.map(x => `<tr><td>${esc(x.title)}</td><td>${esc(x.colour)}</td><td class="num">${x.units}</td><td class="num">${esc(fmtMoney(x.cost))}</td><td class="num fw-600">${esc(fmtMoney(x.valuation))}</td></tr>`).join('')}</tbody></table></div></div>`;
    exportData = { name: 'xcmen-inventory-report', headers: ['title', 'styleCode', 'colour', 'units', 'cost', 'valuation'], rows: list };
  } else if (repTab === 'customers') {
    const counts = {};
    orders.forEach(o => { const k = o.userId || o.customerEmail || o.customerPhone; if (k) counts[k] = (counts[k] || 0) + 1; });
    const returning = Object.values(counts).filter(n => n > 1).length;
    body.innerHTML = `<div class="kpi-grid"><div class="kpi-card"><span class="kpi-label">Registered Customers</span><span class="kpi-value">${state.cache.users.length}</span></div><div class="kpi-card"><span class="kpi-label">Ordering Customers</span><span class="kpi-value">${Object.keys(counts).length}</span></div><div class="kpi-card"><span class="kpi-label">Returning (2+ Orders)</span><span class="kpi-value">${returning}</span></div></div>`;
    exportData = { name: 'xcmen-customer-report', headers: ['id', 'name', 'email', 'phone'], rows: state.cache.users };
  } else if (repTab === 'payments') {
    const cod = sum(valid.filter(o => o.paymentMethod === 'COD'), o => o.total);
    const codCollected = sum(valid.filter(o => o.paymentMethod === 'COD' && o.paymentVerified), o => o.total);
    const upi = sum(valid.filter(o => o.paymentMethod === 'UPI'), o => o.total);
    const ver = sum(valid.filter(o => o.paymentMethod === 'UPI' && o.paymentVerified), o => o.total);
    body.innerHTML = `<div class="kpi-grid"><div class="kpi-card"><span class="kpi-label">COD Total</span><span class="kpi-value">${esc(fmtMoney(cod))}</span></div><div class="kpi-card"><span class="kpi-label">COD Collected (Paid)</span><span class="kpi-value">${esc(fmtMoney(codCollected))}</span></div><div class="kpi-card"><span class="kpi-label">UPI Total</span><span class="kpi-value">${esc(fmtMoney(upi))}</span></div><div class="kpi-card"><span class="kpi-label">UPI Verified</span><span class="kpi-value">${esc(fmtMoney(ver))}</span></div><div class="kpi-card"><span class="kpi-label">Refunds</span><span class="kpi-value">${esc(fmtMoney(sum(orders, o => o.refundedAmount)))}</span></div></div>`;
    exportData = { name: 'xcmen-payment-report', headers: ['orderId', 'paymentMethod', 'paymentStatus', 'paymentVerified', 'total', 'refundedAmount'], rows: orders.map(o => ({ orderId: o.orderNumber || o.id, paymentMethod: o.paymentMethod, paymentStatus: o.paymentStatus, paymentVerified: !!o.paymentVerified, total: o.total || 0, refundedAmount: o.refundedAmount || 0 })) };
  } else {
    const cpMap = {};
    valid.filter(o => o.couponCode).forEach(o => {
      const k = o.couponCode.toUpperCase();
      if (!cpMap[k]) cpMap[k] = { code: k, uses: 0, discountTotal: 0 };
      cpMap[k].uses++; cpMap[k].discountTotal += Number(o.discount || 0);
    });
    const list = Object.values(cpMap);
    body.innerHTML = `<div class="panel"><div class="table-wrap"><table class="data-table"><thead><tr><th>Coupon Code</th><th class="num">Uses</th><th class="num">Total Discount</th></tr></thead><tbody>${list.length ? list.map(x => `<tr><td class="mono fw-700">${esc(x.code)}</td><td class="num">${x.uses}</td><td class="num">${esc(fmtMoney(x.discountTotal))}</td></tr>`).join('') : `<tr><td colspan="3" class="text-center text-muted" style="padding:20px">No coupon redemptions yet.</td></tr>`}</tbody></table></div></div>`;
    exportData = { name: 'xcmen-coupon-report', headers: ['code', 'uses', 'discountTotal'], rows: list };
  }
  root.querySelector('#rep-csv').onclick = () => { downloadCsv(exportData.name, exportData.headers, exportData.rows); app.toast('Report CSV downloaded.', 'success'); };
}

// ============================================================================
// 11. ADMIN USERS & ROLES (Owner-Only, Kebab + Draft + Loader)
// ============================================================================
export async function renderAdminUsers(root, { app }) {
  const { state } = app;
  const admins = state.cache.adminUsers;
  root.innerHTML = `
    <div class="view-header">
      <div class="view-header-meta"><h2>Admin Users &amp; Roles</h2><p>Enforced by Firestore Security Rules — only Owners can grant, modify, or revoke access.</p></div>
      <button class="btn btn-primary" id="adm-add">${icon('plus', 15)} Authorize Admin</button>
    </div>
    <div class="alert alert-neutral text-xs">Users cannot self-register as admins. First create their Firebase Auth user in Firebase Console, then authorize their UID here. For defense-in-depth, also sync role claims via Firebase Admin SDK (see <code>README.md</code>).</div>
    <div class="panel"><div class="table-wrap"><table class="data-table">
      <thead><tr><th>Admin</th><th>UID</th><th>Role</th><th>Permissions</th><th>Status</th><th class="text-right" style="width:56px"></th></tr></thead>
      <tbody>
        ${admins.map(a => `<tr>
          <td><strong>${esc(a.displayName || 'Admin')}</strong><div class="text-xs text-muted">${esc(a.email || '')}</div></td>
          <td class="mono text-xs">${esc(a.id.slice(0, 12))}…</td>
          <td><span class="badge badge-dark">${esc(a.role)}</span></td>
          <td class="text-xs text-muted">${(a.permissions || []).includes('*') ? 'Full Access (*)' : `${(a.permissions || []).length} permission(s)`}</td>
          <td><span class="badge ${a.active ? 'badge-success' : 'badge-danger'}">${a.active ? 'Active' : 'Inactive'}</span></td>
          <td class="text-right">${app.renderKebabTrigger(`adm:${a.id}`)}</td>
        </tr>`).join('')}
      </tbody>
    </table></div></div>`;

  const openAdmModal = (a = null) => {
    const selectedPerms = new Set(a?.permissions || ROLE_PRESETS[a?.role || 'orders'] || []);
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
          <div class="field"><label>Role Preset</label><select id="am-role">${Object.keys(ROLE_PRESETS).map(r => `<option value="${r}" ${a?.role === r ? 'selected' : ''}>${r.toUpperCase()}</option>`).join('')}</select></div>
        </div>
        <label class="form-label mb-2" style="display:block">Granular Permissions</label>
        <div style="display:grid;grid-template-columns:repeat(auto-fill,minmax(230px,1fr));gap:8px" class="mb-3">
          ${ALL_PERMISSIONS.map(p => `<label class="checkbox-label text-xs"><input type="checkbox" data-aperm="${p.key}" ${selectedPerms.has('*') || selectedPerms.has(p.key) ? 'checked' : ''} /><span>${esc(p.label)}</span></label>`).join('')}
        </div>
        <label class="switch"><input type="checkbox" id="am-act" ${a?.active !== false ? 'checked' : ''} /><span class="switch-track"></span><span>Active Administrator</span></label>`,
      footer: `<button type="button" class="btn btn-secondary" id="am-draft" style="margin-right:auto">${icon('save', 14)} Save Draft</button><button class="btn btn-secondary" id="am-no">Cancel</button><button class="btn btn-primary" id="am-yes">Save Admin Role</button>`,
      onMount: (mb, mf) => {
        draftCtl = app.attachFormDraft(mb, {
          key: draftKey, bannerHost: mb.querySelector('#am-draft-slot'), saveBtn: mf.querySelector('#am-draft'),
          getData: () => ({ uid: mb.querySelector('#am-uid').value, email: mb.querySelector('#am-email').value, name: mb.querySelector('#am-name').value, role: mb.querySelector('#am-role').value, active: mb.querySelector('#am-act').checked, perms: [...mb.querySelectorAll('[data-aperm]:checked')].map(el => el.dataset.aperm) }),
          applyData: (d) => { if (!a) mb.querySelector('#am-uid').value = d.uid || ''; mb.querySelector('#am-email').value = d.email || ''; mb.querySelector('#am-name').value = d.name || ''; if (d.role) mb.querySelector('#am-role').value = d.role; mb.querySelector('#am-act').checked = d.active !== false; if (Array.isArray(d.perms)) mb.querySelectorAll('[data-aperm]').forEach(cb => { cb.checked = d.perms.includes(cb.dataset.aperm); }); }
        });
        mb.querySelector('#am-role').onchange = (e) => {
          const preset = ROLE_PRESETS[e.target.value] || [];
          mb.querySelectorAll('[data-aperm]').forEach(cb => { cb.checked = preset.includes('*') || preset.includes(cb.dataset.aperm); });
        };
        mf.querySelector('#am-no').onclick = app.closeModal;
        mf.querySelector('#am-yes').onclick = (e) => app.withBtnLoading(e.currentTarget, async () => {
          const uid = mb.querySelector('#am-uid').value.trim();
          const role = mb.querySelector('#am-role').value;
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
// 12. ACTIVITY LOGS (Immutable Read-Only Audit Trail, Kebab menu)
// ============================================================================
let alSearch = '';
export async function renderActivityLogs(root, { app }) {
  const { state } = app;
  const q = alSearch.trim().toLowerCase();
  const logs = state.cache.activityLogs.filter(l => !q || [l.action, l.adminEmail, l.targetType, l.targetId, l.summary].join(' ').toLowerCase().includes(q));
  root.innerHTML = `
    <div class="view-header"><div class="view-header-meta"><h2>Admin Activity Logs</h2><p>Append-only audit trail. Logs cannot be edited or deleted from client applications.</p></div></div>
    <div class="panel">
      <div class="toolbar"><div class="search-field">${icon('search', 14)}<input id="al-search" type="search" placeholder="Search action, admin, target…" value="${esc(alSearch)}" /></div></div>
      <div class="table-wrap"><table class="data-table">
        <thead><tr><th>Time</th><th>Admin</th><th>Action</th><th>Target</th><th>Summary</th><th class="text-right" style="width:56px"></th></tr></thead>
        <tbody>
          ${logs.length ? logs.map((l, i) => `<tr>
            <td class="text-xs">${esc(fmtDate(l.createdAtMs || l.timestamp, true))}</td>
            <td class="text-sm">${esc(l.adminName || l.adminEmail || l.adminId)}<div class="text-xs text-muted">${esc(l.adminRole || '')}</div></td>
            <td><span class="badge mono" style="font-size:10.5px">${esc(l.action)}</span></td>
            <td class="text-xs mono">${esc(l.targetType)}/${esc(String(l.targetId || '').slice(0, 14))}</td>
            <td class="text-sm">${esc(l.summary || '')}</td>
            <td class="text-right">${(l.previousValue || l.newValue) ? app.renderKebabTrigger(`al:${i}`) : '—'}</td>
          </tr>`).join('') : `<tr><td colspan="6"><div class="empty-state"><strong>No audit logs yet</strong></div></td></tr>`}
        </tbody>
      </table></div>
    </div>`;
  root.querySelector('#al-search').oninput = debounce((e) => { alSearch = e.target.value; renderActivityLogs(root, { app }); }, 200);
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
