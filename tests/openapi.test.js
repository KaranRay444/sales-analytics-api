jest.mock('../src/db', () => ({
  query: jest.fn(),
  pool: { connect: jest.fn() },
  ensureSchema: jest.fn().mockResolvedValue(undefined),
}));

const request = require('supertest');
const app = require('../src/app');
const spec = require('../src/openapi');

describe('GET /api/openapi.json', () => {
  test('serves an OpenAPI 3 document', async () => {
    const res = await request(app).get('/api/openapi.json');
    expect(res.status).toBe(200);
    expect(res.body.openapi).toMatch(/^3\./);
    expect(res.body.info.title).toBe('Sales Analytics API');
  });

  test('documents every mounted API route', () => {
    const expected = [
      '/health',
      '/api/auth/register',
      '/api/auth/login',
      '/api/auth/me',
      '/api/auth/status',
      '/api/upload',
      '/api/imports',
      '/api/imports/{id}/errors',
      '/api/summary',
      '/api/trend',
      '/api/top-products',
      '/api/category-revenue',
      '/api/orders',
      '/api/daily',
      '/api/insights',
      '/api/export/orders.csv',
      '/api/export/top-products.csv',
      '/api/export/daily.csv',
      '/api/discrepancy/check',
      '/api/datasets/upload',
      '/api/datasets',
      '/api/datasets/{id}',
      '/api/datasets/{id}/export.csv',
      '/api/sample/status',
      '/api/sample/load',
      '/api/ask/status',
      '/api/ask',
    ];
    for (const path of expected) {
      expect(spec.paths[path]).toBeDefined();
    }
  });

  test('every operation has a summary and at least one response', () => {
    for (const [path, methods] of Object.entries(spec.paths)) {
      for (const [method, operation] of Object.entries(methods)) {
        expect(`${method} ${path}: ${operation.summary}`).toMatch(/: .+/);
        expect(Object.keys(operation.responses).length).toBeGreaterThan(0);
      }
    }
  });

  test('protected operations declare bearer security', () => {
    for (const path of ['/api/upload', '/api/imports', '/api/datasets/upload']) {
      const operation = Object.values(spec.paths[path])[0];
      expect(operation.security).toEqual([{ bearerAuth: [] }]);
    }
    expect(spec.components.securitySchemes.bearerAuth.scheme).toBe('bearer');
  });

  test('all $ref values resolve inside the document', () => {
    const refs = [];
    JSON.stringify(spec, (key, value) => {
      if (key === '$ref') refs.push(value);
      return value;
    });
    expect(refs.length).toBeGreaterThan(0);
    for (const ref of refs) {
      expect(ref).toMatch(/^#\//);
      const target = ref
        .slice(2)
        .split('/')
        .reduce((node, part) => node && node[part], spec);
      expect(target).toBeDefined();
    }
  });
});

describe('GET /api/docs', () => {
  test('serves the Swagger UI page pointing at the local spec', async () => {
    const res = await request(app).get('/api/docs');
    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toMatch(/text\/html/);
    expect(res.text).toContain('swagger-ui');
    expect(res.text).toContain('/api/openapi.json');
  });
});
