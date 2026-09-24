import 'dotenv/config';

function required(name) {
  const value = process.env[name];
  if (!value || !String(value).trim()) {
    throw new Error(`Missing required environment variable: ${name}`);
  }
  return String(value).trim();
}

const config = {
  supabaseUrl: required('SUPABASE_URL'),
  supabaseServiceRoleKey: required('SUPABASE_SERVICE_ROLE_KEY'),
  databaseUrl: process.env.DATABASE_URL
    ? process.env.DATABASE_URL
    : (() => {
        throw new Error('Missing required environment variable: DATABASE_URL');
      })(),
  sessionPath: process.env.WHATSAPP_SESSION_PATH || './data/session',
  sessionStorage: String(process.env.SESSION_STORAGE || 'file').trim().toLowerCase(),
  apiSecret: required('WORKER_API_SECRET'),
  port: parseInt(process.env.PORT || '8747', 10),
  host: process.env.HOST || '0.0.0.0',
  batchSize: parseInt(process.env.WA_BATCH_SIZE || '5', 10) || 5,
  maxRetryCount: parseInt(process.env.MAX_RETRY_COUNT || '3', 10) || 3,
  inactivityDays: Math.max(parseInt(process.env.INACTIVITY_DAYS || '7', 10) || 7, 7),
  inactivityCheckMs: parseInt(process.env.INACTIVITY_CHECK_MS || '21600000', 10) || 21600000,
  queueSweepMs: parseInt(process.env.QUEUE_SWEEP_MS || '60000', 10) || 60000,
};

export default config;