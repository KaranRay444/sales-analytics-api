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
const {
  detectColumnMapping,
  parseUserMapping,
  applyMapping,
} = require('../src/utils/columnMapping');

describe('detectColumnMapping', () => {
  test('matches canonical headers exactly', () => {
    const headers = [
      'order_id', 'order_date', 'customer_id', 'product_sku',
      'quantity', 'unit_price', 'category',
    ];
    const { mapping, missingRequired, unmappedHeaders } =
      detectColumnMapping(headers);
    expect(missingRequired).toEqual([]);
    expect(mapping).toEqual({
      order_id: 'order_id',
      order_date: 'order_date',
      customer_id: 'customer_id',
      product_sku: 'product_sku',
      quantity: 'quantity',
      unit_price: 'unit_price',
      category: 'category',
    });
    expect(unmappedHeaders).toEqual([]);
  });

  test('matches billing-tool aliases regardless of case, spaces and underscores', () => {
    const headers = [
      'Bill No.', 'BILL_DATE', 'Customer Code', 'Item Code', 'Qty',
      'Rate', 'Customer Name', 'Item Name', 'Discount %', 'Order Status',
    ];
    const { mapping, missingRequired } = detectColumnMapping(headers);
    expect(missingRequired).toEqual([]);
    expect(mapping).toMatchObject({
      order_id: 'Bill No.',
      order_date: 'BILL_DATE',
      customer_id: 'Customer Code',
      product_sku: 'Item Code',
      quantity: 'Qty',
      unit_price: 'Rate',
      customer_name: 'Customer Name',
      product_name: 'Item Name',
      status: 'Order Status',
    });
  });

  test('canonical name wins over a looser alias in the same file', () => {
    const headers = [
      'order_id', 'order_date', 'customer_id', 'product_sku',
      'quantity', 'amount', 'unit_price',
    ];
    const { mapping, unmappedHeaders } = detectColumnMapping(headers);
    expect(mapping.unit_price).toBe('unit_price');
    expect(unmappedHeaders).toEqual(['amount']);
  });

  test('reports missing required fields and unmapped headers', () => {
    const { mapping, missingRequired, unmappedHeaders } =
      detectColumnMapping(['Bill No', 'Qty', 'Warehouse']);
    expect(mapping).toEqual({ order_id: 'Bill No', quantity: 'Qty' });
    expect(missingRequired).toEqual([
      'order_date', 'customer_id', 'product_sku', 'unit_price',
    ]);
    expect(unmappedHeaders).toEqual(['Warehouse']);
  });

  test('never assigns one header to two fields', () => {
    // "Item" is a product_name alias; it must not also fill product_sku.
    const { mapping, missingRequired } = detectColumnMapping([
      'order_id', 'order_date', 'customer_id', 'Item', 'quantity',
      'unit_price',
    ]);
    expect(mapping.product_name).toBe('Item');
    expect(mapping.product_sku).toBeUndefined();
    expect(missingRequired).toEqual(['product_sku']);
  });
});

describe('value-based column inference', () => {
  const headers = ['Bill No', 'Customer Code', 'Item Code', 'Col4', 'Col5', 'Col6'];
  const rows = [
    { 'Bill No': 'B1', 'Customer Code': 'C1', 'Item Code': 'S1', Col4: '03/10/2026', Col5: '2', Col6: '899.50' },
    { 'Bill No': 'B2', 'Customer Code': 'C2', 'Item Code': 'S2', Col4: '04/10/2026', Col5: '5', Col6: '1,299.00' },
    { 'Bill No': 'B3', 'Customer Code': 'C1', 'Item Code': 'S1', Col4: '05/10/2026', Col5: '1', Col6: '499.99' },
  ];

  test('infers date, quantity and price from values when headers mean nothing', () => {
    const { mapping, missingRequired, inferredFields } =
      detectColumnMapping(headers, rows);
    expect(missingRequired).toEqual([]);
    expect(mapping).toMatchObject({
      order_date: 'Col4',
      quantity: 'Col5',
      unit_price: 'Col6',
    });
    expect(inferredFields).toEqual(['order_date', 'quantity', 'unit_price']);
  });

  test('does not infer when two columns fit the same field', () => {
    const ambiguous = rows.map((row, index) => ({
      ...row,
      Col7: String(index + 3), // a second small-integer column
    }));
    const { mapping, missingRequired, inferredFields } =
      detectColumnMapping([...headers, 'Col7'], ambiguous);
    expect(mapping.quantity).toBeUndefined();
    expect(missingRequired).toEqual(['quantity']);
    expect(inferredFields).not.toContain('quantity');
    // The unambiguous fields are still inferred.
    expect(mapping.order_date).toBe('Col4');
    expect(mapping.unit_price).toBe('Col6');
  });

  test('never infers identifier fields, however code-like the values look', () => {
    const codeHeaders = ['Ref', 'Who', 'What', 'When', 'How Many', 'Cost'];
    const codeRows = [
      { Ref: 'B1001', Who: 'C2001', What: 'S3001', When: '2026-10-03', 'How Many': '2', Cost: '899.50' },
      { Ref: 'B1002', Who: 'C2002', What: 'S3002', When: '2026-10-04', 'How Many': '3', Cost: '499.00' },
    ];
    const { mapping, missingRequired } = detectColumnMapping(codeHeaders, codeRows);
    expect(mapping.order_id).toBeUndefined();
    expect(mapping.customer_id).toBeUndefined();
    expect(mapping.product_sku).toBeUndefined();
    expect(missingRequired).toEqual(['order_id', 'customer_id', 'product_sku']);
    expect(mapping).toMatchObject({
      order_date: 'When',
      quantity: 'How Many',
      unit_price: 'Cost',
    });
  });

  test('header matches win and inference stays off without rows', () => {
    const { mapping, inferredFields } = detectColumnMapping(headers);
    expect(mapping.order_date).toBeUndefined();
    expect(inferredFields).toEqual([]);

    const withQty = detectColumnMapping(
      ['Bill No', 'Customer Code', 'Item Code', 'Qty', 'Col5', 'Col6'],
      rows.map(({ Col5, ...rest }) => ({ ...rest, Qty: Col5 }))
    );
    expect(withQty.mapping.quantity).toBe('Qty');
    expect(withQty.inferredFields).not.toContain('quantity');
  });

  test('infers discount percent and status from their value shapes', () => {
    const extraHeaders = [...headers, 'Col7', 'Col8'];
    const extraRows = rows.map((row, index) => ({
      ...row,
      Col7: ['10%', '0%', '5%'][index],
      Col8: ['Delivered', 'Cancelled', 'Paid'][index],
    }));
    const { mapping, inferredFields } =
      detectColumnMapping(extraHeaders, extraRows);
    expect(mapping.discount_percent).toBe('Col7');
    expect(mapping.status).toBe('Col8');
    expect(inferredFields).toContain('discount_percent');
    expect(inferredFields).toContain('status');
  });

  test('rejects impossible dates instead of treating them as a date column', () => {
    const badRows = rows.map((row) => ({ ...row, Col4: '31/02/2026' }));
    const { mapping, missingRequired } = detectColumnMapping(headers, badRows);
    expect(mapping.order_date).toBeUndefined();
    expect(missingRequired).toContain('order_date');
  });
});

describe('parseUserMapping', () => {
  const headers = ['Ref', 'When', 'Who', 'What', 'How Many', 'Cost', 'Note'];

  test('accepts a complete mapping and skips empty optional fields', () => {
    const result = parseUserMapping(JSON.stringify({
      order_id: 'Ref',
      order_date: 'When',
      customer_id: 'Who',
      product_sku: 'What',
      quantity: 'How Many',
      unit_price: 'Cost',
      category: '',
    }), headers);
    expect(result.error).toBeUndefined();
    expect(result.mapping).toEqual({
      order_id: 'Ref',
      order_date: 'When',
      customer_id: 'Who',
      product_sku: 'What',
      quantity: 'How Many',
      unit_price: 'Cost',
    });
  });

  test('rejects unknown fields, unknown columns and reused columns', () => {
    expect(parseUserMapping('{"warehouse":"Ref"}', headers).error)
      .toMatch(/Unknown field/);
    expect(parseUserMapping('{"order_id":"Nope"}', headers).error)
      .toMatch(/not in the file/);
    expect(
      parseUserMapping('{"order_id":"Ref","customer_id":"Ref"}', headers).error
    ).toMatch(/more than one field/);
    expect(parseUserMapping('not json', headers).error).toMatch(/valid JSON/);
  });

  test('reports which required fields are still missing', () => {
    const result = parseUserMapping('{"order_id":"Ref"}', headers);
    expect(result.missingRequired).toEqual([
      'order_date', 'customer_id', 'product_sku', 'quantity', 'unit_price',
    ]);
  });
});

describe('applyMapping', () => {
  test('rewrites rows to canonical fields and normalizes values', () => {
    const rows = [{
      'Bill No': 'B1',
      'Bill Date': '03/10/2026',
      'Customer Code': 'C1',
      'Item Code': 'S1',
      Qty: '2',
      Rate: '₹1,200.50',
      Discount: '10%',
      Status: 'Delivered',
      Warehouse: 'Surat-1',
    }];
    const { mapping } = detectColumnMapping(Object.keys(rows[0]));
    expect(applyMapping(rows, mapping)).toEqual([{
      order_id: 'B1',
      order_date: '2026-10-03',
      customer_id: 'C1',
      product_sku: 'S1',
      quantity: '2',
      unit_price: '1200.50',
      discount_percent: '10',
      status: 'completed',
    }]);
  });

  test('normalizes month-name dates and leaves unknown values untouched', () => {
    const mapping = { order_date: 'When', status: 'State' };
    const [row] = applyMapping(
      [{ When: '3-Oct-2026', State: 'pending' }],
      mapping
    );
    expect(row.order_date).toBe('2026-10-03');
    // Unknown status passes through so row validation can report it.
    expect(row.status).toBe('pending');
  });
});

function fakeClient() {
  const calls = [];
  return {
    calls,
    release: jest.fn(),
    query: jest.fn(async (sql, params) => {
      calls.push({ sql, params });
      if (sql.includes('INSERT INTO import_batches')) return { rows: [{ id: 9 }] };
      if (sql.includes('INSERT INTO categories')) return { rows: [{ id: 11 }] };
      if (sql.includes('INSERT INTO products')) return { rows: [{ id: 22 }] };
      if (sql.includes('INSERT INTO customers')) return { rows: [{ id: 33 }] };
      if (sql.includes('INSERT INTO orders (')) return { rows: [{ id: 44 }] };
      return { rows: [] };
    }),
  };
}

beforeEach(() => {
  pool.connect.mockReset();
});

describe('POST /api/upload with flexible columns', () => {
  test('imports a file whose headers are aliases, not canonical names', async () => {
    const client = fakeClient();
    pool.connect.mockResolvedValue(client);

    const csv = [
      'Bill No,Bill Date,Customer Code,Customer Name,Item Code,Item Name,Qty,Rate,Discount,Status',
      'B1,03/10/2026,C1,Asha,S1,Mouse,2,"₹899",10,Delivered',
    ].join('\n');

    const res = await request(app)
      .post('/api/upload')
      .set(authHeader)
      .attach('file', Buffer.from(csv), 'bills.csv');

    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({ inserted_rows: 1, rejected_rows: 0 });
    expect(res.body.column_mapping).toMatchObject({
      order_id: 'Bill No',
      quantity: 'Qty',
      unit_price: 'Rate',
    });

    const orderInsert = client.calls.find((c) => c.sql.includes('INSERT INTO orders ('));
    expect(orderInsert.params).toEqual(['B1', 33, '2026-10-03', 'completed', 9]);
    const itemInsert = client.calls.find((c) => c.sql.includes('INSERT INTO order_items'));
    expect(itemInsert.params).toEqual([44, 22, '2', '899', '10']);
  });

  test('returns headers and a suggested mapping when a required field is unmatched', async () => {
    const csv = [
      'Ref,When,Who,What,How Many,Cost',
      'B1,2026-10-03,C1,S1,2,899',
    ].join('\n');

    const res = await request(app)
      .post('/api/upload')
      .set(authHeader)
      .attach('file', Buffer.from(csv), 'bills.csv');

    expect(res.status).toBe(400);
    expect(res.body.code).toBe('column_mapping_required');
    expect(res.body.headers).toEqual(['Ref', 'When', 'Who', 'What', 'How Many', 'Cost']);
    // Identifier fields are never guessed, but the date, quantity and
    // price columns are inferred from their values and pre-filled.
    expect(res.body.missing_required).toEqual([
      'order_id', 'customer_id', 'product_sku',
    ]);
    expect(res.body.suggested_mapping).toEqual({
      order_date: 'When',
      quantity: 'How Many',
      unit_price: 'Cost',
    });
    expect(res.body.inferred_fields).toEqual([
      'order_date', 'quantity', 'unit_price',
    ]);
    expect(res.body.required_fields).toContain('unit_price');
    expect(pool.connect).not.toHaveBeenCalled();
  });

  test('imports when only date, quantity and price headers are meaningless', async () => {
    const client = fakeClient();
    pool.connect.mockResolvedValue(client);

    const csv = [
      'Bill No,Customer Code,Item Code,Col4,Col5,Col6',
      'B1,C1,S1,03/10/2026,2,899.50',
      'B2,C2,S2,04/10/2026,5,"1,299.00"',
    ].join('\n');

    const res = await request(app)
      .post('/api/upload')
      .set(authHeader)
      .attach('file', Buffer.from(csv), 'bills.csv');

    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({ inserted_rows: 2, rejected_rows: 0 });
    expect(res.body.inferred_fields).toEqual([
      'order_date', 'quantity', 'unit_price',
    ]);
    expect(res.body.column_mapping).toMatchObject({
      order_date: 'Col4',
      quantity: 'Col5',
      unit_price: 'Col6',
    });
  });

  test('imports after the user supplies the mapping from the mapping step', async () => {
    const client = fakeClient();
    pool.connect.mockResolvedValue(client);

    const csv = [
      'Ref,When,Who,What,How Many,Cost',
      'B1,2026-10-03,C1,S1,2,899',
    ].join('\n');
    const mapping = JSON.stringify({
      order_id: 'Ref',
      order_date: 'When',
      customer_id: 'Who',
      product_sku: 'What',
      quantity: 'How Many',
      unit_price: 'Cost',
    });

    const res = await request(app)
      .post('/api/upload')
      .set(authHeader)
      .field('mapping', mapping)
      .attach('file', Buffer.from(csv), 'bills.csv');

    expect(res.status).toBe(201);
    expect(res.body.inserted_rows).toBe(1);
    expect(res.body.column_mapping.order_id).toBe('Ref');
  });

  test('rejects an invalid user mapping without touching the database', async () => {
    const csv = [
      'Ref,When,Who,What,How Many,Cost',
      'B1,2026-10-03,C1,S1,2,899',
    ].join('\n');

    const res = await request(app)
      .post('/api/upload')
      .set(authHeader)
      .field('mapping', JSON.stringify({ order_id: 'Ref', quantity: 'Ref' }))
      .attach('file', Buffer.from(csv), 'bills.csv');

    expect(res.status).toBe(400);
    expect(res.body.code).toBe('column_mapping_required');
    expect(res.body.error).toMatch(/more than one field/);
    expect(pool.connect).not.toHaveBeenCalled();
  });
});
