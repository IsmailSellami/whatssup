import pg from 'pg';
import config from './config.js';

function buildConnectionString(raw) {
  return raw.replace(/sslmode=[^&]*&?/g, '').replace(/[?&]$/, '');
}

const pool = new pg.Pool({
  connectionString: buildConnectionString(config.databaseUrl),
  ssl: { rejectUnauthorized: false },
  max: 5,
  idleTimeoutMillis: 30000,
  connectionTimeoutMillis: 30000,
});

pool.on('error', (err) => {
  console.error('[db] idle client error:', err.message);
});

export default pool;