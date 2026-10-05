// One-off migration: copy a file-based Baileys session (./data/session) into the
// Postgres `whatssup_session` table used when SESSION_STORAGE=postgres, so a
// deployed Worker restores the linked device without a QR re-scan.
//
//   1. Stop every Worker that owns the WhatsApp session right now (only one
//      client can be linked at a time, otherwise WhatsApp answers 440).
//   2. cd worker && node scripts/migrate-session-to-postgres.mjs
//
// Reads DATABASE_URL and WHATSAPP_SESSION_PATH from worker/.env (or the
// environment). Re-running is safe: keys are upserted, nothing is deleted.
import fs from 'node:fs';
import path from 'node:path';
import { BufferJSON } from '@whiskeysockets/baileys';
import config from '../src/config.js';
import pool from '../src/db.js';

const TABLE = 'whatssup_session';

async function main() {
  const src = path.resolve(config.sessionPath);
  if (!fs.existsSync(src)) throw new Error(`Session folder not found: ${src}`);

  if (!fs.existsSync(path.join(src, 'creds.json'))) {
    console.warn(`[migrate] WARNING: no creds.json in ${src} — the Worker will ask for a QR scan`);
  }

  const files = fs.readdirSync(src).filter((file) => file.endsWith('.json'));
  if (files.length === 0) throw new Error(`No *.json session files in ${src}`);

  console.log(`[migrate] ${files.length} session file(s) from ${src}`);
  console.log('[migrate] ensure the local Worker is stopped (it owns the live session)');

  await pool.query(`
    CREATE TABLE IF NOT EXISTS ${TABLE} (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
    )
  `);

  for (const file of files) {
    const value = JSON.parse(fs.readFileSync(path.join(src, file), 'utf8'), BufferJSON.reviver);
    await pool.query(
      `INSERT INTO ${TABLE} (key, value, updated_at)
       VALUES ($1, $2, now())
       ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now()`,
      [file, JSON.stringify(value, BufferJSON.replacer)],
    );
  }

  const { rows } = await pool.query(`SELECT count(*)::int AS n FROM ${TABLE}`);
  console.log(`[migrate] done — ${files.length} key(s) written, ${rows[0].n} row(s) in ${TABLE}`);
  console.log('[migrate] start the Worker with SESSION_STORAGE=postgres to use them (no QR scan needed)');
}

main()
  .then(() => pool.end())
  .then(() => process.exit(0))
  .catch(async (err) => {
    console.error('[migrate] FAILED:', err.message || err);
    await pool.end().catch(() => {});
    process.exit(1);
  });