const express = require('express');
const multer = require('multer');
const { pool } = require('../db');
const { parseCsv, validateHeaders, validateRow } = require('../utils/csvValidator');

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

async function recordRejectedRow(client, batchId, rowNumber, row, message) {
  await client.query(
    `INSERT INTO import_errors (import_batch_id, row_number, raw_data, error_message)
     VALUES ($1, $2, $3, $4)`,
    [batchId, rowNumber, JSON.stringify(row), message]
  );
}

// Insert one validated row, creating the category, product and customer
// records on first sight. Runs inside a savepoint (see caller) so a
// failure rejects only this row instead of the whole file.
async function insertRow(client, batchId, row) {
  const category = await client.query(
    `INSERT INTO categories (name) VALUES ($1)
     ON CONFLICT (name) DO UPDATE SET name = EXCLUDED.name
     RETURNING id`,
    [row.category || 'Uncategorized']
  );

  const product = await client.query(
    `INSERT INTO products (sku, name, category_id, unit_price)
     VALUES ($1, $2, $3, $4)
     ON CONFLICT (sku) DO UPDATE
       SET name = EXCLUDED.name, category_id = EXCLUDED.category_id,
           unit_price = EXCLUDED.unit_price, updated_at = NOW()
     RETURNING id`,
    [row.product_sku, row.product_name || row.product_sku, category.rows[0].id, row.unit_price]
  );

  const customer = await client.query(
    `INSERT INTO customers (external_customer_id, name, city, state)
     VALUES ($1, $2, $3, $4)
     ON CONFLICT (external_customer_id) DO UPDATE
       SET name = EXCLUDED.name, city = EXCLUDED.city, state = EXCLUDED.state
     RETURNING id`,
    [row.customer_id, row.customer_name || row.customer_id, row.city || null, row.state || null]
  );

  const order = await client.query(
    `INSERT INTO orders (external_order_id, customer_id, order_date, status, import_batch_id)
     VALUES ($1, $2, $3, $4, $5)
     ON CONFLICT (external_order_id) DO UPDATE SET status = EXCLUDED.status
     RETURNING id`,
    [
      row.order_id,
      customer.rows[0].id,
      row.order_date,
      (row.status || 'completed').toLowerCase(),
      batchId,
    ]
  );

  await client.query(
    `INSERT INTO order_items (order_id, product_id, quantity, unit_price, discount_percent)
     VALUES ($1, $2, $3, $4, $5)`,
    [order.rows[0].id, product.rows[0].id, row.quantity, row.unit_price, row.discount_percent || 0]
  );
}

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
