// Dependency-free auth primitives: scrypt password hashing and HS256 JWTs
// built on node:crypto. Secret comes from JWT_SECRET; when it is absent an
// ephemeral per-process secret is used (tokens die on restart) so the demo
// still works — set JWT_SECRET in production for stable sessions.
const crypto = require('crypto');

let ephemeralSecret = null;
function secret() {
  if (process.env.JWT_SECRET) return process.env.JWT_SECRET;
  // On serverless hosts an ephemeral secret breaks sign-in across
  // instances (the Google OAuth state cookie and session JWTs must
  // verify on whichever instance handles the next request). When Google
  // sign-in is configured, derive a stable secret from the client
  // secret instead. Setting JWT_SECRET explicitly is still preferred.
  if (process.env.GOOGLE_CLIENT_SECRET) {
    return crypto.createHash('sha256')
      .update(`sales-analytics-jwt:${process.env.GOOGLE_CLIENT_SECRET}`)
      .digest('hex');
  }
  if (!ephemeralSecret) {
    ephemeralSecret = crypto.randomBytes(32).toString('hex');
    console.warn('JWT_SECRET is not set; using an ephemeral secret (sessions reset on restart).');
  }
  return ephemeralSecret;
}
const isAuthConfigured = () =>
  Boolean(process.env.JWT_SECRET || process.env.GOOGLE_CLIENT_SECRET);

function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = crypto.scryptSync(password, salt, 64).toString('hex');
  return `scrypt:${salt}:${hash}`;
}
function verifyPassword(password, stored) {
  const parts = String(stored || '').split(':');
  if (parts.length !== 3 || parts[0] !== 'scrypt') return false;
  const candidate = crypto.scryptSync(password, parts[1], 64);
  const expected = Buffer.from(parts[2], 'hex');
  return candidate.length === expected.length && crypto.timingSafeEqual(candidate, expected);
}

const b64url = (buf) => Buffer.from(buf).toString('base64url');
function signToken(payload, expiresInSec = 7 * 24 * 3600) {
  const now = Math.floor(Date.now() / 1000);
  const header = b64url(JSON.stringify({ alg: 'HS256', typ: 'JWT' }));
  const body = b64url(JSON.stringify({ ...payload, iat: now, exp: now + expiresInSec }));
  const sig = crypto.createHmac('sha256', secret()).update(`${header}.${body}`).digest('base64url');
  return `${header}.${body}.${sig}`;
}
function verifyToken(token) {
  const parts = String(token || '').split('.');
  if (parts.length !== 3) return null;
  const [header, body, sig] = parts;
  const expected = crypto.createHmac('sha256', secret()).update(`${header}.${body}`).digest('base64url');
  const a = Buffer.from(sig); const b = Buffer.from(expected);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
  try {
    const payload = JSON.parse(Buffer.from(body, 'base64url').toString('utf8'));
    if (!payload.exp || payload.exp < Math.floor(Date.now() / 1000)) return null;
    return payload;
  } catch { return null; }
}

module.exports = { hashPassword, verifyPassword, signToken, verifyToken, isAuthConfigured };
