# Deploying the WhatsApp Worker — 100% Free

Two supported free paths:

| Path | Provider | Card needed | Cost | Sleeps | Notes |
|---|---|---|---|---|---|
| **A (recommended)** | **Deplexo Free** | **no** | $0 | no | managed container, `https://<app>.deplexo.com`, 128 MB RAM cap |
| B | Oracle Cloud **Free Tier** VM | yes (temporary ~$1 hold, refunded) | $0 | no | full VM + PM2 + DuckDNS + Caddy, more moving parts |

With **Path A** the Worker lives in its own container, keeps its Baileys session
in Postgres (`SESSION_STORAGE=postgres`), and the Mini Web App reaches it over
Deplexo's automatic HTTPS subdomain. **Path B** below is the classic
self-managed VPS and remains the fallback if Deplexo's 128 MB is not enough.

| Component (both paths) | Provider | Cost |
|---|---|---|
| Mini Web App | **Vercel** free (static + serverless proxy) | $0 |

No database redesign, no Electron changes — the Worker talks to the same
Supabase project it uses locally, and the existing `data/session` is migrated
into Postgres (no QR re-scan required).

> The Worker is a persistent Node service — it MUST run on an always-on runtime.
> Do NOT run it as a Vercel Serverless Function (Baileys keeps a permanent
> WebSocket + session).

---

## 0. What you already have locally

```
whatssup/
├─ worker/                THIS SERVICE — deploy to Deplexo (Path A) or a VPS (Path B)
│  ├─ src/                ES modules app (index.js, whatsapp.js, queue.js, ...)
│  ├─ data/session/       live Baileys session (creds.json + ...) — MIGRATE ONCE
│  ├─ Dockerfile          container build (npm ci, no git needed, /data volume)
│  ├─ deplexo.yaml        Deplexo build settings (Path A)
│  ├─ scripts/            one-off session → Postgres migration
│  ├─ ecosystem.config.cjs  PM2 unit (Path B, HOST=127.0.0.1, PORT=8747)
│  ├─ .env.example        template (copy to .env)
│  └─ deploy/             duckdns + caddy + systemd helpers (Path B)
└─ web/                   Mini Web App — deploy to Vercel
```

The worker reads its environment from `.env` via `dotenv/config`
(`src/config.js`). The `HOST`/`PORT`/`DB_POOL_MAX` knobs exist so the same code
fits a container platform or a loopback-bound VPS.

---

# Path A — Deplexo (free, no credit card, always-on)

Free tier: **$0, no credit card, no sleep**, 1 project, **128 MB RAM**,
250 MB disk, 10 Mbit/s, 100 GB/month, automatic `*.deplexo.com` HTTPS domain.
Root filesystem is read-only; the persistent volume is mounted at `/data`.

> **RAM is the one real constraint.** Measured on this repo (Node 22, live
> WhatsApp socket): Node alone 28 MB, `import('@whiskeysockets/baileys')` alone
> 77 MB (WAProto + libsignal — that *is* the budget), the full old stack
> (Express + Supabase JS + pg) 87 MB peak, the current minimal stack
> (Baileys + pg + node:http) **74 MB peak**. A linked session with chat
> metadata adds roughly 15–40 MB, so expect ~90–115 MB against the 128 MB cap.
> Mitigations are already applied (see step 3); if it still OOMs, the $5
> Starter plan (512 MB) or Path B fixes it. Nothing else here is optional.

## A1. Connect the repository

Push `whatssup` to GitHub/GitLab/Bitbucket/Codeberg (already a Git repo), then in
Deplexo: **New app → connect the repo**. This is a monorepo, so set

- **Root directory = `worker`**
- Build method = **Dockerfile** (picks up `worker/deplexo.yaml`)
- Port = **3000**

## A2. Environment variables

Deplexo passes these to the container at runtime (`PORT` must be explicit —
the platform otherwise assumes 3000):

```
DATABASE_URL=…                   # same as the app (sslmode stripped automatically)
SESSION_STORAGE=postgres         # read-only container FS: the session must live in Postgres
WHATSAPP_SESSION_PATH=/data/session
HOST=0.0.0.0
PORT=3000
NODE_OPTIONS=--max-old-space-size=80 --max-semi-space-size=2
DB_POOL_MAX=2
WORKER_API_SECRET=<long random secret — keep identical in Vercel>
WA_BATCH_SIZE=5
MAX_RETRY_COUNT=3
QUEUE_SWEEP_MS=60000
```

The Worker no longer needs `SUPABASE_URL` / `SUPABASE_SERVICE_ROLE_KEY`
(it talks to Postgres only) and no longer owns `INACTIVITY_*` (the re-engagement
campaign is a Vercel Cron now — step A6).

Generate a strong secret locally:
`node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"`

## A3. Apply the NOTIFY trigger once (in Supabase)

Instant delivery now comes from PostgreSQL `LISTEN/NOTIFY` instead of the
Supabase Realtime WebSocket. Run this **once** in the Supabase SQL editor
(Supabase → SQL Editor → paste → Run):

```bash
-- file: supabase/migration_notify_trigger.sql
```

It creates an `AFTER INSERT` trigger on `notifications` that calls
`pg_notify('whatssup_notifications', <row id>)`. Until it is applied the Worker
still delivers everything through its 60 s safety sweep — just up to a minute
late. Logs confirm the listener with:

```
[listener] listening on whatssup_notifications
[listener] whatssup_notifications -> notification id=123
```

## A4. Why those memory settings

- `--max-old-space-size=80 --max-semi-space-size=2` (set by the Dockerfile) — V8
  collects before the 128 MB cgroup limit kills the container, and the small
  semi-space removes the young-generation slack. Measured peak: 87.1 MB → 79.7 MB
  on the old stack, 74.2 MB on the current one. Lower it to `64` if it still
  dies.
- **No Express** — `src/api.js` is plain `node:http` for the five control
  routes (−5 MB measured).
- **No Supabase Realtime client** — `src/listener.js` uses one dedicated `pg`
  connection for `LISTEN/NOTIFY` on the `DATABASE_URL` the Worker already has
  (−7 MB of dependencies/image; verified working through the Supabase pooler).
- **No inactivity scan in the Worker** — it is a Vercel Cron (A6).
- `DB_POOL_MAX=2` — two pool clients plus one dedicated LISTEN client = 3
  sessions (was 5).
- `--omit=optional` in the Dockerfile drops `sharp`/`@img` (~20 MB of disk and
  RSS) which the Worker never touches.
- `syncFullHistory:false` + `markOnlineOnConnect:false` were already set in
  `src/whatsapp.js` and are what keeps a linked session small.

## A5. Migrate the live WhatsApp session once (no QR re-scan)

`SESSION_STORAGE=postgres` starts from an empty table, so migrate the existing
session **before** the first deploy — and with the local Worker stopped (only
one client may own the session, otherwise WhatsApp answers 440):

```bash
# 1. stop the local Worker (Ctrl+C, or taskkill /F /PID <pid>)
cd worker
node scripts/migrate-session-to-postgres.mjs
# → "[migrate] done — N key(s) written, N row(s) in whatssup_session"
```

It reads `worker/.env`, upserts every `*.json` file from `data/session` with
Baileys' `BufferJSON` encoding (identical to `src/postgres-auth.js`), and is safe
to re-run. The table is also created by
`../supabase/migration_session_auth.sql` (idempotent) if you prefer SQL.

Skip this and the Worker simply asks for a fresh QR from the Mini Web App.

## A6. Deploy and verify

```bash
curl -s https://<app>.deplexo.com/api/health
# {"ok":true,"ts":"..."}

curl -s -H "Authorization: Bearer $WORKER_API_SECRET" \
  https://<app>.deplexo.com/api/status | jq .state
# "connected" and .phone = the linked number
```

Runtime logs stream in the dashboard; you want to see `[listener] listening on
whatssup_notifications`, `[whatsapp] connected as <phone>` and
`[queue] sent id=…`.

## A7. Mini Web App → Vercel (free)

```bash
cd web
vercel link
vercel --prod
```

Vercel → Project → Settings → Environment Variables (server-side only, never
exposed to the browser):

```
WORKER_URL=https://<app>.deplexo.com
WORKER_API_SECRET=<the very same secret as the Worker>
SUPABASE_URL=…                   # for the inactivity cron
SUPABASE_SERVICE_ROLE_KEY=…      # service-role key (bypasses RLS)
INACTIVITY_DAYS=7
CRON_SECRET=…                    # optional: guards manual runs
```

The four `web/api/*.js` proxy functions are unchanged: a Bearer proxy to the
Worker, so the browser never sees the secret. `web/api/cron-inactivity.js` is
the fifth function and it talks to Supabase directly — it only INSERTs
re-engagement rows into `notifications`, and the Worker sends them.

`web/vercel.json` schedules it at `0 4 * * *` (daily, 04:00 UTC). The Vercel free
tier only triggers crons once a day, which is equivalent here: the inactivity
decision is date-based and `uq_push_notifications_target (qr_code_id, category,
ref_id)` makes repeated runs no-ops.

**Test it before the first scheduled run** — set `DRY_RUN=1` in Vercel, open
`https://<your-web-domain>/api/cron-inactivity`, check the reported
`scanned`/`eligible`/candidates, then remove `DRY_RUN`.

## A8. Update the Worker

Push to `main` (auto-deploy from the webhook) or **Restart**/**Redeploy** from the
dashboard. Redeploy replaces the container: the process receives SIGTERM,
`src/index.js` closes Baileys, the LISTEN client, the HTTP server and the
Postgres pool, and the session is restored from Postgres on the next start. No
Electron rebuild, no Vercel redeploy.

## A9. Troubleshooting (Deplexo)

| Symptom | Action |
|---|---|
| `FATAL ERROR: Reached heap limit` | 128 MB is not enough: set `NODE_OPTIONS=--max-old-space-size=64`, `DB_POOL_MAX=2`, or move to the $5 Starter / Path B. Restart the app. |
| App stopped and does not come back | The platform does not auto-restart a dead container — open the app and **Restart** it, then read the runtime logs. |
| `state: conflict` | The local Worker (or another client) still owns the session → stop it, then `POST /api/reconnect`. |
| `state: connecting` forever | No session in Postgres: run `scripts/migrate-session-to-postgres.mjs` or scan the QR from the Mini Web App. |
| Site does not respond | The server must bind `0.0.0.0` and listen on `PORT`; `Dockerfile` sets `HOST=0.0.0.0` and `deplexo.yaml` sets port 3000. |
| Build fails at `npm ci` | Check the build log; the lockfile's `git+ssh` libsignal pin resolves over HTTPS and needs no `git` binary. |
| No notifications sent | Look for `[queue] sent id=…` / `[queue] fail id=…` in the runtime logs and check `notifications` rows leave `pending` in Supabase. |
| Notifications arrive ~60 s late | The NOTIFY trigger is missing: apply `supabase/migration_notify_trigger.sql`. The 60 s sweep is the safety net, not the main path. |
| `[listener] connect failed` repeatedly | The pooler blocked the LISTEN session; check `DATABASE_URL` and that `SSL`/`sslmode` are still stripped in `src/db.js`. |
| No re-engagement messages | The Vercel cron did not run: check the deploy log of `api/cron-inactivity`, the `notifications` table, and `INACTIVITY_DAYS`/`DRY_RUN` in Vercel. |

---

# Path B — Oracle Cloud Always Free VPS (card required for identity check)

## 1. Oracle Cloud Free VPS setup

1. Create a Free Tier compute instance (Ubuntu 22.04/24.04, **2 OCPU / 4 GB RAM**
   or better, both available free). Save the SSH key.
2. In the VCN security list, open the following **ingress** rules:
   - `22/tcp` (SSH)
   - `80/tcp` (HTTP — Let's Encrypt challenge)
   - `443/tcp` (HTTPS — web app calls the worker here)
   - Keep `8747` **closed** — the API is loopback-only behind Caddy.
3. SSH in and confirm the public IP / elastic IP.

> Oracle's default Ubuntu enables `ufw` on the instance as well as the VCN
> security list — allow the same ports in both:
> `sudo ufw allow 22/tcp && sudo ufw allow 80/tcp && sudo ufw allow 443/tcp && sudo ufw enable`

## 2. Install Node.js 22 + PM2

```bash
curl -fsSL https://deb.nodesource.com/setup_22.x | sudo -E bash -
sudo apt-get install -y nodejs
sudo npm install -g pm2
node -v   # v22.x
```

## 3. Copy the Worker to the VPS

Either `git clone` your repo or copy the folder. Session `data/` is excluded
from git (`.gitignore`), so transfer it separately (step 5).

```bash
# from your Windows machine
scp -r C:\Users\ka3bo\Documents\بسم الله\whatssup\worker user@<VPS-IP>:/opt/whatssup/
# then on the VPS:
cd /opt/whatssup/worker
rm -rf node_modules data        # thin clone — deps and session added next
npm install --omit=dev
cp .env.example .env
```

### Configure `.env` on the VPS

Same values as your local `worker/.env` (same Supabase project, same DB):

```
DATABASE_URL=…                  # same as the app's (sslmode handled automatically)
WHATSAPP_SESSION_PATH=/opt/whatssup/worker/data/session
SESSION_STORAGE=file            # or postgres, see A5
WORKER_API_SECRET=<long random secret, keep identical in Vercel>
PORT=8747
HOST=127.0.0.1                  # loopback — Caddy is the public face
NODE_OPTIONS=--max-old-space-size=96 --max-semi-space-size=4   # 4 GB VM: no need for tight caps
DB_POOL_MAX=3
WA_BATCH_SIZE=5
MAX_RETRY_COUNT=3
QUEUE_SWEEP_MS=60000
```

The inactivity campaign is not here any more: it is the daily Vercel Cron
(`web/api/cron-inactivity.js`, step 8).

Generate a strong secret locally for `WORKER_API_SECRET`:
`node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"`

## 4. DuckDNS (free subdomain)

1. Create an account at https://www.duckdns.org → add a subdomain, e.g.
   `sellamo-worker.duckdns.org` and point it at the Oracle public IP.
2. Store the token + domain on the VPS (never commit them):

```bash
sudo tee /opt/whatssup/duckdns.env > /dev/null <<'EOF'
DUCKDNS_DOMAIN=sellamo-worker
DUCKDNS_TOKEN=xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx
EOF
sudo chmod 600 /opt/whatssup/duckdns.env
```

3. Test the updater, then install the cron job (every 5 min):

```bash
chmod +x /opt/whatssup/worker/deploy/duckdns/duckdns-update.sh
sudo /opt/whatssup/worker/deploy/duckdns/duckdns-update.sh   # → OK
crontab -e
# add:
*/5 * * * * sudo /opt/whatssup/worker/deploy/duckdns/duckdns-update.sh >> /var/log/duckdns.log 2>&1
```

Even though Oracle public/elastic IPs are sticky, this keeps the record correct
if the IP ever changes.

## 5. Migrate the live WhatsApp session (no QR)

**Order matters — stop the local Worker first.**

1. On this Windows machine, stop your local Worker (Ctrl+C or
   `taskkill /F /PID <pid>`). It currently owns the WhatsApp session.
2. Copy the live session folder (it contains `creds.json`):

```bash
scp -r "C:\Users\ka3bo\Documents\بسم الله\whatssup\worker\data\session" user@<VPS-IP>:/opt/whatssup/worker/data/session
```

3. Make sure `WHATSAPP_SESSION_PATH` equals `/opt/whatssup/worker/data/session`.
4. Start the worker (step 6). It should connect on the *same* linked device
   without a fresh QR. Check the phone: WhatsApp → Paramètres → Appareils connectés.
5. If the session was invalidated, get a fresh QR through the Mini Web App on
   Vercel (state will be `connecting` and `/api/qr` will contain a new QR).

## 6. Start under PM2

```bash
cd /opt/whatssup/worker
pm2 start ecosystem.config.cjs
pm2 save
pm2 startup    # print the command PM2 gives you, then run it (systemd unit for PM2)
pm2 logs whatssup-worker --lines 50
```

Verify:

```bash
curl -s http://127.0.0.1:8747/api/health
curl -s -H "Authorization: Bearer $WORKER_API_SECRET" http://127.0.0.1:8747/api/status
# expect: state "connected", phone <the linked number>
```

Worker reads `.env` through `dotenv/config` — no extra PM2 env needed.

## 7. Caddy (HTTPS, Let's Encrypt, free)

1. Install Caddy on the VPS (see the header comment in
   `deploy/caddy/Caddyfile`).
2. Replace `worker.example.duckdns.org` in `deploy/caddy/Caddyfile` with your
   DuckDNS subdomain, then:

```bash
sudo cp /opt/whatssup/worker/deploy/caddy/Caddyfile /etc/caddy/Caddyfile
sudo systemctl restart caddy
sudo journalctl -u caddy -f      # watch the ACME/cert flow
curl -s https://sellamo-worker.duckdns.org/api/health   # → {"ok":true,...}
```

Caddy automatically obtains and renews the Let's Encrypt certificate on ports
80/443. The Worker stays bound to `127.0.0.1:8747`, hidden from the internet.

## 8. Mini Web App → Vercel (free)

```bash
cd web
vercel link        # first time only
vercel --prod
```

In Vercel → Project → Settings → Environment Variables set (server-side only,
never exposed to the browser):

```
WORKER_URL=https://sellamo-worker.duckdns.org
WORKER_API_SECRET=<the very same secret as worker/.env>
SUPABASE_URL=…                   # inactivity cron
SUPABASE_SERVICE_ROLE_KEY=…      # service-role key
INACTIVITY_DAYS=7
```

The four `web/api/*.js` proxy functions act as a Bearer proxy to the Worker — the
browser never sees the secret. The fifth, `cron-inactivity.js`, writes the daily
re-engagement rows into `notifications`. See `web/README.md`.

## 9. Update a worker in 30 seconds

```bash
cd /opt/whatssup/worker && git pull    # or scp the new src/
sudo npm install --omit=dev            # if dependencies changed
pm2 restart whatssup-worker --update-env
```

No Electron rebuild, no Vercel redeploy needed.

## 10. Rollback / troubleshooting

| Symptom | Action |
|---|---|
| `state: conflict` | Another client (or the old local worker still running) owns the session → stop it, then `POST /api/reconnect`. |
| `state: connecting` forever | New QR is available at `/api/qr` — scan it from the web app. |
| No notifications sent | `pm2 logs whatssup-worker` — look for `[queue] sent id=…` / `[queue] fail id=…`; check Postgres/supabase `notifications` rows stay `pending`. |
| Cert not issued | Ports 80/443 must be open in **both** the VCN security list and instance `ufw`; A record must resolve to the public IP (`dig +short sellamo-worker.duckdns.org`). |
| Session lost after reboot | PM2 `save`/`startup` must be configured; session must live under a persistent path (`/opt/whatssup/worker/data/session`). |

Connection behavior (conflict 440, session archiving on disconnect, bounded
auto-retries, `[queue] sent` attribution) is described in `README-deploy.md` §7.