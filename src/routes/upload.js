const express = require('express');
const multer = require('multer');
const { pool } = require('../db');
const { parseCsv, validateRow } = require('../utils/csvValidator');
const {
  REQUIRED_FIELDS,
  OPTIONAL_FIELDS,
  detectColumnMapping,
  parseUserMapping,
  applyMapping,
} = require('../utils/columnMapping');
const { insertRow, recordRejectedRow } = require('../utils/importRows');
const { requireAuth } = require('../middleware/auth');

const router = express.Router();

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 5 * 1024 * 1024 },
  fileFilter: (req, file, cb) => {
    if (!file.originalname.toLowerCase().endsWith('.csv')) {
      const err = new Error('Only .csv files are accepted');
      err.statusCode = 400;
      return cb(err);
    }
    return cb(null, true);
  },
});

// When a required field cannot be matched to a column, the file is not
// rejected outright: the response carries the file's headers and the
// mapping detected so far, so the dashboard can show a mapping step and
// resubmit with an explicit "mapping" form field.
function mappingRequired(res, headers, detected, message) {
  return res.status(400).json({
    error: message,
    code: 'column_mapping_required',
    headers,
    suggested_mapping: detected.mapping,
    missing_required: detected.missingRequired,
    required_fields: REQUIRED_FIELDS,
    optional_fields: OPTIONAL_FIELDS,
    unmapped_headers: detected.unmappedHeaders,
    inferred_fields: detected.inferredFields || [],
  });
}

// POST /api/upload — multipart form-data, file field named "file".
// Column names are matched flexibly (Bill No / Qty / Rate and similar
// aliases map to the canonical fields); when a header matches nothing,
// unambiguous columns are inferred from their values (dates, small
// whole numbers, decimal amounts) and reported in inferred_fields. An optional "mapping" form field
// (JSON: canonical field -> column name in the file) overrides detection,
// which is how the dashboard mapping step resubmits. Valid rows are
// imported; invalid or duplicate rows are stored in import_errors with
// the reason and counted in the response.
router.post('/', requireAuth, upload.single('file'), async (req, res, next) => {
  if (!req.file) {
    return res
      .status(400)
      .json({ error: 'No file received. Send a CSV file in the "file" form field.' });
  }

  const { headers, rows } = parseCsv(req.file.buffer.toString('utf8'));
  if (headers.length === 0) {
    return res.status(400).json({ error: 'The CSV file is empty.' });
  }
  if (rows.length === 0) {
    return res.status(400).json({ error: 'The CSV file contains no data rows.' });
  }

  const detected = detectColumnMapping(headers, rows);
  let mapping = detected.mapping;

  if (req.body && req.body.mapping) {
    const parsed = parseUserMapping(req.body.mapping, headers);
    if (parsed.error) {
      return mappingRequired(res, headers, {
        mapping: detected.mapping,
        missingRequired: parsed.missingRequired || detected.missingRequired,
        unmappedHeaders: detected.unmappedHeaders,
        inferredFields: detected.inferredFields,
      }, parsed.error);
    }
    mapping = parsed.mapping;
  } else if (detected.missingRequired.length > 0) {
    return mappingRequired(
      res,
      headers,
      detected,
      `Could not match required column(s): ${detected.missingRequired.join(', ')}. ` +
        'Choose which column in your file holds each field and import again.'
    );
  }

  const canonicalRows = applyMapping(rows, mapping);

  const client = await pool.connect();
  let inserted = 0;
  let rejected = 0;

  try {
    await client.query('BEGIN');

    const batch = await client.query(
      'INSERT INTO import_batches (file_name, total_rows, owner_id) VALUES ($1, $2, $3) RETURNING id',
      [req.file.originalname, rows.length, req.user.id]
    );
    const batchId = batch.rows[0].id;

    for (let i = 0; i < canonicalRows.length; i++) {
      const row = canonicalRows[i];
      const rowNumber = i + 2; // header is row 1 in the file

      const problem = validateRow(row);
      if (problem) {
        rejected++;
        // Store the row as it appeared in the file, so the reason can be
        // matched against the user's own column names.
        await recordRejectedRow(client, batchId, rowNumber, rows[i], problem);
        continue;
      }

      await client.query('SAVEPOINT import_row');
      try {
        await insertRow(client, batchId, row);
        await client.query('RELEASE SAVEPOINT import_row');
        inserted++;
      } catch (err) {
        await client.query('ROLLBACK TO SAVEPOINT import_row');
        rejected++;
        const message =
          err.code === '23505'
            ? `Duplicate line item: order ${row.order_id} already contains product ${row.product_sku}`
            : err.message;
        await recordRejectedRow(client, batchId, rowNumber, rows[i], message);
      }
    }

    await client.query(
      `UPDATE import_batches
       SET inserted_rows = $1, rejected_rows = $2, status = 'completed'
       WHERE id = $3`,
      [inserted, rejected, batchId]
    );
    await client.query('COMMIT');

    return res.status(201).json({
      batch_id: Number(batchId),
      file_name: req.file.originalname,
      total_rows: rows.length,
      inserted_rows: inserted,
      rejected_rows: rejected,
      column_mapping: mapping,
      inferred_fields: req.body && req.body.mapping ? [] : detected.inferredFields,
    });
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    return next(err);
  } finally {
    client.release();
  }
});

module.exports = router;
