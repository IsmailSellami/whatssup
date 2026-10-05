import 'dotenv/config';

function required(name) {
  const value = process.env[name];
  if (!value || !String(value).trim()) {
    throw new Error(`Missing required environment variable: ${name}`);
  }
  return String(value).trim();
}

// Hard constant, NOT an env var: this string is a literal in
// supabase/migration_notify_trigger.sql. Making it configurable would let
// the two sides drift apart and silently disable instant notification
// delivery, so it is validated instead of read from the environment.
const NOTIFY_CHANNEL = 'whatssup_notifications';
if (!/^[a-z_][a-z0-9_]*$/.test(NOTIFY_CHANNEL)) {
  throw new Error(`Invalid NOTIFY_CHANNEL: ${NOTIFY_CHANNEL}`);
}

const config = {
  databaseUrl: process.env.DATABASE_URL
    ? process.env.DATABASE_URL
    : (() => {
        throw new Error('Missing required environment variable: DATABASE_URL');
      })(),
  sessionPath: process.env.WHATSAPP_SESSION_PATH || './data/session',
  sessionStorage: String(process.env.SESSION_STORAGE || 'file').trim().toLowerCase(),
  // Default 2: the free Deplexo container has 128 MB of RAM and every idle
  // pool client costs a few MB. src/listener.js holds one extra dedicated
  // connection for LISTEN, so 2 + 1 = 3 sessions in total (was 5).
  dbPoolMax: parseInt(process.env.DB_POOL_MAX || '2', 10) || 2,
  apiSecret: required('WORKER_API_SECRET'),
  port: parseInt(process.env.PORT || '8747', 10),
  host: process.env.HOST || '0.0.0.0',
  batchSize: parseInt(process.env.WA_BATCH_SIZE || '5', 10) || 5,
  maxRetryCount: parseInt(process.env.MAX_RETRY_COUNT || '3', 10) || 3,
  notifyChannel: NOTIFY_CHANNEL,
  // Low-frequency safety sweep so a notification is never lost even if a
  // NOTIFY is missed. The Worker no longer needs a realtime subscription.
  queueSweepMs: parseInt(process.env.QUEUE_SWEEP_MS || '60000', 10) || 60000,
};

export default config;