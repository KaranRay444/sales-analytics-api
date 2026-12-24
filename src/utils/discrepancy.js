// Report discrepancy checker.
//
// Compares any two uploaded reports (CSV) and explains where they
// disagree. The classic case: one report is raw-material-wise
// opening/closing stock, the other is restaurant-wise opening/closing
// for the same materials. The finer report is added up to the common
// key level for the comparison, and its breakdown is returned for
// mismatched items so the user can see which restaurant the
// difference sits in.
//
// Column roles are detected from header names, so the two files do
// not need identical headers. Every column is kept: a header that
// matches no known role becomes a custom column (custom:<name>) and
// is still compared when both reports have it; only blank / serial
// index columns are marked ignored, and even those are listed. When GEMINI_API_KEY is set the route
// asks Gemini to map the columns first (custom/Hinglish names too,
// see aiColumnMapping.js); the built-in alias detection below is the
// fallback. Reasons are plain-language possibilities, not certainties.

const { parseCsv } = require('./csvValidator');

const KEY_ALIASES = {
  item: [
    'item', 'itemname', 'itemcode', 'rawmaterial', 'rawmaterialname',
    'material', 'materialname', 'product', 'productname', 'productsku',
    'sku', 'ingredient', 'ingredientname', 'name',
  ],
  restaurant: [
    'restaurant', 'restaurantname', 'outlet', 'outletname', 'store',
    'storename', 'branch', 'branchname', 'location', 'kitchen',
  ],
  date: ['date', 'day', 'reportdate', 'transactiondate', 'businessdate'],
};

const MEASURE_ALIASES = {
  opening: [
    'opening', 'openingstock', 'openingqty', 'openingquantity',
    'openingbalance', 'openingbal', 'openstock', 'openingvalue',
    'openingamount',
  ],
  closing: [
    'closing', 'closingstock', 'closingqty', 'closingquantity',
    'closingbalance', 'closingbal', 'closestock', 'closingvalue',
    'closingamount',
  ],
  purchase: [
    'purchase', 'purchases', 'purchaseqty', 'purchasequantity', 'inward',
    'inwardqty', 'received', 'receipt', 'grn', 'purchaseamount',
    'purchasevalue',
  ],
  consumption: [
    'consumption', 'consumptionqty', 'usage', 'consumed', 'used',
    'issue', 'issued', 'issueqty',
  ],
  wastage: ['wastage', 'wastageqty', 'waste', 'spoilage', 'damage', 'damaged'],
  quantity: ['quantity', 'qty', 'units', 'unit', 'totalqty', 'totalquantity'],
  amount: [
    'amount', 'value', 'total', 'totalamount', 'totalvalue', 'netamount',
    'sales', 'revenue',
  ],
};

const MEASURE_LABELS = {
  opening: 'Opening',
  closing: 'Closing',
  purchase: 'Purchase / inward',
  consumption: 'Consumption',
  wastage: 'Wastage',
  quantity: 'Quantity',
  amount: 'Amount',
};

// "Opening Stock (kg)" -> "openingstock"; "Raw Material_Name" ->
// "rawmaterialname". Parenthesised units are dropped before matching.
function normalizeHeader(header) {
  return String(header || '')
    .toLowerCase()
    .replace(/\([^)]*\)/g, '')
    .replace(/[^a-z0-9]/g, '');
}

function aliasRole(normalized, aliasMap) {
  for (const [role, aliases] of Object.entries(aliasMap)) {
    if (aliases.includes(normalized)) return role;
  }
  return null;
}

// Fallback for headers no alias covers exactly, e.g. "Opening Stock Qty"
// or "Material Consumed". Measure keywords win over key keywords so
// "Material Consumption" is a measure, not the item column.
function heuristicRole(normalized) {
  if (normalized.includes('opening')) return { kind: 'measure', role: 'opening' };
  if (normalized.includes('closing')) return { kind: 'measure', role: 'closing' };
  if (normalized.includes('purchase') || normalized.includes('inward')) {
    return { kind: 'measure', role: 'purchase' };
  }
  if (normalized.includes('consum') || normalized.includes('usage')) {
    return { kind: 'measure', role: 'consumption' };
  }
  if (normalized.includes('wast') || normalized.includes('spoil')) {
    return { kind: 'measure', role: 'wastage' };
  }
  if (
    normalized.includes('restaurant') || normalized.includes('outlet') ||
    normalized.includes('branch') || normalized.includes('store')
  ) {
    return { kind: 'key', role: 'restaurant' };
  }
  if (
    normalized.includes('rawmaterial') || normalized.includes('material') ||
    normalized.includes('ingredient') || normalized.includes('item') ||
    normalized.includes('product') || normalized.includes('sku')
  ) {
    return { kind: 'key', role: 'item' };
  }
  if (normalized.includes('date')) return { kind: 'key', role: 'date' };
  if (normalized.includes('amount') || normalized.includes('value')) {
    return { kind: 'measure', role: 'amount' };
  }
  if (normalized.includes('qty') || normalized.includes('quantity')) {
    return { kind: 'measure', role: 'quantity' };
  }
  return null;
}

// Clean snake_case name for a custom column, so "Supplier Name" in
// one report and "supplier_name" in the other land on the same role.
function customRoleName(header) {
  const slug = String(header || '')
    .toLowerCase()
    .replace(/\([^)]*\)/g, '')
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '');
  if (!slug) return 'column';
  return /^\d/.test(slug) ? `col_${slug}` : slug;
}

// Only truly blank / serial-index columns may be ignored.
function isIndexHeader(header) {
  const normalized = normalizeHeader(header);
  return (
    normalized === '' ||
    ['sno', 'srno', 'serialno', 'serialnumber', 'index', 'rownumber', 'unnamed0'].includes(
      normalized
    )
  );
}

function measureLabel(role, mappingA, mappingB) {
  if (MEASURE_LABELS[role]) return MEASURE_LABELS[role];
  const header =
    (mappingA && mappingA.custom && mappingA.custom[role]) ||
    (mappingB && mappingB.custom && mappingB.custom[role]);
  if (header) return header;
  return role
    .replace(/^custom:/, '')
    .split('_')
    .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
    .join(' ');
}

/**
 * Detect key, measure and custom columns from a header row. Every
 * header is accounted for — nothing is silently dropped.
 * Returns { keys, measures, custom, ignored, unmappedHeaders, columns }
 * where custom maps "custom:<name>" -> header, ignored lists blank /
 * index headers, unmappedHeaders mirrors ignored for compatibility,
 * and columns lists every header in file order with its role/kind.
 * First column wins per known role; a second column for the same
 * known role becomes a custom column instead of being dropped.
 */
function detectColumns(headers) {
  const keys = {};
  const measures = {};
  const custom = {};
  const ignored = [];
  const columns = [];

  const addCustom = (header) => {
    let role = `custom:${customRoleName(header)}`;
    if (custom[role]) {
      let suffix = 2;
      while (custom[`${role}_${suffix}`]) suffix++;
      role = `${role}_${suffix}`;
    }
    custom[role] = header;
    columns.push({ header, role, kind: 'custom' });
  };

  for (const header of headers) {
    if (isIndexHeader(header)) {
      ignored.push(header);
      columns.push({ header, role: 'ignore', kind: 'ignored' });
      continue;
    }
    const normalized = normalizeHeader(header);
    let detected = null;

    const keyRole = aliasRole(normalized, KEY_ALIASES);
    const measureRole = keyRole ? null : aliasRole(normalized, MEASURE_ALIASES);
    if (keyRole) detected = { kind: 'key', role: keyRole };
    else if (measureRole) detected = { kind: 'measure', role: measureRole };
    else detected = heuristicRole(normalized);

    if (detected && detected.kind === 'key' && !keys[detected.role]) {
      keys[detected.role] = header;
      columns.push({ header, role: detected.role, kind: 'key' });
    } else if (detected && detected.kind === 'measure' && !measures[detected.role]) {
      measures[detected.role] = header;
      columns.push({ header, role: detected.role, kind: 'measure' });
    } else {
      addCustom(header);
    }
  }

  return { keys, measures, custom, ignored, unmappedHeaders: ignored, columns };
}

// Numbers in report exports arrive as "1,200.50", "₹1,200", "(50)" for
// negatives, "-" or blank for nil. Returns a number or null.
function parseNumber(value) {
  if (value === null || value === undefined) return null;
  let text = String(value).trim();
  if (text === '' || text === '-' || /^n\/?a$/i.test(text)) return null;

  let negative = false;
  if (/^\(.*\)$/.test(text)) {
    negative = true;
    text = text.slice(1, -1);
  }
  text = text.replace(/[₹$€£,\s%]/g, '');
  if (text === '' || text === '-') return null;

  const number = Number(text);
  if (Number.isNaN(number)) return null;
  return negative ? -number : number;
}

// Dates are compared as ISO days when recognisable (2026-12-24,
// 24/12/2026, 24-12-2026); anything else compares as plain text.
function normalizeDateValue(value) {
  const text = String(value || '').trim();
  let match = text.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/);
  if (match) {
    return `${match[1]}-${match[2].padStart(2, '0')}-${match[3].padStart(2, '0')}`;
  }
  match = text.match(/^(\d{1,2})[/-](\d{1,2})[/-](\d{4})/);
  if (match) {
    return `${match[3]}-${match[2].padStart(2, '0')}-${match[1].padStart(2, '0')}`;
  }
  return text.toLowerCase();
}

function normalizeKeyValue(role, value) {
  if (role === 'date') return normalizeDateValue(value);
  return String(value || '').trim().toLowerCase().replace(/\s+/g, ' ');
}

function keyString(roles, values) {
  return roles.map((role) => normalizeKeyValue(role, values[role])).join('\u0000');
}

function emptyMeasures(measureRoles) {
  return Object.fromEntries(measureRoles.map((role) => [role, null]));
}

function headerForRole(mapping, role) {
  return (
    mapping.measures[role] ||
    (mapping.custom && mapping.custom[role]) ||
    mapping.keys[role]
  );
}

function addMeasures(target, row, mapping, measureRoles) {
  for (const role of measureRoles) {
    const value = parseNumber(row[headerForRole(mapping, role)]);
    if (value !== null) {
      target[role] = (target[role] === null ? 0 : target[role]) + value;
    }
  }
}

/**
 * Aggregate one parsed report up to the common key roles, summing
 * measures. Rows sharing the report's full key are duplicates: they are
 * added together and counted. When the report is finer than the common
 * level (extra key roles, e.g. restaurant), a per-extra-key breakdown
 * is kept for each aggregated key.
 */
function aggregateReport(parsed, mapping, commonKeyRoles, measureRoles, attributeRoles = []) {
  const ownKeyRoles = Object.keys(mapping.keys);
  const extraKeyRoles = ownKeyRoles.filter((role) => !commonKeyRoles.includes(role));
  const groups = new Map();
  const fullKeyCounts = new Map();
  let duplicateRows = 0;
  let skippedRows = 0;

  for (const row of parsed.rows) {
    const values = {};
    for (const role of ownKeyRoles) values[role] = String(row[mapping.keys[role]] ?? '').trim();

    // A row with no item (or no common key at all) cannot be matched.
    if (commonKeyRoles.some((role) => values[role] === '')) {
      skippedRows++;
      continue;
    }

    const fullKey = keyString(ownKeyRoles, values);
    const seen = (fullKeyCounts.get(fullKey) || 0) + 1;
    fullKeyCounts.set(fullKey, seen);
    if (seen > 1) duplicateRows++;

    const groupKey = keyString(commonKeyRoles, values);
    if (!groups.has(groupKey)) {
      groups.set(groupKey, {
        key: Object.fromEntries(commonKeyRoles.map((role) => [role, values[role]])),
        measures: emptyMeasures(measureRoles),
        attributes: Object.fromEntries(attributeRoles.map((role) => [role, new Map()])),
        rowCount: 0,
        duplicateRows: 0,
        breakdown: new Map(),
      });
    }
    const group = groups.get(groupKey);
    group.rowCount++;
    if (seen > 1) group.duplicateRows++;
    addMeasures(group.measures, row, mapping, measureRoles);
    // Custom text columns: keep the distinct values per key so the
    // two reports can be compared on them as attributes.
    for (const role of attributeRoles) {
      const raw = row[headerForRole(mapping, role)];
      const display = raw === null || raw === undefined ? '' : String(raw).trim();
      if (display !== '') {
        group.attributes[role].set(display.toLowerCase().replace(/\s+/g, ' '), display);
      }
    }

    if (extraKeyRoles.length > 0) {
      const subKey = keyString(extraKeyRoles, values);
      if (!group.breakdown.has(subKey)) {
        group.breakdown.set(subKey, {
          key: Object.fromEntries(extraKeyRoles.map((role) => [role, values[role]])),
          measures: emptyMeasures(measureRoles),
        });
      }
      addMeasures(group.breakdown.get(subKey).measures, row, mapping, measureRoles);
    }
  }

  return { groups, duplicateRows, skippedRows, extraKeyRoles };
}

function withinTolerance(valueA, valueB) {
  const a = valueA === null ? 0 : valueA;
  const b = valueB === null ? 0 : valueB;
  return Math.abs(b - a) <= Math.max(0.01, 0.001 * Math.max(Math.abs(a), Math.abs(b)));
}

function round2(value) {
  return value === null ? null : Math.round(value * 100) / 100;
}

// Plain-language likely reason for one mismatched measure. `context`
// carries the same key's opening/closing differences (null when the
// report pair has no such measure) so stock patterns can be named.
function likelyReason(measure, valueA, valueB, context) {
  const a = valueA === null ? 0 : valueA;
  const b = valueB === null ? 0 : valueB;
  const diff = b - a;
  const percent = a !== 0 ? Math.abs((diff / a) * 100) : null;

  // Unit conversion: one side is a clean multiple of the other.
  if (a !== 0 && b !== 0) {
    const ratio = Math.max(Math.abs(a), Math.abs(b)) / Math.min(Math.abs(a), Math.abs(b));
    if ([10, 100, 1000].some((factor) => Math.abs(ratio - factor) / factor < 0.01)) {
      return 'One report looks like a clean multiple of the other — possible unit difference (for example kg vs g, or litre vs ml).';
    }
  }
  if (percent !== null && percent <= 1) {
    return 'Very small difference — possible rounding, or a small unit conversion (for example kg vs g).';
  }

  const { openingDiff, closingDiff } = context;
  const openingMatches = openingDiff !== null && Math.abs(openingDiff) <= 0.01;
  const closingMatches = closingDiff !== null && Math.abs(closingDiff) <= 0.01;

  if (measure === 'closing' && openingMatches) {
    return 'Opening matches but closing differs — consumption, wastage or a transfer during the period may not be recorded in one of the reports.';
  }
  if (measure === 'opening' && closingMatches) {
    return 'Opening differs but closing matches — possible previous-period closing / carry-forward mismatch in one report.';
  }
  if (
    (measure === 'opening' || measure === 'closing') &&
    openingDiff !== null && closingDiff !== null &&
    Math.abs(openingDiff - closingDiff) <= 0.01 && Math.abs(openingDiff) > 0.01
  ) {
    return 'Opening and closing differ by the same amount — possible unrecorded purchase/transfer, or a carry-forward difference carried through the period.';
  }
  if (measure === 'purchase') {
    return 'Purchase / inward differs — possible missing or duplicate inward (GRN) entry, or a date cut-off difference between the reports.';
  }
  if (measure === 'consumption') {
    return 'Consumption differs — possible missing or duplicate usage/issue entry in one report.';
  }
  if (measure === 'wastage') {
    return 'Wastage differs — wastage may be recorded in one report but not the other.';
  }
  if (measure === 'opening') {
    return 'Opening differs — possible previous-period closing / carry-forward mismatch, or the reports cover different periods.';
  }
  if (measure === 'closing') {
    return 'Closing differs — check consumption, wastage, transfers and purchases recorded during the period in each report.';
  }
  return 'Values differ between the reports — possible missing, duplicate or differently-dated entry in one of them.';
}

function breakdownList(group, source) {
  if (!group || group.breakdown.size === 0) return undefined;
  return {
    source,
    rows: [...group.breakdown.values()].slice(0, 50).map((entry) => ({
      key: entry.key,
      measures: Object.fromEntries(
        Object.entries(entry.measures).map(([role, value]) => [role, round2(value)])
      ),
    })),
  };
}

function duplicateNote(groupA, groupB) {
  const notes = [];
  if (groupA && groupA.duplicateRows > 0) {
    notes.push(
      `Duplicate rows for this key in Report A (${groupA.duplicateRows} extra) were added together — check for a double entry.`
    );
  }
  if (groupB && groupB.duplicateRows > 0) {
    notes.push(
      `Duplicate rows for this key in Report B (${groupB.duplicateRows} extra) were added together — check for a double entry.`
    );
  }
  return notes.length > 0 ? ` ${notes.join(' ')}` : '';
}

/**
 * Compare two parsed reports ({ headers, rows } from parseCsv).
 * `options.mappings` may carry pre-detected column mappings
 * ({ mappingA, mappingB, source }) from AI column detection; without
 * it the built-in alias detection is used. Throws an Error with
 * statusCode 400 when the files share no key column or no measure
 * column.
 */
// A custom column counts as numeric when both reports carry values
// for it and every non-blank value parses as a number; otherwise it
// is compared as a text attribute.
function isNumericColumn(parsed, header) {
  let seen = 0;
  for (const row of parsed.rows) {
    const value = row[header];
    if (value === null || value === undefined || String(value).trim() === '') continue;
    if (parseNumber(value) === null) return false;
    seen++;
  }
  return seen > 0;
}

function attributeDisplay(group, role) {
  if (!group || !group.attributes[role] || group.attributes[role].size === 0) {
    return null;
  }
  return [...group.attributes[role].values()].join(', ');
}

function sameAttributes(groupA, groupB, role) {
  const a = groupA.attributes[role] || new Map();
  const b = groupB.attributes[role] || new Map();
  if (a.size !== b.size) return false;
  for (const value of a.keys()) if (!b.has(value)) return false;
  return true;
}

// Columns (by role) that exist in one report only, with their
// header names — listed in the summary, never silently dropped.
// Ignored blank/index columns are excluded here; they are still
// listed in each report's detectedColumns.
function onlyInColumns(mapping, otherMapping) {
  const otherRoles = new Set([
    ...Object.keys(otherMapping.keys),
    ...Object.keys(otherMapping.measures),
    ...Object.keys(otherMapping.custom || {}),
  ]);
  const entries = [
    ...Object.entries(mapping.keys).map(([role, header]) => ({ header, role, kind: 'key' })),
    ...Object.entries(mapping.measures).map(([role, header]) => ({
      header,
      role,
      kind: 'measure',
    })),
    ...Object.entries(mapping.custom || {}).map(([role, header]) => ({
      header,
      role,
      kind: 'custom',
    })),
  ];
  return entries.filter((entry) => !otherRoles.has(entry.role));
}

function compareReports(parsedA, parsedB, options = {}) {
  const provided = options.mappings || null;
  const mappingA = provided ? provided.mappingA : detectColumns(parsedA.headers);
  const mappingB = provided ? provided.mappingB : detectColumns(parsedB.headers);
  const mappingSource = provided ? provided.source || 'ai' : 'alias';
  for (const mapping of [mappingA, mappingB]) {
    mapping.custom = mapping.custom || {};
    mapping.ignored = mapping.ignored || mapping.unmappedHeaders || [];
  }

  const commonKeyRoles = Object.keys(mappingA.keys).filter(
    (role) => mappingB.keys[role]
  );
  if (commonKeyRoles.length === 0) {
    const err = new Error(
      'Could not find a common key column (item / raw material, restaurant, or date) in both reports. ' +
        `Report A columns: ${parsedA.headers.join(', ')}. Report B columns: ${parsedB.headers.join(', ')}.`
    );
    err.statusCode = 400;
    throw err;
  }

  const knownMeasures = Object.keys(mappingA.measures).filter(
    (role) => mappingB.measures[role]
  );
  const commonCustom = Object.keys(mappingA.custom).filter(
    (role) => mappingB.custom[role]
  );
  const customNumeric = commonCustom.filter(
    (role) =>
      isNumericColumn(parsedA, mappingA.custom[role]) &&
      isNumericColumn(parsedB, mappingB.custom[role])
  );
  const commonAttributes = commonCustom.filter(
    (role) => !customNumeric.includes(role)
  );
  // All numeric columns compared as measures: known roles plus
  // common custom numeric columns.
  const commonMeasures = [...knownMeasures, ...customNumeric];

  if (commonMeasures.length === 0 && commonAttributes.length === 0) {
    const err = new Error(
      'Could not find a common measure column (opening, closing, purchase, consumption, wastage, quantity, amount, or any column present in both reports) in both reports. ' +
        `Report A columns: ${parsedA.headers.join(', ')}. Report B columns: ${parsedB.headers.join(', ')}.`
    );
    err.statusCode = 400;
    throw err;
  }

  const onlyInA = onlyInColumns(mappingA, mappingB);
  const onlyInB = onlyInColumns(mappingB, mappingA);

  const aggA = aggregateReport(parsedA, mappingA, commonKeyRoles, commonMeasures, commonAttributes);
  const aggB = aggregateReport(parsedB, mappingB, commonKeyRoles, commonMeasures, commonAttributes);

  const discrepancies = [];
  const totalAbsDifference = Object.fromEntries(commonMeasures.map((role) => [role, 0]));
  let matchedKeys = 0;
  let mismatchedKeys = 0;
  let missingInA = 0;
  let missingInB = 0;

  const allKeys = new Set([...aggA.groups.keys(), ...aggB.groups.keys()]);

  for (const groupKey of allKeys) {
    const groupA = aggA.groups.get(groupKey);
    const groupB = aggB.groups.get(groupKey);
    const key = (groupA || groupB).key;
    const breakdown = breakdownList(groupB, 'reportB') || breakdownList(groupA, 'reportA');
    const dupNote = duplicateNote(groupA, groupB);

    if (!groupA || !groupB) {
      if (!groupA) missingInA++;
      else missingInB++;
      const present = groupA || groupB;
      const presentIn = groupA ? 'Report A' : 'Report B';
      const missingFrom = groupA ? 'Report B' : 'Report A';
      const missingReason =
        `Present in ${presentIn} but missing in ${missingFrom} — possible missing entry, ` +
        'a different item name/spelling, or the item was outside that report\'s period or filter.' +
        dupNote;
      for (const measure of commonMeasures) {
        const value = present.measures[measure];
        if (value === null || withinTolerance(value, 0)) continue;
        totalAbsDifference[measure] += Math.abs(value);
        discrepancies.push({
          key,
          measure,
          measureLabel: measureLabel(measure, mappingA, mappingB),
          valueA: groupA ? round2(value) : null,
          valueB: groupB ? round2(value) : null,
          difference: round2(groupB ? value : -value),
          percentDifference: null,
          status: groupA ? 'missing_in_b' : 'missing_in_a',
          reason: missingReason,
          ...(breakdown ? { breakdown } : {}),
        });
      }
      for (const role of commonAttributes) {
        const value = attributeDisplay(present, role);
        if (value === null) continue;
        discrepancies.push({
          key,
          measure: role,
          measureLabel: measureLabel(role, mappingA, mappingB),
          valueA: groupA ? value : null,
          valueB: groupB ? value : null,
          difference: null,
          percentDifference: null,
          status: groupA ? 'missing_in_b' : 'missing_in_a',
          reason: missingReason,
          ...(breakdown ? { breakdown } : {}),
        });
      }
      continue;
    }

    const diffOf = (role) =>
      commonMeasures.includes(role)
        ? (groupB.measures[role] ?? 0) - (groupA.measures[role] ?? 0)
        : null;
    const context = { openingDiff: diffOf('opening'), closingDiff: diffOf('closing') };

    let keyMismatched = false;
    for (const measure of commonMeasures) {
      const valueA = groupA.measures[measure];
      const valueB = groupB.measures[measure];
      if (withinTolerance(valueA, valueB)) continue;
      keyMismatched = true;
      const difference = (valueB ?? 0) - (valueA ?? 0);
      totalAbsDifference[measure] += Math.abs(difference);
      discrepancies.push({
        key,
        measure,
        measureLabel: measureLabel(measure, mappingA, mappingB),
        valueA: round2(valueA),
        valueB: round2(valueB),
        difference: round2(difference),
        percentDifference:
          valueA ? round2((difference / valueA) * 100) : null,
        status: 'mismatch',
        reason: likelyReason(measure, valueA, valueB, context) + dupNote,
        ...(breakdown ? { breakdown } : {}),
      });
    }
    for (const role of commonAttributes) {
      if (sameAttributes(groupA, groupB, role)) continue;
      keyMismatched = true;
      discrepancies.push({
        key,
        measure: role,
        measureLabel: measureLabel(role, mappingA, mappingB),
        valueA: attributeDisplay(groupA, role),
        valueB: attributeDisplay(groupB, role),
        difference: null,
        percentDifference: null,
        status: 'mismatch',
        reason:
          'Text values differ between the reports for this column — possible different master data, ' +
          'a renamed entry, or the reports were taken at different times.' +
          dupNote,
        ...(breakdown ? { breakdown } : {}),
      });
    }
    if (keyMismatched) mismatchedKeys++;
    else matchedKeys++;
  }

  discrepancies.sort((x, y) => {
    const dx = x.difference === null ? -1 : Math.abs(x.difference);
    const dy = y.difference === null ? -1 : Math.abs(y.difference);
    return dy - dx;
  });

  const granularityNotes = [];
  if (aggA.extraKeyRoles.length > 0) {
    granularityNotes.push(
      `Report A is ${[...commonKeyRoles, ...aggA.extraKeyRoles].join(' + ')} wise while Report B is ${commonKeyRoles.join(' + ')} wise, so Report A was added up to ${commonKeyRoles.join(' + ')} level for comparison; its breakdown is included for mismatched items.`
    );
  }
  if (aggB.extraKeyRoles.length > 0) {
    granularityNotes.push(
      `Report B is ${[...commonKeyRoles, ...aggB.extraKeyRoles].join(' + ')} wise while Report A is ${commonKeyRoles.join(' + ')} wise, so Report B was added up to ${commonKeyRoles.join(' + ')} level for comparison; its breakdown is included for mismatched items.`
    );
  }

  const reportMapping = (parsed, mapping, agg) => {
    // Every header in file order with its role — known, custom or
    // ignored — so no column is silently dropped from the output.
    const byHeader = new Map();
    for (const [role, header] of Object.entries(mapping.keys)) {
      byHeader.set(header, { header, role, kind: 'key' });
    }
    for (const [role, header] of Object.entries(mapping.measures)) {
      byHeader.set(header, { header, role, kind: 'measure' });
    }
    for (const [role, header] of Object.entries(mapping.custom)) {
      byHeader.set(header, { header, role, kind: 'custom' });
    }
    for (const header of mapping.ignored) {
      if (!byHeader.has(header)) {
        byHeader.set(header, { header, role: 'ignore', kind: 'ignored' });
      }
    }
    const detectedColumns = parsed.headers.map((header) => {
      const entry = byHeader.get(header) || {
        header,
        role: `custom:${customRoleName(header)}`,
        kind: 'custom',
      };
      return {
        ...entry,
        ...(mapping.confidence && mapping.confidence[entry.role] != null
          ? { confidence: mapping.confidence[entry.role] }
          : {}),
      };
    });
    return {
      // "ai" when Gemini picked the columns, "alias" for the built-in
      // header detection (also the fallback when AI is unavailable).
      source: mappingSource,
      keys: mapping.keys,
      measures: mapping.measures,
      custom: mapping.custom,
      ignoredHeaders: mapping.ignored,
      detectedColumns,
      unmappedHeaders: mapping.ignored,
      columnCount: parsed.headers.length,
      rowCount: parsed.rows.length,
      duplicateRows: agg.duplicateRows,
      skippedRows: agg.skippedRows,
    };
  };

  return {
    summary: {
      matchedKeys,
      mismatchedKeys,
      missingInA,
      missingInB,
      discrepancyRows: discrepancies.length,
      totalAbsDifference: Object.fromEntries(
        Object.entries(totalAbsDifference).map(([role, value]) => [role, round2(value)])
      ),
      // Columns present in only one report, by header name.
      onlyInA,
      onlyInB,
    },
    mapping: {
      reportA: reportMapping(parsedA, mappingA, aggA),
      reportB: reportMapping(parsedB, mappingB, aggB),
      commonKeys: commonKeyRoles,
      commonMeasures,
      commonAttributes,
      commonCustomColumns: commonCustom,
      onlyInA,
      onlyInB,
      granularityNote: granularityNotes.join(' ') || null,
    },
    discrepancies: discrepancies.slice(0, 1000),
    truncated: discrepancies.length > 1000,
  };
}

// Convenience wrapper used by the route: raw CSV text in, result out.
function checkDiscrepancy(csvTextA, csvTextB) {
  return compareReports(parseCsv(csvTextA), parseCsv(csvTextB));
}

module.exports = {
  detectColumns,
  customRoleName,
  measureLabel,
  parseNumber,
  normalizeHeader,
  compareReports,
  checkDiscrepancy,
  MEASURE_LABELS,
};
