jest.mock('../src/db', () => ({
  query: jest.fn(),
  pool: { connect: jest.fn() },
  ensureSchema: jest.fn().mockResolvedValue(undefined),
}));

const request = require('supertest');
const app = require('../src/app');
const {
  checkDiscrepancy,
  detectColumns,
  parseNumber,
} = require('../src/utils/discrepancy');

describe('detectColumns / parseNumber', () => {
  test('detects alias headers case/space/underscore insensitively', () => {
    const mapping = detectColumns([
      'Raw Material',
      'Outlet_Name',
      'Opening Stock (kg)',
      'CLOSING_QTY',
      'Purchase Qty',
      'Wastage',
      'Remarks',
    ]);
    expect(mapping.keys).toEqual({
      item: 'Raw Material',
      restaurant: 'Outlet_Name',
    });
    expect(mapping.measures).toEqual({
      opening: 'Opening Stock (kg)',
      closing: 'CLOSING_QTY',
      purchase: 'Purchase Qty',
      wastage: 'Wastage',
    });
    // Unknown columns are kept as custom columns, never dropped.
    expect(mapping.custom).toEqual({ 'custom:remarks': 'Remarks' });
    expect(mapping.unmappedHeaders).toEqual([]);
    expect(mapping.columns).toHaveLength(7);
  });

  test('parses currency, commas, negatives and blanks', () => {
    expect(parseNumber('₹1,20,000.50')).toBe(120000.5);
    expect(parseNumber('(50)')).toBe(-50);
    expect(parseNumber('-')).toBeNull();
    expect(parseNumber('')).toBeNull();
    expect(parseNumber('abc')).toBeNull();
  });
});

describe('checkDiscrepancy', () => {
  test('matching reports produce no discrepancies', () => {
    const a = 'Item,Opening,Closing\nRice,100,80\nOil,50,40';
    const b = 'Raw Material,Opening Stock,Closing Stock\nRice,100,80\nOil,50,40';
    const result = checkDiscrepancy(a, b);
    expect(result.summary).toMatchObject({
      matchedKeys: 2,
      mismatchedKeys: 0,
      missingInA: 0,
      missingInB: 0,
      discrepancyRows: 0,
    });
    expect(result.discrepancies).toEqual([]);
  });

  test('missing key is reported with a reason', () => {
    const a = 'Item,Opening,Closing\nRice,100,80\nSugar,20,15';
    const b = 'Item,Opening,Closing\nRice,100,80';
    const result = checkDiscrepancy(a, b);
    expect(result.summary.missingInB).toBe(1);
    expect(result.summary.matchedKeys).toBe(1);
    const sugar = result.discrepancies.filter((row) => row.key.item === 'Sugar');
    expect(sugar).toHaveLength(2); // opening + closing
    expect(sugar[0].status).toBe('missing_in_b');
    expect(sugar[0].valueB).toBeNull();
    expect(sugar[0].reason).toMatch(/missing in Report B/);
  });

  test('opening matches but closing differs gives consumption/wastage reason', () => {
    const a = 'Item,Opening,Closing\nRice,100,80';
    const b = 'Item,Opening,Closing\nRice,100,65';
    const result = checkDiscrepancy(a, b);
    expect(result.discrepancies).toHaveLength(1);
    const [row] = result.discrepancies;
    expect(row.measure).toBe('closing');
    expect(row.difference).toBe(-15);
    expect(row.percentDifference).toBe(-18.75);
    expect(row.reason).toMatch(/Opening matches but closing differs/);
    expect(result.summary.totalAbsDifference.closing).toBe(15);
  });

  test('restaurant-wise report is aggregated to item level with breakdown', () => {
    const a = [
      'Raw Material,Opening,Closing',
      'Rice,100,80',
      'Oil,50,40',
    ].join('\n');
    const b = [
      'Restaurant,Item,Opening,Closing',
      'Surat,Rice,60,50',
      'Ahmedabad,Rice,40,20',
      'Surat,Oil,30,25',
      'Ahmedabad,Oil,20,15',
    ].join('\n');
    const result = checkDiscrepancy(a, b);
    // Rice closing: 80 vs 50+20=70 mismatch; Oil matches (50, 40).
    expect(result.summary.matchedKeys).toBe(1);
    expect(result.summary.mismatchedKeys).toBe(1);
    expect(result.mapping.commonKeys).toEqual(['item']);
    expect(result.mapping.granularityNote).toMatch(/added up to item level/);
    const [row] = result.discrepancies;
    expect(row.key.item).toBe('Rice');
    expect(row.valueA).toBe(80);
    expect(row.valueB).toBe(70);
    expect(row.breakdown.source).toBe('reportB');
    expect(row.breakdown.rows).toHaveLength(2);
    expect(row.breakdown.rows.map((entry) => entry.key.restaurant).sort()).toEqual([
      'Ahmedabad',
      'Surat',
    ]);
  });

  test('duplicate rows are summed and counted', () => {
    const a = 'Item,Quantity\nRice,100';
    const b = 'Item,Qty\nRice,60\nRice,30';
    const result = checkDiscrepancy(a, b);
    expect(result.mapping.reportB.duplicateRows).toBe(1);
    const [row] = result.discrepancies;
    expect(row.valueB).toBe(90);
    expect(row.difference).toBe(-10);
    expect(row.reason).toMatch(/Duplicate rows for this key in Report B/);
  });

  test('quoted fields, commas in numbers and blank rows are handled', () => {
    const a = 'Item,Amount\n"Rice, Basmati","₹1,200.50"\n\nOil,500';
    const b = 'Product,Total Amount\n"Rice, Basmati",1200.50\nOil,450';
    const result = checkDiscrepancy(a, b);
    expect(result.summary.matchedKeys).toBe(1);
    expect(result.discrepancies).toHaveLength(1);
    expect(result.discrepancies[0].key.item).toBe('Oil');
  });

  test('small percent difference suggests rounding or unit conversion', () => {
    const a = 'Item,Closing\nRice,1000';
    const b = 'Item,Closing\nRice,1005';
    const result = checkDiscrepancy(a, b);
    expect(result.discrepancies[0].reason).toMatch(/rounding/);
  });

  test('opening and closing differing by the same amount is named', () => {
    const a = 'Item,Opening,Closing\nRice,100,80';
    const b = 'Item,Opening,Closing\nRice,120,100';
    const result = checkDiscrepancy(a, b);
    expect(result.discrepancies).toHaveLength(2);
    for (const row of result.discrepancies) {
      expect(row.reason).toMatch(/same amount/);
    }
  });

  test('throws a 400 when there is no common key or measure', () => {
    expect(() => checkDiscrepancy('Foo,Bar\n1,2', 'Item,Closing\nRice,5')).toThrow(
      /common key column/
    );
    expect(() => checkDiscrepancy('Item,Foo\nRice,1', 'Item,Bar\nRice,2')).toThrow(
      /common measure column/
    );
  });
});

describe('POST /api/discrepancy/check', () => {
  test('compares two uploaded reports', async () => {
    const a = 'Raw Material,Opening,Closing\nRice,100,80';
    const b = [
      'Restaurant,Item,Opening,Closing',
      'Surat,Rice,60,45',
      'Ahmedabad,Rice,40,25',
    ].join('\n');
    const res = await request(app)
      .post('/api/discrepancy/check')
      .attach('reportA', Buffer.from(a), 'material-wise.csv')
      .attach('reportB', Buffer.from(b), 'restaurant-wise.csv');

    expect(res.status).toBe(200);
    expect(res.body.fileA).toBe('material-wise.csv');
    expect(res.body.summary.mismatchedKeys).toBe(1);
    expect(res.body.discrepancies[0]).toMatchObject({
      measure: 'closing',
      valueA: 80,
      valueB: 70,
      difference: -10,
    });
    expect(res.body.discrepancies[0].reason).toMatch(/Opening matches/);
  });

  test('returns 400 when a file is missing', async () => {
    const res = await request(app)
      .post('/api/discrepancy/check')
      .attach('reportA', Buffer.from('Item,Closing\nRice,5'), 'a.csv');
    expect(res.status).toBe(400);
    expect(res.body.error).toMatch(/reportB/);
  });

  test('returns 400 for unsupported files', async () => {
    const res = await request(app)
      .post('/api/discrepancy/check')
      .attach('reportA', Buffer.from('hello'), 'a.txt')
      .attach('reportB', Buffer.from('Item,Closing\nRice,5'), 'b.csv');
    expect(res.status).toBe(400);
    expect(res.body.error).toMatch(/\.csv/);
  });

  test('returns 400 when columns cannot be matched', async () => {
    const res = await request(app)
      .post('/api/discrepancy/check')
      .attach('reportA', Buffer.from('Foo,Bar\n1,2'), 'a.csv')
      .attach('reportB', Buffer.from('Item,Closing\nRice,5'), 'b.csv');
    expect(res.status).toBe(400);
    expect(res.body.error).toMatch(/common key column/);
  });
});
