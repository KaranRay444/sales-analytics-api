// One-click sample dataset: a realistic generic restaurant's last 90 days
// of item sales. Deterministic (seeded PRNG) so every load is identical,
// dates end yesterday so the "not in the future" validator passes, and a
// weekend lift + two spike days + one dip day make charts and anomaly
// insights meaningful immediately. No real business or client names.

const MENU = [
  ['MENU001', 'Masala Dosa', 'South Indian', 149],
  ['MENU002', 'Idli Sambar (4 pc)', 'South Indian', 99],
  ['MENU003', 'Paneer Butter Masala', 'North Indian', 279],
  ['MENU004', 'Dal Tadka', 'North Indian', 199],
  ['MENU005', 'Butter Naan', 'Breads', 59],
  ['MENU006', 'Veg Biryani', 'Rice & Biryani', 229],
  ['MENU007', 'Chicken Biryani', 'Rice & Biryani', 319],
  ['MENU008', 'Hakka Noodles', 'Chinese', 199],
  ['MENU009', 'Manchurian Bowl', 'Chinese', 219],
  ['MENU010', 'Cold Coffee', 'Beverages', 129],
  ['MENU011', 'Masala Chai', 'Beverages', 49],
  ['MENU012', 'Gulab Jamun (2 pc)', 'Desserts', 89],
];
const CUSTOMERS = [
  ['CUST101', 'Aarav Shah', 'Surat'], ['CUST102', 'Meera Patel', 'Ahmedabad'],
  ['CUST103', 'Rohan Verma', 'Vadodara'], ['CUST104', 'Sneha Iyer', 'Rajkot'],
  ['CUST105', 'Kabir Singh', 'Surat'], ['CUST106', 'Priya Nair', 'Surat'],
  ['CUST107', 'Dev Joshi', 'Ahmedabad'], ['CUST108', 'Ananya Rao', 'Surat'],
  ['CUST109', 'Vikram Mehta', 'Vadodara'], ['CUST110', 'Isha Kapoor', 'Ahmedabad'],
];

// Small deterministic PRNG (mulberry32) — same sample on every machine.
function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function isoDaysAgo(daysAgo, from = new Date()) {
  const d = new Date(Date.UTC(from.getUTCFullYear(), from.getUTCMonth(), from.getUTCDate()));
  d.setUTCDate(d.getUTCDate() - daysAgo);
  return d.toISOString().slice(0, 10);
}

/** Returns row objects in the sales-import shape (all values strings). */
function generateSampleRows({ days = 90, today = new Date() } = {}) {
  const rand = rng(20261224);
  const rows = [];
  let orderSeq = 1;
  for (let ago = days; ago >= 1; ago--) {
    const date = isoDaysAgo(ago, today);
    const dow = new Date(`${date}T00:00:00Z`).getUTCDay();
    const weekend = dow === 0 || dow === 6;
    // Gentle growth over the quarter + weekend lift.
    let ordersToday = Math.round((9 + (days - ago) * 0.045) * (weekend ? 1.55 : 1) * (0.8 + rand() * 0.45));
    if (ago === 21) ordersToday = Math.round(ordersToday * 3.1); // festival spike
    if (ago === 47) ordersToday = Math.round(ordersToday * 2.7); // bulk/catering spike
    if (ago === 33) ordersToday = Math.max(1, Math.round(ordersToday * 0.07)); // rain/closure dip
    for (let o = 0; o < ordersToday; o++) {
      const [custId, custName, city] = CUSTOMERS[Math.floor(rand() * CUSTOMERS.length)];
      const orderId = `SAMPLE-${String(orderSeq++).padStart(5, '0')}`;
      const lines = 1 + Math.floor(rand() * 3);
      const picked = new Set();
      for (let l = 0; l < lines; l++) {
        let idx = Math.floor(rand() * MENU.length);
        while (picked.has(idx)) idx = (idx + 1) % MENU.length;
        picked.add(idx);
        const [sku, name, category, price] = MENU[idx];
        rows.push({
          order_id: orderId, order_date: date, customer_id: custId,
          customer_name: custName, city, state: 'Gujarat',
          product_sku: sku, product_name: name, category,
          quantity: String(1 + Math.floor(rand() * 3)),
          unit_price: String(price),
          discount_percent: rand() < 0.18 ? String([5, 10, 15][Math.floor(rand() * 3)]) : '0',
          status: rand() < 0.03 ? 'cancelled' : 'completed',
        });
      }
    }
  }
  return rows;
}

const SAMPLE_FILE_NAME = 'sample_restaurant_sales.csv';
module.exports = { generateSampleRows, SAMPLE_FILE_NAME, MENU };
