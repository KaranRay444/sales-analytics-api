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

module.exports = { pool, query };
