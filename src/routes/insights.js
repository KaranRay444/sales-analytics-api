// Insights, daily series and CSV exports over the sales_fact view.
const express = require('express');
const { query } = require('../db');
const { isValidDateString } = require('../utils/csvValidator');
const { buildInsights } = require('../utils/insights');
const { sendCsv } = require('../utils/csvExport');

const router = express.Router();
const wrap = (fn) => (req, res, next) => fn(req, res, next).catch(next);

function dateRange(req, res) {
  const from = req.query.from || '1900-01-01';
  const to = req.query.to || '2999-12-31';
  if (!isValidDateString(from) || !isValidDateString(to) || from > to) {
    res.status(400).json({ error: 'from and to must be valid YYYY-MM-DD dates, from not after to' });
    return null;
  }
  return [from, to];
}
const num = (row, fields) => {
  const out = { ...row };
  fields.forEach((f) => { if (out[f] != null) out[f] = Number(out[f]); });
  return out;
};
const iso = (v) => (v instanceof Date ? v.toISOString().slice(0, 10) : String(v).slice(0, 10));

async function dailySeries(range) {
  const { rows } = await query(
    `SELECT order_date AS date, SUM(revenue) AS revenue, COUNT(DISTINCT order_id) AS orders
     FROM sales_fact WHERE order_date BETWEEN $1 AND $2
     GROUP BY order_date ORDER BY order_date`, range);
  return rows.map((r) => ({ date: iso(r.date), revenue: Number(r.revenue), orders: Number(r.orders) }));
}

// GET /api/daily — revenue per day (feeds the trend chart + anomalies)
router.get('/daily', wrap(async (req, res) => {
  const range = dateRange(req, res); if (!range) return;
  res.json(await dailySeries(range));
}));

// GET /api/insights — plain-language cards + anomaly list
router.get('/insights', wrap(async (req, res) => {
  const range = dateRange(req, res); if (!range) return;
  const [daily, top, cats, summary] = await Promise.all([
    dailySeries(range),
    query(`SELECT product_name, category, SUM(quantity) AS units_sold, SUM(revenue) AS revenue
           FROM sales_fact WHERE order_date BETWEEN $1 AND $2
           GROUP BY product_name, category ORDER BY revenue DESC LIMIT 5`, range),
    query(`SELECT category, SUM(revenue) AS revenue, COUNT(DISTINCT order_id) AS orders
           FROM sales_fact WHERE order_date BETWEEN $1 AND $2
           GROUP BY category ORDER BY revenue DESC`, range),
    query(`SELECT COALESCE(SUM(revenue),0) AS total_revenue, COUNT(DISTINCT order_id) AS total_orders
           FROM sales_fact WHERE order_date BETWEEN $1 AND $2`, range),
  ]);
  const result = buildInsights({
    daily,
    topProducts: top.rows.map((r) => num(r, ['units_sold', 'revenue'])),
    categories: cats.rows.map((r) => num(r, ['revenue', 'orders'])),
    summary: num(summary.rows[0], ['total_revenue', 'total_orders']),
  });
  res.json({ ...result, days: daily.length });
}));

// GET /api/export/orders.csv | top-products.csv | daily.csv
router.get('/export/orders.csv', wrap(async (req, res) => {
  const range = dateRange(req, res); if (!range) return;
  const { rows } = await query(
    `SELECT external_order_id, order_date, customer_name, city, state, product_sku,
            product_name, category, quantity, unit_price, discount_percent, revenue
     FROM sales_fact WHERE order_date BETWEEN $1 AND $2
     ORDER BY order_date DESC LIMIT 10000`, range);
  sendCsv(res, 'orders.csv',
    ['external_order_id', 'order_date', 'customer_name', 'city', 'state', 'product_sku',
     'product_name', 'category', 'quantity', 'unit_price', 'discount_percent', 'revenue'],
    rows.map((r) => ({ ...r, order_date: iso(r.order_date) })));
}));
router.get('/export/top-products.csv', wrap(async (req, res) => {
  const range = dateRange(req, res); if (!range) return;
  const { rows } = await query(
    `SELECT product_sku, product_name, category, SUM(quantity) AS units_sold, SUM(revenue) AS revenue
     FROM sales_fact WHERE order_date BETWEEN $1 AND $2
     GROUP BY product_sku, product_name, category ORDER BY revenue DESC LIMIT 100`, range);
  sendCsv(res, 'top-products.csv',
    ['product_sku', 'product_name', 'category', 'units_sold', 'revenue'], rows);
}));
router.get('/export/daily.csv', wrap(async (req, res) => {
  const range = dateRange(req, res); if (!range) return;
  sendCsv(res, 'daily-revenue.csv', ['date', 'revenue', 'orders'], await dailySeries(range));
}));

module.exports = router;
module.exports.dailySeries = dailySeries;
