jest.mock('../src/db', () => ({
  query: jest.fn(),
  pool: { connect: jest.fn() },
  ensureSchema: jest.fn().mockResolvedValue(undefined),
}));

const request = require('supertest');
const { query } = require('../src/db');
const app = require('../src/app');

beforeEach(() => {
  query.mockReset();
});

describe('GET /api/summary', () => {
  test('returns numeric totals', async () => {
    // PostgreSQL returns NUMERIC/BIGINT aggregates as strings.
    query.mockResolvedValue({
      rows: [
        {
          total_revenue: '19903.95',
          total_orders: '10',
          total_units: '17',
          avg_order_value: '1990.395',
        },
      ],
    });

    const res = await request(app).get('/api/summary');

    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      total_revenue: 19903.95,
      total_orders: 10,
      total_units: 17,
      avg_order_value: 1990.395,
    });
  });

  test('passes the requested date range to the query', async () => {
    query.mockResolvedValue({
      rows: [{ total_revenue: '0', total_orders: '0', total_units: '0', avg_order_value: '0' }],
    });

    await request(app).get('/api/summary?from=2026-10-01&to=2026-10-31');

    expect(query).toHaveBeenCalledWith(expect.any(String), ['2026-10-01', '2026-10-31']);
  });

  test('rejects invalid dates with 400', async () => {
    const res = await request(app).get('/api/summary?from=01-10-2026');
    expect(res.status).toBe(400);
    expect(res.body.error).toMatch(/YYYY-MM-DD/);
    expect(query).not.toHaveBeenCalled();
  });

  test('rejects a range where from is after to', async () => {
    const res = await request(app).get('/api/summary?from=2026-12-01&to=2026-10-01');
    expect(res.status).toBe(400);
    expect(query).not.toHaveBeenCalled();
  });
});

describe('GET /api/trend', () => {
  test('returns monthly revenue with ISO month dates', async () => {
    query.mockResolvedValue({
      rows: [
        { month: '2026-10-01', revenue: '7616.40', orders: '4' },
        { month: '2026-11-01', revenue: '5546.50', orders: '3' },
      ],
    });

    const res = await request(app).get('/api/trend');

    expect(res.status).toBe(200);
    expect(res.body).toEqual([
      { month: '2026-10-01', revenue: 7616.4, orders: 4 },
      { month: '2026-11-01', revenue: 5546.5, orders: 3 },
    ]);
  });
});

describe('GET /api/top-products', () => {
  test('clamps an excessive limit to 50', async () => {
    query.mockResolvedValue({ rows: [] });

    await request(app).get('/api/top-products?limit=500');

    expect(query.mock.calls[0][1][2]).toBe(50);
  });

  test('defaults to a limit of 5', async () => {
    query.mockResolvedValue({ rows: [] });

    await request(app).get('/api/top-products');

    expect(query.mock.calls[0][1][2]).toBe(5);
  });
});

describe('GET /api/orders', () => {
  test('returns pagination metadata alongside the page', async () => {
    query
      .mockResolvedValueOnce({ rows: [{ total: '25' }] })
      .mockResolvedValueOnce({
        rows: [
          {
            external_order_id: 'ORD1011',
            order_date: '2026-12-10',
            customer_name: 'Sneha Iyer',
            city: 'Rajkot',
            state: 'Gujarat',
            product_sku: 'SKU006',
            product_name: 'Water Bottle',
            category: 'Accessories',
            quantity: 4,
            unit_price: '399.00',
            discount_percent: '0.00',
            revenue: '1596.00',
          },
        ],
      });

    const res = await request(app).get('/api/orders?page=2&limit=10');

    expect(res.status).toBe(200);
    expect(res.body.page).toBe(2);
    expect(res.body.limit).toBe(10);
    expect(res.body.total).toBe(25);
    expect(res.body.total_pages).toBe(3);
    expect(res.body.data[0].revenue).toBe(1596);
    // LIMIT/OFFSET parameters for page 2
    expect(query.mock.calls[1][1].slice(2)).toEqual([10, 10]);
  });
});
