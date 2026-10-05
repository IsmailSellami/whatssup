// Inactivity re-engagement campaign — daily Vercel Cron.
//
// This used to run inside the WhatsApp Worker (worker/src/inactivity.js,
// every 6 h). It is a stateless scheduled batch job that only writes rows to
// the `notifications` queue, so it was moved here: on Deplexo Free (128 MB)
// the Worker should not spend a periodic full-table scan, and Vercel's free
// tier triggers crons once a day, which is equivalent because the whole
// decision is date-based and inserts are deduplicated.
//
// The Worker still does everything that matters: it picks the row up via
// LISTEN/NOTIFY and renders the final text through its existing
// fallbackMessage() (worker/src/queue.js). That is why `message` is inserted
// as NULL here — one single source of truth for the templates, and the
// customer's name is read fresh at send time.
//
// NOTHING is imported from worker/src on purpose: importing whatsapp.js
// would drag Baileys (~48 MB) into the Vercel bundle.

import crypto from 'node:crypto';
import { createClient } from '@supabase/supabase-js';

const PAGE_SIZE = 1000; // PostgREST default/max rows per response
const CHUNK_SIZE = 200; // keeps `in.(...)` URLs well under any limit

function required(name) {
  const value = process.env[name];
  if (!value || !String(value).trim()) {
    throw new Error(`Missing required environment variable: ${name}`);
  }
  return String(value).trim();
}

// Kept in sync with worker/src/whatsapp.js normalizePhone(). Duplicated
// deliberately instead of imported (see note at the top of this file).
function normalizePhone(phone) {
  if (!phone || typeof phone !== 'string') return null;
  let cleaned = phone.replace(/[\s\-().]/g, '');
  if (cleaned.startsWith('+')) cleaned = cleaned.slice(1);
  if (cleaned.length === 8) cleaned = '216' + cleaned;
  if (cleaned.length !== 11 || !cleaned.startsWith('216')) return null;
  if (!/^\d{11}$/.test(cleaned)) return null;
  return cleaned;
}

function chunk(list, size) {
  const out = [];
  for (let i = 0; i < list.length; i += size) out.push(list.slice(i, i + size));
  return out;
}

function timingSafeEqual(a, b) {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length > 0 && x.length === y.length && crypto.timingSafeEqual(x, y);
}

async function readAllActivity(supabase) {
  const rows = [];
  for (let from = 0; ; from += PAGE_SIZE) {
    const { data, error } = await supabase
      .from('notification_last_activity')
      .select('qr_code_id,last_activity_on')
      .order('qr_code_id', { ascending: true })
      .range(from, from + PAGE_SIZE - 1);
    if (error) throw new Error(`notification_last_activity: ${error.message}`);
    rows.push(...(data || []));
    if (!data || data.length < PAGE_SIZE) break;
  }
  return rows;
}

async function readOptedInCards(supabase, qrCodeIds) {
  const cards = new Map();
  for (const ids of chunk([...new Set(qrCodeIds)], CHUNK_SIZE)) {
    const { data, error } = await supabase
      .from('qr_code')
      .select('id,phone,name')
      .in('id', ids)
      .eq('whatsapp_opted_in', true);
    if (error) throw new Error(`qr_code: ${error.message}`);
    for (const row of data || []) cards.set(row.id, row);
  }
  return cards;
}

async function insertRows(supabase, rows) {
  let created = 0;
  for (const batch of chunk(rows, CHUNK_SIZE)) {
    const { data, error } = await supabase
      .from('notifications')
      .upsert(batch, {
        onConflict: 'qr_code_id,category,ref_id',
        ignoreDuplicates: true,
      })
      .select('id');
    if (error) throw new Error(`notifications upsert: ${error.message}`);
    created += (data || []).length;
  }
  return created;
}

export default async function handler(req, res) {
  // Vercel invokes crons with GET; POST is allowed for manual runs.
  if (req.method !== 'GET' && req.method !== 'POST') {
    return res.status(405).json({ ok: false, error: 'Method not allowed' });
  }

  // Optional: when CRON_SECRET is set, Vercel sends it automatically and
  // nobody else gets to trigger the job.
  const cronSecret = process.env.CRON_SECRET;
  if (cronSecret) {
    const auth = req.headers.authorization || '';
    const token = auth.startsWith('Bearer ') ? auth.slice(7) : '';
    if (!timingSafeEqual(token, cronSecret)) {
      return res.status(401).json({ ok: false, error: 'Unauthorized' });
    }
  }

  const dryRun = String(process.env.DRY_RUN || '').trim() === '1';

  try {
    // Same guard as worker/src/config.js: never below 7 days.
    const minDays = Math.max(parseInt(process.env.INACTIVITY_DAYS || '7', 10) || 7, 7);

    const supabase = createClient(required('SUPABASE_URL'), required('SUPABASE_SERVICE_ROLE_KEY'), {
      auth: { persistSession: false },
    });

    const activity = await readAllActivity(supabase);
    const cards = await readOptedInCards(
      supabase,
      activity.map((r) => r.qr_code_id),
    );

    // Identical date/category math to the Worker's previous implementation.
    const now = new Date();
    const todayUtc = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());

    const candidates = [];
    for (const row of activity) {
      const last = String(row.last_activity_on).slice(0, 10);
      const then = Date.parse(last);
      if (Number.isNaN(then)) continue;

      const days = Math.floor((todayUtc - then) / 86400000);
      const category =
        days >= Math.max(minDays, 10) ? 'inactive_10' : days >= minDays ? 'inactive_7' : null;
      if (!category) continue;

      const card = cards.get(row.qr_code_id);
      if (!card) continue;
      if (!normalizePhone(card.phone)) continue;

      candidates.push({
        qr_code_id: row.qr_code_id,
        category,
        ref_id: last,
        // Rendered by the Worker through fallbackMessage() at send time.
        message: null,
        template_name: category === 'inactive_10' ? 'sellamo_inactive_10' : 'sellamo_inactive_7',
        status: 'pending',
      });
    }

    if (dryRun) {
      return res.status(200).json({
        ok: true,
        dryRun: true,
        minDays,
        scanned: activity.length,
        eligible: candidates.length,
        candidates,
      });
    }

    const created = await insertRows(supabase, candidates);
    console.log(`[cron-inactivity] created ${created} re-engagement notification(s)`);

    return res.status(200).json({
      ok: true,
      minDays,
      scanned: activity.length,
      eligible: candidates.length,
      created,
    });
  } catch (err) {
    console.error('[cron-inactivity] failed:', err.message || err);
    return res.status(500).json({ ok: false, error: String(err.message || err) });
  }
}