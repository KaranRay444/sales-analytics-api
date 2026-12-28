jest.mock('../src/db', () => ({
  query: jest.fn(),
  pool: { connect: jest.fn() },
  ensureSchema: jest.fn().mockResolvedValue(undefined),
  isDatabaseConfigured: true,
}));

const { EventEmitter } = require('events');
const express = require('express');
const request = require('supertest');
const requestLogger = require('../src/middleware/requestLogger');
const errorHandler = require('../src/middleware/errorHandler');
const app = require('../src/app');

// Minimal app with an injected logger so log entries can be asserted
// without capturing stdout.
function buildApp(options = {}) {
  const entries = [];
  const testApp = express();
  testApp.use(requestLogger({ logger: (entry) => entries.push(entry), ...options }));
  testApp.use((req, res, next) => {
    if (req.headers['x-test-user']) req.user = { id: 7 };
    next();
  });
  testApp.get('/health', (req, res) => res.json({ status: 'ok' }));
  testApp.get('/api/thing', (req, res) => res.json({ ok: true }));
  testApp.get('/api/boom', () => { throw new Error('kaboom'); });
  testApp.use(errorHandler);
  return { testApp, entries };
}

describe('request logging', () => {
  test('assigns a request id, echoes it, and logs one structured line', async () => {
    const { testApp, entries } = buildApp();
    const res = await request(testApp).get('/api/thing?code=secret-value');

    expect(res.status).toBe(200);
    expect(res.headers['x-request-id']).toMatch(/^[0-9a-f-]{36}$/);
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({
      request_id: res.headers['x-request-id'],
      method: 'GET',
      path: '/api/thing',
      status: 200,
    });
    expect(typeof entries[0].duration_ms).toBe('number');
    expect(entries[0].ts).toBeTruthy();
    // The query string (OAuth codes and the like) is never logged.
    expect(JSON.stringify(entries[0])).not.toContain('secret-value');
  });

  test('honours a sane incoming X-Request-Id and replaces an invalid one', async () => {
    const { testApp, entries } = buildApp();

    const kept = await request(testApp)
      .get('/api/thing')
      .set('X-Request-Id', 'trace-abc_123.45');
    expect(kept.headers['x-request-id']).toBe('trace-abc_123.45');
    expect(entries[0].request_id).toBe('trace-abc_123.45');

    const replaced = await request(testApp)
      .get('/api/thing')
      .set('X-Request-Id', 'bad id with spaces');
    expect(replaced.headers['x-request-id']).not.toContain('bad id');
    expect(replaced.headers['x-request-id']).toMatch(/^[0-9a-f-]{36}$/);
  });

  test('health checks get an id but no log line', async () => {
    const { testApp, entries } = buildApp();
    const res = await request(testApp).get('/health');
    expect(res.headers['x-request-id']).toBeTruthy();
    expect(entries).toHaveLength(0);
  });

  test('records the signed-in user id when present', async () => {
    const { testApp, entries } = buildApp();
    await request(testApp).get('/api/thing').set('x-test-user', '1');
    expect(entries[0].user_id).toBe(7);
  });

  test('a 500 response carries the request id for support reports', async () => {
    const { testApp, entries } = buildApp();
    const consoleSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const res = await request(testApp).get('/api/boom');
      expect(res.status).toBe(500);
      expect(res.body.error).toBe('Internal server error');
      expect(res.body.request_id).toBe(res.headers['x-request-id']);
      expect(entries).toHaveLength(1);
      expect(entries[0].status).toBe(500);
    } finally {
      consoleSpy.mockRestore();
    }
  });

  test('enabled: false still assigns ids but logs nothing', async () => {
    const { testApp, entries } = buildApp({ enabled: false });
    const res = await request(testApp).get('/api/thing');
    expect(res.headers['x-request-id']).toBeTruthy();
    expect(entries).toHaveLength(0);
  });

  test('logs once with aborted flag when the client disconnects early', () => {
    const entries = [];
    const middleware = requestLogger({ logger: (entry) => entries.push(entry) });
    const req = {
      method: 'GET',
      path: '/api/thing',
      headers: {},
      get: () => undefined,
    };
    const res = new EventEmitter();
    res.statusCode = 200;
    res.writableEnded = false;
    res.set = jest.fn();

    middleware(req, res, () => {});
    res.emit('close');
    res.emit('finish');

    expect(entries).toHaveLength(1);
    expect(entries[0].aborted).toBe(true);
  });

  test('the real app returns X-Request-Id on API responses', async () => {
    const res = await request(app).get('/api/does-not-exist');
    expect(res.status).toBe(404);
    expect(res.headers['x-request-id']).toMatch(/^[0-9a-f-]{36}$/);
  });
});
