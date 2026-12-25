// "Continue with Google" routes:
//   GET /auth/google           -> redirect to Google (state + PKCE cookie)
//   GET /auth/google/callback  -> verify, link/create account, issue the
//                                 same JWT as email/password login and
//                                 hand it to the dashboard in the URL
//                                 fragment (never sent to any server).
// When Google env vars are absent both routes redirect back to the
// dashboard with a clean, human-readable error instead of crashing.
const express = require('express');
const { query } = require('../db');
const { signToken } = require('../utils/auth');
const {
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
} = require('../utils/googleAuth');

const router = express.Router();

const backWithError = (res, code) => res.redirect(`/?auth_error=${encodeURIComponent(code)}`);

router.get('/google', (req, res) => {
  if (!isGoogleConfigured()) return backWithError(res, 'google_not_configured');
  const { state, codeVerifier, value } = createStateCookieValue();
  res.set('Set-Cookie', stateCookieHeader(value, req));
  return res.redirect(buildAuthorizationUrl({
    redirectUri: resolveRedirectUri(req),
    state,
    codeChallenge: pkceChallenge(codeVerifier),
  }));
});

router.get('/google/callback', async (req, res) => {
  res.set('Set-Cookie', clearStateCookieHeader(req));
  if (!isGoogleConfigured()) return backWithError(res, 'google_not_configured');
  if (req.query.error) return backWithError(res, 'google_cancelled');

  const saved = readStateCookie(req);
  if (!saved || !timingSafeEqualStr(req.query.state, saved.state)) {
    return backWithError(res, 'google_state_mismatch');
  }
  const code = String(req.query.code || '');
  if (!code) return backWithError(res, 'google_no_code');

  try {
    const tokens = await exchangeCodeForTokens({
      code,
      codeVerifier: saved.code_verifier,
      redirectUri: resolveRedirectUri(req),
    });
    const claims = await verifyGoogleIdToken(tokens.id_token);
    const { user } = await findOrCreateGoogleUser(query, claims);
    // Identical JWT to email/password login (same claims, same lifetime).
    const token = signToken({
      sub: String(user.id),
      email: user.email,
      name: user.name,
    });
    return res.redirect(`/#auth_token=${encodeURIComponent(token)}`);
  } catch (err) {
    if (err.code === 'google_email_unverified') return backWithError(res, 'google_email_unverified');
    if (err.code === 'google_link_conflict') return backWithError(res, 'google_link_conflict');
    console.error('Google sign-in failed:', err.message);
    return backWithError(res, 'google_failed');
  }
});

module.exports = router;
