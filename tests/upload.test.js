jest.mock('../src/db', () => ({
  query: jest.fn(),
  pool: { connect: jest.fn() },
  ensureSchema: jest.fn().mockResolvedValue(undefined),
}));

const request = require('supertest');
const { pool } = require('../src/db');
const app = require('../src/app');
const { signToken } = require('../src/utils/auth');
const authHeader = { Authorization: `Bearer ${signToken({ sub: '7', email: 'asha@example.in', name: 'Asha' })}` };

const HEADER =
  'order_id,order_date,customer_id,customer_name,city,state,product_sku,product_name,category,quantity,unit_price,discount_percent,status';

// A fake pg client that answers inserts with generated ids and records
// every statement, so tests can assert on what would have been written.
function fakeClient({ duplicateOrderIds = [] } = {}) {
  const calls = [];
  const client = {
    calls,
    release: jest.fn(),
    query: jest.fn(async (sql, params) => {
      calls.push({ sql, params });
      if (sql.includes('INSERT INTO import_batches')) return { rows: [{ id: 7 }] };
      if (sql.includes('INSERT INTO categories')) return { rows: [{ id: 11 }] };
      if (sql.includes('INSERT INTO products')) return { rows: [{ id: 22 }] };
      if (sql.includes('INSERT INTO customers')) return { rows: [{ id: 33 }] };
      if (sql.includes('INSERT INTO orders (')) {
        return { rows: [{ id: duplicateOrderIds.includes(params[0]) ? 99 : 44 }] };
      }
      if (sql.includes('INSERT INTO order_items') && duplicateOrderIds.length > 0) {
        const err = new Error('duplicate key value violates unique constraint');
        err.code = '23505';
        throw err;
      }
      return { rows: [] };
    }),
  };
  return client;
}

function errorInserts(client) {
  return client.calls.filter((call) => call.sql.includes('INSERT INTO import_errors'));
}

beforeEach(() => {
  pool.connect.mockReset();
});

describe('POST /api/upload', () => {
  test('imports valid rows and reports rejected ones with reasons', async () => {
    const client = fakeClient();
    pool.connect.mockResolvedValue(client);

    const csv = [
      HEADER,
      'ORD1,2026-10-03,C1,Asha,Surat,Gujarat,S1,Mouse,Electronics,2,899,10,completed',
      'ORD2,2026-10-04,C2,Raj,Surat,Gujarat,S2,Keyboard,Electronics,1,2499,0,completed',
      'ORD3,2026-10-05,C3,Meera,Surat,Gujarat,S3,Shirt,Clothing,0,599,0,completed',
    ].join('\n');

    const res = await request(app)
      .post('/api/upload')
      .set(authHeader)
      .attach('file', Buffer.from(csv), 'sales.csv');

    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({
      batch_id: 7,
      file_name: 'sales.csv',
      total_rows: 3,
      inserted_rows: 2,
      rejected_rows: 1,
    });

    const errors = errorInserts(client);
    expect(errors).toHaveLength(1);
    // Row 4 in the file (header + 3 data rows), quantity problem recorded.
    expect(errors[0].params[1]).toBe(4);
    expect(errors[0].params[3]).toMatch(/quantity/);

    const statements = client.calls.map((call) => call.sql);
    expect(statements[0]).toBe('BEGIN');
    expect(statements[statements.length - 1]).toBe('COMMIT');
    expect(client.release).toHaveBeenCalled();
  });

  test('rejects a duplicate line item without failing the file', async () => {
    const client = fakeClient({ duplicateOrderIds: ['ORD1'] });
    pool.connect.mockResolvedValue(client);

    const csv = [
      HEADER,
      'ORD1,2026-10-03,C1,Asha,Surat,Gujarat,S1,Mouse,Electronics,2,899,10,completed',
    ].join('\n');

    const res = await request(app)
      .post('/api/upload')
      .set(authHeader)
      .attach('file', Buffer.from(csv), 'sales.csv');

    expect(res.status).toBe(201);
    expect(res.body.inserted_rows).toBe(0);
    expect(res.body.rejected_rows).toBe(1);
    expect(errorInserts(client)[0].params[3]).toMatch(/Duplicate line item/);
    // The savepoint rollback keeps the transaction alive for other rows.
    expect(client.calls.some((call) => call.sql.includes('ROLLBACK TO SAVEPOINT'))).toBe(true);
  });

  test('returns 400 when no file is attached', async () => {
    const res = await request(app).post('/api/upload').set(authHeader);
    expect(res.status).toBe(400);
    expect(res.body.error).toMatch(/No file/);
  });

  test('returns 400 for non-CSV files', async () => {
    const res = await request(app)
      .post('/api/upload')
      .set(authHeader)
      .attach('file', Buffer.from('hello'), 'notes.txt');
    expect(res.status).toBe(400);
    expect(res.body.error).toMatch(/\.csv/);
  });

  test('returns 400 when required columns are missing', async () => {
    const csv = 'order_id,quantity\nORD1,2';
    const res = await request(app)
      .post('/api/upload')
      .set(authHeader)
      .attach('file', Buffer.from(csv), 'sales.csv');
    expect(res.status).toBe(400);
    expect(res.body.code).toBe('column_mapping_required');
    expect(res.body.error).toMatch(/Could not match required column/);
    expect(res.body.missing_required).toContain('order_date');
    expect(pool.connect).not.toHaveBeenCalled();
  });

  test('returns 400 for a header-only file', async () => {
    const res = await request(app)
      .post('/api/upload')
      .set(authHeader)
      .attach('file', Buffer.from(HEADER), 'sales.csv');
    expect(res.status).toBe(400);
    expect(res.body.error).toMatch(/no data rows/);
  });
});
