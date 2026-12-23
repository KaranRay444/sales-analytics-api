const express = require('express');
const { query } = require('../db');
const { isValidDateString } = require('../utils/csvValidator');

const router = express.Router();

const wrap = (fn) => (req, res, next) => fn(req, res, next).catch(next);

// Reads ?from=YYYY-MM-DD&to=YYYY-MM-DD. Both are optional; without them
// the full data range is used. Returns [from, to] or sends a 400 and
// returns null.
function dateRange(req, res) {
  const from = req.query.from || '1900-01-01';
  const to = req.query.to || '2999-12-31';

  if (!isValidDateString(from) || !isValidDateString(to)) {
    res.status(400).json({ error: 'from and to must be valid dates in YYYY-MM-DD format' });
    return null;
  }
  if (from > to) {
    res.status(400).json({ error: 'from must not be after to' });
    return null;
  }
  return [from, to];
}

function clampInt(value, fallback, min, max) {
  const parsed = parseInt(value, 10);
  if (Number.isNaN(parsed)) return fallback;
  return Math.min(Math.max(parsed, min), max);
}

// PostgreSQL returns NUMERIC and BIGINT values as strings; convert the
// fields clients do arithmetic with so the JSON is numeric throughout.
function toNumbers(row, fields) {
  const result = { ...row };
  for (const field of fields) {
    if (result[field] !== undefined && result[field] !== null) {
      result[field] = Number(result[field]);
    }
  }
  return result;
}

// GET /api/summary?from=&to=
router.get(
  '/summary',
  wrap(async (req, res) => {
    const range = dateRange(req, res);
    if (!range) return;

    const { rows } = await query(
      `SELECT COALESCE(SUM(revenue), 0)        AS total_revenue,
              COUNT(DISTINCT order_id)         AS total_orders,
              COALESCE(SUM(quantity), 0)       AS total_units,
              CASE WHEN COUNT(DISTINCT order_id) = 0 THEN 0
                   ELSE SUM(revenue) / COUNT(DISTINCT order_id)
              END                              AS avg_order_value
       FROM sales_fact
       WHERE order_date BETWEEN $1 AND $2`,
      range
    );

    res.json(toNumbers(rows[0], ['total_revenue', 'total_orders', 'total_units', 'avg_order_value']));
  })
);

// GET /api/trend?from=&to= — revenue grouped by month
router.get(
  '/trend',
  wrap(async (req, res) => {
    const range = dateRange(req, res);
    if (!range) return;

    const { rows } = await query(
      `SELECT DATE_TRUNC('month', order_date)::date AS month,
              SUM(revenue)                          AS revenue,
              COUNT(DISTINCT order_id)              AS orders
       FROM sales_fact
       WHERE order_date BETWEEN $1 AND $2
       GROUP BY month
       ORDER BY month`,
      range
    );

    res.json(
      rows.map((row) => ({
        month:
          row.month instanceof Date
            ? row.month.toISOString().slice(0, 10)
            : String(row.month).slice(0, 10),
        revenue: Number(row.revenue),
        orders: Number(row.orders),
      }))
    );
  })
);

// GET /api/top-products?from=&to=&limit=5
router.get(
  '/top-products',
  wrap(async (req, res) => {
    const range = dateRange(req, res);
    if (!range) return;
    const limit = clampInt(req.query.limit, 5, 1, 50);

    const { rows } = await query(
      `SELECT product_sku, product_name, category,
              SUM(quantity) AS units_sold,
              SUM(revenue)  AS revenue
       FROM sales_fact
       WHERE order_date BETWEEN $1 AND $2
       GROUP BY product_sku, product_name, category
       ORDER BY revenue DESC
       LIMIT $3`,
      [...range, limit]
    );

    res.json(rows.map((row) => toNumbers(row, ['units_sold', 'revenue'])));
  })
);

// GET /api/category-revenue?from=&to=
router.get(
  '/category-revenue',
  wrap(async (req, res) => {
    const range = dateRange(req, res);
    if (!range) return;

    const { rows } = await query(
      `SELECT category,
              SUM(revenue)             AS revenue,
              COUNT(DISTINCT order_id) AS orders
       FROM sales_fact
       WHERE order_date BETWEEN $1 AND $2
       GROUP BY category
       ORDER BY revenue DESC`,
      range
    );

    res.json(rows.map((row) => toNumbers(row, ['revenue', 'orders'])));
  })
);

// GET /api/orders?from=&to=&page=1&limit=20
router.get(
  '/orders',
  wrap(async (req, res) => {
    const range = dateRange(req, res);
    if (!range) return;
    const page = clampInt(req.query.page, 1, 1, Number.MAX_SAFE_INTEGER);
    const limit = clampInt(req.query.limit, 20, 1, 100);

    const countResult = await query(
      'SELECT COUNT(*) AS total FROM sales_fact WHERE order_date BETWEEN $1 AND $2',
      range
    );
    const total = Number(countResult.rows[0].total);

    const { rows } = await query(
      `SELECT external_order_id, order_date, customer_name, city, state,
              product_sku, product_name, category,
              quantity, unit_price, discount_percent, revenue
       FROM sales_fact
       WHERE order_date BETWEEN $1 AND $2
       ORDER BY order_date DESC, order_id DESC
       LIMIT $3 OFFSET $4`,
      [...range, limit, (page - 1) * limit]
    );

    res.json({
      page,
      limit,
      total,
      total_pages: Math.max(Math.ceil(total / limit), 1),
      data: rows.map((row) =>
        toNumbers(row, ['quantity', 'unit_price', 'discount_percent', 'revenue'])
      ),
    });
  })
);

module.exports = router;
