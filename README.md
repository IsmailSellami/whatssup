# whatssup — Independent WhatsApp service for Sellamo

WhatsApp/Baileys, fully separated from the Sellamo POS Electron application.

## Architecture

```
Electron (Sellamo POS desktop)          Vercel (Mini Web App — management UI only)
   │  INSERT notification (pending)         │  HTTPS + Bearer WORKER_API_SECRET
   ▼                                       ▼
 Supabase (notifications = bridge queue) → WhatsApp Worker (online, long-running)
   │  AFTER INSERT trigger                    │
   │  → pg_notify('whatssup_notifications')  │
   └────────────────────────────────────────▶│  LISTEN → queue → send
                                                │  Baileys (session, QR, reconnect, send)
                                                ▼
                                            WhatsApp

 Vercel Cron (daily 04:00 UTC) ── INSERT re-engagement rows (message = NULL)
   → same queue; the Worker renders the final text with fallbackMessage()
```

- **Electron** only creates `pending` notification rows. It never talks to WhatsApp.
- **Supabase/PostgreSQL** is the bridge and the source of truth: a trigger on
  `notifications` fires `pg_notify`, the Worker LISTENs on it (60 s sweep as a
  safety net).
- **WhatsApp Worker** (this repo, `worker/`) is the ONLY component that talks to WhatsApp.
  It runs as a persistent online service — independent of Electron, the Mini Web App and the user's browser/PC.
- **Mini Web App** (`web/`) is a Vercel-hosted management interface (QR, status, reconnect, disconnect).
- **Vercel Cron** runs the daily inactivity campaign so the 128 MB Worker container
  only ever handles the socket and the queue.

## Worker footprint (Deplexo Free, 128 MB)

Three runtime dependencies (Baileys, `pg`, `dotenv`), `node:http` instead of
Express, PostgreSQL LISTEN/NOTIFY instead of the Supabase realtime client, and
`DB_POOL_MAX=2` + one LISTEN session. Measured peak RSS with a live socket
(Node 22): 87.1 MB before, **74.2 MB after**. Baileys alone is ~48 MB of that
(WAProto + libsignal) — it is the floor.

## Repositories / projects

```
whatssup/
├─ worker/   independent long-running Node service (Baileys + control API) — deployable alone
├─ web/      Mini Web App for Vercel (static UI + serverless proxy + inactivity cron) — deployable alone
└─ supabase/ idempotent SQL migrations for the shared database
```

`worker` and `web` are independently deployed and updated — no Electron rebuild is ever needed.

The Worker is designed to run on an always-on runtime (managed container or VPS).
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

Worker (`worker/.env`) — `DATABASE_URL`, `SESSION_STORAGE`, `WORKER_API_SECRET`, …
see `worker/.env.example`. Apply `supabase/migration_notify_trigger.sql` once in
Supabase for instant delivery (without it the 60 s sweep still delivers).

Web (`web/.env`) — Vercel env only: `WORKER_URL`, `WORKER_API_SECRET` for the four
proxies, plus `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`, `INACTIVITY_DAYS` for the
inactivity cron (see `web/.env.example`).

Production (100% free, no credit card): `worker/DEPLOY.md` — **Deplexo Free**
(managed container, always-on, session in Postgres, `*.deplexo.com` HTTPS) or,
if the 128 MB free tier is too tight, Oracle Cloud Free VPS + PM2 + DuckDNS +
Caddy/Let's Encrypt + Vercel (no Docker, no paid domain).

Also see `worker/README-deploy.md` for the general per-runtime guide
(Deplexo / Docker / systemd / Railway / Render / Fly).