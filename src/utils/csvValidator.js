// CSV parsing and row validation for sales imports.
//
// The parser is intentionally small and dependency-free: it handles quoted
// fields, escaped quotes (""), CRLF line endings and a UTF-8 BOM, which
// covers what spreadsheet exports actually produce.

const REQUIRED_COLUMNS = [
  'order_id',
  'order_date',
  'customer_id',
  'product_sku',
  'quantity',
  'unit_price',
];

const ORDER_STATUSES = ['completed', 'cancelled', 'returned'];

/**
 * Parse CSV text into headers and row objects.
 * Returns { headers: string[], rows: object[] } where each row is keyed
 * by header name. Blank lines are ignored.
 */
function parseCsvRecords(text) {
  const clean = text.replace(/^\uFEFF/, '');
  const records = [];
  let record = [];
  let field = '';
  let inQuotes = false;

  for (let i = 0; i < clean.length; i++) {
    const ch = clean[i];
    const next = clean[i + 1];

    if (inQuotes) {
      if (ch === '"' && next === '"') {
        field += '"';
        i++;
      } else if (ch === '"') {
        inQuotes = false;
      } else {
        field += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      record.push(field.trim());
      field = '';
    } else if (ch === '\n') {
      record.push(field.trim());
      records.push(record);
      record = [];
      field = '';
    } else if (ch !== '\r') {
      field += ch;
    }
  }
  if (field.length > 0 || record.length > 0) {
    record.push(field.trim());
    records.push(record);
  }

  return records.filter((r) => r.some((value) => value !== ''));
}

function parseCsv(text) {
  const nonEmpty = parseCsvRecords(text);
  if (nonEmpty.length === 0) return { headers: [], rows: [] };

  const [headers, ...data] = nonEmpty;
  const rows = data.map((values) =>
    Object.fromEntries(headers.map((header, i) => [header, values[i] ?? '']))
  );
  return { headers, rows };
}

/**
 * Check that all required columns are present in the header row.
 * Returns an error message string, or null when the headers are fine.
 */
function validateHeaders(headers) {
  const missing = REQUIRED_COLUMNS.filter((column) => !headers.includes(column));
  if (missing.length > 0) {
    return `Missing required column(s): ${missing.join(', ')}`;
  }
  return null;
}

function isValidDateString(value) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

/**
 * Validate one parsed row. Returns an error message string describing the
 * first problem found, or null when the row is valid.
 */
function validateRow(row) {
  for (const column of REQUIRED_COLUMNS) {
    if (!row[column]) return `${column} is required`;
  }

  if (!isValidDateString(row.order_date)) {
    return 'order_date must be a valid date in YYYY-MM-DD format';
  }
  if (new Date(`${row.order_date}T00:00:00Z`) > new Date()) {
    return 'order_date cannot be in the future';
  }

  const quantity = Number(row.quantity);
  if (!Number.isInteger(quantity) || quantity <= 0) {
    return 'quantity must be a positive integer';
  }

  const unitPrice = Number(row.unit_price);
  if (Number.isNaN(unitPrice) || unitPrice < 0) {
    return 'unit_price must be a non-negative number';
  }

  const discount = Number(row.discount_percent || 0);
  if (Number.isNaN(discount) || discount < 0 || discount > 100) {
    return 'discount_percent must be between 0 and 100';
  }

  if (row.status && !ORDER_STATUSES.includes(row.status.toLowerCase())) {
    return `status must be one of: ${ORDER_STATUSES.join(', ')}`;
  }

  return null;
}

module.exports = {
  parseCsv,
  parseCsvRecords,
  validateHeaders,
  validateRow,
  isValidDateString,
  REQUIRED_COLUMNS,
  ORDER_STATUSES,
};
