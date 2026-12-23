const fs = require('fs');
const path = require('path');
const {
  parseCsv,
  validateHeaders,
  validateRow,
} = require('../src/utils/csvValidator');

const HEADER =
  'order_id,order_date,customer_id,customer_name,city,state,product_sku,product_name,category,quantity,unit_price,discount_percent,status';

function validRow(overrides = {}) {
  return {
    order_id: 'ORD1',
    order_date: '2026-10-03',
    customer_id: 'CUST1',
    product_sku: 'SKU1',
    quantity: '2',
    unit_price: '499',
    discount_percent: '10',
    status: 'completed',
    ...overrides,
  };
}

describe('parseCsv', () => {
  test('parses headers and rows', () => {
    const { headers, rows } = parseCsv(`${HEADER}\nORD1,2026-10-03,C1,Asha,Surat,Gujarat,S1,Mouse,Electronics,2,899,10,completed`);
    expect(headers).toContain('order_id');
    expect(rows).toHaveLength(1);
    expect(rows[0].customer_name).toBe('Asha');
    expect(rows[0].quantity).toBe('2');
  });

  test('handles quoted fields containing commas and escaped quotes', () => {
    const csv = 'order_id,customer_name\nORD1,"Shah, Aarav"\nORD2,"Say ""hello"""';
    const { rows } = parseCsv(csv);
    expect(rows[0].customer_name).toBe('Shah, Aarav');
    expect(rows[1].customer_name).toBe('Say "hello"');
  });

  test('handles CRLF line endings, a BOM and blank lines', () => {
    const csv = '\uFEFForder_id,quantity\r\nORD1,2\r\n\r\nORD2,3\r\n';
    const { headers, rows } = parseCsv(csv);
    expect(headers).toEqual(['order_id', 'quantity']);
    expect(rows).toHaveLength(2);
  });

  test('returns empty result for empty input', () => {
    expect(parseCsv('')).toEqual({ headers: [], rows: [] });
    expect(parseCsv('\n\n')).toEqual({ headers: [], rows: [] });
  });

  test('trims whitespace around values', () => {
    const { rows } = parseCsv('order_id, quantity \n ORD1 , 2 ');
    expect(rows[0]).toEqual({ order_id: 'ORD1', quantity: '2' });
  });
});

describe('validateHeaders', () => {
  test('accepts the full header set', () => {
    expect(validateHeaders(HEADER.split(','))).toBeNull();
  });

  test('reports every missing required column', () => {
    const message = validateHeaders(['order_id', 'quantity']);
    expect(message).toContain('order_date');
    expect(message).toContain('customer_id');
    expect(message).toContain('product_sku');
    expect(message).toContain('unit_price');
  });
});

describe('validateRow', () => {
  test('accepts a valid row', () => {
    expect(validateRow(validRow())).toBeNull();
  });

  test('accepts a row without optional fields', () => {
    const row = validRow();
    delete row.discount_percent;
    delete row.status;
    expect(validateRow(row)).toBeNull();
  });

  test('rejects missing required values', () => {
    expect(validateRow(validRow({ order_id: '' }))).toBe('order_id is required');
    expect(validateRow(validRow({ unit_price: '' }))).toBe('unit_price is required');
  });

  test('rejects malformed and impossible dates', () => {
    expect(validateRow(validRow({ order_date: '03-10-2026' }))).toMatch(/YYYY-MM-DD/);
    expect(validateRow(validRow({ order_date: '2026-02-30' }))).toMatch(/YYYY-MM-DD/);
    expect(validateRow(validRow({ order_date: 'not-a-date' }))).toMatch(/YYYY-MM-DD/);
  });

  test('rejects future order dates', () => {
    expect(validateRow(validRow({ order_date: '2999-01-01' }))).toMatch(/future/);
  });

  test('rejects non-positive or fractional quantities', () => {
    expect(validateRow(validRow({ quantity: '0' }))).toMatch(/quantity/);
    expect(validateRow(validRow({ quantity: '-2' }))).toMatch(/quantity/);
    expect(validateRow(validRow({ quantity: '1.5' }))).toMatch(/quantity/);
    expect(validateRow(validRow({ quantity: 'two' }))).toMatch(/quantity/);
  });

  test('rejects negative or non-numeric prices', () => {
    expect(validateRow(validRow({ unit_price: '-10' }))).toMatch(/unit_price/);
    expect(validateRow(validRow({ unit_price: 'free' }))).toMatch(/unit_price/);
  });

  test('rejects discounts outside 0-100', () => {
    expect(validateRow(validRow({ discount_percent: '101' }))).toMatch(/discount_percent/);
    expect(validateRow(validRow({ discount_percent: '-5' }))).toMatch(/discount_percent/);
  });

  test('rejects unknown statuses but accepts any casing of known ones', () => {
    expect(validateRow(validRow({ status: 'shipped' }))).toMatch(/status/);
    expect(validateRow(validRow({ status: 'Completed' }))).toBeNull();
    expect(validateRow(validRow({ status: 'RETURNED' }))).toBeNull();
  });
});

describe('sample_sales.csv fixture', () => {
  const csv = fs.readFileSync(path.join(__dirname, '..', 'db', 'sample_sales.csv'), 'utf8');
  const { headers, rows } = parseCsv(csv);

  test('has valid headers and 12 rows that all pass validation', () => {
    expect(validateHeaders(headers)).toBeNull();
    expect(rows).toHaveLength(12);
    for (const row of rows) {
      expect(validateRow(row)).toBeNull();
    }
  });

  test('completed orders add up to the documented totals', () => {
    const completed = rows.filter((row) => row.status === 'completed');
    const revenue = completed.reduce(
      (sum, row) =>
        sum + Number(row.quantity) * Number(row.unit_price) * (1 - Number(row.discount_percent) / 100),
      0
    );
    const units = completed.reduce((sum, row) => sum + Number(row.quantity), 0);

    expect(completed).toHaveLength(10);
    expect(revenue).toBeCloseTo(19903.95, 2);
    expect(units).toBe(17);
  });
});
