// Unit tests for src/db.js ensureSchema: the schema must run once per
// process, be retried after a failure, and stay a no-op when no database
// is configured. The pg Pool is mocked; no real database is touched.

const mockPoolQuery = jest.fn();
const mockPoolOn = jest.fn();

jest.mock('pg', () => ({
  Pool: jest.fn().mockImplementation(() => ({
    query: mockPoolQuery,
    on: mockPoolOn,
  })),
}));

const ORIGINAL_DATABASE_URL = process.env.DATABASE_URL;

function loadDb() {
  jest.resetModules();
  return require('../src/db');
}

beforeEach(() => {
  mockPoolQuery.mockReset();
  mockPoolOn.mockReset();
});

afterAll(() => {
  if (ORIGINAL_DATABASE_URL === undefined) {
    delete process.env.DATABASE_URL;
  } else {
    process.env.DATABASE_URL = ORIGINAL_DATABASE_URL;
  }
});

describe('ensureSchema', () => {
  test('runs the schema once and caches it for later calls', async () => {
    process.env.DATABASE_URL = 'postgres://user:pass@localhost:5432/test';
    mockPoolQuery.mockResolvedValue({ rows: [] });
    const { ensureSchema } = loadDb();

    await ensureSchema();
    await ensureSchema();

    expect(mockPoolQuery).toHaveBeenCalledTimes(1);
    expect(mockPoolQuery.mock.calls[0][0]).toContain('CREATE TABLE IF NOT EXISTS');
  });

  test('retries on the next call after a failure', async () => {
    process.env.DATABASE_URL = 'postgres://user:pass@localhost:5432/test';
    mockPoolQuery
      .mockRejectedValueOnce(new Error('connection refused'))
      .mockResolvedValue({ rows: [] });
    const { ensureSchema } = loadDb();

    await expect(ensureSchema()).rejects.toThrow('connection refused');
    await ensureSchema();

    expect(mockPoolQuery).toHaveBeenCalledTimes(2);
  });

  test('is a no-op when DATABASE_URL is not set', async () => {
    delete process.env.DATABASE_URL;
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
    const { ensureSchema } = loadDb();

    await expect(ensureSchema()).resolves.toBeUndefined();
    expect(mockPoolQuery).not.toHaveBeenCalled();

    warn.mockRestore();
  });
});
