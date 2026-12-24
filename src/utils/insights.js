// Auto-insights over daily revenue + product/category aggregates.
// Pure functions (no DB) so they are unit-testable and reusable for the
// sample dataset and uploaded data alike.

function mean(xs) { return xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0; }
function median(sorted) {
  if (!sorted.length) return 0;
  const m = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[m] : (sorted[m - 1] + sorted[m]) / 2;
}
function quantile(sorted, q) {
  if (!sorted.length) return 0;
  const pos = (sorted.length - 1) * q;
  const base = Math.floor(pos);
  const rest = pos - base;
  return sorted[base + 1] !== undefined
    ? sorted[base] + rest * (sorted[base + 1] - sorted[base])
    : sorted[base];
}
const inr = (v) => '₹' + Math.round(Number(v) || 0).toLocaleString('en-IN');
const pct = (v) => `${v >= 0 ? '+' : ''}${v.toFixed(1)}%`;

/**
 * Flag unusual days. A day is anomalous when it sits outside the
 * 1.5×IQR fence AND its z-score is at least 2 — requiring both keeps
 * small/noisy series from flagging normal wobble. Needs >= 7 days.
 * daily: [{date:'YYYY-MM-DD', revenue:Number, orders:Number}]
 */
function detectAnomalies(daily) {
  const rows = (daily || []).filter((d) => Number.isFinite(Number(d.revenue)));
  if (rows.length < 7) return [];
  const values = rows.map((d) => Number(d.revenue));
  const sorted = [...values].sort((a, b) => a - b);
  const med = median(sorted);
  // Weekday adjustment: weekends naturally earn more, so judge each day
  // against the median of its own weekday (ratio), not the raw amount.
  const byWeekday = Array.from({ length: 7 }, () => []);
  rows.forEach((d) => byWeekday[new Date(`${d.date}T00:00:00Z`).getUTCDay()].push(Number(d.revenue)));
  const weekdayMedian = byWeekday.map((xs) => (xs.length >= 3 ? median([...xs].sort((a, b) => a - b)) : med));
  const ratios = rows.map((d, i) => values[i] / (weekdayMedian[new Date(`${d.date}T00:00:00Z`).getUTCDay()] || med || 1));
  const sortedRatios = [...ratios].sort((a, b) => a - b);
  const q1 = quantile(sortedRatios, 0.25);
  const q3 = quantile(sortedRatios, 0.75);
  const iqr = q3 - q1;
  const ratioMed = median(sortedRatios);
  const mad = median(ratios.map((v) => Math.abs(v - ratioMed)).sort((a, b) => a - b)) || 0.01;
  const low = q1 - 1.5 * iqr;
  const high = q3 + 1.5 * iqr;
  return rows
    .map((d, i) => {
      const revenue = values[i];
      const ratio = ratios[i];
      const z = (0.6745 * (ratio - ratioMed)) / mad;
      const outside = ratio > high || ratio < low;
      if (!outside || Math.abs(z) < 3.5) return null;
      const spike = ratio > 1;
      return {
        date: d.date,
        revenue,
        orders: Number(d.orders || 0),
        zScore: Math.round(z * 100) / 100,
        direction: spike ? 'spike' : 'dip',
        explanation: spike
          ? `${d.date} brought ${inr(revenue)}, about ${ratio.toFixed(1)}x a typical such weekday (${inr(med)} median day). Check for a bulk order, event, or a data-entry duplicate.`
          : `${d.date} brought only ${inr(revenue)}, about ${ratio.toFixed(1)}x a typical such weekday (${inr(med)} median day). Check for a closure, outage, or missing import.`,
      };
    })
    .filter(Boolean)
    .sort((a, b) => Math.abs(b.zScore) - Math.abs(a.zScore));
}

/**
 * Build plain-language insight cards.
 * input: { daily, topProducts:[{product_name,category,units_sold,revenue}],
 *          categories:[{category,revenue,orders}], summary }
 */
function buildInsights({ daily = [], topProducts = [], categories = [], summary = {} } = {}) {
  const insights = [];
  const totalRevenue = Number(summary.total_revenue || 0);
  const anomalies = detectAnomalies(daily);

  if (daily.length >= 14) {
    const half = Math.floor(daily.length / 2);
    const first = mean(daily.slice(0, half).map((d) => Number(d.revenue)));
    const second = mean(daily.slice(half).map((d) => Number(d.revenue)));
    if (first > 0) {
      const change = ((second - first) / first) * 100;
      insights.push({
        type: 'trend',
        title: change >= 0 ? 'Revenue is trending up' : 'Revenue is trending down',
        detail: `Average daily revenue moved from ${inr(first)} in the first half of the period to ${inr(second)} in the second half (${pct(change)}).`,
        value: Math.round(change * 10) / 10,
      });
    }
  }
  if (topProducts.length && totalRevenue > 0) {
    const top = topProducts[0];
    const share = (Number(top.revenue) / totalRevenue) * 100;
    insights.push({
      type: 'top-product',
      title: `${top.product_name} is the top earner`,
      detail: `${inr(top.revenue)} from ${Number(top.units_sold).toLocaleString('en-IN')} units — ${share.toFixed(1)}% of all revenue${share > 40 ? '. That is heavy concentration in one product; a stock-out would hurt.' : '.'}`,
      value: Math.round(share * 10) / 10,
    });
  }
  if (categories.length && totalRevenue > 0) {
    const top = categories[0];
    const share = (Number(top.revenue) / totalRevenue) * 100;
    insights.push({
      type: 'top-category',
      title: `${top.category} leads categories`,
      detail: `${inr(top.revenue)} (${share.toFixed(1)}% of revenue) across ${Number(top.orders).toLocaleString('en-IN')} orders.`,
      value: Math.round(share * 10) / 10,
    });
  }
  if (daily.length) {
    const best = [...daily].sort((a, b) => Number(b.revenue) - Number(a.revenue))[0];
    insights.push({
      type: 'best-day',
      title: `Best day: ${best.date}`,
      detail: `${inr(best.revenue)} from ${Number(best.orders || 0).toLocaleString('en-IN')} orders.`,
      value: Number(best.revenue),
    });
    // Weekday pattern (needs at least 2 full weeks to mean anything)
    if (daily.length >= 14) {
      const byDay = Array.from({ length: 7 }, () => []);
      daily.forEach((d) => byDay[new Date(`${d.date}T00:00:00Z`).getUTCDay()].push(Number(d.revenue)));
      const names = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
      const avgs = byDay.map((xs, i) => ({ day: names[i], avg: mean(xs), n: xs.length })).filter((x) => x.n >= 2);
      if (avgs.length >= 5) {
        avgs.sort((a, b) => b.avg - a.avg);
        insights.push({
          type: 'weekday',
          title: `${avgs[0].day}s are strongest, ${avgs[avgs.length - 1].day}s weakest`,
          detail: `${avgs[0].day} averages ${inr(avgs[0].avg)} a day vs ${inr(avgs[avgs.length - 1].avg)} on ${avgs[avgs.length - 1].day}. Staff and stock for the peak, run offers on the trough.`,
          value: Math.round(avgs[0].avg),
        });
      }
    }
  }
  anomalies.slice(0, 3).forEach((a) => insights.push({
    type: 'anomaly', title: a.direction === 'spike' ? `Unusual spike on ${a.date}` : `Unusual dip on ${a.date}`,
    detail: a.explanation, value: a.revenue,
  }));
  if (!insights.length) {
    insights.push({
      type: 'empty', title: 'Not enough data yet',
      detail: 'Load the sample dataset or upload a sales CSV and insights (trend, top products, unusual days) will appear here.',
      value: 0,
    });
  }
  return { insights, anomalies };
}

module.exports = { buildInsights, detectAnomalies };
