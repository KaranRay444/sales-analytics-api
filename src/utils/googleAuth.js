// "Continue with Google" — OAuth 2.0 authorization-code flow, server-side,
// with state (CSRF) + PKCE, and id_token signature verification against
// Google's JWKS. Dependency-free (node:crypto + global fetch), like the
// rest of the auth code. Configured purely from the environment:
//
//   GOOGLE_CLIENT_ID / GOOGLE_CLIENT_SECRET   (Google Cloud Console)
//   GOOGLE_REDIRECT_URI                       (optional; derived from the
//                                              request origin when unset)
//
// When the client id/secret are absent the feature is simply off: the UI
// hides the button and /auth/google redirects back with a clean error.
// Email/password auth is untouched either way.
const crypto = require('crypto');
const { signToken, verifyToken } = require('./auth');

const GOOGLE_AUTH_URL = 'https://accounts.google.com/o/oauth2/v2/auth';
const GOOGLE_TOKEN_URL = 'https://oauth2.googleapis.com/token';
const GOOGLE_JWKS_URL = 'https://www.googleapis.com/oauth2/v3/certs';
const GOOGLE_ISSUERS = ['accounts.google.com', 'https://accounts.google.com'];
const STATE_COOKIE = 'sa_google_oauth';
const STATE_TTL_SEC = 10 * 60;

function googleConfig() {
  const clientId = process.env.GOOGLE_CLIENT_ID || '';
  const clientSecret = process.env.GOOGLE_CLIENT_SECRET || '';
  return {
    clientId,
    clientSecret,
    redirectUri: process.env.GOOGLE_REDIRECT_URI || '',
    configured: Boolean(clientId && clientSecret),
  };
}
const isGoogleConfigured = () => googleConfig().configured;

// The redirect URI registered in Google Cloud Console must match exactly.
// Prefer the explicit env value; otherwise derive it from the request
// origin so local dev (http://localhost:3000/...) works with no config.
function resolveRedirectUri(req) {
  const { redirectUri } = googleConfig();
  if (redirectUri) return redirectUri;
  const proto = req.protocol || 'http';
  const host = req.get ? req.get('host') : req.headers && req.headers.host;
  return `${proto}://${host}/auth/google/callback`;
}

const randomToken = () => crypto.randomBytes(32).toString('base64url');
const pkceChallenge = (verifier) =>
  crypto.createHash('sha256').update(verifier).digest('base64url');

function buildAuthorizationUrl({ redirectUri, state, codeChallenge }) {
  const { clientId } = googleConfig();
  const params = new URLSearchParams({
    client_id: clientId,
    redirect_uri: redirectUri,
    response_type: 'code',
    scope: 'openid email profile',
    state,
    code_challenge: codeChallenge,
    code_challenge_method: 'S256',
    // Always let the user pick the account — customers may share a device.
    prompt: 'select_account',
  });
  return `${GOOGLE_AUTH_URL}?${params.toString()}`;
}

// State + PKCE verifier travel in a short-lived, httpOnly, HMAC-signed
// cookie (signed with the same secret as session JWTs). No server-side
// session store is needed, which keeps this working on serverless hosts.
function createStateCookieValue() {
  const state = randomToken();
  const codeVerifier = randomToken();
  const value = signToken(
    { purpose: 'google_oauth', state, code_verifier: codeVerifier },
    STATE_TTL_SEC
  );
  return { state, codeVerifier, value };
}

function readStateCookie(req) {
  const header = (req.get && req.get('cookie')) || req.headers?.cookie || '';
  for (const part of String(header).split(';')) {
    const eq = part.indexOf('=');
    if (eq === -1) continue;
    if (part.slice(0, eq).trim() === STATE_COOKIE) {
      const payload = verifyToken(decodeURIComponent(part.slice(eq + 1).trim()));
      if (payload && payload.purpose === 'google_oauth' && payload.state) return payload;
      return null;
    }
  }
  return null;
}

function stateCookieHeader(value, req) {
  const secure = (req.protocol === 'https') ? '; Secure' : '';
  return `${STATE_COOKIE}=${encodeURIComponent(value)}; Path=/auth/google; ` +
    `Max-Age=${STATE_TTL_SEC}; HttpOnly; SameSite=Lax${secure}`;
}
function clearStateCookieHeader(req) {
  const secure = (req.protocol === 'https') ? '; Secure' : '';
  return `${STATE_COOKIE}=; Path=/auth/google; Max-Age=0; HttpOnly; SameSite=Lax${secure}`;
}

function timingSafeEqualStr(a, b) {
  const ba = Buffer.from(String(a || ''));
  const bb = Buffer.from(String(b || ''));
  return ba.length === bb.length && ba.length > 0 && crypto.timingSafeEqual(ba, bb);
}

async function exchangeCodeForTokens({ code, codeVerifier, redirectUri, fetchImpl = fetch }) {
  const { clientId, clientSecret } = googleConfig();
  const res = await fetchImpl(GOOGLE_TOKEN_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      code,
      client_id: clientId,
      client_secret: clientSecret,
      redirect_uri: redirectUri,
      grant_type: 'authorization_code',
      code_verifier: codeVerifier,
    }).toString(),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || !data.id_token) {
    const err = new Error('Google sign-in failed while exchanging the code. Please try again.');
    err.code = 'google_exchange_failed';
    throw err;
  }
  return data;
}

// JWKS cache: Google rotates keys rarely; cache for an hour and refetch
// once if an unknown kid shows up.
let jwksCache = { keys: null, fetchedAt: 0 };
async function fetchJwks(fetchImpl, force = false) {
  const fresh = jwksCache.keys && Date.now() - jwksCache.fetchedAt < 60 * 60 * 1000;
  if (fresh && !force) return jwksCache.keys;
  const res = await fetchImpl(GOOGLE_JWKS_URL);
  if (!res.ok) throw new Error('Could not fetch Google signing keys.');
  const data = await res.json();
  jwksCache = { keys: data.keys || [], fetchedAt: Date.now() };
  return jwksCache.keys;
}

// Verify an RS256 id_token properly: signature against Google's JWKS,
// issuer, audience (our client id) and expiry. Returns the claims.
async function verifyGoogleIdToken(idToken, { fetchImpl = fetch } = {}) {
  const fail = () => {
    const err = new Error('Google sign-in could not be verified. Please try again.');
    err.code = 'google_token_invalid';
    return err;
  };
  const parts = String(idToken || '').split('.');
  if (parts.length !== 3) throw fail();
  const [headerB64, payloadB64, signatureB64] = parts;
  let header; let claims;
  try {
    header = JSON.parse(Buffer.from(headerB64, 'base64url').toString('utf8'));
    claims = JSON.parse(Buffer.from(payloadB64, 'base64url').toString('utf8'));
  } catch { throw fail(); }
  if (header.alg !== 'RS256' || !header.kid) throw fail();

  let keys = await fetchJwks(fetchImpl);
  let jwk = keys.find((k) => k.kid === header.kid);
  if (!jwk) {
    keys = await fetchJwks(fetchImpl, true);
    jwk = keys.find((k) => k.kid === header.kid);
  }
  if (!jwk) throw fail();

  const publicKey = crypto.createPublicKey({ key: jwk, format: 'jwk' });
  const valid = crypto.verify(
    'RSA-SHA256',
    Buffer.from(`${headerB64}.${payloadB64}`),
    publicKey,
    Buffer.from(signatureB64, 'base64url')
  );
  if (!valid) throw fail();

  const { clientId } = googleConfig();
  if (!GOOGLE_ISSUERS.includes(claims.iss)) throw fail();
  if (claims.aud !== clientId) throw fail();
  if (!claims.exp || claims.exp < Math.floor(Date.now() / 1000)) throw fail();
  if (!claims.sub || !claims.email) throw fail();
  return claims;
}

// Map verified Google claims to a local account:
//   1. same Google account (sub)  -> that account, refresh name/avatar
//   2. same verified email        -> link Google to the existing account
//   3. otherwise                  -> create a new account (no password)
// An unverified Google email is never linked or registered: anyone could
// put someone else's address on an unverified account.
async function findOrCreateGoogleUser(queryFn, claims) {
  const email = String(claims.email || '').trim().toLowerCase();
  const emailVerified = claims.email_verified === true || claims.email_verified === 'true';
  if (!emailVerified) {
    const err = new Error(
      'Your Google email is not verified, so it cannot be used to sign in here. ' +
      'Verify it with Google, or sign in with email and password.'
    );
    err.code = 'google_email_unverified';
    throw err;
  }
  const sub = String(claims.sub);
  const name = String(claims.name || '').trim().slice(0, 80) || email.split('@')[0];
  const avatarUrl = claims.picture ? String(claims.picture).slice(0, 500) : null;

  const bySub = await queryFn(
    'SELECT id, email, name, avatar_url FROM users WHERE google_sub = $1', [sub]
  );
  if (bySub.rows.length) {
    const { rows } = await queryFn(
      `UPDATE users SET name = $2, avatar_url = COALESCE($3, avatar_url)
       WHERE id = $1 RETURNING id, email, name, avatar_url`,
      [bySub.rows[0].id, name, avatarUrl]
    );
    return { user: rows[0], created: false, linked: false };
  }

  const byEmail = await queryFn(
    'SELECT id, email, name, avatar_url, google_sub FROM users WHERE email = $1', [email]
  );
  if (byEmail.rows.length) {
    const existing = byEmail.rows[0];
    if (existing.google_sub && existing.google_sub !== sub) {
      const err = new Error(
        'This email is already linked to a different Google account. ' +
        'Sign in with email and password instead.'
      );
      err.code = 'google_link_conflict';
      throw err;
    }
    const { rows } = await queryFn(
      `UPDATE users SET google_sub = $2, avatar_url = COALESCE($3, avatar_url)
       WHERE id = $1 RETURNING id, email, name, avatar_url`,
      [existing.id, sub, avatarUrl]
    );
    return { user: rows[0], created: false, linked: true };
  }

  try {
    const { rows } = await queryFn(
      `INSERT INTO users (email, name, password_hash, google_sub, avatar_url)
       VALUES ($1, $2, NULL, $3, $4) RETURNING id, email, name, avatar_url`,
      [email, name, sub, avatarUrl]
    );
    return { user: rows[0], created: true, linked: false };
  } catch (err) {
    // Concurrent first sign-ins can race the unique email/sub indexes;
    // the loser simply reads back the account the winner created.
    if (err.code !== '23505') throw err;
    const retry = await queryFn(
      'SELECT id, email, name, avatar_url FROM users WHERE google_sub = $1 OR email = $2',
      [sub, email]
    );
    if (!retry.rows.length) throw err;
    return { user: retry.rows[0], created: false, linked: false };
  }
}

module.exports = {
  GOOGLE_AUTH_URL,
  GOOGLE_TOKEN_URL,
  GOOGLE_JWKS_URL,
  STATE_COOKIE,
  googleConfig,
  isGoogleConfigured,
  resolveRedirectUri,
  buildAuthorizationUrl,
  createStateCookieValue,
  readStateCookie,
  stateCookieHeader,
  clearStateCookieHeader,
  timingSafeEqualStr,
  pkceChallenge,
  exchangeCodeForTokens,
  verifyGoogleIdToken,
  findOrCreateGoogleUser,
  // Test hook: drop the cached JWKS between mocked-fetch suites.
  _resetJwksCache: () => { jwksCache = { keys: null, fetchedAt: 0 }; },
};
