const path = require('path');
const express = require('express');
const { query, ensureSchema } = require('./db');
const uploadRouter = require('./routes/upload');
const analyticsRouter = require('./routes/analytics');
const importsRouter = require('./routes/imports');
const discrepancyRouter = require('./routes/discrepancy');
const datasetsRouter = require('./routes/datasets');
const errorHandler = require('./middleware/errorHandler');

const app = express();

app.use(express.json());

// On serverless hosts there is no separate migration step, so the schema
// is created on the first request. ensureSchema caches its promise, which
// makes this a no-op for every request after the first.
app.use(async (req, res, next) => {
  try {
    await ensureSchema();
    next();
  } catch (err) {
    next(err);
  }
});
app.use(express.static(path.join(__dirname, '..', 'public')));

// Liveness + database connectivity check, used by hosting platforms.
app.get('/health', async (req, res) => {
  try {
    await query('SELECT 1');
    res.json({ status: 'ok', database: 'connected' });
  } catch {
    res.status(503).json({ status: 'error', database: 'not connected' });
  }
});

app.use('/api/upload', uploadRouter);
app.use('/api/imports', importsRouter);
app.use('/api/discrepancy', discrepancyRouter);
app.use('/api/datasets', datasetsRouter);
app.use('/api', analyticsRouter);

app.use('/api', (req, res) => {
  res.status(404).json({ error: `Route not found: ${req.method} ${req.originalUrl}` });
});

app.use(errorHandler);

module.exports = app;
