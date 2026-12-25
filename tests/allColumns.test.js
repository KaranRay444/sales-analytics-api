jest.mock('../src/db', () => ({
  query: jest.fn(),
  pool: { connect: jest.fn() },
  ensureSchema: jest.fn().mockResolvedValue(undefined),
  isDatabaseConfigured: true,
}));

const request = require('supertest');
const XLSX = require('@e965/xlsx');
const app = require('../src/app');
const { signToken } = require('../src/utils/auth');
const authHeader = { Authorization: `Bearer ${signToken({ sub: '7', email: 'asha@example.in', name: 'Asha' })}` };
const { pool, query } = require('../src/db');
const {
  parseTableFile,
  inferColumnTypes,
} = require('../src/utils/tableParser');
const { checkDiscrepancy, detectColumns } = require('../src/utils/discrepancy');
const { validateAiMapping } = require('../src/utils/aiColumnMapping');
const { parseCsv } = require('../src/utils/csvValidator');

function makeExcel(rows, bookType = 'xlsx') {
  const sheet = XLSX.utils.aoa_to_sheet(rows);
  const workbook = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(workbook, sheet, 'Sheet1');
  return XLSX.write(workbook, { type: 'buffer', bookType });
}

describe('parseTableFile — every column kept', () => {
  test('CSV: duplicate and blank headers are renamed, not dropped', () => {
    const parsed = parseTableFile({
      originalname: 'report.csv',
      buffer: Buffer.from('Item,Qty,Qty,,Supplier\nRice,10,2,extra,Sharma\n'),
    });
    expect(parsed.headers).toEqual(['Item', 'Qty', 'Qty_2', 'column_4', 'Supplier']);
    expect(parsed.rows[0]).toEqual({
      Item: 'Rice',
      Qty: '10',
      Qty_2: '2',
      column_4: 'extra',
      Supplier: 'Sharma',
    });
  });

  test('xlsx: first sheet, numbers and dates as values, blank rows skipped', () => {
    const buffer = makeExcel([
      ['Item', 'Qty', 'Qty', '', 'When'],
      ['Rice', 10, 2, 'x', new Date(Date.UTC(2026, 11, 24))],
      [],
      ['Oil', null, 3, 'y', new Date(Date.UTC(2026, 11, 25))],
    ]);
    const parsed = parseTableFile({ originalname: 'stock.xlsx', buffer });
    expect(parsed.format).toBe('xlsx');
    expect(parsed.headers).toEqual(['Item', 'Qty', 'Qty_2', 'column_4', 'When']);
    expect(parsed.rows).toHaveLength(2);
    expect(parsed.rows[0].Qty).toBe(10);
    expect(parsed.rows[0].When).toBe('2026-12-24');
    expect(parsed.rows[1].Qty).toBeNull();
  });

  test('xls (legacy Excel) is parsed too', () => {
    const buffer = makeExcel(
      [
        ['Item', 'Closing'],
        ['Rice', 80],
      ],
      'xls'
    );
    const parsed = parseTableFile({ originalname: 'old.xls', buffer });
    expect(parsed.format).toBe('xls');
    expect(parsed.rows).toEqual([{ Item: 'Rice', Closing: 80 }]);
  });

  test('corrupt / mismatched / unsupported files are a clear 400', () => {
    const cases = [
      { originalname: 'a.xlsx', buffer: Buffer.from('not excel') },
      { originalname: 'a.xls', buffer: Buffer.from('Item,Qty\nRice,5') },
      { originalname: 'a.txt', buffer: Buffer.from('hello') },
      {
        originalname: 'a.csv',
        buffer: makeExcel([['Item'], ['Rice']]),
      },
    ];
    for (const file of cases) {
      try {
        parseTableFile(file);
        throw new Error('should have thrown');
      } catch (err) {
        expect(err.statusCode).toBe(400);
      }
    }
  });

  test('inferColumnTypes: number, date and text from values', () => {
    const columns = inferColumnTypes(
      ['Rate', 'When', 'Supplier', 'Mixed', 'Empty'],
      [
        { Rate: '1,200.50', When: '2026-12-24', Supplier: 'Sharma', Mixed: '5', Empty: null },
        { Rate: 900, When: '25/12/2026', Supplier: 'Gupta', Mixed: 'abc', Empty: null },
      ]
    );
    expect(columns).toEqual([
      { name: 'Rate', type: 'number' },
      { name: 'When', type: 'date' },
      { name: 'Supplier', type: 'text' },
      { name: 'Mixed', type: 'text' },
      { name: 'Empty', type: 'text' },
    ]);
  });
});

describe('discrepancy — all columns compared', () => {
  const a = [
    'Item,Opening,Closing,Supplier Name,Rate Per Kg,Only In A,S.No',
    'Rice,100,80,Sharma Traders,50,hello,1',
    'Oil,50,40,Gupta,90,x,2',
  ].join('\n');
  const b = [
    'Item,Opening,Closing,supplier_name,rate_per_kg,Extra B',
    'Rice,100,70,Verma Traders,55,y',
    'Oil,50,40,Gupta,90,z',
  ].join('\n');

  test('unknown columns become custom; every header is listed', () => {
    const result = checkDiscrepancy(a, b);
    expect(result.mapping.reportA.detectedColumns.map((c) => c.header)).toEqual([
      'Item',
      'Opening',
      'Closing',
      'Supplier Name',
      'Rate Per Kg',
      'Only In A',
      'S.No',
    ]);
    expect(result.mapping.reportA.custom).toMatchObject({
      'custom:supplier_name': 'Supplier Name',
      'custom:rate_per_kg': 'Rate Per Kg',
      'custom:only_in_a': 'Only In A',
    });
    // Only the serial index column is ignored, and it is still listed.
    expect(result.mapping.reportA.ignoredHeaders).toEqual(['S.No']);
    expect(result.mapping.reportA.detectedColumns.at(-1)).toMatchObject({
      header: 'S.No',
      kind: 'ignored',
    });
  });

  test('custom numeric columns are compared as measures', () => {
    const result = checkDiscrepancy(a, b);
    expect(result.mapping.commonMeasures).toContain('custom:rate_per_kg');
    const row = result.discrepancies.find((r) => r.measure === 'custom:rate_per_kg');
    expect(row).toMatchObject({
      measureLabel: 'Rate Per Kg',
      valueA: 50,
      valueB: 55,
      difference: 5,
    });
    expect(result.summary.totalAbsDifference['custom:rate_per_kg']).toBe(5);
  });

  test('custom text columns are compared as attributes', () => {
    const result = checkDiscrepancy(a, b);
    expect(result.mapping.commonAttributes).toEqual(['custom:supplier_name']);
    const row = result.discrepancies.find(
      (r) => r.measure === 'custom:supplier_name'
    );
    expect(row).toMatchObject({
      measureLabel: 'Supplier Name',
      valueA: 'Sharma Traders',
      valueB: 'Verma Traders',
      difference: null,
      status: 'mismatch',
    });
    expect(row.reason).toMatch(/Text values differ/);
    // Oil agrees on everything, Rice does not.
    expect(result.summary.matchedKeys).toBe(1);
    expect(result.summary.mismatchedKeys).toBe(1);
  });

  test('columns in only one report are listed by name', () => {
    const result = checkDiscrepancy(a, b);
    expect(result.summary.onlyInA.map((c) => c.header)).toEqual(['Only In A']);
    expect(result.summary.onlyInB.map((c) => c.header)).toEqual(['Extra B']);
    expect(result.mapping.onlyInA).toEqual(result.summary.onlyInA);
  });

  test('detectColumns keeps a second column for a known role as custom', () => {
    const mapping = detectColumns(['Item', 'Opening', 'Opening Stock']);
    expect(mapping.measures).toEqual({ opening: 'Opening' });
    expect(mapping.custom).toEqual({ 'custom:opening_stock': 'Opening Stock' });
    expect(mapping.columns).toHaveLength(3);
  });

  test('Excel report vs CSV report through the route', async () => {
    const xlsx = makeExcel([
      ['Raw Material', 'Opening', 'Closing', 'Supplier'],
      ['Rice', 100, 80, 'Sharma'],
    ]);
    const csv = 'Item,Opening,Closing,Supplier\nRice,100,70,Sharma';
    const res = await request(app)
      .post('/api/discrepancy/check')
      .attach('reportA', xlsx, 'material-wise.xlsx')
      .attach('reportB', Buffer.from(csv), 'other.csv');
    expect(res.status).toBe(200);
    expect(res.body.summary.mismatchedKeys).toBe(1);
    expect(res.body.discrepancies[0]).toMatchObject({
      measure: 'closing',
      valueA: 80,
      valueB: 70,
    });
    expect(
      res.body.mapping.reportA.detectedColumns.map((c) => c.header)
    ).toContain('Supplier');
  });

  test('corrupt Excel upload is a 400, not a crash', async () => {
    const res = await request(app)
      .post('/api/discrepancy/check')
      .attach('reportA', Buffer.from('garbage'), 'a.xlsx')
      .attach('reportB', Buffer.from('Item,Closing\nRice,5'), 'b.csv');
    expect(res.status).toBe(400);
    expect(res.body.error).toMatch(/valid \.xlsx/);
  });
});

describe('AI mapping — custom roles', () => {
  test('custom roles accepted, unmentioned headers kept as custom', () => {
    const parsedA = parseCsv('Item,Closing,Supplier,Remarks\nRice,80,Sharma,ok');
    const parsedB = parseCsv('Item,Closing,Vendor Name,Note\nRice,70,Sharma,fine');
    const result = validateAiMapping(
      {
        reportA: [
          { header: 'Item', role: 'item' },
          { header: 'Closing', role: 'closing' },
          { header: 'Supplier', role: 'custom:supplier_name' },
        ],
        reportB: [
          { header: 'Item', role: 'item' },
          { header: 'Closing', role: 'closing' },
          { header: 'Vendor Name', role: 'custom:supplier_name' },
        ],
      },
      parsedA,
      parsedB
    );
    expect(result.mappingA.custom).toEqual({
      'custom:supplier_name': 'Supplier',
      'custom:remarks': 'Remarks',
    });
    expect(result.mappingB.custom['custom:note']).toBe('Note');
  });

  test('unsanitized custom role rejects the AI mapping (fallback)', () => {
    const parsedA = parseCsv('Item,Closing,Supplier\nRice,80,Sharma');
    const parsedB = parseCsv('Item,Closing,Supplier\nRice,70,Sharma');
    const result = validateAiMapping(
      {
        reportA: [
          { header: 'Item', role: 'item' },
          { header: 'Closing', role: 'closing' },
          { header: 'Supplier', role: 'custom:Bad Name!' },
        ],
        reportB: [
          { header: 'Item', role: 'item' },
          { header: 'Closing', role: 'closing' },
          { header: 'Supplier', role: 'custom:supplier_name' },
        ],
      },
      parsedA,
      parsedB
    );
    expect(result).toBeNull();
  });
});

describe('generic datasets — all columns saved', () => {
  function fakeDatasetClient() {
    const calls = [];
    return {
      calls,
      release: jest.fn(),
      query: jest.fn(async (sql, params) => {
        calls.push({ sql, params });
        if (sql.includes('INSERT INTO datasets')) {
          return { rows: [{ id: 3, created_at: '2026-12-24T00:00:00.000Z' }] };
        }
        return { rows: [] };
      }),
    };
  }

  beforeEach(() => {
    pool.connect.mockReset();
    query.mockReset();
  });

  test('upload stores every column with inferred types and all rows', async () => {
    const client = fakeDatasetClient();
    pool.connect.mockResolvedValue(client);
    const csv = [
      'Item,Qty,Supplier Name,When,Weird Col!',
      'Rice,10,Sharma,2026-12-24,abc',
      'Oil,5,Gupta,2026-12-25,def',
    ].join('\n');

    const res = await request(app)
      .post('/api/datasets/upload')
      .set(authHeader)
      .attach('file', Buffer.from(csv), 'anything.csv');

    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({ id: 3, name: 'anything.csv', row_count: 2 });
    expect(res.body.columns).toEqual([
      { name: 'Item', type: 'text' },
      { name: 'Qty', type: 'number' },
      { name: 'Supplier Name', type: 'text' },
      { name: 'When', type: 'date' },
      { name: 'Weird Col!', type: 'text' },
    ]);
    expect(res.body.preview).toHaveLength(2);
    expect(res.body.preview[0]['Weird Col!']).toBe('abc');

    const datasetInsert = client.calls.find((c) =>
      c.sql.includes('INSERT INTO datasets')
    );
    expect(JSON.parse(datasetInsert.params[1])).toEqual(res.body.columns);
    const rowInsert = client.calls.find((c) =>
      c.sql.includes('INSERT INTO dataset_rows')
    );
    // dataset_id, row_number, data per row — full row JSON kept.
    expect(JSON.parse(rowInsert.params[2])).toMatchObject({
      Item: 'Rice',
      'Weird Col!': 'abc',
    });
    expect(client.calls.at(-1).sql).toBe('COMMIT');
  });

  test('Excel dataset upload keeps all columns', async () => {
    const client = fakeDatasetClient();
    pool.connect.mockResolvedValue(client);
    const xlsx = makeExcel([
      ['Samaan', 'Rate', ''],
      ['Rice', 50, 'note'],
    ]);
    const res = await request(app)
      .post('/api/datasets/upload')
      .set(authHeader)
      .attach('file', xlsx, 'stock.xlsx');
    expect(res.status).toBe(201);
    expect(res.body.columns.map((c) => c.name)).toEqual([
      'Samaan',
      'Rate',
      'column_3',
    ]);
    expect(res.body.preview[0]).toEqual({
      Samaan: 'Rice',
      Rate: 50,
      column_3: 'note',
    });
  });

  test('list and preview read back columns and rows', async () => {
    const columns = [
      { name: 'Item', type: 'text' },
      { name: 'Qty', type: 'number' },
    ];
    query.mockResolvedValueOnce({
      rows: [
        {
          id: 3,
          name: 'anything.csv',
          columns,
          row_count: 2,
          created_at: '2026-12-24T00:00:00.000Z',
        },
      ],
    });
    const list = await request(app).get('/api/datasets');
    expect(list.status).toBe(200);
    expect(list.body).toEqual([
      {
        id: 3,
        name: 'anything.csv',
        columns,
        row_count: 2,
        created_at: '2026-12-24T00:00:00.000Z',
      },
    ]);

    query
      .mockResolvedValueOnce({
        rows: [
          {
            id: 3,
            name: 'anything.csv',
            columns,
            row_count: 2,
            created_at: '2026-12-24T00:00:00.000Z',
          },
        ],
      })
      .mockResolvedValueOnce({
        rows: [{ data: { Item: 'Rice', Qty: 10 } }],
      });
    const detail = await request(app).get('/api/datasets/3');
    expect(detail.status).toBe(200);
    expect(detail.body.preview).toEqual([{ Item: 'Rice', Qty: 10 }]);
    expect(detail.body.columns).toEqual(columns);
  });

  test('unknown dataset is 404; unsupported file is 400', async () => {
    query.mockResolvedValueOnce({ rows: [] });
    const missing = await request(app).get('/api/datasets/99');
    expect(missing.status).toBe(404);

    const bad = await request(app)
      .post('/api/datasets/upload')
      .set(authHeader)
      .attach('file', Buffer.from('hello'), 'notes.txt');
    expect(bad.status).toBe(400);
    expect(bad.body.error).toMatch(/\.csv, \.xlsx and \.xls/);
  });

  test('row and column caps are clear 400s', async () => {
    const manyColumns =
      Array.from({ length: 201 }, (_, i) => `c${i}`).join(',') +
      '\n' +
      Array.from({ length: 201 }, () => '1').join(',');
    const res = await request(app)
      .post('/api/datasets/upload')
      .set(authHeader)
      .attach('file', Buffer.from(manyColumns), 'wide.csv');
    expect(res.status).toBe(400);
    expect(res.body.error).toMatch(/Too many columns: 201/);
    expect(pool.connect).not.toHaveBeenCalled();
  });
});
