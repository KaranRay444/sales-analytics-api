const { verifyToken } = require('../utils/auth');

// Attaches req.user when a valid Bearer token is present; never rejects.
// Demo/sample flows stay frictionless for anonymous visitors.
function optionalAuth(req, res, next) {
  const header = req.get('authorization') || '';
  const token = header.startsWith('Bearer ') ? header.slice(7) : null;
  const payload = token ? verifyToken(token) : null;
  req.user = payload ? { id: Number(payload.sub), email: payload.email, name: payload.name } : null;
  next();
}

function requireAuth(req, res, next) {
  if (!req.user) {
    return res.status(401).json({ error: 'Please sign in to do that.' });
  }
  return next();
}

// Saved datasets are open in the public demo by default. Set
// REQUIRE_AUTH_FOR_DATASETS=true to require sign-in for dataset writes.
function requireAuthForDatasets(req, res, next) {
  if (process.env.REQUIRE_AUTH_FOR_DATASETS === 'true') return requireAuth(req, res, next);
  return next();
}

module.exports = { optionalAuth, requireAuth, requireAuthForDatasets };
