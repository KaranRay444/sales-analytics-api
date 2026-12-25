jest.mock('../src/db', () => ({
  query: jest.fn(),
  pool: { connect: jest.fn() },
  ensureSchema: jest.fn().mockResolvedValue(undefined),
}));

const request = require('supertest');
const { query } = require('../src/db');
const app = require('../src/app');
const { signToken } = require('../src/utils/auth');
const authHeader = { Authorization: `Bearer ${signToken({ sub: '7', email: 'asha@example.in', name: 'Asha' })}` };

beforeEach(() => {
  query.mockReset();
});

describe('GET /api/imports', () => {
  test('lists recent batches with numeric ids', async () => {
    query.mockResolvedValue({
      rows: [
        {
          id: '7',
          file_name: 'sales.csv',
          total_rows: 12,
          inserted_rows: 11,
          rejected_rows: 1,
          status: 'completed',
          created_at: '2026-12-22T10:00:00.000Z',
        },
      ],
    });

    const res = await request(app).get('/api/imports').set(authHeader);

    expect(res.status).toBe(200);
    expect(res.body[0]).toMatchObject({ id: 7, file_name: 'sales.csv', rejected_rows: 1 });
  });
});

describe('GET /api/imports/:id/errors', () => {
  test('returns rejected rows for a batch', async () => {
    query
      .mockResolvedValueOnce({ rows: [{ id: 7 }] })
      .mockResolvedValueOnce({
        rows: [
          {
            row_number: 4,
            raw_data: { order_id: 'ORD3', quantity: '0' },
            error_message: 'quantity must be a positive integer',
          },
        ],
      });

    const res = await request(app).get('/api/imports/7/errors').set(authHeader);

    expect(res.status).toBe(200);
    expect(res.body.batch_id).toBe(7);
    expect(res.body.errors).toHaveLength(1);
    expect(res.body.errors[0].error_message).toMatch(/quantity/);
  });

  test('returns 404 for an unknown batch', async () => {
    query.mockResolvedValue({ rows: [] });

    const res = await request(app).get('/api/imports/999/errors').set(authHeader);

    expect(res.status).toBe(404);
  });

  test('returns 400 for a non-numeric id', async () => {
    const res = await request(app).get('/api/imports/abc/errors').set(authHeader);
    expect(res.status).toBe(400);
    expect(query).not.toHaveBeenCalled();
  });
});

describe('app-level behaviour', () => {
  test('GET /health reports ok when the database answers', async () => {
    query.mockResolvedValue({ rows: [{ '?column?': 1 }] });

    const res = await request(app).get('/health');

    expect(res.status).toBe(200);
    expect(res.body).toEqual({ status: 'ok', database: 'connected' });
  });

  test('GET /health returns 503 when the database is unreachable', async () => {
    query.mockRejectedValue(new Error('connection refused'));

    const res = await request(app).get('/health');

    expect(res.status).toBe(503);
    expect(res.body.database).toBe('not connected');
  });

  test('unknown API routes return a JSON 404', async () => {
    const res = await request(app).get('/api/does-not-exist');
    expect(res.status).toBe(404);
    expect(res.body.error).toMatch(/Route not found/);
  });
});
