'use strict';

const state = {
  from: '',
  to: '',
  ordersPage: 1,
  ordersTotalPages: 1,
  charts: [],
};

const els = {
  rangeForm: document.getElementById('range-form'),
  fromDate: document.getElementById('from-date'),
  toDate: document.getElementById('to-date'),
  rangeReset: document.getElementById('range-reset'),
  uploadForm: document.getElementById('upload-form'),
  fileInput: document.getElementById('file-input'),
  dropzone: document.getElementById('dropzone'),
  dropzoneTitle: document.getElementById('dropzone-title'),
  uploadButton: document.getElementById('upload-button'),
  uploadResult: document.getElementById('upload-result'),
  emptyNotice: document.getElementById('empty-notice'),
  errorNotice: document.getElementById('error-notice'),
  kpiRevenue: document.getElementById('kpi-revenue'),
  kpiOrders: document.getElementById('kpi-orders'),
  kpiUnits: document.getElementById('kpi-units'),
  kpiAov: document.getElementById('kpi-aov'),
  topProductsBody: document.getElementById('top-products-body'),
  importsBody: document.getElementById('imports-body'),
  importErrors: document.getElementById('import-errors'),
  ordersBody: document.getElementById('orders-body'),
  ordersPrev: document.getElementById('orders-prev'),
  ordersNext: document.getElementById('orders-next'),
  ordersPageInfo: document.getElementById('orders-page-info'),
  discrepancyForm: document.getElementById('discrepancy-form'),
  reportAInput: document.getElementById('report-a-input'),
  reportBInput: document.getElementById('report-b-input'),
  discrepancyButton: document.getElementById('discrepancy-button'),
  discrepancyResult: document.getElementById('discrepancy-result'),
  discrepancyOutput: document.getElementById('discrepancy-output'),
  discrepancyMapping: document.getElementById('discrepancy-mapping'),
  discrepancySummary: document.getElementById('discrepancy-summary'),
  discrepancyNote: document.getElementById('discrepancy-note'),
  discrepancyBody: document.getElementById('discrepancy-body'),
  datasetForm: document.getElementById('dataset-form'),
  datasetInput: document.getElementById('dataset-input'),
  datasetButton: document.getElementById('dataset-button'),
  datasetResult: document.getElementById('dataset-result'),
  datasetOutput: document.getElementById('dataset-output'),
  datasetMeta: document.getElementById('dataset-meta'),
  datasetHead: document.getElementById('dataset-head'),
  datasetBody: document.getElementById('dataset-body'),
  datasetList: document.getElementById('dataset-list'),
};

const CHART_COLORS = ['#2456c8', '#5b8def', '#93b4f5', '#334155', '#64748b', '#a8b6c8'];

function formatCurrency(value) {
  return '₹' + Number(value).toLocaleString('en-IN', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
}

function formatCount(value) {
  return Number(value).toLocaleString('en-IN');
}

function escapeHtml(value) {
  return String(value ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');
}

function rangeQuery() {
  const params = new URLSearchParams();
  if (state.from) params.set('from', state.from);
  if (state.to) params.set('to', state.to);
  const query = params.toString();
  return query ? `?${query}` : '';
}

async function fetchJson(url) {
  const response = await fetch(url);
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw new Error(data.error || `Request failed (${response.status})`);
  }
  return data;
}

function renderSummary(summary) {
  els.kpiRevenue.textContent = formatCurrency(summary.total_revenue);
  els.kpiOrders.textContent = formatCount(summary.total_orders);
  els.kpiUnits.textContent = formatCount(summary.total_units);
  els.kpiAov.textContent = formatCurrency(summary.avg_order_value);
  els.emptyNotice.hidden = summary.total_orders !== 0;
}

function renderCharts(trend, categories) {
  state.charts.forEach((chart) => chart.destroy());
  state.charts = [];

  const monthLabel = (isoDate) =>
    new Date(`${isoDate}T00:00:00`).toLocaleDateString('en-IN', {
      month: 'short',
      year: 'numeric',
    });

  state.charts.push(
    new Chart(document.getElementById('trend-chart'), {
      type: 'bar',
      data: {
        labels: trend.map((row) => monthLabel(row.month)),
        datasets: [
          {
            label: 'Revenue',
            data: trend.map((row) => row.revenue),
            backgroundColor: CHART_COLORS[0],
            borderRadius: 4,
            maxBarThickness: 42,
          },
        ],
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        plugins: {
          legend: { display: false },
          tooltip: {
            callbacks: { label: (item) => formatCurrency(item.parsed.y) },
          },
        },
        scales: {
          y: {
            beginAtZero: true,
            ticks: {
              callback: (value) => '₹' + Number(value).toLocaleString('en-IN'),
            },
            grid: { color: '#eef1f5' },
          },
          x: { grid: { display: false } },
        },
      },
    })
  );

  state.charts.push(
    new Chart(document.getElementById('category-chart'), {
      type: 'doughnut',
      data: {
        labels: categories.map((row) => row.category),
        datasets: [
          {
            data: categories.map((row) => row.revenue),
            backgroundColor: CHART_COLORS,
            borderWidth: 2,
            borderColor: '#ffffff',
          },
        ],
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        plugins: {
          legend: { position: 'bottom', labels: { boxWidth: 12, padding: 14 } },
          tooltip: {
            callbacks: { label: (item) => ` ${formatCurrency(item.parsed)}` },
          },
        },
      },
    })
  );
}

function renderTopProducts(products) {
  if (products.length === 0) {
    els.topProductsBody.innerHTML = '<tr><td colspan="4" class="muted">No data</td></tr>';
    return;
  }
  els.topProductsBody.innerHTML = products
    .map(
      (product) => `<tr>
        <td>${escapeHtml(product.product_name)}<br><span class="muted">${escapeHtml(product.product_sku)}</span></td>
        <td>${escapeHtml(product.category)}</td>
        <td class="num">${formatCount(product.units_sold)}</td>
        <td class="num">${formatCurrency(product.revenue)}</td>
      </tr>`
    )
    .join('');
}

function renderImports(imports) {
  if (imports.length === 0) {
    els.importsBody.innerHTML = '<tr><td colspan="4" class="muted">No imports yet</td></tr>';
    return;
  }
  els.importsBody.innerHTML = imports
    .map(
      (batch) => `<tr>
        <td>${escapeHtml(batch.file_name)}<br>
          <span class="muted">${new Date(batch.created_at).toLocaleString('en-IN')}</span></td>
        <td class="num">${formatCount(batch.inserted_rows)}</td>
        <td class="num">${formatCount(batch.rejected_rows)}</td>
        <td class="num">${
          batch.rejected_rows > 0
            ? `<button type="button" class="btn-link" data-errors-for="${batch.id}">View errors</button>`
            : ''
        }</td>
      </tr>`
    )
    .join('');

  els.importsBody.querySelectorAll('[data-errors-for]').forEach((button) => {
    button.addEventListener('click', () => showImportErrors(button.dataset.errorsFor));
  });
}

async function showImportErrors(batchId) {
  els.importErrors.innerHTML = '<p class="muted">Loading errors…</p>';
  try {
    const data = await fetchJson(`/api/imports/${batchId}/errors`);
    if (data.errors.length === 0) {
      els.importErrors.innerHTML = '';
      return;
    }
    els.importErrors.innerHTML =
      `<h3>Rejected rows in import #${escapeHtml(data.batch_id)}</h3><ul>` +
      data.errors
        .map(
          (error) =>
            `<li>Row ${escapeHtml(error.row_number)}: ${escapeHtml(error.error_message)}</li>`
        )
        .join('') +
      '</ul>';
  } catch (err) {
    els.importErrors.innerHTML = `<p class="muted">${escapeHtml(err.message)}</p>`;
  }
}

function renderOrders(result) {
  state.ordersPage = result.page;
  state.ordersTotalPages = result.total_pages;
  els.ordersPageInfo.textContent =
    result.total === 0 ? '' : `Page ${result.page} of ${result.total_pages}`;
  els.ordersPrev.disabled = result.page <= 1;
  els.ordersNext.disabled = result.page >= result.total_pages;

  if (result.data.length === 0) {
    els.ordersBody.innerHTML = '<tr><td colspan="8" class="muted">No data</td></tr>';
    return;
  }
  els.ordersBody.innerHTML = result.data
    .map(
      (order) => `<tr>
        <td>${escapeHtml(order.external_order_id)}</td>
        <td>${escapeHtml(String(order.order_date).slice(0, 10))}</td>
        <td>${escapeHtml(order.customer_name)}${
          order.city ? `<br><span class="muted">${escapeHtml(order.city)}</span>` : ''
        }</td>
        <td>${escapeHtml(order.product_name)}</td>
        <td class="num">${formatCount(order.quantity)}</td>
        <td class="num">${formatCurrency(order.unit_price)}</td>
        <td class="num">${Number(order.discount_percent)}%</td>
        <td class="num">${formatCurrency(order.revenue)}</td>
      </tr>`
    )
    .join('');
}

async function loadOrders() {
  const params = new URLSearchParams({ page: state.ordersPage, limit: 10 });
  if (state.from) params.set('from', state.from);
  if (state.to) params.set('to', state.to);
  renderOrders(await fetchJson(`/api/orders?${params}`));
}

async function loadDashboard() {
  els.errorNotice.hidden = true;
  try {
    const query = rangeQuery();
    const [summary, trend, categories, topProducts, imports] = await Promise.all([
      fetchJson(`/api/summary${query}`),
      fetchJson(`/api/trend${query}`),
      fetchJson(`/api/category-revenue${query}`),
      fetchJson(`/api/top-products${query}`),
      fetchJson('/api/imports'),
    ]);
    renderSummary(summary);
    renderCharts(trend, categories);
    renderTopProducts(topProducts);
    renderImports(imports);
    await loadOrders();
  } catch (err) {
    els.errorNotice.textContent =
      `Could not load reports: ${err.message}. Check that the server and database are running.`;
    els.errorNotice.hidden = false;
  }
}

// ---------- Upload ----------

function setSelectedFile(file) {
  if (!file) {
    els.dropzoneTitle.textContent = 'Choose a CSV file or drop it here';
    els.uploadButton.disabled = true;
    return;
  }
  els.dropzoneTitle.textContent = file.name;
  els.uploadButton.disabled = false;
}

els.fileInput.addEventListener('change', () => setSelectedFile(els.fileInput.files[0]));

['dragenter', 'dragover'].forEach((eventName) =>
  els.dropzone.addEventListener(eventName, (event) => {
    event.preventDefault();
    els.dropzone.classList.add('drag-over');
  })
);
['dragleave', 'drop'].forEach((eventName) =>
  els.dropzone.addEventListener(eventName, (event) => {
    event.preventDefault();
    els.dropzone.classList.remove('drag-over');
  })
);
els.dropzone.addEventListener('drop', (event) => {
  const file = event.dataTransfer.files[0];
  if (file) {
    els.fileInput.files = event.dataTransfer.files;
    setSelectedFile(file);
  }
});

els.uploadForm.addEventListener('submit', async (event) => {
  event.preventDefault();
  const file = els.fileInput.files[0];
  if (!file) return;

  els.uploadButton.disabled = true;
  els.uploadButton.textContent = 'Uploading…';
  els.uploadResult.className = 'upload-result';
  els.uploadResult.textContent = '';

  try {
    const formData = new FormData();
    formData.append('file', file);
    const response = await fetch('/api/upload', { method: 'POST', body: formData });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(data.error || `Upload failed (${response.status})`);

    els.uploadResult.classList.add('success');
    els.uploadResult.textContent =
      `Imported ${data.inserted_rows} of ${data.total_rows} rows` +
      (data.rejected_rows > 0
        ? `; ${data.rejected_rows} rejected — see Recent imports for reasons.`
        : '.');
    els.fileInput.value = '';
    setSelectedFile(null);
    state.ordersPage = 1;
    await loadDashboard();
  } catch (err) {
    els.uploadResult.classList.add('error');
    els.uploadResult.textContent = err.message;
  } finally {
    els.uploadButton.textContent = 'Upload';
    els.uploadButton.disabled = !els.fileInput.files[0];
  }
});

// ---------- Date range and pagination ----------

els.rangeForm.addEventListener('submit', (event) => {
  event.preventDefault();
  state.from = els.fromDate.value;
  state.to = els.toDate.value;
  state.ordersPage = 1;
  loadDashboard();
});

els.rangeReset.addEventListener('click', () => {
  els.fromDate.value = '';
  els.toDate.value = '';
  state.from = '';
  state.to = '';
  state.ordersPage = 1;
  loadDashboard();
});

els.ordersPrev.addEventListener('click', () => {
  if (state.ordersPage > 1) {
    state.ordersPage--;
    loadOrders().catch(() => {});
  }
});

els.ordersNext.addEventListener('click', () => {
  if (state.ordersPage < state.ordersTotalPages) {
    state.ordersPage++;
    loadOrders().catch(() => {});
  }
});

// ---------- Report discrepancy checker ----------

function formatMeasure(value) {
  if (value === null || value === undefined) return '—';
  return Number(value).toLocaleString('en-IN', { maximumFractionDigits: 2 });
}

function keyLabel(key) {
  return Object.values(key).join(' · ');
}

function breakdownHtml(breakdown) {
  if (!breakdown) return '';
  const source = breakdown.source === 'reportB' ? 'Report B' : 'Report A';
  const rows = breakdown.rows
    .map((row) => {
      const measures = Object.entries(row.measures)
        .map(([role, value]) => `${role.replace(/^custom:/, '')} ${formatMeasure(value)}`)
        .join(', ');
      return `${escapeHtml(keyLabel(row.key))}: ${escapeHtml(measures)}`;
    })
    .join('<br>');
  return `<span class="breakdown">${source} breakdown:<br>${rows}</span>`;
}

function mappingLine(label, reportMapping) {
  if (!reportMapping) return '';
  const columns = (reportMapping.detectedColumns || [])
    .map((col) => `${col.header} → ${col.role.replace(/^custom:/, '')}`)
    .join(', ');
  if (!columns) return '';
  const how =
    reportMapping.source === 'ai'
      ? 'auto-detected by AI'
      : 'auto-detected';
  return `<p><strong>${label}</strong> columns ${how}: ${escapeHtml(columns)}</p>`;
}

function renderDiscrepancy(data) {
  const { summary, mapping, discrepancies } = data;
  const onlyLine = (label, columns) =>
    columns && columns.length > 0
      ? `<p><strong>${label}</strong> only: ${escapeHtml(
          columns.map((col) => col.header).join(', ')
        )}</p>`
      : '';
  els.discrepancyMapping.innerHTML =
    mappingLine('Report A', mapping.reportA) +
    mappingLine('Report B', mapping.reportB) +
    onlyLine('In Report A', summary.onlyInA || mapping.onlyInA) +
    onlyLine('In Report B', summary.onlyInB || mapping.onlyInB);
  const stats = [
    ['Matched', summary.matchedKeys],
    ['Mismatched', summary.mismatchedKeys],
    ['Missing in A', summary.missingInA],
    ['Missing in B', summary.missingInB],
  ];
  els.discrepancySummary.innerHTML = stats
    .map(
      ([label, value]) => `<div class="discrepancy-stat">
        <span class="kpi-label">${label}</span>
        <span class="kpi-value">${formatCount(value)}</span>
      </div>`
    )
    .join('');

  const totalDiff = Object.entries(summary.totalAbsDifference)
    .map(([role, value]) => `${role.replace(/^custom:/, '')} ${formatMeasure(value)}`)
    .join(', ');
  els.discrepancyNote.textContent = [
    mapping.granularityNote,
        `Compared on ${mapping.commonKeys.join(' + ')}; measures: ${mapping.commonMeasures
      .map((role) => role.replace(/^custom:/, ''))
      .join(', ')}${(mapping.commonAttributes || []).length ? `; text columns: ${mapping.commonAttributes.map((role) => role.replace(/^custom:/, '')).join(', ')}` : ''}.`,
    totalDiff ? `Total absolute difference: ${totalDiff}.` : '',
    data.truncated ? 'Showing the first 1000 discrepancy rows.' : '',
  ]
    .filter(Boolean)
    .join(' ');

  if (discrepancies.length === 0) {
    els.discrepancyBody.innerHTML =
      '<tr><td colspan="6" class="muted">No discrepancies — both reports agree.</td></tr>';
  } else {
    els.discrepancyBody.innerHTML = discrepancies
      .map(
        (row) => `<tr>
          <td>${escapeHtml(keyLabel(row.key))}</td>
          <td>${escapeHtml(row.measureLabel)}</td>
          <td class="num">${escapeHtml(
            typeof row.valueA === 'number' ? formatMeasure(row.valueA) : row.valueA ?? '—'
          )}</td>
          <td class="num">${escapeHtml(
            typeof row.valueB === 'number' ? formatMeasure(row.valueB) : row.valueB ?? '—'
          )}</td>
          <td class="num">${formatMeasure(row.difference)}${
            row.percentDifference !== null && row.percentDifference !== undefined
              ? `<br><span class="muted">${formatMeasure(row.percentDifference)}%</span>`
              : ''
          }</td>
          <td>${escapeHtml(row.reason)}${breakdownHtml(row.breakdown)}</td>
        </tr>`
      )
      .join('');
  }
  els.discrepancyOutput.hidden = false;
}

function updateDiscrepancyButton() {
  els.discrepancyButton.disabled =
    !els.reportAInput.files[0] || !els.reportBInput.files[0];
}
els.reportAInput.addEventListener('change', updateDiscrepancyButton);
els.reportBInput.addEventListener('change', updateDiscrepancyButton);

els.discrepancyForm.addEventListener('submit', async (event) => {
  event.preventDefault();
  const fileA = els.reportAInput.files[0];
  const fileB = els.reportBInput.files[0];
  if (!fileA || !fileB) return;

  els.discrepancyButton.disabled = true;
  els.discrepancyButton.textContent = 'Checking…';
  els.discrepancyResult.className = 'upload-result';
  els.discrepancyResult.textContent = '';
  els.discrepancyOutput.hidden = true;

  try {
    const formData = new FormData();
    formData.append('reportA', fileA);
    formData.append('reportB', fileB);
    const response = await fetch('/api/discrepancy/check', {
      method: 'POST',
      body: formData,
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(data.error || `Check failed (${response.status})`);

    renderDiscrepancy(data);
    els.discrepancyResult.classList.add('success');
    els.discrepancyResult.textContent =
      data.summary.discrepancyRows === 0
        ? 'Both reports agree — no discrepancies found.'
        : `Found ${data.summary.discrepancyRows} discrepancy row(s).`;
  } catch (err) {
    els.discrepancyResult.classList.add('error');
    els.discrepancyResult.textContent = err.message;
  } finally {
    els.discrepancyButton.textContent = 'Check discrepancy';
    updateDiscrepancyButton();
  }
});


// ---------- Generic datasets (any CSV / Excel, all columns) ----------

function renderDatasetPreview(dataset) {
  const columns = dataset.columns || [];
  els.datasetMeta.textContent =
    `${dataset.name} — ${formatCount(dataset.row_count)} row(s), ` +
    `${columns.length} column(s): ` +
    columns.map((col) => `${col.name} (${col.type})`).join(', ') +
    (dataset.preview.length < dataset.row_count
      ? `. Showing first ${dataset.preview.length} rows.`
      : '.');
  els.datasetHead.innerHTML =
    '<tr>' +
    columns.map((col) => `<th>${escapeHtml(col.name)}</th>`).join('') +
    '</tr>';
  els.datasetBody.innerHTML =
    dataset.preview.length === 0
      ? `<tr><td colspan="${columns.length}" class="muted">No rows</td></tr>`
      : dataset.preview
          .map(
            (row) =>
              '<tr>' +
              columns
                .map((col) => `<td>${escapeHtml(row[col.name] ?? '')}</td>`)
                .join('') +
              '</tr>'
          )
          .join('');
  els.datasetOutput.hidden = false;
}

async function loadDatasets() {
  try {
    const datasets = await fetchJson('/api/datasets');
    if (datasets.length === 0) {
      els.datasetList.innerHTML = '<p class="muted">No datasets saved yet.</p>';
      return;
    }
    els.datasetList.innerHTML =
      '<h3 class="dataset-list-heading">Recent datasets</h3><ul class="dataset-list">' +
      datasets
        .map(
          (dataset) => `<li>
            <button type="button" class="btn-link" data-dataset-id="${dataset.id}">
              ${escapeHtml(dataset.name)}
            </button>
            <span class="muted">${formatCount(dataset.row_count)} rows · ${
              (dataset.columns || []).length
            } columns · ${new Date(dataset.created_at).toLocaleString('en-IN')}</span>
          </li>`
        )
        .join('') +
      '</ul>';
    els.datasetList.querySelectorAll('[data-dataset-id]').forEach((button) => {
      button.addEventListener('click', async () => {
        try {
          renderDatasetPreview(
            await fetchJson(`/api/datasets/${button.dataset.datasetId}`)
          );
        } catch (err) {
          els.datasetResult.className = 'upload-result error';
          els.datasetResult.textContent = err.message;
        }
      });
    });
  } catch {
    els.datasetList.innerHTML =
      '<p class="muted">Saved datasets could not be loaded (database unavailable).</p>';
  }
}

els.datasetInput.addEventListener('change', () => {
  els.datasetButton.disabled = !els.datasetInput.files[0];
});

els.datasetForm.addEventListener('submit', async (event) => {
  event.preventDefault();
  const file = els.datasetInput.files[0];
  if (!file) return;

  els.datasetButton.disabled = true;
  els.datasetButton.textContent = 'Saving…';
  els.datasetResult.className = 'upload-result';
  els.datasetResult.textContent = '';

  try {
    const formData = new FormData();
    formData.append('file', file);
    const response = await fetch('/api/datasets/upload', {
      method: 'POST',
      body: formData,
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(data.error || `Upload failed (${response.status})`);

    renderDatasetPreview(data);
    els.datasetResult.classList.add('success');
    els.datasetResult.textContent =
      `Saved ${data.name}: ${formatCount(data.row_count)} rows, ` +
      `${data.columns.length} columns — all columns kept.`;
    els.datasetInput.value = '';
    await loadDatasets();
  } catch (err) {
    els.datasetResult.classList.add('error');
    els.datasetResult.textContent = err.message;
  } finally {
    els.datasetButton.textContent = 'Save dataset';
    els.datasetButton.disabled = !els.datasetInput.files[0];
  }
});


loadDashboard();
loadDatasets();
