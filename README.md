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
once, idempotent) — no account needed. To upload your own file, sign
in first (Google or email + password); your imports stay private to you.

![Sales Analytics dashboard with the 90-day sample data loaded: total
revenue, orders, units and average order value, a daily-revenue chart
with unusual days marked, and revenue by category](docs/dashboard.png)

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
  Column names are matched automatically (below); when a required column
  cannot be matched, the dashboard shows a mapping step instead of
  rejecting the file.
- **Discrepancy checker** — compare any two CSV/Excel reports (below),
  with a CSV download of the mismatches.
- **Datasets** — save any CSV/Excel with every column kept, preview it,
  download it back as CSV. Sign-in (**Continue with Google**, or email +
  password) is required to upload your own files — sales imports, import
  history and saved datasets are private to your account. The sample
  data, dashboard, insights, ask and discrepancy checker stay public,
  so a first visit is never an empty login wall. Set `JWT_SECRET` for
  sessions that survive restarts.

API additions: `GET /api/daily`, `GET /api/insights`,
`GET /api/export/{orders,top-products,daily}.csv`,
`POST /api/sample/load`, `GET /api/sample/status`,
`POST /api/ask`, `GET /api/ask/status`,
`POST /api/auth/register|login`, `GET /api/auth/me|status`,
`GET /auth/google` + `GET /auth/google/callback` (Continue with Google),
`GET /api/datasets/:id/export.csv`. Upload/auth/ask endpoints are
rate-limited per IP.

## Sign-in: Continue with Google + email/password

Two ways in, one session: both issue the same JWT (Bearer token, 7 days).

- **Continue with Google** — OAuth 2.0 authorization-code flow on the
  server with state (CSRF) + PKCE; the `id_token` signature is verified
  against Google's JWKS (issuer, audience and expiry checked). A Google
  account whose verified email matches an existing email/password
  account is linked to it (never duplicated, password login keeps
  working); a new email creates an account with the Google name/avatar;
  an unverified Google email is refused. The button appears only when
  the server is configured (below) — without it, email/password sign-in
  works exactly as before.
- **Email + password** — scrypt-hashed passwords, `POST /api/auth/register|login`.

What needs sign-in vs what is public:

| Requires sign-in (401 `auth_required` otherwise) | Public, no account |
| --- | --- |
| `POST /api/upload` (sales CSV import) | Dashboard, `GET /api/summary|trend|top-products|category-revenue|orders|daily|insights`, CSV exports |
| `GET /api/imports`, `GET /api/imports/:id/errors` (your batches only) | `POST /api/sample/load`, `GET /api/sample/status` (90-day sample) |
| `POST /api/datasets/upload` (datasets private to owner) | `POST /api/ask`, `POST /api/discrepancy/check` (nothing stored) |

### Enabling Google sign-in (one-time, ~5 minutes)

1. Open [Google Cloud Console](https://console.cloud.google.com/) →
   create or pick a project.
2. **APIs & Services → OAuth consent screen**: choose **External**, fill
   the app name and your email, save. (While the app is in "Testing",
   add your own Google account under **Test users**; publish it when
   real customers should sign in.)
3. **APIs & Services → Credentials → Create credentials → OAuth client
   ID → Web application**.
4. Under **Authorized redirect URIs** add exactly:

   ```
   https://sales.karanrajbhar.in/auth/google/callback
   ```

   For local development also add
   `http://localhost:3000/auth/google/callback`.
5. Copy the **Client ID** and **Client secret** into the deployment
   environment (Vercel → Project → Settings → Environment Variables,
   Production), then redeploy:

   ```
   GOOGLE_CLIENT_ID=<client id>
   GOOGLE_CLIENT_SECRET=<client secret>
   GOOGLE_REDIRECT_URI=https://sales.karanrajbhar.in/auth/google/callback
   ```

   `GOOGLE_REDIRECT_URI` is optional — when unset it is derived from
   the request origin — but setting it in production is recommended.
   Never commit the secret. Until these are set, the Google button
   stays hidden and nothing else changes. Also set `JWT_SECRET` (any
   long random string) in production so sessions survive restarts;
   without it, once Google is configured the signing secret is derived
   from the Google client secret so sign-in still works across
   serverless instances.

## How the import works

1. A CSV file is uploaded to `POST /api/upload`.
2. The header row is matched to the required fields by name or alias
   (case, space and underscore insensitive): `Bill No`, `Bill Date`,
   `Customer Code`, `Item Code`, `Qty` and `Rate` import exactly like
   `order_id`, `order_date`, `customer_id`, `product_sku`, `quantity`
   and `unit_price`. Common value shapes are normalized on the way in —
   `03/10/2026` and `3-Oct-2026` dates, `₹1,200.50` prices, `10%`
   discounts, `Delivered` status. When a header matches nothing, the
   column is inferred from its values if that is unambiguous — a
   column of dates is the order date, small whole numbers are the
   quantity, decimal or currency amounts are the unit price, `10%`
   values are the discount, and known status words are the status.
   Identifier fields (`order_id`, `customer_id`, `product_sku`) are
   never inferred, and neither is a field with two candidate columns.
   Inferred fields are reported as `inferred_fields` in the response.
   If a required field still cannot be matched, the upload returns
   `400` with
   `code: "column_mapping_required"`, the file's headers and the
   mapping detected so far; the dashboard shows a mapping step and
   resubmits the same file with a `mapping` form field (JSON:
   canonical field to column name), which is validated before use.
   The successful response includes the `column_mapping` that was used.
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
`to` query parameters (`YYYY-MM-DD`) to limit the date range. The full
API is described by an OpenAPI document at `GET /api/openapi.json`,
rendered as interactive documentation at `GET /api/docs` (Swagger UI).

Every response carries an `X-Request-Id` header (a client-supplied id
is honoured when it is well-formed). The server writes one structured
JSON log line per request — method, path, status, duration, and the
signed-in user id when present. Query strings and bodies are never
logged, so OAuth codes and uploaded data stay out of the logs. A 500
response repeats the id as `request_id` so a report can be matched to
its log line. Set `REQUEST_LOG=off` to silence the log lines.

| Method | Route | Description |
| --- | --- | --- |
| `GET` | `/health` | Service and database status |
| `GET` | `/api/docs` | Interactive API documentation (Swagger UI) |
| `GET` | `/api/openapi.json` | OpenAPI 3.0 description of the API |
| `POST` | `/api/upload` | Upload a CSV file — sign-in required (multipart form-data, field name `file`, max 5 MB; optional `mapping` JSON field when column names cannot be auto-detected) |
| `GET` | `/api/summary` | Total revenue, orders, units sold, average order value |
| `GET` | `/api/trend` | Revenue and order count grouped by month |
| `GET` | `/api/top-products?limit=5` | Products ranked by revenue |
| `GET` | `/api/category-revenue` | Revenue and order count per category |
| `GET` | `/api/orders?page=1&limit=20` | Paginated order line items, newest first |
| `GET` | `/api/imports` | Your most recent upload batches — sign-in required |
| `GET` | `/api/imports/:id/errors` | Rejected rows of one of your batches, with reasons — sign-in required |
| `POST` | `/api/discrepancy/check` | Compare two reports — CSV or Excel (multipart fields `reportA`, `reportB`, max 5 MB each) — every column kept, mismatches listed with likely reasons |
| `POST` | `/api/datasets/upload` | Save any CSV / Excel file as a dataset with all columns — sign-in required (multipart field `file`, max 5 MB, 10,000 rows, 200 columns) |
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

Column names do not have to match the table below exactly — known
aliases (`Bill No`, `Qty`, `Rate`, `Item Code`, and similar) are
detected automatically, and anything else can be mapped in the
dashboard's mapping step. The canonical names are:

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

The suite (153 tests) covers structured request logging (request ids,
query-string redaction, health-check skipping, disconnect handling),
insights/anomaly detection, the sample
generator, auth (hashing, JWT, register/login, Continue with Google
with mocked token/JWKS endpoints and real RS256 verification, account
linking, state mismatch, unverified email, unconfigured mode, and
401/owner-scoping on upload + import-history with the sample staying
public), rate limiting, CSV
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

Optional, for Continue with Google: `GOOGLE_CLIENT_ID`,
`GOOGLE_CLIENT_SECRET` and `GOOGLE_REDIRECT_URI` (see "Enabling Google
sign-in" above). Optional, for AI column detection in the discrepancy checker:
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
    auth.js            email/password register + login (JWT)
    google.js          Continue with Google (OAuth redirect flow)
  utils/
    csvValidator.js    CSV parser and row validation
    columnMapping.js   header alias detection and mapping validation
    discrepancy.js     column detection, aggregation, reason logic
    aiColumnMapping.js Gemini column detection with alias fallback
    tableParser.js     shared CSV/Excel parsing, all columns kept
    auth.js            scrypt hashing + HS256 JWT primitives
    googleAuth.js      Google OAuth (state, PKCE, JWKS verification)
  middleware/
    errorHandler.js    central error responses
    rateLimit.js       per-IP fixed-window rate limiting
    requestLogger.js   structured JSON request logs + request ids
    auth.js            optional/required sign-in checks
public/                dashboard (HTML, CSS, vanilla JS, inline SVG charts)
docs/
  dashboard.png        README screenshot (sample data loaded)
db/
  schema.sql           tables, indexes, sales_fact view
  sample_sales.csv     example import file
tests/                 Jest + Supertest suites
```
