// Rule-based Hinglish/English answers over real aggregates. Used when no
// GEMINI_API_KEY is configured (and as the fallback if AI fails), so
// "ask your data" always answers from the actual numbers, never invents.
const inr = (v) => '₹' + Math.round(Number(v) || 0).toLocaleString('en-IN');

function answerWithRules(question, ctx) {
  const q = String(question || '').toLowerCase();
  const { summary = {}, topProducts = [], categories = [], daily = [], anomalies = [] } = ctx;
  const has = (...words) => words.some((w) => q.includes(w));

  if (!Number(summary.total_orders)) {
    return 'Abhi data hi nahi hai — pehle "Load sample data" dabao ya apni sales CSV upload karo, phir main numbers se jawab dunga.';
  }
  if (has('top product', 'sabse zyada bik', 'best product', 'sabse best', 'top item', 'zyada bikne')) {
    const t = topProducts[0];
    return t
      ? `Sabse zyada kamaai ${t.product_name} se hui — ${inr(t.revenue)} (${Number(t.units_sold).toLocaleString('en-IN')} units, ${t.category} category).`
      : 'Product data nahi mila.';
  }
  if (has('category', 'categories')) {
    const c = categories[0];
    const list = categories.slice(0, 3).map((x) => `${x.category} ${inr(x.revenue)}`).join(', ');
    return c ? `Top category ${c.category} hai (${inr(c.revenue)}). Top 3: ${list}.` : 'Category data nahi mila.';
  }
  if (has('anomaly', 'unusual', 'ajeeb', 'spike', 'dip', 'gir', ' achanak')) {
    if (!anomalies.length) return 'Koi unusual din nahi mila — daily revenue normal range me raha.';
    const a = anomalies[0];
    return `${anomalies.length} unusual din mile. Sabse bada: ${a.date} ko ${inr(a.revenue)} (${a.direction === 'spike' ? 'normal se bahut zyada' : 'normal se bahut kam'}). Insights panel me poori list hai.`;
  }
  if (has('trend', 'growth', 'badha', 'badh', 'kam hua', 'performance', 'kaisa chal')) {
    if (daily.length >= 14) {
      const half = Math.floor(daily.length / 2);
      const avg = (xs) => xs.reduce((s, d) => s + Number(d.revenue), 0) / xs.length;
      const first = avg(daily.slice(0, half)); const second = avg(daily.slice(half));
      const change = first ? ((second - first) / first) * 100 : 0;
      return `Trend ${change >= 0 ? 'upar' : 'neeche'} hai: pehle half me average ${inr(first)}/din, dusre half me ${inr(second)}/din (${change >= 0 ? '+' : ''}${change.toFixed(1)}%).`;
    }
    return 'Trend ke liye kam se kam 2 hafte ka data chahiye.';
  }
  if (has('best day', 'sabse achha din', 'sabse zyada sale wala din', 'highest')) {
    const best = [...daily].sort((a, b) => Number(b.revenue) - Number(a.revenue))[0];
    return best ? `Sabse best din ${best.date} tha — ${inr(best.revenue)} (${best.orders} orders).` : 'Daily data nahi mila.';
  }
  if (has('order', 'kitne order', 'aov', 'average')) {
    return `Total ${Number(summary.total_orders).toLocaleString('en-IN')} orders, ${Number(summary.total_units || 0).toLocaleString('en-IN')} units, average order value ${inr(summary.avg_order_value)}.`;
  }
  // Default: headline numbers (covers revenue/kamaai/total/sales questions).
  return `Total revenue ${inr(summary.total_revenue)} hai — ${Number(summary.total_orders).toLocaleString('en-IN')} orders, ${Number(summary.total_units || 0).toLocaleString('en-IN')} units, average order ${inr(summary.avg_order_value)}.${topProducts[0] ? ` Top product: ${topProducts[0].product_name} (${inr(topProducts[0].revenue)}).` : ''} Aur pooch sakte ho: "top product kaun sa hai?", "trend kaisa hai?", "koi unusual din?"`;
}

module.exports = { answerWithRules };
