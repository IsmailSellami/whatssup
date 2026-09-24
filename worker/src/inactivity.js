import pool from './db.js';
import config from './config.js';
import { normalizePhone } from './whatsapp.js';
import { fallbackMessage } from './queue.js';

export async function runInactivityCheck() {
  const minDays = config.inactivityDays;
  const now = new Date();
  const todayUtc = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());

  const rows = await pool.query(
    `SELECT qr_code_id, last_activity_on FROM public.notification_last_activity`,
  );

  let created = 0;

  for (const r of rows.rows) {
    const last = String(r.last_activity_on).slice(0, 10);
    const then = Date.parse(last);
    if (Number.isNaN(then)) continue;
    const days = Math.floor((todayUtc - then) / 86400000);
    const category = days >= Math.max(minDays, 10) ? 'inactive_10' : days >= minDays ? 'inactive_7' : null;
    if (!category) continue;

    const card = await pool.query(
      `SELECT whatsapp_opted_in, phone, name FROM qr_code WHERE id = $1`,
      [r.qr_code_id],
    );
    if (card.rowCount === 0 || !card.rows[0].whatsapp_opted_in) continue;
    if (!normalizePhone(card.rows[0].phone)) continue;

    const result = await pool.query(
      `INSERT INTO notifications (qr_code_id, category, ref_id, message, template_name, status)
       VALUES ($1, $2, $3, $4, $5, 'pending')
       ON CONFLICT (qr_code_id, category, ref_id) DO NOTHING`,
      [
        r.qr_code_id,
        category,
        last,
        fallbackMessage(category, card.rows[0].name),
        category === 'inactive_10' ? 'sellamo_inactive_10' : 'sellamo_inactive_7',
      ],
    );
    created += result.rowCount || 0;
  }

  if (created > 0) console.log(`[inactivity] created ${created} re-engagement notification(s)`);
}