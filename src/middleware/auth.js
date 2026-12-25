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
    return res.status(401).json({
      error: 'Please sign in to upload your own file. The sample data and dashboard work without an account.',
      code: 'auth_required',
    });
  }
  return next();
}

// Uploads (sales import + saved datasets) always require sign-in, so a
// user's files are private to their account. The sample dataset, the
// dashboard, insights, ask and the discrepancy checker stay public.
function requireAuthForDatasets(req, res, next) {
  return requireAuth(req, res, next);
}

module.exports = { optionalAuth, requireAuth, requireAuthForDatasets };
