const STORAGE_KEY_URL = 'invsmart_api_url';
const STORAGE_KEY_TOKEN = 'invsmart_api_token';
const DEFAULT_DEMO_API_URL = 'https://script.google.com/macros/s/AKfycbwAoh1TJYePBhrNtWTE5ndipkRJ76fw4TJve7AfJ27hevADer20m0lyGUR0DleaEz2d/exec';

const sessionRaw = localStorage.getItem('invsmart_session');
if (!sessionRaw) {
  window.location.href = 'login.html';
}
const currentUser = JSON.parse(sessionRaw || '{}');

if (currentUser.api_url && currentUser.api_url.startsWith('https://script.google.com/')) {
  localStorage.setItem(STORAGE_KEY_URL, currentUser.api_url.trim());
}

const userBanner = `${currentUser.company_name || 'InventorySmart'} • ${currentUser.full_name || currentUser.email || ''} (${currentUser.role || ''})`;

 BUCKETS = [
  { key: 'EXPIRED_30', label: '≤ 30 ngày / Hết hạn', color: '#e11d48' },
  { key: 'D31_60', label: '31 – 60 ngày', color: '#d97706' },
  { key: 'D61_90', label: '61 – 90 ngày', color: '#2563eb' },
  { key: 'D90_PLUS', label: '> 90 ngày', color: '#0d9488' },
  { key: 'NO_EXP', label: 'Không hạn dùng', color: '#6366f1' }
];

let state = { products: [], warehouses: [], balances: [], batches: [], movements: [], activeBucket: '' };
let whChart = null;
let agingChart = null;

const toNum = (v) => {
  if (typeof v === 'number') return Number.isFinite(v) ? v : 0;
  const s = String(v ?? '').trim();
  if (!s) return 0;
  const n = Number(s.replace(/[^0-9.-]/g, ''));
  return Number.isFinite(n) ? n : 0;
};

const fmtMoney = (n) => new Intl.NumberFormat('vi-VN', {
  style: 'currency',
  currency: 'VND',
  maximumFractionDigits: 0
}).format(toNum(n));

function showToast(msg) {
  const el = document.getElementById('toast');
  el.textContent = msg;
  el.classList.add('show');
  setTimeout(() => el.classList.remove('show'), 2600);
}

function getApiConfig() {
  const sessionUrl = (currentUser.api_url || '').trim();
  const storedUrl = (localStorage.getItem(STORAGE_KEY_URL) || '').trim();
  return {
    url: storedUrl || sessionUrl || DEFAULT_DEMO_API_URL,
    token: localStorage.getItem(STORAGE_KEY_TOKEN) || ''
  };
}

function daysUntil(dateStr) {
  if (!dateStr) return null;
  const target = new Date(`${String(dateStr).slice(0, 10)}T00:00:00`);
  if (Number.isNaN(target.getTime())) return null;
  const now = new Date();
  now.setHours(0, 0, 0, 0);
  return Math.ceil((target - now) / 86400000);
}

function bucketOfDays(days) {
  if (days === null) return 'NO_EXP';
  if (days <= 30) return 'EXPIRED_30';
  if (days <= 60) return 'D31_60';
  if (days <= 90) return 'D61_90';
  return 'D90_PLUS';
}

async function loadInventory(forceRefresh = false) {
  const { url, token } = getApiConfig();
  const statusEl = document.getElementById('syncStatus');

  try {
    statusEl.textContent = `${userBanner} — Đang đồng bộ từ Google Sheets...`;
    const sep = url.includes('?') ? '&' : '?';
    const refreshParam = forceRefresh ? '&refresh=1' : '';
    const endpoint = `${url}${sep}action=all${refreshParam}${token ? `&token=${encodeURIComponent(token)}` : ''}`;
    const res = await fetch(endpoint);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = await res.json();
    if (data.ok === false) throw new Error(data.error || 'API lỗi');

    const derivedBatches = Array.isArray(data.batches) && data.batches.length
      ? data.batches
      : (data.balances || []).map(b => ({
          batch_no: `BAL-${b.sku}-${b.warehouse_id}`,
          sku: b.sku,
          warehouse_id: b.warehouse_id,
          qty: toNum(b.current_stock),
          expiry_date: b.expiry_date || '',
          unit_cost: toNum(b.unit_cost)
        }));

    state = {
      products: data.products || [],
      warehouses: data.warehouses || [],
      balances: data.balances || [],
      batches: derivedBatches,
      movements: data.movements || [],
      activeBucket: ''
    };
    statusEl.textContent = `${userBanner} • Đã đồng bộ trực tiếp (${url === DEFAULT_DEMO_API_URL ? 'Demo Sheet' : 'Sheet công ty'})`;
  } catch (err) {
    state = { products: [], warehouses: [], balances: [], batches: [], movements: [], activeBucket: '' };
    statusEl.textContent = `${userBanner} • Không tải được dữ liệu (${err.message})`;
    showToast('Lỗi kết nối API Google Sheets');
  }

  document.getElementById('lastUpdated').textContent = `Cập nhật: ${new Date().toLocaleTimeString('vi-VN')}`;
  renderAll();
}

function renderCharts(whMap, enrichedBalances, bucketTotals) {
  const whTotals = {};
  state.warehouses.forEach(w => { whTotals[w.warehouse_id] = 0; });
  enrichedBalances.forEach(b => {
    const id = b.warehouse_id || 'WH-01';
    whTotals[id] = (whTotals[id] || 0) + toNum(b.stock_value);
  });

  const whLabels = Object.keys(whTotals).map(id => whMap[id] || id);
  const whValues = Object.values(whTotals);
  const barColors = ['#2563eb', '#0d9488', '#6366f1', '#d97706'];

  if (whChart) whChart.destroy();
  whChart = new Chart(document.getElementById('warehouseChart'), {
    type: 'bar',
    data: {
      labels: whLabels,
      datasets: [{
        label: 'Giá trị tồn (VNĐ)',
        data: whValues,
        backgroundColor: whLabels.map((_, i) => barColors[i % barColors.length]),
        borderRadius: 8
      }]
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      plugins: { legend: { display: false } },
      scales: {
        y: {
          beginAtZero: true,
          ticks: { callback: v => `${Math.round(v / 1e6)}tr` }
        }
      }
    }
  });

  if (agingChart) agingChart.destroy();
  agingChart = new Chart(document.getElementById('agingChart'), {
    type: 'doughnut',
    data: {
      labels: BUCKETS.map(b => b.label),
      datasets: [{
        data: BUCKETS.map(b => bucketTotals[b.key].value),
        backgroundColor: BUCKETS.map(b => b.color),
        borderWidth: 2,
        borderColor: '#ffffff'
      }]
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      plugins: { legend: { position: 'right' } }
    }
  });
}

//hàm này thêm sau, nếu không chạy được thì xóa đi
function promoHint(days) {
  if (days === null) return { text: 'Bán bình thường', cls: 'pill-ok' };
  if (days < 0) return { text: 'Thu hồi / Huỷ / Đổi NCC', cls: 'pill-out' };
  if (days <= 30) return { text: 'Xả gấp (3 tặng 2 / 4 tặng 1)', cls: 'pill-out' };
  if (days <= 60) return { text: 'Combo / Chuyển vùng', cls: 'pill-low' };
  return { text: 'Bán bình thường', cls: 'pill-info' };
}


function renderAll() {
  const productMap = Object.fromEntries(state.products.map(p => [p.sku, p]));
  const whMap = Object.fromEntries(state.warehouses.map(w => [w.warehouse_id, w.warehouse_name]));

  const whFilter = document.getElementById('warehouseFilter');
  const currentWh = whFilter.value;
  whFilter.innerHTML = '<option value="">Tất cả kho</option>' + state.warehouses.map(w =>
    `<option value="${w.warehouse_id}">${w.warehouse_id} — ${w.warehouse_name || ''}</option>`
  ).join('');
  whFilter.value = currentWh;

  document.getElementById('movSku').innerHTML = state.products.map(p =>
    `<option value="${p.sku}">${p.sku} — ${p.product_name}</option>`
  ).join('');
  document.getElementById('movWarehouse').innerHTML = state.warehouses.map(w =>
    `<option value="${w.warehouse_id}">${w.warehouse_id}</option>`
  ).join('');

  const bucketTotals = Object.fromEntries(BUCKETS.map(b => [b.key, { value: 0, count: 0 }]));
  const enrichedBatches = state.batches.map(bt => {
    const p = productMap[bt.sku] || {};
    const cost = toNum(bt.unit_cost) || toNum(p.cost_price);
    const qty = toNum(bt.qty);
    const val = qty * cost;
    const days = daysUntil(bt.expiry_date);
    const bucketKey = bucketOfDays(days);
    bucketTotals[bucketKey].value += val;
    bucketTotals[bucketKey].count += 1;
    return { ...bt, product_name: p.product_name || bt.sku, qty, days, bucketKey, val };
  }).sort((a, b) => (a.days ?? 99999) - (b.days ?? 99999));

  const strip = document.getElementById('bucketStrip');
  strip.innerHTML = BUCKETS.map(b => {
    const t = bucketTotals[b.key];
    const active = state.activeBucket === b.key ? 'active' : '';
    return `
      <button class="bucket-btn ${active}" data-bucket="${b.key}" style="border-top:3px solid ${b.color};">
        <div class="bucket-name" style="color:${b.color};">${b.label}</div>
        <div class="bucket-val">${fmtMoney(t.value)}</div>
        <div class="bucket-cnt">${t.count} lô</div>
      </button>
    `;
  }).join('');
  strip.querySelectorAll('.bucket-btn').forEach(btn => {
    btn.onclick = () => {
      state.activeBucket = state.activeBucket === btn.dataset.bucket ? '' : btn.dataset.bucket;
      renderAll();
    };
  });

  const shownBatches = enrichedBatches.filter(bt => {
    if (currentWh && bt.warehouse_id !== currentWh) return false;
    if (state.activeBucket && bt.bucketKey !== state.activeBucket) return false;
    return true;
  });

  document.getElementById('agingBody').innerHTML = shownBatches.length ? shownBatches.map(bt => {
    const bMeta = BUCKETS.find(x => x.key === bt.bucketKey);
    const daysText = bt.days === null ? '—' : (bt.days < 0 ? `Quá ${Math.abs(bt.days)}n` : `${bt.days}n`);
    const pillClass = bt.bucketKey === 'EXPIRED_30' ? 'pill-out' : (bt.bucketKey === 'D31_60' ? 'pill-low' : 'pill-info');
    return `
      <tr>
        <td><strong>${bt.batch_no}</strong></td>
        <td>${bt.sku}</td>
        <td>${bt.product_name}</td>
        <td>${whMap[bt.warehouse_id] || bt.warehouse_id}</td>
        <td class="num">${bt.qty.toLocaleString('vi-VN')}</td>
        <td>${bt.expiry_date || 'Không áp dụng'}</td>
        <td class="num">${daysText}</td>
        <td><span class="pill ${pillClass}">${bMeta.label}</span></td>
        <td class="num">${fmtMoney(bt.val)}</td>
      </tr>
    `;
  }).join('') : '<tr><td colspan="19" style="text-align:center;color:var(--muted);">Không có lô phù hợp</td></tr>';

  const query = document.getElementById('searchInput').value.trim().toLowerCase();
  const lowOnly = document.getElementById('lowStockOnly').checked;

  //đây là đoạn thêm sau, không chạy được thì xóa đi
  const hint = promoHint(bt.days);
  <td class="num">${fmtMoney(bt.val)}</td>
  <td><span class="pill ${hint.cls}">${hint.text}</span></td>
    
  const enrichedBalances = state.balances.map(b => {
    const p = productMap[b.sku] || {};
    const minStock = toNum(p.min_stock);
    const stock = toNum(b.current_stock);
    const cost = toNum(p.cost_price);
    const rawVal = toNum(b.stock_value);
    const value = rawVal > 0 ? rawVal : (stock * cost);
    let status = 'OK';
    if (stock <= 0) status = 'OUT';
    else if (minStock > 0 && stock <= minStock) status = 'LOW';
    return {
      ...b,
      qty_in: toNum(b.qty_in),
      qty_out: toNum(b.qty_out),
      current_stock: stock,
      product_name: p.product_name || b.sku,
      barcode: p.barcode || '',
      min_stock: minStock,
      stock_value: value,
      status
    };
  });

  const filteredBalances = enrichedBalances.filter(r => {
    if (currentWh && r.warehouse_id !== currentWh) return false;
    if (lowOnly && r.status === 'OK') return false;
    if (query && !`${r.sku} ${r.product_name} ${r.barcode}`.toLowerCase().includes(query)) return false;
    return true;
  });

  const totalValue = enrichedBalances.reduce((s, r) => s + r.stock_value, 0);
  const exp30 = bucketTotals.EXPIRED_30;
  document.getElementById('kpiValue').textContent = fmtMoney(totalValue);
  document.getElementById('kpiExpiringValue').textContent = fmtMoney(exp30.value);
  document.getElementById('kpiExpiringCount').textContent = `${exp30.count} lô cần xả gấp`;
  document.getElementById('kpiRows').textContent = enrichedBalances.length;
  document.getElementById('kpiProductsSub').textContent = `${state.products.length} mã SKU`;
  document.getElementById('kpiLowStock').textContent = enrichedBalances.filter(r => r.status !== 'OK').length;
  document.getElementById('kpiMovements').textContent = state.movements.length;

  document.getElementById('balanceBody').innerHTML = filteredBalances.length ? filteredBalances.map(r => {
    const pill = r.status === 'OUT'
      ? '<span class="pill pill-out">Hết hàng</span>'
      : r.status === 'LOW' ? '<span class="pill pill-low">Sắp hết</span>' : '<span class="pill pill-ok">Đủ tồn</span>';
    return `
      <tr>
        <td><strong>${r.sku}</strong></td>
        <td>${r.product_name}</td>
        <td>${whMap[r.warehouse_id] || r.warehouse_id}</td>
        <td class="num">${r.qty_in.toLocaleString('vi-VN')}</td>
        <td class="num">${r.qty_out.toLocaleString('vi-VN')}</td>
        <td class="num"><strong>${r.current_stock.toLocaleString('vi-VN')}</strong></td>
        <td class="num">${r.min_stock.toLocaleString('vi-VN')}</td>
        <td class="num">${fmtMoney(r.stock_value)}</td>
        <td>${pill}</td>
      </tr>
    `;
  }).join('') : '<tr><td colspan="9" style="text-align:center;color:var(--muted);">Không có dữ liệu phù hợp</td></tr>';

  document.getElementById('movementsBody').innerHTML = state.movements.slice(0, 15).map(m => `
    <tr>
      <td>${m.movement_id || ''}</td>
      <td>${m.date || ''}</td>
      <td><strong>${m.type || ''}</strong></td>
      <td>${m.sku || ''}</td>
      <td>${m.warehouse_id || ''}</td>
      <td class="num">${toNum(m.quantity).toLocaleString('vi-VN')}</td>
      <td>${m.batch_no || ''}</td>
      <td>${m.reference_doc || ''}</td>
      <td>${m.note || ''}</td>
    </tr>
  `).join('');

  renderCharts(whMap, enrichedBalances, bucketTotals);
}

const movModal = document.getElementById('movementModal');
document.getElementById('btnOpenMovement').onclick = () => movModal.classList.add('open');
document.getElementById('closeMovementModal').onclick = () => movModal.classList.remove('open');
document.getElementById('cancelMovement').onclick = () => movModal.classList.remove('open');

document.getElementById('movementForm').onsubmit = async (e) => {
  e.preventDefault();
  const payload = {
    action: 'recordMovement',
    type: document.getElementById('movType').value,
    sku: document.getElementById('movSku').value,
    warehouse_id: document.getElementById('movWarehouse').value,
    quantity: toNum(document.getElementById('movQty').value),
    batch_no: document.getElementById('movBatch').value.trim(),
    expiry_date: document.getElementById('movExpiry').value,
    reference_doc: document.getElementById('movRef').value.trim(),
    note: document.getElementById('movNote').value.trim(),
    created_by: currentUser.email || 'web'
  };
  const { url, token } = getApiConfig();
  if (token) payload.token = token;

  try {
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain;charset=utf-8' },
      body: JSON.stringify(payload)
    });
    const data = await res.json();
    if (data.ok === false) throw new Error(data.error || 'Lỗi lưu phiếu');
    movModal.classList.remove('open');
    e.target.reset();
    showToast('Đã ghi phiếu lên Google Sheets');
    await loadInventory(true);
  } catch (err) {
    showToast(`Lỗi gửi API: ${err.message}`);
  }
};

const cfgModal = document.getElementById('configModal');
document.getElementById('btnConfig').onclick = () => {
  const cfg = getApiConfig();
  document.getElementById('apiUrlInput').value = cfg.url;
  document.getElementById('apiTokenInput').value = cfg.token;
  cfgModal.classList.add('open');
};
document.getElementById('closeConfigModal').onclick = () => cfgModal.classList.remove('open');
document.getElementById('configForm').onsubmit = (e) => {
  e.preventDefault();
  localStorage.setItem(STORAGE_KEY_URL, document.getElementById('apiUrlInput').value.trim());
  localStorage.setItem(STORAGE_KEY_TOKEN, document.getElementById('apiTokenInput').value.trim());
  cfgModal.classList.remove('open');
  loadInventory(true);
};
document.getElementById('btnUseDemo').onclick = () => {
  localStorage.setItem(STORAGE_KEY_URL, DEFAULT_DEMO_API_URL);
  localStorage.removeItem(STORAGE_KEY_TOKEN);
  cfgModal.classList.remove('open');
  loadInventory(true);
};

document.getElementById('btnLogout').onclick = () => {
  localStorage.removeItem('invsmart_session');
  localStorage.removeItem(STORAGE_KEY_URL);
  localStorage.removeItem(STORAGE_KEY_TOKEN);
  window.location.href = 'login.html';
};

document.getElementById('btnClearBucket').onclick = () => { state.activeBucket = ''; renderAll(); };
document.getElementById('btnRefresh').onclick = () => loadInventory(true);
document.getElementById('searchInput').oninput = renderAll;
document.getElementById('warehouseFilter').onchange = renderAll;
document.getElementById('lowStockOnly').onchange = renderAll;

document.getElementById('btnExportCsv').onclick = () => {
  const headers = ['sku', 'warehouse_id', 'qty_in', 'qty_out', 'current_stock', 'stock_value'];
  const lines = [headers.join(',')].concat(
    state.balances.map(b => headers.map(h => JSON.stringify(b[h] ?? '')).join(','))
  );
  const blob = new Blob(['\uFEFF' + lines.join('\n')], { type: 'text/csv;charset=utf-8;' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `inventory-balance-${new Date().toISOString().slice(0, 10)}.csv`;
  a.click();
};

loadInventory(false);
