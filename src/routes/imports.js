const express = require('express');
const { query } = require('../db');

const router = express.Router();

const wrap = (fn) => (req, res, next) => fn(req, res, next).catch(next);

function batchToJson(row) {
  return {
    id: Number(row.id),
    file_name: row.file_name,
    total_rows: row.total_rows,
    inserted_rows: row.inserted_rows,
    rejected_rows: row.rejected_rows,
    status: row.status,
    created_at: row.created_at,
  };
}

// GET /api/imports — most recent upload batches
router.get(
  '/',
  wrap(async (req, res) => {
    const { rows } = await query(
      `SELECT id, file_name, total_rows, inserted_rows, rejected_rows, status, created_at
       FROM import_batches
       ORDER BY created_at DESC, id DESC
       LIMIT 20`
    );
    res.json(rows.map(batchToJson));
  })
);

// GET /api/imports/:id/errors — rejected rows of one batch, with reasons
router.get(
  '/:id/errors',
  wrap(async (req, res) => {
    const batchId = Number(req.params.id);
    if (!Number.isInteger(batchId) || batchId <= 0) {
      return res.status(400).json({ error: 'Import id must be a positive integer' });
    }

    const batch = await query('SELECT id FROM import_batches WHERE id = $1', [batchId]);
    if (batch.rows.length === 0) {
      return res.status(404).json({ error: `Import batch ${batchId} not found` });
    }

    const { rows } = await query(
      `SELECT row_number, raw_data, error_message
       FROM import_errors
       WHERE import_batch_id = $1
       ORDER BY row_number`,
      [batchId]
    );

    return res.json({ batch_id: batchId, errors: rows });
  })
);

module.exports = router;
