// Generic dataset upload: any CSV / Excel file, every column kept.
//
// Unlike the sales import (fixed columns, validated rows), a dataset
// stores the file as-is: all column names with an inferred type per
// column, and every row whole as JSONB. Nothing is dropped because
// a column name is unknown.

const express = require('express');
const multer = require('multer');
const { pool, query, isDatabaseConfigured } = require('../db');
const {
  parseTableFile,
  tableFileFilter,
  inferColumnTypes,
  MAX_FILE_SIZE,
} = require('../utils/tableParser');

const { requireAuthForDatasets } = require('../middleware/auth');
const { sendCsv } = require('../utils/csvExport');

const router = express.Router();

const MAX_ROWS = 10000;
const MAX_COLUMNS = 200;
const PREVIEW_ROWS = 100;
const INSERT_CHUNK = 500;

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: MAX_FILE_SIZE },
  fileFilter: tableFileFilter,
});

function databaseUnavailable(res) {
  return res.status(503).json({
    error:
      'Database is not available, so datasets cannot be stored or read right now. ' +
      'Check DATABASE_URL and that PostgreSQL is running.',
  });
}

// Datasets need the database; without one, answer a clear 503
// instead of crashing or pretending the upload was saved.
function requireDatabase(req, res, next) {
  if (!isDatabaseConfigured) return databaseUnavailable(res);
  return next();
}

function datasetSummary(row) {
  return {
    id: Number(row.id),
    name: row.name,
    columns: row.columns,
    row_count: row.row_count,
    created_at: row.created_at,
  };
}

// POST /api/datasets/upload — multipart form-data, file field "file"
// (.csv, .xlsx or .xls, max 5 MB). Stores every column and row.
router.post('/upload', requireDatabase, requireAuthForDatasets, upload.single('file'), async (req, res) => {
  if (!req.file) {
    return res.status(400).json({
      error: 'No file received. Send a .csv, .xlsx or .xls file in the "file" form field.',
    });
  }

  let parsed;
  try {
    parsed = parseTableFile(req.file);
  } catch (err) {
    return res.status(err.statusCode || 400).json({ error: err.message });
  }
  if (parsed.headers.length === 0 || parsed.rows.length === 0) {
    return res.status(400).json({ error: 'The file contains no data rows.' });
  }
  if (parsed.headers.length > MAX_COLUMNS) {
    return res.status(400).json({
      error: `Too many columns: ${parsed.headers.length}. Maximum is ${MAX_COLUMNS} columns per dataset.`,
    });
  }
  if (parsed.rows.length > MAX_ROWS) {
    return res.status(400).json({
      error: `Too many rows: ${parsed.rows.length}. Maximum is ${MAX_ROWS} rows per dataset.`,
    });
  }

  const columns = inferColumnTypes(parsed.headers, parsed.rows);
  const name = req.file.originalname;

  let client;
  try {
    client = await pool.connect();
    await client.query('BEGIN');
    const inserted = await client.query(
      'INSERT INTO datasets (name, columns, row_count, owner_id) VALUES ($1, $2, $3, $4) RETURNING id, created_at',
      [name, JSON.stringify(columns), parsed.rows.length, req.user ? req.user.id : null]
    );
    const datasetId = inserted.rows[0].id;

    for (let start = 0; start < parsed.rows.length; start += INSERT_CHUNK) {
      const chunk = parsed.rows.slice(start, start + INSERT_CHUNK);
      const values = [];
      const params = [];
      chunk.forEach((row, i) => {
        const base = i * 3;
        values.push(`($${base + 1}, $${base + 2}, $${base + 3})`);
        params.push(datasetId, start + i + 1, JSON.stringify(row));
      });
      await client.query(
        `INSERT INTO dataset_rows (dataset_id, row_number, data) VALUES ${values.join(', ')}`,
        params
      );
    }
    await client.query('COMMIT');

    return res.status(201).json({
      id: Number(datasetId),
      name,
      columns,
      row_count: parsed.rows.length,
      created_at: inserted.rows[0].created_at,
      preview: parsed.rows.slice(0, PREVIEW_ROWS),
    });
  } catch (err) {
    if (client) await client.query('ROLLBACK').catch(() => {});
    console.error('Dataset upload failed:', err.message);
    return databaseUnavailable(res);
  } finally {
    if (client) client.release();
  }
});

// GET /api/datasets — most recent datasets with their columns.
router.get('/', requireDatabase, async (req, res) => {
  try {
    const result = await query(
      `SELECT id, name, columns, row_count, created_at
       FROM datasets
       WHERE owner_id IS NULL OR owner_id = $1
       ORDER BY created_at DESC, id DESC
       LIMIT 50`,
      [req.user ? req.user.id : -1]
    );
    return res.json(result.rows.map(datasetSummary));
  } catch (err) {
    console.error('Dataset list failed:', err.message);
    return databaseUnavailable(res);
  }
});

// GET /api/datasets/:id — columns plus a preview of the first rows.
router.get('/:id', requireDatabase, async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) {
    return res.status(400).json({ error: 'Dataset id must be a positive number.' });
  }
  try {
    const dataset = await query(
      'SELECT id, name, columns, row_count, created_at FROM datasets WHERE id = $1 AND (owner_id IS NULL OR owner_id = $2)',
      [id, req.user ? req.user.id : -1]
    );
    if (dataset.rows.length === 0) {
      return res.status(404).json({ error: `Dataset ${id} not found.` });
    }
    const rows = await query(
      `SELECT data FROM dataset_rows
       WHERE dataset_id = $1
       ORDER BY row_number
       LIMIT $2`,
      [id, PREVIEW_ROWS]
    );
    return res.json({
      ...datasetSummary(dataset.rows[0]),
      preview: rows.rows.map((row) => row.data),
    });
  } catch (err) {
    console.error('Dataset read failed:', err.message);
    return databaseUnavailable(res);
  }
});

// GET /api/datasets/:id/export.csv — download the full dataset as CSV.
router.get('/:id/export.csv', requireDatabase, async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) {
    return res.status(400).json({ error: 'Dataset id must be a positive number.' });
  }
  try {
    const dataset = await query(
      'SELECT id, name, columns FROM datasets WHERE id = $1 AND (owner_id IS NULL OR owner_id = $2)',
      [id, req.user ? req.user.id : -1]
    );
    if (dataset.rows.length === 0) {
      return res.status(404).json({ error: `Dataset ${id} not found.` });
    }
    const rows = await query(
      'SELECT data FROM dataset_rows WHERE dataset_id = $1 ORDER BY row_number LIMIT 10000',
      [id]
    );
    const headers = (dataset.rows[0].columns || []).map((c) => c.name);
    const safeName = String(dataset.rows[0].name || `dataset-${id}`).replace(/[^a-zA-Z0-9._-]+/g, '_');
    return sendCsv(res, safeName.endsWith('.csv') ? safeName : `${safeName}.csv`,
      headers, rows.rows.map((r) => r.data));
  } catch (err) {
    console.error('Dataset export failed:', err.message);
    return databaseUnavailable(res);
  }
});

module.exports = router;
module.exports.MAX_ROWS = MAX_ROWS;
module.exports.MAX_COLUMNS = MAX_COLUMNS;
module.exports.PREVIEW_ROWS = PREVIEW_ROWS;
