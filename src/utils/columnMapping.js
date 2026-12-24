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

/**
 * Detect which file header feeds each canonical field.
 * Returns { mapping, missingRequired, unmappedHeaders } where mapping is
 * { canonicalField: fileHeader }. A header is never assigned to two
 * fields and a field is never assigned twice.
 */
function detectColumnMapping(headers) {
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

  return {
    mapping,
    missingRequired: REQUIRED_FIELDS.filter((field) => !mapping[field]),
    unmappedHeaders: headers.filter((h) => !usedHeaders.has(h)),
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
