import config from './config.js';
import pool from './db.js';
import { getSnapshot } from './status.js';
import { start, shutdown as shutdownWhatsApp } from './whatsapp.js';
import { startupRecovery, sweep } from './queue.js';
import { initRealtime, shutdownRealtime } from './realtime.js';
import { runInactivityCheck } from './inactivity.js';
import { startApi } from './api.js';

let inactivityTimer = null;
let shuttingDown = false;

async function withRetry(fn, attempts = 5, label = 'op') {
  for (let i = 1; i <= attempts; i++) {
    try {
      return await fn();
    } catch (err) {
      if (i === attempts) throw err;
      console.warn(`[boot] ${label} attempt ${i} failed (${err.message}), retrying...`);
      await new Promise((r) => setTimeout(r, 2000 * i));
    }
  }
}

async function boot() {
  console.log('[whatssup] worker starting');

  try {
    await withRetry(() => startupRecovery(), 5, 'startup recovery');
  } catch (err) {
    console.error('[boot] startup recovery failed (continuing):', err.message || err);
  }

  await startApi();

  initRealtime();
  sweep().catch((err) => console.error('[boot] initial sweep failed:', err.message || err));

  runInactivityCheck().catch((err) =>
    console.error('[boot] inactivity check failed:', err.message || err),
  );
  inactivityTimer = setInterval(
    () => runInactivityCheck().catch((err) => console.error('[inactivity] check failed:', err.message || err)),
    config.inactivityCheckMs,
  );

  await start();

  console.log('[whatssup] worker ready — state:', getSnapshot().state);
}

async function shutdown() {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log('[whatssup] shutting down');

  if (inactivityTimer) clearInterval(inactivityTimer);

  await shutdownWhatsApp();
  await shutdownRealtime();
  try {
    await pool.end();
  } catch {
    /* ignore */
  }
  process.exit(0);
}

process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);
process.on('unhandledRejection', (reason) => {
  console.error('[whatssup] unhandledRejection:', reason);
});

boot().catch((err) => {
  console.error('[whatssup] FATAL boot error:', err);
  process.exit(1);
});