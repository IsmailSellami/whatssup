# Deploying the WhatsApp Worker — 100% Free (Oracle Cloud + DuckDNS + Let's Encrypt + PM2)

This is the recommended free production path used by Sellamo:

| Component | Provider | Cost |
|---|---|---|
| Worker (Baileys + queue) | Oracle Cloud **Free Tier** VPS (Ubuntu) | $0 |
| Process manager | **PM2** | $0 |
| DNS + HTTPS | **DuckDNS** subdomain + **Let's Encrypt** via **Caddy** | $0 |
| Mini Web App | **Vercel** free (static + serverless proxy) | $0 |

No Docker, no paid domain, no database changes — the Worker talks to the same
Supabase project it uses locally, and the existing `data/session` is migrated as-is
(no QR re-scan required).

> The Worker is a persistent Node service — it MUST run on an always-on VPS.
> Do NOT run it as a Vercel Serverless Function (Baileys keeps a permanent
> WebSocket + session).

---

## 0. What you already have locally

```
whatssup/
├─ worker/                THIS SERVICE — deploy to the VPS
│  ├─ src/                ES modules app (index.js, whatsapp.js, queue.js, ...)
│  ├─ data/session/       live Baileys session (creds.json + ...) — MIGRATE AS-IS
│  ├─ ecosystem.config.cjs  PM2 unit (HOST=127.0.0.1, PORT=8747)
│  ├─ .env.example        template (copy to .env on the VPS)
│  └─ deploy/
│     ├─ duckdns/duckdns-update.sh
│     └─ caddy/Caddyfile
└─ web/                   Mini Web App — deploy to Vercel
```

The worker reads its environment from `.env` via `dotenv/config`
(`src/config.js`). The `HOST`/`PORT` knobs were added so the control API can bind
to loopback behind Caddy.

---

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
SUPABASE_URL=…
SUPABASE_SERVICE_ROLE_KEY=…
DATABASE_URL=…                  # same as the app's (sslmode handled automatically)
WHATSAPP_SESSION_PATH=/opt/whatssup/worker/data/session
WORKER_API_SECRET=<long random secret, keep identical in Vercel>
PORT=8747
HOST=127.0.0.1                  # loopback — Caddy is the public face
WA_BATCH_SIZE=5
MAX_RETRY_COUNT=3
INACTIVITY_DAYS=7
INACTIVITY_CHECK_MS=21600000   # 6h
QUEUE_SWEEP_MS=60000
```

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

In Vercel → Project → Settings → Environment Variables set **both** (server-side
only, never exposed to the browser):

```
WORKER_URL=https://sellamo-worker.duckdns.org
WORKER_API_SECRET=<the very same secret as worker/.env>
```

The `web/api/*.js` functions act as a Bearer proxy to the Worker — the browser
never sees the secret. See `web/README.md`.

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