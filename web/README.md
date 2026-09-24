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
Environment Variables (never expose the secret to the browser).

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
│  └─ disconnect.js    POST -> Worker /api/disconnect
├─ vercel.json
└─ .env.example
```

The `api/*.js` functions hold `WORKER_API_SECRET` server-side and forward the
request to the Worker with a Bearer header. `local-server.js` mimics that exact
behaviour locally.