const { Pool } = require('pg');

const connectionString = process.env.DATABASE_URL;

if (!connectionString) {
  console.warn(
    'DATABASE_URL is not set. Copy .env.example to .env and add your PostgreSQL connection string.'
  );
}

// Hosted Postgres providers (Neon, Supabase, Render external URL) require
// SSL. Local and Docker databases do not, so SSL stays off unless the
// connection string asks for it or PGSSL=true is set explicitly.
const useSsl =
  process.env.PGSSL === 'true' ||
  (connectionString && connectionString.includes('sslmode=require'));

const pool = new Pool({
  connectionString,
  ssl: useSsl ? { rejectUnauthorized: false } : undefined,
});

pool.on('error', (err) => {
  console.error('Unexpected error on idle database client:', err.message);
});

function query(text, params) {
  return pool.query(text, params);
}

// Serverless (Vercel): create tables on first request if missing.
// Schema uses CREATE TABLE IF NOT EXISTS, safe to run repeatedly.
let schemaPromise = null;
function ensureSchema() {
  if (!connectionString) return Promise.resolve();
  if (!schemaPromise) {
    const fs = require('fs');
    const path = require('path');
    const sql = fs.readFileSync(path.join(__dirname, '..', 'db', 'schema.sql'), 'utf8');
    schemaPromise = pool.query(sql).catch((err) => {
      schemaPromise = null;
      throw err;
    });
  }
  return schemaPromise;
}

const isDatabaseConfigured = Boolean(connectionString);

module.exports = { pool, query, ensureSchema, isDatabaseConfigured };
