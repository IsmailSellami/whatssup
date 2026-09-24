# whatssup — Independent WhatsApp service for Sellamo

WhatsApp/Baileys, fully separated from the Sellamo POS Electron application.

## Architecture

```
Electron (Sellamo POS desktop)          Vercel (Mini Web App — management UI only)
   │  INSERT notification (pending)          │  HTTPS + Bearer WORKER_API_SECRET
   ▼                                        ▼
Supabase (notifications = bridge queue) → WhatsApp Worker (online, long-running)
                                               │
                                               │  Baileys (session, QR, reconnect, send)
                                               ▼
                                           WhatsApp
```

- **Electron** only creates `pending` notification rows. It never talks to WhatsApp.
- **Supabase** is the bridge: realtime delivers new `pending` rows to the Worker.
- **WhatsApp Worker** (this repo, `worker/`) is the ONLY component that talks to WhatsApp.
  It runs as a persistent online service — independent of Electron, the Mini Web App and the user's browser/PC.
- **Mini Web App** (`web/`) is a Vercel-hosted management interface (QR, status, reconnect, disconnect).

## Repositories / projects

```
whatssup/
├─ worker/   independent long-running Node service (Baileys + control API) — deployable alone
├─ web/      Mini Web App for Vercel (static UI + serverless proxy) — deployable alone
└─ supabase/ idempotent SQL migrations for the shared database
```

`worker` and `web` are independently deployed and updated — no Electron rebuild is ever needed.

The Worker is designed to run on a VPS / long-running cloud runtime (Docker or systemd).
It must NOT be deployed as a Vercel Serverless Function (persistent WebSocket + session).

## Quick start (local)

```bash
cd worker
npm install
cp .env.example .env        # fill real values (see below)
npm start
```

On first start with no session, scan the QR shown at `GET /api/qr` (via the Mini Web App).

## Environment

Worker (`worker/.env`) — see `worker/.env.example`.
Web (`web/.env`) — Vercel env only: `WORKER_URL`, `WORKER_API_SECRET` (see `web/.env.example`).

Production (100% free): `worker/DEPLOY.md` — Oracle Cloud Free VPS + PM2 +
DuckDNS + Caddy/Let's Encrypt + Vercel (no Docker, no paid domain).

Also see `worker/README-deploy.md` for the general per-runtime guide
(Docker / systemd / Railway / Render / Fly).