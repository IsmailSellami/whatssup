# Mini Web App — WhatsApp Management (design doc)

## 1. Purpose
A small, focused management interface for the online WhatsApp Worker. It displays connection state (QR / connected / connecting / disconnected), connection info, last error, and provides Reconnect / Disconnect controls. It contains **no** POS, loyalty, orders, tables, or payment logic.

## 2. Role in the architecture
```
Browser (Mini Web App)
   ↓ HTTPS
Vercel serverless proxy (holds WORKER_API_SECRET)
   ↓ HTTPS + Bearer
WhatsApp Worker API (/api/status, /api/qr, /api/reconnect, /api/disconnect)
   ↓
Baileys → WhatsApp
```
- The Mini Web App is **only a management interface**. It is NOT responsible for keeping WhatsApp alive — the Worker runs independently.
- The browser NEVER talks to Baileys directly and NEVER holds Supabase service-role keys, WhatsApp session credentials, or Worker secrets.

## 3. Technology (plain static, no framework)
- `index.html` + `style.css` + `app.js` — vanilla HTML/CSS/JS, single page.
- QR rendering: vendored `qrcode-generator` (single ~10 KB JS file, no CDN dependency).
- Vercel static hosting + 5 serverless functions (`vercel.json` maps `/api/*`):
  4 thin proxies to the Worker, plus the inactivity cron (§5.1).

## 4. UI (single page, sections)
### Connection panel
- Status badge: `Connected` (green) / `Connecting` (amber, spinner) / `Auto-reconnecting` (amber) /
  `Disconnected` (gray) / `Conflict` (red) / `Error` (red). The badge reflects the **Worker state only**.
- Connected: shows the linked phone number (`+216...`).
- Connecting: shows the QR code (from `/api/qr`) only when the Worker is actually
  waiting for a scan; if an existing session is being restored instead, a plain
  "restauration en cours…" note is shown — never a misleading "no QR".
- Reconnecting: auto-retry in progress (Worker is recovering from a drop); the
  reconnect timer started server-side, not from this page.
- Disconnected: clear "Déconnecté" + Reconnect button. The QR is hidden and is
  only requested again when the user explicitly clicks Reconnect. Because a
  manual disconnect archives the local session, that explicit Reconnect always
  presents a fresh QR to scan.
- Always visible: last error line + Worker `uptime`.
- Auto-refresh: poll `/api/status` every 2 s while the page is open; poll
  `/api/qr` every 2 s **only while `connecting`**.

### Event history (source-tagged)
- A small "Historique" list shows the last events with an explicit, identifiable
  origin label: `WhatsApp`, `Contrôle` (API), `File` (queue), `Realtime`.
  Unknown or misleading entries are never fabricated by the page.
- The page never auto-reconnects, never generates QR codes, and never invents
  state: everything shown is sourced from the Worker's `/api/status`.

### Controls
- **Reconnect** button (POST `/api/reconnect`) — shown when disconnected/error/conflict.
- **Disconnect** button (POST `/api/disconnect`) — shown when connected, with confirm.
- No other controls unless needed.

## 5. Vercel serverless proxy functions (thin, stateless)
All call the Worker with `Authorization: Bearer <WORKER_API_SECRET>` (read from Vercel env, never bundled to the browser).
| Function | Method | Worker target |
|---|---|---|
| `api/status.js` | GET | `GET {WORKER_URL}/api/status` |
| `api/qr.js` | GET | `GET {WORKER_URL}/api/qr` |
| `api/reconnect.js` | POST | `POST {WORKER_URL}/api/reconnect` |
| `api/disconnect.js` | POST | `POST {WORKER_URL}/api/disconnect` |
Env: `WORKER_URL`, `WORKER_API_SECRET` (Vercel Project Settings → Environment Variables).

### 5.1 Inactivity cron (not a Worker proxy)
| Function | Trigger | Target |
|---|---|---|
| `api/cron-inactivity.js` | `GET`, daily `0 4 * * *` (`vercel.json` → `crons`) | Supabase REST: read `notification_last_activity` + opted-in `qr_code`, upsert `notifications` |

It inserts re-engagement rows with `message = null`; the Worker renders the text
with its own `fallbackMessage()` at send time, so templates live in exactly one
place. `onConflict: 'qr_code_id,category,ref_id'` + `ignoreDuplicates: true` makes
it idempotent. Nothing is imported from `worker/src` (Baileys must never enter the
Vercel bundle). Env: `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`,
`INACTIVITY_DAYS`, optional `CRON_SECRET`, and `DRY_RUN=1` for a no-write run.
This job lives here so the 128 MB Worker container does not run periodic scans.

## 6. Worker API contract expected
| Endpoint | Returns |
|---|---|
| `GET /api/health` | `{ok:true}` |
| `GET /api/status` | `{state, connected, connecting, phone, lastError, reconnectInMs, uptimeSeconds, qrAvailable, lastEvent, events}` — `state` ∈ `starting\|connecting\|reconnecting\|connected\|disconnected\|conflict\|error` |
| `GET /api/qr` | `{qr}` (string) or `{qr:null}` |
| `POST /api/reconnect` | `{ok:true}` — explicit user request; the only way to reconnect after a manual disconnect |
| `POST /api/disconnect` | `{ok:true}` — hard stop; auto-reconnect is disabled until `/api/reconnect`; the local session is archived so the next reconnect shows a fresh QR |
All require Bearer `WORKER_API_SECRET`. No Supabase keys exposed.

### State semantics (truthful, Worker-owned)
- `connecting`     — a new connection is being started.
- `reconnecting`   — the Worker scheduled an automatic retry after an unexpected drop
  (bounded: after 5 consecutive drops it stops and requires a manual reconnect).
- `connected`      — session is live; no QR is expected.
- `disconnected`   — manual disconnect (or shutdown, or auto-retries exhausted): **no** auto-reconnect until `/api/reconnect`.
- `conflict`       — code 440: another client (the desktop app) currently owns the session;
  auto-reconnect is **stopped** instead of fighting in a loop; reconnect only via `/api/reconnect`.
- `error`          — Baileys failed to start; retry only via `/api/reconnect`.
- `qr` is only non-null while the Worker is actually waiting for a scan.
- Each successful or failed send is logged by the Worker as `[queue] sent id=… mid=…` / `[queue] fail id=…`,
  so delivery can always be attributed to the Worker.

## 7. Folder structure (to be created in `whatssup/`)
```
web/
├─ index.html          # single page: connection + controls
├─ style.css           # compact styles
├─ app.js              # poll status, render badge/QR, wire buttons
├─ qrcode.min.js       # vendored qrcode-generator
├─ api/
│  ├─ status.js
│  ├─ qr.js
│  ├─ reconnect.js
│  ├─ disconnect.js
│  └─ cron-inactivity.js
├─ vercel.json
└─ .env.example        # WORKER_URL, WORKER_API_SECRET (+ Supabase keys for the cron)
```

## 8. Deployment (documented, executed later)
- `vercel` (or `vercel --prod`) from `web/`; set env vars. Works alongside — but fully independent of — the Worker deploy.

## 9. Out of scope
- No login/auth beyond the Vercel function → Worker Bearer handshake (add later if needed).
- No notification history UI, no WhatsApp session management in the browser.
- No messaging features.