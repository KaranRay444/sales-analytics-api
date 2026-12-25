-- Sales Analytics API — PostgreSQL schema
--
-- Import flow: a CSV file is uploaded, every row is validated, valid rows
-- are written into the normalized tables below, and rejected rows are kept
-- in import_errors with the reason so the uploader can fix and re-send them.

BEGIN;

-- One row per uploaded file.
CREATE TABLE IF NOT EXISTS import_batches (
    id              BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    file_name       TEXT NOT NULL,
    total_rows      INTEGER NOT NULL DEFAULT 0 CHECK (total_rows >= 0),
    inserted_rows   INTEGER NOT NULL DEFAULT 0 CHECK (inserted_rows >= 0),
    rejected_rows   INTEGER NOT NULL DEFAULT 0 CHECK (rejected_rows >= 0),
    status          TEXT NOT NULL DEFAULT 'processing'
                    CHECK (status IN ('processing', 'completed', 'failed')),
    created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Rows that failed validation or could not be inserted, with the reason.
CREATE TABLE IF NOT EXISTS import_errors (
    id              BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    import_batch_id BIGINT NOT NULL REFERENCES import_batches(id) ON DELETE CASCADE,
    row_number      INTEGER NOT NULL CHECK (row_number > 0),
    raw_data        JSONB NOT NULL,
    error_message   TEXT NOT NULL,
    created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS categories (
    id         BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    name       TEXT NOT NULL UNIQUE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS products (
    id          BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    sku         TEXT NOT NULL UNIQUE,
    name        TEXT NOT NULL,
    category_id BIGINT NOT NULL REFERENCES categories(id),
    unit_price  NUMERIC(12, 2) NOT NULL CHECK (unit_price >= 0),
    created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS customers (
    id                   BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    external_customer_id TEXT NOT NULL UNIQUE,
    name                 TEXT NOT NULL,
    city                 TEXT,
    state                TEXT,
    created_at           TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS orders (
    id                BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    external_order_id TEXT NOT NULL UNIQUE,
    customer_id       BIGINT NOT NULL REFERENCES customers(id),
    order_date        DATE NOT NULL,
    status            TEXT NOT NULL DEFAULT 'completed'
                      CHECK (status IN ('completed', 'cancelled', 'returned')),
    import_batch_id   BIGINT REFERENCES import_batches(id) ON DELETE SET NULL,
    created_at        TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS order_items (
    id               BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    order_id         BIGINT NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
    product_id       BIGINT NOT NULL REFERENCES products(id),
    quantity         INTEGER NOT NULL CHECK (quantity > 0),
    unit_price       NUMERIC(12, 2) NOT NULL CHECK (unit_price >= 0),
    discount_percent NUMERIC(5, 2) NOT NULL DEFAULT 0
                     CHECK (discount_percent >= 0 AND discount_percent <= 100),
    line_total       NUMERIC(14, 2) GENERATED ALWAYS AS
                     (quantity * unit_price * (1 - discount_percent / 100.0)) STORED,
    UNIQUE (order_id, product_id)
);

CREATE INDEX IF NOT EXISTS idx_orders_date_status
    ON orders (order_date, status);
CREATE INDEX IF NOT EXISTS idx_orders_customer
    ON orders (customer_id);
CREATE INDEX IF NOT EXISTS idx_order_items_product
    ON order_items (product_id);
CREATE INDEX IF NOT EXISTS idx_products_category
    ON products (category_id);
CREATE INDEX IF NOT EXISTS idx_import_errors_batch
    ON import_errors (import_batch_id);

-- Generic datasets: any CSV / Excel file uploaded as-is, with every
-- column kept. Column names + inferred types live on the dataset;
-- each row is stored whole as JSONB keyed by column name.
CREATE TABLE IF NOT EXISTS datasets (
    id         BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    name       TEXT NOT NULL,
    columns    JSONB NOT NULL,
    row_count  INTEGER NOT NULL DEFAULT 0 CHECK (row_count >= 0),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS dataset_rows (
    id         BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    dataset_id BIGINT NOT NULL REFERENCES datasets(id) ON DELETE CASCADE,
    row_number INTEGER NOT NULL CHECK (row_number > 0),
    data       JSONB NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_dataset_rows_dataset
    ON dataset_rows (dataset_id, row_number);

-- Flattened view used by every analytics query. Only completed orders
-- count towards revenue; cancelled and returned orders stay in the
-- tables for record but never reach the reports.
CREATE OR REPLACE VIEW sales_fact AS
SELECT
    o.id                AS order_id,
    o.external_order_id,
    o.order_date,
    o.status,
    c.external_customer_id,
    c.name              AS customer_name,
    c.city,
    c.state,
    p.sku               AS product_sku,
    p.name              AS product_name,
    cat.name            AS category,
    oi.quantity,
    oi.unit_price,
    oi.discount_percent,
    oi.line_total       AS revenue
FROM orders o
JOIN customers c      ON c.id = o.customer_id
JOIN order_items oi   ON oi.order_id = o.id
JOIN products p       ON p.id = oi.product_id
JOIN categories cat   ON cat.id = p.category_id
WHERE o.status = 'completed';

-- Accounts. Sign-in is required to upload your own files (imports and
-- datasets are private to the owner); the sample data, dashboard,
-- insights and ask stay public. Accounts come from email + password or
-- "Continue with Google" (google_sub set, password_hash NULL).
CREATE TABLE IF NOT EXISTS users (
    id            BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    email         TEXT NOT NULL UNIQUE,
    name          TEXT NOT NULL,
    password_hash TEXT,
    google_sub    TEXT,
    avatar_url    TEXT,
    created_at    TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
ALTER TABLE users ADD COLUMN IF NOT EXISTS google_sub TEXT;
ALTER TABLE users ADD COLUMN IF NOT EXISTS avatar_url TEXT;
ALTER TABLE users ALTER COLUMN password_hash DROP NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS idx_users_google_sub
    ON users (google_sub) WHERE google_sub IS NOT NULL;
ALTER TABLE datasets ADD COLUMN IF NOT EXISTS owner_id BIGINT REFERENCES users(id) ON DELETE SET NULL;
ALTER TABLE import_batches ADD COLUMN IF NOT EXISTS owner_id BIGINT REFERENCES users(id) ON DELETE SET NULL;

COMMIT;
