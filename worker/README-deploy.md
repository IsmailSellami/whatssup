# WhatsApp Worker — Deployment Guide

The Worker is a persistent Node.js service. It MUST run on a long-running
**cloud/VPS runtime** with a persistent session volume. It must NOT be deployed
as a Vercel Serverless Function (Baileys keeps a permanent WebSocket + session).

## Requirements per runtime

| Runtime | Persistent Node process | Persistent session volume | Auto-restart |
|---|---|---|---|
| Deplexo Free (128 MB, no card) | yes | not needed with `SESSION_STORAGE=postgres` | no — manual Restart in the dashboard |
| VPS + Docker (recommended) | yes | named volume `/data` | `restart: unless-stopped` |
| VPS + systemd | yes | directory on disk (`WHATSAPP_SESSION_PATH`) | `Restart=always` |
| Railway | yes | volume service mounted at `/data` | automatic |
| Render (Web Service, paid) | yes | persistent disk mounted at `/data` | automatic |
| Fly.io | yes | Fly Volume | automatic |

Free/serverless tiers that sleep are **not** compatible: a sleeping worker would
disconnect WhatsApp.

> **Deplexo Free** (and any host with a *read-only* or ephemeral filesystem):
> set `SESSION_STORAGE=postgres`. The Baileys session is then stored in the
> existing Supabase/Postgres `whatssup_session` table (via `DATABASE_URL`)
> instead of the local `data/session` folder, so it survives restarts and
> redeploys without a QR re-scan. The table is created automatically on first
> run, or apply `../supabase/migration_session_auth.sql` manually. Migrate an
> existing session once with `node scripts/migrate-session-to-postgres.mjs`.
> Keep `HOST=0.0.0.0` and bind to the platform `$PORT` (both are the defaults in
> the Dockerfile). `/api/health` is public for uptime monitors. Free tier is
> capped at 128 MB RAM — see `DEPLOY.md` Path A.

> **128 MB hosts in general:** the Worker ships with the heap caps that fit it
> (`--max-old-space-size=80 --max-semi-space-size=2`), runs three runtime
> dependencies only (Baileys, `pg`, `dotenv`), serves its five control routes
> with `node:http` and holds `DB_POOL_MAX=2` + one LISTEN session. Measured peak
> with a live socket: 74 MB unlinked. A linked session adds ~15–40 MB. If you
> host somewhere bigger, raise `DB_POOL_MAX` and `NODE_OPTIONS`.

> **Render Free** (and any host with an *ephemeral* filesystem): set
> `SESSION_STORAGE=postgres`. The Baileys session is then stored in the existing
> Supabase/Postgres `whatssup_session` table (via `DATABASE_URL`) instead of the
> local `data/session` folder, so it survives restarts and spin-downs without a
> QR re-scan. The table is created automatically on first run, or apply
> `../supabase/migration_session_auth.sql` manually. Keep `HOST=0.0.0.0` and bind
> to Render's `$PORT` (both are the defaults). `/api/health` is public for uptime
> monitors.

## 1. Environment

Copy `.env.example` → `.env` and set:

```
DATABASE_URL=                    # same as the app (sslmode handled automatically)
SESSION_STORAGE=                 # postgres on Deplexo / Render free, file elsewhere
WHATSAPP_SESSION_PATH=./data/session
WORKER_API_SECRET=               # long random secret (min 32 chars)
PORT=8747                        # container hosts inject their own PORT
HOST=0.0.0.0                     # 127.0.0.1 only when a reverse proxy fronts it
DB_POOL_MAX=2                    # 2 on 128 MB hosts (the listener adds 1 session), 5 elsewhere
WA_BATCH_SIZE=5
MAX_RETRY_COUNT=3
QUEUE_SWEEP_MS=60000             # safety net behind the NOTIFY listener
NODE_OPTIONS=                    # set by the Dockerfile on 128 MB hosts
```

`SUPABASE_URL` / `SUPABASE_SERVICE_ROLE_KEY` are **no longer used by the
Worker**: it talks to Postgres only. `INACTIVITY_DAYS` moved to Vercel with the
inactivity cron (`../web/api/cron-inactivity.js`).

Instant notification delivery uses PostgreSQL `LISTEN/NOTIFY`, so apply
`../supabase/migration_notify_trigger.sql` once (Supabase → SQL Editor). Without
it the Worker still delivers everything through `QUEUE_SWEEP_MS`, just up to a
minute later. Logs show `[listener] listening on whatssup_notifications`.
`../supabase/migration_realtime.sql` is no longer required by the Worker.

## 2. Migrating the existing WhatsApp session (no QR re-scan)

The desktop app stored its session in `%APPDATA%\serveur\wa-session` (Windows).
Copy that folder to the Worker's session path **before first start**:

```bash
# from a Windows machine into the VPS session dir
scp -r %APPDATA%\serveur\wa-session user@vps:/opt/whatssup/worker/data/session
# or with docker:
docker cp wa-session whatssup-worker:/app/data/session
```

On first start the Worker restores that session and should connect without a QR.
If the session was invalidated on the phone, it requests a fresh QR instead.

## 3. Deploy

### Docker (VPS)
```bash
cd worker
cp .env.example .env        # edit
docker compose up -d --build
docker compose logs -f
```

### systemd (VPS)
```bash
# place repo at /opt/whatssup
cd /opt/whatssup/worker && npm install --omit=dev
cp .env.example .env && nano .env
cp deploy/systemd/worker.service.example /etc/systemd/system/whatssup-worker.service
systemctl daemon-reload && systemctl enable --now whatssup-worker
journalctl -u whatssup-worker -f
```

### Railway / Render / Fly
- Run `node src/index.js`, mount a volume at the configured `WHATSAPP_SESSION_PATH`
  directory, set env vars, enable auto-restart.

### HTTPS / reverse proxy (VPS)
To expose the control API securely to the Mini Web App:

```nginx
# nginx example
server {
  listen 443 ssl;
  server_name worker.example.com;
  # ssl_certificate ...;
  location / {
    proxy_pass http://127.0.0.1:8747;
    proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
  }
}
```

Or use Caddy: `worker.example.com { reverse_proxy 127.0.0.1:8747 }`.

## 4. First run (no existing session)

1. Start the Worker → state becomes `connecting`, a QR is generated.
2. Open the Mini Web App (Vercel) or call `GET https://<worker>/api/qr` with the
   Bearer secret to fetch the QR.
3. Scan with WhatsApp → Paramètres → Appareils connectés → Connecter un appareil.
4. State becomes `connected`; sessions persist in the volume.

## 5. Verifying

```bash
curl -s http://localhost:8747/api/health
curl -s -H "Authorization: Bearer $WORKER_API_SECRET" http://localhost:8747/api/status
curl -s -H "Authorization: Bearer $WORKER_API_SECRET" http://localhost:8747/api/qr
```

## 6. Updating

Update independently of Electron and the Mini Web App — just redeploy this
service (new Docker image or `git pull && systemctl restart whatssup-worker`).

## 7. Connection behavior

- **Conflict (code 440)**: if another client (e.g. the desktop POS before the
  Baileys cleanup) currently owns the session, the Worker enters a stable
  `conflict` state and **stops** auto-reconnecting instead of fighting in a loop.
  Close the other app, then `POST /api/reconnect`.
- **Manual disconnect** (`POST /api/disconnect`): the Worker stays off and
  **archives** its local session (`data/session.bak-<ts>`). The next explicit
  `POST /api/reconnect` therefore always presents a fresh QR to scan. To restore
  the old session instead, stop the Worker and move the `.bak-<ts>` folder back
  to `data/session`.
- **Unexpected drops**: after up to 5 consecutive automatic retries the Worker
  stops and requires a manual reconnect.
- **Attribution**: every delivery is logged as `[queue] sent id=<id> ... mid=<mid>`
  and every failure as `[queue] fail id=<id> ...`, so sends are always traceable
  to the Worker rather than any other client.