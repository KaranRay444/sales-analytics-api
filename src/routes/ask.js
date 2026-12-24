// "Ask your data" in Hinglish or English.
// With GEMINI_API_KEY set, Gemini answers from aggregate context only
// (summary, top products, categories, daily totals — never raw rows).
// Without it, a rule-based engine answers common questions from the same
// aggregates and the response says so honestly (source: "rules").
const express = require('express');
const { query } = require('../db');
const { buildInsights } = require('../utils/insights');
const { answerWithRules } = require('../utils/askRules');
const { extractText } = require('../utils/aiColumnMapping');
const { dailySeries } = require('./insights');

const router = express.Router();
const INTERACTIONS_URL = 'https://generativelanguage.googleapis.com/v1beta/interactions';

async function loadContext() {
  const range = ['1900-01-01', '2999-12-31'];
  const [summary, top, cats, daily] = await Promise.all([
    query(`SELECT COALESCE(SUM(revenue),0) AS total_revenue, COUNT(DISTINCT order_id) AS total_orders,
                  COALESCE(SUM(quantity),0) AS total_units,
                  CASE WHEN COUNT(DISTINCT order_id)=0 THEN 0
                       ELSE SUM(revenue)/COUNT(DISTINCT order_id) END AS avg_order_value
           FROM sales_fact`, []),
    query(`SELECT product_name, category, SUM(quantity) AS units_sold, SUM(revenue) AS revenue
           FROM sales_fact GROUP BY product_name, category ORDER BY revenue DESC LIMIT 5`, []),
    query(`SELECT category, SUM(revenue) AS revenue, COUNT(DISTINCT order_id) AS orders
           FROM sales_fact GROUP BY category ORDER BY revenue DESC`, []),
    dailySeries(range),
  ]);
  const numify = (rows, fields) => rows.map((r) => {
    const o = { ...r }; fields.forEach((f) => { o[f] = Number(o[f]); }); return o;
  });
  const s = summary.rows[0];
  const ctx = {
    summary: {
      total_revenue: Number(s.total_revenue), total_orders: Number(s.total_orders),
      total_units: Number(s.total_units), avg_order_value: Number(s.avg_order_value),
    },
    topProducts: numify(top.rows, ['units_sold', 'revenue']),
    categories: numify(cats.rows, ['revenue', 'orders']),
    daily,
  };
  ctx.anomalies = buildInsights(ctx).anomalies;
  return ctx;
}

async function askGemini(question, ctx, fetchImpl = fetch) {
  const prompt = [
    'You answer questions about a sales dataset in the same language style as the question (Hinglish questions get Hinglish answers).',
    'Use ONLY the aggregate data below. Never invent numbers. Keep it to 2-4 short sentences, amounts in ₹.',
    `Question: ${question}`,
    `Data: ${JSON.stringify({ ...ctx, daily: ctx.daily.slice(-30) })}`,
  ].join('\n');
  const res = await fetchImpl(INTERACTIONS_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-goog-api-key': process.env.GEMINI_API_KEY },
    body: JSON.stringify({
      model: process.env.GEMINI_MODEL || 'gemini-4-hydrogen',
      input: prompt,
      store: false,
    }),
    signal: AbortSignal.timeout(20000),
  });
  if (!res.ok) throw new Error(`Gemini HTTP ${res.status}`);
  const text = extractText(await res.json());
  if (!text) throw new Error('Empty AI reply');
  return text.trim();
}

router.get('/status', (req, res) => {
  res.json({
    aiConfigured: Boolean(process.env.GEMINI_API_KEY),
    mode: process.env.GEMINI_API_KEY ? 'ai' : 'rules',
    note: process.env.GEMINI_API_KEY
      ? 'AI answers from aggregate data.'
      : 'AI is not configured (set GEMINI_API_KEY). Built-in answers cover revenue, top product, category, trend, best day and unusual days.',
  });
});

router.post('/', async (req, res, next) => {
  const question = String(req.body?.question || '').trim();
  if (!question) return res.status(400).json({ error: 'Ask a question, e.g. "top product kaun sa hai?"' });
  if (question.length > 500) return res.status(400).json({ error: 'Question is too long (max 500 characters).' });
  try {
    const ctx = await loadContext();
    if (process.env.GEMINI_API_KEY) {
      try {
        const answer = await askGemini(question, ctx);
        return res.json({ answer, source: 'ai', aiConfigured: true });
      } catch (err) {
        console.error('Ask AI failed, using rules:', err.message);
      }
    }
    return res.json({
      answer: answerWithRules(question, ctx),
      source: 'rules',
      aiConfigured: Boolean(process.env.GEMINI_API_KEY),
    });
  } catch (err) { return next(err); }
});

module.exports = router;
module.exports.askGemini = askGemini;
module.exports.loadContext = loadContext;
