import pg from 'pg';
import config from './config.js';
import { buildConnectionString } from './db.js';
import { processNotification, sweep } from './queue.js';

// Replaces the Supabase Realtime WebSocket with PostgreSQL LISTEN/NOTIFY.
// The trigger in supabase/migration_notify_trigger.sql fires
//   pg_notify('whatssup_notifications', <new row id>)
// on every INSERT into public.notifications, and we hand that id to the
// same queue send path the realtime handler used.
//
// Uses ONE dedicated pg.Client (not a pool checkout) so it never starves
// the queue queries of pool capacity. It also survives idleTimeoutMillis,
// which would otherwise drop the session out from under a LISTEN.
//
// The 60 s safety sweep is kept as a single safety net: a missed
// notification is still delivered within config.queueSweepMs.

const RECONNECT_MIN_MS = 2000;
const RECONNECT_MAX_MS = 30000;

let client = null;
let sweepTimer = null;
let reconnectTimer = null;
let reconnectDelay = RECONNECT_MIN_MS;
let connecting = false;
let stopped = false;

function clearReconnectTimer() {
  if (reconnectTimer) {
    clearTimeout(reconnectTimer);
    reconnectTimer = null;
  }
}

function scheduleReconnect(reason) {
  if (stopped || reconnectTimer) return;
  const delay = reconnectDelay;
  reconnectDelay = Math.min(reconnectDelay * 2, RECONNECT_MAX_MS);
  console.warn(
    `[listener] ${reason} — reconnecting in ${Math.round(delay / 1000)}s`,
  );
  clearReconnectTimer();
  reconnectTimer = setTimeout(() => {
    reconnectTimer = null;
    ensureConnected();
  }, delay);
}

async function connect() {
  const c = new pg.Client({
    connectionString: buildConnectionString(config.databaseUrl),
    ssl: { rejectUnauthorized: false },
    application_name: 'whatssup-listener',
  });

  c.on('notification', (msg) => {
    if (msg.channel !== config.notifyChannel) return;
    const id = Number(msg.payload);
    if (!Number.isInteger(id) || id <= 0) return;
    console.log(`[listener] ${config.notifyChannel} -> notification id=${id}`);
    processNotification(id).catch((err) =>
      console.error('[listener] process failed:', err.message || err),
    );
  });

  const drop = (reason) => {
    if (client === c) {
      client = null;
      scheduleReconnect(reason);
    }
  };
  c.on('error', (err) => drop(`client error: ${err.message}`));
  c.on('end', () => drop('connection ended'));

  await c.connect();
  await c.query(`LISTEN ${config.notifyChannel}`);
  client = c;

  console.log(`[listener] listening on ${config.notifyChannel}`);
  sweep().catch((err) =>
    console.error('[listener] catch-up sweep failed:', err.message || err),
  );
}

// Single-flight: only one connect attempt can be in flight, and only one
// reconnect timer can ever be pending.
async function ensureConnected() {
  if (stopped || connecting || client) return;
  connecting = true;
  try {
    await connect();
    reconnectDelay = RECONNECT_MIN_MS;
  } catch (err) {
    scheduleReconnect(`connect failed (${err.message || err})`);
  } finally {
    connecting = false;
  }
}

export function initListener() {
  stopped = false;
  sweepTimer = setInterval(() => {
    sweep().catch((err) =>
      console.error('[listener] safety sweep failed:', err.message || err),
    );
  }, config.queueSweepMs);

  ensureConnected();
}

export async function shutdownListener() {
  stopped = true;
  if (sweepTimer) clearInterval(sweepTimer);
  sweepTimer = null;
  clearReconnectTimer();

  const c = client;
  client = null;
  if (c) {
    try {
      await c.end();
    } catch {
      /* ignore */
    }
  }
}

export function isListening() {
  return !!client;
}