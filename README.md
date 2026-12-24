# Sales Analytics API

A REST API that imports sales data from CSV files into PostgreSQL and
serves sales reports from it. Every uploaded row is validated before it
is stored; rows that fail validation are kept with the reason instead of
failing the whole file. A small dashboard is included for uploading
files and viewing the reports.

Built with Node.js, Express and PostgreSQL. No ORM — the SQL is written
by hand and every query is parameterized.

Live demo: https://sales.karanrajbhar.in — the dashboard and API run on
Vercel with a Neon PostgreSQL database. Click **Load sample data** on the
dashboard for an instant 90-day sample (generic restaurant sales, loaded
once, idempotent), or upload `db/sample_sales.csv` / your own file.

## What's in the dashboard

- **Overview** — revenue/orders/units/AOV, daily-revenue chart with
  unusual days marked, revenue-by-category bars, date-range filter and
  CSV exports (orders, top products, daily revenue).
- **Auto-insights** — plain-language cards: period trend, top product and
  category concentration, best day, weekday pattern, and anomaly alerts.
  Anomalies use weekday-adjusted ratios with an IQR fence plus a robust
  (median/MAD) z-score, explained in plain words.
- **Ask your data** — Hinglish or English questions ("top product kaun
  sa hai?", "trend kaisa hai?"). With `GEMINI_API_KEY` set, Gemini
  answers from aggregate data only; without it, built-in rules answer
  common questions from the same numbers and the UI says so.
- **Import** — validated sales CSV import with per-row rejection reasons.
- **Discrepancy checker** — compare any two CSV/Excel reports (below),
  with a CSV download of the mismatches.
- **Datasets** — save any CSV/Excel with every column kept, preview it,
  download it back as CSV. Optional sign-in (email + password, JWT)
  keeps your datasets private to you; the demo works without an account.
  Set `REQUIRE_AUTH_FOR_DATASETS=true` to require sign-in for dataset
  saves, and `JWT_SECRET` for sessions that survive restarts.

API additions: `GET /api/daily`, `GET /api/insights`,
`GET /api/export/{orders,top-products,daily}.csv`,
`POST /api/sample/load`, `GET /api/sample/status`,
`POST /api/ask`, `GET /api/ask/status`,
`POST /api/auth/register|login`, `GET /api/auth/me|status`,
`GET /api/datasets/:id/export.csv`. Upload/auth/ask endpoints are
rate-limited per IP.

## How the import works

1. A CSV file is uploaded to `POST /api/upload`.
2. The header row is checked for the required columns. If any are
   missing, the upload is rejected with the list of missing columns.
3. Each row is validated (required fields, date format, positive
   quantity, price and discount ranges, known order status).
4. Valid rows are written into normalized tables — `categories`,
   `products`, `customers`, `orders`, `order_items` — inside a single
   transaction. Each row runs under its own savepoint, so one bad row
   (for example a duplicate line item) rejects only itself.
5. Rejected rows are stored in `import_errors` with the row number, the
   raw data and the reason, and can be read back through the API.
6. Reports read from a `sales_fact` view that joins the tables and only
   includes `completed` orders, so cancelled and returned orders never
   count towards revenue.

## API

All responses are JSON. Report endpoints accept optional `from` and
`to` query parameters (`YYYY-MM-DD`) to limit the date range.

| Method | Route | Description |
| --- | --- | --- |
| `GET` | `/health` | Service and database status |
| `POST` | `/api/upload` | Upload a CSV file (multipart form-data, field name `file`, max 5 MB) |
| `GET` | `/api/summary` | Total revenue, orders, units sold, average order value |
| `GET` | `/api/trend` | Revenue and order count grouped by month |
| `GET` | `/api/top-products?limit=5` | Products ranked by revenue |
| `GET` | `/api/category-revenue` | Revenue and order count per category |
| `GET` | `/api/orders?page=1&limit=20` | Paginated order line items, newest first |
| `GET` | `/api/imports` | Most recent upload batches |
| `GET` | `/api/imports/:id/errors` | Rejected rows of one batch, with reasons |
| `POST` | `/api/discrepancy/check` | Compare two reports — CSV or Excel (multipart fields `reportA`, `reportB`, max 5 MB each) — every column kept, mismatches listed with likely reasons |
| `POST` | `/api/datasets/upload` | Save any CSV / Excel file as a dataset with all columns (multipart field `file`, max 5 MB, 10,000 rows, 200 columns) |
| `GET` | `/api/datasets` | Recent datasets with column names/types and row counts |
| `GET` | `/api/datasets/:id` | One dataset: columns plus a preview of the first 100 rows |

Example upload response:

```json
{
  "batch_id": 7,
  "file_name": "sales.csv",
  "total_rows": 12,
  "inserted_rows": 11,
  "rejected_rows": 1
}
```

## Report discrepancy checker

Upload any two reports — CSV or Excel (`.csv`, `.xlsx`, `.xls`,
first sheet) — to `POST /api/discrepancy/check` (or use the checker
section on the dashboard) and the app lists where they disagree,
with a plain-language likely reason for each mismatch. Nothing is
stored. Every column is kept: blank headers are renamed
(`column_N`), duplicate headers are suffixed, and a column that
matches no known role becomes a custom column instead of being
dropped — common custom numeric columns are compared as measures,
common custom text columns as attributes, and columns present in
only one report are listed by name (`summary.onlyInA` /
`summary.onlyInB`). Only blank / serial-index columns are marked
ignored, and even those appear in the detected-columns list.

The classic case is stock reports: one file is raw-material-wise
opening/closing, the other is restaurant-wise opening/closing for the
same materials. The checker handles that directly:

- Column names are auto-detected, so the files do not need identical
  headers — custom or Hinglish names ("Samaan", "Shuruaat Stock",
  "Dukaan", "Bacha Hua") work too. When `GEMINI_API_KEY` is set, the
  checker asks Gemini to map each header to a role first; only the
  headers and up to 5 sample rows per file are sent to the AI, never
  the full report, and the reply is validated strictly (headers must
  exist, roles from a fixed list, no duplicate role in a file) before
  it is used. If AI detection is unavailable or fails for any reason,
  the checker falls back silently to built-in header detection
  (aliases such as item / raw material / SKU, restaurant / outlet /
  branch, opening, closing, purchase / inward, consumption / usage,
  wastage, quantity / qty, amount / total; case, space and underscore
  insensitive). The response and dashboard show the detected mapping
  per file and whether AI or built-in detection picked it
  (`mapping.reportA.source`: `"ai"` or `"alias"`). Roles: key columns
  item, restaurant, date; measure columns opening, closing, purchase,
  consumption, wastage, quantity, amount.
- If one report is finer than the other (restaurant + item vs item
  only), it is added up to the common key level for the comparison,
  and the restaurant-wise breakdown is returned for mismatched items
  so the difference can be located.
- Duplicate rows for a key are added together and counted.
- Numbers may contain commas, currency symbols and `(50)`-style
  negatives; blank rows are ignored.
- Each discrepancy row carries the key, measure, both values, the
  difference, percent difference, and a likely reason — for example
  "opening matches but closing differs" points at unrecorded
  consumption/wastage/transfer, a missing key points at a missing
  entry or a different item name, and a very small difference points
  at rounding or a unit conversion (kg vs g). Reasons are
  possibilities to check, not certainties.

Example: Report A says Rice opening 100, closing 80. Report B
(restaurant-wise) says Surat 60/45 and Ahmedabad 40/25. The checker
reports one mismatch — Rice closing 80 vs 70, difference −10 — with
the restaurant breakdown attached.

## Generic datasets — upload any CSV / Excel

`POST /api/datasets/upload` saves any spreadsheet as-is, whatever
columns it has: every column name is kept (blank headers renamed,
duplicates suffixed), a type is inferred per column from its values
(`number`, `date` or `text`), and every row is stored whole as
JSONB. Excel numbers stay numbers and Excel dates become ISO date
strings. Limits: 5 MB file, 10,000 rows, 200 columns, first sheet
only. `GET /api/datasets` lists recent datasets and
`GET /api/datasets/:id` returns the columns plus a preview of the
first 100 rows. The dashboard has an "Upload any CSV / Excel"
section with a dynamic preview table showing every column. When no
database is configured the dataset endpoints answer `503` instead
of pretending the upload was saved.

## CSV format

Required columns:

| Column | Notes |
| --- | --- |
| `order_id` | External order identifier, unique per order |
| `order_date` | `YYYY-MM-DD`, not in the future |
| `customer_id` | External customer identifier |
| `product_sku` | Product identifier |
| `quantity` | Positive integer |
| `unit_price` | Non-negative number |

Optional columns: `customer_name`, `city`, `state`, `product_name`,
`category`, `discount_percent` (0–100, default 0) and `status`
(`completed`, `cancelled` or `returned`; default `completed`).

A ready-to-upload example is in [`db/sample_sales.csv`](db/sample_sales.csv).
After importing it, `/api/summary` reports revenue of ₹19,903.95 across
10 orders and 17 units (the returned and cancelled rows are excluded).

## Running locally

With Docker (starts PostgreSQL, applies the schema, starts the API):

```bash
docker compose up --build
```

Then open http://localhost:3000 and upload `db/sample_sales.csv`.

Without Docker, with your own PostgreSQL:

```bash
createdb sales_analytics
psql -d sales_analytics -f db/schema.sql
cp .env.example .env   # set DATABASE_URL
npm install
npm run dev
```

## Tests

```bash
npm test
```

The suite (104 tests) covers insights/anomaly detection, the sample
generator, auth (hashing, JWT, register/login), rate limiting, CSV
export, Hinglish ask-your-data (rules + fake Gemini provider), the
CSV parser and validator (including the sample
file's expected totals), the upload flow (valid import, rejected rows,
duplicate line items, bad files), the report endpoints (date-range
validation, pagination, numeric JSON), the import-history endpoints
the discrepancy checker (alias headers, granularity aggregation,
duplicates, missing keys, reason logic, the route, and AI column
detection with mocked Gemini responses including fallback paths),
and all-columns handling (Excel parsing for `.xlsx`/`.xls`, custom
numeric/text column comparison, only-in-one-report listing, generic
dataset upload/list/preview with a mocked database).
Database access is mocked in route tests, so no database is needed to
run them. CI runs the same suite on every push.

## Deployment

The repository includes a `Dockerfile` for any container host and a
`render.yaml` Blueprint for Render (web service + PostgreSQL). After
the first deploy, run `db/schema.sql` against the production database
once. The service reads `PORT` and `DATABASE_URL` from the environment;
hosted databases that require SSL work when the connection string
contains `sslmode=require` or `PGSSL=true` is set.

Optional, for AI column detection in the discrepancy checker:
`GEMINI_API_KEY` (server-only; set it in the deployment environment,
never commit it) and `GEMINI_MODEL` (defaults to
`gemini-4-hydrogen`). Without a key the checker uses built-in header
detection only.

## Project structure

```
src/
  server.js            entry point
  app.js               Express app (exported for tests)
  db.js                PostgreSQL pool
  routes/
    upload.js          CSV import
    analytics.js       summary, trend, top products, categories, orders
    imports.js         import history and rejected rows
    discrepancy.js     two-report discrepancy check
    datasets.js        generic any-CSV/Excel dataset upload
  utils/
    csvValidator.js    CSV parser and row validation
    discrepancy.js     column detection, aggregation, reason logic
    aiColumnMapping.js Gemini column detection with alias fallback
    tableParser.js     shared CSV/Excel parsing, all columns kept
  middleware/
    errorHandler.js    central error responses
public/                dashboard (HTML, CSS, vanilla JS, Chart.js)
db/
  schema.sql           tables, indexes, sales_fact view
  sample_sales.csv     example import file
tests/                 Jest + Supertest suites
```

## Roadmap

- JWT authentication for the upload and import-history endpoints
- CSV export of filtered orders
- Request logging and rate limiting
- OpenAPI description of the API
