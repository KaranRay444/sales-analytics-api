const path = require('path');
const express = require('express');
const { query, ensureSchema } = require('./db');
const uploadRouter = require('./routes/upload');
const analyticsRouter = require('./routes/analytics');
const importsRouter = require('./routes/imports');
const discrepancyRouter = require('./routes/discrepancy');
const datasetsRouter = require('./routes/datasets');
const authRouter = require('./routes/auth');
const googleRouter = require('./routes/google');
const insightsRouter = require('./routes/insights');
const sampleRouter = require('./routes/sample');
const askRouter = require('./routes/ask');
const docsRouter = require('./routes/docs');
const errorHandler = require('./middleware/errorHandler');
const rateLimit = require('./middleware/rateLimit');
const requestLogger = require('./middleware/requestLogger');
const { optionalAuth } = require('./middleware/auth');

const app = express();

app.disable('x-powered-by');
app.set('trust proxy', 1);
// First middleware, so even body-parse failures get an id and a log
// line. REQUEST_LOG=off silences the log lines (ids still assigned);
// tests stay quiet by default.
app.use(requestLogger({
  enabled: process.env.REQUEST_LOG !== 'off' && process.env.NODE_ENV !== 'test',
}));
app.use((req, res, next) => {
  res.set({
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'DENY',
    'Referrer-Policy': 'same-origin',
    'Permissions-Policy': 'camera=(), microphone=(), geolocation=()',
  });
  next();
});
app.use(express.json({ limit: '100kb' }));
app.use(optionalAuth);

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

const apiLimiter = rateLimit({ windowMs: 15 * 60 * 1000, max: 600 });
const uploadLimiter = rateLimit({
  windowMs: 15 * 60 * 1000, max: 60,
  message: 'Too many uploads. Please wait a few minutes and try again.',
});
const authLimiter = rateLimit({
  windowMs: 15 * 60 * 1000, max: 40,
  message: 'Too many sign-in attempts. Please wait a few minutes and try again.',
});
app.use('/api', apiLimiter);
app.use('/api/auth', authLimiter, authRouter);
// Browser redirect flow for "Continue with Google" (not under /api:
// Google redirects the user's browser here).
app.use('/auth', authLimiter, googleRouter);
app.use('/api/upload', uploadLimiter, uploadRouter);
app.use('/api/imports', importsRouter);
app.use('/api/discrepancy', uploadLimiter, discrepancyRouter);
app.use('/api/datasets', datasetsRouter);
app.use('/api/sample', uploadLimiter, sampleRouter);
app.use('/api/ask', rateLimit({ windowMs: 15 * 60 * 1000, max: 60 }), askRouter);
app.use('/api', docsRouter);
app.use('/api', insightsRouter);
app.use('/api', analyticsRouter);

app.use('/api', (req, res) => {
  res.status(404).json({ error: `Route not found: ${req.method} ${req.originalUrl}` });
});

app.use(errorHandler);

module.exports = app;
