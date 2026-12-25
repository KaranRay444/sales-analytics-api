'use strict';

const state = { from: '', to: '', ordersPage: 1, ordersTotalPages: 1, lastDiscrepancy: null };
const $ = (id) => document.getElementById(id);
const els = {};
['range-form','from-date','to-date','range-reset','upload-form','file-input','dropzone','dropzone-title',
 'upload-button','upload-result','column-mapping','empty-notice','error-notice','kpi-revenue','kpi-orders','kpi-units',
 'kpi-aov','top-products-body','imports-body','import-errors','orders-body','orders-prev','orders-next',
 'orders-page-info','discrepancy-form','report-a-input','report-b-input','discrepancy-button',
 'discrepancy-result','discrepancy-output','discrepancy-mapping','discrepancy-summary',
 'discrepancy-note','discrepancy-body','discrepancy-export','dataset-form','dataset-input',
 'dataset-button','dataset-result','dataset-output','dataset-meta','dataset-head','dataset-body',
 'dataset-list','sample-button','sample-status','insights-grid','trend-chart','category-chart',
 'ask-form','ask-input','ask-button','ask-answer','ask-mode','auth-toggle','auth-panel','auth-form',
 'auth-name','auth-email','auth-password','auth-register','auth-result','auth-status','toast',
 'export-orders','export-products','export-daily','upload-signin-prompt','dataset-signin-prompt'].forEach((id) => { els[id] = $(id); });

const inr = (v) => '₹' + Number(v).toLocaleString('en-IN', { maximumFractionDigits: 0 });
const inr2 = (v) => '₹' + Number(v).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const count = (v) => Number(v).toLocaleString('en-IN');
const esc = (v) => String(v ?? '').replaceAll('&', '&amp;').replaceAll('<', '&lt;')
  .replaceAll('>', '&gt;').replaceAll('"', '&quot;');
const token = () => localStorage.getItem('sa_token') || '';

function toast(msg) {
  els.toast.textContent = msg; els.toast.hidden = false;
  clearTimeout(toast._t); toast._t = setTimeout(() => { els.toast.hidden = true; }, 4200);
}
async function fetchJson(url, options = {}) {
  const headers = { ...(options.headers || {}) };
  if (token()) headers.Authorization = `Bearer ${token()}`;
  const res = await fetch(url, { ...options, headers });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err = new Error(data.error || `Request failed (${res.status})`);
    err.status = res.status; err.data = data;
    throw err;
  }
  return data;
}
const rangeQuery = () => {
  const p = new URLSearchParams();
  if (state.from) p.set('from', state.from);
  if (state.to) p.set('to', state.to);
  const q = p.toString(); return q ? `?${q}` : '';
};
function syncExportLinks() {
  const q = rangeQuery();
  els['export-orders'].href = `/api/export/orders.csv${q}`;
  els['export-products'].href = `/api/export/top-products.csv${q}`;
  els['export-daily'].href = `/api/export/daily.csv${q}`;
}

/* ---------- charts (inline SVG, no external dependency) ---------- */
function renderDailyChart(daily, anomalies) {
  const box = els['trend-chart'];
  if (!daily.length) { box.innerHTML = '<p class="chart-empty">No data yet — load the sample or upload a CSV.</p>'; return; }
  const W = 720, H = 240, pad = { l: 52, r: 12, t: 14, b: 30 };
  const max = Math.max(...daily.map((d) => d.revenue)) * 1.12 || 1;
  const x = (i) => pad.l + (i / Math.max(1, daily.length - 1)) * (W - pad.l - pad.r);
  const y = (v) => H - pad.b - (v / max) * (H - pad.t - pad.b);
  const pts = daily.map((d, i) => `${x(i).toFixed(1)},${y(d.revenue).toFixed(1)}`).join(' ');
  const anomalyDates = new Set((anomalies || []).map((a) => a.date));
  const dots = daily.map((d, i) => anomalyDates.has(d.date)
    ? `<circle cx="${x(i)}" cy="${y(d.revenue)}" r="4.5" fill="#b3261e"><title>${esc(d.date)}: ${inr(d.revenue)} (unusual)</title></circle>` : '').join('');
  const grid = [0, 0.5, 1].map((f) => {
    const v = max * f / 1.12;
    return `<line x1="${pad.l}" x2="${W - pad.r}" y1="${y(v)}" y2="${y(v)}" stroke="#eef1f6"/>
            <text x="${pad.l - 7}" y="${y(v) + 4}" text-anchor="end" font-size="11" fill="#5b6b82">${inr(v)}</text>`;
  }).join('');
  const label = (i) => `<text x="${x(i)}" y="${H - 8}" text-anchor="middle" font-size="11" fill="#5b6b82">${esc(daily[i].date.slice(5))}</text>`;
  box.innerHTML = `<svg viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" aria-hidden="true">${grid}
    <polygon points="${pad.l},${H - pad.b} ${pts} ${W - pad.r},${H - pad.b}" fill="rgba(36,86,200,.12)"/>
    <polyline points="${pts}" fill="none" stroke="#2456c8" stroke-width="2.4" stroke-linejoin="round"/>
    ${dots}${label(0)}${daily.length > 2 ? label(Math.floor(daily.length / 2)) : ''}${label(daily.length - 1)}</svg>`;
}
function renderCategories(categories) {
  const box = els['category-chart'];
  if (!categories.length) { box.innerHTML = '<p class="bar-empty">No category data yet.</p>'; return; }
  const max = Math.max(...categories.map((c) => c.revenue)) || 1;
  box.innerHTML = categories.map((c) => `
    <div class="bar-row"><span>${esc(c.category)}</span>
      <span class="bar-track"><span class="bar-fill" style="display:block;width:${Math.max(2, (c.revenue / max) * 100)}%"></span></span>
      <span class="bar-val">${inr(c.revenue)}</span></div>`).join('');
}

/* ---------- dashboard ---------- */
function renderSummary(s) {
  els['kpi-revenue'].textContent = inr2(s.total_revenue);
  els['kpi-orders'].textContent = count(s.total_orders);
  els['kpi-units'].textContent = count(s.total_units);
  els['kpi-aov'].textContent = inr2(s.avg_order_value);
  els['empty-notice'].hidden = s.total_orders !== 0;
}
function renderInsights(data) {
  els['insights-grid'].innerHTML = (data.insights || []).map((i) => `
    <article class="insight ${esc(i.type)}"><h3>${esc(i.title)}</h3><p>${esc(i.detail)}</p></article>`).join('')
    || '<p class="muted">No insights yet.</p>';
}
function renderTopProducts(products) {
  els['top-products-body'].innerHTML = products.length ? products.map((p) => `<tr>
    <td>${esc(p.product_name)}<br><span class="muted">${esc(p.product_sku)}</span></td>
    <td>${esc(p.category)}</td><td class="num">${count(p.units_sold)}</td>
    <td class="num">${inr2(p.revenue)}</td></tr>`).join('')
    : '<tr><td colspan="4" class="muted">No data</td></tr>';
}
function renderImports(imports) {
  els['imports-body'].innerHTML = imports.length ? imports.map((b) => `<tr>
    <td>${esc(b.file_name)}<br><span class="muted">${new Date(b.created_at).toLocaleString('en-IN')}</span></td>
    <td class="num">${count(b.inserted_rows)}</td><td class="num">${count(b.rejected_rows)}</td>
    <td class="num">${b.rejected_rows > 0 ? `<button type="button" class="btn-link" data-errors-for="${b.id}">View errors</button>` : ''}</td></tr>`).join('')
    : '<tr><td colspan="4" class="muted">No imports yet</td></tr>';
  els['imports-body'].querySelectorAll('[data-errors-for]').forEach((btn) =>
    btn.addEventListener('click', () => showImportErrors(btn.dataset.errorsFor)));
}
async function showImportErrors(batchId) {
  els['import-errors'].innerHTML = '<p class="muted">Loading errors…</p>';
  try {
    const data = await fetchJson(`/api/imports/${batchId}/errors`);
    els['import-errors'].innerHTML = data.errors.length
      ? `<h3>Rejected rows in import #${esc(data.batch_id)}</h3><ul>${data.errors.map((e) =>
          `<li>Row ${esc(e.row_number)}: ${esc(e.error_message)}</li>`).join('')}</ul>` : '';
  } catch (err) { els['import-errors'].innerHTML = `<p class="muted">${esc(err.message)}</p>`; }
}
function renderOrders(result) {
  state.ordersPage = result.page; state.ordersTotalPages = result.total_pages;
  els['orders-page-info'].textContent = result.total === 0 ? '' : `Page ${result.page} of ${result.total_pages}`;
  els['orders-prev'].disabled = result.page <= 1;
  els['orders-next'].disabled = result.page >= result.total_pages;
  els['orders-body'].innerHTML = result.data.length ? result.data.map((o) => `<tr>
    <td>${esc(o.external_order_id)}</td><td>${esc(String(o.order_date).slice(0, 10))}</td>
    <td>${esc(o.customer_name)}${o.city ? `<br><span class="muted">${esc(o.city)}</span>` : ''}</td>
    <td>${esc(o.product_name)}</td><td class="num">${count(o.quantity)}</td>
    <td class="num">${inr2(o.revenue)}</td></tr>`).join('')
    : '<tr><td colspan="6" class="muted">No data</td></tr>';
}
async function loadOrders() {
  const p = new URLSearchParams({ page: state.ordersPage, limit: 10 });
  if (state.from) p.set('from', state.from);
  if (state.to) p.set('to', state.to);
  renderOrders(await fetchJson(`/api/orders?${p}`));
}
async function loadDashboard() {
  els['error-notice'].hidden = true;
  syncExportLinks();
  try {
    const q = rangeQuery();
    const [summary, daily, categories, topProducts, insights] = await Promise.all([
      fetchJson(`/api/summary${q}`), fetchJson(`/api/daily${q}`),
      fetchJson(`/api/category-revenue${q}`), fetchJson(`/api/top-products${q}`),
      fetchJson(`/api/insights${q}`),
    ]);
    renderSummary(summary);
    renderDailyChart(daily, insights.anomalies);
    renderCategories(categories);
    renderInsights(insights);
    renderTopProducts(topProducts);
    await loadImports();
    await loadOrders();
  } catch (err) {
    els['error-notice'].textContent = `Could not load reports: ${err.message}. Check that the server and database are running.`;
    els['error-notice'].hidden = false;
  }
}

// Import history is private to the signed-in user; signed out it shows
// a sign-in row instead of failing the (public) dashboard.
async function loadImports() {
  if (!token()) {
    els['imports-body'].innerHTML =
      '<tr><td colspan="4" class="muted">Sign in to see your import history.</td></tr>';
    return;
  }
  try { renderImports(await fetchJson('/api/imports')); }
  catch (err) {
    if (err.status === 401) { handleSessionExpired(); return; }
    els['imports-body'].innerHTML =
      `<tr><td colspan="4" class="muted">${esc(err.message)}</td></tr>`;
  }
}

/* ---------- sample ---------- */
els['sample-button'].addEventListener('click', async () => {
  els['sample-button'].disabled = true;
  els['sample-button'].textContent = 'Loading sample…';
  try {
    const data = await fetchJson('/api/sample/load', { method: 'POST' });
    els['sample-status'].textContent = data.message;
    toast(data.message);
    state.ordersPage = 1;
    await loadDashboard();
  } catch (err) {
    els['sample-status'].textContent = err.message;
  } finally {
    els['sample-button'].disabled = false;
    els['sample-button'].textContent = 'Load sample data';
  }
});
fetchJson('/api/sample/status').then((s) => {
  if (s.loaded) els['sample-status'].textContent = `Sample data loaded (${count(s.sampleOrders)} orders).`;
}).catch(() => {});

/* ---------- ask ---------- */
fetchJson('/api/ask/status').then((s) => {
  els['ask-mode'].textContent = s.aiConfigured ? 'AI answers on' : 'Built-in answers (AI not configured)';
  els['ask-mode'].title = s.note;
}).catch(() => { els['ask-mode'].textContent = ''; });
async function ask(question) {
  if (!question) return;
  els['ask-button'].disabled = true;
  els['ask-answer'].hidden = false;
  els['ask-answer'].textContent = 'Soch raha hu…';
  try {
    const data = await fetchJson('/api/ask', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ question }),
    });
    els['ask-answer'].innerHTML = `${esc(data.answer)}<span class="src">${data.source === 'ai'
      ? 'Answered by AI from your aggregate data.'
      : 'Answered by built-in rules from your data (set GEMINI_API_KEY for free-form AI answers).'}</span>`;
  } catch (err) {
    els['ask-answer'].textContent = err.message;
  } finally { els['ask-button'].disabled = false; }
}
els['ask-form'].addEventListener('submit', (e) => { e.preventDefault(); ask(els['ask-input'].value.trim()); });
document.querySelectorAll('.chip').forEach((chip) => chip.addEventListener('click', () => {
  els['ask-input'].value = chip.dataset.q; ask(chip.dataset.q);
}));

/* ---------- auth ---------- */
function renderAuth(user) {
  els['auth-status'].textContent = user ? `Hi, ${user.name}` : '';
  els['auth-toggle'].textContent = user ? 'Sign out' : 'Sign in';
  const signedIn = Boolean(user) || Boolean(token());
  els['upload-signin-prompt'].hidden = signedIn;
  els['dataset-signin-prompt'].hidden = signedIn;
}
function openAuthPanel() {
  els['auth-panel'].hidden = false;
  window.scrollTo({ top: 0, behavior: 'smooth' });
}
document.querySelectorAll('.open-auth-panel').forEach((btn) =>
  btn.addEventListener('click', openAuthPanel));
function promptSignIn(message) {
  renderAuth(null);
  openAuthPanel();
  els['auth-result'].className = 'upload-result error';
  els['auth-result'].textContent = message ||
    'Sign in to upload your own file — the sample data works without an account.';
}
function handleSessionExpired() {
  localStorage.removeItem('sa_token');
  promptSignIn('Your session expired. Sign in again to upload your own file.');
  loadImports();
}
// Returning from Google: the session token arrives in the URL fragment
// (never sent to a server); store it and clean the address bar.
(function handleGoogleReturn() {
  const hash = new URLSearchParams(location.hash.replace(/^#/, ''));
  const googleToken = hash.get('auth_token');
  if (googleToken) {
    localStorage.setItem('sa_token', googleToken);
    history.replaceState(null, '', location.pathname + location.search);
    toast('Signed in with Google. Your imports and datasets are private to you.');
  }
  const authError = new URLSearchParams(location.search).get('auth_error');
  if (authError) {
    history.replaceState(null, '', location.pathname);
    const messages = {
      google_not_configured: 'Google sign-in is not set up on this server yet — use email and password below.',
      google_cancelled: 'Google sign-in was cancelled.',
      google_email_unverified: 'Your Google email is not verified, so it cannot be used here. Verify it with Google, or sign in with email and password.',
      google_link_conflict: 'This email is already linked to a different Google account. Sign in with email and password.',
      google_state_mismatch: 'Google sign-in expired or was interrupted. Please try again.',
    };
    promptSignIn(messages[authError] || 'Google sign-in failed. Please try again, or use email and password.');
  }
})();
fetchJson('/api/auth/status').then((s) => {
  renderAuth(s.user);
  // The Google button only appears when the server has Google configured.
  document.querySelectorAll('.google-signin').forEach((el) => { el.hidden = !s.googleEnabled; });
  if (!s.user && token()) handleSessionExpired();
}).catch(() => renderAuth(null));
els['auth-toggle'].addEventListener('click', () => {
  if (token()) {
    localStorage.removeItem('sa_token'); renderAuth(null); toast('Signed out.');
    loadImports(); loadDatasets(); return;
  }
  els['auth-panel'].hidden = !els['auth-panel'].hidden;
});
async function authRequest(path) {
  els['auth-result'].className = 'upload-result'; els['auth-result'].textContent = '';
  try {
    const data = await fetchJson(path, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: els['auth-name'].value.trim(),
        email: els['auth-email'].value.trim(),
        password: els['auth-password'].value,
      }),
    });
    localStorage.setItem('sa_token', data.token);
    renderAuth(data.user);
    els['auth-panel'].hidden = true;
    toast(`Welcome, ${data.user.name}. Your imports and datasets are private to you.`);
    loadImports(); loadDatasets();
  } catch (err) {
    els['auth-result'].classList.add('error'); els['auth-result'].textContent = err.message;
  }
}
els['auth-form'].addEventListener('submit', (e) => { e.preventDefault(); authRequest('/api/auth/login'); });
els['auth-register'].addEventListener('click', () => authRequest('/api/auth/register'));

/* ---------- upload ---------- */
function setSelectedFile(file) {
  els['dropzone-title'].textContent = file ? file.name : 'Choose a CSV file or drop it here';
  els['upload-button'].disabled = !file;
}
els['file-input'].addEventListener('change', () => setSelectedFile(els['file-input'].files[0]));
['dragenter', 'dragover'].forEach((n) => els.dropzone.addEventListener(n, (e) => {
  e.preventDefault(); els.dropzone.classList.add('drag-over');
}));
['dragleave', 'drop'].forEach((n) => els.dropzone.addEventListener(n, (e) => {
  e.preventDefault(); els.dropzone.classList.remove('drag-over');
}));
els.dropzone.addEventListener('drop', (e) => {
  if (e.dataTransfer.files[0]) { els['file-input'].files = e.dataTransfer.files; setSelectedFile(e.dataTransfer.files[0]); }
});
const FIELD_LABELS = {
  order_id: 'Order / bill number', order_date: 'Order date',
  customer_id: 'Customer ID / code', product_sku: 'Product SKU / item code',
  quantity: 'Quantity', unit_price: 'Unit price',
  customer_name: 'Customer name', city: 'City', state: 'State',
  product_name: 'Product name', category: 'Category',
  discount_percent: 'Discount %', status: 'Status',
};

async function submitUpload(mapping) {
  const file = els['file-input'].files[0]; if (!file) return;
  if (!token()) { promptSignIn(); return; }
  els['upload-button'].disabled = true; els['upload-button'].textContent = 'Uploading…';
  els['upload-result'].className = 'upload-result'; els['upload-result'].textContent = '';
  try {
    const formData = new FormData(); formData.append('file', file);
    if (mapping) formData.append('mapping', JSON.stringify(mapping));
    const data = await fetchJson('/api/upload', { method: 'POST', body: formData });
    els['column-mapping'].hidden = true; els['column-mapping'].innerHTML = '';
    els['upload-result'].classList.add('success');
    els['upload-result'].textContent = `Imported ${data.inserted_rows} of ${data.total_rows} rows`
      + (data.rejected_rows > 0 ? `; ${data.rejected_rows} rejected — see Recent imports for reasons.` : '.');
    els['file-input'].value = ''; setSelectedFile(null);
    state.ordersPage = 1; await loadDashboard();
  } catch (err) {
    if (err.status === 401) {
      handleSessionExpired();
      els['upload-result'].classList.add('error');
      els['upload-result'].textContent = 'Please sign in to upload your own file.';
    } else if (err.data && err.data.code === 'column_mapping_required') {
      renderColumnMapping(err.data);
      els['upload-result'].classList.add('error');
      els['upload-result'].textContent = err.message;
    } else {
      els['upload-result'].classList.add('error'); els['upload-result'].textContent = err.message;
    }
  } finally {
    els['upload-button'].textContent = 'Upload';
    els['upload-button'].disabled = !els['file-input'].files[0];
  }
}

// Shown when the server could not match every required field to a column:
// one dropdown per field, pre-filled with what was detected, so the user
// only has to fill the gaps and import again with the same file.
function renderColumnMapping(data) {
  const box = els['column-mapping'];
  const fields = [...data.required_fields, ...data.optional_fields];
  const row = (field) => {
    const required = data.required_fields.includes(field);
    const selected = data.suggested_mapping[field] || '';
    const options = [`<option value="">${required ? 'Choose a column…' : 'Not in file'}</option>`]
      .concat(data.headers.map((h) =>
        `<option value="${esc(h)}"${h === selected ? ' selected' : ''}>${esc(h)}</option>`))
      .join('');
    return `<label class="mapping-field${required && !selected ? ' mapping-missing' : ''}">
      <span>${esc(FIELD_LABELS[field] || field)}${required ? ' *' : ''}</span>
      <select data-mapping-field="${esc(field)}">${options}</select></label>`;
  };
  box.innerHTML = `<h3>Match your columns</h3>
    <p class="muted">These are the columns found in your file. Columns already matched are
      pre-selected; choose a column for each field marked *, then import.</p>
    <div class="mapping-grid">${fields.map(row).join('')}</div>
    <p class="upload-result error" id="mapping-error" role="status"></p>
    <button type="button" class="btn btn-primary" id="mapping-submit">Import with this mapping</button>`;
  box.hidden = false;
  box.querySelector('#mapping-submit').addEventListener('click', () => {
    const mapping = {};
    const used = new Map();
    let problem = '';
    box.querySelectorAll('[data-mapping-field]').forEach((select) => {
      const field = select.dataset.mappingField;
      if (!select.value) {
        if (data.required_fields.includes(field)) {
          problem = problem || `Choose a column for ${FIELD_LABELS[field] || field}.`;
        }
        return;
      }
      if (used.has(select.value)) {
        problem = problem || `Column "${select.value}" is chosen for two fields.`;
        return;
      }
      used.set(select.value, field);
      mapping[field] = select.value;
    });
    if (problem) { box.querySelector('#mapping-error').textContent = problem; return; }
    submitUpload(mapping);
  });
  box.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
}

els['upload-form'].addEventListener('submit', (e) => {
  e.preventDefault();
  els['column-mapping'].hidden = true; els['column-mapping'].innerHTML = '';
  submitUpload(null);
});

/* ---------- range + pagination ---------- */
els['range-form'].addEventListener('submit', (e) => {
  e.preventDefault();
  state.from = els['from-date'].value; state.to = els['to-date'].value;
  state.ordersPage = 1; loadDashboard();
});
els['range-reset'].addEventListener('click', () => {
  els['from-date'].value = ''; els['to-date'].value = '';
  state.from = ''; state.to = ''; state.ordersPage = 1; loadDashboard();
});
els['orders-prev'].addEventListener('click', () => {
  if (state.ordersPage > 1) { state.ordersPage--; loadOrders().catch(() => {}); }
});
els['orders-next'].addEventListener('click', () => {
  if (state.ordersPage < state.ordersTotalPages) { state.ordersPage++; loadOrders().catch(() => {}); }
});

/* ---------- discrepancy ---------- */
const fmtMeasure = (v) => (v === null || v === undefined ? '—'
  : Number(v).toLocaleString('en-IN', { maximumFractionDigits: 2 }));
const keyLabel = (key) => Object.values(key).join(' · ');
function breakdownHtml(breakdown) {
  if (!breakdown) return '';
  const rows = breakdown.rows.map((row) => {
    const measures = Object.entries(row.measures)
      .map(([role, v]) => `${role.replace(/^custom:/, '')} ${fmtMeasure(v)}`).join(', ');
    return `${esc(keyLabel(row.key))}: ${esc(measures)}`;
  }).join('<br>');
  return `<span class="breakdown">${breakdown.source === 'reportB' ? 'Report B' : 'Report A'} breakdown:<br>${rows}</span>`;
}
function mappingLine(label, m) {
  if (!m) return '';
  const cols = (m.detectedColumns || []).map((c) => `${c.header} → ${c.role.replace(/^custom:/, '')}`).join(', ');
  return cols ? `<p><strong>${label}</strong> columns ${m.source === 'ai' ? 'auto-detected by AI' : 'auto-detected'}: ${esc(cols)}</p>` : '';
}
function renderDiscrepancy(data) {
  state.lastDiscrepancy = data;
  const { summary, mapping, discrepancies } = data;
  const only = (label, cols) => (cols && cols.length
    ? `<p><strong>${label}</strong> only: ${esc(cols.map((c) => c.header).join(', '))}</p>` : '');
  els['discrepancy-mapping'].innerHTML = mappingLine('Report A', mapping.reportA)
    + mappingLine('Report B', mapping.reportB)
    + only('In Report A', summary.onlyInA || mapping.onlyInA)
    + only('In Report B', summary.onlyInB || mapping.onlyInB);
  els['discrepancy-summary'].innerHTML = [['Matched', summary.matchedKeys], ['Mismatched', summary.mismatchedKeys],
    ['Missing in A', summary.missingInA], ['Missing in B', summary.missingInB]]
    .map(([label, v]) => `<div class="discrepancy-stat"><span class="kpi-label">${label}</span><span class="kpi-value">${count(v)}</span></div>`).join('');
  const totalDiff = Object.entries(summary.totalAbsDifference)
    .map(([role, v]) => `${role.replace(/^custom:/, '')} ${fmtMeasure(v)}`).join(', ');
  els['discrepancy-note'].textContent = [mapping.granularityNote,
    `Compared on ${mapping.commonKeys.join(' + ')}; measures: ${mapping.commonMeasures.map((r) => r.replace(/^custom:/, '')).join(', ')}.`,
    totalDiff ? `Total absolute difference: ${totalDiff}.` : '',
    data.truncated ? 'Showing the first 1000 discrepancy rows.' : ''].filter(Boolean).join(' ');
  els['discrepancy-body'].innerHTML = discrepancies.length ? discrepancies.map((row) => `<tr>
    <td>${esc(keyLabel(row.key))}</td><td>${esc(row.measureLabel)}</td>
    <td class="num">${esc(typeof row.valueA === 'number' ? fmtMeasure(row.valueA) : row.valueA ?? '—')}</td>
    <td class="num">${esc(typeof row.valueB === 'number' ? fmtMeasure(row.valueB) : row.valueB ?? '—')}</td>
    <td class="num">${fmtMeasure(row.difference)}${row.percentDifference != null
      ? `<br><span class="muted">${fmtMeasure(row.percentDifference)}%</span>` : ''}</td>
    <td>${esc(row.reason)}${breakdownHtml(row.breakdown)}</td></tr>`).join('')
    : '<tr><td colspan="6" class="muted">No discrepancies — both reports agree.</td></tr>';
  els['discrepancy-output'].hidden = false;
  els['discrepancy-export'].hidden = discrepancies.length === 0;
}
els['discrepancy-export'].addEventListener('click', () => {
  const rows = state.lastDiscrepancy?.discrepancies || [];
  const cell = (v) => `"${String(v ?? '').replaceAll('"', '""')}"`;
  const csv = ['key,measure,report_a,report_b,difference,percent_difference,likely_reason',
    ...rows.map((r) => [keyLabel(r.key), r.measureLabel, r.valueA, r.valueB, r.difference,
      r.percentDifference, r.reason].map(cell).join(','))].join('\r\n');
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([csv], { type: 'text/csv' }));
  a.download = 'discrepancies.csv'; a.click(); URL.revokeObjectURL(a.href);
});
function updateDiscrepancyButton() {
  els['discrepancy-button'].disabled = !els['report-a-input'].files[0] || !els['report-b-input'].files[0];
}
els['report-a-input'].addEventListener('change', updateDiscrepancyButton);
els['report-b-input'].addEventListener('change', updateDiscrepancyButton);
els['discrepancy-form'].addEventListener('submit', async (e) => {
  e.preventDefault();
  const fileA = els['report-a-input'].files[0]; const fileB = els['report-b-input'].files[0];
  if (!fileA || !fileB) return;
  els['discrepancy-button'].disabled = true; els['discrepancy-button'].textContent = 'Checking…';
  els['discrepancy-result'].className = 'upload-result'; els['discrepancy-result'].textContent = '';
  els['discrepancy-output'].hidden = true;
  try {
    const formData = new FormData();
    formData.append('reportA', fileA); formData.append('reportB', fileB);
    const data = await fetchJson('/api/discrepancy/check', { method: 'POST', body: formData });
    renderDiscrepancy(data);
    els['discrepancy-result'].classList.add('success');
    els['discrepancy-result'].textContent = data.summary.discrepancyRows === 0
      ? 'Both reports agree — no discrepancies found.'
      : `Found ${data.summary.discrepancyRows} discrepancy row(s).`;
  } catch (err) {
    els['discrepancy-result'].classList.add('error');
    els['discrepancy-result'].textContent = err.message;
  } finally {
    els['discrepancy-button'].textContent = 'Check discrepancy';
    updateDiscrepancyButton();
  }
});

/* ---------- datasets ---------- */
function renderDatasetPreview(dataset) {
  const columns = dataset.columns || [];
  els['dataset-meta'].innerHTML = `${esc(dataset.name)} — ${count(dataset.row_count)} row(s), `
    + `${columns.length} column(s): ${esc(columns.map((c) => `${c.name} (${c.type})`).join(', '))}`
    + (dataset.preview.length < dataset.row_count ? `. Showing first ${dataset.preview.length} rows.` : '.')
    + ` <button type="button" class="btn-link" data-export-id="${dataset.id}">Download full CSV</button>`;
  els['dataset-head'].innerHTML = `<tr>${columns.map((c) => `<th>${esc(c.name)}</th>`).join('')}</tr>`;
  els['dataset-body'].innerHTML = dataset.preview.length ? dataset.preview.map((row) =>
    `<tr>${columns.map((c) => `<td>${esc(row[c.name] ?? '')}</td>`).join('')}</tr>`).join('')
    : `<tr><td colspan="${columns.length}" class="muted">No rows</td></tr>`;
  els['dataset-output'].hidden = false;
}
async function loadDatasets() {
  try {
    const datasets = await fetchJson('/api/datasets');
    els['dataset-list'].innerHTML = datasets.length
      ? `<h3 class="dataset-list-heading">Recent datasets</h3><ul class="dataset-list">${datasets.map((d) => `<li>
          <button type="button" class="btn-link" data-dataset-id="${d.id}">${esc(d.name)}</button>
          <span class="muted">${count(d.row_count)} rows · ${(d.columns || []).length} columns · ${new Date(d.created_at).toLocaleString('en-IN')}</span>
          <button type="button" class="btn-link" data-export-id="${d.id}">CSV</button></li>`).join('')}</ul>`
      : '<p class="muted">No datasets saved yet.</p>';
    els['dataset-list'].querySelectorAll('[data-dataset-id]').forEach((btn) =>
      btn.addEventListener('click', async () => {
        try { renderDatasetPreview(await fetchJson(`/api/datasets/${btn.dataset.datasetId}`)); }
        catch (err) {
          els['dataset-result'].className = 'upload-result error';
          els['dataset-result'].textContent = err.message;
        }
      }));
  } catch {
    els['dataset-list'].innerHTML = '<p class="muted">Saved datasets could not be loaded (database unavailable).</p>';
  }
}
els['dataset-input'].addEventListener('change', () => {
  els['dataset-button'].disabled = !els['dataset-input'].files[0];
});
els['dataset-form'].addEventListener('submit', async (e) => {
  e.preventDefault();
  const file = els['dataset-input'].files[0]; if (!file) return;
  if (!token()) { promptSignIn('Sign in to save a dataset — saved datasets are private to your account.'); return; }
  els['dataset-button'].disabled = true; els['dataset-button'].textContent = 'Saving…';
  els['dataset-result'].className = 'upload-result'; els['dataset-result'].textContent = '';
  try {
    const formData = new FormData(); formData.append('file', file);
    const data = await fetchJson('/api/datasets/upload', { method: 'POST', body: formData });
    renderDatasetPreview(data);
    els['dataset-result'].classList.add('success');
    els['dataset-result'].textContent = `Saved ${data.name}: ${count(data.row_count)} rows, ${data.columns.length} columns — all columns kept.`;
    els['dataset-input'].value = '';
    await loadDatasets();
  } catch (err) {
    if (err.status === 401) handleSessionExpired();
    els['dataset-result'].classList.add('error'); els['dataset-result'].textContent = err.message;
  } finally {
    els['dataset-button'].textContent = 'Save dataset';
    els['dataset-button'].disabled = !els['dataset-input'].files[0];
  }
});

document.addEventListener('click', async (e) => {
  const btn = e.target.closest('[data-export-id]');
  if (!btn) return;
  try {
    const res = await fetch(`/api/datasets/${btn.dataset.exportId}/export.csv`,
      { headers: token() ? { Authorization: `Bearer ${token()}` } : {} });
    if (!res.ok) throw new Error(`Export failed (${res.status})`);
    const a = document.createElement('a');
    a.href = URL.createObjectURL(await res.blob());
    a.download = `dataset-${btn.dataset.exportId}.csv`; a.click();
    URL.revokeObjectURL(a.href);
  } catch (err) { toast(err.message); }
});

loadDashboard();
loadDatasets();
