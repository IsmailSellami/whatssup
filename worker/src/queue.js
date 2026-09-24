import pool from './db.js';
import config from './config.js';
import { normalizePhone, isConnected, sendText } from './whatsapp.js';

export function fallbackMessage(category, name) {
  const client = name || 'Client';
  switch (category) {
    case 'points':
      return `Bonjour ${client}, votre solde de points fidélité a été mis à jour.`;
    case 'reward':
      return `Bonjour ${client}, vous avez débloqué une nouvelle récompense !`;
    case 'challenge':
      return `Bonjour ${client}, vous avez terminé un défi !`;
    case 'promotion':
      return `Bonjour ${client}, profitez de notre promotion actuelle !`;
    case 'forfait':
      return `Bonjour ${client}, découvrez notre nouveau forfait !`;
    case 'inactive_7':
      return `Bonjour ${client}, cela fait un moment que nous n'avons pas eu de vos nouvelles. Nous serions ravis de vous revoir !`;
    case 'inactive_10':
      return `Bonjour ${client}, votre récompense fidélité vous attend. Revenez vite chez nous !`;
    default:
      return `Bonjour ${client}, nous avons une information pour vous.`;
  }
}

export async function startupRecovery() {
  const r = await pool.query(
    `UPDATE notifications SET status = 'pending', updated_at = now() WHERE status = 'sending'`,
  );
  if (r.rowCount > 0) console.log(`[queue] recovered ${r.rowCount} rows stuck in 'sending'`);
}

export async function reclaimStaleSending() {
  const r = await pool.query(
    `UPDATE notifications
        SET status = 'pending',
            error = 'sending timeout, requeued',
            updated_at = now()
      WHERE status = 'sending'
        AND updated_at < now() - interval '90 seconds'
      RETURNING id`,
  );
  if (r.rowCount > 0) {
    console.log(`[queue] reclaimed ${r.rowCount} stale 'sending' rows`);
    return r.rows.map((row) => row.id);
  }
  return [];
}

export async function processNotification(id) {
  if (!isConnected()) return false;

  const claimed = await pool.query(
    `UPDATE notifications
        SET status = 'sending',
            updated_at = now()
      WHERE id = $1
        AND status IN ('pending', 'failed')
        AND retry_count < $2
      RETURNING id, qr_code_id, message, category, status`,
    [id, config.maxRetryCount],
  );
  if (claimed.rowCount !== 1) return false;

  const row = claimed.rows[0];
  await deliverClaimedRow(row);
  return true;
}

async function deliverClaimedRow(row) {
  try {
    if (!isConnected()) {
      await pool.query(`UPDATE notifications SET status = 'pending', updated_at = now() WHERE id = $1`, [row.id]);
      return;
    }

    const cardResult = await pool.query(
      `SELECT phone, name, whatsapp_opted_in FROM qr_code WHERE id = $1`,
      [row.qr_code_id],
    );
    if (cardResult.rowCount === 0) {
      await fail(row.id, null, 'Client introuvable');
      return;
    }
    const card = cardResult.rows[0];

    const phone = normalizePhone(card.phone);
    if (!phone) {
      await fail(row.id, null, 'Numéro invalide');
      return;
    }

    const text = row.message || fallbackMessage(row.category, card.name);

    try {
      const sent = await sendText(phone, text);
      const mid = (sent && sent.key && sent.key.id) || null;
      await pool.query(
        `UPDATE notifications
            SET status = 'sent',
                sent_at = now(),
                error = NULL,
                whatsapp_message_id = $2,
                updated_at = now()
          WHERE id = $1`,
        [row.id, mid],
      );
      console.log(`[queue] sent id=${row.id} category=${row.category} to=${phone} mid=${mid}`);
    } catch (err) {
      if (err && err.code === 'SEND_TIMEOUT') throw err;
      console.log(`[queue] fail id=${row.id} category=${row.category} to=${phone} err=${err?.message || err}`);
      await fail(row.id, err, null);
    }
  } catch (err) {
    await pool.query(
      `UPDATE notifications SET status = 'pending', error = NULL, updated_at = now() WHERE id = $1`,
      [row.id],
    );
    console.error('[queue] deliver failed for row', row.id, ':', err.message || err);
  }
}

async function fail(id, err, fixedMessage) {
  const message = fixedMessage || String((err && err.message) || err).slice(0, 500);
  await pool.query(
    `UPDATE notifications
        SET status = 'failed',
            error = $2,
            retry_count = retry_count + 1,
            updated_at = now()
      WHERE id = $1`,
    [id, message],
  );
}

export async function sweep() {
  if (!isConnected()) return;

  const reclaimed = await reclaimStaleSending();

  const candidates = await pool.query(
    `SELECT id
       FROM notifications
      WHERE status = 'pending'
         OR (status = 'failed' AND retry_count < $1)
      ORDER BY created_at ASC
      LIMIT $2`,
    [config.maxRetryCount, config.batchSize],
  );

  const ids = new Set(candidates.rows.map((row) => row.id));
  for (const id of reclaimed) ids.add(id);

  for (const id of ids) {
    if (!isConnected()) break;
    try {
      await processNotification(id);
    } catch (err) {
      console.error('[queue] processNotification failed:', id, err.message || err);
    }
  }
}