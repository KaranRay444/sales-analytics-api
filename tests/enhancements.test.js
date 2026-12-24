jest.mock('../src/db', () => ({
  query: jest.fn(),
  pool: { connect: jest.fn() },
  ensureSchema: jest.fn().mockResolvedValue(undefined),
  isDatabaseConfigured: true,
}));

const request = require('supertest');
const { query, pool } = require('../src/db');
const app = require('../src/app');
const { buildInsights, detectAnomalies } = require('../src/utils/insights');
const { generateSampleRows } = require('../src/utils/sampleData');
const { validateRow } = require('../src/utils/csvValidator');
const { hashPassword, verifyPassword, signToken, verifyToken } = require('../src/utils/auth');
const rateLimit = require('../src/middleware/rateLimit');
const { toCsv } = require('../src/utils/csvExport');
const { answerWithRules } = require('../src/utils/askRules');
const { askGemini } = require('../src/routes/ask');

const daily = (n, base = 1000) => Array.from({ length: n }, (_, i) => ({
  date: `2026-11-${String(i + 1).padStart(2, '0')}`,
  revenue: base + (i % 5) * 40, orders: 10,
}));

describe('insights + anomalies', () => {
  test('flags a clear spike and dip, ignores normal wobble', () => {
    const rows = daily(28);
    rows[10].revenue = 9000; rows[20].revenue = 60;
    const anomalies = detectAnomalies(rows);
    expect(anomalies.map((a) => a.direction).sort()).toEqual(['dip', 'spike']);
    expect(anomalies[0].explanation).toMatch(/typical/);
  });
  test('needs at least a week of data', () => {
    expect(detectAnomalies(daily(5))).toEqual([]);
  });
  test('builds trend/top/weekday cards; empty data gets guidance', () => {
    const rows = daily(28).map((d, i) => ({ ...d, revenue: 800 + i * 40 }));
    const { insights } = buildInsights({
      daily: rows,
      topProducts: [{ product_name: 'Masala Dosa', category: 'South Indian', units_sold: 100, revenue: 50000 }],
      categories: [{ category: 'South Indian', revenue: 60000, orders: 300 }],
      summary: { total_revenue: 100000, total_orders: 400 },
    });
    const types = insights.map((i) => i.type);
    expect(types).toEqual(expect.arrayContaining(['trend', 'top-product', 'top-category', 'best-day', 'weekday']));
    expect(buildInsights({}).insights[0].type).toBe('empty');
  });
});

describe('sample data', () => {
  test('deterministic, valid, 90 days, no future dates', () => {
    const a = generateSampleRows({ today: new Date('2026-12-24T00:00:00Z') });
    const b = generateSampleRows({ today: new Date('2026-12-24T00:00:00Z') });
    expect(a).toEqual(b);
    expect(a.length).toBeGreaterThan(1500);
    expect(new Set(a.map((r) => r.order_date)).size).toBe(90);
    expect(a.every((r) => validateRow(r) === null)).toBe(true);
    expect(a.every((r) => r.order_id.startsWith('SAMPLE-'))).toBe(true);
  });
});

describe('auth primitives + routes', () => {
  test('password hashing and JWT round-trip; tampered token rejected', () => {
    const stored = hashPassword('correct horse');
    expect(verifyPassword('correct horse', stored)).toBe(true);
    expect(verifyPassword('wrong', stored)).toBe(false);
    const token = signToken({ sub: '7', email: 'a@b.in', name: 'A' });
    expect(verifyToken(token).email).toBe('a@b.in');
    expect(verifyToken(`${token}x`)).toBeNull();
    expect(verifyToken(signToken({ sub: '7' }, -10))).toBeNull();
  });
  test('register validates input and rejects duplicate email', async () => {
    const bad = await request(app).post('/api/auth/register')
      .send({ email: 'nope', password: 'longenough' });
    expect(bad.status).toBe(400);
    query.mockResolvedValueOnce({ rows: [{ id: 1 }] });
    const dup = await request(app).post('/api/auth/register')
      .send({ email: 'a@b.in', password: 'longenough' });
    expect(dup.status).toBe(409);
  });
  test('register + login happy path; wrong password is 401; /me needs token', async () => {
    query.mockResolvedValueOnce({ rows: [] })
      .mockResolvedValueOnce({ rows: [{ id: 3, email: 'a@b.in', name: 'Asha' }] });
    const reg = await request(app).post('/api/auth/register')
      .send({ name: 'Asha', email: 'a@b.in', password: 'longenough' });
    expect(reg.status).toBe(201);
    expect(reg.body.token).toBeTruthy();

    const me = await request(app).get('/api/auth/me')
      .set('Authorization', `Bearer ${reg.body.token}`);
    expect(me.body.user.email).toBe('a@b.in');
    expect((await request(app).get('/api/auth/me')).status).toBe(401);

    query.mockResolvedValueOnce({
      rows: [{ id: 3, email: 'a@b.in', name: 'Asha', password_hash: hashPassword('longenough') }],
    });
    const login = await request(app).post('/api/auth/login')
      .send({ email: 'a@b.in', password: 'wrong-password' });
    expect(login.status).toBe(401);
  });
});

describe('rate limiter', () => {
  test('allows up to max then 429 with Retry-After', () => {
    const mw = rateLimit({ windowMs: 60000, max: 2 });
    const run = () => {
      const res = { headers: {}, set(k, v) { this.headers[k] = v; },
        status(c) { this.code = c; return this; }, json(b) { this.body = b; return this; } };
      let nexted = false;
      mw({ ip: '1.2.3.4' }, res, () => { nexted = true; });
      return { res, nexted };
    };
    expect(run().nexted).toBe(true);
    expect(run().nexted).toBe(true);
    const third = run();
    expect(third.nexted).toBe(false);
    expect(third.res.code).toBe(429);
    expect(third.res.headers['Retry-After']).toBeTruthy();
  });
});

describe('csv export', () => {
  test('quotes fields and neutralises formula injection', () => {
    const csv = toCsv(['name', 'note'], [{ name: 'a,"b"', note: '=SUM(A1)' }]);
    expect(csv).toContain('"a,""b"""');
    expect(csv).toContain("'=SUM(A1)");
  });
  test('orders export endpoint serves CSV', async () => {
    query.mockResolvedValueOnce({ rows: [{
      external_order_id: 'O1', order_date: '2026-12-01', customer_name: 'Asha',
      city: 'Surat', state: 'Gujarat', product_sku: 'S1', product_name: 'Dosa',
      category: 'Food', quantity: 2, unit_price: 149, discount_percent: 0, revenue: 298,
    }] });
    const res = await request(app).get('/api/export/orders.csv');
    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toMatch(/text\/csv/);
    expect(res.text).toContain('external_order_id');
    expect(res.text).toContain('O1');
  });
});

describe('ask your data', () => {
  const ctx = {
    summary: { total_revenue: 100000, total_orders: 400, total_units: 900, avg_order_value: 250 },
    topProducts: [{ product_name: 'Masala Dosa', category: 'South Indian', units_sold: 300, revenue: 44700 }],
    categories: [{ category: 'South Indian', revenue: 60000, orders: 300 }],
    daily: daily(28), anomalies: [],
  };
  test('rule answers in Hinglish from real aggregates', () => {
    expect(answerWithRules('top product kaun sa hai?', ctx)).toMatch(/Masala Dosa/);
    expect(answerWithRules('total revenue kitna hai?', ctx)).toMatch(/₹1,00,000/);
    expect(answerWithRules('koi unusual din?', ctx)).toMatch(/normal range/);
  });
  test('status reports AI not configured without a key; ask falls back to rules', async () => {
    delete process.env.GEMINI_API_KEY;
    const status = await request(app).get('/api/ask/status');
    expect(status.body).toMatchObject({ aiConfigured: false, mode: 'rules' });
    query
      .mockResolvedValueOnce({ rows: [{ total_revenue: '100000', total_orders: '400', total_units: '900', avg_order_value: '250' }] })
      .mockResolvedValueOnce({ rows: ctx.topProducts })
      .mockResolvedValueOnce({ rows: ctx.categories })
      .mockResolvedValueOnce({ rows: ctx.daily });
    const res = await request(app).post('/api/ask').send({ question: 'top product kaun sa hai?' });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ source: 'rules', aiConfigured: false });
    expect(res.body.answer).toMatch(/Masala Dosa/);
  });
  test('fake Gemini provider answer is extracted', async () => {
    process.env.GEMINI_API_KEY = 'test-key-not-real';
    const fakeFetch = jest.fn(async () => ({
      ok: true,
      json: async () => ({ output_text: 'Dosa sabse aage hai.' }),
    }));
    await expect(askGemini('top?', ctx, fakeFetch)).resolves.toMatch(/Dosa/);
    expect(fakeFetch.mock.calls[0][1].headers['x-goog-api-key']).toBe('test-key-not-real');
    delete process.env.GEMINI_API_KEY;
  });
  test('empty question is 400', async () => {
    expect((await request(app).post('/api/ask').send({})).status).toBe(400);
  });
});

describe('sample load route', () => {
  test('already-loaded sample is idempotent', async () => {
    query.mockResolvedValueOnce({ rows: [{ n: '1200' }] });
    const res = await request(app).post('/api/sample/load');
    expect(res.status).toBe(200);
    expect(res.body.alreadyLoaded).toBe(true);
    expect(pool.connect).not.toHaveBeenCalled();
  });
});

describe('insights route', () => {
  test('returns cards from mocked aggregates', async () => {
    query
      .mockResolvedValueOnce({ rows: daily(20) }) // daily
      .mockResolvedValueOnce({ rows: [{ product_name: 'Dosa', category: 'Food', units_sold: '10', revenue: '1490' }] })
      .mockResolvedValueOnce({ rows: [{ category: 'Food', revenue: '2000', orders: '20' }] })
      .mockResolvedValueOnce({ rows: [{ total_revenue: '20000', total_orders: '200' }] });
    const res = await request(app).get('/api/insights');
    expect(res.status).toBe(200);
    expect(res.body.insights.length).toBeGreaterThan(2);
    expect(res.body.days).toBe(20);
  });
});
