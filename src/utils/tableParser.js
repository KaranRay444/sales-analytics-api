// Shared CSV / Excel table parsing.
//
// Every uploaded table (discrepancy reports and generic datasets)
// goes through here so both features behave the same: .csv, .xlsx
// and .xls are accepted, the first sheet is read, and ALL columns
// are preserved — blank headers are renamed column_N, duplicate
// headers are suffixed, and no column is dropped just because its
// name is unknown. Trailing columns that are completely empty
// (header and every value) are not real columns and are trimmed;
// interior blank columns are kept.
//
// Values keep their natural type where the format has one: Excel
// numbers stay numbers, Excel dates become ISO date strings, blank
// cells become null.

const XLSX = require('@e965/xlsx');
const { parseCsvRecords } = require('./csvValidator');

const SUPPORTED_EXTENSIONS = ['.csv', '.xlsx', '.xls'];
const MAX_FILE_SIZE = 5 * 1024 * 1024;

// .xlsx is a zip archive; legacy .xls is an OLE compound file.
const ZIP_MAGIC = [0x50, 0x4b, 0x03, 0x04];
const OLE_MAGIC = [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1];

function fileExtension(name) {
  const match = String(name || '').toLowerCase().match(/\.[^.]+$/);
  return match ? match[0] : '';
}

function isSupportedTableFile(name) {
  return SUPPORTED_EXTENSIONS.includes(fileExtension(name));
}

// Multer fileFilter shared by the table-upload routes.
function tableFileFilter(req, file, cb) {
  if (!isSupportedTableFile(file.originalname)) {
    const err = new Error('Only .csv, .xlsx and .xls files are accepted');
    err.statusCode = 400;
    return cb(err);
  }
  return cb(null, true);
}

function badFile(message) {
  const err = new Error(message);
  err.statusCode = 400;
  return err;
}

function hasMagic(buffer, magic) {
  return (
    buffer.length >= magic.length &&
    magic.every((byte, i) => buffer[i] === byte)
  );
}

function isBlankCell(value) {
  return (
    value === null ||
    value === undefined ||
    (typeof value === 'string' && value.trim() === '')
  );
}

// Excel dates arrive as Date objects; store/compare them as ISO
// strings (date only when the time is exactly midnight UTC).
function normalizeCell(value) {
  if (value === undefined || value === null) return null;
  if (value instanceof Date) {
    if (Number.isNaN(value.getTime())) return null;
    const iso = value.toISOString();
    return iso.endsWith('T00:00:00.000Z') ? iso.slice(0, 10) : iso;
  }
  if (typeof value === 'string' && value.trim() === '') return null;
  return value;
}

function headerText(value) {
  const normalized = normalizeCell(value);
  if (normalized === null) return '';
  return String(normalized).trim();
}

/**
 * Turn raw header cells into unique column names without dropping
 * any: blank -> column_N, duplicates -> name_2, name_3, ...
 */
function normalizeHeaders(rawHeaders) {
  const used = new Set();
  return rawHeaders.map((raw, i) => {
    let name = headerText(raw) || `column_${i + 1}`;
    if (used.has(name)) {
      let suffix = 2;
      while (used.has(`${name}_${suffix}`)) suffix++;
      name = `${name}_${suffix}`;
    }
    used.add(name);
    return name;
  });
}

// Records are arrays of cells; the first non-blank record is the
// header row. Width is the last column that has a header or any
// value, so formatted-but-empty Excel columns do not inflate it.
function recordsToTable(records) {
  const nonBlank = records.filter(
    (record) => Array.isArray(record) && record.some((cell) => !isBlankCell(cell))
  );
  if (nonBlank.length === 0) return { headers: [], rows: [] };

  let width = 0;
  for (const record of nonBlank) {
    for (let i = record.length - 1; i >= 0; i--) {
      if (!isBlankCell(record[i])) {
        width = Math.max(width, i + 1);
        break;
      }
    }
  }

  const headers = normalizeHeaders(nonBlank[0].slice(0, width));
  const rows = nonBlank.slice(1).map((record) =>
    Object.fromEntries(
      headers.map((header, i) => [header, normalizeCell(record[i])])
    )
  );
  return { headers, rows };
}

function parseCsvBuffer(buffer, name) {
  if (hasMagic(buffer, ZIP_MAGIC) || hasMagic(buffer, OLE_MAGIC)) {
    throw badFile(
      `"${name}" looks like an Excel file but has a .csv name. Rename it to .xlsx/.xls or export it as CSV.`
    );
  }
  // NUL bytes mean this is not text, whatever the extension says.
  if (buffer.subarray(0, 8192).includes(0)) {
    throw badFile(`"${name}" is not a readable CSV file.`);
  }
  return recordsToTable(parseCsvRecords(buffer.toString('utf8')));
}

function parseExcelBuffer(buffer, name, extension) {
  const expected = extension === '.xlsx' ? ZIP_MAGIC : OLE_MAGIC;
  if (!hasMagic(buffer, expected)) {
    throw badFile(
      `"${name}" does not look like a valid ${extension} file — it may be corrupt or renamed from another format.`
    );
  }
  let workbook;
  try {
    workbook = XLSX.read(buffer, { type: 'buffer', cellDates: true });
  } catch {
    throw badFile(`"${name}" could not be read as an Excel file — it may be corrupt.`);
  }
  const sheetName = workbook.SheetNames && workbook.SheetNames[0];
  if (!sheetName) {
    throw badFile(`"${name}" contains no sheets.`);
  }
  const records = XLSX.utils.sheet_to_json(workbook.Sheets[sheetName], {
    header: 1,
    raw: true,
    defval: null,
    blankrows: true,
  });
  return recordsToTable(records);
}

/**
 * Parse an uploaded file ({ originalname, buffer } from multer)
 * into { headers, rows, format } with every column preserved.
 * Throws an Error with statusCode 400 for unsupported, mismatched
 * or corrupt files.
 */
function parseTableFile(file) {
  const name = file.originalname || 'upload';
  const extension = fileExtension(name);
  if (!SUPPORTED_EXTENSIONS.includes(extension)) {
    throw badFile('Only .csv, .xlsx and .xls files are accepted');
  }
  if (!file.buffer || file.buffer.length === 0) {
    throw badFile(`"${name}" is empty.`);
  }
  const table =
    extension === '.csv'
      ? parseCsvBuffer(file.buffer, name)
      : parseExcelBuffer(file.buffer, name, extension);
  return { ...table, format: extension.slice(1) };
}

const NUMERIC_TEXT = /^[+-]?(\d{1,3}(,\d{2,3})+|\d+)(\.\d+)?%?$/;
const CURRENCY_TEXT = /^[₹$€£]\s*[+-]?[\d,]+(\.\d+)?$/;

function looksNumeric(value) {
  if (typeof value === 'number') return Number.isFinite(value);
  if (typeof value !== 'string') return false;
  const text = value.trim();
  return NUMERIC_TEXT.test(text) || CURRENCY_TEXT.test(text) || /^\(.*\)$/.test(text);
}

function looksLikeDate(value) {
  if (value instanceof Date) return !Number.isNaN(value.getTime());
  if (typeof value !== 'string') return false;
  const text = value.trim();
  if (/^\d{4}-\d{2}-\d{2}([T ]\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:?\d{2})?)?$/.test(text)) {
    return !Number.isNaN(new Date(text).getTime());
  }
  const match = text.match(/^(\d{1,2})[/-](\d{1,2})[/-](\d{4})$/);
  if (match) {
    const [, day, month, year] = match.map(Number);
    return day >= 1 && day <= 31 && month >= 1 && month <= 12 && year > 1900;
  }
  return false;
}

/**
 * Infer a type per column from its values: "number" when every
 * non-blank value is numeric, "date" when every one is a date,
 * otherwise "text" (including empty columns).
 */
function inferColumnTypes(headers, rows) {
  return headers.map((name) => {
    const values = rows
      .map((row) => row[name])
      .filter((value) => !isBlankCell(value));
    let type = 'text';
    if (values.length > 0 && values.every(looksNumeric)) type = 'number';
    else if (values.length > 0 && values.every(looksLikeDate)) type = 'date';
    return { name, type };
  });
}

module.exports = {
  SUPPORTED_EXTENSIONS,
  MAX_FILE_SIZE,
  isSupportedTableFile,
  tableFileFilter,
  parseTableFile,
  normalizeHeaders,
  inferColumnTypes,
};
