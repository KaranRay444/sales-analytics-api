// Flexible column mapping for sales CSV imports.
//
// Real exports rarely use the canonical header names: a billing tool
// writes "Bill No", "Bill Date", "Qty" and "Rate" where this API stores
// order_id, order_date, quantity and unit_price. This module detects
// those aliases automatically (case, space and underscore insensitive)
// and, when a required field still cannot be found, hands the caller
// the file's headers plus the partial mapping so the dashboard can ask
// the user to finish the mapping instead of rejecting the file outright.

const REQUIRED_FIELDS = [
  'order_id',
  'order_date',
  'customer_id',
  'product_sku',
  'quantity',
  'unit_price',
];

const OPTIONAL_FIELDS = [
  'customer_name',
  'city',
  'state',
  'product_name',
  'category',
  'discount_percent',
  'status',
];

// Aliases are stored pre-normalized (lowercase, letters and digits only),
// the same form normalizeHeader produces, so "Bill No.", "bill_no" and
// "BILLNO" all compare equal. The canonical name itself is always an
// alias and is matched in an earlier pass than the rest, so a file that
// has both "unit_price" and "amount" maps unit_price, not amount.
const FIELD_ALIASES = {
  order_id: [
    'orderid', 'orderno', 'ordernumber', 'billno', 'billnumber',
    'invoiceno', 'invoicenumber', 'invoiceid', 'transactionid', 'txnid',
    'receiptno', 'voucherno',
  ],
  order_date: [
    'orderdate', 'billdate', 'invoicedate', 'transactiondate',
    'saledate', 'date',
  ],
  customer_id: [
    'customerid', 'custid', 'clientid', 'customercode', 'clientcode',
    'buyerid',
  ],
  product_sku: [
    'productsku', 'sku', 'itemcode', 'productcode', 'itemid',
    'productid', 'barcode',
  ],
  quantity: [
    'quantity', 'qty', 'units', 'unitssold', 'qtysold', 'nos', 'count',
  ],
  unit_price: [
    'unitprice', 'priceperunit', 'unitrate', 'sellingprice', 'price',
    'rate', 'mrp', 'amount',
  ],
  customer_name: [
    'customername', 'clientname', 'buyername', 'customer', 'client',
    'buyer',
  ],
  city: ['city', 'town'],
  state: ['state'],
  product_name: [
    'productname', 'itemname', 'product', 'item', 'particulars',
    'description',
  ],
  category: ['category', 'productcategory', 'itemcategory', 'group'],
  discount_percent: [
    'discountpercent', 'discountpercentage', 'discountpct', 'discount',
    'disc',
  ],
  status: ['status', 'orderstatus', 'billstatus'],
};

function normalizeHeader(header) {
  return String(header ?? '').toLowerCase().replace(/[^a-z0-9]/g, '');
}

// Value-based inference, used only for fields the header passes could
// not match. Some exports use headers that carry no meaning at all
// ("Col1", "Field 4"), but the values still give the column away: a
// column of dates is the order date, a column of small whole numbers
// is the quantity, a column of decimal amounts is the unit price.
// Inference is deliberately conservative — a field is filled only when
// exactly one unmapped column fits it, so an ambiguous file still goes
// to the manual mapping step instead of being imported wrong. Identifier
// fields (order_id, customer_id, product_sku) are never inferred:
// order numbers, customer codes and SKUs look alike, and guessing
// between them would corrupt the import silently.
const INFERENCE_SAMPLE_LIMIT = 50;

function isRealDate(text) {
  const match = text.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!match) return false;
  const [, year, month, day] = match.map(Number);
  const date = new Date(Date.UTC(year, month - 1, day));
  return (
    date.getUTCFullYear() === year &&
    date.getUTCMonth() === month - 1 &&
    date.getUTCDate() === day
  );
}

function profileColumn(values) {
  const sample = values
    .map((value) => String(value ?? '').trim())
    .filter((value) => value !== '')
    .slice(0, INFERENCE_SAMPLE_LIMIT);
  if (sample.length === 0) return null;

  const share = (predicate) =>
    sample.filter(predicate).length / sample.length;

  const dateShare = share((value) => isRealDate(normalizeDate(value)));
  const statusShare = share(
    (value) => STATUS_SYNONYMS[value.toLowerCase()] !== undefined
  );
  const percentShare = share((value) => /%$/.test(value));

  const numbers = sample.map((value) => normalizeNumber(value));
  const numericShare = share(
    (value, index) => /^-?\d+(\.\d+)?$/.test(numbers[index])
  );
  const parsed = numbers
    .filter((value) => /^-?\d+(\.\d+)?$/.test(value))
    .map(Number);
  const positive = parsed.filter((value) => value > 0);
  const allPositive = parsed.length > 0 && positive.length === parsed.length;
  const allIntegers = parsed.every((value) => Number.isInteger(value));
  const decimalShare =
    parsed.length === 0
      ? 0
      : parsed.filter((value) => !Number.isInteger(value)).length /
        parsed.length;
  const currencyShare = share((value) => /[₹$]/.test(value));
  const max = parsed.length ? Math.max(...parsed) : 0;
  const sorted = [...parsed].sort((a, b) => a - b);
  const median = parsed.length
    ? sorted[Math.floor(sorted.length / 2)]
    : 0;

  return {
    sampleSize: sample.length,
    median,
    max,
    isNumericAmount:
      numericShare >= 0.9 &&
      allPositive &&
      percentShare < 0.5 &&
      dateShare < 0.8,
    // A date column: nearly every value is a real calendar date.
    isDate: dateShare >= 0.8,
    isStatus: statusShare >= 0.8,
    isPercent: percentShare >= 0.8 && numericShare >= 0.9,
    // A quantity column: positive whole numbers in a plausible range
    // for units sold on one line.
    isQuantity:
      numericShare >= 0.9 &&
      allPositive &&
      allIntegers &&
      max <= 999 &&
      percentShare < 0.5 &&
      currencyShare < 0.5,
    // A price column: positive amounts that either carry decimals or
    // currency marks, or are plainly too large to be a quantity.
    isUnitPrice:
      numericShare >= 0.9 &&
      allPositive &&
      (decimalShare >= 0.5 || currencyShare >= 0.5 || median > 999),
  };
}

const INFERABLE_FIELDS = [
  ['order_date', 'isDate'],
  ['quantity', 'isQuantity'],
  ['unit_price', 'isUnitPrice'],
  ['discount_percent', 'isPercent'],
  ['status', 'isStatus'],
];

/**
 * Detect which file header feeds each canonical field.
 * Returns { mapping, missingRequired, unmappedHeaders, inferredFields }
 * where mapping is { canonicalField: fileHeader } and inferredFields
 * lists the fields filled from column values rather than header names
 * (only when `rows` are supplied). A header is never assigned to two
 * fields and a field is never assigned twice.
 */
function detectColumnMapping(headers, rows = []) {
  const mapping = {};
  const usedHeaders = new Set();
  const fields = [...REQUIRED_FIELDS, ...OPTIONAL_FIELDS];

  const assign = (field, header) => {
    mapping[field] = header;
    usedHeaders.add(header);
  };

  // Pass 1: exact canonical names (after normalization), so they always
  // win over a looser alias elsewhere in the file.
  for (const field of fields) {
    const canonical = normalizeHeader(field);
    const header = headers.find(
      (h) => !usedHeaders.has(h) && normalizeHeader(h) === canonical
    );
    if (header) assign(field, header);
  }

  // Pass 2: aliases, in field order. Required fields come first, so a
  // header that could feed either a required or an optional field (for
  // example "item" vs product_sku aliases) goes to the required one
  // only when it is actually listed as its alias.
  for (const field of fields) {
    if (mapping[field]) continue;
    const aliases = FIELD_ALIASES[field];
    const header = headers.find(
      (h) => !usedHeaders.has(h) && aliases.includes(normalizeHeader(h))
    );
    if (header) assign(field, header);
  }

  // Pass 3: value-based inference for fields still unmatched. A field
  // is filled only when exactly one unmapped column fits it; with two
  // candidate columns (say two small-integer columns) the choice is
  // left to the mapping step rather than guessed.
  const inferredFields = [];
  if (rows.length > 0) {
    const profiles = new Map();
    for (const header of headers) {
      if (usedHeaders.has(header)) continue;
      const profile = profileColumn(rows.map((row) => row[header]));
      if (profile) profiles.set(header, profile);
    }

    for (const [field, trait] of INFERABLE_FIELDS) {
      if (mapping[field]) continue;
      const candidates = [...profiles.entries()]
        .filter(([header, profile]) => !usedHeaders.has(header) && profile[trait])
        .map(([header]) => header);
      if (candidates.length === 1) {
        assign(field, candidates[0]);
        inferredFields.push(field);
      }
    }

    // A whole-number price ("899") looks like a quantity on its own.
    // When quantity and unit_price are both unmatched and exactly two
    // numeric columns remain, magnitude separates them: units on a
    // line are small, amounts are not. Only a clear gap (the larger
    // median at least ten times the smaller) is trusted; anything
    // closer stays ambiguous for the mapping step.
    if (!mapping.quantity && !mapping.unit_price) {
      const numeric = [...profiles.entries()]
        .filter(([header, profile]) => !usedHeaders.has(header) && profile.isNumericAmount)
        .map(([header, profile]) => ({ header, ...profile }))
        .sort((a, b) => a.median - b.median);
      if (
        numeric.length === 2 &&
        numeric[0].max <= 999 &&
        numeric[1].median >= numeric[0].median * 10
      ) {
        assign('quantity', numeric[0].header);
        assign('unit_price', numeric[1].header);
        inferredFields.push('quantity', 'unit_price');
      }
    }
  }

  return {
    mapping,
    missingRequired: REQUIRED_FIELDS.filter((field) => !mapping[field]),
    unmappedHeaders: headers.filter((h) => !usedHeaders.has(h)),
    inferredFields,
  };
}

/**
 * Validate a user-supplied mapping (from the dashboard mapping step).
 * `raw` is the JSON string sent in the multipart "mapping" field, shaped
 * { canonicalField: fileHeader }. Returns { mapping } on success or
 * { error, missingRequired } describing the first problem.
 */
function parseUserMapping(raw, headers) {
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return { error: 'Column mapping must be valid JSON.' };
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return { error: 'Column mapping must be an object of field to column name.' };
  }

  const knownFields = new Set([...REQUIRED_FIELDS, ...OPTIONAL_FIELDS]);
  const mapping = {};
  const usedHeaders = new Set();

  for (const [field, header] of Object.entries(parsed)) {
    if (!knownFields.has(field)) {
      return { error: `Unknown field in column mapping: ${field}` };
    }
    if (header === null || header === '') continue; // optional field skipped
    if (typeof header !== 'string' || !headers.includes(header)) {
      return { error: `Column "${header}" for ${field} is not in the file.` };
    }
    if (usedHeaders.has(header)) {
      return { error: `Column "${header}" is mapped to more than one field.` };
    }
    mapping[field] = header;
    usedHeaders.add(header);
  }

  const missingRequired = REQUIRED_FIELDS.filter((field) => !mapping[field]);
  if (missingRequired.length > 0) {
    return {
      error: `Column mapping is missing required field(s): ${missingRequired.join(', ')}`,
      missingRequired,
    };
  }
  return { mapping };
}

const MONTHS = {
  jan: '01', feb: '02', mar: '03', apr: '04', may: '05', jun: '06',
  jul: '07', aug: '08', sep: '09', oct: '10', nov: '11', dec: '12',
};

// Exports from billing tools write dates as 03/10/2026 or 03-Oct-2026 as
// often as ISO. Normalize the common shapes to YYYY-MM-DD; anything
// unrecognized is passed through untouched so row validation reports it.
// Day-first is assumed for numeric dates, matching Indian exports.
function normalizeDate(value) {
  const text = String(value ?? '').trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(text)) return text;

  let match = text.match(/^(\d{1,2})[/\-.](\d{1,2})[/\-.](\d{4})$/);
  if (match) {
    const [, day, month, year] = match;
    return `${year}-${month.padStart(2, '0')}-${day.padStart(2, '0')}`;
  }

  match = text.match(/^(\d{1,2})[\s\-]([A-Za-z]{3,9})[\s\-](\d{4})$/);
  if (match && MONTHS[match[2].slice(0, 3).toLowerCase()]) {
    const month = MONTHS[match[2].slice(0, 3).toLowerCase()];
    return `${match[3]}-${month}-${match[1].padStart(2, '0')}`;
  }

  return text;
}

// Prices arrive as "₹1,200.50", discounts as "10%". Strip the decoration
// so numeric validation sees a plain number; leave anything else as is.
function normalizeNumber(value) {
  return String(value ?? '')
    .trim()
    .replace(/[₹$,\s]/g, '')
    .replace(/%$/, '');
}

const STATUS_SYNONYMS = {
  completed: 'completed',
  complete: 'completed',
  delivered: 'completed',
  paid: 'completed',
  cancelled: 'cancelled',
  canceled: 'cancelled',
  cancel: 'cancelled',
  returned: 'returned',
  return: 'returned',
  refunded: 'returned',
};

function normalizeValue(field, value) {
  if (field === 'order_date') return normalizeDate(value);
  if (field === 'quantity' || field === 'unit_price' || field === 'discount_percent') {
    return normalizeNumber(value);
  }
  if (field === 'status') {
    const key = String(value ?? '').trim().toLowerCase();
    return STATUS_SYNONYMS[key] || key;
  }
  return typeof value === 'string' ? value.trim() : value;
}

/**
 * Rewrite parsed rows (keyed by file headers) into canonical rows keyed
 * by field name, using a mapping from detectColumnMapping or
 * parseUserMapping. Unmapped file columns are dropped here; they remain
 * available in the original rows for error reporting.
 */
function applyMapping(rows, mapping) {
  return rows.map((row) => {
    const canonical = {};
    for (const [field, header] of Object.entries(mapping)) {
      canonical[field] = normalizeValue(field, row[header] ?? '');
    }
    return canonical;
  });
}

module.exports = {
  REQUIRED_FIELDS,
  OPTIONAL_FIELDS,
  FIELD_ALIASES,
  normalizeHeader,
  detectColumnMapping,
  parseUserMapping,
  applyMapping,
};
