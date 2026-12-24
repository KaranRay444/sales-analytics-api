// One-click sample dataset so a first visit is never an empty dashboard.
// Idempotent: sample order ids are fixed (SAMPLE-00001…), so a second load
// reports alreadyLoaded instead of duplicating rows.
const express = require('express');
const { pool, query } = require('../db');
const { generateSampleRows, SAMPLE_FILE_NAME } = require('../utils/sampleData');
const { validateRow } = require('../utils/csvValidator');
const { insertRow, recordRejectedRow } = require('../utils/importRows');

const router = express.Router();

router.get('/status', async (req, res, next) => {
  try {
    const { rows } = await query(
      "SELECT COUNT(*) AS n FROM orders WHERE external_order_id LIKE 'SAMPLE-%'");
    res.json({ loaded: Number(rows[0].n) > 0, sampleOrders: Number(rows[0].n) });
  } catch (err) { next(err); }
});

router.post('/load', async (req, res, next) => {
  const rows = generateSampleRows();
  let client;
  try {
    const existing = await query(
      "SELECT COUNT(*) AS n FROM orders WHERE external_order_id LIKE 'SAMPLE-%'");
    if (Number(existing.rows[0].n) > 0) {
      return res.json({
        alreadyLoaded: true, sampleOrders: Number(existing.rows[0].n),
        message: 'Sample data is already loaded — explore the dashboard below.',
      });
    }
    client = await pool.connect();
    await client.query('BEGIN');
    const batch = await client.query(
      'INSERT INTO import_batches (file_name, total_rows) VALUES ($1, $2) RETURNING id',
      [SAMPLE_FILE_NAME, rows.length]);
    const batchId = batch.rows[0].id;
    let inserted = 0; let rejected = 0;
    for (let i = 0; i < rows.length; i++) {
      const problem = validateRow(rows[i]);
      if (problem) {
        rejected++;
        await recordRejectedRow(client, batchId, i + 2, rows[i], problem);
        continue;
      }
      await client.query('SAVEPOINT import_row');
      try {
        await insertRow(client, batchId, rows[i]);
        await client.query('RELEASE SAVEPOINT import_row');
        inserted++;
      } catch (err) {
        await client.query('ROLLBACK TO SAVEPOINT import_row');
        rejected++;
        await recordRejectedRow(client, batchId, i + 2, rows[i], err.message);
      }
    }
    await client.query(
      "UPDATE import_batches SET inserted_rows=$1, rejected_rows=$2, status='completed' WHERE id=$3",
      [inserted, rejected, batchId]);
    await client.query('COMMIT');
    return res.status(201).json({
      alreadyLoaded: false, batch_id: Number(batchId), file_name: SAMPLE_FILE_NAME,
      total_rows: rows.length, inserted_rows: inserted, rejected_rows: rejected,
      message: `Sample loaded: ${inserted} restaurant sale lines over the last 90 days.`,
    });
  } catch (err) {
    if (client) await client.query('ROLLBACK').catch(() => {});
    return next(err);
  } finally {
    if (client) client.release();
  }
});

module.exports = router;
