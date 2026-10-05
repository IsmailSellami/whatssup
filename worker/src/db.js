import pg from 'pg';
import config from './config.js';

// Supabase's connection pooler rejects connections that carry an
// `sslmode` query parameter (it answers the TLS negotiation with
// "The server does not support SSL connections"). Stripping it here and
// forcing `ssl` below is REQUIRED — do not "simplify" it away.
// Exported so the LISTEN client (src/listener.js) reuses the exact same
// connection settings as the pool instead of duplicating the logic.
export function buildConnectionString(raw) {
  return raw.replace(/sslmode=[^&]*&?/g, '').replace(/[?&]$/, '');
}

const pool = new pg.Pool({
  connectionString: buildConnectionString(config.databaseUrl),
  ssl: { rejectUnauthorized: false },
  max: config.dbPoolMax,
  idleTimeoutMillis: 30000,
  connectionTimeoutMillis: 30000,
});

pool.on('error', (err) => {
  console.error('[db] idle client error:', err.message);
});

export default pool;