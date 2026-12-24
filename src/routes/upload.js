const express = require('express');
const multer = require('multer');
const { pool } = require('../db');
const { parseCsv, validateHeaders, validateRow } = require('../utils/csvValidator');
const { insertRow, recordRejectedRow } = require('../utils/importRows');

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

// POST /api/upload — multipart form-data, file field named "file".
// Valid rows are imported; invalid or duplicate rows are stored in
// import_errors with the reason and counted in the response.
router.post('/', upload.single('file'), async (req, res, next) => {
  if (!req.file) {
    return res
      .status(400)
      .json({ error: 'No file received. Send a CSV file in the "file" form field.' });
  }

  const { headers, rows } = parseCsv(req.file.buffer.toString('utf8'));

  const headerError = validateHeaders(headers);
  if (headerError) {
    return res.status(400).json({ error: headerError });
  }
  if (rows.length === 0) {
    return res.status(400).json({ error: 'The CSV file contains no data rows.' });
  }

  const client = await pool.connect();
  let inserted = 0;
  let rejected = 0;

  try {
    await client.query('BEGIN');

    const batch = await client.query(
      'INSERT INTO import_batches (file_name, total_rows) VALUES ($1, $2) RETURNING id',
      [req.file.originalname, rows.length]
    );
    const batchId = batch.rows[0].id;

    for (let i = 0; i < rows.length; i++) {
      const row = rows[i];
      const rowNumber = i + 2; // header is row 1 in the file

      const problem = validateRow(row);
      if (problem) {
        rejected++;
        await recordRejectedRow(client, batchId, rowNumber, row, problem);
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
        await recordRejectedRow(client, batchId, rowNumber, row, message);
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
    });
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    return next(err);
  } finally {
    client.release();
  }
});

module.exports = router;
