jest.mock('../src/db', () => ({
  query: jest.fn(),
  pool: { connect: jest.fn() },
  ensureSchema: jest.fn().mockResolvedValue(undefined),
}));

const request = require('supertest');
const app = require('../src/app');
const { parseCsv } = require('../src/utils/csvValidator');
const {
  aiMapColumns,
  extractText,
  validateAiMapping,
} = require('../src/utils/aiColumnMapping');

// A Gemini Interactions API reply carrying the given text, in the
// current steps[] shape.
function geminiReply(text) {
  return {
    ok: true,
    status: 200,
    json: async () => ({
      steps: [
        { type: 'thought', content: [{ type: 'text', text: 'thinking…' }] },
        { type: 'model_output', content: [{ type: 'text', text }] },
      ],
    }),
  };
}

function mappingReply(reportA, reportB) {
  return geminiReply(JSON.stringify({ reportA, reportB }));
}

const WEIRD_A =
  'Samaan,Shuruaat,Aakhri Stock\nRice,100,80\nOil,50,40';
const WEIRD_B =
  'Dukaan,Samaan,Shuruaat Stock,Bacha Hua\n' +
  'Surat,Rice,60,45\nAhmedabad,Rice,40,25\nSurat,Oil,30,25\nAhmedabad,Oil,20,15';

const WEIRD_MAPPING_A = [
  { header: 'Samaan', role: 'item', confidence: 0.97 },
  { header: 'Shuruaat', role: 'opening', confidence: 0.9 },
  { header: 'Aakhri Stock', role: 'closing', confidence: 0.92 },
];
const WEIRD_MAPPING_B = [
  { header: 'Dukaan', role: 'restaurant', confidence: 0.95 },
  { header: 'Samaan', role: 'item', confidence: 0.97 },
  { header: 'Shuruaat Stock', role: 'opening', confidence: 0.93 },
  { header: 'Bacha Hua', role: 'closing', confidence: 0.88 },
];

const NORMAL_A = 'Item,Opening,Closing\nRice,100,80';
const NORMAL_B = 'Item,Opening,Closing\nRice,100,70';

describe('aiMapColumns', () => {
  test('maps custom/Hinglish headers from a valid AI reply', async () => {
    const fetchImpl = jest.fn(async () =>
      mappingReply(WEIRD_MAPPING_A, WEIRD_MAPPING_B)
    );
    const result = await aiMapColumns(parseCsv(WEIRD_A), parseCsv(WEIRD_B), {
      apiKey: 'test-key',
      fetchImpl,
    });
    expect(result.mappingA.keys).toEqual({ item: 'Samaan' });
    expect(result.mappingA.measures).toEqual({
      opening: 'Shuruaat',
      closing: 'Aakhri Stock',
    });
    expect(result.mappingB.keys).toEqual({
      restaurant: 'Dukaan',
      item: 'Samaan',
    });
    expect(result.mappingB.measures.closing).toBe('Bacha Hua');
    expect(result.mappingA.confidence.item).toBe(0.97);

    // Key goes in the header, model defaults, nothing stored server-side.
    const [url, init] = fetchImpl.mock.calls[0];
    expect(url).toBe(
      'https://generativelanguage.googleapis.com/v1beta/interactions'
    );
    expect(init.headers['x-goog-api-key']).toBe('test-key');
    const body = JSON.parse(init.body);
    expect(body.model).toBe('gemini-4-hydrogen');
    expect(body.store).toBe(false);
  });

  test('sends only headers and up to 5 sample rows', async () => {
    const rows = Array.from({ length: 10 }, (_, i) => `Item${i},${i},${i}`);
    const csv = `Samaan,Shuruaat,Aakhri\n${rows.join('\n')}`;
    const fetchImpl = jest.fn(async () =>
      mappingReply(
        [
          { header: 'Samaan', role: 'item', confidence: 1 },
          { header: 'Shuruaat', role: 'opening', confidence: 1 },
          { header: 'Aakhri', role: 'closing', confidence: 1 },
        ],
        [
          { header: 'Samaan', role: 'item', confidence: 1 },
          { header: 'Shuruaat', role: 'opening', confidence: 1 },
          { header: 'Aakhri', role: 'closing', confidence: 1 },
        ]
      )
    );
    await aiMapColumns(parseCsv(csv), parseCsv(csv), {
      apiKey: 'test-key',
      fetchImpl,
    });
    const body = JSON.parse(fetchImpl.mock.calls[0][1].body);
    expect(body.input).toContain('Item4');
    expect(body.input).not.toContain('Item9');
  });

  test('no API key resolves to null without calling fetch', async () => {
    const fetchImpl = jest.fn();
    const result = await aiMapColumns(parseCsv(NORMAL_A), parseCsv(NORMAL_B), {
      apiKey: '',
      fetchImpl,
    });
    expect(result).toBeNull();
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  test('HTTP error resolves to null (fallback)', async () => {
    const fetchImpl = jest.fn(async () => ({ ok: false, status: 500 }));
    const result = await aiMapColumns(parseCsv(NORMAL_A), parseCsv(NORMAL_B), {
      apiKey: 'test-key',
      fetchImpl,
    });
    expect(result).toBeNull();
  });

  test('invalid JSON reply resolves to null (fallback)', async () => {
    const fetchImpl = jest.fn(async () => geminiReply('Sorry, I cannot do that.'));
    const result = await aiMapColumns(parseCsv(NORMAL_A), parseCsv(NORMAL_B), {
      apiKey: 'test-key',
      fetchImpl,
    });
    expect(result).toBeNull();
  });

  test('mapping naming an unknown header is rejected', async () => {
    const fetchImpl = jest.fn(async () =>
      mappingReply(
        [{ header: 'Nope', role: 'item', confidence: 0.9 }],
        WEIRD_MAPPING_B
      )
    );
    const result = await aiMapColumns(parseCsv(WEIRD_A), parseCsv(WEIRD_B), {
      apiKey: 'test-key',
      fetchImpl,
    });
    expect(result).toBeNull();
  });

  test('extractText reads legacy outputs and output_text shapes', () => {
    expect(extractText({ output_text: '{"a":1}' })).toBe('{"a":1}');
    expect(
      extractText({ outputs: [{ type: 'text', text: '{"a":1}' }] })
    ).toBe('{"a":1}');
    expect(extractText({ steps: [] })).toBeNull();
    expect(extractText(null)).toBeNull();
  });

  test('validateAiMapping rejects duplicate roles and no common measure', () => {
    const parsedA = parseCsv(WEIRD_A);
    const parsedB = parseCsv(WEIRD_B);
    expect(
      validateAiMapping(
        {
          reportA: [
            { header: 'Samaan', role: 'item' },
            { header: 'Shuruaat', role: 'item' },
          ],
          reportB: WEIRD_MAPPING_B,
        },
        parsedA,
        parsedB
      )
    ).toBeNull();
    expect(
      validateAiMapping(
        {
          reportA: [{ header: 'Samaan', role: 'item' }],
          reportB: [{ header: 'Samaan', role: 'item' }],
        },
        parsedA,
        parsedB
      )
    ).toBeNull();
  });
});

describe('POST /api/discrepancy/check with AI column detection', () => {
  const originalKey = process.env.GEMINI_API_KEY;
  const originalFetch = global.fetch;

  afterEach(() => {
    if (originalKey === undefined) delete process.env.GEMINI_API_KEY;
    else process.env.GEMINI_API_KEY = originalKey;
    global.fetch = originalFetch;
  });

  function postReports(csvA, csvB) {
    return request(app)
      .post('/api/discrepancy/check')
      .attach('reportA', Buffer.from(csvA), 'a.csv')
      .attach('reportB', Buffer.from(csvB), 'b.csv');
  }

  test('AI picks up Hinglish headers and source is reported as ai', async () => {
    process.env.GEMINI_API_KEY = 'test-key';
    global.fetch = jest.fn(async () =>
      mappingReply(WEIRD_MAPPING_A, WEIRD_MAPPING_B)
    );

    const res = await postReports(WEIRD_A, WEIRD_B);
    expect(res.status).toBe(200);
    expect(res.body.mapping.reportA.source).toBe('ai');
    expect(res.body.mapping.reportB.source).toBe('ai');
    expect(res.body.mapping.reportA.detectedColumns).toContainEqual(
      expect.objectContaining({ header: 'Shuruaat', role: 'opening' })
    );
    expect(res.body.mapping.reportB.detectedColumns).toContainEqual(
      expect.objectContaining({ header: 'Dukaan', role: 'restaurant' })
    );
    // Rice closing 80 vs 70, Oil matched.
    expect(res.body.summary.mismatchedKeys).toBe(1);
    expect(res.body.summary.matchedKeys).toBe(1);
    expect(res.body.discrepancies[0]).toMatchObject({
      measure: 'closing',
      valueA: 80,
      valueB: 70,
      difference: -10,
    });
  });

  test('invalid AI reply falls back to alias detection', async () => {
    process.env.GEMINI_API_KEY = 'test-key';
    global.fetch = jest.fn(async () => geminiReply('not json at all'));

    const res = await postReports(NORMAL_A, NORMAL_B);
    expect(res.status).toBe(200);
    expect(res.body.mapping.reportA.source).toBe('alias');
    expect(res.body.summary.mismatchedKeys).toBe(1);
  });

  test('AI HTTP error falls back to alias detection', async () => {
    process.env.GEMINI_API_KEY = 'test-key';
    global.fetch = jest.fn(async () => ({ ok: false, status: 429 }));

    const res = await postReports(NORMAL_A, NORMAL_B);
    expect(res.status).toBe(200);
    expect(res.body.mapping.reportA.source).toBe('alias');
  });

  test('no API key uses alias detection and never calls fetch', async () => {
    delete process.env.GEMINI_API_KEY;
    global.fetch = jest.fn();

    const res = await postReports(NORMAL_A, NORMAL_B);
    expect(res.status).toBe(200);
    expect(res.body.mapping.reportA.source).toBe('alias');
    expect(res.body.mapping.reportB.source).toBe('alias');
    expect(global.fetch).not.toHaveBeenCalled();
  });
});
