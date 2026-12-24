// ============================================================================
// XC MEN Admin Console — Core Operations Views
// Dashboard, Orders, Payments/UPI/Refunds, Shipments, Returns/Exchanges, Customers
// ============================================================================

import {
  db, COLLECTIONS, doc, updateDoc, addDoc, collection, serverTimestamp,
  adjustProductSizeStock, toDate, friendlyFirebaseError
} from './firebase.js';
import {
  esc, icon, fmtNum, fmtDate, toInputDate, badgeClassForStatus,
  renderLineChartSvg, renderBarChartSvg, renderDonutSvg, renderRankBars,
  computeDateRange, downloadCsv, debounce, safeUrl, generateOrderId, sortSizes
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
// 1. DASHBOARD
// ============================================================================
let dashState = { preset: '30d', customStart: '', customEnd: '' };

export async function renderDashboard(root, { app }) {
  const { state, fmtMoney, getCostPrice, currency } = app;
  const range = computeDateRange(dashState.preset, dashState.customStart, dashState.customEnd);

  const ordersAll = state.cache.orders;
  const orders = ordersAll.filter(o => inRange(o.createdAt || o.createdAtMs, range));
  const nonCancelled = orders.filter(o => String(o.status || '').toLowerCase() !== 'cancelled');
  const products = state.cache.products;
  const returns = state.cache.returns;

  // Financial metrics (clearly separated)
  const totalRevenue = nonCancelled.reduce((s, o) => s + Number(o.total || 0), 0);
  const totalDiscounts = nonCancelled.reduce((s, o) => s + Number(o.discount || 0), 0);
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

  // Status counts
  const countStatus = (st) => orders.filter(o => String(o.status || '').toLowerCase() === st).length;
  const pendingOrders = countStatus('pending');
  const confirmedOrders = countStatus('confirmed');
  const shippedOrders = countStatus('shipped');
  const deliveredOrders = countStatus('delivered');
  const cancelledOrders = countStatus('cancelled');

  // Payment breakdown
  const codSales = nonCancelled.filter(o => String(o.paymentMethod || '').toUpperCase() === 'COD')
    .reduce((s, o) => s + Number(o.total || 0), 0);
  const upiSales = nonCancelled.filter(o => String(o.paymentMethod || '').toUpperCase() === 'UPI')
    .reduce((s, o) => s + Number(o.total || 0), 0);
  const pendingUpi = ordersAll.filter(o =>
    String(o.paymentMethod || '').toUpperCase() === 'UPI' && !o.paymentVerified &&
    !['rejected'].includes(String(o.paymentStatus || '').toLowerCase()) &&
    String(o.status || '').toLowerCase() !== 'cancelled'
  ).length;
  const pendingReturns = returns.filter(r => ['Requested', 'Return In Transit', 'Received', 'Inspection'].includes(r.status)).length;

  // Product & inventory stats
  const activeProducts = products.filter(p => p.active !== false).length;
  let outOfStockProducts = 0;
  let lowStockProducts = 0;
  let inventoryValuation = 0;

  products.forEach(p => {
    const stockMap = p.sizeStock || {};
    const reorderMap = p.reorderLevels || {};
    const vals = Object.entries(stockMap);
    const totalQty = vals.reduce((s, [, q]) => s + Math.max(0, Number(q || 0)), 0);
    const cost = getCostPrice(p.id);
    inventoryValuation += totalQty * (cost || 0);
    if (totalQty <= 0) outOfStockProducts++;
    else if (vals.some(([sz, q]) => Number(q || 0) <= Number(reorderMap[sz] ?? p.defaultReorderLevel ?? 5))) {
      lowStockProducts++;
    }
  });

  // Trends bucketed by day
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
  const revTrend = sortedKeys.map(k => ({ label: dayBuckets.get(k).label, value: Math.round(dayBuckets.get(k).revenue) }));
  const ordTrend = sortedKeys.map(k => ({ label: dayBuckets.get(k).label, value: dayBuckets.get(k).orders }));

  // Sales rankings
  const catMap = {}, prodMap = {}, sizeMap = {}, colMap = {};
  const prodLookup = Object.fromEntries(products.map(p => [p.id, p]));
  nonCancelled.forEach(o => {
    activeItemsOf(o).forEach(it => {
      if (it.activeQty <= 0) return;
      const rev = it.activeQty * Number(it.unitPrice ?? it.price ?? 0);
      const pRef = prodLookup[it.productId];
      const cat = it.category || pRef?.categoryName || pRef?.category || 'Uncategorized';
      catMap[cat] = (catMap[cat] || 0) + rev;
      const pName = it.title || it.productTitle || pRef?.title || 'Product';
      prodMap[pName] = (prodMap[pName] || 0) + rev;
      const sz = it.size || 'FS';
      sizeMap[sz] = (sizeMap[sz] || 0) + it.activeQty;
      const col = it.colour || pRef?.colour || 'Standard';
      colMap[col] = (colMap[col] || 0) + it.activeQty;
    });
  });

  const topRank = (obj, n = 6) => Object.entries(obj).sort((a, b) => b[1] - a[1]).slice(0, n).map(([label, value]) => ({ label, value }));

  const paySegments = [
    { label: 'COD', value: Math.round(codSales), color: '#141619' },
    { label: 'UPI', value: Math.round(upiSales), color: '#b47b2b' }
  ];
  const otherSales = Math.max(0, totalRevenue - codSales - upiSales);
  if (otherSales > 0) paySegments.push({ label: 'Other', value: Math.round(otherSales), color: '#767d87' });

  const inStockCount = Math.max(0, products.length - outOfStockProducts - lowStockProducts);

  root.innerHTML = `
    <div class="view-header">
      <div class="view-header-meta">
        <h2>${esc(app.storeName())} Overview</h2>
        <p>Showing live Firestore metrics for <strong>${esc(range.label)}</strong></p>
      </div>
      <div class="btn-row">
        <select id="dash-preset" style="width:auto;height:36px">
          <option value="today" ${dashState.preset === 'today' ? 'selected' : ''}>Today</option>
          <option value="yesterday" ${dashState.preset === 'yesterday' ? 'selected' : ''}>Yesterday</option>
          <option value="7d" ${dashState.preset === '7d' ? 'selected' : ''}>Last 7 days</option>
          <option value="30d" ${dashState.preset === '30d' ? 'selected' : ''}>Last 30 days</option>
          <option value="this_month" ${dashState.preset === 'this_month' ? 'selected' : ''}>This month</option>
          <option value="last_month" ${dashState.preset === 'last_month' ? 'selected' : ''}>Last month</option>
          <option value="custom" ${dashState.preset === 'custom' ? 'selected' : ''}>Custom range</option>
          <option value="all" ${dashState.preset === 'all' ? 'selected' : ''}>All time</option>
        </select>
        ${dashState.preset === 'custom' ? `
          <input type="date" id="dash-start" value="${esc(dashState.customStart)}" style="width:145px;height:36px"/>
          <input type="date" id="dash-end" value="${esc(dashState.customEnd)}" style="width:145px;height:36px"/>
          <button type="button" id="dash-apply-custom" class="btn btn-primary btn-sm">Apply</button>
        ` : ''}
      </div>
    </div>

    ${(pendingUpi > 0 || pendingReturns > 0 || outOfStockProducts > 0) ? `
      <div class="alert alert-warning" style="display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap">
        <div>
          <strong>Action queue:</strong>
          ${pendingUpi > 0 ? `${pendingUpi} pending UPI verification(s)` : ''}
          ${pendingUpi > 0 && pendingReturns > 0 ? ' · ' : ''}
          ${pendingReturns > 0 ? `${pendingReturns} pending return request(s)` : ''}
          ${(pendingUpi > 0 || pendingReturns > 0) && outOfStockProducts > 0 ? ' · ' : ''}
          ${outOfStockProducts > 0 ? `${outOfStockProducts} out-of-stock product(s)` : ''}
        </div>
        <div class="btn-row">
          ${pendingUpi > 0 ? `<button class="btn btn-sm btn-secondary" data-jump="payments">Verify UPI</button>` : ''}
          ${pendingReturns > 0 ? `<button class="btn btn-sm btn-secondary" data-jump="returns">Review Returns</button>` : ''}
          ${outOfStockProducts > 0 ? `<button class="btn btn-sm btn-secondary" data-jump="inventory">Check Stock</button>` : ''}
        </div>
      </div>` : ''}

    <!-- Primary Financial KPIs -->
    <div class="kpi-grid">
      <div class="kpi-card highlight">
        <span class="kpi-label">Total Revenue (Excl. Cancelled)</span>
        <span class="kpi-value">${esc(fmtMoney(totalRevenue))}</span>
        <span class="kpi-sub">Discounts applied: ${esc(fmtMoney(totalDiscounts))}</span>
      </div>
      <div class="kpi-card">
        <span class="kpi-label">Net Sales</span>
        <span class="kpi-value">${esc(fmtMoney(netSales))}</span>
        <span class="kpi-sub">Refunds deducted: ${esc(fmtMoney(totalRefunds))}</span>
      </div>
      <div class="kpi-card">
        <span class="kpi-label">Est. Gross Profit *</span>
        <span class="kpi-value">${esc(fmtMoney(estimatedGrossProfit))}</span>
        <span class="kpi-sub">Estimate: Net sales − cost price</span>
      </div>
      <div class="kpi-card">
        <span class="kpi-label">Average Order Value</span>
        <span class="kpi-value">${esc(fmtMoney(avgOrderValue))}</span>
        <span class="kpi-sub">${nonCancelled.length} valid orders</span>
      </div>
      <div class="kpi-card">
        <span class="kpi-label">COD Sales</span>
        <span class="kpi-value">${esc(fmtMoney(codSales))}</span>
        <span class="kpi-sub">Cash on delivery</span>
      </div>
      <div class="kpi-card">
        <span class="kpi-label">UPI Sales</span>
        <span class="kpi-value">${esc(fmtMoney(upiSales))}</span>
        <span class="kpi-sub">${pendingUpi} awaiting verification</span>
      </div>
    </div>

    <!-- Order Status & Catalog KPIs -->
    <div class="kpi-grid compact mt-3">
      <div class="kpi-card"><span class="kpi-label">Total Orders</span><span class="kpi-value">${fmtNum(orders.length)}</span></div>
      <div class="kpi-card ${pendingOrders ? 'warn-tint' : ''}"><span class="kpi-label">Pending</span><span class="kpi-value">${fmtNum(pendingOrders)}</span></div>
      <div class="kpi-card"><span class="kpi-label">Confirmed</span><span class="kpi-value">${fmtNum(confirmedOrders)}</span></div>
      <div class="kpi-card"><span class="kpi-label">Shipped</span><span class="kpi-value">${fmtNum(shippedOrders)}</span></div>
      <div class="kpi-card"><span class="kpi-label">Delivered</span><span class="kpi-value">${fmtNum(deliveredOrders)}</span></div>
      <div class="kpi-card"><span class="kpi-label">Cancelled</span><span class="kpi-value">${fmtNum(cancelledOrders)}</span></div>
      <div class="kpi-card ${pendingUpi ? 'warn-tint' : ''}"><span class="kpi-label">Pending UPI</span><span class="kpi-value">${fmtNum(pendingUpi)}</span></div>
      <div class="kpi-card ${pendingReturns ? 'warn-tint' : ''}"><span class="kpi-label">Pending Returns</span><span class="kpi-value">${fmtNum(pendingReturns)}</span></div>
      <div class="kpi-card"><span class="kpi-label">Total Customers</span><span class="kpi-value">${fmtNum(state.cache.users.length)}</span></div>
      <div class="kpi-card"><span class="kpi-label">Total Products</span><span class="kpi-value">${fmtNum(products.length)}</span><span class="kpi-sub">${activeProducts} active</span></div>
      <div class="kpi-card ${outOfStockProducts ? 'danger-tint' : ''}"><span class="kpi-label">Out of Stock</span><span class="kpi-value">${fmtNum(outOfStockProducts)}</span></div>
      <div class="kpi-card ${lowStockProducts ? 'warn-tint' : ''}"><span class="kpi-label">Low Stock</span><span class="kpi-value">${fmtNum(lowStockProducts)}</span></div>
      <div class="kpi-card"><span class="kpi-label">Inventory Valuation</span><span class="kpi-value">${esc(fmtMoney(inventoryValuation))}</span><span class="kpi-sub">At cost price</span></div>
    </div>

    <!-- Trends Row -->
    <div class="grid-2 mt-4">
      <div class="panel">
        <div class="panel-header"><h3>Revenue Trend</h3><span class="text-xs text-muted">${esc(range.label)}</span></div>
        <div class="panel-body"><div class="chart-box">${renderLineChartSvg(revTrend, { valuePrefix: currency() })}</div></div>
      </div>
      <div class="panel">
        <div class="panel-header"><h3>Order Volume Trend</h3><span class="text-xs text-muted">${esc(range.label)}</span></div>
        <div class="panel-body"><div class="chart-box">${renderBarChartSvg(ordTrend)}</div></div>
      </div>
    </div>

    <!-- Breakdown Row -->
    <div class="grid-3 mt-4">
      <div class="panel">
        <div class="panel-header"><h3>Payment Method Breakdown</h3></div>
        <div class="panel-body">
          <div class="donut-wrap">
            ${renderDonutSvg(paySegments)}
            <div class="donut-legend">
              ${paySegments.map(s => `<div class="legend-item"><span class="legend-left"><span class="legend-dot" style="background:${s.color}"></span>${esc(s.label)}</span><strong class="tabular">${esc(fmtMoney(s.value))}</strong></div>`).join('')}
            </div>
          </div>
        </div>
      </div>
      <div class="panel">
        <div class="panel-header"><h3>Inventory Status</h3></div>
        <div class="panel-body">
          ${renderRankBars([
            { label: 'Healthy Stock', value: inStockCount },
            { label: 'Low Stock', value: lowStockProducts },
            { label: 'Out of Stock', value: outOfStockProducts }
          ], { barClass: 'accent' })}
          <div class="mt-3 text-xs text-muted">Active colourway products: <strong>${activeProducts}</strong> / ${products.length}</div>
        </div>
      </div>
      <div class="panel">
        <div class="panel-header"><h3>Sales by Category</h3></div>
        <div class="panel-body">${renderRankBars(topRank(catMap), { valueFormatter: fmtMoney })}</div>
      </div>
    </div>

    <!-- Rankings Row -->
    <div class="grid-3 mt-4">
      <div class="panel">
        <div class="panel-header"><h3>Best-Selling Products</h3></div>
        <div class="panel-body">${renderRankBars(topRank(prodMap), { valueFormatter: fmtMoney })}</div>
      </div>
      <div class="panel">
        <div class="panel-header"><h3>Best-Selling Sizes (Units)</h3></div>
        <div class="panel-body">${renderRankBars(topRank(sizeMap), { barClass: 'info' })}</div>
      </div>
      <div class="panel">
        <div class="panel-header"><h3>Best-Selling Colourways (Units)</h3></div>
        <div class="panel-body">${renderRankBars(topRank(colMap), { barClass: 'accent' })}</div>
      </div>
    </div>

    <div class="alert alert-neutral mt-4 text-xs">
      <strong>* Metric Transparency Note:</strong> Estimated Gross Profit is calculated client-side as <code>Net Sales − Σ(item costPrice × activeQty)</code>. It excludes payment gateway fees, shipping carrier invoices, packaging, GST filings, and marketing spend. Do not treat dashboard estimates as audited accounting figures.
    </div>
  `;

  root.querySelector('#dash-preset').onchange = (e) => {
    dashState.preset = e.target.value;
    if (dashState.preset === 'custom' && !dashState.customStart) {
      const d = new Date(); d.setDate(d.getDate() - 14);
      dashState.customStart = toInputDate(d);
      dashState.customEnd = toInputDate(new Date());
    }
    renderDashboard(root, { app });
  };
  root.querySelector('#dash-apply-custom')?.addEventListener('click', () => {
    dashState.customStart = root.querySelector('#dash-start').value;
    dashState.customEnd = root.querySelector('#dash-end').value;
    renderDashboard(root, { app });
  });
  root.querySelectorAll('[data-jump]').forEach(b => b.onclick = () => app.navigate(b.dataset.jump));
}

// ============================================================================
// 2. ORDER MANAGEMENT
// ============================================================================
let orderUi = { search: '', status: '', payment: '', dateFrom: '', dateTo: '', page: 1 };

export async function renderOrders(root, { app, params = {} }) {
  if (params.search !== undefined) { orderUi.search = params.search; orderUi.page = 1; }
  const { state, fmtMoney } = app;
  const pageSize = 20;

  const filtered = state.cache.orders.filter(o => {
    const q = orderUi.search.trim().toLowerCase();
    if (q) {
      const hay = [o.id, o.orderNumber, o.customerName, o.customerPhone, o.customerEmail, o.utr].join(' ').toLowerCase();
      if (!hay.includes(q)) return false;
    }
    if (orderUi.status && o.status !== orderUi.status) return false;
    if (orderUi.payment && String(o.paymentMethod || '').toUpperCase() !== orderUi.payment) return false;
    if (orderUi.dateFrom || orderUi.dateTo) {
      const d = getOrderDate(o);
      if (!d) return false;
      if (orderUi.dateFrom && d < new Date(orderUi.dateFrom + 'T00:00:00')) return false;
      if (orderUi.dateTo && d > new Date(orderUi.dateTo + 'T23:59:59')) return false;
    }
    return true;
  });

  const totalPages = Math.max(1, Math.ceil(filtered.length / pageSize));
  orderUi.page = Math.min(orderUi.page, totalPages);
  const rows = filtered.slice((orderUi.page - 1) * pageSize, orderUi.page * pageSize);

  root.innerHTML = `
    <div class="view-header">
      <div class="view-header-meta">
        <h2>Orders</h2>
        <p>${filtered.length} matching order(s) · sorted newest first</p>
      </div>
      <div class="btn-row">
        <button class="btn btn-secondary" id="ord-export-btn">${icon('download', 15)} Export CSV</button>
        <button class="btn btn-primary" id="ord-create-btn">${icon('plus', 15)} Create Order</button>
      </div>
    </div>

    <div class="panel">
      <div class="toolbar">
        <div class="search-field">${icon('search', 14)}<input id="ord-search" type="search" placeholder="Order ID, customer, phone, UTR…" value="${esc(orderUi.search)}" /></div>
        <select id="ord-status">
          <option value="">All Statuses</option>
          ${['Pending','Confirmed','Shipped','Delivered','Cancelled'].map(s => `<option ${orderUi.status === s ? 'selected' : ''}>${s}</option>`).join('')}
        </select>
        <select id="ord-pay">
          <option value="">All Payments</option>
          <option value="COD" ${orderUi.payment === 'COD' ? 'selected' : ''}>COD</option>
          <option value="UPI" ${orderUi.payment === 'UPI' ? 'selected' : ''}>UPI</option>
        </select>
        <input type="date" id="ord-from" value="${esc(orderUi.dateFrom)}" title="From date" />
        <input type="date" id="ord-to" value="${esc(orderUi.dateTo)}" title="To date" />
      </div>
      <div class="table-wrap">
        <table class="data-table">
          <thead>
            <tr>
              <th>Order ID</th><th>Customer</th><th>Date</th><th>Items</th>
              <th class="num">Total</th><th>Payment</th><th>Status</th><th class="text-right" style="width:56px"></th>
            </tr>
          </thead>
          <tbody>
            ${rows.length ? rows.map(o => `
              <tr>
                <td>
                  <strong class="mono clickable-title" data-open-order="${esc(o.id)}">${esc(o.orderNumber || o.id.slice(0, 10))}</strong>
                  ${o.cancellationRequest?.status === 'pending' ? `<br/><span class="badge badge-danger" style="font-size:10px">Cancel Req</span>` : ''}
                  ${o.isManualOrder ? `<br/><span class="badge" style="font-size:10px">Manual / Test</span>` : ''}
                </td>
                <td>
                  <div class="fw-600">${esc(o.customerName || o.shippingAddress?.name || 'Customer')}</div>
                  <div class="text-xs text-muted">${esc(o.customerPhone || o.shippingAddress?.phone || o.customerEmail || '')}</div>
                </td>
                <td class="text-sm">${esc(fmtDate(o.createdAt || o.createdAtMs, true))}</td>
                <td class="text-sm">${(o.items || []).reduce((s, it) => s + Number(it.quantity || 0), 0)} unit(s)</td>
                <td class="num fw-600">${esc(fmtMoney(o.total || 0))}${o.refundedAmount ? `<div class="text-xs text-danger">-${esc(fmtMoney(o.refundedAmount))} ref</div>` : ''}</td>
                <td>
                  <span class="badge ${o.paymentVerified ? 'badge-success' : (o.paymentMethod === 'UPI' ? 'badge-warning' : badgeClassForStatus(o.paymentStatus))}">${esc(o.paymentMethod || 'COD')} · ${esc(o.paymentStatus || 'Pending')}</span>
                </td>
                <td><span class="badge ${badgeClassForStatus(o.status)}">${esc(o.status || 'Pending')}</span></td>
                <td class="text-right">${app.renderKebabTrigger(`ord:${o.id}`)}</td>
              </tr>`).join('') : `<tr><td colspan="8"><div class="empty-state"><strong>No orders found</strong><p>New storefront orders placed in Firestore appear here in real time, or click <strong>Create Order</strong> to add a manual/test order.</p></div></td></tr>`}
          </tbody>
        </table>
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

  const applyFilter = debounce(() => { orderUi.page = 1; renderOrders(root, { app }); }, 200);
  root.querySelector('#ord-search').oninput = (e) => { orderUi.search = e.target.value; applyFilter(); };
  root.querySelector('#ord-status').onchange = (e) => { orderUi.status = e.target.value; orderUi.page = 1; renderOrders(root, { app }); };
  root.querySelector('#ord-pay').onchange = (e) => { orderUi.payment = e.target.value; orderUi.page = 1; renderOrders(root, { app }); };
  root.querySelector('#ord-from').onchange = (e) => { orderUi.dateFrom = e.target.value; orderUi.page = 1; renderOrders(root, { app }); };
  root.querySelector('#ord-to').onchange = (e) => { orderUi.dateTo = e.target.value; orderUi.page = 1; renderOrders(root, { app }); };
  root.querySelector('#ord-prev').onclick = () => { orderUi.page--; renderOrders(root, { app }); };
  root.querySelector('#ord-next').onclick = () => { orderUi.page++; renderOrders(root, { app }); };

  root.querySelector('#ord-export-btn').onclick = () => {
    downloadCsv('xcmen-orders', ['orderId', 'date', 'customerName', 'phone', 'email', 'subtotal', 'discount', 'shippingFee', 'total', 'refundedAmount', 'paymentMethod', 'paymentStatus', 'utr', 'status', 'courier', 'trackingNumber'],
      filtered.map(o => ({
        orderId: o.orderNumber || o.id, date: fmtDate(o.createdAt || o.createdAtMs, true),
        customerName: o.customerName || '', phone: o.customerPhone || '', email: o.customerEmail || '',
        subtotal: o.subtotal || 0, discount: o.discount || 0, shippingFee: o.shippingFee || 0,
        total: o.total || 0, refundedAmount: o.refundedAmount || 0,
        paymentMethod: o.paymentMethod || '', paymentStatus: o.paymentStatus || '',
        utr: o.utr || '', status: o.status || '',
        courier: o.shipment?.courier || '', trackingNumber: o.shipment?.trackingNumber || ''
      })));
    app.toast('Orders exported to CSV.', 'success');
  };

  root.querySelector('#ord-create-btn').onclick = () => openCreateOrderModal(app, () => renderOrders(root, { app }));

  root.querySelectorAll('[data-open-order]').forEach(el => {
    el.onclick = () => openOrderDrawer(el.dataset.openOrder, app, () => renderOrders(root, { app }));
  });

  app.bindKebabMenus(root, (key) => {
    const o = state.cache.orders.find(x => x.id === key.replace('ord:', ''));
    if (!o) return [];
    const wa = app.buildWhatsAppUrl(o.customerPhone || o.shippingAddress?.phone, 'orderConfirmed', {
      customerName: o.customerName || o.shippingAddress?.name || 'Customer',
      orderId: o.orderNumber || o.id, total: fmtMoney(o.total || 0)
    });
    return [
      { label: 'Manage Order', icon: 'eye', onClick: () => openOrderDrawer(o.id, app, () => renderOrders(root, { app })) },
      { separator: true },
      { label: 'Print Invoice', icon: 'printer', onClick: () => app.printDocument('Order Invoice', o) },
      { label: 'Print Receipt', icon: 'file', onClick: () => app.printDocument('Customer Receipt', o) },
      { label: 'Print Packing Slip', icon: 'clipboard', onClick: () => app.printDocument('Packing Slip', o) },
      { label: 'Print Shipping Label', icon: 'truck', onClick: () => app.printDocument('Shipping Label', o) },
      ...(wa ? [{ separator: true }, { label: 'WhatsApp Confirm', icon: 'message', href: wa }] : [])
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
    title: 'Create Manual / Test Order',
    subtitle: 'Saves a real Pending order in Firestore so you can test fulfillment, UPI/COD verification, shipping, invoices & returns.',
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
        <div class="field"><label>PIN Code *</label><input id="co-pin" type="text" placeholder="682016" /></div>
        <div class="field"><label>Customer Notes</label><input id="co-notes" type="text" placeholder="Optional delivery / test note" /></div>
      </div>

      <div class="panel mb-3">
        <div class="panel-header">
          <h3>Order Items (Searchable Product List)</h3>
          <div class="btn-row">
            ${products.length ? `<button type="button" class="btn btn-sm btn-secondary" id="co-add-cat">${icon('plus', 13)} Catalog Item</button>` : ''}
            <button type="button" class="btn btn-sm btn-secondary" id="co-add-custom">${icon('plus', 13)} Custom Item</button>
          </div>
        </div>
        <div class="panel-body">
          <div id="co-items" style="display:grid;gap:8px"></div>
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
          <label>Shipping Fee (${esc(app.currency())})</label>
          <input id="co-ship" type="number" min="0" step="0.01" value="${Number(store.flatShippingFee ?? 99)}" />
        </div>
        <div class="field">
          <label>Calculated Grand Total</label>
          <div id="co-total-display" class="fw-700 mono" style="height:38px;display:flex;align-items:center;font-size:17px">${esc(fmtMoney(0))}</div>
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
      const computeTotals = () => {
        const subtotal = items.reduce((s, it) => s + Math.max(0, Number(it.quantity || 0)) * Math.max(0, Number(it.unitPrice || 0)), 0);
        const disc = Math.max(0, Number(mb.querySelector('#co-disc').value || 0));
        const ship = Math.max(0, Number(mb.querySelector('#co-ship').value || 0));
        const total = Math.max(0, subtotal - disc + ship);
        mb.querySelector('#co-total-display').textContent = fmtMoney(total);
        return { subtotal, discount: disc, shippingFee: ship, total };
      };

      const renderItems = () => {
        destroyPickers();
        const box = mb.querySelector('#co-items');
        if (!items.length) {
          box.innerHTML = `<p class="text-xs text-muted" style="margin:0">Add at least one item.</p>`;
          computeTotals();
          return;
        }
        box.innerHTML = items.map((it, i) => {
          if (it.mode === 'catalog' && products.length) {
            const p = products.find(x => x.id === it.productId) || products[0];
            const sizeOpts = sortSizes(Object.keys(p.sizeStock || {}).length ? Object.keys(p.sizeStock) : ['FS']);
            return `<div style="display:grid;grid-template-columns:2.4fr 96px 72px 96px auto;gap:8px;align-items:center">
              <div id="co-pk-${i}"></div>
              <select data-ci-size="${i}">${sizeOpts.map(sz => `<option value="${esc(sz)}" ${sz === it.size ? 'selected' : ''}>${esc(sz)} (${p.sizeStock?.[sz] ?? 0})</option>`).join('')}</select>
              <input type="number" min="1" data-ci-qty="${i}" value="${it.quantity}" title="Qty" />
              <input type="number" min="0" step="0.01" data-ci-price="${i}" value="${it.unitPrice}" title="Unit Price" />
              <button type="button" class="icon-btn sm text-danger" data-ci-del="${i}" title="Remove">×</button>
            </div>`;
          }
          return `<div style="display:grid;grid-template-columns:1.6fr 90px 72px 72px 96px auto;gap:8px;align-items:center">
            <input type="text" data-ci-title="${i}" value="${esc(it.title)}" placeholder="Item title" />
            <input type="text" data-ci-colour="${i}" value="${esc(it.colour)}" placeholder="Colour" />
            <input type="text" data-ci-size-txt="${i}" value="${esc(it.size)}" placeholder="Size" />
            <input type="number" min="1" data-ci-qty="${i}" value="${it.quantity}" title="Qty" />
            <input type="number" min="0" step="0.01" data-ci-price="${i}" value="${it.unitPrice}" title="Unit Price" />
            <button type="button" class="icon-btn sm text-danger" data-ci-del="${i}" title="Remove">×</button>
          </div>`;
        }).join('');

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
        box.querySelectorAll('[data-ci-size]').forEach(el => el.onchange = () => {
          const idx = Number(el.dataset.ciSize);
          const p = products.find(x => x.id === items[idx].productId);
          items[idx].size = el.value;
          items[idx].sku = p?.sizeSkus?.[el.value] || p?.skuPrefix || '';
        });
        box.querySelectorAll('[data-ci-title]').forEach(el => el.oninput = () => { items[Number(el.dataset.ciTitle)].title = el.value; });
        box.querySelectorAll('[data-ci-colour]').forEach(el => el.oninput = () => { items[Number(el.dataset.ciColour)].colour = el.value; });
        box.querySelectorAll('[data-ci-size-txt]').forEach(el => el.oninput = () => { items[Number(el.dataset.ciSizeTxt)].size = el.value.toUpperCase(); });
        box.querySelectorAll('[data-ci-qty]').forEach(el => el.oninput = () => { items[Number(el.dataset.ciQty)].quantity = Math.max(1, Math.floor(Number(el.value || 1))); computeTotals(); });
        box.querySelectorAll('[data-ci-price]').forEach(el => el.oninput = () => { items[Number(el.dataset.ciPrice)].unitPrice = Math.max(0, Number(el.value || 0)); computeTotals(); });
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
      mb.querySelector('#co-disc').oninput = computeTotals;
      mb.querySelector('#co-ship').oninput = computeTotals;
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
                  reason: `Manual/test order ${orderNumber}`,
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
            shippingAddress: { name: customerName, phone: customerPhone, line1, city, state: stateName, pincode },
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
            statusHistory: [{ status: 'Pending', at: nowIso, by: state.admin.email, note: `Manual/test order created (${paymentMethod})` }],
            createdAt: serverTimestamp(),
            createdAtMs: Date.now(),
            updatedAt: serverTimestamp()
          });

          draftCtl?.clear();
          await app.log('ORDER_CREATED_MANUAL', 'order', ref.id, `Created manual/test order #${orderNumber} for ${customerName} (${fmtMoney(total)})`, null, { orderNumber, total, paymentMethod });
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
  const waConfirm = app.buildWhatsAppUrl(order.customerPhone || addr.phone, 'orderConfirmed', {
    customerName: order.customerName || addr.name || 'Customer',
    orderId: order.orderNumber || order.id,
    total: fmtMoney(order.total || 0)
  });
  const waShip = app.buildWhatsAppUrl(order.customerPhone || addr.phone, 'orderShipped', {
    customerName: order.customerName || addr.name || 'Customer',
    orderId: order.orderNumber || order.id,
    courier: order.shipment?.courier || 'our courier',
    trackingNumber: order.shipment?.trackingNumber || 'Pending'
  });

  app.openDrawer({
    title: `Order #${order.orderNumber || order.id}`,
    subtitle: `Placed ${fmtDate(order.createdAt || order.createdAtMs, true)} · ${order.status || 'Pending'}`,
    size: 'lg',
    body: `
      <div class="btn-row mb-3">
        <button class="btn btn-sm btn-secondary" data-print="Order Invoice">${icon('printer', 14)} Invoice</button>
        <button class="btn btn-sm btn-secondary" data-print="Customer Receipt">Receipt</button>
        <button class="btn btn-sm btn-secondary" data-print="Packing Slip">Packing Slip</button>
        <button class="btn btn-sm btn-secondary" data-print="Shipping Label">Shipping Label</button>
        ${waConfirm ? `<a class="btn btn-sm btn-ghost" href="${esc(waConfirm)}" target="_blank" rel="noopener">WhatsApp Confirm</a>` : ''}
        ${waShip ? `<a class="btn btn-sm btn-ghost" href="${esc(waShip)}" target="_blank" rel="noopener">WhatsApp Track</a>` : ''}
      </div>

      ${order.cancellationRequest?.status === 'pending' ? `
        <div class="alert alert-danger">
          <strong>Customer Cancellation Request:</strong> ${esc(order.cancellationRequest.reason || 'No reason provided')}
        </div>` : ''}

      <div class="kv-grid mb-4">
        <div><span>Customer</span><strong>${esc(order.customerName || addr.name || '—')}</strong><div class="text-xs text-muted">${esc(order.customerPhone || addr.phone || '')} · ${esc(order.customerEmail || '')}</div></div>
        <div><span>Delivery Address</span>${esc([addr.line1, addr.line2, addr.city, addr.state, addr.pincode].filter(Boolean).join(', ') || '—')}</div>
        <div><span>Payment</span><strong>${esc(order.paymentMethod || 'COD')}</strong> · <span class="badge ${badgeClassForStatus(order.paymentStatus)}">${esc(order.paymentStatus || 'Pending')}</span>${order.utr ? `<div class="mono text-xs mt-1">UTR: ${esc(order.utr)}</div>` : ''}</div>
        <div><span>Shipment</span>${order.shipment?.courier ? `<strong>${esc(order.shipment.courier)}</strong> (${esc(order.shipment.trackingNumber || '—')})` : 'Not assigned yet'}</div>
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
                <td class="text-right">${active > 0 && order.status !== 'Cancelled' ? `<button class="btn btn-sm btn-danger-outline" data-pcancel="${idx}">Cancel qty</button>` : '—'}</td>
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

      <!-- Status Update -->
      <div class="panel mb-3">
        <div class="panel-header"><h3>Update Order Status</h3></div>
        <div class="panel-body">
          <div class="form-grid">
            <div class="field mb-2">
              <label>Order Status</label>
              <select id="od-status">
                ${['Pending','Confirmed','Shipped','Delivered','Cancelled'].map(s => `<option ${order.status === s ? 'selected' : ''}>${s}</option>`).join('')}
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
          ${String(order.paymentMethod || '').toUpperCase() === 'COD' && !order.paymentVerified && String(order.paymentStatus || '').toLowerCase() !== 'paid' ? `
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
            <div class="field"><label>City</label><input id="od-city" type="text" value="${esc(addr.city || '')}" /></div>
            <div class="field"><label>PIN Code</label><input id="od-pin" type="text" value="${esc(addr.pincode || '')}" /></div>
            <div class="field col-span-2"><label>Internal Admin Notes (Private)</label><textarea id="od-notes" rows="2">${esc(order.adminNotes || '')}</textarea></div>
          </div>
          <button class="btn btn-secondary btn-sm" id="od-save-details">Save Details (Audited)</button>
        </div>
      </div>

      <!-- Timeline -->
      <h3 style="margin:14px 0 8px;font-size:13.5px">Order Timeline &amp; Audit History</h3>
      <div class="timeline">
        ${(order.statusHistory || [{ status: order.status || 'Pending', at: order.createdAt || order.createdAtMs, by: 'System' }])
          .slice().reverse().map(h => `
            <div class="timeline-item">
              <strong>${esc(h.status || h.action)}</strong> — <span class="text-muted">${esc(fmtDate(h.at, true))} · ${esc(h.by || 'Admin')}</span>
              ${h.note ? `<div class="text-xs text-secondary">${esc(h.note)}</div>` : ''}
            </div>`).join('')}
      </div>
    `,
    onMount: (body) => {
      body.querySelectorAll('[data-print]').forEach(btn => {
        btn.onclick = () => app.printDocument(btn.dataset.print, order);
      });

      body.querySelector('#od-save-status').onclick = (e) => app.withBtnLoading(e.currentTarget, async () => {
        const nextStatus = body.querySelector('#od-status').value;
        const note = body.querySelector('#od-status-note').value.trim();
        const shouldRestock = body.querySelector('#od-restock').checked;
        const markCodPaid = body.querySelector('#od-cod-paid')?.checked;
        if (nextStatus === 'Cancelled' && !note) {
          return app.toast('Please enter a cancellation reason.', 'warning');
        }
        try {
          const history = [...(order.statusHistory || []), {
            status: nextStatus, at: new Date().toISOString(), by: state.admin.email, note
          }];
          const updates = { status: nextStatus, statusHistory: history, updatedAt: serverTimestamp() };

          if (nextStatus === 'Delivered' && markCodPaid && String(order.paymentMethod || '').toUpperCase() === 'COD' && !order.paymentVerified) {
            updates.paymentStatus = 'Paid';
            updates.paymentVerified = true;
            updates.paymentCollectedAt = serverTimestamp();
            updates.paymentVerifiedAt = serverTimestamp();
            updates.paymentVerifiedBy = state.admin.email;
            updates.paymentVerificationNote = note || 'COD collected on delivery';
            history.push({ action: 'COD Payment Collected', status: 'Paid', at: new Date().toISOString(), by: state.admin.email, note: updates.paymentVerificationNote });
          }

          if (nextStatus === 'Cancelled') {
            updates.cancelledAt = serverTimestamp();
            updates.cancellationReason = note;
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
          city: body.querySelector('#od-city').value.trim(),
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
          onChanged();
        } catch (err) {
          app.toast(friendlyFirebaseError(err), 'error');
        }
      }, 'Saving…');

      body.querySelectorAll('[data-pcancel]').forEach(btn => {
        btn.onclick = () => {
          const idx = Number(btn.dataset.pcancel);
          const item = order.items[idx];
          const maxCancel = Math.max(0, Number(item.quantity || 0) - Number(item.cancelledQty || 0));
          app.openModal({
            title: `Partial Cancel: ${item.title || 'Item'}`,
            body: `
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
                    action: 'Partial Cancellation', status: order.status, at: new Date().toISOString(), by: state.admin.email,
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
    }
  });
}

// ============================================================================
// 3. PAYMENTS, MANUAL UPI & COD COLLECTION VERIFICATION + REFUNDS
// ============================================================================
let payTab = 'upi';

export async function renderPayments(root, { app }) {
  const { state, fmtMoney } = app;
  const orders = state.cache.orders;
  const upiOrders = orders.filter(o => String(o.paymentMethod || '').toUpperCase() === 'UPI');
  const pendingUpi = upiOrders.filter(o => !o.paymentVerified && !['rejected'].includes(String(o.paymentStatus || '').toLowerCase()) && String(o.status || '').toLowerCase() !== 'cancelled');
  const codOrders = orders.filter(o => String(o.paymentMethod || '').toUpperCase() === 'COD');
  const pendingCod = codOrders.filter(o => !o.paymentVerified && !['paid', 'collected', 'failed', 'rejected'].includes(String(o.paymentStatus || '').toLowerCase()) && String(o.status || '').toLowerCase() !== 'cancelled');
  const refunds = [];
  orders.forEach(o => (o.refunds || []).forEach(r => refunds.push({ ...r, orderId: o.id, orderNumber: o.orderNumber || o.id, customerName: o.customerName })));

  const listForTab = payTab === 'upi' ? pendingUpi : (payTab === 'cod' ? pendingCod : (payTab === 'all_upi' ? upiOrders : codOrders));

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
      <button class="tab-btn ${payTab === 'all_upi' ? 'active' : ''}" data-ptab="all_upi">All UPI <span class="tab-count">${upiOrders.length}</span></button>
      <button class="tab-btn ${payTab === 'all_cod' ? 'active' : ''}" data-ptab="all_cod">All COD <span class="tab-count">${codOrders.length}</span></button>
      <button class="tab-btn ${payTab === 'refunds' ? 'active' : ''}" data-ptab="refunds">Refund Ledger <span class="tab-count">${refunds.length}</span></button>
    </div>

    <div class="panel">
      <div class="table-wrap">
        ${payTab === 'refunds' ? `
          <table class="data-table">
            <thead><tr><th>Order</th><th>Customer</th><th class="num">Amount</th><th>Method</th><th>External Ref</th><th>Status</th><th>Date</th></tr></thead>
            <tbody>
              ${refunds.length ? refunds.map(r => `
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
        ` : (payTab === 'cod' || payTab === 'all_cod') ? `
          <table class="data-table">
            <thead><tr><th>Order</th><th>Customer</th><th>Order Status</th><th class="num">COD Amount</th><th>Placed</th><th>Payment Status</th><th class="text-right" style="width:56px"></th></tr></thead>
            <tbody>
              ${listForTab.length ? listForTab.map(o => `
                <tr>
                  <td class="mono fw-600 clickable-title" data-pord="${esc(o.id)}">${esc(o.orderNumber || o.id.slice(0, 10))}</td>
                  <td>${esc(o.customerName || '—')}<div class="text-xs text-muted">${esc(o.customerPhone || '')}</div></td>
                  <td><span class="badge ${badgeClassForStatus(o.status)}">${esc(o.status || 'Pending')}</span></td>
                  <td class="num fw-600">${esc(fmtMoney(o.total || 0))}</td>
                  <td class="text-sm">${esc(fmtDate(o.createdAt || o.createdAtMs, true))}</td>
                  <td><span class="badge ${o.paymentVerified ? 'badge-success' : badgeClassForStatus(o.paymentStatus)}">${o.paymentVerified ? esc(o.paymentStatus || 'Paid') : esc(o.paymentStatus || 'Pending')}</span></td>
                  <td class="text-right">${app.renderKebabTrigger(`cod:${o.id}`)}</td>
                </tr>`).join('') : `<tr><td colspan="7"><div class="empty-state"><strong>COD queue is clear</strong><p>No COD orders awaiting collection in this view.</p></div></td></tr>`}
            </tbody>
          </table>
        ` : `
          <table class="data-table">
            <thead><tr><th>Order</th><th>Customer</th><th class="num">Expected UPI</th><th>UTR / Reference</th><th>Submitted</th><th>Status</th><th class="text-right" style="width:56px"></th></tr></thead>
            <tbody>
              ${listForTab.length ? listForTab.map(o => `
                <tr>
                  <td class="mono fw-600 clickable-title" data-pord="${esc(o.id)}">${esc(o.orderNumber || o.id.slice(0, 10))}</td>
                  <td>${esc(o.customerName || '—')}<div class="text-xs text-muted">${esc(o.customerPhone || '')}</div></td>
                  <td class="num fw-600">${esc(fmtMoney(o.total || 0))}</td>
                  <td class="mono">${esc(o.utr || '—')}</td>
                  <td class="text-sm">${esc(fmtDate(o.createdAt || o.createdAtMs, true))}</td>
                  <td><span class="badge ${o.paymentVerified ? 'badge-success' : badgeClassForStatus(o.paymentStatus)}">${o.paymentVerified ? 'Verified' : esc(o.paymentStatus || 'Awaiting Verification')}</span></td>
                  <td class="text-right">${app.renderKebabTrigger(`upi:${o.id}`)}</td>
                </tr>`).join('') : `<tr><td colspan="7"><div class="empty-state"><strong>Queue is clear</strong><p>No UPI orders in this view.</p></div></td></tr>`}
            </tbody>
          </table>
        `}
      </div>
    </div>
  `;

  root.querySelectorAll('[data-ptab]').forEach(b => b.onclick = () => { payTab = b.dataset.ptab; renderPayments(root, { app }); });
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
export async function renderShipments(root, { app }) {
  const { state } = app;
  const activeOrders = state.cache.orders.filter(o => o.status !== 'Cancelled');

  root.innerHTML = `
    <div class="view-header">
      <div class="view-header-meta"><h2>Shipping &amp; Shipments</h2><p>Assign couriers, tracking URLs &amp; delivery attempt logs exposed to storefront customers.</p></div>
    </div>
    <div class="panel">
      <div class="table-wrap">
        <table class="data-table">
          <thead><tr><th>Order</th><th>Destination</th><th>Courier</th><th>Tracking #</th><th>Expected</th><th>Status</th><th class="text-right" style="width:56px"></th></tr></thead>
          <tbody>
            ${activeOrders.length ? activeOrders.map(o => `
              <tr>
                <td class="mono fw-600 clickable-title" data-shord="${esc(o.id)}">${esc(o.orderNumber || o.id.slice(0, 10))}</td>
                <td class="text-sm">${esc(o.shippingAddress?.city || '—')} ${esc(o.shippingAddress?.pincode || '')}</td>
                <td>${esc(o.shipment?.courier || 'Unassigned')}</td>
                <td class="mono text-xs">${o.shipment?.trackingUrl ? `<a href="${esc(safeUrl(o.shipment.trackingUrl))}" target="_blank" rel="noopener" style="color:var(--info);text-decoration:underline">${esc(o.shipment.trackingNumber || 'Track')}</a>` : esc(o.shipment?.trackingNumber || '—')}</td>
                <td class="text-sm">${esc(fmtDate(o.shipment?.expectedDeliveryDate))}</td>
                <td><span class="badge ${badgeClassForStatus(o.shipment?.status || o.status)}">${esc(o.shipment?.status || o.status)}</span></td>
                <td class="text-right">${app.renderKebabTrigger(`ship:${o.id}`)}</td>
              </tr>`).join('') : `<tr><td colspan="7"><div class="empty-state"><strong>No active orders</strong></div></td></tr>`}
          </tbody>
        </table>
      </div>
    </div>
  `;

  root.querySelectorAll('[data-shord]').forEach(el => el.onclick = () => openOrderDrawer(el.dataset.shord, app, () => renderShipments(root, { app })));

  const openShipModal = (o) => {
    const sh = o.shipment || {};
    let draftCtl = null;
    app.openModal({
      title: `Shipment — #${o.orderNumber || o.id}`,
      body: `
        <div id="sh-draft-slot"></div>
        <div style="display:flex;justify-content:flex-end;margin-bottom:6px"><span class="draft-status-pill hidden" data-draft-indicator></span></div>
        <div class="form-grid">
          <div class="field"><label>Courier Name</label><input id="sh-courier" type="text" value="${esc(sh.courier || '')}" placeholder="Delhivery / BlueDart / DTDC" /></div>
          <div class="field"><label>Tracking / AWB Number</label><input id="sh-awb" type="text" value="${esc(sh.trackingNumber || '')}" /></div>
          <div class="field col-span-2"><label>Tracking URL</label><input id="sh-url" type="url" value="${esc(sh.trackingUrl || '')}" placeholder="https://..." /></div>
          <div class="field"><label>Shipping Date</label><input id="sh-date" type="date" value="${esc(toInputDate(sh.shippingDate))}" /></div>
          <div class="field"><label>Expected Delivery</label><input id="sh-eta" type="date" value="${esc(toInputDate(sh.expectedDeliveryDate))}" /></div>
          <div class="field"><label>Shipment Status</label><select id="sh-status">${['Packed','Shipped','In Transit','Out for Delivery','Delivery Attempt Failed','Delivered','RTO'].map(s => `<option ${sh.status === s ? 'selected' : ''}>${s}</option>`).join('')}</select></div>
          <div class="field"><label>Delivery Attempts</label><input id="sh-attempts" type="number" min="0" value="${Number(sh.attempts || 0)}" /></div>
          <div class="field col-span-2"><label>Delivery Notes</label><textarea id="sh-notes" rows="2">${esc(sh.notes || '')}</textarea></div>
        </div>
        <label class="checkbox-label"><input type="checkbox" id="sh-mark-order" ${o.status === 'Confirmed' ? 'checked' : ''} /><span>Also mark order status as Shipped</span></label>
      `,
      footer: `<button type="button" class="btn btn-secondary" id="sh-draft" style="margin-right:auto">${icon('save', 14)} Save Draft</button><button class="btn btn-secondary" id="sh-cancel">Cancel</button><button class="btn btn-primary" id="sh-save">Save Shipment</button>`,
      onMount: (mb, mf) => {
        draftCtl = app.attachFormDraft(mb, {
          key: `shipment:${o.id}`, bannerHost: mb.querySelector('#sh-draft-slot'), saveBtn: mf.querySelector('#sh-draft'),
          getData: () => ({ courier: mb.querySelector('#sh-courier').value, awb: mb.querySelector('#sh-awb').value, url: mb.querySelector('#sh-url').value, date: mb.querySelector('#sh-date').value, eta: mb.querySelector('#sh-eta').value, status: mb.querySelector('#sh-status').value, attempts: mb.querySelector('#sh-attempts').value, notes: mb.querySelector('#sh-notes').value }),
          applyData: (d) => { mb.querySelector('#sh-courier').value = d.courier || ''; mb.querySelector('#sh-awb').value = d.awb || ''; mb.querySelector('#sh-url').value = d.url || ''; mb.querySelector('#sh-date').value = d.date || ''; mb.querySelector('#sh-eta').value = d.eta || ''; if (d.status) mb.querySelector('#sh-status').value = d.status; mb.querySelector('#sh-attempts').value = d.attempts ?? 0; mb.querySelector('#sh-notes').value = d.notes || ''; }
        });
        mf.querySelector('#sh-cancel').onclick = app.closeModal;
        mf.querySelector('#sh-save').onclick = (e) => app.withBtnLoading(e.currentTarget, async () => {
          const shipment = {
            courier: mb.querySelector('#sh-courier').value.trim(),
            trackingNumber: mb.querySelector('#sh-awb').value.trim(),
            trackingUrl: mb.querySelector('#sh-url').value.trim(),
            shippingDate: mb.querySelector('#sh-date').value || '',
            expectedDeliveryDate: mb.querySelector('#sh-eta').value || '',
            status: mb.querySelector('#sh-status').value,
            attempts: Number(mb.querySelector('#sh-attempts').value || 0),
            notes: mb.querySelector('#sh-notes').value.trim(),
            updatedAt: new Date().toISOString()
          };
          const updates = { shipment, updatedAt: serverTimestamp() };
          if (mb.querySelector('#sh-mark-order').checked && o.status !== 'Delivered') {
            updates.status = 'Shipped';
            updates.statusHistory = [...(o.statusHistory || []), { status: 'Shipped', at: new Date().toISOString(), by: state.admin.email, note: `${shipment.courier} ${shipment.trackingNumber}` }];
          }
          try {
            await updateDoc(doc(db, COLLECTIONS.orders, o.id), updates);
            draftCtl?.clear();
            await app.log('SHIPMENT_UPDATED', 'order', o.id, `Shipment updated: ${shipment.courier} ${shipment.trackingNumber}`, sh, shipment);
            await app.refresh(['orders']);
            app.closeModal();
            app.toast('Shipment details updated & synced.', 'success');
            renderShipments(root, { app });
          } catch (err) { app.toast(friendlyFirebaseError(err), 'error'); }
        }, 'Saving…');
      },
      onClose: () => draftCtl?.destroy()
    });
  };

  app.bindKebabMenus(root, (key) => {
    const o = state.cache.orders.find(x => x.id === key.replace('ship:', ''));
    if (!o) return [];
    return [
      { label: 'Update Shipment', icon: 'truck', onClick: () => openShipModal(o) },
      { label: 'Manage Order', icon: 'eye', onClick: () => openOrderDrawer(o.id, app, () => renderShipments(root, { app })) },
      { label: 'Print Shipping Label', icon: 'printer', onClick: () => app.printDocument('Shipping Label', o) }
    ];
  });
}

// ============================================================================
// 5. RETURNS & EXCHANGES (Kebab + Searchable Product Picker + Draft + Loader)
// ============================================================================
const RETURN_STATUSES = ['Requested','Approved','Rejected','Return In Transit','Received','Inspection','Exchange Processing','Refund Processing','Completed'];
let retUi = { search: '', status: '' };

export async function renderReturns(root, { app }) {
  const { state } = app;
  const filtered = state.cache.returns.filter(r => {
    if (retUi.status && r.status !== retUi.status) return false;
    const q = retUi.search.trim().toLowerCase();
    if (q) return [r.id, r.orderNumber, r.orderId, r.customerName, r.productTitle, r.type].join(' ').toLowerCase().includes(q);
    return true;
  });

  root.innerHTML = `
    <div class="view-header">
      <div class="view-header-meta"><h2>Returns &amp; Exchanges</h2><p>Stock is restored ONLY after item receipt, inspection &amp; resale approval (duplicate-protected).</p></div>
      <div class="btn-row"><button class="btn btn-secondary" id="ret-export">${icon('download', 15)} Export CSV</button></div>
    </div>
    <div class="panel">
      <div class="toolbar">
        <div class="search-field">${icon('search', 14)}<input id="ret-search" type="search" placeholder="Order ID, customer, product…" value="${esc(retUi.search)}" /></div>
        <select id="ret-status">
          <option value="">All Statuses</option>
          ${RETURN_STATUSES.map(s => `<option ${retUi.status === s ? 'selected' : ''}>${s}</option>`).join('')}
        </select>
      </div>
      <div class="table-wrap">
        <table class="data-table">
          <thead><tr><th>Request / Order</th><th>Type</th><th>Customer</th><th>Item</th><th>Condition</th><th>Restocked</th><th>Status</th><th class="text-right" style="width:56px"></th></tr></thead>
          <tbody>
            ${filtered.length ? filtered.map(r => `
              <tr>
                <td><strong class="mono">${esc(r.orderNumber || r.orderId || r.id.slice(0,8))}</strong><div class="text-xs text-muted">${esc(fmtDate(r.createdAt || r.createdAtMs))}</div></td>
                <td><span class="badge badge-dark">${esc(r.type || 'Return')}</span></td>
                <td>${esc(r.customerName || '—')}</td>
                <td class="text-sm">${esc(r.productTitle || 'Item')} (${esc(r.size || '—')}) × ${r.quantity || 1}</td>
                <td class="text-sm">${esc(r.itemCondition || 'Pending')}</td>
                <td>${r.restocked ? '<span class="badge badge-success">Yes</span>' : '<span class="badge">No</span>'}</td>
                <td><span class="badge ${badgeClassForStatus(r.status)}">${esc(r.status || 'Requested')}</span></td>
                <td class="text-right">${app.renderKebabTrigger(`ret:${r.id}`)}</td>
              </tr>`).join('') : `<tr><td colspan="8"><div class="empty-state"><strong>No return or exchange requests</strong></div></td></tr>`}
          </tbody>
        </table>
      </div>
    </div>
  `;

  root.querySelector('#ret-search').oninput = debounce((e) => { retUi.search = e.target.value; renderReturns(root, { app }); }, 200);
  root.querySelector('#ret-status').onchange = (e) => { retUi.status = e.target.value; renderReturns(root, { app }); };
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
// 6. CUSTOMER MANAGEMENT (Kebab + Loading states)
// ============================================================================
let custSearch = '';

export async function renderCustomers(root, { app }) {
  const { state, fmtMoney } = app;
  const orderByUser = {};
  state.cache.orders.forEach(o => {
    const key = o.userId || o.customerEmail || o.customerPhone;
    if (!key) return;
    if (!orderByUser[key]) orderByUser[key] = [];
    orderByUser[key].push(o);
  });

  const rows = state.cache.users.map(u => {
    const myOrders = orderByUser[u.id] || orderByUser[u.email] || orderByUser[u.phone] || [];
    const valid = myOrders.filter(o => o.status !== 'Cancelled');
    const spent = valid.reduce((s, o) => s + Number(o.total || 0), 0);
    const last = myOrders[0] ? getOrderDate(myOrders[0]) : null;
    return { ...u, computedOrders: myOrders.length, computedSpent: spent, lastOrderDate: last, myOrders };
  }).filter(u => {
    const q = custSearch.trim().toLowerCase();
    if (!q) return true;
    return [u.name, u.displayName, u.email, u.phone].join(' ').toLowerCase().includes(q);
  });

  root.innerHTML = `
    <div class="view-header">
      <div class="view-header-meta"><h2>Customers</h2><p>${rows.length} customer profile(s) · Authentication credentials are never exposed or editable here.</p></div>
      <div class="btn-row"><button class="btn btn-secondary" id="cust-export">${icon('download', 15)} Export CSV</button></div>
    </div>
    <div class="panel">
      <div class="toolbar">
        <div class="search-field">${icon('search', 14)}<input id="cust-search" type="search" placeholder="Name, email, or phone…" value="${esc(custSearch)}" /></div>
      </div>
      <div class="table-wrap">
        <table class="data-table">
          <thead><tr><th>Customer</th><th>Phone</th><th>Registered</th><th class="num">Orders</th><th class="num">Total Spend</th><th>Last Order</th><th>Status</th><th class="text-right" style="width:56px"></th></tr></thead>
          <tbody>
            ${rows.length ? rows.map(u => `
              <tr>
                <td><strong class="clickable-title" data-cust="${esc(u.id)}">${esc(u.name || u.displayName || 'Customer')}</strong><div class="text-xs text-muted">${esc(u.email || '—')}</div></td>
                <td>${esc(u.phone || '—')}</td>
                <td class="text-sm">${esc(fmtDate(u.createdAt || u.createdAtMs))}</td>
                <td class="num">${u.computedOrders}</td>
                <td class="num fw-600">${esc(fmtMoney(u.computedSpent))}</td>
                <td class="text-sm">${esc(fmtDate(u.lastOrderDate))}</td>
                <td><span class="badge ${u.status === 'blocked' ? 'badge-danger' : 'badge-success'}">${esc(u.status || 'Active')}</span></td>
                <td class="text-right">${app.renderKebabTrigger(`cust:${u.id}`)}</td>
              </tr>`).join('') : `<tr><td colspan="8"><div class="empty-state"><strong>No customers found</strong></div></td></tr>`}
          </tbody>
        </table>
      </div>
    </div>
  `;

  root.querySelector('#cust-search').oninput = debounce((e) => { custSearch = e.target.value; renderCustomers(root, { app }); }, 200);
  root.querySelector('#cust-export').onclick = () => {
    downloadCsv('xcmen-customers', ['id', 'name', 'email', 'phone', 'orders', 'totalSpent', 'status'],
      rows.map(u => ({ id: u.id, name: u.name || u.displayName || '', email: u.email || '', phone: u.phone || '', orders: u.computedOrders, totalSpent: u.computedSpent, status: u.status || 'Active' })));
    app.toast('Customer directory exported (no auth secrets).', 'success');
  };

  const openCustDrawer = (u) => {
    const userReturns = state.cache.returns.filter(r => r.userId === u.id);
    const userTickets = state.cache.supportTickets.filter(t => t.userId === u.id || t.customerEmail === u.email);
    app.openDrawer({
      title: u.name || u.displayName || 'Customer Profile',
      subtitle: u.email || u.phone || u.id,
      body: `
        <div class="kv-grid mb-4">
          <div><span>Total Orders</span><strong>${u.computedOrders}</strong></div>
          <div><span>Lifetime Spend</span><strong>${esc(fmtMoney(u.computedSpent))}</strong></div>
          <div><span>Phone</span>${esc(u.phone || '—')}</div>
          <div><span>Registered</span>${esc(fmtDate(u.createdAt || u.createdAtMs))}</div>
        </div>
        <div class="field"><label>Internal Admin Notes</label><textarea id="cu-notes" rows="2">${esc(u.adminNotes || '')}</textarea></div>
        <button class="btn btn-secondary btn-sm mb-4" id="cu-save-note">Save Note</button>
        <h3 style="margin:0 0 8px;font-size:13.5px">Order History (${u.myOrders.length})</h3>
        ${u.myOrders.length ? `<div class="panel mb-4"><table class="data-table compact"><tbody>${u.myOrders.slice(0, 12).map(o => `<tr><td class="mono">${esc(o.orderNumber || o.id.slice(0,8))}</td><td>${esc(fmtDate(o.createdAt || o.createdAtMs))}</td><td><span class="badge ${badgeClassForStatus(o.status)}">${esc(o.status)}</span></td><td class="num">${esc(fmtMoney(o.total))}</td></tr>`).join('')}</tbody></table></div>` : `<p class="text-sm text-muted mb-4">No orders placed yet.</p>`}
        <h3 style="margin:0 0 8px;font-size:13.5px">Returns (${userReturns.length}) · Support Tickets (${userTickets.length})</h3>
        <p class="text-xs text-muted">Saved addresses count: ${(u.addresses || []).length}</p>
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

  root.querySelectorAll('[data-cust]').forEach(el => el.onclick = () => openCustDrawer(rows.find(x => x.id === el.dataset.cust)));
  app.bindKebabMenus(root, (key) => {
    const u = rows.find(x => x.id === key.replace('cust:', ''));
    if (!u) return [];
    const wa = app.buildWhatsAppUrl(u.phone, 'supportReply', { customerName: u.name || u.displayName || 'Customer', ticketId: 'Profile' });
    return [
      { label: 'View Profile', icon: 'eye', onClick: () => openCustDrawer(u) },
      ...(wa ? [{ label: 'WhatsApp Customer', icon: 'message', href: wa }] : []),
      ...(u.email ? [{ label: 'Email Customer', icon: 'file', href: `mailto:${u.email}` }] : [])
    ];
  });
}
