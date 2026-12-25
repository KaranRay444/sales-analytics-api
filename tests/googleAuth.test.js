// "Continue with Google" (mocked Google token + JWKS endpoints, real
// RS256 id_token verification) and JWT protection on the upload /
// import-history endpoints, with the sample + dashboard staying public.
jest.mock('../src/db', () => ({
  query: jest.fn(),
  pool: { connect: jest.fn() },
  ensureSchema: jest.fn().mockResolvedValue(undefined),
  isDatabaseConfigured: true,
}));

const crypto = require('crypto');
const request = require('supertest');
const { query, pool } = require('../src/db');
const app = require('../src/app');
const { signToken, verifyToken, isAuthConfigured } = require('../src/utils/auth');
const { _resetJwksCache, findOrCreateGoogleUser } = require('../src/utils/googleAuth');

const CLIENT_ID = 'test-client-id.apps.googleusercontent.com';

// A real RSA keypair stands in for Google's signing key.
const { publicKey, privateKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
const jwk = { ...publicKey.export({ format: 'jwk' }), kid: 'test-kid', alg: 'RS256', use: 'sig' };

function makeIdToken(claims = {}) {
  const header = Buffer.from(JSON.stringify({ alg: 'RS256', kid: 'test-kid', typ: 'JWT' })).toString('base64url');
  const payload = Buffer.from(JSON.stringify({
    iss: 'https://accounts.google.com',
    aud: CLIENT_ID,
    exp: Math.floor(Date.now() / 1000) + 3600,
    sub: 'google-sub-1',
    email: 'asha@example.in',
    email_verified: true,
    name: 'Asha Google',
    picture: 'https://example.in/asha.png',
    ...claims,
  })).toString('base64url');
  const signature = crypto.sign('RSA-SHA256', Buffer.from(`${header}.${payload}`), privateKey)
    .toString('base64url');
  return `${header}.${payload}.${signature}`;
}

// In-memory users table answering the exact statements the code issues.
let users;
let nextId;
let tokenExchangeBody;
function fakeUsersQuery(sql, params) {
  if (sql.includes('FROM users WHERE google_sub = $1') && !sql.includes('OR email')) {
    return { rows: users.filter((u) => u.google_sub === params[0]) };
  }
  if (sql.includes('FROM users WHERE email = $1')) {
    return { rows: users.filter((u) => u.email === params[0]) };
  }
  if (sql.includes('UPDATE users SET name')) {
    const user = users.find((u) => u.id === params[0]);
    user.name = params[1];
    if (params[2]) user.avatar_url = params[2];
    return { rows: [user] };
  }
  if (sql.includes('UPDATE users SET google_sub')) {
    const user = users.find((u) => u.id === params[0]);
    user.google_sub = params[1];
    if (params[2]) user.avatar_url = params[2];
    return { rows: [user] };
  }
  if (sql.includes('INSERT INTO users')) {
    const user = {
      id: nextId++, email: params[0], name: params[1],
      password_hash: null, google_sub: params[2], avatar_url: params[3],
    };
    users.push(user);
    return { rows: [user] };
  }
  throw new Error(`Unexpected SQL in test: ${sql}`);
}

function mockGoogleFetch(idToken) {
  global.fetch = jest.fn(async (url, options) => {
    if (String(url).includes('oauth2.googleapis.com/token')) {
      tokenExchangeBody = new URLSearchParams(options.body);
      return { ok: true, json: async () => ({ id_token: idToken, access_token: 'x' }) };
    }
    if (String(url).includes('oauth2/v3/certs')) {
      return { ok: true, json: async () => ({ keys: [jwk] }) };
    }
    throw new Error(`Unexpected fetch in test: ${url}`);
  });
}

const savedEnv = { ...process.env };
beforeAll(() => {
  process.env.GOOGLE_CLIENT_ID = CLIENT_ID;
  process.env.GOOGLE_CLIENT_SECRET = 'test-secret';
  delete process.env.GOOGLE_REDIRECT_URI;
});
afterAll(() => {
  for (const key of ['GOOGLE_CLIENT_ID', 'GOOGLE_CLIENT_SECRET', 'GOOGLE_REDIRECT_URI']) {
    if (savedEnv[key] === undefined) delete process.env[key];
    else process.env[key] = savedEnv[key];
  }
  delete global.fetch;
});
beforeEach(() => {
  users = [];
  nextId = 1;
  tokenExchangeBody = null;
  query.mockReset();
  pool.connect.mockReset();
  _resetJwksCache();
});

// Drive /auth/google -> capture state cookie + challenge -> callback.
async function googleCallback({ idToken = makeIdToken(), stateOverride } = {}) {
  mockGoogleFetch(idToken);
  const start = await request(app).get('/auth/google');
  const location = new URL(start.headers.location);
  const cookie = start.headers['set-cookie'][0].split(';')[0];
  const state = stateOverride !== undefined ? stateOverride : location.searchParams.get('state');
  const res = await request(app)
    .get(`/auth/google/callback?code=test-code&state=${encodeURIComponent(state)}`)
    .set('Cookie', cookie);
  return { start, location, res };
}
const tokenFromRedirect = (res) =>
  new URLSearchParams(new URL(res.headers.location, 'http://localhost').hash.replace(/^#/, ''))
    .get('auth_token');

describe('GET /auth/google', () => {
  test('redirects to Google with state, PKCE S256 and the derived redirect URI', async () => {
    const res = await request(app).get('/auth/google');
    expect(res.status).toBe(302);
    const url = new URL(res.headers.location);
    expect(url.origin + url.pathname).toBe('https://accounts.google.com/o/oauth2/v2/auth');
    expect(url.searchParams.get('client_id')).toBe(CLIENT_ID);
    expect(url.searchParams.get('redirect_uri')).toMatch(/\/auth\/google\/callback$/);
    expect(url.searchParams.get('scope')).toBe('openid email profile');
    expect(url.searchParams.get('code_challenge_method')).toBe('S256');
    expect(url.searchParams.get('code_challenge')).toBeTruthy();
    expect(url.searchParams.get('state')).toBeTruthy();
    expect(res.headers['set-cookie'][0]).toMatch(/sa_google_oauth=/);
    expect(res.headers['set-cookie'][0]).toMatch(/HttpOnly/);
    expect(res.headers['set-cookie'][0]).toMatch(/SameSite=Lax/);
  });

  test('unconfigured: clean redirect, status hides the button, email auth untouched', async () => {
    delete process.env.GOOGLE_CLIENT_ID;
    delete process.env.GOOGLE_CLIENT_SECRET;
    try {
      const res = await request(app).get('/auth/google');
      expect(res.status).toBe(302);
      expect(res.headers.location).toBe('/?auth_error=google_not_configured');
      const status = await request(app).get('/api/auth/status');
      expect(status.body.googleEnabled).toBe(false);
      expect(status.body.uploadsRequireAuth).toBe(true);
    } finally {
      process.env.GOOGLE_CLIENT_ID = CLIENT_ID;
      process.env.GOOGLE_CLIENT_SECRET = 'test-secret';
    }
    const status = await request(app).get('/api/auth/status');
    expect(status.body.googleEnabled).toBe(true);
  });
});

describe('Google callback account handling', () => {
  test('new Google user: account created with name/avatar, same JWT as password login', async () => {
    query.mockImplementation(fakeUsersQuery);
    const { location, res } = await googleCallback();
    expect(res.status).toBe(302);
    const token = tokenFromRedirect(res);
    expect(token).toBeTruthy();
    const payload = verifyToken(token);
    expect(payload).toMatchObject({ sub: '1', email: 'asha@example.in', name: 'Asha Google' });
    expect(users).toHaveLength(1);
    expect(users[0]).toMatchObject({
      email: 'asha@example.in', name: 'Asha Google',
      google_sub: 'google-sub-1', avatar_url: 'https://example.in/asha.png',
      password_hash: null,
    });
    // PKCE: the verifier sent to Google hashes to the challenge we sent.
    const challenge = crypto.createHash('sha256')
      .update(tokenExchangeBody.get('code_verifier')).digest('base64url');
    expect(challenge).toBe(location.searchParams.get('code_challenge'));
    expect(tokenExchangeBody.get('grant_type')).toBe('authorization_code');
    expect(tokenExchangeBody.get('redirect_uri')).toMatch(/\/auth\/google\/callback$/);
    // The issued token works on a protected endpoint like any login token.
    query.mockResolvedValue({ rows: [] });
    const imports = await request(app).get('/api/imports')
      .set('Authorization', `Bearer ${token}`);
    expect(imports.status).toBe(200);
  });

  test('same verified email as an existing password account: linked, never duplicated', async () => {
    users = [{
      id: 9, email: 'asha@example.in', name: 'Asha Password',
      password_hash: 'scrypt:salt:hash', google_sub: null, avatar_url: null,
    }];
    nextId = 10;
    query.mockImplementation(fakeUsersQuery);
    const { res } = await googleCallback();
    expect(users).toHaveLength(1);
    expect(users[0].id).toBe(9);
    expect(users[0].google_sub).toBe('google-sub-1');
    expect(users[0].password_hash).toBe('scrypt:salt:hash'); // password login still works
    expect(verifyToken(tokenFromRedirect(res)).sub).toBe('9');
  });

  test('returning Google user signs into the same account', async () => {
    query.mockImplementation(fakeUsersQuery);
    const first = await googleCallback();
    const second = await googleCallback();
    expect(users).toHaveLength(1);
    expect(verifyToken(tokenFromRedirect(second.res)).sub)
      .toBe(verifyToken(tokenFromRedirect(first.res)).sub);
  });

  test('state mismatch is rejected before any token exchange', async () => {
    query.mockImplementation(fakeUsersQuery);
    const { res } = await googleCallback({ stateOverride: 'forged-state' });
    expect(res.headers.location).toBe('/?auth_error=google_state_mismatch');
    expect(tokenExchangeBody).toBeNull();
    expect(users).toHaveLength(0);
  });

  test('unverified Google email is never linked or registered', async () => {
    users = [{
      id: 9, email: 'asha@example.in', name: 'Asha Password',
      password_hash: 'scrypt:salt:hash', google_sub: null, avatar_url: null,
    }];
    query.mockImplementation(fakeUsersQuery);
    const { res } = await googleCallback({ idToken: makeIdToken({ email_verified: false }) });
    expect(res.headers.location).toBe('/?auth_error=google_email_unverified');
    expect(users).toHaveLength(1);
    expect(users[0].google_sub).toBeNull();
  });

  test('id_token with a bad signature or wrong audience is rejected', async () => {
    query.mockImplementation(fakeUsersQuery);
    const forged = makeIdToken().split('.');
    forged[2] = Buffer.from('not-a-signature').toString('base64url');
    const bad = await googleCallback({ idToken: forged.join('.') });
    expect(bad.res.headers.location).toBe('/?auth_error=google_failed');

    _resetJwksCache();
    const wrongAud = await googleCallback({ idToken: makeIdToken({ aud: 'someone-else' }) });
    expect(wrongAud.res.headers.location).toBe('/?auth_error=google_failed');
    expect(users).toHaveLength(0);
  });

  test('sessions are stable across serverless instances once Google is configured', () => {
    // No JWT_SECRET in the test env: the signing secret is derived from
    // GOOGLE_CLIENT_SECRET, so tokens verify on any instance.
    expect(process.env.JWT_SECRET).toBeUndefined();
    expect(isAuthConfigured()).toBe(true);
    const token = signToken({ sub: '1', email: 'a@example.in', name: 'A' });
    expect(verifyToken(token).email).toBe('a@example.in');
  });

  test('findOrCreateGoogleUser refuses unverified email directly too', async () => {
    await expect(findOrCreateGoogleUser(
      async () => { throw new Error('must not query'); },
      { sub: 's', email: 'x@example.in', email_verified: false }
    )).rejects.toMatchObject({ code: 'google_email_unverified' });
  });
});

describe('JWT protection on upload + import history', () => {
  const auth = (id) => ({
    Authorization: `Bearer ${signToken({ sub: String(id), email: `u${id}@example.in`, name: `U${id}` })}`,
  });
  const CSV = [
    'order_id,order_date,customer_id,product_sku,quantity,unit_price',
    'ORD1,2026-10-03,C1,S1,2,899',
  ].join('\n');

  test('unauthenticated upload / imports / dataset upload are clear 401s', async () => {
    const upload = await request(app).post('/api/upload')
      .attach('file', Buffer.from(CSV), 'sales.csv');
    expect(upload.status).toBe(401);
    expect(upload.body.code).toBe('auth_required');
    expect(upload.body.error).toMatch(/sign in/i);
    expect(pool.connect).not.toHaveBeenCalled();

    const imports = await request(app).get('/api/imports');
    expect(imports.status).toBe(401);
    expect(imports.body.code).toBe('auth_required');

    const errors = await request(app).get('/api/imports/7/errors');
    expect(errors.status).toBe(401);

    const dataset = await request(app).post('/api/datasets/upload')
      .attach('file', Buffer.from('a,b\n1,2'), 'data.csv');
    expect(dataset.status).toBe(401);
    expect(dataset.body.code).toBe('auth_required');
  });

  test('authenticated upload stamps the batch with the owner id', async () => {
    const calls = [];
    pool.connect.mockResolvedValue({
      release: jest.fn(),
      query: jest.fn(async (sql, params) => {
        calls.push({ sql, params });
        if (sql.includes('INSERT INTO import_batches')) return { rows: [{ id: 5 }] };
        if (sql.includes('INSERT INTO categories')) return { rows: [{ id: 11 }] };
        if (sql.includes('INSERT INTO products')) return { rows: [{ id: 22 }] };
        if (sql.includes('INSERT INTO customers')) return { rows: [{ id: 33 }] };
        if (sql.includes('INSERT INTO orders (')) return { rows: [{ id: 44 }] };
        return { rows: [] };
      }),
    });
    const res = await request(app).post('/api/upload').set(auth(7))
      .attach('file', Buffer.from(CSV), 'sales.csv');
    expect(res.status).toBe(201);
    const batchInsert = calls.find((c) => c.sql.includes('INSERT INTO import_batches'));
    expect(batchInsert.sql).toMatch(/owner_id/);
    expect(batchInsert.params).toEqual(['sales.csv', 1, 7]);
  });

  test('import history is scoped to the owner; another user\'s batch is a 404', async () => {
    query.mockResolvedValue({ rows: [] });
    const list = await request(app).get('/api/imports').set(auth(7));
    expect(list.status).toBe(200);
    expect(query.mock.calls[0][0]).toMatch(/WHERE owner_id = \$1/);
    expect(query.mock.calls[0][1]).toEqual([7]);

    // Batch 5 belongs to user 7; user 8 asking for its errors gets 404.
    query.mockReset();
    query.mockResolvedValue({ rows: [] });
    const cross = await request(app).get('/api/imports/5/errors').set(auth(8));
    expect(cross.status).toBe(404);
    expect(query.mock.calls[0][0]).toMatch(/owner_id = \$2/);
    expect(query.mock.calls[0][1]).toEqual([5, 8]);
  });

  test('sample, dashboard, insights and ask stay public without login', async () => {
    query.mockResolvedValue({ rows: [{ n: '42' }] });
    const sampleStatus = await request(app).get('/api/sample/status');
    expect(sampleStatus.status).toBe(200);
    expect(sampleStatus.body.loaded).toBe(true);

    const sampleLoad = await request(app).post('/api/sample/load');
    expect(sampleLoad.status).toBe(200);
    expect(sampleLoad.body.alreadyLoaded).toBe(true);

    query.mockResolvedValue({
      rows: [{ total_revenue: '1000', total_orders: '4', total_units: '9', avg_order_value: '250' }],
    });
    const summary = await request(app).get('/api/summary');
    expect(summary.status).toBe(200);
    expect(summary.body.total_revenue).toBe(1000);

    const askStatus = await request(app).get('/api/ask/status');
    expect(askStatus.status).toBe(200);

    const home = await request(app).get('/');
    expect(home.status).toBe(200);
    expect(home.text).toMatch(/Continue with Google/);
    expect(home.text).toMatch(/user-scalable=no/);
  });
});
