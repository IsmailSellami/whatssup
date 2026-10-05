# Sellamo WhatsApp — Mini Web App

Small management UI for the [Worker](../worker/). Displays connection state
(QR / connected / connecting / disconnected), errors, uptime, and offers
**Reconnect** / **Disconnect** controls. It never talks to Baileys directly and
never holds WhatsApp session data or Worker secrets in the browser.

## Run locally (no Vercel CLI needed)

1. Make sure the Worker is running: `cd ../worker && npm start`
2. Edit `.env` (copy from `.env.example` if missing):
   - `WORKER_URL=http://localhost:8747`
   - `WORKER_API_SECRET=<same value as worker>`
3. Start the preview server:
   ```
   node local-server.js
   ```
4. Open http://localhost:3000

The status card shows `Connecté` / `Connexion en cours…` / `Déconnecté`, the
linked number, the QR when connecting, the last error and the Worker uptime.

## Run with Vercel CLI

```
npx vercel dev
```

Not available / not configured yet.

## Deploy

```
vercel --prod
```

Set `WORKER_URL` and `WORKER_API_SECRET` in Vercel → Project Settings →
Environment Variables (never expose the secret to the browser). The inactivity
cron additionally needs `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`,
`INACTIVITY_DAYS` and optionally `CRON_SECRET` — see `.env.example`.

## Inactivity cron (Vercel Cron)

`api/cron-inactivity.js` runs **daily at 04:00 UTC** (`vercel.json` → `crons`).
It replaces the Worker-side job that used to run every 6 h, so the 128 MB
Deplexo container no longer spends a periodic full-table scan on it.

It does one thing: INSERT re-engagement rows into the `notifications` queue for
customers inactive for 7/10 days, with `message = null`. The Worker picks them
up (PostgreSQL `LISTEN/NOTIFY`, 60 s sweep as a safety net) and renders the final
text through its own `fallbackMessage()`, so there is exactly one copy of every
template. `onConflict: 'qr_code_id,category,ref_id'` + `ignoreDuplicates: true`
makes repeated runs no-ops. Nothing from `worker/src` is imported here — that
would pull Baileys into the Vercel bundle.

Useful flags:

- `DRY_RUN=1` → reports `scanned` / `eligible` / `candidates` and writes nothing.
- `CRON_SECRET=<value>` → only answers requests with `Authorization: Bearer <value>`
  (Vercel sends it automatically for scheduled runs).

## Structure

```
web/
├─ index.html          single page: connection state + controls
├─ style.css           compact styles
├─ app.js              polls /api/status, renders badge/QR, wires buttons
├─ qrcode.min.js       vendored qrcode-generator (no CDN)
├─ local-server.js     zero-dependency local preview + proxy (dev only)
├─ api/
│  ├─ status.js        GET  -> Worker /api/status
│  ├─ qr.js            GET  -> Worker /api/qr
│  ├─ reconnect.js     POST -> Worker /api/reconnect
│  ├─ disconnect.js    POST -> Worker /api/disconnect
│  └─ cron-inactivity.js  daily Vercel Cron -> Supabase queue insert
├─ vercel.json         rewrites + the inactivity cron schedule
└─ .env.example
```

The four proxy functions hold `WORKER_API_SECRET` server-side and forward the
request to the Worker with a Bearer header — unchanged. `local-server.js`
mimics that exact behaviour locally. `cron-inactivity.js` is independent of the
Worker: it talks to Supabase, not to the socket host.