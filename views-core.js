// ============================================================================
// XC MEN Admin Console — Core Operations Views
// Dashboard, Orders, Payments/UPI/Refunds, Shipments, Returns/Exchanges, Customers
// ============================================================================

import {
  db, COLLECTIONS, doc, updateDoc, addDoc, collection, serverTimestamp,
  adjustProductSizeStock, toDate, friendlyFirebaseError
} from './firebase.js';
import {
  esc, icon, fmtNum, fmtDate, fmtRelativeAge, toInputDate, badgeClassForStatus,
  renderLineChartSvg, renderBarChartSvg, renderDonutSvg, renderRankBars,
  computeDateRange, downloadCsv, bindLiveSearch, safeUrl, generateOrderId, sortSizes,
  COURIER_OPTIONS, isLocalDelivery, RETURN_WINDOW_DAYS, getReturnWindowInfo, calcShippingFeeByState,
  lookupPostalPin, matchShippingZone,
  DEFAULT_PAGE_SIZE, compareAlphaNum, paginate, renderPaginationBar, bindPagination
} from './utils.js';

// Shared helper to check if an order is inside the active date range
function inRange(dateVal, range) {
  if (!range?.start || !range?.end) return true;
  const d = toDate(dateVal);
  if (!d) return false;
  return d >= range.start && d <= range.end;
}

function getOrderDate(o) {
  return toDate(o.createdAt || o.createdAtMs || o.orderDate);
}

function activeItemsOf(order) {
  return (order.items || []).map(it => ({
    ...it,
    activeQty: Math.max(0, Number(it.quantity || 0) - Number(it.cancelledQty || 0))
  }));
}

// ============================================================================
// 1. OVERVIEW (Simple Store Snapshot) & ACTION CENTER (Daily To-Do Desk)
// ============================================================================
let dashState = { preset: '30d', customStart: '', customEnd: '', chartMode: 'revenue' };
let actionState = { tab: 'all' };

function computePrevRange(range) {
  if (!range?.start || !range?.end) return null;
  const spanMs = Math.max(86400000, range.end.getTime() - range.start.getTime() + 1);
  return {
    start: new Date(range.start.getTime() - spanMs),
    end: new Date(range.start.getTime() - 1)
  };
}

function greetingForNow(name) {
  const hr = new Date().getHours();
  const sal = hr < 12 ? 'Good morning' : (hr < 17 ? 'Good afternoon' : 'Good evening');
  const first = String(name || 'Admin').trim().split(/\s+/)[0] || 'Admin';
  return `${sal}, ${first}`;
}

export async function renderDashboard(root, { app }) {
  const { state, fmtMoney, getCostPrice, currency } = app;
  const range = computeDateRange(dashState.preset, dashState.customStart, dashState.customEnd);
  const prevRange = computePrevRange(range);

  const ordersAll = state.cache.orders;
  const orders = ordersAll.filter(o => inRange(o.createdAt || o.createdAtMs, range));
  const nonCancelled = orders.filter(o => String(o.status || '').toLowerCase() !== 'cancelled');
  const products = state.cache.products;
  const returns = state.cache.returns;

  const totalRevenue = nonCancelled.reduce((s, o) => s + Number(o.total || 0), 0);
  const totalRefunds = orders.reduce((s, o) => s + Number(o.refundedAmount || 0), 0);
  const netSales = Math.max(0, totalRevenue - totalRefunds);
  const avgOrderValue = nonCancelled.length ? totalRevenue / nonCancelled.length : 0;

  let estimatedCogs = 0;
  nonCancelled.forEach(o => {
    activeItemsOf(o).forEach(it => {
      const unitCost = it.costPrice !== undefined ? Number(it.costPrice) : getCostPrice(it.productId);
      estimatedCogs += unitCost * it.activeQty;
    });
  });
  const estimatedGrossProfit = netSales - estimatedCogs;
  const marginPct = netSales > 0 ? ((estimatedGrossProfit / netSales) * 100) : 0;

  // Real period-over-period delta (only shown when prior equal range exists & has sales)
  let salesDeltaBadge = '';
  if (prevRange) {
    const prevOrders = ordersAll.filter(o => inRange(o.createdAt || o.createdAtMs, prevRange) && String(o.status || '').toLowerCase() !== 'cancelled');
    const prevRev = prevOrders.reduce((s, o) => s + Number(o.total || 0), 0);
    if (prevRev > 0) {
      const pct = ((netSales - prevRev) / prevRev) * 100;
      const cls = pct >= 0 ? 'up' : 'down';
      salesDeltaBadge = `<span class="ox-trend ${cls}">${pct >= 0 ? '▲' : '▼'} ${pct >= 0 ? '+' : ''}${pct.toFixed(1)}%</span>`;
    } else {
      salesDeltaBadge = `<span class="ox-trend flat">Gross ${esc(fmtMoney(totalRevenue))}</span>`;
    }
  } else {
    salesDeltaBadge = `<span class="ox-trend flat">Gross ${esc(fmtMoney(totalRevenue))}</span>`;
  }

  // Customers & returning count
  const orderCountByCust = new Map();
  ordersAll.forEach(o => {
    const key = String(o.customerId || o.customerPhone || o.customerEmail || '').trim().toLowerCase();
    if (key) orderCountByCust.set(key, (orderCountByCust.get(key) || 0) + 1);
  });
  const returningCustomers = [...orderCountByCust.values()].filter(n => n > 1).length;
  const totalCustomers = state.cache.users.length || orderCountByCust.size;

  // Attention counts (live across all open items)
  const pendingConfirm = ordersAll.filter(o => String(o.status || 'Pending') === 'Pending' && !isUnverifiedUpi(o)).length;
  const pendingUpi = ordersAll.filter(o => isUnverifiedUpi(o)).length;
  const unpaidCod = ordersAll.filter(o => isUnpaidCod(o)).length;
  const pendingReturns = returns.filter(r => ['Requested', 'Return In Transit', 'Received', 'Inspection'].includes(r.status)).length;
  const urgentTotal = pendingConfirm + pendingUpi + pendingReturns;

  // Payment split in selected range
  const codSales = nonCancelled.filter(o => String(o.paymentMethod || '').toUpperCase() === 'COD').reduce((s, o) => s + Number(o.total || 0), 0);
  const upiSales = nonCancelled.filter(o => String(o.paymentMethod || '').toUpperCase() === 'UPI').reduce((s, o) => s + Number(o.total || 0), 0);
  const payDen = Math.max(1, codSales + upiSales);
  const upiPct = (codSales + upiSales) > 0 ? Math.round((upiSales / payDen) * 100) : 0;
  const codPct = (codSales + upiSales) > 0 ? 100 - upiPct : 0;

  // Stock health
  let outOfStock = 0, lowStock = 0;
  products.forEach(p => {
    const entries = Object.entries(p.sizeStock || {});
    const totalQty = entries.reduce((s, [, q]) => s + Math.max(0, Number(q || 0)), 0);
    if (totalQty <= 0) outOfStock++;
    else if (entries.some(([sz, q]) => Number(q || 0) <= Number(p.reorderLevels?.[sz] ?? p.defaultReorderLevel ?? 5))) lowStock++;
  });
  const healthyStock = Math.max(0, products.length - outOfStock - lowStock);
  const prodDen = Math.max(1, products.length);

  // Trend series
  const dayBuckets = new Map();
  nonCancelled.forEach(o => {
    const d = getOrderDate(o);
    if (!d) return;
    const key = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    const label = d.toLocaleDateString('en-IN', { day: '2-digit', month: 'short' });
    const prev = dayBuckets.get(key) || { label, revenue: 0, orders: 0 };
    prev.revenue += Number(o.total || 0);
    prev.orders += 1;
    dayBuckets.set(key, prev);
  });
  const sortedKeys = [...dayBuckets.keys()].sort();
  const revTrend = sortedKeys.map(k => ({ label: dayBuckets.get(k).label, value: Number(dayBuckets.get(k).revenue.toFixed(2)) }));
  const ordTrend = sortedKeys.map(k => ({ label: dayBuckets.get(k).label, value: dayBuckets.get(k).orders }));

  // Top 4 Best Selling Products
  const prodLookup = Object.fromEntries(products.map(p => [p.id, p]));
  const bestMap = new Map();
  nonCancelled.forEach(o => {
    activeItemsOf(o).forEach(it => {
      if (it.activeQty <= 0) return;
      const pRef = prodLookup[it.productId];
      const key = it.productId || it.title || 'item';
      const prev = bestMap.get(key) || {
        id: it.productId || '',
        code: (it.styleCode || pRef?.styleCode || 'XC').toUpperCase(),
        title: it.title || it.productTitle || pRef?.title || 'Product',
        img: safeUrl((pRef?.images || [])[0] || ''),
        hex: pRef?.colourHex || '#141518',
        units: 0,
        rev: 0
      };
      prev.units += it.activeQty;
      prev.rev += it.activeQty * Number(it.unitPrice ?? it.price ?? 0);
      bestMap.set(key, prev);
    });
  });
  const bestList = [...bestMap.values()].sort((a, b) => b.rev - a.rev).slice(0, 4);
  const maxBestRev = Math.max(1, ...bestList.map(b => b.rev));

  const presets = [
    ['today', 'Today'], ['yesterday', 'Yesterday'], ['7d', 'Last 7 Days'],
    ['30d', 'Last 30 Days'], ['this_month', 'This Month'], ['last_month', 'Last Month'], ['all', 'All Time']
  ];

  root.innerHTML = `
    <div class="ox-ov-wrap">
      <!-- Simple Greeting Header -->
      <div class="view-header" style="margin-bottom:0">
        <div class="view-header-meta">
          <h2 style="font-size:24px;letter-spacing:-0.025em">${esc(greetingForNow(state.admin?.displayName))}</h2>
          <p>A simple snapshot of how <strong>${esc(app.storeName())}</strong> is doing · ${esc(range.label)}</p>
        </div>
        <div class="btn-row">
          <select id="dash-preset" style="width:auto;min-width:140px;height:38px;border-radius:10px" aria-label="Dashboard date range">
            ${presets.map(([v, l]) => `<option value="${v}" ${dashState.preset === v ? 'selected' : ''}>${l}</option>`).join('')}
          </select>
          <button type="button" class="btn btn-primary" id="dash-new-order" style="height:38px;border-radius:10px">${icon('plus', 15)} New Order</button>
        </div>
      </div>

      <!-- Row 1: 4 Simple Store KPIs -->
      <div class="ox-kpi-grid">
        <button type="button" class="ox-kpi-card" data-jump="reports">
          <div class="ox-kpi-top">
            <div class="ox-kpi-title">
              <span class="ox-kpi-icon mint">${icon('wallet', 16)}</span>
              <span class="ox-kpi-label">Net Sales</span>
            </div>
            <span class="ox-kpi-arrow">${icon('arrowUpRight', 15)}</span>
          </div>
          <div class="ox-kpi-bottom">
            <span class="ox-kpi-value">${esc(fmtMoney(netSales))}</span>
            ${salesDeltaBadge}
          </div>
        </button>

        <button type="button" class="ox-kpi-card" data-jump="reports">
          <div class="ox-kpi-top">
            <div class="ox-kpi-title">
              <span class="ox-kpi-icon violet">${icon('chart', 16)}</span>
              <span class="ox-kpi-label">Est. Profit *</span>
            </div>
            <span class="ox-kpi-arrow">${icon('arrowUpRight', 15)}</span>
          </div>
          <div class="ox-kpi-bottom">
            <span class="ox-kpi-value">${esc(fmtMoney(estimatedGrossProfit))}</span>
            <span class="ox-trend ${estimatedGrossProfit >= 0 ? 'flat' : 'down'}">${marginPct.toFixed(1)}% margin</span>
          </div>
        </button>

        <button type="button" class="ox-kpi-card" data-jump-queue="all">
          <div class="ox-kpi-top">
            <div class="ox-kpi-title">
              <span class="ox-kpi-icon sky">${icon('bag', 16)}</span>
              <span class="ox-kpi-label">Total Orders</span>
            </div>
            <span class="ox-kpi-arrow">${icon('arrowUpRight', 15)}</span>
          </div>
          <div class="ox-kpi-bottom">
            <span class="ox-kpi-value">${fmtNum(nonCancelled.length)}</span>
            <span class="ox-trend flat">Avg ${esc(fmtMoney(avgOrderValue))}</span>
          </div>
        </button>

        <button type="button" class="ox-kpi-card" data-jump="customers">
          <div class="ox-kpi-top">
            <div class="ox-kpi-title">
              <span class="ox-kpi-icon amber">${icon('users', 16)}</span>
              <span class="ox-kpi-label">Customers</span>
            </div>
            <span class="ox-kpi-arrow">${icon('arrowUpRight', 15)}</span>
          </div>
          <div class="ox-kpi-bottom">
            <span class="ox-kpi-value">${fmtNum(totalCustomers)}</span>
            <span class="ox-trend up">${fmtNum(returningCustomers)} returning</span>
          </div>
        </button>
      </div>

      <!-- Row 2: Sales Trend Chart + Needs Attention Shortcuts -->
      <div class="ox-ov-split">
        <div class="panel" style="display:flex;flex-direction:column">
          <div class="panel-header">
            <div>
              <h3>${dashState.chartMode === 'orders' ? 'Order Trend' : 'Sales Trend'}</h3>
              <span class="text-xs text-muted">${esc(range.label)} · Excludes cancelled orders</span>
            </div>
            <div class="dash-seg">
              <button type="button" class="dash-seg-btn ${dashState.chartMode === 'revenue' ? 'active' : ''}" data-cmode="revenue">Sales</button>
              <button type="button" class="dash-seg-btn ${dashState.chartMode === 'orders' ? 'active' : ''}" data-cmode="orders">Orders</button>
            </div>
          </div>
          <div class="panel-body" style="flex:1;display:flex;align-items:center">
            <div class="chart-box" style="width:100%">
              ${dashState.chartMode === 'revenue'
                ? renderLineChartSvg(revTrend, { valuePrefix: currency(), height: 228 })
                : renderBarChartSvg(ordTrend, { height: 228 })}
            </div>
          </div>
        </div>

        <div class="panel" style="display:flex;flex-direction:column">
          <div class="panel-header">
            <div>
              <h3>Needs Attention</h3>
              <span class="text-xs text-muted">Quick links to pending work</span>
            </div>
            <span class="ox-trend ${urgentTotal ? 'warn' : 'up'}">${urgentTotal ? `${urgentTotal} urgent` : 'All clear'}</span>
          </div>
          <div class="ox-att-list" style="flex:1">
            <button type="button" class="ox-att-row" data-jump-queue="to_confirm">
              <div class="ox-att-left">
                <span class="ox-kpi-icon amber">${icon('clock', 16)}</span>
                <div style="min-width:0">
                  <div class="ox-att-title">Orders to confirm</div>
                  <div class="ox-att-sub">${fmtNum(pendingConfirm)} waiting</div>
                </div>
              </div>
              <span class="ox-att-cta">Open →</span>
            </button>

            <button type="button" class="ox-att-row" data-jump="action-center" data-act-tab="upi">
              <div class="ox-att-left">
                <span class="ox-kpi-icon teal">${icon('wallet', 16)}</span>
                <div style="min-width:0">
                  <div class="ox-att-title">UPI payments to check</div>
                  <div class="ox-att-sub">${fmtNum(pendingUpi)} UTR(s) pending</div>
                </div>
              </div>
              <span class="ox-att-cta">Verify →</span>
            </button>

            <button type="button" class="ox-att-row" data-jump="payments">
              <div class="ox-att-left">
                <span class="ox-kpi-icon sky">${icon('truck', 16)}</span>
                <div style="min-width:0">
                  <div class="ox-att-title">Open COD collections</div>
                  <div class="ox-att-sub">${fmtNum(unpaidCod)} order(s) unpaid</div>
                </div>
              </div>
              <span class="ox-att-cta">View →</span>
            </button>

            <button type="button" class="ox-att-row" data-jump="inventory">
              <div class="ox-att-left">
                <span class="ox-kpi-icon coral">${icon('alertTriangle', 16)}</span>
                <div style="min-width:0">
                  <div class="ox-att-title">Low or out of stock</div>
                  <div class="ox-att-sub">${fmtNum(lowStock + outOfStock)} product(s) to restock</div>
                </div>
              </div>
              <span class="ox-att-cta">Restock →</span>
            </button>
          </div>
        </div>
      </div>

      <!-- Row 3: Best Selling Products + Payment & Stock Snapshot -->
      <div class="ox-ov-split-eq">
        <div class="panel">
          <div class="panel-header">
            <h3>Best Selling Products</h3>
            <button type="button" class="btn btn-sm btn-ghost" data-jump="products">All products →</button>
          </div>
          <div class="panel-body">
            ${bestList.length ? `<div class="ox-best-list">
              ${bestList.map(b => `
                <button type="button" class="ox-best-row" data-jump="products">
                  ${b.img ? `<img class="ox-thumb-round" src="${esc(b.img)}" alt="${esc(b.title)}" />` : `<span class="ox-thumb-round">${esc(b.code.slice(-2))}</span>`}
                  <div style="flex:1;min-width:0">
                    <div style="display:flex;justify-content:space-between;gap:10px;font-size:13px">
                      <span class="fw-600 truncate">${esc(b.title)}</span>
                      <strong class="tabular" style="flex-shrink:0">${esc(fmtMoney(b.rev))}</strong>
                    </div>
                    <div style="display:flex;align-items:center;gap:10px;margin-top:6px">
                      <div class="ox-best-bar-track"><div class="ox-best-bar-fill" style="width:${Math.max(4, (b.rev / maxBestRev) * 100).toFixed(1)}%"></div></div>
                      <span class="text-xs text-muted tabular" style="flex-shrink:0">${fmtNum(b.units)} sold</span>
                    </div>
                  </div>
                </button>`).join('')}
            </div>` : `<div class="empty-state" style="padding:28px 16px"><strong>No sales in this range</strong><p>Best-selling items will appear automatically as orders come in.</p></div>`}
          </div>
        </div>

        <div class="panel" style="display:flex;flex-direction:column;justify-content:space-between">
          <div class="panel-body" style="display:flex;flex-direction:column;gap:20px;flex:1;justify-content:space-between">
            <div>
              <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:10px">
                <h3 style="margin:0;font-size:14.5px;font-weight:700">How Customers Paid</h3>
                <span class="text-xs text-muted">${esc(range.label)}</span>
              </div>
              <div class="ox-split-bar">
                <div class="ox-split-seg" style="width:${upiPct}%;background:#141518"></div>
                <div class="ox-split-seg" style="width:${codPct}%;background:#cbd5e1"></div>
              </div>
              <div style="display:flex;justify-content:space-between;gap:12px;margin-top:8px;font-size:12.5px" class="tabular text-muted">
                <span><strong style="color:var(--ink)">UPI</strong> ${upiPct}% (${esc(fmtMoney(upiSales))})</span>
                <span><strong style="color:var(--ink)">COD</strong> ${codPct}% (${esc(fmtMoney(codSales))})</span>
              </div>
            </div>

            <div style="padding-top:16px;border-top:1px solid var(--border)">
              <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:10px">
                <h3 style="margin:0;font-size:14.5px;font-weight:700">Stock Health</h3>
                <button type="button" class="btn btn-sm btn-ghost" data-jump="inventory">Open stock →</button>
              </div>
              <div class="ox-split-bar">
                <div class="ox-split-seg" style="width:${(healthyStock / prodDen) * 100}%;background:#1ea861"></div>
                <div class="ox-split-seg" style="width:${(lowStock / prodDen) * 100}%;background:#f59e0b"></div>
                <div class="ox-split-seg" style="width:${(outOfStock / prodDen) * 100}%;background:#ef4444"></div>
              </div>
              <div style="display:flex;justify-content:space-between;gap:10px;margin-top:8px;font-size:12.5px" class="tabular text-muted">
                <span>${fmtNum(healthyStock)} In stock</span>
                <span>${fmtNum(lowStock)} Low</span>
                <span>${fmtNum(outOfStock)} Out</span>
              </div>
            </div>

            <div style="padding-top:16px;border-top:1px solid var(--border);display:flex;flex-wrap:wrap;gap:8px">
              <button type="button" class="btn btn-sm btn-secondary" data-jump="products">${icon('plus', 13)} Add Product</button>
              <button type="button" class="btn btn-sm btn-secondary" data-jump="coupons">${icon('percent', 13)} Coupons</button>
              <button type="button" class="btn btn-sm btn-secondary" data-jump="homepage">${icon('layout', 13)} Homepage</button>
            </div>
          </div>
        </div>
      </div>

      <div class="text-xs text-muted" style="padding:0 2px">
        * Est. Profit = Net Sales − Σ(item costPrice × activeQty). Excludes courier bills, payment fees, packaging, GST &amp; ad spend.
      </div>
    </div>
  `;

  root.querySelector('#dash-preset').onchange = (e) => { dashState.preset = e.target.value; renderDashboard(root, { app }); };
  root.querySelectorAll('[data-cmode]').forEach(b => b.onclick = () => { dashState.chartMode = b.dataset.cmode; renderDashboard(root, { app }); });
  root.querySelectorAll('[data-jump]').forEach(b => b.onclick = () => {
    if (b.dataset.actTab) actionState.tab = b.dataset.actTab;
    app.navigate(b.dataset.jump);
  });
  root.querySelectorAll('[data-jump-queue]').forEach(b => b.onclick = () => {
    orderUi.queue = b.dataset.jumpQueue || 'all';
    orderUi.page = 1;
    app.navigate('orders');
  });
  root.querySelector('#dash-new-order')?.addEventListener('click', () => openCreateOrderModal(app, () => renderDashboard(root, { app })));
}

export async function renderActionCenter(root, { app }) {
  const { state, fmtMoney } = app;
  const ordersAll = state.cache.orders;
  const returnsAll = state.cache.returns;
  const products = state.cache.products;

  const cancelReqList = ordersAll.filter(o => isPendingCancelRequest(o));
  const toConfirm = ordersAll.filter(o => String(o.status || 'Pending') === 'Pending' && !isUnverifiedUpi(o) && !isPendingCancelRequest(o));
  const upiQueue = ordersAll.filter(o => isUnverifiedUpi(o));
  const codQueue = ordersAll.filter(o => isUnpaidCod(o));
  const returnQueue = returnsAll.filter(r => ['Requested', 'Return In Transit', 'Received', 'Inspection'].includes(r.status));
  const lowStockList = products.filter(p => {
    const entries = Object.entries(p.sizeStock || {});
    const total = entries.reduce((s, [, q]) => s + Math.max(0, Number(q || 0)), 0);
    return total <= 0 || entries.some(([sz, q]) => Number(q || 0) <= Number(p.reorderLevels?.[sz] ?? p.defaultReorderLevel ?? 5));
  });

  const tasks = [
    ...cancelReqList.map(o => {
      const ts = o.cancellationRequest?.requestedAt || o.updatedAt || o.createdAt || o.createdAtMs;
      return {
        kind: 'cancel', priority: 'high', id: o.id, ref: o.orderNumber || o.id.slice(0, 10),
        tag: 'Cancel Request', badge: 'badge-danger',
        title: o.customerName || o.shippingAddress?.name || 'Customer',
        sub: `Reason: ${o.cancellationRequest?.reason || 'No reason provided'} · ${fmtRelativeAge(ts) || fmtDate(ts)}`,
        amt: fmtMoney(o.total || 0), copyVal: o.orderNumber || o.id, order: o
      };
    }),
    ...toConfirm.map(o => ({ kind: 'confirm', id: o.id, ref: o.orderNumber || o.id.slice(0, 10), tag: 'To Confirm', badge: 'badge-warning', title: o.customerName || o.shippingAddress?.name || 'Customer', sub: `${o.shippingAddress?.city || '—'} · ${o.paymentMethod || 'COD'} · ${fmtRelativeAge(o.createdAt || o.createdAtMs) || fmtDate(o.createdAt || o.createdAtMs)}`, amt: fmtMoney(o.total || 0), copyVal: o.orderNumber || o.id, order: o })),
    ...upiQueue.map(o => ({ kind: 'upi', id: o.id, ref: o.orderNumber || o.id.slice(0, 10), tag: 'Verify UPI', badge: 'badge-info', title: o.customerName || o.shippingAddress?.name || 'Customer', sub: `${o.utr ? `UTR: ${o.utr}` : 'UTR not submitted'} · Confirm exact credit in bank app`, amt: fmtMoney(o.total || 0), copyVal: o.utr || o.orderNumber || o.id, order: o })),
    ...codQueue.map(o => ({ kind: 'cod', id: o.id, ref: o.orderNumber || o.id.slice(0, 10), tag: 'COD Open', badge: 'badge-accent', title: o.customerName || o.shippingAddress?.name || 'Customer', sub: `${o.status || 'Pending'} · Collect ${fmtMoney(getCodCollectionAmount(o))}`, amt: fmtMoney(getCodCollectionAmount(o)), copyVal: o.customerPhone || o.orderNumber || o.id, order: o })),
    ...returnQueue.map(r => ({ kind: 'returns', id: r.id, ref: r.orderNumber || r.orderId || r.id.slice(0, 10), tag: 'Return (7d)', badge: 'badge-warning', title: r.customerName || 'Customer', sub: `${r.type || 'Return'} · ${r.status || 'Requested'}`, amt: r.refundAmount ? fmtMoney(r.refundAmount) : 'Inspect', copyVal: r.orderNumber || r.orderId || r.id })),
    ...lowStockList.map(p => {
      const tot = Object.values(p.sizeStock || {}).reduce((s, q) => s + Math.max(0, Number(q || 0)), 0);
      return { kind: 'stock', id: p.id, ref: (p.styleCode || 'UNASSIGNED').toUpperCase(), tag: tot <= 0 ? 'Out of Stock' : 'Low Stock', badge: 'badge-danger', title: p.title || 'Product', sub: `${p.colour || 'Standard'} · ${fmtNum(tot)} total unit(s) left`, amt: `${fmtNum(tot)} left`, copyVal: (p.styleCode || '').toUpperCase() };
    })
  ];

  const tabCounts = {
    all: tasks.length, cancel: cancelReqList.length, confirm: toConfirm.length,
    upi: upiQueue.length, cod: codQueue.length, returns: returnQueue.length,
    stock: lowStockList.length
  };
  const visible = actionState.tab === 'all' ? tasks : tasks.filter(t => t.kind === actionState.tab);

  root.innerHTML = `
    <div class="view-header">
      <div class="view-header-meta">
        <h2 style="font-size:24px;letter-spacing:-0.025em">Action Center</h2>
        <p>${tasks.length ? `${tasks.length} item(s) waiting across cancel requests, orders, UPI, COD, returns &amp; stock.` : 'All caught up — zero pending items right now.'}</p>
      </div>
      <div class="btn-row">
        ${state.returnTo?.route === 'dashboard' ? '' : '<button type="button" class="btn btn-secondary" id="ac-back-ov">← Back to Overview</button>'}
      </div>
    </div>

    <div class="tabs">
      ${[['all','All'],['cancel','Cancel Requests'],['confirm','To Confirm'],['upi','UPI Check'],['cod','COD Open'],['returns','Returns'],['stock','Low Stock']].map(([k, l]) =>
        `<button type="button" class="tab-btn ${actionState.tab === k ? 'active' : ''}" data-actab="${k}">${l} <span class="tab-count">${tabCounts[k]}</span></button>`
      ).join('')}
    </div>

    <div class="panel">
      ${visible.length ? visible.map(t => `
        <div class="ox-action-row ${t.priority === 'high' ? 'is-high-priority' : ''}">
          <div style="min-width:0;flex:1">
            <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;margin-bottom:3px">
              ${t.priority === 'high' ? `<span class="ox-priority-pill">High Priority</span>` : ''}
              <span class="badge ${t.badge}">${esc(t.tag)}</span>
              <span class="mono fw-700 text-xs">${esc(t.ref)}</span>
              ${t.copyVal ? `<button type="button" class="ox-copy-chip" data-ac-copy="${esc(t.copyVal)}">Copy</button>` : ''}
            </div>
            <div class="fw-600 text-sm">${esc(t.title)}</div>
            <div class="text-xs text-muted">${esc(t.sub)}</div>
          </div>
          <div class="btn-row" style="flex-shrink:0">
            <strong class="tabular text-sm">${esc(t.amt)}</strong>
            ${t.kind === 'cancel' ? `<button type="button" class="btn btn-sm btn-danger" data-ac-order="${esc(t.id)}">Review Cancel</button>` : ''}
            ${t.kind === 'confirm' ? `<button type="button" class="btn btn-sm btn-primary" data-ac-confirm="${esc(t.id)}">Confirm</button>` : ''}
            ${t.kind === 'upi' ? `<button type="button" class="btn btn-sm btn-primary" data-ac-order="${esc(t.id)}">Verify UTR</button>` : ''}
            ${t.kind === 'cod' ? `<button type="button" class="btn btn-sm btn-secondary" data-ac-order="${esc(t.id)}">Open Order</button>` : ''}
            ${t.kind === 'returns' ? `<button type="button" class="btn btn-sm btn-secondary" data-ac-nav="returns">Review →</button>` : ''}
            ${t.kind === 'stock' ? `<button type="button" class="btn btn-sm btn-secondary" data-ac-nav="inventory">Restock →</button>` : ''}
          </div>
        </div>`).join('') : `<div class="empty-state"><strong>All caught up!</strong><p>No pending tasks in this queue right now.</p></div>`}
    </div>
  `;

  root.querySelector('#ac-back-ov')?.addEventListener('click', () => app.navigate('dashboard', { clearReturn: true }));
  root.querySelectorAll('[data-actab]').forEach(b => b.onclick = () => { actionState.tab = b.dataset.actab; renderActionCenter(root, { app }); });
  root.querySelectorAll('[data-ac-copy]').forEach(b => b.onclick = async () => {
    try { await navigator.clipboard.writeText(b.dataset.acCopy); app.toast(`Copied ${b.dataset.acCopy}`, 'success'); }
    catch { app.toast('Copy unavailable in this browser.', 'warning'); }
  });
  root.querySelectorAll('[data-ac-confirm]').forEach(b => b.onclick = () => app.withBtnLoading(b, async () => {
    const o = ordersAll.find(x => x.id === b.dataset.acConfirm);
    if (!o) return;
    try {
      await confirmSingleOrder(o, app);
      await app.refresh(['orders']);
      app.toast(`Order ${o.orderNumber || o.id} confirmed.`, 'success');
      renderActionCenter(root, { app });
    } catch (err) { app.toast(friendlyFirebaseError(err), 'error'); }
  }, 'Confirming…'));
  root.querySelectorAll('[data-ac-order]').forEach(b => b.onclick = () => openOrderDrawer(b.dataset.acOrder, app, () => renderActionCenter(root, { app })));
  root.querySelectorAll('[data-ac-nav]').forEach(b => b.onclick = () => app.navigate(b.dataset.acNav));
}

// ============================================================================
// 2. ORDER & FULFILLMENT SHARED HELPERS + ORDERS COMMAND CENTER
// ============================================================================
let orderUi = { queue: 'all', search: '', payment: '', dateFrom: '', dateTo: '', page: 1, selected: new Set() };

const WA_TPL_SHIPPED = 'Hi {{customerName}}, your {{storeName}} order #{{orderId}} has been dispatched via {{courier}}.{{trackingLine}}';
const WA_TPL_FAILED = 'Hi {{customerName}}, a delivery attempt for your {{storeName}} order #{{orderId}} could not be completed ({{reason}}). Please confirm a convenient time.';
const WA_TPL_DELIVERED = 'Hi {{customerName}}, your {{storeName}} order #{{orderId}} has been delivered! Thank you for shopping with us.';

function isPendingCancelRequest(o) {
  return String(o.status || '').toLowerCase() !== 'cancelled'
    && ['requested', 'pending'].includes(String(o.cancellationRequest?.status || '').toLowerCase());
}

function effectivePaymentStatus(o) {
  const paySt = String(o.paymentStatus || '').trim();
  const lowPay = paySt.toLowerCase();
  if (String(o.status || '').toLowerCase() === 'cancelled' && !o.paymentVerified && ['pending', 'awaiting verification', ''].includes(lowPay)) {
    return 'Cancelled';
  }
  return paySt || (String(o.paymentMethod || '').toUpperCase() === 'UPI' ? 'Awaiting Verification' : 'Pending');
}

function isUnverifiedUpi(o) {
  return String(o.paymentMethod || '').toUpperCase() === 'UPI'
    && !o.paymentVerified
    && String(o.paymentStatus || '').toLowerCase() !== 'rejected'
    && String(o.status || '').toLowerCase() !== 'cancelled';
}

function isUnpaidCod(o) {
  return String(o.paymentMethod || '').toUpperCase() === 'COD'
    && !o.paymentVerified
    && !['paid', 'collected'].includes(String(o.paymentStatus || '').toLowerCase())
    && String(o.status || '').toLowerCase() !== 'cancelled';
}

function getCodCollectionAmount(o) {
  const raw = o.shipment?.codAmount;
  if (raw !== undefined && raw !== null && raw !== '') return Math.max(0, Number(raw));
  return Math.max(0, Number(o.total || 0));
}

function getOrderFlags(o) {
  const st = String(o.status || '').toLowerCase();
  const shSt = String(o.shipment?.status || '').toLowerCase();
  const cancelReq = isPendingCancelRequest(o);
  return {
    unverifiedUpi: isUnverifiedUpi(o),
    unpaidCod: isUnpaidCod(o),
    cancelReq,
    failedAttempt: shSt === 'delivery attempt failed',
    rto: shSt === 'rto',
    isIssue: st !== 'cancelled' && (cancelReq || shSt === 'delivery attempt failed' || shSt === 'rto')
  };
}

function matchesOrderQueue(o, queue) {
  const st = String(o.status || 'Pending');
  const flags = getOrderFlags(o);
  if (queue === 'all') return true;
  if (queue === 'upi_hold') return flags.unverifiedUpi;
  if (queue === 'to_confirm') return st === 'Pending' && !flags.unverifiedUpi;
  if (queue === 'ready_to_ship') return st === 'Confirmed';
  if (queue === 'shipped') return st === 'Shipped' && !flags.failedAttempt && !flags.rto;
  if (queue === 'delivered') return st === 'Delivered';
  if (queue === 'issues') return flags.isIssue;
  if (queue === 'cancelled') return st === 'Cancelled';
  return true;
}

function buildShippedWaUrl(o, app) {
  const sh = o.shipment || {};
  const isLocal = isLocalDelivery(sh.courier);
  const trackingLine = isLocal
    ? (sh.riderNote ? ` Rider: ${sh.riderNote}` : '')
    : [sh.trackingNumber ? ` AWB: ${sh.trackingNumber}` : '', sh.trackingUrl ? ` Track: ${sh.trackingUrl}` : ''].join('');
  return app.buildWhatsAppUrl(
    o.customerPhone || o.shippingAddress?.phone,
    'orderShipped',
    {
      customerName: o.customerName || o.shippingAddress?.name || 'Customer',
      orderId: o.orderNumber || o.id,
      courier: sh.courier || 'our courier',
      trackingNumber: sh.trackingNumber || 'Pending',
      trackingLine
    },
    WA_TPL_SHIPPED
  );
}

function exportCourierManifestCsv(ordersList, app) {
  if (!ordersList.length) return app.toast('No orders selected to export.', 'warning');
  downloadCsv(
    'xcmen-courier-manifest',
    ['orderNumber', 'date', 'customerName', 'phone', 'addressLine1', 'addressLine2', 'city', 'state', 'pincode', 'courier', 'awb', 'trackingUrl', 'riderNote', 'paymentMethod', 'paymentStatus', 'codCollectionAmount', 'itemsCount', 'status'],
    ordersList.map(o => {
      const a = o.shippingAddress || {};
      const sh = o.shipment || {};
      const unpaidCod = isUnpaidCod(o);
      return {
        orderNumber: o.orderNumber || o.id,
        date: fmtDate(o.createdAt || o.createdAtMs, true),
        customerName: o.customerName || a.name || '',
        phone: o.customerPhone || a.phone || '',
        addressLine1: a.line1 || '',
        addressLine2: a.line2 || '',
        city: a.city || '',
        state: a.state || '',
        pincode: a.pincode || '',
        courier: sh.courier || '',
        awb: isLocalDelivery(sh.courier) ? '' : (sh.trackingNumber || ''),
        trackingUrl: isLocalDelivery(sh.courier) ? '' : (sh.trackingUrl || ''),
        riderNote: isLocalDelivery(sh.courier) ? (sh.riderNote || '') : '',
        paymentMethod: o.paymentMethod || 'COD',
        paymentStatus: o.paymentStatus || 'Pending',
        codCollectionAmount: unpaidCod ? getCodCollectionAmount(o) : 0,
        itemsCount: (o.items || []).reduce((s, it) => s + Math.max(0, Number(it.quantity || 0) - Number(it.cancelledQty || 0)), 0),
        status: o.status || 'Pending'
      };
    })
  );
  app.toast(`Exported manifest for ${ordersList.length} order(s).`, 'success');
}

function renderCourierFieldsHtml(prefix, o, existingSh = null, { showStatusSelect = false } = {}) {
  const sh = existingSh || o.shipment || {};
  const existingCourier = String(sh.courier || '').trim();
  const isPreset = !existingCourier || COURIER_OPTIONS.includes(existingCourier);
  const selectedPreset = !existingCourier ? 'Delhivery' : (isPreset ? existingCourier : 'Other');
  const local = isLocalDelivery(selectedPreset);
  const showCod = isUnpaidCod(o);
  const codVal = getCodCollectionAmount(o);
  const shipStatus = sh.status || (o.status === 'Delivered' ? 'Delivered' : 'Shipped');

  return `
    <div class="form-grid">
      <div class="field">
        <label>Courier / Delivery Method</label>
        <select id="${prefix}-courier">
          ${COURIER_OPTIONS.map(c => `<option value="${esc(c)}" ${selectedPreset === c ? 'selected' : ''}>${esc(c)}</option>`).join('')}
        </select>
      </div>
      <div class="field ${selectedPreset === 'Other' ? '' : 'hidden'}" id="${prefix}-custom-wrap">
        <label>Custom Courier Name *</label>
        <input id="${prefix}-courier-custom" type="text" value="${esc(!isPreset ? existingCourier : '')}" placeholder="e.g. XpressBees / Ekart" />
      </div>
      ${showStatusSelect ? `
        <div class="field">
          <label>Shipment Status</label>
          <select id="${prefix}-status">
            ${['Shipped', 'In Transit', 'Out for Delivery', 'Delivery Attempt Failed', 'Delivered', 'RTO'].map(s => `<option ${shipStatus === s ? 'selected' : ''}>${s}</option>`).join('')}
          </select>
        </div>` : ''}
      <div class="field ${local ? 'hidden' : ''}" id="${prefix}-awb-wrap">
        <label>AWB / Tracking Number</label>
        <input id="${prefix}-awb" type="text" class="mono" value="${esc(sh.trackingNumber || '')}" placeholder="Enter AWB / consignment #" />
      </div>
      <div class="field col-span-2 ${local ? 'hidden' : ''}" id="${prefix}-url-wrap">
        <label>Tracking URL (Manual)</label>
        <input id="${prefix}-url" type="url" value="${esc(sh.trackingUrl || '')}" placeholder="Paste courier tracking link (https://...)" />
      </div>
      <div class="field col-span-2 ${local ? '' : 'hidden'}" id="${prefix}-rider-wrap">
        <label>Rider / Contact Note</label>
        <input id="${prefix}-rider" type="text" value="${esc(sh.riderNote || '')}" placeholder="e.g. Rider Ravi · 9876543210 · evening slot" />
      </div>
      ${showCod ? `
        <div class="field">
          <label>COD Collection Amount</label>
          <input id="${prefix}-cod" type="number" min="0" step="0.01" value="${codVal}" />
        </div>` : ''}
      <div class="field">
        <label>Dispatch Date</label>
        <input id="${prefix}-date" type="date" value="${esc(toInputDate(sh.shippingDate) || toInputDate(new Date()))}" />
      </div>
      <div class="field">
        <label>Expected Delivery</label>
        <input id="${prefix}-eta" type="date" value="${esc(toInputDate(sh.expectedDeliveryDate))}" />
      </div>
      <div class="field col-span-2">
        <label>Delivery Notes</label>
        <textarea id="${prefix}-notes" rows="2" placeholder="Optional dispatch instructions or courier remark">${esc(sh.notes || '')}</textarea>
      </div>
    </div>
  `;
}

function bindCourierFieldToggles(container, prefix, onChange = null) {
  const sel = container.querySelector(`#${prefix}-courier`);
  const sync = () => {
    const val = sel.value;
    const local = isLocalDelivery(val);
    container.querySelector(`#${prefix}-custom-wrap`)?.classList.toggle('hidden', val !== 'Other');
    container.querySelector(`#${prefix}-awb-wrap`)?.classList.toggle('hidden', local);
    container.querySelector(`#${prefix}-url-wrap`)?.classList.toggle('hidden', local);
    container.querySelector(`#${prefix}-rider-wrap`)?.classList.toggle('hidden', !local);
  };
  sel.onchange = () => { sync(); onChange?.(); };
  sync();
}

function readCourierFields(container, prefix, order, fallbackStatus = 'Shipped') {
  const sel = container.querySelector(`#${prefix}-courier`).value;
  const custom = (container.querySelector(`#${prefix}-courier-custom`)?.value || '').trim();
  const courier = sel === 'Other' ? custom : sel;
  const local = isLocalDelivery(courier);
  const statusEl = container.querySelector(`#${prefix}-status`);
  const codEl = container.querySelector(`#${prefix}-cod`);
  const prev = order.shipment || {};

  const data = {
    courier,
    trackingNumber: local ? '' : (container.querySelector(`#${prefix}-awb`)?.value || '').trim(),
    trackingUrl: local ? '' : (container.querySelector(`#${prefix}-url`)?.value || '').trim(),
    riderNote: local ? (container.querySelector(`#${prefix}-rider`)?.value || '').trim() : '',
    shippingDate: container.querySelector(`#${prefix}-date`)?.value || '',
    expectedDeliveryDate: container.querySelector(`#${prefix}-eta`)?.value || '',
    status: statusEl ? statusEl.value : (prev.status || fallbackStatus),
    notes: (container.querySelector(`#${prefix}-notes`)?.value || '').trim(),
    attempts: Number(prev.attempts || 0),
    events: Array.isArray(prev.events) ? [...prev.events] : [],
    updatedAt: new Date().toISOString()
  };

  if (codEl) {
    data.codAmount = Math.max(0, Number(codEl.value || 0));
  } else if (prev.codAmount !== undefined) {
    data.codAmount = Number(prev.codAmount);
  }
  return data;
}

async function saveDispatchUpdate(order, shipmentData, { markShipped = false, markCodPaid = false, note = '' } = {}, app) {
  const { state } = app;
  const prevSh = order.shipment || {};
  const nowIso = new Date().toISOString();
  const local = isLocalDelivery(shipmentData.courier);
  const eventNote = note || (local
    ? `Local Delivery${shipmentData.riderNote ? ` — ${shipmentData.riderNote}` : ''}`
    : `${shipmentData.courier}${shipmentData.trackingNumber ? ` · AWB ${shipmentData.trackingNumber}` : ''}`);

  const events = [...(shipmentData.events || [])];
  const changed = prevSh.courier !== shipmentData.courier
    || prevSh.trackingNumber !== shipmentData.trackingNumber
    || prevSh.riderNote !== shipmentData.riderNote
    || prevSh.status !== shipmentData.status
    || markShipped;
  if (changed) {
    events.push({
      status: markShipped ? 'Shipped' : shipmentData.status,
      at: nowIso,
      by: state.admin.email,
      note: eventNote
    });
  }
  if (markShipped && ['Packed', 'Pending', 'Confirmed'].includes(shipmentData.status)) {
    shipmentData.status = 'Shipped';
  }
  shipmentData.events = events;

  const updates = { shipment: shipmentData, updatedAt: serverTimestamp() };
  const history = [...(order.statusHistory || [])];

  if (shipmentData.status === 'Delivered' && order.status !== 'Delivered') {
    updates.status = 'Delivered';
    updates.deliveredAt = serverTimestamp();
    history.push({ status: 'Delivered', at: nowIso, by: state.admin.email, note: eventNote });
    if (markCodPaid && isUnpaidCod(order)) {
      updates.paymentStatus = 'Paid';
      updates.paymentVerified = true;
      updates.paymentCollectedAt = serverTimestamp();
      updates.paymentVerifiedAt = serverTimestamp();
      updates.paymentVerifiedBy = state.admin.email;
      updates.paymentVerificationNote = note || 'COD collected on delivery';
      history.push({ action: 'COD Payment Collected', status: 'Paid', at: nowIso, by: state.admin.email, note: updates.paymentVerificationNote });
    }
    updates.statusHistory = history;
  } else if (markShipped && ['Pending', 'Confirmed'].includes(order.status || 'Pending')) {
    updates.status = 'Shipped';
    updates.shippedAt = order.shippedAt || serverTimestamp();
    history.push({ status: 'Shipped', at: nowIso, by: state.admin.email, note: eventNote });
    updates.statusHistory = history;
  } else if (shipmentData.status === 'RTO') {
    updates.rtoAt = serverTimestamp();
    history.push({ action: 'Shipment RTO', status: 'RTO', at: nowIso, by: state.admin.email, note: eventNote });
    updates.statusHistory = history;
  } else if (changed) {
    history.push({ action: `Shipment: ${shipmentData.status}`, status: order.status || 'Shipped', at: nowIso, by: state.admin.email, note: eventNote });
    updates.statusHistory = history;
  }

  await updateDoc(doc(db, COLLECTIONS.orders, order.id), updates);
  await app.log('SHIPMENT_UPDATED', 'order', order.id, `${order.orderNumber || order.id}: ${eventNote}`, prevSh, shipmentData);
}

async function confirmSingleOrder(order, app) {
  const { state } = app;
  const nowIso = new Date().toISOString();
  const history = [...(order.statusHistory || []), {
    status: 'Confirmed', at: nowIso, by: state.admin.email, note: 'Order confirmed'
  }];
  await updateDoc(doc(db, COLLECTIONS.orders, order.id), {
    status: 'Confirmed',
    confirmedAt: order.confirmedAt || serverTimestamp(),
    statusHistory: history,
    updatedAt: serverTimestamp()
  });
  await app.log('ORDER_STATUS_UPDATED', 'order', order.id, `${order.status || 'Pending'} → Confirmed`, { status: order.status }, { status: 'Confirmed' });
}

function openMarkDeliveredModal(order, app, onDone = () => {}) {
  const unpaidCod = isUnpaidCod(order);
  const codAmt = getCodCollectionAmount(order);
  app.openModal({
    title: `Mark Delivered — #${order.orderNumber || order.id}`,
    body: `
      <div class="field"><label>Delivery Note (Optional)</label><input id="md-note" type="text" placeholder="e.g. Handed to customer at reception" /></div>
      ${unpaidCod ? `
        <label class="checkbox-label mt-2">
          <input type="checkbox" id="md-cod-paid" checked />
          <span>Mark COD payment of <strong>${esc(app.fmtMoney(codAmt))}</strong> as <strong>Paid / Collected</strong></span>
        </label>` : `<p class="text-xs text-muted mt-2">Payment is already settled (${esc(order.paymentMethod || 'UPI')} · ${esc(order.paymentStatus || 'Paid')}).</p>`}
    `,
    footer: `<button class="btn btn-secondary" id="md-cancel">Cancel</button><button class="btn btn-success" id="md-ok">Confirm Delivered</button>`,
    onMount: (mb, mf) => {
      mf.querySelector('#md-cancel').onclick = app.closeModal;
      mf.querySelector('#md-ok').onclick = (e) => app.withBtnLoading(e.currentTarget, async () => {
        const note = mb.querySelector('#md-note').value.trim();
        const markCodPaid = !!mb.querySelector('#md-cod-paid')?.checked;
        try {
          const nowIso = new Date().toISOString();
          const prevSh = order.shipment || {};
          const events = [...(prevSh.events || []), { status: 'Delivered', at: nowIso, by: app.state.admin.email, note: note || 'Marked delivered' }];
          const history = [...(order.statusHistory || []), { status: 'Delivered', at: nowIso, by: app.state.admin.email, note: note || 'Marked delivered' }];
          const updates = {
            status: 'Delivered',
            deliveredAt: serverTimestamp(),
            shipment: { ...prevSh, status: 'Delivered', events, updatedAt: nowIso },
            statusHistory: history,
            updatedAt: serverTimestamp()
          };
          if (markCodPaid && unpaidCod) {
            updates.paymentStatus = 'Paid';
            updates.paymentVerified = true;
            updates.paymentCollectedAt = serverTimestamp();
            updates.paymentVerifiedAt = serverTimestamp();
            updates.paymentVerifiedBy = app.state.admin.email;
            updates.paymentVerificationNote = note || `COD collected on delivery (${app.fmtMoney(codAmt)})`;
            history.push({ action: 'COD Payment Collected', status: 'Paid', at: nowIso, by: app.state.admin.email, note: updates.paymentVerificationNote });
          }
          await updateDoc(doc(db, COLLECTIONS.orders, order.id), updates);
          await app.log('ORDER_DELIVERED', 'order', order.id, `Delivered${markCodPaid && unpaidCod ? ' (COD Paid)' : ''}`, { status: order.status }, { status: 'Delivered', paymentStatus: updates.paymentStatus ?? order.paymentStatus });
          await app.refresh(['orders']);
          app.closeModal();
          app.toast(`Order marked Delivered${markCodPaid && unpaidCod ? ' · COD Paid' : ''}.`, 'success');
          onDone();
        } catch (err) { app.toast(friendlyFirebaseError(err), 'error'); }
      }, 'Saving…');
    }
  });
}

function openFailedAttemptModal(order, app, onDone = () => {}) {
  app.openModal({
    title: `Log Failed Delivery Attempt — #${order.orderNumber || order.id}`,
    subtitle: `Current failed attempts recorded: ${Number(order.shipment?.attempts || 0)}`,
    body: `
      <div class="field">
        <label>Reason *</label>
        <input id="fa-reason" type="text" placeholder="e.g. Customer unreachable / Door locked / Rescheduled" />
      </div>
    `,
    footer: `<button class="btn btn-secondary" id="fa-cancel">Cancel</button><button class="btn btn-danger" id="fa-ok">Log Failed Attempt</button>`,
    onMount: (mb, mf) => {
      mf.querySelector('#fa-cancel').onclick = app.closeModal;
      mf.querySelector('#fa-ok').onclick = (e) => app.withBtnLoading(e.currentTarget, async () => {
        const reason = mb.querySelector('#fa-reason').value.trim();
        if (!reason) return app.toast('Enter a reason for the failed delivery attempt.', 'warning');
        try {
          const nowIso = new Date().toISOString();
          const prevSh = order.shipment || {};
          const nextAttempts = Number(prevSh.attempts || 0) + 1;
          const events = [...(prevSh.events || []), { status: 'Delivery Attempt Failed', at: nowIso, by: app.state.admin.email, note: `Attempt #${nextAttempts}: ${reason}` }];
          const history = [...(order.statusHistory || []), { action: `Delivery Attempt Failed (#${nextAttempts})`, status: order.status || 'Shipped', at: nowIso, by: app.state.admin.email, note: reason }];
          await updateDoc(doc(db, COLLECTIONS.orders, order.id), {
            shipment: { ...prevSh, status: 'Delivery Attempt Failed', attempts: nextAttempts, events, updatedAt: nowIso },
            statusHistory: history,
            updatedAt: serverTimestamp()
          });
          await app.log('DELIVERY_ATTEMPT_FAILED', 'order', order.id, `Attempt #${nextAttempts}: ${reason}`);
          await app.refresh(['orders']);
          app.closeModal();
          app.toast(`Failed attempt #${nextAttempts} logged.`, 'warning');
          onDone();
        } catch (err) { app.toast(friendlyFirebaseError(err), 'error'); }
      }, 'Logging…');
    }
  });
}

function openRtoModal(order, app, onDone = () => {}) {
  app.openModal({
    title: `Mark RTO (Return to Origin) — #${order.orderNumber || order.id}`,
    body: `
      <div class="alert alert-warning text-xs">Marks shipment status as <strong>RTO</strong> and records an audit entry. Restocking is duplicate-protected.</div>
      <div class="field"><label>RTO Reason *</label><input id="rto-reason" type="text" placeholder="e.g. Customer refused COD parcel / 3 failed attempts" /></div>
      <label class="checkbox-label mt-2">
        <input type="checkbox" id="rto-restock" ${order.stockRestored ? 'disabled' : ''} />
        <span>${order.stockRestored ? 'Stock already restored for this order' : 'Restore active item quantities to inventory (only once parcel is physically back)'}</span>
      </label>
      <label class="checkbox-label mt-2">
        <input type="checkbox" id="rto-cancel-order" />
        <span>Also set Order status to <strong>Cancelled</strong></span>
      </label>
    `,
    footer: `<button class="btn btn-secondary" id="rto-no">Cancel</button><button class="btn btn-danger" id="rto-yes">Confirm RTO</button>`,
    onMount: (mb, mf) => {
      mf.querySelector('#rto-no').onclick = app.closeModal;
      mf.querySelector('#rto-yes').onclick = (e) => app.withBtnLoading(e.currentTarget, async () => {
        const reason = mb.querySelector('#rto-reason').value.trim();
        const restock = mb.querySelector('#rto-restock').checked;
        const cancelOrder = mb.querySelector('#rto-cancel-order').checked;
        if (!reason) return app.toast('Enter an RTO reason.', 'warning');
        try {
          const nowIso = new Date().toISOString();
          const prevSh = order.shipment || {};
          const events = [...(prevSh.events || []), { status: 'RTO', at: nowIso, by: app.state.admin.email, note: reason }];
          const history = [...(order.statusHistory || []), { action: 'Shipment RTO', status: cancelOrder ? 'Cancelled' : (order.status || 'Shipped'), at: nowIso, by: app.state.admin.email, note: reason }];
          const updates = {
            shipment: { ...prevSh, status: 'RTO', events, updatedAt: nowIso },
            rtoAt: serverTimestamp(),
            rtoReason: reason,
            statusHistory: history,
            updatedAt: serverTimestamp()
          };
          if (cancelOrder) {
            updates.status = 'Cancelled';
            updates.cancelledAt = serverTimestamp();
            updates.cancellationReason = `RTO: ${reason}`;
          }
          if (restock && !order.stockRestored) {
            for (const it of activeItemsOf(order)) {
              if (it.activeQty > 0 && it.productId && it.size) {
                await adjustProductSizeStock({
                  productId: it.productId, size: it.size, delta: it.activeQty,
                  movementType: 'ORDER_RESTOCK',
                  reason: `RTO return received: ${reason}`,
                  relatedRef: order.orderNumber || order.id,
                  adminProfile: app.state.admin
                });
              }
            }
            updates.stockRestored = true;
            updates.restockedAt = serverTimestamp();
          }
          await updateDoc(doc(db, COLLECTIONS.orders, order.id), updates);
          await app.log('ORDER_RTO', 'order', order.id, `RTO: ${reason}${restock && !order.stockRestored ? ' (restocked)' : ''}`);
          await app.refresh(['orders', 'products', 'inventoryLogs']);
          app.closeModal();
          app.toast('Shipment marked RTO.', 'warning');
          onDone();
        } catch (err) { app.toast(friendlyFirebaseError(err), 'error'); }
      }, 'Saving…');
    }
  });
}

function openInlineUpiVerifyModal(order, approve, app, onDone = () => {}) {
  app.openModal({
    title: `${approve ? 'Verify' : 'Reject'} UPI Payment — #${order.orderNumber || order.id}`,
    body: `
      <div class="alert alert-info">Expected: <strong>${esc(app.fmtMoney(order.total))}</strong> · UTR: <strong class="mono">${esc(order.utr || 'None')}</strong></div>
      <div class="field"><label>Verification Notes ${approve ? '(Confirm bank statement match)' : '(Mandatory rejection reason)'}</label>
      <textarea id="iupi-note" placeholder="${approve ? 'Matched in bank statement ref #...' : 'UTR not found / amount mismatch'}"></textarea></div>
    `,
    footer: `<button class="btn btn-secondary" id="iu-cancel">Cancel</button><button class="btn ${approve ? 'btn-success' : 'btn-danger'}" id="iu-ok">${approve ? 'Confirm Verified' : 'Mark Rejected'}</button>`,
    onMount: (mb, mf) => {
      mf.querySelector('#iu-cancel').onclick = app.closeModal;
      mf.querySelector('#iu-ok').onclick = (e) => app.withBtnLoading(e.currentTarget, async () => {
        const note = mb.querySelector('#iupi-note').value.trim();
        if (!approve && !note) return app.toast('Rejection reason is mandatory.', 'warning');
        try {
          const nowIso = new Date().toISOString();
          const history = [...(order.statusHistory || []), {
            action: approve ? 'UPI Payment Verified' : 'UPI Payment Rejected',
            status: order.status || 'Pending', at: nowIso, by: app.state.admin.email, note
          }];
          await updateDoc(doc(db, COLLECTIONS.orders, order.id), {
            paymentVerified: approve,
            paymentStatus: approve ? 'Verified' : 'Rejected',
            paymentVerificationNote: note,
            paymentVerifiedBy: app.state.admin.email,
            paymentVerifiedAt: serverTimestamp(),
            statusHistory: history,
            updatedAt: serverTimestamp()
          });
          await app.log(approve ? 'PAYMENT_VERIFIED' : 'PAYMENT_REJECTED', 'order', order.id, `UPI ${approve ? 'verified' : 'rejected'} (${order.utr || 'no UTR'})`, { paymentStatus: order.paymentStatus }, { paymentStatus: approve ? 'Verified' : 'Rejected', note });
          await app.refresh(['orders']);
          app.closeModal();
          app.toast(`Payment marked as ${approve ? 'Verified' : 'Rejected'}.`, approve ? 'success' : 'warning');
          onDone();
        } catch (err) { app.toast(friendlyFirebaseError(err), 'error'); }
      }, 'Updating…');
    }
  });
}

function openDispatchModal(o, app, onDone = () => {}) {
  let draftCtl = null;
  const sh = o.shipment || {};
  app.openModal({
    title: `Dispatch / Shipment — #${o.orderNumber || o.id}`,
    subtitle: `${o.customerName || o.shippingAddress?.name || 'Customer'} · ${[o.shippingAddress?.city, o.shippingAddress?.pincode].filter(Boolean).join(' ')}`,
    body: `
      <div id="sh-draft-slot"></div>
      <div style="display:flex;justify-content:flex-end;margin-bottom:6px"><span class="draft-status-pill hidden" data-draft-indicator></span></div>
      ${renderCourierFieldsHtml('sh', o, sh, { showStatusSelect: true })}
      <label class="checkbox-label mt-2">
        <input type="checkbox" id="sh-mark-order" ${['Pending', 'Confirmed'].includes(o.status || 'Pending') ? 'checked' : ''} />
        <span>Also move order status to <strong>Shipped</strong></span>
      </label>
      ${isUnpaidCod(o) ? `
        <label class="checkbox-label mt-1 hidden" id="sh-cod-paid-wrap">
          <input type="checkbox" id="sh-cod-paid" checked />
          <span>Mark COD payment as <strong>Paid / Collected</strong> if setting Shipment Status to Delivered</span>
        </label>` : ''}
    `,
    footer: `<button type="button" class="btn btn-secondary" id="sh-draft" style="margin-right:auto">${icon('save', 14)} Save Draft</button><button class="btn btn-secondary" id="sh-cancel">Cancel</button><button class="btn btn-primary" id="sh-save">Save Shipment</button>`,
    onMount: (mb, mf) => {
      bindCourierFieldToggles(mb, 'sh');
      const statusSel = mb.querySelector('#sh-status');
      const codWrap = mb.querySelector('#sh-cod-paid-wrap');
      const syncCodWrap = () => codWrap?.classList.toggle('hidden', statusSel?.value !== 'Delivered');
      statusSel?.addEventListener('change', syncCodWrap);
      syncCodWrap();

      draftCtl = app.attachFormDraft(mb, {
        key: `dispatch:${o.id}`, bannerHost: mb.querySelector('#sh-draft-slot'), saveBtn: mf.querySelector('#sh-draft'),
        getData: () => ({
          courier: mb.querySelector('#sh-courier').value,
          courierCustom: mb.querySelector('#sh-courier-custom')?.value || '',
          awb: mb.querySelector('#sh-awb')?.value || '',
          url: mb.querySelector('#sh-url')?.value || '',
          rider: mb.querySelector('#sh-rider')?.value || '',
          cod: mb.querySelector('#sh-cod')?.value ?? '',
          date: mb.querySelector('#sh-date').value,
          eta: mb.querySelector('#sh-eta').value,
          status: mb.querySelector('#sh-status').value,
          notes: mb.querySelector('#sh-notes').value
        }),
        applyData: (d) => {
          if (d.courier) { mb.querySelector('#sh-courier').value = d.courier; bindCourierFieldToggles(mb, 'sh'); }
          if (mb.querySelector('#sh-courier-custom')) mb.querySelector('#sh-courier-custom').value = d.courierCustom || '';
          if (mb.querySelector('#sh-awb')) mb.querySelector('#sh-awb').value = d.awb || '';
          if (mb.querySelector('#sh-url')) mb.querySelector('#sh-url').value = d.url || '';
          if (mb.querySelector('#sh-rider')) mb.querySelector('#sh-rider').value = d.rider || '';
          if (mb.querySelector('#sh-cod') && d.cod !== '') mb.querySelector('#sh-cod').value = d.cod;
          if (d.date) mb.querySelector('#sh-date').value = d.date;
          mb.querySelector('#sh-eta').value = d.eta || '';
          if (d.status) { mb.querySelector('#sh-status').value = d.status; syncCodWrap(); }
          mb.querySelector('#sh-notes').value = d.notes || '';
        }
      });

      mf.querySelector('#sh-cancel').onclick = app.closeModal;
      mf.querySelector('#sh-save').onclick = (e) => app.withBtnLoading(e.currentTarget, async () => {
        const shipment = readCourierFields(mb, 'sh', o);
        if (!shipment.courier) return app.toast('Enter the courier name.', 'warning');
        const markShipped = mb.querySelector('#sh-mark-order').checked && ['Pending', 'Confirmed'].includes(o.status || 'Pending');
        const markCodPaid = !!mb.querySelector('#sh-cod-paid')?.checked;
        try {
          await saveDispatchUpdate(o, shipment, { markShipped, markCodPaid }, app);
          draftCtl?.clear();
          await app.refresh(['orders']);
          app.closeModal();
          app.toast(markShipped ? 'Dispatched & marked Shipped.' : 'Shipment details updated.', 'success');
          onDone();
        } catch (err) { app.toast(friendlyFirebaseError(err), 'error'); }
      }, 'Saving…');
    },
    onClose: () => draftCtl?.destroy()
  });
}

export async function renderOrders(root, { app, params = {} }) {
  if (params.search !== undefined) { orderUi.search = params.search; orderUi.page = 1; }
  const { state, fmtMoney } = app;
  const pageSize = DEFAULT_PAGE_SIZE;
  const allOrders = state.cache.orders;
  const existingIds = new Set(allOrders.map(o => o.id));
  orderUi.selected.forEach(id => { if (!existingIds.has(id)) orderUi.selected.delete(id); });

  const baseFiltered = allOrders.filter(o => {
    const q = orderUi.search.trim().toLowerCase();
    if (q) {
      const hay = [
        o.id, o.orderNumber, o.customerName, o.customerPhone, o.customerEmail,
        o.utr, o.shippingAddress?.city, o.shippingAddress?.pincode,
        o.shipment?.courier, o.shipment?.trackingNumber, o.shipment?.riderNote
      ].join(' ').toLowerCase();
      if (!hay.includes(q)) return false;
    }
    if (orderUi.payment && String(o.paymentMethod || '').toUpperCase() !== orderUi.payment) return false;
    if (orderUi.dateFrom || orderUi.dateTo) {
      const d = getOrderDate(o);
      if (!d) return false;
      if (orderUi.dateFrom && d < new Date(orderUi.dateFrom + 'T00:00:00')) return false;
      if (orderUi.dateTo && d > new Date(orderUi.dateTo + 'T23:59:59')) return false;
    }
    return true;
  });

  const queues = [
    { id: 'all', label: 'All' },
    { id: 'upi_hold', label: 'UPI Hold' },
    { id: 'to_confirm', label: 'To Confirm' },
    { id: 'ready_to_ship', label: 'Ready to Ship' },
    { id: 'shipped', label: 'Shipped' },
    { id: 'issues', label: 'Issues' },
    { id: 'delivered', label: 'Delivered' },
    { id: 'cancelled', label: 'Cancelled' }
  ];
  const queueCounts = Object.fromEntries(queues.map(q => [q.id, baseFiltered.filter(o => matchesOrderQueue(o, q.id)).length]));
  const filtered = baseFiltered.filter(o => matchesOrderQueue(o, orderUi.queue));

  const totalPages = Math.max(1, Math.ceil(filtered.length / pageSize));
  orderUi.page = Math.min(orderUi.page, totalPages);
  const rows = filtered.slice((orderUi.page - 1) * pageSize, orderUi.page * pageSize);
  const allVisibleSelected = rows.length > 0 && rows.every(o => orderUi.selected.has(o.id));
  const selectedOrders = allOrders.filter(o => orderUi.selected.has(o.id));

  const kpiCards = [
    { id: 'all', label: 'Total Orders', icon: 'bag', tone: 'violet', tag: `${fmtNum(baseFiltered.length)} matched` },
    { id: 'upi_hold', label: 'Pending Payment', icon: 'wallet', tone: 'teal', tag: queueCounts.upi_hold ? 'Verify UTR' : 'Clear', cls: queueCounts.upi_hold ? 'warn' : 'up' },
    { id: 'to_confirm', label: 'To Confirm', icon: 'clock', tone: 'amber', tag: queueCounts.to_confirm ? 'Action needed' : 'Clear', cls: queueCounts.to_confirm ? 'warn' : 'up' },
    { id: 'ready_to_ship', label: 'Ready to Ship', icon: 'clipboard', tone: 'sky', tag: 'Pack & label' },
    { id: 'shipped', label: 'In Transit', icon: 'truck', tone: 'rose', tag: 'With courier' },
    { id: 'delivered', label: 'Delivered', icon: 'checkCircle', tone: 'mint', tag: 'Completed', cls: 'up' },
    { id: 'cancelled', label: 'Cancelled', icon: 'xCircle', tone: 'gold', tag: 'Voided', cls: queueCounts.cancelled ? 'down' : 'flat' },
    { id: 'issues', label: 'Issues / RTO', icon: 'alertTriangle', tone: 'coral', tag: queueCounts.issues ? 'Review' : 'None', cls: queueCounts.issues ? 'down' : 'up' }
  ];

  root.innerHTML = `
    <div class="view-header">
      <div class="view-header-meta">
        <h2 style="font-size:24px;letter-spacing:-0.025em">Order Management</h2>
        <p>Monitor orders, payments, and fulfillment in one place.</p>
      </div>
      <div class="btn-row">
        <button class="btn btn-secondary" id="ord-export-btn" style="height:38px;border-radius:10px">${icon('download', 15)} Export CSV</button>
        <button class="btn btn-secondary" id="ord-reports-btn" style="height:38px;border-radius:10px">${icon('eye', 15)} View Reports</button>
        <button class="btn btn-primary" id="ord-create-btn" style="height:38px;border-radius:10px">${icon('plus', 15)} New Order</button>
      </div>
    </div>

    <div class="ox-kpi-grid mb-4">
      ${kpiCards.map(c => `
        <button type="button" class="ox-kpi-card ${orderUi.queue === c.id ? 'active' : ''}" data-oqueue="${c.id}">
          <div class="ox-kpi-top">
            <div class="ox-kpi-title">
              <span class="ox-kpi-icon ${c.tone}">${icon(c.icon, 16)}</span>
              <span class="ox-kpi-label">${esc(c.label)}</span>
            </div>
            <span class="ox-kpi-arrow">${icon('arrowUpRight', 15)}</span>
          </div>
          <div class="ox-kpi-bottom">
            <span class="ox-kpi-value">${fmtNum(queueCounts[c.id])}</span>
            <span class="ox-trend ${c.cls || 'flat'}">${esc(c.tag)}</span>
          </div>
        </button>`).join('')}
    </div>

    ${selectedOrders.length ? `
      <div class="bulk-bar mb-3">
        <strong>${selectedOrders.length} selected</strong>
        <div class="btn-row" style="flex-wrap:wrap">
          <button class="btn btn-sm btn-primary" id="ord-bulk-confirm">${icon('check', 13)} Confirm</button>
          <button class="btn btn-sm btn-secondary" id="ord-bulk-slip">${icon('clipboard', 13)} Packing Slips</button>
          <button class="btn btn-sm btn-secondary" id="ord-bulk-label">${icon('printer', 13)} Shipping Labels</button>
          <button class="btn btn-sm btn-secondary" id="ord-bulk-manifest">${icon('download', 13)} Manifest CSV</button>
          <button class="btn btn-sm btn-ghost" id="ord-bulk-clear">Clear</button>
        </div>
      </div>` : ''}

    <div class="panel">
      <div class="toolbar">
        <div class="search-field">${icon('search', 14)}<input id="ord-search" type="search" placeholder="Order ID, customer, phone, city/PIN, UTR, AWB…" value="${esc(orderUi.search)}" /></div>
        <select id="ord-pay">
          <option value="">All Payments</option>
          <option value="COD" ${orderUi.payment === 'COD' ? 'selected' : ''}>COD</option>
          <option value="UPI" ${orderUi.payment === 'UPI' ? 'selected' : ''}>UPI</option>
        </select>
        <input type="date" id="ord-from" value="${esc(orderUi.dateFrom)}" title="From date" />
        <input type="date" id="ord-to" value="${esc(orderUi.dateTo)}" title="To date" />
      </div>
      <div class="table-wrap desktop-only-table">
        <table class="data-table">
          <thead>
            <tr>
              <th style="width:36px"><input type="checkbox" id="ord-sel-all" ${allVisibleSelected ? 'checked' : ''} aria-label="Select visible orders" /></th>
              <th>Order</th><th>Customer / Destination</th><th>Items</th>
              <th class="num">Total</th><th>Payment</th><th>Fulfillment</th><th class="text-right" style="width:56px"></th>
            </tr>
          </thead>
          <tbody>
            ${rows.length ? rows.map(o => {
              const f = getOrderFlags(o);
              const sh = o.shipment || {};
              const local = isLocalDelivery(sh.courier);
              const addr = o.shippingAddress || {};
              const age = fmtRelativeAge(o.createdAt || o.createdAtMs);
              const codAmt = getCodCollectionAmount(o);
              return `
              <tr class="clickable-row" data-qp-row="${esc(o.id)}" style="cursor:pointer">
                <td><input type="checkbox" data-osel="${esc(o.id)}" ${orderUi.selected.has(o.id) ? 'checked' : ''} aria-label="Select order ${esc(o.orderNumber || o.id)}" /></td>
                <td>
                  <strong class="mono clickable-title" data-open-order="${esc(o.id)}">${esc(o.orderNumber || o.id.slice(0, 10))}</strong>
                  <div class="text-xs text-muted">${esc(fmtDate(o.createdAt || o.createdAtMs, true))}${age ? ` · ${esc(age)}` : ''}</div>
                  <div class="order-flags">
                    ${f.cancelReq ? `<span class="flag-chip danger">Cancel Req</span>` : ''}
                    ${f.rto ? `<span class="flag-chip danger">RTO</span>` : ''}
                    ${f.failedAttempt ? `<span class="flag-chip danger">Failed ×${Number(sh.attempts || 1)}</span>` : ''}
                    ${f.unverifiedUpi ? `<span class="flag-chip warn">Verify UPI</span>` : ''}
                    ${o.isManualOrder ? `<span class="flag-chip">Manual</span>` : ''}
                  </div>
                </td>
                <td>
                  <div class="fw-600">${esc(o.customerName || addr.name || 'Customer')}</div>
                  <div class="text-xs text-muted">${esc([addr.city, addr.pincode].filter(Boolean).join(' ') || o.customerPhone || addr.phone || '')}</div>
                </td>
                <td class="text-sm">${(o.items || []).reduce((s, it) => s + Math.max(0, Number(it.quantity || 0) - Number(it.cancelledQty || 0)), 0)} unit(s)</td>
                <td class="num fw-600">${esc(fmtMoney(o.total || 0))}${o.refundedAmount ? `<div class="text-xs text-danger">-${esc(fmtMoney(o.refundedAmount))} ref</div>` : ''}</td>
                <td>
                  ${(() => {
                    const effPay = effectivePaymentStatus(o);
                    const payCls = o.paymentVerified ? 'badge-success' : (effPay === 'Cancelled' ? 'badge-danger' : (o.paymentMethod === 'UPI' ? 'badge-warning' : badgeClassForStatus(effPay)));
                    return `<span class="badge ${payCls}">${esc(o.paymentMethod || 'COD')} · ${esc(effPay)}</span>`;
                  })()}
                  ${f.unpaidCod ? `<div><span class="cod-amount-pill">Collect ${esc(fmtMoney(codAmt))}</span></div>` : ''}
                </td>
                <td>
                  <span class="badge ${badgeClassForStatus(o.status)}">${esc(o.status || 'Pending')}</span>
                  ${sh.courier ? `
                    <div class="order-courier-mini">
                      <span>${esc(sh.courier)}</span>
                      ${local
                        ? (sh.riderNote ? `<span class="text-muted truncate" style="max-width:130px">${esc(sh.riderNote)}</span>` : '')
                        : (sh.trackingUrl
                          ? `<a href="${esc(safeUrl(sh.trackingUrl))}" target="_blank" rel="noopener">${esc(sh.trackingNumber || 'Track')}</a>`
                          : (sh.trackingNumber ? `<span class="mono text-muted">${esc(sh.trackingNumber)}</span>` : ''))}
                    </div>` : ''}
                </td>
                <td class="text-right">${app.renderKebabTrigger(`ord:${o.id}`)}</td>
              </tr>`;
            }).join('') : `<tr><td colspan="8"><div class="empty-state"><strong>No orders in this queue</strong><p>Switch queue tabs or adjust filters to view other orders.</p></div></td></tr>`}
          </tbody>
        </table>
      </div>
      <div class="mobile-card-list">
        ${rows.length ? rows.map(o => {
          const f = getOrderFlags(o);
          const sh = o.shipment || {};
          const local = isLocalDelivery(sh.courier);
          const addr = o.shippingAddress || {};
          const age = fmtRelativeAge(o.createdAt || o.createdAtMs);
          const codAmt = getCodCollectionAmount(o);
          const units = (o.items || []).reduce((s, it) => s + Math.max(0, Number(it.quantity || 0) - Number(it.cancelledQty || 0)), 0);
          return `
          <div class="mobile-entity-card ${orderUi.selected.has(o.id) ? 'selected' : ''}">
            <div class="mec-head">
              <div class="mec-head-left">
                <input type="checkbox" data-osel="${esc(o.id)}" ${orderUi.selected.has(o.id) ? 'checked' : ''} aria-label="Select order ${esc(o.orderNumber || o.id)}" />
                <div class="mec-title-wrap">
                  <strong class="mono clickable-title" data-open-order="${esc(o.id)}">${esc(o.orderNumber || o.id.slice(0, 10))}</strong>
                  <span class="text-xs text-muted">${esc(fmtDate(o.createdAt || o.createdAtMs, true))}${age ? ` · ${esc(age)}` : ''}</span>
                </div>
              </div>
              <div class="mec-head-right">
                <strong class="tabular text-sm">${esc(fmtMoney(o.total || 0))}</strong>
                ${app.renderKebabTrigger(`ord:${o.id}`)}
              </div>
            </div>
            <div class="mec-meta-row">
              <span class="fw-600 truncate">${esc(o.customerName || addr.name || 'Customer')}</span>
              <span class="text-xs text-muted">${units} unit(s)${o.refundedAmount ? ` · <span class="text-danger">-${esc(fmtMoney(o.refundedAmount))}</span>` : ''}</span>
            </div>
            <div class="text-xs text-muted">${esc([addr.city, addr.pincode].filter(Boolean).join(' ') || o.customerPhone || addr.phone || '')}</div>
            <div class="mec-badges">
              <span class="badge ${badgeClassForStatus(o.status)}">${esc(o.status || 'Pending')}</span>
              ${(() => {
                const effPay = effectivePaymentStatus(o);
                const payCls = o.paymentVerified ? 'badge-success' : (effPay === 'Cancelled' ? 'badge-danger' : (o.paymentMethod === 'UPI' ? 'badge-warning' : badgeClassForStatus(effPay)));
                return `<span class="badge ${payCls}">${esc(o.paymentMethod || 'COD')} · ${esc(effPay)}</span>`;
              })()}
              ${f.unpaidCod ? `<span class="cod-amount-pill" style="margin-top:0">Collect ${esc(fmtMoney(codAmt))}</span>` : ''}
              ${f.cancelReq ? `<span class="flag-chip danger">Cancel Req</span>` : ''}
              ${f.rto ? `<span class="flag-chip danger">RTO</span>` : ''}
              ${f.failedAttempt ? `<span class="flag-chip danger">Failed ×${Number(sh.attempts || 1)}</span>` : ''}
              ${f.unverifiedUpi ? `<span class="flag-chip warn">Verify UPI</span>` : ''}
              ${o.isManualOrder ? `<span class="flag-chip">Manual</span>` : ''}
            </div>
            ${sh.courier ? `
              <div class="order-courier-mini">
                <span>${esc(sh.courier)}</span>
                ${local
                  ? (sh.riderNote ? `<span class="text-muted truncate">${esc(sh.riderNote)}</span>` : '')
                  : (sh.trackingUrl
                    ? `<a href="${esc(safeUrl(sh.trackingUrl))}" target="_blank" rel="noopener">${esc(sh.trackingNumber || 'Track')}</a>`
                    : (sh.trackingNumber ? `<span class="mono text-muted">${esc(sh.trackingNumber)}</span>` : ''))}
              </div>` : ''}
          </div>`;
        }).join('') : `<div class="empty-state"><strong>No orders in this queue</strong><p>Switch queue tabs or adjust filters to view other orders.</p></div>`}
      </div>
      <div class="pagination">
        <span>Page ${orderUi.page} of ${totalPages} (${filtered.length} total)</span>
        <div class="btn-row">
          <button class="btn btn-sm btn-secondary" id="ord-prev" ${orderUi.page <= 1 ? 'disabled' : ''}>Previous</button>
          <button class="btn btn-sm btn-secondary" id="ord-next" ${orderUi.page >= totalPages ? 'disabled' : ''}>Next</button>
        </div>
      </div>
    </div>
  `;

  root.querySelectorAll('[data-oqueue]').forEach(b => b.onclick = () => {
    orderUi.queue = b.dataset.oqueue; orderUi.page = 1; renderOrders(root, { app });
  });

  bindLiveSearch(root, 'ord-search', { onSearch: (v) => { orderUi.search = v; orderUi.page = 1; return renderOrders(root, { app }); } });
  root.querySelector('#ord-pay').onchange = (e) => { orderUi.payment = e.target.value; orderUi.page = 1; renderOrders(root, { app }); };
  root.querySelector('#ord-from').onchange = (e) => { orderUi.dateFrom = e.target.value; orderUi.page = 1; renderOrders(root, { app }); };
  root.querySelector('#ord-to').onchange = (e) => { orderUi.dateTo = e.target.value; orderUi.page = 1; renderOrders(root, { app }); };
  root.querySelector('#ord-prev').onclick = () => { orderUi.page--; renderOrders(root, { app }); };
  root.querySelector('#ord-next').onclick = () => { orderUi.page++; renderOrders(root, { app }); };

  root.querySelector('#ord-sel-all').onchange = (e) => {
    rows.forEach(o => e.target.checked ? orderUi.selected.add(o.id) : orderUi.selected.delete(o.id));
    renderOrders(root, { app });
  };
  root.querySelectorAll('[data-osel]').forEach(cb => cb.onchange = () => {
    cb.checked ? orderUi.selected.add(cb.dataset.osel) : orderUi.selected.delete(cb.dataset.osel);
    renderOrders(root, { app });
  });

  root.querySelector('#ord-bulk-clear')?.addEventListener('click', () => { orderUi.selected.clear(); renderOrders(root, { app }); });
  root.querySelector('#ord-bulk-slip')?.addEventListener('click', () => app.printDocumentsBatch('Packing Slip', selectedOrders));
  root.querySelector('#ord-bulk-label')?.addEventListener('click', () => app.printDocumentsBatch('Shipping Label', selectedOrders));
  root.querySelector('#ord-bulk-manifest')?.addEventListener('click', () => exportCourierManifestCsv(selectedOrders, app));
  root.querySelector('#ord-bulk-confirm')?.addEventListener('click', (e) => app.withBtnLoading(e.currentTarget, async () => {
    let confirmed = 0, skippedUpi = 0, skippedOther = 0;
    for (const o of selectedOrders) {
      if ((o.status || 'Pending') !== 'Pending') { skippedOther++; continue; }
      if (isUnverifiedUpi(o)) { skippedUpi++; continue; }
      await confirmSingleOrder(o, app);
      confirmed++;
    }
    orderUi.selected.clear();
    await app.refresh(['orders']);
    const msg = [
      `Confirmed ${confirmed} order(s)`,
      skippedUpi ? `skipped ${skippedUpi} unverified UPI` : '',
      skippedOther ? `skipped ${skippedOther} non-pending` : ''
    ].filter(Boolean).join(' · ');
    app.toast(msg, confirmed ? 'success' : 'warning');
    renderOrders(root, { app });
  }, 'Confirming…'));

  root.querySelector('#ord-export-btn').onclick = () => {
    downloadCsv('xcmen-orders', ['orderId', 'date', 'customerName', 'phone', 'email', 'city', 'pincode', 'subtotal', 'discount', 'shippingFee', 'total', 'refundedAmount', 'paymentMethod', 'paymentStatus', 'codCollectionAmount', 'utr', 'status', 'courier', 'trackingNumber', 'trackingUrl', 'riderNote'],
      filtered.map(o => ({
        orderId: o.orderNumber || o.id, date: fmtDate(o.createdAt || o.createdAtMs, true),
        customerName: o.customerName || '', phone: o.customerPhone || '', email: o.customerEmail || '',
        city: o.shippingAddress?.city || '', pincode: o.shippingAddress?.pincode || '',
        subtotal: o.subtotal || 0, discount: o.discount || 0, shippingFee: o.shippingFee || 0,
        total: o.total || 0, refundedAmount: o.refundedAmount || 0,
        paymentMethod: o.paymentMethod || '', paymentStatus: o.paymentStatus || '',
        codCollectionAmount: isUnpaidCod(o) ? getCodCollectionAmount(o) : 0,
        utr: o.utr || '', status: o.status || '',
        courier: o.shipment?.courier || '', trackingNumber: o.shipment?.trackingNumber || '',
        trackingUrl: o.shipment?.trackingUrl || '', riderNote: o.shipment?.riderNote || ''
      })));
    app.toast('Orders exported to CSV.', 'success');
  };

  root.querySelector('#ord-reports-btn')?.addEventListener('click', () => app.navigate('reports'));
  root.querySelector('#ord-create-btn').onclick = () => openCreateOrderModal(app, () => renderOrders(root, { app }));

  root.querySelectorAll('[data-qp-row]').forEach(tr => {
    tr.onclick = (e) => {
      if (e.target.closest('input, button, a, .kebab-trigger, [data-open-order]')) return;
      const o = allOrders.find(x => x.id === tr.dataset.qpRow);
      if (!o) return;
      const firstIt = (o.items || [])[0] || {};
      const qty = (o.items || []).reduce((s, it) => s + Math.max(0, Number(it.quantity || 0) - Number(it.cancelledQty || 0)), 0);
      const canConfirm = (o.status || 'Pending') === 'Pending' && !isUnverifiedUpi(o);
      app.openQuickPeek(tr, `
        <div class="qp-head">
          <strong>Order Details</strong>
          <button type="button" class="icon-btn sm" id="qp-close" aria-label="Close quick view">×</button>
        </div>
        <div class="qp-item">
          <span class="ox-thumb-round">${esc(String(firstIt.styleCode || o.orderNumber || 'XC').slice(-2).toUpperCase())}</span>
          <div style="min-width:0;flex:1">
            <div class="fw-600 text-sm truncate">${esc(firstIt.title || firstIt.productTitle || o.customerName || 'Order')}</div>
            <div class="text-xs text-muted truncate">${esc(o.customerName || 'Customer')} · ${qty} unit(s)</div>
            <div style="display:flex;justify-content:space-between;margin-top:4px;font-size:13px">
              <strong class="tabular">${esc(fmtMoney(o.total || 0))}</strong>
              <span class="text-xs text-muted">${esc(o.paymentMethod || 'COD')}</span>
            </div>
          </div>
        </div>
        <div class="qp-meta">
          <div>
            <div class="mono fw-600">${esc(o.orderNumber || o.id.slice(0, 10))}</div>
            <div class="text-muted">${esc(fmtDate(o.createdAt || o.createdAtMs, true))}</div>
          </div>
          ${(() => {
            const effPay = effectivePaymentStatus(o);
            const payCls = o.paymentVerified ? 'badge-success' : (effPay === 'Cancelled' ? 'badge-danger' : (o.paymentMethod === 'UPI' ? 'badge-warning' : badgeClassForStatus(effPay)));
            return `<span class="badge ${payCls}">${esc(effPay)}</span>`;
          })()}
        </div>
        <div class="qp-actions">
          ${canConfirm ? `<button type="button" class="btn btn-sm btn-primary" id="qp-confirm">Confirm</button>` : ''}
          <button type="button" class="btn btn-sm btn-secondary" id="qp-open">Full Details →</button>
        </div>
      `, (el) => {
        el.querySelector('#qp-close').onclick = () => app.closeQuickPeek();
        el.querySelector('#qp-open').onclick = () => { app.closeQuickPeek(); openOrderDrawer(o.id, app, () => renderOrders(root, { app })); };
        el.querySelector('#qp-confirm')?.addEventListener('click', (ev) => app.withBtnLoading(ev.currentTarget, async () => {
          try {
            await confirmSingleOrder(o, app);
            app.closeQuickPeek();
            await app.refresh(['orders']);
            app.toast('Order confirmed.', 'success');
            renderOrders(root, { app });
          } catch (err) { app.toast(friendlyFirebaseError(err), 'error'); }
        }, '…'));
      });
    };
  });

  root.querySelectorAll('[data-open-order]').forEach(el => {
    el.onclick = () => openOrderDrawer(el.dataset.openOrder, app, () => renderOrders(root, { app }));
  });

  app.bindKebabMenus(root, (key) => {
    const o = allOrders.find(x => x.id === key.replace('ord:', ''));
    if (!o) return [];
    const st = o.status || 'Pending';
    const wa = app.buildWhatsAppUrl(o.customerPhone || o.shippingAddress?.phone, 'orderConfirmed', {
      customerName: o.customerName || o.shippingAddress?.name || 'Customer',
      orderId: o.orderNumber || o.id, total: fmtMoney(o.total || 0)
    });
    const waShip = o.shipment?.courier ? buildShippedWaUrl(o, app) : '';
    return [
      { label: 'Manage Order', icon: 'eye', onClick: () => openOrderDrawer(o.id, app, () => renderOrders(root, { app })) },
      ...(st === 'Pending' && !isUnverifiedUpi(o) ? [{ label: 'Confirm Order', icon: 'check', variant: 'success', onClick: async () => { try { await confirmSingleOrder(o, app); await app.refresh(['orders']); app.toast('Order confirmed.', 'success'); renderOrders(root, { app }); } catch (err) { app.toast(friendlyFirebaseError(err), 'error'); } } }] : []),
      ...(st === 'Confirmed' || st === 'Shipped' ? [{ label: st === 'Confirmed' ? 'Dispatch / Ship' : 'Update Shipment', icon: 'truck', onClick: () => openDispatchModal(o, app, () => renderOrders(root, { app })) }] : []),
      ...(st === 'Shipped' ? [{ label: 'Mark Delivered', icon: 'check', variant: 'success', onClick: () => openMarkDeliveredModal(o, app, () => renderOrders(root, { app })) }] : []),
      { separator: true },
      { label: 'Print Invoice', icon: 'printer', onClick: () => app.printDocument('Order Invoice', o) },
      { label: 'Print Receipt', icon: 'file', onClick: () => app.printDocument('Customer Receipt', o) },
      { label: 'Print Packing Slip', icon: 'clipboard', onClick: () => app.printDocument('Packing Slip', o) },
      { label: 'Print Shipping Label', icon: 'truck', onClick: () => app.printDocument('Shipping Label', o) },
      ...(wa || waShip ? [{ separator: true }] : []),
      ...(wa ? [{ label: 'WhatsApp Confirm', icon: 'message', href: wa }] : []),
      ...(waShip ? [{ label: 'WhatsApp Tracking', icon: 'message', href: waShip }] : [])
    ];
  });
}

function openCreateOrderModal(app, onCreated = () => {}) {
  const { state, fmtMoney, getCostPrice } = app;
  const products = state.cache.products;
  const defaultProd = products[0] || null;
  const firstSize = (p) => sortSizes(Object.keys(p?.sizeStock || {}))[0] || 'M';

  let items = [defaultProd ? {
    mode: 'catalog',
    productId: defaultProd.id,
    title: defaultProd.title || 'Product',
    colour: defaultProd.colour || 'Standard',
    category: defaultProd.categoryName || defaultProd.category || '',
    size: firstSize(defaultProd),
    sku: defaultProd.sizeSkus?.[firstSize(defaultProd)] || defaultProd.skuPrefix || '',
    quantity: 1,
    unitPrice: Number(defaultProd.price || 0)
  } : {
    mode: 'custom',
    productId: '',
    title: 'Classic Tee – Black',
    colour: 'Black',
    category: 'T-shirts',
    size: 'M',
    sku: 'TESTBLACKM',
    quantity: 1,
    unitPrice: 799
  }];

  const store = state.store || {};
  let pickers = [];
  let draftCtl = null;

  app.openModal({
    title: 'Create New Order',
    subtitle: 'Add a manual order received outside the website (e.g., WhatsApp, phone, or walk-in).',
    size: 'xl',
    body: `
      <div id="co-draft-slot"></div>
      <div style="display:flex;justify-content:space-between;align-items:center;gap:10px;flex-wrap:wrap" class="mb-3">
        <span class="text-xs text-muted">Starts as <strong>Pending</strong> (and <strong>Awaiting Verification</strong> if UPI).</span>
        <div class="btn-row">
          <span class="draft-status-pill hidden" data-draft-indicator></span>
          <button type="button" class="btn btn-sm btn-secondary" id="co-fill-sample">Fill Sample Customer</button>
        </div>
      </div>

      <div class="form-grid-3">
        <div class="field"><label>Customer Name *</label><input id="co-name" type="text" placeholder="Rahul Nair" /></div>
        <div class="field"><label>Phone *</label><input id="co-phone" type="tel" placeholder="9876543210" /></div>
        <div class="field"><label>Email</label><input id="co-email" type="email" placeholder="customer@example.com" /></div>
        <div class="field col-span-2"><label>Address Line 1 *</label><input id="co-line1" type="text" placeholder="14 MG Road, Near Metro" /></div>
        <div class="field"><label>City *</label><input id="co-city" type="text" placeholder="Kochi" /></div>
        <div class="field"><label>State</label><input id="co-state" type="text" placeholder="Kerala" /></div>
        <div class="field"><label>PIN Code *</label><input id="co-pin" type="text" inputmode="numeric" maxlength="6" placeholder="682016" /><span id="co-pin-status" class="hint"></span></div>
        <div class="field hidden" id="co-place-wrap"><label>Area / Post Office</label><select id="co-place"></select></div>
        <div class="field"><label>Customer Notes</label><input id="co-notes" type="text" placeholder="Optional delivery note" /></div>
      </div>

      <div class="panel mb-3">
        <div class="panel-header">
          <h3>Order Items (Searchable Product List)</h3>
          <div class="btn-row">
            ${products.length ? `<button type="button" class="btn btn-sm btn-secondary" id="co-add-cat">${icon('plus', 13)} Catalog Item</button>` : ''}
            <button type="button" class="btn btn-sm btn-secondary" id="co-add-custom">${icon('plus', 13)} Custom Item</button>
          </div>
        </div>
        <div class="panel-body" style="padding:0">
          <div id="co-items" class="table-wrap"></div>
        </div>
      </div>

      <div class="form-grid-3">
        <div class="field">
          <label>Payment Method</label>
          <select id="co-pay"><option value="COD">Cash on Delivery (COD)</option><option value="UPI">Manual UPI</option></select>
        </div>
        <div class="field">
          <label>UPI UTR / Ref (if UPI)</label>
          <input id="co-utr" type="text" class="mono" placeholder="412345678901" disabled />
        </div>
        <div class="field">
          <label>Coupon Code (Optional)</label>
          <input id="co-coupon" type="text" class="mono" style="text-transform:uppercase" placeholder="XCMEN10" />
        </div>
        <div class="field">
          <label>Discount Amount (${esc(app.currency())})</label>
          <input id="co-disc" type="number" min="0" step="0.01" value="0" />
        </div>
        <div class="field">
          <label>Shipping Fee (${esc(app.currency())}) <span class="text-xs text-muted">(KL ${esc(fmtMoney(store.flatShippingFee ?? 99))} · Out ${esc(fmtMoney(store.outsideKeralaShippingFee ?? 199))})</span></label>
          <input id="co-ship" type="number" min="0" step="0.01" value="${Number(store.flatShippingFee ?? 99)}" />
        </div>
        <div class="field">
          <label>Calculated Grand Total</label>
          <div id="co-total-display" class="fw-700 mono tabular" style="height:38px;display:flex;align-items:center;font-size:17px">${esc(fmtMoney(0))}</div>
        </div>
      </div>

      <label class="checkbox-label mt-1">
        <input type="checkbox" id="co-deduct" ${products.length ? '' : 'disabled'} />
        <span>Deduct catalog item quantities from inventory atomically (writes <code>ORDER_DEDUCTION</code> log)</span>
      </label>
    `,
    footer: `<button type="button" class="btn btn-secondary" id="co-draft" style="margin-right:auto">${icon('save', 14)} Save Draft</button><button class="btn btn-secondary" id="co-cancel">Cancel</button><button class="btn btn-primary" id="co-submit">Create Order</button>`,
    onMount: (mb, mf) => {
      const destroyPickers = () => { pickers.forEach(p => p?.destroy()); pickers = []; };
      let shipTouched = false;
      const computeTotals = () => {
        const subtotal = items.reduce((s, it) => s + Math.max(0, Number(it.quantity || 0)) * Math.max(0, Number(it.unitPrice || 0)), 0);
        const disc = Math.max(0, Number(mb.querySelector('#co-disc').value || 0));
        const ship = Math.max(0, Number(mb.querySelector('#co-ship').value || 0));
        const total = Math.max(0, subtotal - disc + ship);
        mb.querySelector('#co-total-display').textContent = fmtMoney(total);
        return { subtotal, discount: disc, shippingFee: ship, total };
      };
      const syncShippingByState = () => {
        if (shipTouched) return;
        const fee = calcShippingFeeByState(mb.querySelector('#co-state').value, store);
        mb.querySelector('#co-ship').value = fee;
        computeTotals();
      };

      const renderItems = () => {
        destroyPickers();
        const box = mb.querySelector('#co-items');
        if (!items.length) {
          box.innerHTML = `<p class="text-xs text-muted" style="margin:14px">Add at least one item.</p>`;
          computeTotals();
          return;
        }
        box.innerHTML = `<table class="data-table compact form-table">
          <thead><tr><th style="min-width:230px">Product / Item</th><th>Colour</th><th>Size</th><th class="num" style="width:76px">Qty</th><th class="num" style="width:104px">Unit Price</th><th class="num" style="width:100px">Line Total</th><th style="width:42px"></th></tr></thead>
          <tbody>
          ${items.map((it, i) => {
            const lineTotal = Math.max(0, Number(it.quantity || 0)) * Math.max(0, Number(it.unitPrice || 0));
            if (it.mode === 'catalog' && products.length) {
              const p = products.find(x => x.id === it.productId) || products[0];
              const sizeOpts = sortSizes(Object.keys(p.sizeStock || {}).length ? Object.keys(p.sizeStock) : ['FS']);
              return `<tr>
                <td><div id="co-pk-${i}"></div></td>
                <td class="text-xs text-muted">${esc(it.colour || p.colour || '—')}</td>
                <td><select data-ci-size="${i}" style="min-width:86px">${sizeOpts.map(sz => `<option value="${esc(sz)}" ${sz === it.size ? 'selected' : ''}>${esc(sz)} (${p.sizeStock?.[sz] ?? 0})</option>`).join('')}</select></td>
                <td><input type="number" min="1" data-ci-qty="${i}" value="${it.quantity}" title="Qty" style="text-align:right" /></td>
                <td><input type="number" min="0" step="0.01" data-ci-price="${i}" value="${it.unitPrice}" title="Unit Price" style="text-align:right" /></td>
                <td class="num fw-600" data-ci-lt="${i}">${esc(fmtMoney(lineTotal))}</td>
                <td class="text-right"><button type="button" class="icon-btn sm text-danger" data-ci-del="${i}" title="Remove">×</button></td>
              </tr>`;
            }
            return `<tr>
              <td><input type="text" data-ci-title="${i}" value="${esc(it.title)}" placeholder="Item title" /></td>
              <td><input type="text" data-ci-colour="${i}" value="${esc(it.colour)}" placeholder="Colour" style="width:92px" /></td>
              <td><input type="text" data-ci-size-txt="${i}" value="${esc(it.size)}" placeholder="Size" style="width:74px" class="mono" /></td>
              <td><input type="number" min="1" data-ci-qty="${i}" value="${it.quantity}" title="Qty" style="text-align:right" /></td>
              <td><input type="number" min="0" step="0.01" data-ci-price="${i}" value="${it.unitPrice}" title="Unit Price" style="text-align:right" /></td>
              <td class="num fw-600" data-ci-lt="${i}">${esc(fmtMoney(lineTotal))}</td>
              <td class="text-right"><button type="button" class="icon-btn sm text-danger" data-ci-del="${i}" title="Remove">×</button></td>
            </tr>`;
          }).join('')}
          </tbody>
        </table>`;

        items.forEach((it, i) => {
          if (it.mode === 'catalog' && products.length) {
            const pk = app.mountProductPicker(box.querySelector(`#co-pk-${i}`), {
              products, selectedId: it.productId, placeholder: 'Search catalog product…',
              onSelect: (p) => {
                if (!p) return;
                const sz = firstSize(p);
                items[i] = {
                  ...items[i], productId: p.id, title: p.title, colour: p.colour || 'Standard',
                  category: p.categoryName || p.category || '', size: sz,
                  sku: p.sizeSkus?.[sz] || p.skuPrefix || '', unitPrice: Number(p.price || 0)
                };
                renderItems();
                draftCtl?.saveNow();
              }
            });
            pickers.push(pk);
          }
        });
        const updateRowTotal = (idx) => {
          const lt = box.querySelector(`[data-ci-lt="${idx}"]`);
          if (lt) lt.textContent = fmtMoney(Math.max(0, Number(items[idx].quantity || 0)) * Math.max(0, Number(items[idx].unitPrice || 0)));
          computeTotals();
        };
        box.querySelectorAll('[data-ci-size]').forEach(el => el.onchange = () => {
          const idx = Number(el.dataset.ciSize);
          const p = products.find(x => x.id === items[idx].productId);
          items[idx].size = el.value;
          items[idx].sku = p?.sizeSkus?.[el.value] || p?.skuPrefix || '';
        });
        box.querySelectorAll('[data-ci-title]').forEach(el => el.oninput = () => { items[Number(el.dataset.ciTitle)].title = el.value; });
        box.querySelectorAll('[data-ci-colour]').forEach(el => el.oninput = () => { items[Number(el.dataset.ciColour)].colour = el.value; });
        box.querySelectorAll('[data-ci-size-txt]').forEach(el => el.oninput = () => { items[Number(el.dataset.ciSizeTxt)].size = el.value.toUpperCase(); });
        box.querySelectorAll('[data-ci-qty]').forEach(el => el.oninput = () => { const i = Number(el.dataset.ciQty); items[i].quantity = Math.max(1, Math.floor(Number(el.value || 1))); updateRowTotal(i); });
        box.querySelectorAll('[data-ci-price]').forEach(el => el.oninput = () => { const i = Number(el.dataset.ciPrice); items[i].unitPrice = Math.max(0, Number(el.value || 0)); updateRowTotal(i); });
        box.querySelectorAll('[data-ci-del]').forEach(el => el.onclick = () => { items.splice(Number(el.dataset.ciDel), 1); renderItems(); draftCtl?.saveNow(); });
        computeTotals();
      };

      renderItems();

      mb.querySelector('#co-add-cat')?.addEventListener('click', () => {
        const p = products[0];
        const sz = firstSize(p);
        items.push({
          mode: 'catalog', productId: p.id, title: p.title, colour: p.colour || 'Standard',
          category: p.categoryName || p.category || '', size: sz,
          sku: p.sizeSkus?.[sz] || p.skuPrefix || '', quantity: 1, unitPrice: Number(p.price || 0)
        });
        renderItems();
      });
      mb.querySelector('#co-add-custom').onclick = () => {
        items.push({ mode: 'custom', productId: '', title: 'Custom Item', colour: 'Black', category: 'T-shirts', size: 'L', sku: 'XCMANUAL', quantity: 1, unitPrice: 999 });
        renderItems();
      };
      mb.querySelector('#co-state').addEventListener('input', syncShippingByState);
      let coPinSeq = 0;
      mb.querySelector('#co-pin').addEventListener('input', async (e) => {
        const pin = e.target.value.replace(/\D/g, '').slice(0, 6);
        if (e.target.value !== pin) e.target.value = pin;
        const st = mb.querySelector('#co-pin-status');
        const placeWrap = mb.querySelector('#co-place-wrap');
        const placeSel = mb.querySelector('#co-place');
        if (pin.length < 6) {
          if (st) { st.textContent = ''; st.style.color = ''; }
          if (placeWrap) placeWrap.classList.add('hidden');
          if (placeSel) placeSel.innerHTML = '';
          return;
        }
        const seq = ++coPinSeq;
        if (st) { st.textContent = 'Checking PIN directory…'; st.style.color = ''; }
        const meta = await lookupPostalPin(pin);
        if (seq !== coPinSeq) return;
        const places = Array.isArray(meta.places) ? meta.places : [];
        if (meta.valid) {
          if (meta.city) mb.querySelector('#co-city').value = meta.city;
          if (meta.state) mb.querySelector('#co-state').value = meta.state;
          if (placeWrap && placeSel) {
            if (places.length > 1) {
              placeSel.innerHTML = places.map(p => `<option value="${esc(p)}">${esc(p)}</option>`).join('');
              placeWrap.classList.remove('hidden');
            } else {
              placeSel.innerHTML = places.length ? `<option value="${esc(places[0])}">${esc(places[0])}</option>` : '';
              placeWrap.classList.add('hidden');
            }
          }
        } else if (placeWrap) {
          placeWrap.classList.add('hidden');
        }
        const hit = matchShippingZone(pin, state.cache.shippingZones || [], store, meta);
        if (!shipTouched && hit.valid && hit.serviceable) {
          mb.querySelector('#co-ship').value = hit.fee;
          computeTotals();
        }
        if (st) {
          if (!hit.valid || !hit.serviceable) {
            st.textContent = hit.message;
            st.style.color = 'var(--danger)';
          } else {
            const loc = meta.valid
              ? `${places.length === 1 ? `${places[0]} · ` : ''}${meta.district || meta.city}, ${meta.state}${places.length > 1 ? ` (${places.length} areas)` : ''}`
              : 'Offline check';
            st.textContent = `${loc} · ${hit.zone ? `${hit.zone.name} (${hit.rule})` : 'Store default'}`;
            st.style.color = 'var(--success)';
          }
        }
      });
      mb.querySelector('#co-disc').oninput = computeTotals;
      mb.querySelector('#co-ship').oninput = () => { shipTouched = true; computeTotals(); };
      mb.querySelector('#co-pay').onchange = (e) => {
        const isUpi = e.target.value === 'UPI';
        const utr = mb.querySelector('#co-utr');
        utr.disabled = !isUpi;
        if (isUpi && !utr.value) utr.value = `TEST${Date.now().toString().slice(-8)}`;
      };
      mb.querySelector('#co-fill-sample').onclick = () => {
        mb.querySelector('#co-name').value = 'Test Customer';
        mb.querySelector('#co-phone').value = '9876543210';
        mb.querySelector('#co-email').value = 'test@xcmen.in';
        mb.querySelector('#co-line1').value = '24 Residency Road, Test Suite';
        mb.querySelector('#co-city').value = 'Kochi';
        mb.querySelector('#co-state').value = 'Kerala';
        mb.querySelector('#co-pin').value = '682016';
        mb.querySelector('#co-notes').value = 'Created from Admin Console for end-to-end testing';
        shipTouched = false;
        syncShippingByState();
        draftCtl?.saveNow();
      };

      draftCtl = app.attachFormDraft(mb, {
        key: 'order:new',
        bannerHost: mb.querySelector('#co-draft-slot'),
        saveBtn: mf.querySelector('#co-draft'),
        getData: () => ({
          name: mb.querySelector('#co-name').value, phone: mb.querySelector('#co-phone').value,
          email: mb.querySelector('#co-email').value, line1: mb.querySelector('#co-line1').value,
          city: mb.querySelector('#co-city').value, state: mb.querySelector('#co-state').value,
          pin: mb.querySelector('#co-pin').value, notes: mb.querySelector('#co-notes').value,
          pay: mb.querySelector('#co-pay').value, utr: mb.querySelector('#co-utr').value,
          coupon: mb.querySelector('#co-coupon').value, disc: mb.querySelector('#co-disc').value,
          ship: mb.querySelector('#co-ship').value, deduct: mb.querySelector('#co-deduct').checked, items
        }),
        applyData: (d) => {
          mb.querySelector('#co-name').value = d.name || '';
          mb.querySelector('#co-phone').value = d.phone || '';
          mb.querySelector('#co-email').value = d.email || '';
          mb.querySelector('#co-line1').value = d.line1 || '';
          mb.querySelector('#co-city').value = d.city || '';
          mb.querySelector('#co-state').value = d.state || '';
          mb.querySelector('#co-pin').value = d.pin || '';
          mb.querySelector('#co-notes').value = d.notes || '';
          if (d.pay) { mb.querySelector('#co-pay').value = d.pay; mb.querySelector('#co-utr').disabled = d.pay !== 'UPI'; }
          mb.querySelector('#co-utr').value = d.utr || '';
          mb.querySelector('#co-coupon').value = d.coupon || '';
          mb.querySelector('#co-disc').value = d.disc ?? 0;
          mb.querySelector('#co-ship').value = d.ship ?? Number(store.flatShippingFee ?? 99);
          if (d.deduct !== undefined && !mb.querySelector('#co-deduct').disabled) mb.querySelector('#co-deduct').checked = !!d.deduct;
          if (Array.isArray(d.items) && d.items.length) { items = d.items.map(x => ({ ...x })); renderItems(); }
        }
      });

      mf.querySelector('#co-cancel').onclick = app.closeModal;
      mf.querySelector('#co-submit').onclick = (e) => app.withBtnLoading(e.currentTarget, async () => {
        const customerName = mb.querySelector('#co-name').value.trim();
        const customerPhone = mb.querySelector('#co-phone').value.trim();
        const customerEmail = mb.querySelector('#co-email').value.trim();
        const line1 = mb.querySelector('#co-line1').value.trim();
        const city = mb.querySelector('#co-city').value.trim();
        const stateName = mb.querySelector('#co-state').value.trim();
        const pincode = mb.querySelector('#co-pin').value.trim();
        if (!customerName || !customerPhone || !line1 || !city || !pincode) {
          return app.toast('Fill required customer & address fields (Name, Phone, Address, City, PIN).', 'warning');
        }
        if (!items.length) return app.toast('Add at least one order item.', 'warning');

        const paymentMethod = mb.querySelector('#co-pay').value;
        const utr = paymentMethod === 'UPI' ? mb.querySelector('#co-utr').value.trim() : '';
        const couponCode = mb.querySelector('#co-coupon').value.trim().toUpperCase();
        const deductStock = mb.querySelector('#co-deduct').checked;
        const { subtotal, discount, shippingFee, total } = computeTotals();
        const orderNumber = generateOrderId();
        const nowIso = new Date().toISOString();

        const orderItems = items.map(it => ({
          productId: it.productId || '',
          title: it.title.trim() || 'Item',
          productTitle: it.title.trim() || 'Item',
          colour: it.colour.trim() || 'Standard',
          category: it.category || '',
          size: (it.size || 'FS').trim().toUpperCase(),
          sku: it.sku || '',
          quantity: Math.max(1, Math.floor(Number(it.quantity || 1))),
          cancelledQty: 0,
          unitPrice: Math.max(0, Number(it.unitPrice || 0)),
          price: Math.max(0, Number(it.unitPrice || 0)),
          costPrice: it.productId ? getCostPrice(it.productId) : 0
        }));

        try {
          if (deductStock) {
            for (const it of orderItems) {
              if (it.productId && it.size) {
                await adjustProductSizeStock({
                  productId: it.productId, size: it.size, delta: -it.quantity,
                  movementType: 'ORDER_DEDUCTION',
                  reason: `Manual order ${orderNumber}`,
                  relatedRef: orderNumber, adminProfile: state.admin
                });
              }
            }
          }

          const ref = await addDoc(collection(db, COLLECTIONS.orders), {
            orderNumber,
            userId: state.admin.uid,
            customerName,
            customerPhone,
            customerEmail,
            shippingAddress: { name: customerName, phone: customerPhone, line1, ...(mb.querySelector('#co-place')?.value.trim() ? { area: mb.querySelector('#co-place').value.trim() } : {}), city, state: stateName, pincode },
            items: orderItems,
            subtotal,
            discount,
            couponCode,
            shippingFee,
            total,
            originalTotal: total,
            refundedAmount: 0,
            paymentMethod,
            paymentStatus: paymentMethod === 'UPI' ? 'Awaiting Verification' : 'Pending',
            paymentVerified: false,
            utr,
            status: 'Pending',
            stockRestored: false,
            isManualOrder: true,
            adminNotes: mb.querySelector('#co-notes').value.trim(),
            createdBy: state.admin.email,
            statusHistory: [{ status: 'Pending', at: nowIso, by: state.admin.email, note: `Manual order created (${paymentMethod})` }],
            createdAt: serverTimestamp(),
            createdAtMs: Date.now(),
            updatedAt: serverTimestamp()
          });

          draftCtl?.clear();
          await app.log('ORDER_CREATED_MANUAL', 'order', ref.id, `Created manual order #${orderNumber} for ${customerName} (${fmtMoney(total)})`, null, { orderNumber, total, paymentMethod });
          await app.refresh(['orders', 'products', 'inventoryLogs']);
          app.closeModal();
          app.toast(`Order #${orderNumber} created!`, 'success');
          onCreated();
        } catch (err) {
          app.toast(friendlyFirebaseError(err), 'error');
        }
      }, 'Creating Order…');
    },
    onClose: () => { pickers.forEach(p => p?.destroy()); draftCtl?.destroy(); }
  });
}

export function openOrderDrawer(orderId, app, onChanged = () => {}) {
  const order = app.state.cache.orders.find(o => o.id === orderId);
  if (!order) return app.toast('Order not found.', 'error');
  const { fmtMoney, state } = app;
  const addr = order.shippingAddress || {};
  const sh = order.shipment || {};
  const st = order.status || 'Pending';
  const flags = getOrderFlags(order);
  const unpaidCod = isUnpaidCod(order);
  const codAmt = getCodCollectionAmount(order);
  const local = isLocalDelivery(sh.courier);
  const linkedReturns = (state.cache.returns || []).filter(r => r.orderId === order.id || (order.orderNumber && r.orderNumber === order.orderNumber));
  const linkedRefunds = order.refunds || [];

  const reopen = () => { onChanged(); openOrderDrawer(orderId, app, onChanged); };

  const waConfirm = app.buildWhatsAppUrl(order.customerPhone || addr.phone, 'orderConfirmed', {
    customerName: order.customerName || addr.name || 'Customer',
    orderId: order.orderNumber || order.id,
    total: fmtMoney(order.total || 0)
  });
  const waShip = sh.courier ? buildShippedWaUrl(order, app) : '';
  const waFailed = app.buildWhatsAppUrl(order.customerPhone || addr.phone, 'deliveryFailed', {
    customerName: order.customerName || addr.name || 'Customer',
    orderId: order.orderNumber || order.id,
    reason: sh.events?.slice().reverse().find(ev => ev.status === 'Delivery Attempt Failed')?.note || 'delivery attempt unsuccessful'
  }, WA_TPL_FAILED);
  const waDelivered = app.buildWhatsAppUrl(order.customerPhone || addr.phone, 'orderDelivered', {
    customerName: order.customerName || addr.name || 'Customer',
    orderId: order.orderNumber || order.id
  }, WA_TPL_DELIVERED);

  // 4-step fulfillment stepper
  const stepOrder = ['Pending', 'Confirmed', 'Shipped', 'Delivered'];
  const curIdx = stepOrder.indexOf(st);
  const isCancelled = st === 'Cancelled';
  const stepSub = {
    Pending: fmtRelativeAge(order.createdAt || order.createdAtMs),
    Confirmed: order.confirmedAt ? fmtDate(order.confirmedAt) : '',
    Shipped: order.shippedAt ? fmtDate(order.shippedAt) : (sh.courier ? sh.courier : ''),
    Delivered: order.deliveredAt ? fmtDate(order.deliveredAt) : ''
  };
  const stepperHtml = `<div class="order-stepper">
    ${stepOrder.map((label, idx) => {
      let cls = '';
      let dot = String(idx + 1);
      if (isCancelled && idx === 0) { cls = 'alert'; dot = '×'; }
      else if (flags.rto && label === 'Shipped') { cls = 'alert'; dot = '!'; }
      else if (flags.failedAttempt && label === 'Shipped') { cls = 'alert'; dot = '!'; }
      else if (!isCancelled && curIdx > idx) { cls = 'done'; dot = '✓'; }
      else if (!isCancelled && curIdx === idx) { cls = label === 'Delivered' ? 'done' : 'current'; dot = label === 'Delivered' ? '✓' : String(idx + 1); }
      return `<div class="stepper-step ${cls}">
        <span class="stepper-dot">${dot}</span>
        <span class="stepper-label">${label}</span>
        ${stepSub[label] ? `<span class="stepper-sub">${esc(stepSub[label])}</span>` : ''}
      </div>`;
    }).join('')}
  </div>`;

  // Contextual Next-Action Card
  let nextActionHtml = '';
  let hasInlineDispatch = false;
  if (st === 'Cancelled') {
    nextActionHtml = `
      <div class="next-action-card tone-danger">
        <div class="next-action-head">
          <div>
            <h4>Order Cancelled</h4>
            <p>${esc(order.cancellationReason || 'No reason recorded')} · ${order.stockRestored ? 'Inventory restored' : 'Inventory not restored'}</p>
          </div>
        </div>
      </div>`;
  } else if (st === 'Pending' && flags.unverifiedUpi) {
    nextActionHtml = `
      <div class="next-action-card tone-warn">
        <div class="next-action-head">
          <div>
            <h4>${icon('alertTriangle', 15)} Payment Hold — Verify UPI Before Confirming</h4>
            <p>Expected <strong>${esc(fmtMoney(order.total || 0))}</strong> · UTR: <strong class="mono">${esc(order.utr || 'Not submitted')}</strong></p>
          </div>
        </div>
        <div class="btn-row" style="flex-wrap:wrap">
          <button class="btn btn-sm btn-success" id="na-upi-ok">${icon('check', 13)} Verify UPI</button>
          <button class="btn btn-sm btn-danger-outline" id="na-upi-no">Reject UPI</button>
          <button class="btn btn-sm btn-secondary" id="na-confirm-force">Confirm Anyway</button>
        </div>
      </div>`;
  } else if (st === 'Pending') {
    nextActionHtml = `
      <div class="next-action-card tone-info">
        <div class="next-action-head">
          <div>
            <h4>Next Step: Confirm Order</h4>
            <p>${unpaidCod ? `COD order · collect <strong>${esc(fmtMoney(codAmt))}</strong> on delivery.` : `Payment ready (${esc(order.paymentMethod || 'UPI')} · ${esc(order.paymentStatus || 'Verified')}).`}</p>
          </div>
          <button class="btn btn-sm btn-primary" id="na-confirm">${icon('check', 14)} Confirm Order</button>
        </div>
      </div>`;
  } else if (st === 'Confirmed') {
    hasInlineDispatch = true;
    nextActionHtml = `
      <div class="next-action-card tone-info">
        <div class="next-action-head">
          <div>
            <h4>Next Step: Dispatch &amp; Mark Shipped</h4>
            <p>Select courier, enter AWB &amp; manual tracking URL (or Rider note for Local Delivery).</p>
          </div>
          <span class="draft-status-pill hidden" data-draft-indicator></span>
        </div>
        <div id="od-disp-draft"></div>
        <div id="od-disp-form">
          ${renderCourierFieldsHtml('od-sh', order, sh, { showStatusSelect: false })}
          <div class="btn-row mt-3" style="flex-wrap:wrap">
            <button class="btn btn-sm btn-primary" id="na-dispatch">${icon('truck', 14)} Save &amp; Mark Shipped</button>
            <button type="button" class="btn btn-sm btn-secondary" id="na-disp-draft">${icon('save', 13)} Save Draft</button>
          </div>
        </div>
      </div>`;
  } else if (st === 'Shipped') {
    const tone = (flags.rto || flags.failedAttempt) ? 'tone-danger' : 'tone-info';
    nextActionHtml = `
      <div class="next-action-card ${tone}">
        <div class="next-action-head">
          <div>
            <h4>${flags.rto ? 'Shipment Marked RTO' : (flags.failedAttempt ? `Delivery Attempt Failed (×${Number(sh.attempts || 1)})` : 'In Transit — Awaiting Delivery')}</h4>
            <p>
              <strong>${esc(sh.courier || 'Unassigned')}</strong>
              ${local
                ? (sh.riderNote ? ` · Rider: ${esc(sh.riderNote)}` : '')
                : (sh.trackingUrl
                  ? ` · <a href="${esc(safeUrl(sh.trackingUrl))}" target="_blank" rel="noopener" style="color:var(--info);text-decoration:underline">${esc(sh.trackingNumber || 'Track')}</a>`
                  : (sh.trackingNumber ? ` · AWB <span class="mono">${esc(sh.trackingNumber)}</span>` : ''))}
              ${unpaidCod ? ` · COD to collect: <strong>${esc(fmtMoney(codAmt))}</strong>` : ''}
            </p>
          </div>
        </div>
        <div class="btn-row" style="flex-wrap:wrap">
          <button class="btn btn-sm btn-success" id="na-delivered">${icon('check', 13)} Mark Delivered</button>
          <button class="btn btn-sm btn-secondary" id="na-edit-ship">${icon('truck', 13)} Edit Dispatch</button>
          <button class="btn btn-sm btn-danger-outline" id="na-failed">Log Failed Attempt</button>
          ${!flags.rto ? `<button class="btn btn-sm btn-danger-outline" id="na-rto">Mark RTO</button>` : ''}
          ${flags.failedAttempt && waFailed ? `<a class="btn btn-sm btn-ghost" href="${esc(waFailed)}" target="_blank" rel="noopener">WhatsApp Retry</a>` : ''}
        </div>
      </div>`;
  } else if (st === 'Delivered') {
    const retWin = getReturnWindowInfo(order, state.store?.returnWindowDays || RETURN_WINDOW_DAYS);
    nextActionHtml = `
      <div class="next-action-card ${retWin.expired ? 'tone-warn' : 'tone-success'}">
        <div class="next-action-head">
          <div>
            <h4>Delivered${order.deliveredAt ? ` on ${esc(fmtDate(order.deliveredAt))}` : ''}</h4>
            <p>${unpaidCod ? `COD payment of <strong>${esc(fmtMoney(codAmt))}</strong> is still marked unpaid.` : `Payment settled (${esc(order.paymentMethod || 'COD')} · ${esc(order.paymentStatus || 'Paid')}).`}</p>
            <p class="text-xs mt-1" style="color:${retWin.expired ? 'var(--danger)' : 'var(--ink-secondary)'}">
              ${retWin.expired
                ? `<strong>7-day return window expired</strong>${retWin.deadlineDate ? ` (ended ${esc(fmtDate(retWin.deadlineDate))})` : ''} — Cancel &amp; Return actions are disabled.`
                : `Strict <strong>7-day return policy</strong> (${retWin.daysLeft ?? 7} day(s) left${retWin.deadlineDate ? `, until ${esc(fmtDate(retWin.deadlineDate))}` : ''}). Items must be new, unused &amp; tags intact.`}
            </p>
          </div>
          <div class="btn-row" style="flex-wrap:wrap">
            ${unpaidCod ? `<button class="btn btn-sm btn-primary" id="na-cod-paid">${icon('check', 13)} Mark COD Paid</button>` : ''}
            <button class="btn btn-sm btn-secondary" id="na-req-return" ${retWin.expired ? 'disabled title="Disabled after 7 days from delivery"' : ''}>${icon('repeat', 13)} Return / Exchange</button>
            ${waDelivered ? `<a class="btn btn-sm btn-ghost" href="${esc(waDelivered)}" target="_blank" rel="noopener">WhatsApp Thanks</a>` : ''}
          </div>
        </div>
      </div>`;
  }

  // Merge statusHistory and shipment.events into one sorted timeline
  const mergedEvents = [
    ...(order.statusHistory || [{ status: st, at: order.createdAt || order.createdAtMs, by: 'System' }]).map(h => ({
      source: 'Order', title: h.action || h.status || 'Update', at: h.at, by: h.by || 'Admin', note: h.note || ''
    })),
    ...(sh.events || []).map(ev => ({
      source: 'Shipment', title: ev.status || 'Shipment Update', at: ev.at, by: ev.by || 'Admin', note: ev.note || ''
    }))
  ].sort((a, b) => {
    const ta = toDate(a.at)?.getTime() || 0;
    const tb = toDate(b.at)?.getTime() || 0;
    return tb - ta;
  });

  let draftCtl = null;

  app.openDrawer({
    title: `Order #${order.orderNumber || order.id}`,
    subtitle: `Placed ${fmtDate(order.createdAt || order.createdAtMs, true)} · ${st}`,
    size: 'lg',
    body: `
      ${stepperHtml}
      ${nextActionHtml}

      <div class="btn-row mb-3" style="flex-wrap:wrap">
        <button class="btn btn-sm btn-secondary" data-print="Order Invoice">${icon('printer', 14)} Invoice</button>
        <button class="btn btn-sm btn-secondary" data-print="Customer Receipt">Receipt</button>
        <button class="btn btn-sm btn-secondary" data-print="Packing Slip">Packing Slip</button>
        <button class="btn btn-sm btn-secondary" data-print="Shipping Label">Shipping Label</button>
        ${waConfirm ? `<a class="btn btn-sm btn-ghost" href="${esc(waConfirm)}" target="_blank" rel="noopener">WhatsApp Confirm</a>` : ''}
        ${waShip ? `<a class="btn btn-sm btn-ghost" href="${esc(waShip)}" target="_blank" rel="noopener">WhatsApp Track</a>` : ''}
      </div>

      ${flags.cancelReq ? `
        <div class="alert alert-danger" style="display:flex;align-items:flex-start;justify-content:space-between;gap:12px;flex-wrap:wrap">
          <div style="min-width:0;flex:1">
            <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;margin-bottom:4px">
              <span class="ox-priority-pill">High Priority</span>
              <strong>Customer Cancellation Request</strong>
            </div>
            <div>Reason: ${esc(order.cancellationRequest.reason || 'No reason provided')}</div>
            ${order.cancellationRequest.requestedAt ? `<div class="text-xs" style="opacity:0.8;margin-top:3px">Requested ${esc(fmtDate(order.cancellationRequest.requestedAt, true))}</div>` : ''}
          </div>
          <div class="btn-row" style="flex-shrink:0">
            <button type="button" class="btn btn-sm btn-danger" id="od-approve-cancel">Prepare Cancel</button>
            <button type="button" class="btn btn-sm btn-secondary" id="od-decline-cancel">Decline Request</button>
          </div>
        </div>` : ''}

      <div class="kv-grid mb-4">
        <div><span>Customer</span><strong>${esc(order.customerName || addr.name || '—')}</strong><div class="text-xs text-muted">${esc(order.customerPhone || addr.phone || '')} · ${esc(order.customerEmail || '')}</div></div>
        <div><span>Delivery Address</span>${esc([addr.line1, addr.line2, addr.city, addr.state, addr.pincode].filter(Boolean).join(', ') || '—')}</div>
        <div>
          <span>Payment</span>
          <strong>${esc(order.paymentMethod || 'COD')}</strong> · <span class="badge ${order.paymentVerified ? 'badge-success' : badgeClassForStatus(effectivePaymentStatus(order))}">${esc(effectivePaymentStatus(order))}</span>
          ${order.utr ? `<div class="mono text-xs mt-1">UTR: ${esc(order.utr)}</div>` : ''}
          ${unpaidCod ? `<div><span class="cod-amount-pill">COD Collect: ${esc(fmtMoney(codAmt))}</span></div>` : ''}
        </div>
        <div>
          <span>Shipment</span>
          ${sh.courier
            ? `<strong>${esc(sh.courier)}</strong>${local ? (sh.riderNote ? `<div class="text-xs text-muted mt-1">${esc(sh.riderNote)}</div>` : '') : (sh.trackingUrl ? ` (<a href="${esc(safeUrl(sh.trackingUrl))}" target="_blank" rel="noopener" style="color:var(--info);text-decoration:underline">${esc(sh.trackingNumber || 'Track')}</a>)` : (sh.trackingNumber ? ` (<span class="mono">${esc(sh.trackingNumber)}</span>)` : ''))}<div class="text-xs text-muted mt-1">${esc(sh.status || st)}${sh.expectedDeliveryDate ? ` · ETA ${esc(fmtDate(sh.expectedDeliveryDate))}` : ''}</div>`
            : 'Not dispatched yet'}
        </div>
      </div>

      <h3 style="margin:0 0 8px;font-size:13.5px">Order Items</h3>
      <div class="table-wrap panel mb-4">
        <table class="data-table compact">
          <thead><tr><th>Item</th><th>Size / Colour</th><th class="num">Qty</th><th class="num">Price</th><th class="text-right">Partial Cancel</th></tr></thead>
          <tbody>
            ${(order.items || []).map((it, idx) => {
              const active = Math.max(0, Number(it.quantity || 0) - Number(it.cancelledQty || 0));
              return `<tr>
                <td><div class="fw-600">${esc(it.title || it.productTitle || 'Product')}</div><div class="text-xs mono text-muted">${esc(it.sku || '')}</div></td>
                <td class="text-sm">${esc(it.size || '—')} / ${esc(it.colour || '—')}</td>
                <td class="num">${active}${it.cancelledQty ? `<div class="text-xs text-danger">${it.cancelledQty} cancelled</div>` : ''}</td>
                <td class="num">${esc(fmtMoney(it.unitPrice ?? it.price ?? 0))}</td>
                <td class="text-right">${active > 0 && st !== 'Cancelled'
                  ? (() => {
                    const rw = getReturnWindowInfo(order, state.store?.returnWindowDays || RETURN_WINDOW_DAYS);
                    const blocked = st === 'Delivered' && rw.expired;
                    return `<button class="btn btn-sm btn-danger-outline" data-pcancel="${idx}" ${blocked ? 'disabled title="Disabled: more than 7 days since delivery"' : ''}>Cancel qty</button>`;
                  })()
                  : '—'}</td>
              </tr>`;
            }).join('')}
          </tbody>
        </table>
      </div>

      <div class="kv-grid mb-4">
        <div><span>Subtotal</span>${esc(fmtMoney(order.subtotal || 0))}</div>
        <div><span>Discount ${order.couponCode ? `(${esc(order.couponCode)})` : ''}</span>-${esc(fmtMoney(order.discount || 0))}</div>
        <div><span>Shipping</span>${esc(fmtMoney(order.shippingFee || 0))}</div>
        <div><span>Total</span><strong style="font-size:15px">${esc(fmtMoney(order.total || 0))}</strong>${order.refundedAmount ? ` <span class="text-danger text-xs">(Refunded ${esc(fmtMoney(order.refundedAmount))})</span>` : ''}</div>
      </div>

      ${(linkedReturns.length || linkedRefunds.length) ? `
        <div class="panel mb-3">
          <div class="panel-header"><h3>Linked Returns (${linkedReturns.length}) &amp; Refunds (${linkedRefunds.length})</h3></div>
          <div class="panel-body" style="display:grid;gap:8px">
            ${linkedReturns.map(r => `<div class="shipment-event-item"><strong>${esc(r.type || 'Return')}</strong> — <span class="badge ${badgeClassForStatus(r.status)}">${esc(r.status)}</span> · ${esc(r.productTitle || 'Item')} (${esc(r.size || '—')}) × ${r.quantity || 1} ${r.restocked ? '<span class="badge badge-success">Restocked</span>' : ''}</div>`).join('')}
            ${linkedRefunds.map(r => `<div class="shipment-event-item"><strong>Refund ${esc(fmtMoney(r.amount || 0))}</strong> — <span class="badge ${badgeClassForStatus(r.status)}">${esc(r.status)}</span> · ${esc(r.method || 'UPI')} ${r.reference ? `<span class="mono text-xs">(${esc(r.reference)})</span>` : ''}</div>`).join('')}
          </div>
        </div>` : ''}

      <!-- Manual Status Override -->
      <div class="panel mb-3">
        <div class="panel-header"><h3>Update Order Status</h3></div>
        <div class="panel-body">
          <div class="form-grid">
            <div class="field mb-2">
              <label>Order Status</label>
              <select id="od-status">
                ${['Pending','Confirmed','Shipped','Delivered','Cancelled'].map(s => {
                  const rw = getReturnWindowInfo(order, state.store?.returnWindowDays || RETURN_WINDOW_DAYS);
                  const disCancel = s === 'Cancelled' && st === 'Delivered' && rw.expired;
                  return `<option ${st === s ? 'selected' : ''} ${disCancel ? 'disabled' : ''}>${s}${disCancel ? ' (7-day window expired)' : ''}</option>`;
                }).join('')}
              </select>
            </div>
            <div class="field mb-2">
              <label>Status Note / Reason</label>
              <input id="od-status-note" type="text" placeholder="Optional note or cancellation reason" />
            </div>
          </div>
          <label class="checkbox-label mb-2">
            <input type="checkbox" id="od-restock" ${order.stockRestored ? 'disabled' : 'checked'} />
            <span>${order.stockRestored ? 'Stock already restored for this order (duplicate restock blocked)' : 'Restore inventory if changing status to Cancelled'}</span>
          </label>
          ${unpaidCod ? `
            <label class="checkbox-label mb-3">
              <input type="checkbox" id="od-cod-paid" checked />
              <span>Mark COD payment as <strong>Paid / Collected</strong> when setting status to <strong>Delivered</strong></span>
            </label>` : `<div class="mb-3"></div>`}
          <button class="btn btn-primary btn-sm" id="od-save-status">Save Status Update</button>
        </div>
      </div>

      <!-- Delivery Edit & Internal Notes -->
      <div class="panel mb-3">
        <div class="panel-header"><h3>Edit Delivery Details &amp; Internal Notes</h3></div>
        <div class="panel-body">
          <div class="form-grid">
            <div class="field"><label>Recipient Name</label><input id="od-name" type="text" value="${esc(addr.name || order.customerName || '')}" /></div>
            <div class="field"><label>Phone</label><input id="od-phone" type="tel" value="${esc(addr.phone || order.customerPhone || '')}" /></div>
            <div class="field col-span-2"><label>Address Line 1</label><input id="od-line1" type="text" value="${esc(addr.line1 || '')}" /></div>
            <div class="field col-span-2"><label>Address Line 2 (Landmark / Apt)</label><input id="od-line2" type="text" value="${esc(addr.line2 || '')}" /></div>
            <div class="field"><label>City</label><input id="od-city" type="text" value="${esc(addr.city || '')}" /></div>
            <div class="field"><label>State</label><input id="od-state" type="text" value="${esc(addr.state || '')}" /></div>
            <div class="field"><label>PIN Code</label><input id="od-pin" type="text" value="${esc(addr.pincode || '')}" /></div>
            <div class="field col-span-2"><label>Internal Admin Notes (Private)</label><textarea id="od-notes" rows="2">${esc(order.adminNotes || '')}</textarea></div>
          </div>
          <button class="btn btn-secondary btn-sm" id="od-save-details">Save Details (Audited)</button>
        </div>
      </div>

      <!-- Unified Timeline -->
      <h3 style="margin:14px 0 8px;font-size:13.5px">Order &amp; Shipment Timeline</h3>
      <div class="timeline">
        ${mergedEvents.map(h => `
          <div class="timeline-item">
            <span class="flag-chip ${h.source === 'Shipment' ? 'info' : ''}" style="margin-right:4px">${esc(h.source)}</span>
            <strong>${esc(h.title)}</strong> — <span class="text-muted">${esc(fmtDate(h.at, true))} · ${esc(h.by)}</span>
            ${h.note ? `<div class="text-xs text-secondary">${esc(h.note)}</div>` : ''}
          </div>`).join('')}
      </div>
    `,
    onMount: (body) => {
      body.querySelectorAll('[data-print]').forEach(btn => {
        btn.onclick = () => app.printDocument(btn.dataset.print, order);
      });

      body.querySelector('#od-approve-cancel')?.addEventListener('click', () => {
        const statusSel = body.querySelector('#od-status');
        const noteEl = body.querySelector('#od-status-note');
        if (statusSel) statusSel.value = 'Cancelled';
        if (noteEl && !noteEl.value.trim()) {
          noteEl.value = order.cancellationRequest?.reason || 'Approved customer cancellation request';
        }
        statusSel?.scrollIntoView({ behavior: 'smooth', block: 'center' });
        noteEl?.focus();
        app.toast('Review restock option and click "Save Status Update" to cancel.', 'info');
      });

      body.querySelector('#od-decline-cancel')?.addEventListener('click', (e) => {
        const btn = e.currentTarget;
        app.openModal({
          title: `Decline Cancellation — #${order.orderNumber || order.id}`,
          body: `<div class="field"><label>Reason / Note for declining (optional)</label><textarea id="dc-note" rows="3" placeholder="e.g. Order already packed for dispatch"></textarea></div>`,
          footer: `<button type="button" class="btn btn-secondary" id="dc-no">Back</button><button type="button" class="btn btn-danger" id="dc-yes">Decline Request</button>`,
          onMount: (mb, mf) => {
            mf.querySelector('#dc-no').onclick = app.closeModal;
            mf.querySelector('#dc-yes').onclick = (ev) => app.withBtnLoading(ev.currentTarget, async () => {
              const declineNote = mb.querySelector('#dc-note').value.trim();
              try {
                const nowIso = new Date().toISOString();
                const history = [...(order.statusHistory || []), {
                  action: 'Cancellation Request Declined',
                  status: st,
                  at: nowIso,
                  by: state.admin.email,
                  note: declineNote || 'Request declined by admin'
                }];
                const nextReq = {
                  ...(order.cancellationRequest || {}),
                  status: 'declined',
                  declinedAt: nowIso,
                  declinedBy: state.admin.email,
                  ...(declineNote ? { declineNote } : {})
                };
                await updateDoc(doc(db, COLLECTIONS.orders, order.id), {
                  cancellationRequest: nextReq,
                  statusHistory: history,
                  updatedAt: serverTimestamp()
                });
                await app.log('CANCEL_REQUEST_DECLINED', 'order', order.id, declineNote || 'Customer cancellation request declined', order.cancellationRequest, nextReq);
                await app.refresh(['orders']);
                app.closeModal();
                app.toast('Cancellation request declined.', 'success');
                reopen();
              } catch (err) { app.toast(friendlyFirebaseError(err), 'error'); }
            }, 'Declining…');
          }
        });
      });

      // Next-action handlers
      body.querySelector('#na-upi-ok')?.addEventListener('click', () => openInlineUpiVerifyModal(order, true, app, reopen));
      body.querySelector('#na-upi-no')?.addEventListener('click', () => openInlineUpiVerifyModal(order, false, app, reopen));
      body.querySelector('#na-confirm-force')?.addEventListener('click', async (e) => {
        const btn = e.currentTarget;
        const ok = await app.confirmDialog({ title: 'Confirm without UPI verification?', message: 'This order still has an unverified UPI payment. Confirm only if you already verified the funds.', confirmText: 'Confirm Anyway' });
        if (!ok) return;
        app.withBtnLoading(btn, async () => {
          try { await confirmSingleOrder(order, app); await app.refresh(['orders']); app.toast('Order confirmed.', 'success'); reopen(); }
          catch (err) { app.toast(friendlyFirebaseError(err), 'error'); }
        }, 'Confirming…');
      });
      body.querySelector('#na-confirm')?.addEventListener('click', (e) => app.withBtnLoading(e.currentTarget, async () => {
        try { await confirmSingleOrder(order, app); await app.refresh(['orders']); app.toast('Order confirmed.', 'success'); reopen(); }
        catch (err) { app.toast(friendlyFirebaseError(err), 'error'); }
      }, 'Confirming…'));

      if (hasInlineDispatch) {
        const dispForm = body.querySelector('#od-disp-form');
        bindCourierFieldToggles(dispForm, 'od-sh');
        draftCtl = app.attachFormDraft(dispForm, {
          key: `dispatch:${order.id}`,
          bannerHost: body.querySelector('#od-disp-draft'),
          saveBtn: body.querySelector('#na-disp-draft'),
          getData: () => ({
            courier: dispForm.querySelector('#od-sh-courier').value,
            courierCustom: dispForm.querySelector('#od-sh-courier-custom')?.value || '',
            awb: dispForm.querySelector('#od-sh-awb')?.value || '',
            url: dispForm.querySelector('#od-sh-url')?.value || '',
            rider: dispForm.querySelector('#od-sh-rider')?.value || '',
            cod: dispForm.querySelector('#od-sh-cod')?.value ?? '',
            date: dispForm.querySelector('#od-sh-date').value,
            eta: dispForm.querySelector('#od-sh-eta').value,
            notes: dispForm.querySelector('#od-sh-notes').value
          }),
          applyData: (d) => {
            if (d.courier) { dispForm.querySelector('#od-sh-courier').value = d.courier; bindCourierFieldToggles(dispForm, 'od-sh'); }
            if (dispForm.querySelector('#od-sh-courier-custom')) dispForm.querySelector('#od-sh-courier-custom').value = d.courierCustom || '';
            if (dispForm.querySelector('#od-sh-awb')) dispForm.querySelector('#od-sh-awb').value = d.awb || '';
            if (dispForm.querySelector('#od-sh-url')) dispForm.querySelector('#od-sh-url').value = d.url || '';
            if (dispForm.querySelector('#od-sh-rider')) dispForm.querySelector('#od-sh-rider').value = d.rider || '';
            if (dispForm.querySelector('#od-sh-cod') && d.cod !== '') dispForm.querySelector('#od-sh-cod').value = d.cod;
            if (d.date) dispForm.querySelector('#od-sh-date').value = d.date;
            dispForm.querySelector('#od-sh-eta').value = d.eta || '';
            dispForm.querySelector('#od-sh-notes').value = d.notes || '';
          }
        });

        body.querySelector('#na-dispatch').onclick = (e) => app.withBtnLoading(e.currentTarget, async () => {
          const shipment = readCourierFields(dispForm, 'od-sh', order, 'Shipped');
          if (!shipment.courier) return app.toast('Enter the courier name.', 'warning');
          try {
            await saveDispatchUpdate(order, shipment, { markShipped: true }, app);
            draftCtl?.clear();
            await app.refresh(['orders']);
            app.toast('Order dispatched & marked Shipped!', 'success');
            reopen();
          } catch (err) { app.toast(friendlyFirebaseError(err), 'error'); }
        }, 'Dispatching…');
      }

      body.querySelector('#na-delivered')?.addEventListener('click', () => openMarkDeliveredModal(order, app, reopen));
      body.querySelector('#na-edit-ship')?.addEventListener('click', () => openDispatchModal(order, app, reopen));
      body.querySelector('#na-failed')?.addEventListener('click', () => openFailedAttemptModal(order, app, reopen));
      body.querySelector('#na-rto')?.addEventListener('click', () => openRtoModal(order, app, reopen));
      body.querySelector('#na-cod-paid')?.addEventListener('click', (e) => app.withBtnLoading(e.currentTarget, async () => {
        try {
          const nowIso = new Date().toISOString();
          const history = [...(order.statusHistory || []), {
            action: 'COD Payment Collected', status: 'Paid', at: nowIso, by: state.admin.email, note: `Collected ${fmtMoney(codAmt)}`
          }];
          await updateDoc(doc(db, COLLECTIONS.orders, order.id), {
            paymentStatus: 'Paid', paymentVerified: true, paymentCollectedAt: serverTimestamp(),
            paymentVerifiedAt: serverTimestamp(), paymentVerifiedBy: state.admin.email,
            paymentVerificationNote: `Collected ${fmtMoney(codAmt)}`, statusHistory: history, updatedAt: serverTimestamp()
          });
          await app.log('COD_PAYMENT_VERIFIED', 'order', order.id, `COD marked Paid (${fmtMoney(codAmt)})`);
          await app.refresh(['orders']);
          app.toast('COD payment marked Paid.', 'success');
          reopen();
        } catch (err) { app.toast(friendlyFirebaseError(err), 'error'); }
      }, 'Updating…'));

      body.querySelector('#na-req-return')?.addEventListener('click', () => {
        const rw = getReturnWindowInfo(order, state.store?.returnWindowDays || RETURN_WINDOW_DAYS);
        if (rw.expired) return app.toast('Return/exchange disabled: more than 7 days since delivery.', 'warning');
        const activeItems = activeItemsOf(order).filter(it => it.activeQty > 0);
        if (!activeItems.length) return app.toast('No eligible items left on this order.', 'warning');
        app.openModal({
          title: `Create Return / Exchange — #${order.orderNumber || order.id}`,
          subtitle: 'Strict 7-day policy from delivery date. Items must be new, unused & tags intact.',
          body: `
            <div class="alert alert-info text-xs">Delivery date: <strong>${esc(fmtDate(rw.deliveredDate || order.deliveredAt))}</strong> · Window ends: <strong>${esc(fmtDate(rw.deadlineDate))}</strong> (${rw.daysLeft ?? 7} day(s) left).</div>
            <div class="form-grid">
              <div class="field"><label>Request Type</label><select id="nret-type"><option>Return</option><option>Exchange</option></select></div>
              <div class="field"><label>Item</label><select id="nret-item">${activeItems.map((it, idx) => `<option value="${idx}">${esc(it.title || it.productTitle || 'Item')} (${esc(it.size || 'FS')} / ${esc(it.colour || 'Std')}) — qty ${it.activeQty}</option>`).join('')}</select></div>
              <div class="field"><label>Quantity</label><input id="nret-qty" type="number" min="1" max="${activeItems[0].activeQty}" value="1" /></div>
              <div class="field"><label>Reason *</label><input id="nret-reason" type="text" placeholder="e.g. Size too small / Defective" /></div>
            </div>
            <label class="checkbox-label mt-2">
              <input type="checkbox" id="nret-cond-ok" />
              <span>Confirmed: item is <strong>brand new, unused, unwashed &amp; original tags intact</strong></span>
            </label>
          `,
          footer: `<button class="btn btn-secondary" id="nret-no">Cancel</button><button class="btn btn-primary" id="nret-yes">Submit Request</button>`,
          onMount: (mb, mf) => {
            mb.querySelector('#nret-item').onchange = (e) => {
              const sel = activeItems[Number(e.target.value)];
              const qtyEl = mb.querySelector('#nret-qty');
              qtyEl.max = sel?.activeQty || 1;
              if (Number(qtyEl.value) > Number(qtyEl.max)) qtyEl.value = qtyEl.max;
            };
            mf.querySelector('#nret-no').onclick = app.closeModal;
            mf.querySelector('#nret-yes').onclick = (e) => app.withBtnLoading(e.currentTarget, async () => {
              const it = activeItems[Number(mb.querySelector('#nret-item').value)];
              const qty = Math.max(1, Math.min(it.activeQty, Math.floor(Number(mb.querySelector('#nret-qty').value || 1))));
              const reason = mb.querySelector('#nret-reason').value.trim();
              if (!reason) return app.toast('Enter a reason for the return/exchange.', 'warning');
              if (!mb.querySelector('#nret-cond-ok').checked) return app.toast('Confirm item is new, unused & tags intact.', 'warning');
              try {
                await addDoc(collection(db, COLLECTIONS.returns), {
                  orderId: order.id,
                  orderNumber: order.orderNumber || order.id,
                  userId: order.userId || '',
                  customerName: order.customerName || addr.name || '',
                  type: mb.querySelector('#nret-type').value,
                  productId: it.productId || '',
                  productTitle: it.title || it.productTitle || 'Item',
                  colour: it.colour || '',
                  size: it.size || '',
                  quantity: qty,
                  reason,
                  conditionConfirmed: true,
                  itemCondition: 'Pending',
                  status: 'Requested',
                  restocked: false,
                  createdAt: serverTimestamp(),
                  createdAtMs: Date.now()
                });
                await app.log('RETURN_CREATED', 'return', order.id, `${mb.querySelector('#nret-type').value} requested for ${it.title} (${it.size}) × ${qty}`);
                await app.refresh(['returns']);
                app.closeModal();
                app.toast('Return/exchange request created.', 'success');
                reopen();
              } catch (err) { app.toast(friendlyFirebaseError(err), 'error'); }
            }, 'Submitting…');
          }
        });
      });

      body.querySelector('#od-save-status').onclick = (e) => app.withBtnLoading(e.currentTarget, async () => {
        const nextStatus = body.querySelector('#od-status').value;
        const note = body.querySelector('#od-status-note').value.trim();
        const shouldRestock = body.querySelector('#od-restock').checked;
        const markCodPaid = body.querySelector('#od-cod-paid')?.checked;
        if (nextStatus.startsWith('Cancelled') && st === 'Delivered' && getReturnWindowInfo(order, state.store?.returnWindowDays || RETURN_WINDOW_DAYS).expired) {
          return app.toast('Cancel disabled: more than 7 days since delivery.', 'warning');
        }
        if (nextStatus === 'Cancelled' && !note) return app.toast('Please enter a cancellation reason.', 'warning');
        if (nextStatus === 'Confirmed' && flags.unverifiedUpi) {
          const ok = await app.confirmDialog({ title: 'Unverified UPI payment', message: 'Confirm this order anyway without verifying the UPI UTR?', confirmText: 'Confirm Anyway' });
          if (!ok) return;
        }
        try {
          const nowIso = new Date().toISOString();
          const history = [...(order.statusHistory || []), {
            status: nextStatus, at: nowIso, by: state.admin.email, note
          }];
          const updates = { status: nextStatus, statusHistory: history, updatedAt: serverTimestamp() };

          if (nextStatus === 'Confirmed' && !order.confirmedAt) updates.confirmedAt = serverTimestamp();
          if (nextStatus === 'Shipped' && !order.shippedAt) updates.shippedAt = serverTimestamp();
          if (nextStatus === 'Delivered') {
            updates.deliveredAt = order.deliveredAt || serverTimestamp();
            if (order.shipment) {
              updates.shipment = { ...order.shipment, status: 'Delivered', updatedAt: nowIso };
            }
          }

          if (nextStatus === 'Delivered' && markCodPaid && unpaidCod) {
            updates.paymentStatus = 'Paid';
            updates.paymentVerified = true;
            updates.paymentCollectedAt = serverTimestamp();
            updates.paymentVerifiedAt = serverTimestamp();
            updates.paymentVerifiedBy = state.admin.email;
            updates.paymentVerificationNote = note || 'COD collected on delivery';
            history.push({ action: 'COD Payment Collected', status: 'Paid', at: nowIso, by: state.admin.email, note: updates.paymentVerificationNote });
          }

          if (nextStatus === 'Cancelled') {
            updates.cancelledAt = serverTimestamp();
            updates.cancellationReason = note;
            if (!order.paymentVerified && ['pending', 'awaiting verification', ''].includes(String(order.paymentStatus || '').toLowerCase())) {
              updates.paymentStatus = 'Cancelled';
            }
            if (order.cancellationRequest) updates.cancellationRequest = { ...order.cancellationRequest, status: 'approved' };
            if (shouldRestock && !order.stockRestored) {
              for (const it of activeItemsOf(order)) {
                if (it.activeQty > 0 && it.productId && it.size) {
                  await adjustProductSizeStock({
                    productId: it.productId, size: it.size, delta: it.activeQty,
                    movementType: 'ORDER_RESTOCK',
                    reason: `Order cancelled: ${note}`,
                    relatedRef: order.orderNumber || order.id,
                    adminProfile: state.admin
                  });
                }
              }
              updates.stockRestored = true;
              updates.restockedAt = serverTimestamp();
            }
          }

          await updateDoc(doc(db, COLLECTIONS.orders, order.id), updates);
          await app.log('ORDER_STATUS_UPDATED', 'order', order.id, `${order.status} → ${nextStatus}${updates.paymentStatus === 'Paid' ? ' (COD marked Paid)' : ''}${note ? ` (${note})` : ''}`, { status: order.status, paymentStatus: order.paymentStatus }, { status: nextStatus, paymentStatus: updates.paymentStatus ?? order.paymentStatus });
          await app.refresh(['orders', 'products', 'inventoryLogs']);
          app.toast(`Order updated to ${nextStatus}${updates.paymentStatus === 'Paid' ? ' · COD Paid' : ''}.`, 'success');
          app.closeDrawer();
          onChanged();
        } catch (err) {
          app.toast(friendlyFirebaseError(err), 'error');
        }
      }, 'Saving…');

      body.querySelector('#od-save-details').onclick = (e) => app.withBtnLoading(e.currentTarget, async () => {
        const nextAddr = {
          ...addr,
          name: body.querySelector('#od-name').value.trim(),
          phone: body.querySelector('#od-phone').value.trim(),
          line1: body.querySelector('#od-line1').value.trim(),
          line2: body.querySelector('#od-line2').value.trim(),
          city: body.querySelector('#od-city').value.trim(),
          state: body.querySelector('#od-state').value.trim(),
          pincode: body.querySelector('#od-pin').value.trim()
        };
        const adminNotes = body.querySelector('#od-notes').value.trim();
        try {
          const editHistory = [...(order.editHistory || []), {
            at: new Date().toISOString(), by: state.admin.email, previousAddress: addr, nextAddress: nextAddr
          }];
          await updateDoc(doc(db, COLLECTIONS.orders, order.id), {
            shippingAddress: nextAddr, customerName: nextAddr.name, customerPhone: nextAddr.phone,
            adminNotes, editHistory, updatedAt: serverTimestamp()
          });
          await app.log('ORDER_EDITED', 'order', order.id, 'Updated delivery details / internal notes', addr, nextAddr);
          await app.refresh(['orders']);
          app.toast('Delivery details saved with audit history.', 'success');
          reopen();
        } catch (err) {
          app.toast(friendlyFirebaseError(err), 'error');
        }
      }, 'Saving…');

      body.querySelectorAll('[data-pcancel]').forEach(btn => {
        btn.onclick = () => {
          const idx = Number(btn.dataset.pcancel);
          const item = order.items[idx];
          const maxCancel = Math.max(0, Number(item.quantity || 0) - Number(item.cancelledQty || 0));
          const hasAdjustWarning = Boolean(order.couponCode || Number(order.discount || 0) > 0 || Number(order.shippingFee || 0) === 0);
          app.openModal({
            title: `Partial Cancel: ${item.title || 'Item'}`,
            body: `
              ${hasAdjustWarning ? `<div class="alert alert-warning text-xs">Note: This order has ${order.couponCode ? `coupon <strong>${esc(order.couponCode)}</strong>` : 'discount/free shipping'} applied. Verify final total &amp; COD collection amount after cancelling.</div>` : ''}
              <div class="field"><label>Quantity to Cancel (max ${maxCancel})</label><input id="pc-qty" type="number" min="1" max="${maxCancel}" value="1" /></div>
              <div class="field"><label>Mandatory Reason</label><input id="pc-reason" type="text" placeholder="e.g. Customer requested size removed" /></div>
              <label class="checkbox-label"><input type="checkbox" id="pc-restock" checked /><span>Restore cancelled quantity to inventory</span></label>
            `,
            footer: `<button class="btn btn-secondary" id="pc-no">Back</button><button class="btn btn-danger" id="pc-yes">Confirm Partial Cancel</button>`,
            onMount: (mb, mf) => {
              mf.querySelector('#pc-no').onclick = app.closeModal;
              mf.querySelector('#pc-yes').onclick = (e) => app.withBtnLoading(e.currentTarget, async () => {
                const qty = Math.floor(Number(mb.querySelector('#pc-qty').value));
                const reason = mb.querySelector('#pc-reason').value.trim();
                const restock = mb.querySelector('#pc-restock').checked;
                if (!qty || qty < 1 || qty > maxCancel) return app.toast('Invalid cancel quantity.', 'warning');
                if (!reason) return app.toast('Reason is required.', 'warning');
                try {
                  const nextItems = order.items.map((x, i) => i === idx ? { ...x, cancelledQty: Number(x.cancelledQty || 0) + qty } : x);
                  const newSubtotal = nextItems.reduce((s, x) => s + Math.max(0, Number(x.quantity || 0) - Number(x.cancelledQty || 0)) * Number(x.unitPrice ?? x.price ?? 0), 0);
                  const newTotal = Math.max(0, newSubtotal - Number(order.discount || 0) + Number(order.shippingFee || 0));
                  const history = [...(order.statusHistory || []), {
                    action: 'Partial Cancellation', status: st, at: new Date().toISOString(), by: state.admin.email,
                    note: `Cancelled ${qty}× ${item.title} (${item.size}). Reason: ${reason}`
                  }];
                  if (restock && item.productId && item.size) {
                    await adjustProductSizeStock({
                      productId: item.productId, size: item.size, delta: qty,
                      movementType: 'ORDER_RESTOCK', reason: `Partial cancel: ${reason}`,
                      relatedRef: order.orderNumber || order.id, adminProfile: state.admin
                    });
                  }
                  await updateDoc(doc(db, COLLECTIONS.orders, order.id), {
                    items: nextItems, subtotal: newSubtotal, total: newTotal,
                    originalTotal: order.originalTotal ?? order.total,
                    statusHistory: history, updatedAt: serverTimestamp()
                  });
                  await app.log('ORDER_PARTIAL_CANCEL', 'order', order.id, `Cancelled ${qty}× ${item.title} (${item.size})`, { total: order.total }, { total: newTotal });
                  await app.refresh(['orders', 'products', 'inventoryLogs']);
                  app.closeModal(); app.closeDrawer();
                  app.toast('Partial cancellation applied & totals recalculated.', 'success');
                  onChanged();
                } catch (err) { app.toast(friendlyFirebaseError(err), 'error'); }
              }, 'Cancelling…');
            }
          });
        };
      });
    },
    onClose: () => draftCtl?.destroy()
  });
}

// ============================================================================
// 3. PAYMENTS, MANUAL UPI & COD COLLECTION VERIFICATION + REFUNDS
// ============================================================================
let payTab = 'upi';
let payMethodFilter = 'all';
let payPage = 1;

export async function renderPayments(root, { app }) {
  const { state, fmtMoney } = app;
  const orders = state.cache.orders;
  if (payTab === 'all_upi' || payTab === 'all_cod') payTab = 'all';
  const upiOrders = orders.filter(o => String(o.paymentMethod || '').toUpperCase() === 'UPI');
  const pendingUpi = upiOrders.filter(o => !o.paymentVerified && !['rejected'].includes(String(o.paymentStatus || '').toLowerCase()) && String(o.status || '').toLowerCase() !== 'cancelled');
  const codOrders = orders.filter(o => String(o.paymentMethod || '').toUpperCase() === 'COD');
  const pendingCod = codOrders.filter(o => !o.paymentVerified && !['paid', 'collected', 'failed', 'rejected'].includes(String(o.paymentStatus || '').toLowerCase()) && String(o.status || '').toLowerCase() !== 'cancelled');
  const allPayments = [...upiOrders, ...codOrders].sort((a, b) => (toDate(b.createdAt || b.createdAtMs)?.getTime() || 0) - (toDate(a.createdAt || a.createdAtMs)?.getTime() || 0));
  const filteredAllPayments = payMethodFilter === 'all'
    ? allPayments
    : allPayments.filter(o => String(o.paymentMethod || '').toUpperCase() === payMethodFilter);
  const refunds = [];
  orders.forEach(o => (o.refunds || []).forEach(r => refunds.push({ ...r, orderId: o.id, orderNumber: o.orderNumber || o.id, customerName: o.customerName })));

  refunds.sort((a, b) => (toDate(b.at)?.getTime() || 0) - (toDate(a.at)?.getTime() || 0));
  const rawListForTab = payTab === 'upi' ? pendingUpi : (payTab === 'cod' ? pendingCod : filteredAllPayments);
  const payPg = paginate(payTab === 'refunds' ? refunds : rawListForTab, payPage);
  payPage = payPg.page;
  const listForTab = payTab === 'refunds' ? [] : payPg.rows;
  const pagedRefunds = payTab === 'refunds' ? payPg.rows : [];

  root.innerHTML = `
    <div class="view-header">
      <div class="view-header-meta">
        <h2>Payments, UPI &amp; COD Verification</h2>
        <p>Verify manual UPI UTR transfers and COD cash collections — never auto-verified from customer input.</p>
      </div>
      <div class="btn-row">
        <button class="btn btn-primary" id="btn-record-refund">${icon('plus', 15)} Record Refund</button>
      </div>
    </div>

    <div class="tabs">
      <button class="tab-btn ${payTab === 'upi' ? 'active' : ''}" data-ptab="upi">UPI Queue <span class="tab-count">${pendingUpi.length}</span></button>
      <button class="tab-btn ${payTab === 'cod' ? 'active' : ''}" data-ptab="cod">COD Queue <span class="tab-count">${pendingCod.length}</span></button>
      <button class="tab-btn ${payTab === 'all' ? 'active' : ''}" data-ptab="all">All Payments <span class="tab-count">${allPayments.length}</span></button>
      <button class="tab-btn ${payTab === 'refunds' ? 'active' : ''}" data-ptab="refunds">Refund Ledger <span class="tab-count">${refunds.length}</span></button>
    </div>

    <div class="panel">
      ${payTab === 'all' ? `
        <div class="pill-filter-bar" role="group" aria-label="Filter payments by method">
          <button type="button" class="filter-pill ${payMethodFilter === 'all' ? 'active' : ''}" data-paypill="all">All <span class="pill-cnt">${allPayments.length}</span></button>
          <button type="button" class="filter-pill ${payMethodFilter === 'UPI' ? 'active' : ''}" data-paypill="UPI">UPI <span class="pill-cnt">${upiOrders.length}</span></button>
          <button type="button" class="filter-pill ${payMethodFilter === 'COD' ? 'active' : ''}" data-paypill="COD">COD <span class="pill-cnt">${codOrders.length}</span></button>
        </div>
      ` : ''}
      <div class="table-wrap desktop-only-table">
        ${payTab === 'refunds' ? `
          <table class="data-table">
            <thead><tr><th>Order</th><th>Customer</th><th class="num">Amount</th><th>Method</th><th>External Ref</th><th>Status</th><th>Date</th></tr></thead>
            <tbody>
              ${pagedRefunds.length ? pagedRefunds.map(r => `
                <tr>
                  <td class="mono fw-600">${esc(r.orderNumber)}</td>
                  <td>${esc(r.customerName || '—')}</td>
                  <td class="num fw-600 text-danger">${esc(fmtMoney(r.amount || 0))}</td>
                  <td>${esc(r.method || 'UPI')}</td>
                  <td class="mono text-xs">${esc(r.reference || 'Not recorded')}</td>
                  <td><span class="badge ${badgeClassForStatus(r.status)}">${esc(r.status || 'Processing')}</span></td>
                  <td class="text-sm">${esc(fmtDate(r.at, true))}</td>
                </tr>`).join('') : `<tr><td colspan="7"><div class="empty-state"><strong>No refunds recorded</strong><p>Record full or partial refunds with external bank/UPI reference numbers.</p></div></td></tr>`}
            </tbody>
          </table>
        ` : payTab === 'all' ? `
          <table class="data-table">
            <thead><tr><th>Order</th><th>Customer</th><th>Method</th><th>Order Status</th><th class="num">Amount</th><th>Ref / UTR</th><th>Payment Status</th><th class="text-right" style="width:56px"></th></tr></thead>
            <tbody>
              ${listForTab.length ? listForTab.map(o => {
                const isCod = String(o.paymentMethod || '').toUpperCase() === 'COD';
                const effPay = effectivePaymentStatus(o);
                const payStatusLabel = o.paymentVerified ? (isCod ? esc(effPay || 'Paid') : 'Verified') : esc(effPay);
                return `
                <tr>
                  <td class="mono fw-600 clickable-title" data-pord="${esc(o.id)}">${esc(o.orderNumber || o.id.slice(0, 10))}</td>
                  <td>${esc(o.customerName || '—')}<div class="text-xs text-muted">${esc(o.customerPhone || '')}</div></td>
                  <td><span class="badge ${isCod ? '' : 'badge-info'}">${isCod ? 'COD' : 'UPI'}</span></td>
                  <td><span class="badge ${badgeClassForStatus(o.status)}">${esc(o.status || 'Pending')}</span></td>
                  <td class="num fw-600">${esc(fmtMoney(o.total || 0))}</td>
                  <td>${isCod ? '<span class="text-xs text-muted">—</span>' : `<span class="mono text-xs">${esc(o.utr || '—')}</span>`}</td>
                  <td><span class="badge ${o.paymentVerified ? 'badge-success' : badgeClassForStatus(effPay)}">${payStatusLabel}</span></td>
                  <td class="text-right">${app.renderKebabTrigger(`${isCod ? 'cod' : 'upi'}:${o.id}`)}</td>
                </tr>`;
              }).join('') : `<tr><td colspan="8"><div class="empty-state"><strong>No payments match this filter</strong><p>Switch between All, UPI, and COD to view recorded orders.</p></div></td></tr>`}
            </tbody>
          </table>
        ` : payTab === 'cod' ? `
          <table class="data-table">
            <thead><tr><th>Order</th><th>Customer</th><th>Order Status</th><th class="num">COD Amount</th><th>Placed</th><th>Payment Status</th><th class="text-right" style="width:56px"></th></tr></thead>
            <tbody>
              ${listForTab.length ? listForTab.map(o => {
                const effPay = effectivePaymentStatus(o);
                return `
                <tr>
                  <td class="mono fw-600 clickable-title" data-pord="${esc(o.id)}">${esc(o.orderNumber || o.id.slice(0, 10))}</td>
                  <td>${esc(o.customerName || '—')}<div class="text-xs text-muted">${esc(o.customerPhone || '')}</div></td>
                  <td><span class="badge ${badgeClassForStatus(o.status)}">${esc(o.status || 'Pending')}</span></td>
                  <td class="num fw-600">${esc(fmtMoney(o.total || 0))}</td>
                  <td class="text-sm">${esc(fmtDate(o.createdAt || o.createdAtMs, true))}</td>
                  <td><span class="badge ${o.paymentVerified ? 'badge-success' : badgeClassForStatus(effPay)}">${o.paymentVerified ? esc(effPay || 'Paid') : esc(effPay)}</span></td>
                  <td class="text-right">${app.renderKebabTrigger(`cod:${o.id}`)}</td>
                </tr>`;
              }).join('') : `<tr><td colspan="7"><div class="empty-state"><strong>COD queue is clear</strong><p>No COD orders awaiting collection in this view.</p></div></td></tr>`}
            </tbody>
          </table>
        ` : `
          <table class="data-table">
            <thead><tr><th>Order</th><th>Customer</th><th class="num">Expected UPI</th><th>UTR / Reference</th><th>Submitted</th><th>Status</th><th class="text-right" style="width:56px"></th></tr></thead>
            <tbody>
              ${listForTab.length ? listForTab.map(o => {
                const effPay = effectivePaymentStatus(o);
                return `
                <tr>
                  <td class="mono fw-600 clickable-title" data-pord="${esc(o.id)}">${esc(o.orderNumber || o.id.slice(0, 10))}</td>
                  <td>${esc(o.customerName || '—')}<div class="text-xs text-muted">${esc(o.customerPhone || '')}</div></td>
                  <td class="num fw-600">${esc(fmtMoney(o.total || 0))}</td>
                  <td class="mono">${esc(o.utr || '—')}</td>
                  <td class="text-sm">${esc(fmtDate(o.createdAt || o.createdAtMs, true))}</td>
                  <td><span class="badge ${o.paymentVerified ? 'badge-success' : badgeClassForStatus(effPay)}">${o.paymentVerified ? 'Verified' : esc(effPay)}</span></td>
                  <td class="text-right">${app.renderKebabTrigger(`upi:${o.id}`)}</td>
                </tr>`;
              }).join('') : `<tr><td colspan="7"><div class="empty-state"><strong>Queue is clear</strong><p>No UPI orders in this view.</p></div></td></tr>`}
            </tbody>
          </table>
        `}
      </div>
      <div class="mobile-card-list">
        ${payTab === 'refunds' ? (
          pagedRefunds.length ? pagedRefunds.map(r => `
            <div class="mobile-entity-card">
              <div class="mec-head">
                <div class="mec-title-wrap">
                  <strong class="mono">${esc(r.orderNumber)}</strong>
                  <span class="text-xs text-muted">${esc(fmtDate(r.at, true))}</span>
                </div>
                <strong class="tabular text-sm text-danger">${esc(fmtMoney(r.amount || 0))}</strong>
              </div>
              <div class="mec-meta-row">
                <span class="fw-600 truncate">${esc(r.customerName || '—')}</span>
                <span class="text-xs text-muted">${esc(r.method || 'UPI')}</span>
              </div>
              <div class="mec-badges">
                <span class="badge ${badgeClassForStatus(r.status)}">${esc(r.status || 'Processing')}</span>
                <span class="mono text-xs text-muted">Ref: ${esc(r.reference || 'Not recorded')}</span>
              </div>
            </div>`).join('') : `<div class="empty-state"><strong>No refunds recorded</strong><p>Record full or partial refunds with external bank/UPI reference numbers.</p></div>`
        ) : payTab === 'all' ? (
          listForTab.length ? listForTab.map(o => {
            const isCod = String(o.paymentMethod || '').toUpperCase() === 'COD';
            const effPay = effectivePaymentStatus(o);
            const payStatusLabel = o.paymentVerified ? (isCod ? esc(effPay || 'Paid') : 'Verified') : esc(effPay);
            return `
            <div class="mobile-entity-card">
              <div class="mec-head">
                <div class="mec-title-wrap">
                  <strong class="mono clickable-title" data-pord="${esc(o.id)}">${esc(o.orderNumber || o.id.slice(0, 10))}</strong>
                  <span class="text-xs text-muted">${esc(fmtDate(o.createdAt || o.createdAtMs, true))}</span>
                </div>
                <div class="mec-head-right">
                  <strong class="tabular text-sm">${esc(fmtMoney(o.total || 0))}</strong>
                  ${app.renderKebabTrigger(`${isCod ? 'cod' : 'upi'}:${o.id}`)}
                </div>
              </div>
              <div class="mec-meta-row">
                <span class="fw-600 truncate">${esc(o.customerName || '—')}</span>
                <span class="text-xs text-muted">${esc(o.customerPhone || '')}</span>
              </div>
              <div class="mec-badges">
                <span class="badge ${isCod ? '' : 'badge-info'}">${isCod ? 'COD' : 'UPI'}</span>
                <span class="badge ${badgeClassForStatus(o.status)}">${esc(o.status || 'Pending')}</span>
                <span class="badge ${o.paymentVerified ? 'badge-success' : badgeClassForStatus(effPay)}">${payStatusLabel}</span>
                ${isCod ? '' : `<span class="mono text-xs text-muted">UTR: ${esc(o.utr || '—')}</span>`}
              </div>
            </div>`;
          }).join('') : `<div class="empty-state"><strong>No payments match this filter</strong><p>Switch between All, UPI, and COD to view recorded orders.</p></div>`
        ) : payTab === 'cod' ? (
          listForTab.length ? listForTab.map(o => {
            const effPay = effectivePaymentStatus(o);
            return `
            <div class="mobile-entity-card">
              <div class="mec-head">
                <div class="mec-title-wrap">
                  <strong class="mono clickable-title" data-pord="${esc(o.id)}">${esc(o.orderNumber || o.id.slice(0, 10))}</strong>
                  <span class="text-xs text-muted">${esc(fmtDate(o.createdAt || o.createdAtMs, true))}</span>
                </div>
                <div class="mec-head-right">
                  <strong class="tabular text-sm">${esc(fmtMoney(o.total || 0))}</strong>
                  ${app.renderKebabTrigger(`cod:${o.id}`)}
                </div>
              </div>
              <div class="mec-meta-row">
                <span class="fw-600 truncate">${esc(o.customerName || '—')}</span>
                <span class="text-xs text-muted">${esc(o.customerPhone || '')}</span>
              </div>
              <div class="mec-badges">
                <span class="badge ${badgeClassForStatus(o.status)}">${esc(o.status || 'Pending')}</span>
                <span class="badge ${o.paymentVerified ? 'badge-success' : badgeClassForStatus(effPay)}">${o.paymentVerified ? esc(effPay || 'Paid') : esc(effPay)}</span>
              </div>
            </div>`;
          }).join('') : `<div class="empty-state"><strong>COD queue is clear</strong><p>No COD orders awaiting collection in this view.</p></div>`
        ) : (
          listForTab.length ? listForTab.map(o => {
            const effPay = effectivePaymentStatus(o);
            return `
            <div class="mobile-entity-card">
              <div class="mec-head">
                <div class="mec-title-wrap">
                  <strong class="mono clickable-title" data-pord="${esc(o.id)}">${esc(o.orderNumber || o.id.slice(0, 10))}</strong>
                  <span class="text-xs text-muted">${esc(fmtDate(o.createdAt || o.createdAtMs, true))}</span>
                </div>
                <div class="mec-head-right">
                  <strong class="tabular text-sm">${esc(fmtMoney(o.total || 0))}</strong>
                  ${app.renderKebabTrigger(`upi:${o.id}`)}
                </div>
              </div>
              <div class="mec-meta-row">
                <span class="fw-600 truncate">${esc(o.customerName || '—')}</span>
                <span class="text-xs text-muted">${esc(o.customerPhone || '')}</span>
              </div>
              <div class="mec-badges">
                <span class="badge ${o.paymentVerified ? 'badge-success' : badgeClassForStatus(effPay)}">${o.paymentVerified ? 'Verified' : esc(effPay)}</span>
                <span class="mono text-xs text-muted">UTR: ${esc(o.utr || '—')}</span>
              </div>
            </div>`;
          }).join('') : `<div class="empty-state"><strong>Queue is clear</strong><p>No UPI orders in this view.</p></div>`
        )}
      </div>
      ${renderPaginationBar('pay', payPg, payTab === 'refunds' ? 'refund(s)' : 'order(s)')}
    </div>
  `;

  root.querySelectorAll('[data-ptab]').forEach(b => b.onclick = () => { payTab = b.dataset.ptab; payPage = 1; renderPayments(root, { app }); });
  root.querySelectorAll('[data-paypill]').forEach(b => b.onclick = () => { payMethodFilter = b.dataset.paypill; payPage = 1; renderPayments(root, { app }); });
  bindPagination(root, 'pay', () => payPage, (p) => { payPage = p; }, () => renderPayments(root, { app }));
  root.querySelectorAll('[data-pord]').forEach(el => el.onclick = () => openOrderDrawer(el.dataset.pord, app, () => renderPayments(root, { app })));

  const reviewUpi = (orderId, approve) => {
    const o = state.cache.orders.find(x => x.id === orderId);
    if (!o) return;
    app.openModal({
      title: `${approve ? 'Verify' : 'Reject'} UPI Payment — #${o.orderNumber || o.id}`,
      body: `
        <div class="alert alert-info">Expected: <strong>${esc(fmtMoney(o.total))}</strong> · UTR: <strong class="mono">${esc(o.utr || 'None')}</strong></div>
        <div class="field"><label>Verification Notes ${approve ? '(Confirm bank statement match)' : '(Mandatory rejection reason)'}</label>
        <textarea id="upi-note" placeholder="${approve ? 'Matched in bank statement ref #...' : 'UTR not found / amount mismatch'}"></textarea></div>
      `,
      footer: `<button class="btn btn-secondary" id="u-cancel">Cancel</button><button class="btn ${approve ? 'btn-success' : 'btn-danger'}" id="u-ok">${approve ? 'Confirm Verified' : 'Mark Rejected'}</button>`,
      onMount: (mb, mf) => {
        mf.querySelector('#u-cancel').onclick = app.closeModal;
        mf.querySelector('#u-ok').onclick = (e) => app.withBtnLoading(e.currentTarget, async () => {
          const note = mb.querySelector('#upi-note').value.trim();
          if (!approve && !note) return app.toast('Rejection reason is mandatory.', 'warning');
          try {
            await updateDoc(doc(db, COLLECTIONS.orders, orderId), {
              paymentVerified: approve,
              paymentStatus: approve ? 'Verified' : 'Rejected',
              paymentVerificationNote: note,
              paymentVerifiedBy: state.admin.email,
              paymentVerifiedAt: serverTimestamp(),
              updatedAt: serverTimestamp()
            });
            await app.log(approve ? 'PAYMENT_VERIFIED' : 'PAYMENT_REJECTED', 'order', orderId, `UPI ${approve ? 'verified' : 'rejected'} (${o.utr || 'no UTR'})`, { paymentStatus: o.paymentStatus }, { paymentStatus: approve ? 'Verified' : 'Rejected', note });
            await app.refresh(['orders']);
            app.closeModal();
            app.toast(`Payment marked as ${approve ? 'Verified' : 'Rejected'}.`, approve ? 'success' : 'warning');
            renderPayments(root, { app });
          } catch (err) { app.toast(friendlyFirebaseError(err), 'error'); }
        }, 'Updating…');
      }
    });
  };

  const reviewCod = (orderId, collected) => {
    const o = state.cache.orders.find(x => x.id === orderId);
    if (!o) return;
    app.openModal({
      title: `${collected ? 'Confirm COD Collected' : 'Mark COD Failed'} — #${o.orderNumber || o.id}`,
      body: `
        <div class="alert alert-info">Expected Cash / Settlement: <strong>${esc(fmtMoney(o.total))}</strong> · Order Status: <strong>${esc(o.status)}</strong></div>
        <div class="field"><label>Collection Ref / Courier Remittance # ${collected ? '(Optional)' : '(Mandatory reason)'}</label>
        <input id="cod-note" type="text" placeholder="${collected ? 'e.g. Delhivery COD remittance #1234 / Cash handed' : 'e.g. Customer refused parcel / RTO'}" /></div>
      `,
      footer: `<button class="btn btn-secondary" id="c-cancel">Cancel</button><button class="btn ${collected ? 'btn-success' : 'btn-danger'}" id="c-ok">${collected ? 'Mark Paid / Collected' : 'Mark Failed'}</button>`,
      onMount: (mb, mf) => {
        mf.querySelector('#c-cancel').onclick = app.closeModal;
        mf.querySelector('#c-ok').onclick = (e) => app.withBtnLoading(e.currentTarget, async () => {
          const note = mb.querySelector('#cod-note').value.trim();
          if (!collected && !note) return app.toast('Enter a reason before marking COD failed.', 'warning');
          try {
            const history = [...(o.statusHistory || []), {
              action: collected ? 'COD Payment Collected' : 'COD Collection Failed',
              status: collected ? 'Paid' : 'Failed',
              at: new Date().toISOString(), by: state.admin.email, note
            }];
            await updateDoc(doc(db, COLLECTIONS.orders, orderId), {
              paymentVerified: collected,
              paymentStatus: collected ? 'Paid' : 'Failed',
              paymentVerificationNote: note,
              paymentVerifiedBy: state.admin.email,
              paymentVerifiedAt: serverTimestamp(),
              ...(collected ? { paymentCollectedAt: serverTimestamp() } : {}),
              statusHistory: history,
              updatedAt: serverTimestamp()
            });
            await app.log(collected ? 'COD_PAYMENT_VERIFIED' : 'COD_PAYMENT_FAILED', 'order', orderId, `COD ${collected ? 'collected (Paid)' : 'failed'}: ${fmtMoney(o.total)}`, { paymentStatus: o.paymentStatus }, { paymentStatus: collected ? 'Paid' : 'Failed', note });
            await app.refresh(['orders']);
            app.closeModal();
            app.toast(`COD payment marked as ${collected ? 'Paid' : 'Failed'}.`, collected ? 'success' : 'warning');
            renderPayments(root, { app });
          } catch (err) { app.toast(friendlyFirebaseError(err), 'error'); }
        }, 'Updating…');
      }
    });
  };

  app.bindKebabMenus(root, (key) => {
    const [kind, id] = key.split(':');
    const o = state.cache.orders.find(x => x.id === id);
    if (!o) return [];
    if (kind === 'cod') {
      return [
        ...(!o.paymentVerified ? [
          { label: 'Mark Paid / Collected', icon: 'check', variant: 'success', onClick: () => reviewCod(o.id, true) },
          { label: 'Mark Collection Failed', icon: 'trash', variant: 'danger', onClick: () => reviewCod(o.id, false) },
          { separator: true }
        ] : []),
        { label: 'View Order Details', icon: 'eye', onClick: () => openOrderDrawer(o.id, app, () => renderPayments(root, { app })) },
        { label: 'Print Receipt', icon: 'printer', onClick: () => app.printDocument('Customer Receipt', o) }
      ];
    }
    return [
      ...(!o.paymentVerified ? [
        { label: 'Verify Payment', icon: 'check', variant: 'success', onClick: () => reviewUpi(o.id, true) },
        { label: 'Reject Payment', icon: 'trash', variant: 'danger', onClick: () => reviewUpi(o.id, false) },
        { separator: true }
      ] : []),
      { label: 'View Order Details', icon: 'eye', onClick: () => openOrderDrawer(o.id, app, () => renderPayments(root, { app })) },
      { label: 'Print Receipt', icon: 'printer', onClick: () => app.printDocument('Customer Receipt', o) }
    ];
  });

  root.querySelector('#btn-record-refund').onclick = () => {
    let draftCtl = null;
    app.openModal({
      title: 'Record Manual Refund',
      subtitle: 'Logs external bank/UPI refund details. Does NOT initiate automated gateway transfers.',
      body: `
        <div id="rf-draft-slot"></div>
        <div style="display:flex;justify-content:flex-end;margin-bottom:6px"><span class="draft-status-pill hidden" data-draft-indicator></span></div>
        <div class="field"><label>Order</label><select id="rf-order">${orders.map(o => `<option value="${esc(o.id)}">${esc(o.orderNumber || o.id)} — ${esc(o.customerName || '')} (${esc(fmtMoney(o.total))})</option>`).join('')}</select></div>
        <div class="form-grid">
          <div class="field"><label>Refund Amount</label><input id="rf-amt" type="number" min="1" step="0.01" placeholder="0" /></div>
          <div class="field"><label>Refund Method</label><select id="rf-method"><option>UPI</option><option>Bank Transfer</option><option>Store Credit</option><option>Cash</option></select></div>
          <div class="field"><label>Status</label><select id="rf-status"><option>Processing</option><option>Completed</option><option>Requested</option></select></div>
          <div class="field"><label>External Refund Reference / UTR</label><input id="rf-ref" type="text" placeholder="Required if Completed" /></div>
        </div>
        <div class="field"><label>Reason</label><input id="rf-reason" type="text" placeholder="Returned item / partial cancellation" /></div>
        <div class="field"><label>Admin Notes</label><textarea id="rf-notes" rows="2"></textarea></div>
      `,
      footer: `<button type="button" class="btn btn-secondary" id="rf-draft" style="margin-right:auto">${icon('save', 14)} Save Draft</button><button class="btn btn-secondary" id="rf-cancel">Cancel</button><button class="btn btn-primary" id="rf-save">Record Refund</button>`,
      onMount: (mb, mf) => {
        draftCtl = app.attachFormDraft(mb, {
          key: 'refund:new', bannerHost: mb.querySelector('#rf-draft-slot'), saveBtn: mf.querySelector('#rf-draft'),
          getData: () => ({ order: mb.querySelector('#rf-order').value, amt: mb.querySelector('#rf-amt').value, method: mb.querySelector('#rf-method').value, status: mb.querySelector('#rf-status').value, ref: mb.querySelector('#rf-ref').value, reason: mb.querySelector('#rf-reason').value, notes: mb.querySelector('#rf-notes').value }),
          applyData: (d) => { if (d.order) mb.querySelector('#rf-order').value = d.order; mb.querySelector('#rf-amt').value = d.amt || ''; if (d.method) mb.querySelector('#rf-method').value = d.method; if (d.status) mb.querySelector('#rf-status').value = d.status; mb.querySelector('#rf-ref').value = d.ref || ''; mb.querySelector('#rf-reason').value = d.reason || ''; mb.querySelector('#rf-notes').value = d.notes || ''; }
        });
        mf.querySelector('#rf-cancel').onclick = app.closeModal;
        mf.querySelector('#rf-save').onclick = (e) => app.withBtnLoading(e.currentTarget, async () => {
          const orderId = mb.querySelector('#rf-order').value;
          const amount = Number(mb.querySelector('#rf-amt').value || 0);
          const status = mb.querySelector('#rf-status').value;
          const reference = mb.querySelector('#rf-ref').value.trim();
          const o = orders.find(x => x.id === orderId);
          if (!o || amount <= 0) return app.toast('Enter a valid order and refund amount.', 'warning');
          if (status === 'Completed' && !reference) return app.toast('Enter the external refund reference before marking Completed.', 'warning');
          const entry = {
            amount, method: mb.querySelector('#rf-method').value, status, reference,
            reason: mb.querySelector('#rf-reason').value.trim(),
            notes: mb.querySelector('#rf-notes').value.trim(),
            by: state.admin.email, at: new Date().toISOString()
          };
          const nextRefunds = [...(o.refunds || []), entry];
          const refundedAmount = nextRefunds.filter(r => r.status !== 'Rejected').reduce((s, r) => s + Number(r.amount || 0), 0);
          try {
            await updateDoc(doc(db, COLLECTIONS.orders, orderId), { refunds: nextRefunds, refundedAmount, updatedAt: serverTimestamp() });
            draftCtl?.clear();
            await app.log('REFUND_RECORDED', 'order', orderId, `Refund ${fmtMoney(amount)} (${status}) ref:${reference || 'n/a'}`, null, entry);
            await app.refresh(['orders']);
            app.closeModal(); payTab = 'refunds';
            app.toast('Refund entry recorded.', 'success');
            renderPayments(root, { app });
          } catch (err) { app.toast(friendlyFirebaseError(err), 'error'); }
        }, 'Saving…');
      },
      onClose: () => draftCtl?.destroy()
    });
  };
}

// ============================================================================
// 4. SHIPMENTS & TRACKING (Kebab + Draft + Loading states)
// ============================================================================
let shipUi = { tab: 'ready', search: '', courier: '', selected: new Set(), page: 1 };

export async function renderShipments(root, { app }) {
  const { state, fmtMoney } = app;
  const eligible = state.cache.orders.filter(o => {
    const st = o.status || 'Pending';
    const shSt = String(o.shipment?.status || '').toLowerCase();
    return ['Confirmed', 'Shipped', 'Delivered'].includes(st) || shSt === 'rto' || shSt === 'delivery attempt failed';
  });
  const eligibleIds = new Set(eligible.map(o => o.id));
  shipUi.selected.forEach(id => { if (!eligibleIds.has(id)) shipUi.selected.delete(id); });

  const matchTab = (o, tab) => {
    const st = o.status || 'Pending';
    const shSt = String(o.shipment?.status || '').toLowerCase();
    if (tab === 'ready') return st === 'Confirmed';
    if (tab === 'in_transit') return st === 'Shipped' && shSt !== 'delivery attempt failed' && shSt !== 'rto';
    if (tab === 'failed') return shSt === 'delivery attempt failed' || shSt === 'rto';
    if (tab === 'delivered') return st === 'Delivered';
    return true;
  };

  const baseFiltered = eligible.filter(o => {
    const q = shipUi.search.trim().toLowerCase();
    if (q) {
      const hay = [
        o.id, o.orderNumber, o.customerName, o.customerPhone,
        o.shippingAddress?.city, o.shippingAddress?.pincode,
        o.shipment?.courier, o.shipment?.trackingNumber, o.shipment?.riderNote
      ].join(' ').toLowerCase();
      if (!hay.includes(q)) return false;
    }
    if (shipUi.courier) {
      if (shipUi.courier === '__unassigned__') { if (o.shipment?.courier) return false; }
      else if (String(o.shipment?.courier || '').toLowerCase() !== shipUi.courier.toLowerCase()) return false;
    }
    return true;
  });

  const tabs = [
    { id: 'ready', label: 'Ready to Ship' },
    { id: 'in_transit', label: 'In Transit' },
    { id: 'failed', label: 'Failed / RTO' },
    { id: 'delivered', label: 'Delivered' },
    { id: 'all', label: 'All Dispatched' }
  ];
  const tabCounts = Object.fromEntries(tabs.map(t => [t.id, baseFiltered.filter(o => matchTab(o, t.id)).length]));
  const filteredRows = baseFiltered.filter(o => matchTab(o, shipUi.tab));
  const shipPg = paginate(filteredRows, shipUi.page);
  shipUi.page = shipPg.page;
  const rows = shipPg.rows;
  const allVisibleSelected = rows.length > 0 && rows.every(o => shipUi.selected.has(o.id));
  const selectedOrders = eligible.filter(o => shipUi.selected.has(o.id));
  const courierChoices = [...new Set([...COURIER_OPTIONS.filter(c => c !== 'Other'), ...eligible.map(o => o.shipment?.courier).filter(Boolean)])];

  root.innerHTML = `
    <div class="view-header">
      <div class="view-header-meta">
        <h2>Shipments &amp; Dispatch</h2>
        <p>Focused dispatch board for Confirmed, In-Transit, Failed/RTO &amp; Delivered orders · synced with Orders.</p>
      </div>
      <div class="btn-row">
        <button class="btn btn-secondary" id="sh-export-manifest">${icon('download', 15)} Export Manifest</button>
      </div>
    </div>

    <div class="tabs">
      ${tabs.map(t => `<button class="tab-btn ${shipUi.tab === t.id ? 'active' : ''}" data-shtab="${t.id}">${esc(t.label)} <span class="tab-count">${tabCounts[t.id]}</span></button>`).join('')}
    </div>

    ${selectedOrders.length ? `
      <div class="bulk-bar mb-3">
        <strong>${selectedOrders.length} selected</strong>
        <div class="btn-row" style="flex-wrap:wrap">
          <button class="btn btn-sm btn-secondary" id="sh-bulk-slip">${icon('clipboard', 13)} Packing Slips</button>
          <button class="btn btn-sm btn-secondary" id="sh-bulk-label">${icon('printer', 13)} Shipping Labels</button>
          <button class="btn btn-sm btn-secondary" id="sh-bulk-manifest">${icon('download', 13)} Manifest CSV</button>
          <button class="btn btn-sm btn-ghost" id="sh-bulk-clear">Clear</button>
        </div>
      </div>` : ''}

    <div class="panel">
      <div class="toolbar">
        <div class="search-field">${icon('search', 14)}<input id="sh-search" type="search" placeholder="Order #, customer, phone, city/PIN, AWB, rider…" value="${esc(shipUi.search)}" /></div>
        <select id="sh-courier-filter">
          <option value="">All Couriers</option>
          <option value="__unassigned__" ${shipUi.courier === '__unassigned__' ? 'selected' : ''}>Unassigned</option>
          ${courierChoices.map(c => `<option value="${esc(c)}" ${shipUi.courier === c ? 'selected' : ''}>${esc(c)}</option>`).join('')}
        </select>
      </div>
      <div class="table-wrap desktop-only-table">
        <table class="data-table">
          <thead>
            <tr>
              <th style="width:36px"><input type="checkbox" id="sh-sel-all" ${allVisibleSelected ? 'checked' : ''} aria-label="Select visible shipments" /></th>
              <th>Order</th><th>Customer / Destination</th><th>Courier</th><th>Tracking / Rider</th>
              <th class="num">COD Collect</th><th>Attempts / ETA</th><th>Status</th><th class="text-right" style="width:56px"></th>
            </tr>
          </thead>
          <tbody>
            ${rows.length ? rows.map(o => {
              const sh = o.shipment || {};
              const local = isLocalDelivery(sh.courier);
              const unpaidCod = isUnpaidCod(o);
              const codAmt = getCodCollectionAmount(o);
              const addr = o.shippingAddress || {};
              const lastEv = sh.events?.length ? sh.events[sh.events.length - 1] : null;
              const age = fmtRelativeAge(o.shippedAt || o.confirmedAt || o.createdAt || o.createdAtMs);
              return `
              <tr>
                <td><input type="checkbox" data-shsel="${esc(o.id)}" ${shipUi.selected.has(o.id) ? 'checked' : ''} aria-label="Select shipment ${esc(o.orderNumber || o.id)}" /></td>
                <td>
                  <strong class="mono clickable-title" data-shord="${esc(o.id)}">${esc(o.orderNumber || o.id.slice(0, 10))}</strong>
                  ${age ? `<div class="text-xs text-muted">${esc(age)}</div>` : ''}
                </td>
                <td>
                  <div class="fw-600">${esc(o.customerName || addr.name || 'Customer')}</div>
                  <div class="text-xs text-muted">${esc([addr.city, addr.pincode].filter(Boolean).join(' ') || '—')}</div>
                </td>
                <td>${sh.courier ? `<strong>${esc(sh.courier)}</strong>` : '<span class="text-muted">Unassigned</span>'}</td>
                <td class="text-xs">
                  ${local
                    ? (sh.riderNote ? `<span>${esc(sh.riderNote)}</span>` : '<span class="text-muted">Local rider</span>')
                    : (sh.trackingUrl
                      ? `<a href="${esc(safeUrl(sh.trackingUrl))}" target="_blank" rel="noopener" class="mono" style="color:var(--info);text-decoration:underline">${esc(sh.trackingNumber || 'Track Link')}</a>`
                      : (sh.trackingNumber ? `<span class="mono">${esc(sh.trackingNumber)}</span>` : '—'))}
                </td>
                <td class="num">
                  ${unpaidCod
                    ? `<span class="cod-amount-pill">${esc(fmtMoney(codAmt))}</span>`
                    : `<span class="text-xs text-muted">Prepaid</span>`}
                </td>
                <td class="text-xs">
                  ${Number(sh.attempts || 0) > 0 ? `<div class="text-danger fw-600">${sh.attempts} failed attempt(s)</div>` : ''}
                  ${sh.expectedDeliveryDate ? `<div>ETA: ${esc(fmtDate(sh.expectedDeliveryDate))}</div>` : ''}
                  ${lastEv?.note && !sh.expectedDeliveryDate ? `<div class="text-muted truncate" style="max-width:160px">${esc(lastEv.note)}</div>` : ''}
                  ${!sh.attempts && !sh.expectedDeliveryDate && !lastEv?.note ? '—' : ''}
                </td>
                <td><span class="badge ${badgeClassForStatus(sh.status || o.status)}">${esc(sh.status || o.status)}</span></td>
                <td class="text-right">${app.renderKebabTrigger(`ship:${o.id}`)}</td>
              </tr>`;
            }).join('') : `<tr><td colspan="9"><div class="empty-state"><strong>No shipments in this tab</strong><p>Confirmed orders move here automatically for dispatch and tracking.</p></div></td></tr>`}
          </tbody>
        </table>
      </div>
      <div class="mobile-card-list">
        ${rows.length ? rows.map(o => {
          const sh = o.shipment || {};
          const local = isLocalDelivery(sh.courier);
          const unpaidCod = isUnpaidCod(o);
          const codAmt = getCodCollectionAmount(o);
          const addr = o.shippingAddress || {};
          const lastEv = sh.events?.length ? sh.events[sh.events.length - 1] : null;
          const age = fmtRelativeAge(o.shippedAt || o.confirmedAt || o.createdAt || o.createdAtMs);
          return `
          <div class="mobile-entity-card ${shipUi.selected.has(o.id) ? 'selected' : ''}">
            <div class="mec-head">
              <div class="mec-head-left">
                <input type="checkbox" data-shsel="${esc(o.id)}" ${shipUi.selected.has(o.id) ? 'checked' : ''} aria-label="Select shipment ${esc(o.orderNumber || o.id)}" />
                <div class="mec-title-wrap">
                  <strong class="mono clickable-title" data-shord="${esc(o.id)}">${esc(o.orderNumber || o.id.slice(0, 10))}</strong>
                  <span class="text-xs text-muted">${esc(o.customerName || addr.name || 'Customer')}${age ? ` · ${esc(age)}` : ''}</span>
                </div>
              </div>
              <div class="mec-head-right">${app.renderKebabTrigger(`ship:${o.id}`)}</div>
            </div>
            <div class="mec-meta-row">
              <span class="text-xs text-muted">${esc([addr.city, addr.pincode].filter(Boolean).join(' ') || '—')}</span>
              <span class="text-xs fw-600">${sh.courier ? esc(sh.courier) : '<span class="text-muted">Unassigned</span>'}</span>
            </div>
            <div class="mec-badges">
              <span class="badge ${badgeClassForStatus(sh.status || o.status)}">${esc(sh.status || o.status)}</span>
              ${unpaidCod ? `<span class="cod-amount-pill" style="margin-top:0">COD ${esc(fmtMoney(codAmt))}</span>` : `<span class="badge">Prepaid</span>`}
              ${Number(sh.attempts || 0) > 0 ? `<span class="flag-chip danger">${sh.attempts} failed</span>` : ''}
            </div>
            ${(local ? sh.riderNote : (sh.trackingUrl || sh.trackingNumber)) || sh.expectedDeliveryDate || lastEv?.note ? `
              <div class="order-courier-mini">
                ${local
                  ? (sh.riderNote ? `<span>${esc(sh.riderNote)}</span>` : '')
                  : (sh.trackingUrl
                    ? `<a href="${esc(safeUrl(sh.trackingUrl))}" target="_blank" rel="noopener">${esc(sh.trackingNumber || 'Track Link')}</a>`
                    : (sh.trackingNumber ? `<span class="mono">${esc(sh.trackingNumber)}</span>` : ''))}
                ${sh.expectedDeliveryDate ? `<span class="text-muted">ETA: ${esc(fmtDate(sh.expectedDeliveryDate))}</span>` : (lastEv?.note ? `<span class="text-muted truncate">${esc(lastEv.note)}</span>` : '')}
              </div>` : ''}
          </div>`;
        }).join('') : `<div class="empty-state"><strong>No shipments in this tab</strong><p>Confirmed orders move here automatically for dispatch and tracking.</p></div>`}
      </div>
      ${renderPaginationBar('sh', shipPg, 'shipment(s)')}
    </div>
  `;

  root.querySelectorAll('[data-shtab]').forEach(b => b.onclick = () => { shipUi.tab = b.dataset.shtab; shipUi.page = 1; renderShipments(root, { app }); });
  bindLiveSearch(root, 'sh-search', { onSearch: (v) => { shipUi.search = v; shipUi.page = 1; return renderShipments(root, { app }); } });
  root.querySelector('#sh-courier-filter').onchange = (e) => { shipUi.courier = e.target.value; shipUi.page = 1; renderShipments(root, { app }); };
  bindPagination(root, 'sh', () => shipUi.page, (p) => { shipUi.page = p; }, () => renderShipments(root, { app }));
  root.querySelector('#sh-export-manifest').onclick = () => exportCourierManifestCsv(rows, app);

  root.querySelector('#sh-sel-all').onchange = (e) => {
    rows.forEach(o => e.target.checked ? shipUi.selected.add(o.id) : shipUi.selected.delete(o.id));
    renderShipments(root, { app });
  };
  root.querySelectorAll('[data-shsel]').forEach(cb => cb.onchange = () => {
    cb.checked ? shipUi.selected.add(cb.dataset.shsel) : shipUi.selected.delete(cb.dataset.shsel);
    renderShipments(root, { app });
  });
  root.querySelector('#sh-bulk-clear')?.addEventListener('click', () => { shipUi.selected.clear(); renderShipments(root, { app }); });
  root.querySelector('#sh-bulk-slip')?.addEventListener('click', () => app.printDocumentsBatch('Packing Slip', selectedOrders));
  root.querySelector('#sh-bulk-label')?.addEventListener('click', () => app.printDocumentsBatch('Shipping Label', selectedOrders));
  root.querySelector('#sh-bulk-manifest')?.addEventListener('click', () => exportCourierManifestCsv(selectedOrders, app));

  root.querySelectorAll('[data-shord]').forEach(el => el.onclick = () => openOrderDrawer(el.dataset.shord, app, () => renderShipments(root, { app })));

  app.bindKebabMenus(root, (key) => {
    const o = eligible.find(x => x.id === key.replace('ship:', ''));
    if (!o) return [];
    const st = o.status || 'Pending';
    const shSt = String(o.shipment?.status || '').toLowerCase();
    const waShip = o.shipment?.courier ? buildShippedWaUrl(o, app) : '';
    const waFailed = app.buildWhatsAppUrl(o.customerPhone || o.shippingAddress?.phone, 'deliveryFailed', {
      customerName: o.customerName || o.shippingAddress?.name || 'Customer',
      orderId: o.orderNumber || o.id,
      reason: o.shipment?.events?.slice().reverse().find(ev => ev.status === 'Delivery Attempt Failed')?.note || 'delivery attempt unsuccessful'
    }, WA_TPL_FAILED);
    return [
      { label: st === 'Confirmed' ? 'Dispatch / Assign Courier' : 'Update Shipment', icon: 'truck', onClick: () => openDispatchModal(o, app, () => renderShipments(root, { app })) },
      ...(st === 'Shipped' ? [{ label: 'Mark Delivered', icon: 'check', variant: 'success', onClick: () => openMarkDeliveredModal(o, app, () => renderShipments(root, { app })) }] : []),
      ...(st === 'Shipped' ? [{ label: 'Log Failed Attempt', icon: 'alertTriangle', variant: 'danger', onClick: () => openFailedAttemptModal(o, app, () => renderShipments(root, { app })) }] : []),
      ...(st === 'Shipped' && shSt !== 'rto' ? [{ label: 'Mark RTO', icon: 'repeat', variant: 'danger', onClick: () => openRtoModal(o, app, () => renderShipments(root, { app })) }] : []),
      { separator: true },
      { label: 'Manage Order', icon: 'eye', onClick: () => openOrderDrawer(o.id, app, () => renderShipments(root, { app })) },
      { label: 'Print Packing Slip', icon: 'clipboard', onClick: () => app.printDocument('Packing Slip', o) },
      { label: 'Print Shipping Label', icon: 'printer', onClick: () => app.printDocument('Shipping Label', o) },
      ...(waShip || (shSt === 'delivery attempt failed' && waFailed) ? [{ separator: true }] : []),
      ...(waShip ? [{ label: 'WhatsApp Tracking', icon: 'message', href: waShip }] : []),
      ...(shSt === 'delivery attempt failed' && waFailed ? [{ label: 'WhatsApp Retry', icon: 'message', href: waFailed }] : [])
    ];
  });
}

// ============================================================================
// 5. RETURNS & EXCHANGES (Kebab + Searchable Product Picker + Draft + Loader)
// ============================================================================
const RETURN_STATUSES = ['Requested','Approved','Rejected','Return In Transit','Received','Inspection','Exchange Processing','Refund Processing','Completed'];
let retUi = { search: '', status: '', page: 1 };

export async function renderReturns(root, { app }) {
  const { state } = app;
  const filtered = state.cache.returns.filter(r => {
    if (retUi.status && r.status !== retUi.status) return false;
    const q = retUi.search.trim().toLowerCase();
    if (q) return [r.id, r.orderNumber, r.orderId, r.customerName, r.productTitle, r.type].join(' ').toLowerCase().includes(q);
    return true;
  });

  const retPg = paginate(filtered, retUi.page);
  retUi.page = retPg.page;
  const pagedReturns = retPg.rows;
  const ordersById = Object.fromEntries(state.cache.orders.map(o => [o.id, o]));
  const ordersByNum = Object.fromEntries(state.cache.orders.filter(o => o.orderNumber).map(o => [o.orderNumber, o]));
  const windowDays = state.store?.returnWindowDays || RETURN_WINDOW_DAYS;

  root.innerHTML = `
    <div class="view-header">
      <div class="view-header-meta"><h2>Returns &amp; Exchanges</h2><p>Strict <strong>${windowDays}-day return policy</strong> from delivery date — items must be new, unused &amp; tags intact. Stock restores only after inspection.</p></div>
      <div class="btn-row"><button class="btn btn-secondary" id="ret-export">${icon('download', 15)} Export CSV</button></div>
    </div>
    <div class="alert alert-neutral text-xs mb-3">
      <strong>Policy enforcement:</strong> Return/exchange &amp; cancel buttons are disabled after <strong>${windowDays} days</strong> from the order's delivery date. Only items inspected as <em>Resalable (Like New)</em> with original tags intact may be restocked.
    </div>
    <div class="panel">
      <div class="toolbar">
        <div class="search-field">${icon('search', 14)}<input id="ret-search" type="search" placeholder="Order ID, customer, product…" value="${esc(retUi.search)}" /></div>
        <select id="ret-status">
          <option value="">All Statuses</option>
          ${RETURN_STATUSES.map(s => `<option ${retUi.status === s ? 'selected' : ''}>${s}</option>`).join('')}
        </select>
      </div>
      <div class="table-wrap desktop-only-table">
        <table class="data-table">
          <thead><tr><th>Request / Order</th><th>Type</th><th>Customer</th><th>Item</th><th>7-Day Window</th><th>Condition</th><th>Restocked</th><th>Status</th><th class="text-right" style="width:56px"></th></tr></thead>
          <tbody>
            ${pagedReturns.length ? pagedReturns.map(r => {
              const linked = ordersById[r.orderId] || ordersByNum[r.orderNumber];
              const rw = linked ? getReturnWindowInfo(linked, windowDays) : null;
              const winHtml = !rw || !rw.delivered
                ? `<span class="text-xs text-muted">—</span>`
                : (rw.expired
                  ? `<span class="badge badge-danger" style="font-size:10.5px">Past ${windowDays}d</span>`
                  : `<span class="badge badge-success" style="font-size:10.5px">${rw.daysLeft}d left</span>`);
              return `
              <tr>
                <td><strong class="mono">${esc(r.orderNumber || r.orderId || r.id.slice(0,8))}</strong><div class="text-xs text-muted">${esc(fmtDate(r.createdAt || r.createdAtMs))}</div></td>
                <td><span class="badge badge-dark">${esc(r.type || 'Return')}</span></td>
                <td>${esc(r.customerName || '—')}</td>
                <td class="text-sm">${esc(r.productTitle || 'Item')} (${esc(r.size || '—')}) × ${r.quantity || 1}</td>
                <td>${winHtml}</td>
                <td class="text-sm">${esc(r.itemCondition || 'Pending')}</td>
                <td>${r.restocked ? '<span class="badge badge-success">Yes</span>' : '<span class="badge">No</span>'}</td>
                <td><span class="badge ${badgeClassForStatus(r.status)}">${esc(r.status || 'Requested')}</span></td>
                <td class="text-right">${app.renderKebabTrigger(`ret:${r.id}`)}</td>
              </tr>`;
            }).join('') : `<tr><td colspan="9"><div class="empty-state"><strong>No return or exchange requests</strong></div></td></tr>`}
          </tbody>
        </table>
      </div>
      <div class="mobile-card-list">
        ${pagedReturns.length ? pagedReturns.map(r => {
          const linked = ordersById[r.orderId] || ordersByNum[r.orderNumber];
          const rw = linked ? getReturnWindowInfo(linked, windowDays) : null;
          const winHtml = !rw || !rw.delivered
            ? ''
            : (rw.expired
              ? `<span class="badge badge-danger">Past ${windowDays}d</span>`
              : `<span class="badge badge-success">${rw.daysLeft}d left</span>`);
          return `
          <div class="mobile-entity-card">
            <div class="mec-head">
              <div class="mec-title-wrap">
                <strong class="mono">${esc(r.orderNumber || r.orderId || r.id.slice(0,8))}</strong>
                <span class="text-xs text-muted">${esc(r.customerName || '—')} · ${esc(fmtDate(r.createdAt || r.createdAtMs))}</span>
              </div>
              <div class="mec-head-right">${app.renderKebabTrigger(`ret:${r.id}`)}</div>
            </div>
            <div class="text-sm">${esc(r.productTitle || 'Item')} (${esc(r.size || '—')}) × ${r.quantity || 1}</div>
            <div class="mec-badges">
              <span class="badge badge-dark">${esc(r.type || 'Return')}</span>
              <span class="badge ${badgeClassForStatus(r.status)}">${esc(r.status || 'Requested')}</span>
              ${winHtml}
              <span class="badge">${esc(r.itemCondition || 'Pending')}</span>
              ${r.restocked ? '<span class="badge badge-success">Restocked</span>' : ''}
            </div>
          </div>`;
        }).join('') : `<div class="empty-state"><strong>No return or exchange requests</strong></div>`}
      </div>
      ${renderPaginationBar('ret', retPg, 'request(s)')}
    </div>
  `;

  bindLiveSearch(root, 'ret-search', { onSearch: (v) => { retUi.search = v; retUi.page = 1; return renderReturns(root, { app }); } });
  root.querySelector('#ret-status').onchange = (e) => { retUi.status = e.target.value; retUi.page = 1; renderReturns(root, { app }); };
  bindPagination(root, 'ret', () => retUi.page, (p) => { retUi.page = p; }, () => renderReturns(root, { app }));
  root.querySelector('#ret-export').onclick = () => {
    downloadCsv('xcmen-returns', ['id', 'orderId', 'type', 'customerName', 'productTitle', 'size', 'quantity', 'reason', 'itemCondition', 'status', 'restocked'], filtered);
    app.toast('Returns exported.', 'success');
  };

  const openReturnModal = (r) => {
    const canRestock = !r.restocked && ['Received', 'Inspection', 'Completed'].includes(r.status);
    let exPicker = null;
    let draftCtl = null;
    app.openModal({
      title: `${r.type || 'Return'} Request — #${r.orderNumber || r.orderId}`,
      size: 'lg',
      body: `
        <div id="rt-draft-slot"></div>
        <div style="display:flex;justify-content:flex-end;margin-bottom:6px"><span class="draft-status-pill hidden" data-draft-indicator></span></div>
        <div class="kv-grid mb-3">
          <div><span>Customer</span>${esc(r.customerName || '—')}</div>
          <div><span>Item</span>${esc(r.productTitle || '')} · Size ${esc(r.size || '—')} × ${r.quantity || 1}</div>
          <div class="col-span-2"><span>Customer Reason</span>${esc(r.reason || '—')}</div>
        </div>
        <div class="form-grid">
          <div class="field"><label>Status</label><select id="rt-status">${RETURN_STATUSES.map(s => `<option ${r.status === s ? 'selected' : ''}>${s}</option>`).join('')}</select></div>
          <div class="field"><label>Returned Item Condition</label><select id="rt-cond"><option value="Pending">Pending Inspection</option><option ${r.itemCondition === 'Resalable (Like New)' ? 'selected' : ''}>Resalable (Like New)</option><option ${r.itemCondition === 'Damaged / Defective' ? 'selected' : ''}>Damaged / Defective</option><option ${r.itemCondition === 'Missing Tags' ? 'selected' : ''}>Missing Tags</option></select></div>
          <div class="field"><label>Return Courier / Tracking</label><input id="rt-track" type="text" value="${esc(r.returnTracking || '')}" /></div>
          <div class="field"><label>Refund Reference (if refunded)</label><input id="rt-ref" type="text" value="${esc(r.refundReference || '')}" /></div>
          <div class="field"><label>Exchange Replacement Product</label><div id="rt-ex-picker"></div></div>
          <div class="field"><label>Exchange Replacement Size</label><input id="rt-ex-size" type="text" value="${esc(r.replacementSize || '')}" placeholder="e.g. L" /></div>
          <div class="field col-span-2"><label>Admin Notes / Customer Info Request</label><textarea id="rt-notes" rows="2">${esc(r.adminNotes || '')}</textarea></div>
        </div>
        ${r.restocked ? `<div class="alert alert-success">Inventory already restored on ${esc(fmtDate(r.restockedAt, true))}. Duplicate restoration is disabled.</div>` :
          `<label class="checkbox-label"><input type="checkbox" id="rt-restock" ${canRestock ? '' : 'disabled'} /><span>Restore returned item to stock (only allowed once Received/Inspection/Completed &amp; Resalable)</span></label>`}
      `,
      footer: `<button type="button" class="btn btn-secondary" id="rt-draft" style="margin-right:auto">${icon('save', 14)} Save Draft</button><button class="btn btn-secondary" id="rt-cancel">Cancel</button><button class="btn btn-primary" id="rt-save">Update Request</button>`,
      onMount: (mb, mf) => {
        exPicker = app.mountProductPicker(mb.querySelector('#rt-ex-picker'), {
          products: state.cache.products,
          selectedId: r.replacementProductId || '',
          allowClear: true,
          clearLabel: '— No Replacement —',
          placeholder: 'Search replacement product…'
        });
        draftCtl = app.attachFormDraft(mb, {
          key: `return:${r.id}`, bannerHost: mb.querySelector('#rt-draft-slot'), saveBtn: mf.querySelector('#rt-draft'),
          getData: () => ({ status: mb.querySelector('#rt-status').value, cond: mb.querySelector('#rt-cond').value, track: mb.querySelector('#rt-track').value, ref: mb.querySelector('#rt-ref').value, exProd: exPicker?.getValue() || '', exSize: mb.querySelector('#rt-ex-size').value, notes: mb.querySelector('#rt-notes').value }),
          applyData: (d) => { if (d.status) mb.querySelector('#rt-status').value = d.status; if (d.cond) mb.querySelector('#rt-cond').value = d.cond; mb.querySelector('#rt-track').value = d.track || ''; mb.querySelector('#rt-ref').value = d.ref || ''; exPicker?.setValue(d.exProd || ''); mb.querySelector('#rt-ex-size').value = d.exSize || ''; mb.querySelector('#rt-notes').value = d.notes || ''; }
        });
        mf.querySelector('#rt-cancel').onclick = app.closeModal;
        mf.querySelector('#rt-save').onclick = (e) => app.withBtnLoading(e.currentTarget, async () => {
          const status = mb.querySelector('#rt-status').value;
          const cond = mb.querySelector('#rt-cond').value;
          const doRestock = mb.querySelector('#rt-restock')?.checked;
          const updates = {
            status, itemCondition: cond,
            returnTracking: mb.querySelector('#rt-track').value.trim(),
            refundReference: mb.querySelector('#rt-ref').value.trim(),
            replacementProductId: exPicker?.getValue() || '',
            replacementSize: mb.querySelector('#rt-ex-size').value.trim(),
            adminNotes: mb.querySelector('#rt-notes').value.trim(),
            updatedAt: serverTimestamp()
          };
          try {
            if (doRestock && !r.restocked) {
              if (cond !== 'Resalable (Like New)') return app.toast('Only items marked "Resalable (Like New)" can be restocked.', 'warning');
              if (r.productId && r.size) {
                await adjustProductSizeStock({
                  productId: r.productId, size: r.size, delta: Number(r.quantity || 1),
                  movementType: 'RETURN_RESTOCK',
                  reason: `Return resale approved (#${r.orderNumber || r.orderId})`,
                  relatedRef: r.id, adminProfile: state.admin
                });
              }
              updates.restocked = true;
              updates.restockedAt = serverTimestamp();
            }
            await updateDoc(doc(db, COLLECTIONS.returns, r.id), updates);
            draftCtl?.clear();
            await app.log('RETURN_UPDATED', 'return', r.id, `Status → ${status}${doRestock ? ' + restocked' : ''}`, { status: r.status }, { status });
            await app.refresh(['returns', 'products', 'inventoryLogs']);
            app.closeModal();
            app.toast('Return/exchange request updated.', 'success');
            renderReturns(root, { app });
          } catch (err) { app.toast(friendlyFirebaseError(err), 'error'); }
        }, 'Updating…');
      },
      onClose: () => { exPicker?.destroy(); draftCtl?.destroy(); }
    });
  };

  app.bindKebabMenus(root, (key) => {
    const r = state.cache.returns.find(x => x.id === key.replace('ret:', ''));
    if (!r) return [];
    return [
      { label: 'Process Request', icon: 'edit', onClick: () => openReturnModal(r) },
      ...(r.orderId ? [{ label: 'Open Related Order', icon: 'eye', onClick: () => openOrderDrawer(r.orderId, app, () => renderReturns(root, { app })) }] : [])
    ];
  });
}

// ============================================================================
// 6. CUSTOMER MANAGEMENT (Full Details + Top Buyers + Kebab + Loading states)
// ============================================================================
let custSearch = '';
let custPage = 1;

export async function renderCustomers(root, { app }) {
  const { state, fmtMoney } = app;
  const digitsOf = (v) => String(v || '').replace(/\D/g, '').slice(-10);
  const fmtAddr = (a) => {
    if (!a || typeof a !== 'object') return '';
    return [a.line1, a.line2, a.area, a.city, a.state, a.pincode].filter(Boolean).join(', ');
  };

  const allOrders = [...(state.cache.orders || [])].sort(
    (a, b) => (toDate(b.createdAt || b.createdAtMs)?.getTime() || 0) - (toDate(a.createdAt || a.createdAtMs)?.getTime() || 0)
  );
  const allReturns = state.cache.returns || [];

  const allCustomers = (state.cache.users || []).map(u => {
    const emailLow = String(u.email || '').trim().toLowerCase();
    const userDigits = digitsOf(u.phone);
    const seenIds = new Set();
    const myOrders = allOrders.filter(o => {
      if (seenIds.has(o.id)) return false;
      const oEmail = String(o.customerEmail || '').trim().toLowerCase();
      const oDigits = digitsOf(o.customerPhone || o.shippingAddress?.phone);
      const hit = (o.userId && o.userId === u.id)
        || (emailLow && oEmail && oEmail === emailLow)
        || (userDigits && userDigits.length === 10 && oDigits === userDigits);
      if (hit) seenIds.add(o.id);
      return hit;
    });

    const valid = myOrders.filter(o => String(o.status || '').toLowerCase() !== 'cancelled');
    const cancelledCount = myOrders.length - valid.length;
    const spent = valid.reduce((s, o) => s + Number(o.total || 0), 0);
    const aov = valid.length ? spent / valid.length : 0;
    const lastOrder = myOrders[0] || null;
    const lastOrderDate = lastOrder ? getOrderDate(lastOrder) : null;
    const myReturns = allReturns.filter(r => r.userId === u.id || seenIds.has(r.orderId));
    const savedAddrs = Array.isArray(u.addresses) ? u.addresses.filter(Boolean) : [];
    const primaryAddr = savedAddrs[0] || lastOrder?.shippingAddress || null;
    const primaryAddrText = fmtAddr(primaryAddr);
    const resolvedPhone = String(u.phone || primaryAddr?.phone || lastOrder?.customerPhone || lastOrder?.shippingAddress?.phone || '').trim();
    const name = String(u.name || u.displayName || lastOrder?.customerName || 'Customer').trim() || 'Customer';
    const cityPin = [primaryAddr?.city, primaryAddr?.state, primaryAddr?.pincode].filter(Boolean).join(', ');
    const wishlistCount = Array.isArray(u.wishlist) ? u.wishlist.length : 0;

    return {
      ...u,
      resolvedName: name,
      resolvedPhone,
      savedAddrs,
      primaryAddr,
      primaryAddrText,
      cityPin,
      computedOrders: myOrders.length,
      validOrders: valid.length,
      cancelledCount,
      computedSpent: spent,
      computedAov: aov,
      lastOrder,
      lastOrderDate,
      myOrders,
      myReturns,
      wishlistCount
    };
  });

  const totalCustomerSpend = allCustomers.reduce((s, c) => s + c.computedSpent, 0);

  // Top 10 purchasing customers (non-cancelled spend > 0)
  const topBuyers = [...allCustomers]
    .filter(c => c.computedSpent > 0 || c.validOrders > 0)
    .sort((a, b) => b.computedSpent - a.computedSpent || b.validOrders - a.validOrders || compareAlphaNum(a.resolvedName, b.resolvedName))
    .slice(0, 10);

  // Full directory (filtered + sorted A–Z + 12/page pagination)
  const q = custSearch.trim().toLowerCase();
  const rows = allCustomers
    .filter(u => {
      if (!q) return true;
      const addrBlob = u.savedAddrs.map(fmtAddr).join(' ');
      return [u.resolvedName, u.email, u.resolvedPhone, u.primaryAddrText, addrBlob, u.adminNotes, u.id].join(' ').toLowerCase().includes(q);
    })
    .sort((a, b) => compareAlphaNum(a.resolvedName || a.email || '', b.resolvedName || b.email || ''));
  const custPg = paginate(rows, custPage);
  custPage = custPg.page;
  const pagedCusts = custPg.rows;

  const renderCustKebab = (id) => app.renderKebabTrigger(`cust:${id}`, 'Customer actions');

  root.innerHTML = `
    <div class="view-header">
      <div class="view-header-meta"><h2>Customers</h2><p>${allCustomers.length} customer profile(s) · Authentication credentials are never exposed or editable here.</p></div>
      <div class="btn-row"><button class="btn btn-secondary" id="cust-export">${icon('download', 15)} Export CSV</button></div>
    </div>

    <!-- Top Purchasing Customers -->
    <div class="panel mb-4">
      <div class="panel-header">
        <div>
          <h3>Top Purchasing Customers</h3>
          <p class="text-xs text-muted" style="margin:2px 0 0">Ranked by non-cancelled lifetime spend (top 10).</p>
        </div>
        <span class="badge badge-info">${topBuyers.length} buyer(s)</span>
      </div>
      <div class="table-wrap desktop-only-table">
        <table class="data-table">
          <thead><tr><th style="width:52px">Rank</th><th>Customer</th><th>Phone / Email</th><th>Location</th><th class="num">Orders</th><th class="num">Avg Order</th><th class="num">Total Spend</th><th class="num">Share</th><th>Last Order</th><th class="text-right" style="width:56px"></th></tr></thead>
          <tbody>
            ${topBuyers.length ? topBuyers.map((u, idx) => {
              const share = totalCustomerSpend > 0 ? (u.computedSpent / totalCustomerSpend) * 100 : 0;
              return `
              <tr>
                <td class="mono fw-700">#${idx + 1}</td>
                <td><strong class="clickable-title" data-cust="${esc(u.id)}">${esc(u.resolvedName)}</strong><div class="text-xs text-muted mono">${esc(u.id.slice(0, 10))}</div></td>
                <td class="text-sm"><div>${esc(u.resolvedPhone || '—')}</div><div class="text-xs text-muted">${esc(u.email || '—')}</div></td>
                <td class="text-sm" style="max-width:200px"><div class="truncate" title="${esc(u.primaryAddrText)}">${esc(u.cityPin || '—')}</div></td>
                <td class="num">${u.validOrders}${u.cancelledCount ? `<div class="text-xs text-muted">${u.cancelledCount} cancelled</div>` : ''}</td>
                <td class="num">${esc(fmtMoney(u.computedAov))}</td>
                <td class="num fw-700">${esc(fmtMoney(u.computedSpent))}</td>
                <td class="num text-xs text-muted">${share.toFixed(1)}%</td>
                <td class="text-sm">${esc(fmtDate(u.lastOrderDate))}${u.lastOrder?.orderNumber ? `<div class="mono text-xs text-muted">${esc(u.lastOrder.orderNumber)}</div>` : ''}</td>
                <td class="text-right">${renderCustKebab(u.id)}</td>
              </tr>`;
            }).join('') : `<tr><td colspan="10"><div class="empty-state"><strong>No purchasing customers yet</strong><p>Customers with non-cancelled orders will be ranked here.</p></div></td></tr>`}
          </tbody>
        </table>
      </div>
      <div class="mobile-card-list">
        ${topBuyers.length ? topBuyers.map((u, idx) => {
          const share = totalCustomerSpend > 0 ? (u.computedSpent / totalCustomerSpend) * 100 : 0;
          return `
          <div class="mobile-entity-card">
            <div class="mec-head">
              <div class="mec-title-wrap">
                <strong class="clickable-title" data-cust="${esc(u.id)}"><span class="mono text-muted">#${idx + 1}</span> ${esc(u.resolvedName)}</strong>
                <span class="text-xs text-muted truncate">${esc(u.resolvedPhone || 'No phone')} · ${esc(u.email || '—')}</span>
              </div>
              <div class="mec-head-right">${renderCustKebab(u.id)}</div>
            </div>
            <div class="mec-meta-row">
              <span class="text-xs text-muted truncate">${esc(u.cityPin || 'No location')}</span>
              <strong class="tabular text-sm">${esc(fmtMoney(u.computedSpent))}</strong>
            </div>
            <div class="mec-badges">
              <span class="badge">${u.validOrders} order(s)</span>
              <span class="badge">Avg ${esc(fmtMoney(u.computedAov))}</span>
              <span class="text-xs text-muted">${share.toFixed(1)}% share</span>
            </div>
          </div>`;
        }).join('') : `<div class="empty-state"><strong>No purchasing customers yet</strong></div>`}
      </div>
    </div>

    <!-- All Customers (Full Details) -->
    <div class="panel">
      <div class="panel-header">
        <div>
          <h3>All Customers</h3>
          <p class="text-xs text-muted" style="margin:2px 0 0">${rows.length} matching profile(s) · Full contact, address, order, return, spend &amp; notes details.</p>
        </div>
      </div>
      <div class="toolbar">
        <div class="search-field">${icon('search', 14)}<input id="cust-search" type="search" placeholder="Name, email, phone, address, PIN or notes…" value="${esc(custSearch)}" /></div>
      </div>
      <div class="table-wrap desktop-only-table">
        <table class="data-table">
          <thead><tr><th>Customer</th><th>Phone / Email</th><th>Primary Address</th><th>Registered</th><th class="num">Orders / Returns</th><th class="num">Total Spend / Avg</th><th>Last Order</th><th>Status / Notes</th><th class="text-right" style="width:56px"></th></tr></thead>
          <tbody>
            ${pagedCusts.length ? pagedCusts.map(u => `
              <tr>
                <td style="min-width:150px">
                  <strong class="clickable-title" data-cust="${esc(u.id)}">${esc(u.resolvedName)}</strong>
                  <div class="text-xs text-muted mono">${esc(u.id.slice(0, 12))}</div>
                  ${u.wishlistCount ? `<div class="text-xs text-muted">${u.wishlistCount} saved item(s)</div>` : ''}
                </td>
                <td class="text-sm" style="min-width:160px">
                  <div>${esc(u.resolvedPhone || '—')}</div>
                  <div class="text-xs text-muted">${esc(u.email || '—')}</div>
                </td>
                <td class="text-sm" style="max-width:240px">
                  <div class="clamp-2" title="${esc(u.primaryAddrText)}">${esc(u.primaryAddrText || '—')}</div>
                  ${u.savedAddrs.length > 1 ? `<div class="text-xs text-muted">+${u.savedAddrs.length - 1} more saved</div>` : ''}
                </td>
                <td class="text-sm">${esc(fmtDate(u.createdAt || u.createdAtMs))}</td>
                <td class="num">
                  <div>${u.computedOrders} order(s)</div>
                  <div class="text-xs text-muted">${u.validOrders} active${u.cancelledCount ? ` · ${u.cancelledCount} canc.` : ''}${u.myReturns.length ? ` · ${u.myReturns.length} ret.` : ''}</div>
                </td>
                <td class="num">
                  <div class="fw-600">${esc(fmtMoney(u.computedSpent))}</div>
                  <div class="text-xs text-muted">Avg ${esc(fmtMoney(u.computedAov))}</div>
                </td>
                <td class="text-sm">${esc(fmtDate(u.lastOrderDate))}${u.lastOrder?.orderNumber ? `<div class="mono text-xs text-muted">${esc(u.lastOrder.orderNumber)}</div>` : ''}</td>
                <td style="max-width:180px">
                  <span class="badge ${u.status === 'blocked' ? 'badge-danger' : 'badge-success'}">${esc(u.status || 'Active')}</span>
                  ${u.adminNotes ? `<div class="text-xs text-muted clamp-2 mt-1" title="${esc(u.adminNotes)}">${esc(u.adminNotes)}</div>` : ''}
                </td>
                <td class="text-right">${renderCustKebab(u.id)}</td>
              </tr>`).join('') : `<tr><td colspan="9"><div class="empty-state"><strong>No customers found</strong></div></td></tr>`}
          </tbody>
        </table>
      </div>
      <div class="mobile-card-list">
        ${pagedCusts.length ? pagedCusts.map(u => `
          <div class="mobile-entity-card">
            <div class="mec-head">
              <div class="mec-title-wrap">
                <strong class="clickable-title" data-cust="${esc(u.id)}">${esc(u.resolvedName)}</strong>
                <span class="text-xs text-muted truncate">${esc(u.email || '—')}</span>
              </div>
              <div class="mec-head-right">${renderCustKebab(u.id)}</div>
            </div>
            <div class="mec-meta-row">
              <span class="text-xs text-muted">${esc(u.resolvedPhone || 'No phone')}</span>
              <strong class="tabular text-sm">${esc(fmtMoney(u.computedSpent))}</strong>
            </div>
            ${u.primaryAddrText ? `<div class="text-xs text-muted">${esc(u.primaryAddrText)}${u.savedAddrs.length > 1 ? ` (+${u.savedAddrs.length - 1} more)` : ''}</div>` : ''}
            <div class="mec-badges">
              <span class="badge ${u.status === 'blocked' ? 'badge-danger' : 'badge-success'}">${esc(u.status || 'Active')}</span>
              <span class="badge">${u.computedOrders} order(s)</span>
              ${u.cancelledCount ? `<span class="badge badge-danger">${u.cancelledCount} cancelled</span>` : ''}
              ${u.myReturns.length ? `<span class="badge badge-warning">${u.myReturns.length} return(s)</span>` : ''}
              <span class="text-xs text-muted">Avg ${esc(fmtMoney(u.computedAov))} · Joined ${esc(fmtDate(u.createdAt || u.createdAtMs))}</span>
            </div>
            ${u.adminNotes ? `<div class="text-xs text-muted">Note: ${esc(u.adminNotes)}</div>` : ''}
          </div>`).join('') : `<div class="empty-state"><strong>No customers found</strong></div>`}
      </div>
      ${renderPaginationBar('cust', custPg, 'customer(s)')}
    </div>
  `;

  bindLiveSearch(root, 'cust-search', { onSearch: (v) => { custSearch = v; custPage = 1; return renderCustomers(root, { app }); } });
  bindPagination(root, 'cust', () => custPage, (p) => { custPage = p; }, () => renderCustomers(root, { app }));
  root.querySelector('#cust-export').onclick = () => {
    downloadCsv(
      'xcmen-customers',
      ['id', 'name', 'email', 'phone', 'primaryAddress', 'city', 'state', 'pincode', 'registered', 'totalOrders', 'activeOrders', 'cancelledOrders', 'returns', 'totalSpent', 'avgOrderValue', 'lastOrderDate', 'status', 'adminNotes'],
      rows.map(u => ({
        id: u.id,
        name: u.resolvedName,
        email: u.email || '',
        phone: u.resolvedPhone,
        primaryAddress: u.primaryAddrText,
        city: u.primaryAddr?.city || '',
        state: u.primaryAddr?.state || '',
        pincode: u.primaryAddr?.pincode || '',
        registered: fmtDate(u.createdAt || u.createdAtMs),
        totalOrders: u.computedOrders,
        activeOrders: u.validOrders,
        cancelledOrders: u.cancelledCount,
        returns: u.myReturns.length,
        totalSpent: u.computedSpent.toFixed(2),
        avgOrderValue: u.computedAov.toFixed(2),
        lastOrderDate: fmtDate(u.lastOrderDate),
        status: u.status || 'Active',
        adminNotes: u.adminNotes || ''
      }))
    );
    app.toast('Customer directory exported (no auth secrets).', 'success');
  };

  const openCustDrawer = (u) => {
    if (!u) return;
    const wa = u.resolvedPhone
      ? app.buildWhatsAppUrl(u.resolvedPhone, 'customerContact', { customerName: u.resolvedName }, 'Hi {{customerName}}, reaching out from {{storeName}}.')
      : '';
    app.openDrawer({
      title: u.resolvedName,
      subtitle: `${u.email || '—'} · ${u.resolvedPhone || 'No phone'}`,
      body: `
        <div class="btn-row mb-3">
          ${wa ? `<a class="btn btn-sm btn-primary" href="${esc(wa)}" target="_blank" rel="noopener">${icon('message', 14)} WhatsApp Message</a>` : `<button type="button" class="btn btn-sm btn-secondary" disabled>WhatsApp (No phone)</button>`}
          ${u.email ? `<a class="btn btn-sm btn-secondary" href="mailto:${esc(u.email)}">Email Customer</a>` : ''}
        </div>
        <div class="kv-grid mb-4">
          <div><span>Total Orders</span><strong>${u.computedOrders}</strong><div class="text-xs text-muted">${u.validOrders} active · ${u.cancelledCount} cancelled</div></div>
          <div><span>Lifetime Spend</span><strong>${esc(fmtMoney(u.computedSpent))}</strong><div class="text-xs text-muted">Avg ${esc(fmtMoney(u.computedAov))}</div></div>
          <div><span>Phone</span>${esc(u.resolvedPhone || '—')}</div>
          <div><span>Registered</span>${esc(fmtDate(u.createdAt || u.createdAtMs))}</div>
          <div><span>Returns</span>${u.myReturns.length}</div>
          <div><span>Wishlist</span>${u.wishlistCount} item(s)</div>
        </div>
        <h3 style="margin:0 0 8px;font-size:13.5px">Saved Addresses (${u.savedAddrs.length})</h3>
        ${u.savedAddrs.length ? `<div class="mb-4" style="display:grid;gap:8px">${u.savedAddrs.map(a => `
          <div class="panel" style="padding:10px 12px;font-size:12.5px">
            <strong>${esc(a.name || u.resolvedName)}</strong>${a.phone ? ` · <span class="text-muted">${esc(a.phone)}</span>` : ''}
            <div class="text-muted mt-1">${esc(fmtAddr(a) || '—')}</div>
          </div>`).join('')}</div>`
          : (u.primaryAddrText ? `<div class="panel mb-4" style="padding:10px 12px;font-size:12.5px"><span class="text-xs text-muted">From latest order:</span><div>${esc(u.primaryAddrText)}</div></div>` : `<p class="text-sm text-muted mb-4">No addresses recorded.</p>`)}
        <div class="field"><label>Internal Admin Notes</label><textarea id="cu-notes" rows="2">${esc(u.adminNotes || '')}</textarea></div>
        <button class="btn btn-secondary btn-sm mb-4" id="cu-save-note">Save Note</button>
        <h3 style="margin:0 0 8px;font-size:13.5px">Order History (${u.myOrders.length})</h3>
        ${u.myOrders.length ? `<div class="panel mb-4"><table class="data-table compact"><tbody>${u.myOrders.slice(0, 12).map(o => `<tr><td class="mono">${esc(o.orderNumber || o.id.slice(0,8))}</td><td>${esc(fmtDate(o.createdAt || o.createdAtMs))}</td><td><span class="badge ${badgeClassForStatus(o.status)}">${esc(o.status)}</span></td><td class="num">${esc(fmtMoney(o.total))}</td></tr>`).join('')}</tbody></table></div>` : `<p class="text-sm text-muted mb-4">No orders placed yet.</p>`}
        <h3 style="margin:0 0 8px;font-size:13.5px">Returns (${u.myReturns.length})</h3>
        ${u.myReturns.length ? `<div class="panel"><table class="data-table compact"><tbody>${u.myReturns.map(r => `<tr><td class="mono">${esc(r.orderNumber || r.orderId || '—')}</td><td>${esc(r.type || 'Return')}</td><td><span class="badge ${badgeClassForStatus(r.status)}">${esc(r.status || 'Requested')}</span></td></tr>`).join('')}</tbody></table></div>` : `<p class="text-sm text-muted">No return or exchange requests.</p>`}
      `,
      onMount: (body) => {
        body.querySelector('#cu-save-note').onclick = (e) => app.withBtnLoading(e.currentTarget, async () => {
          try {
            await updateDoc(doc(db, COLLECTIONS.users, u.id), { adminNotes: body.querySelector('#cu-notes').value.trim(), updatedAt: serverTimestamp() });
            await app.log('CUSTOMER_NOTE_UPDATED', 'user', u.id, 'Updated internal customer note');
            await app.refresh(['users']);
            app.toast('Customer note saved.', 'success');
          } catch (err) { app.toast(friendlyFirebaseError(err), 'error'); }
        }, 'Saving…');
      }
    });
  };

  root.querySelectorAll('[data-cust]').forEach(el => el.onclick = () => openCustDrawer(allCustomers.find(x => x.id === el.dataset.cust)));
  app.bindKebabMenus(root, (key) => {
    const u = allCustomers.find(x => x.id === key.replace('cust:', ''));
    if (!u) return [];
    const wa = u.resolvedPhone
      ? app.buildWhatsAppUrl(u.resolvedPhone, 'customerContact', { customerName: u.resolvedName }, 'Hi {{customerName}}, reaching out from {{storeName}}.')
      : '';
    return [
      { label: 'View Profile', icon: 'eye', onClick: () => openCustDrawer(u) },
      wa
        ? { label: 'WhatsApp Message', icon: 'message', href: wa }
        : { label: 'WhatsApp Message (No phone)', icon: 'message', disabled: true },
      ...(u.email ? [{ label: 'Email Customer', icon: 'file', href: `mailto:${u.email}` }] : [])
    ];
  });
}
