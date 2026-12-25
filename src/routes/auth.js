const express = require('express');
const { query } = require('../db');
const { hashPassword, verifyPassword, signToken, isAuthConfigured } = require('../utils/auth');
const { requireAuth } = require('../middleware/auth');
const { isGoogleConfigured } = require('../utils/googleAuth');

const router = express.Router();
const wrap = (fn) => (req, res, next) => fn(req, res, next).catch(next);
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function validateCredentials(body) {
  const email = String(body?.email || '').trim().toLowerCase();
  const password = String(body?.password || '');
  const name = String(body?.name || '').trim().slice(0, 80);
  if (!EMAIL_RE.test(email)) return { error: 'Enter a valid email address.' };
  if (password.length < 8) return { error: 'Password must be at least 8 characters.' };
  if (password.length > 200) return { error: 'Password is too long.' };
  return { email, password, name };
}
const publicUser = (row) => ({
  id: Number(row.id), email: row.email, name: row.name,
  avatar_url: row.avatar_url || null,
});
const issue = (res, status, row) => res.status(status).json({
  token: signToken({ sub: String(row.id), email: row.email, name: row.name }),
  user: publicUser(row),
});

// GET /api/auth/status — lets the UI show sign-in state honestly.
router.get('/status', (req, res) => {
  res.json({
    signedIn: Boolean(req.user),
    user: req.user || null,
    stableSessions: isAuthConfigured(),
    uploadsRequireAuth: true,
    datasetsRequireAuth: true,
    googleEnabled: isGoogleConfigured(),
  });
});

router.post('/register', wrap(async (req, res) => {
  const v = validateCredentials(req.body);
  if (v.error) return res.status(400).json({ error: v.error });
  const existing = await query('SELECT id FROM users WHERE email = $1', [v.email]);
  if (existing.rows.length) {
    return res.status(409).json({ error: 'An account with this email already exists. Sign in instead.' });
  }
  const { rows } = await query(
    'INSERT INTO users (email, name, password_hash) VALUES ($1, $2, $3) RETURNING id, email, name',
    [v.email, v.name || v.email.split('@')[0], hashPassword(v.password)]
  );
  return issue(res, 201, rows[0]);
}));

router.post('/login', wrap(async (req, res) => {
  const v = validateCredentials(req.body);
  if (v.error) return res.status(400).json({ error: v.error });
  const { rows } = await query(
    'SELECT id, email, name, password_hash, avatar_url FROM users WHERE email = $1', [v.email]
  );
  // Same message either way so accounts cannot be enumerated.
  if (!rows.length || !verifyPassword(v.password, rows[0].password_hash)) {
    return res.status(401).json({ error: 'Email or password is incorrect.' });
  }
  return issue(res, 200, rows[0]);
}));

router.get('/me', requireAuth, (req, res) => res.json({ user: req.user }));

module.exports = router;
