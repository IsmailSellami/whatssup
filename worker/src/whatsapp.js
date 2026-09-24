import fs from 'node:fs';
import config from './config.js';
import { set, getSnapshot, pushEvent } from './status.js';
import { sweep } from './queue.js';
import { usePostgresAuthState, clearPostgresAuthState } from './postgres-auth.js';

let waSocket = null;
let stopRequested = false;
let manualDisconnect = false;
let relinking = false;
let reconnectTimer = null;
let consecutiveAutoRetries = 0;

const RECONNECT_DELAY_MIN = 2000;
const RECONNECT_DELAY_RANDOM = 3000;
const MAX_AUTO_RETRIES = 5;

const baileysLogger = {
  level: 'info',
  child: () => baileysLogger,
  debug: () => {},
  trace: () => {},
  info: (...a) => console.log('[baileys]', ...a),
  warn: (...a) => console.warn('[baileys]', ...a),
  error: (...a) => console.error('[baileys]', ...a),
  fatal: (...a) => console.error('[baileys/fatal]', ...a),
  silent: () => {},
};

function clearReconnectTimer() {
  if (reconnectTimer) {
    clearTimeout(reconnectTimer);
    reconnectTimer = null;
  }
}

function backupSessionDir() {
  if (!fs.existsSync(config.sessionPath)) return null;
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const backup = config.sessionPath + '.bak-' + stamp;
  try {
    fs.renameSync(config.sessionPath, backup);
    console.log(`[whatssup] session archived to ${backup} — a fresh QR scan will be required`);
    return backup;
  } catch (err) {
    console.error('[whatssup] could not archive session:', err.message || err);
    return null;
  }
}

export function normalizePhone(phone) {
  if (!phone || typeof phone !== 'string') return null;
  let cleaned = phone.replace(/[\s\-().]/g, '');
  if (cleaned.startsWith('+')) cleaned = cleaned.slice(1);
  if (cleaned.length === 8) cleaned = '216' + cleaned;
  if (cleaned.length !== 11 || !cleaned.startsWith('216')) return null;
  if (!/^\d{11}$/.test(cleaned)) return null;
  return cleaned;
}

async function loadBaileys() {
  const mod = await import('@whiskeysockets/baileys');
  return {
    makeWASocket: mod.default,
    useMultiFileAuthState: mod.useMultiFileAuthState,
    fetchLatestBaileysVersion: mod.fetchLatestBaileysVersion,
    DisconnectReason: mod.DisconnectReason,
  };
}

export function isConnected() {
  return getSnapshot().connected && !!waSocket;
}

export async function start() {
  if (stopRequested || manualDisconnect || waSocket) return;
  clearReconnectTimer();

  set({ state: 'connecting', connecting: true, qr: null, qrAt: null });

  try {
    const { makeWASocket, useMultiFileAuthState, fetchLatestBaileysVersion } =
      await loadBaileys();

    let state;
    let saveCreds;
    if (config.sessionStorage === 'postgres') {
      const auth = await usePostgresAuthState();
      state = auth.state;
      saveCreds = auth.saveCreds;
      console.log('[whatssup] using Postgres-backed session storage');
    } else {
      fs.mkdirSync(config.sessionPath, { recursive: true });
      const auth = await useMultiFileAuthState(config.sessionPath);
      state = auth.state;
      saveCreds = auth.saveCreds;
    }

    let version;
    try {
      version = (await fetchLatestBaileysVersion()).version;
    } catch {
      version = undefined;
    }

    const sock = makeWASocket({
      version,
      auth: state,
      logger: baileysLogger,
      printQRInTerminal: false,
      syncFullHistory: false,
      markOnlineOnConnect: false,
      browser: ['Sellamo WhatsApp', 'Chrome', '20.0'],
    });
    waSocket = sock;

    sock.ev.on('creds.update', saveCreds);

    sock.ev.on('connection.update', async (update) => {
      const { connection, lastDisconnect, qr } = update;

      // Ignore stale events coming from a previously replaced socket.
      if (waSocket !== sock) return;

      if (qr) {
        set({ qr, qrAt: new Date().toISOString() });
        pushEvent('whatsapp', 'QR généré — scannez-le pour lier l’appareil.');
      }

      if (connection === 'open') {
        relinking = false;
        const userId = sock.user && sock.user.id ? String(sock.user.id) : null;
        const phone = userId ? userId.split('@')[0].split(':')[0] : null;
        consecutiveAutoRetries = 0;
        set({
          state: 'connected',
          connected: true,
          connecting: false,
          reconnectInMs: null,
          phone,
          qr: null,
          qrAt: null,
          lastError: null,
          disconnectedAt: null,
        });
        console.log(`[whatsapp] connected as ${phone || 'unknown'}`);
        pushEvent('whatsapp', `Connecté (${phone || 'numéro inconnu'}).`);

        sweep().catch((err) => console.error('[whatsapp] sweep on connect failed:', err.message));
      }

      if (connection === 'close') {
        const wasConnected = getSnapshot().connected;
        waSocket = null;
        clearReconnectTimer();
        set({ connected: false, connecting: false, reconnectInMs: null, qr: null, qrAt: null });

        if (stopRequested || manualDisconnect) {
          set({ state: 'disconnected' });
          console.log('[whatsapp] stopped (no auto-reconnect: manual disconnect/shutdown)');
          pushEvent('whatsapp', 'Déconnecté. Aucune reconnexion automatique.');
          return;
        }

        // After a manual disconnect we keep a fresh linking QR available:
        // if the QR session closes before being scanned, silently restart it
        // (no auto-retry counting, no error state) so a new QR is always shown.
        if (relinking) {
          consecutiveAutoRetries = 0;
          set({
            state: 'connecting',
            connecting: true,
            lastError: null,
            disconnectedAt: new Date().toISOString(),
          });
          console.log('[whatsapp] QR linking session closed — generating a fresh QR');
          pushEvent('whatsapp', 'Session de liaison fermée — génération d’un nouveau QR.');
          reconnectTimer = setTimeout(() => {
            reconnectTimer = null;
            start().catch((err) => console.error('[whatsapp] relink restart failed:', err.message));
          }, RECONNECT_DELAY_MIN);
          return;
        }

        const code = extractDisconnectCode(lastDisconnect);
        const isConflict = code === 440;
        const disconnectedAt = new Date().toISOString();

        if (isConflict) {
          set({
            state: 'conflict',
            lastError:
              'Session WhatsApp utilisée par un autre client (l’app de bureau). Fermez l’autre application puis utilisez Reconnecter ici.',
            disconnectedAt,
          });
          console.log('[whatsapp] conflict (code 440) — auto-reconnect stopped; manual reconnect required');
          pushEvent('whatsapp', 'Conflit de session (code 440) — reconnexion automatique stoppée.');
          return;
        }

        if (consecutiveAutoRetries + 1 > MAX_AUTO_RETRIES) {
          set({
            state: 'disconnected',
            lastError: 'Nombre maximal de reconnexions automatiques atteint. Reconnectez manuellement.',
            disconnectedAt,
          });
          console.log('[whatsapp] max auto-retries reached — manual reconnect required');
          pushEvent('whatsapp', 'Tentatives automatiques épuisées — Reconnecter manuellement.');
          return;
        }
        consecutiveAutoRetries += 1;

        const delay = RECONNECT_DELAY_MIN + Math.round(Math.random() * RECONNECT_DELAY_RANDOM);
        set({
          state: 'reconnecting',
          lastError:
            lastDisconnect?.error?.message ||
            (code ? `WhatsApp a fermé la connexion (code ${code}).` : 'Connexion WhatsApp fermée.'),
          disconnectedAt,
          reconnectInMs: delay,
        });
        console.log(`[whatsapp] disconnected (code=${code}, wasConnected=${wasConnected}) — auto-retry ${consecutiveAutoRetries}/${MAX_AUTO_RETRIES}`);
        pushEvent('whatsapp', `Connexion perdue (code ${code}) — nouvelle tentative automatique (${consecutiveAutoRetries}/${MAX_AUTO_RETRIES}).`);

        reconnectTimer = setTimeout(() => {
          reconnectTimer = null;
          start().catch((err) => console.error('[whatsapp] reconnect failed:', err.message));
        }, delay);
      }
    });
  } catch (err) {
    waSocket = null;
    set({
      state: 'error',
      connecting: false,
      reconnectInMs: null,
      lastError: String(err?.message || err).slice(0, 300),
    });
    console.error('[whatsapp] Baileys start failed:', err.message || err);
    pushEvent('whatsapp', 'Échec du démarrage Baileys.');
  }
}

export async function disconnect() {
  manualDisconnect = true;
  stopRequested = true;
  clearReconnectTimer();
  consecutiveAutoRetries = 0;
  const sock = waSocket;
  waSocket = null;
  if (sock) {
    try {
      sock.end(undefined);
    } catch {
      /* ignore */
    }
  }
  backupSessionDir();
  if (config.sessionStorage === 'postgres') {
    try {
      await clearPostgresAuthState();
      console.log('[whatssup] postgres session cleared — fresh QR scan will be required');
    } catch (err) {
      console.error('[whatssup] could not clear postgres session:', err.message || err);
    }
  }
  set({ state: 'disconnected', connected: false, connecting: false, reconnectInMs: null, qr: null, qrAt: null });
  console.log('[whatsapp] manual disconnect — session archived, fresh QR will be generated');
  pushEvent('api', 'Déconnexion manuelle. Aucune reconnexion automatique — un nouveau scan QR sera requis.');

  // Immediately start a fresh linking session so a scanable QR is available.
  // relinking is only ever cleared once a QR is scanned and the socket opens.
  relinking = true;
  manualDisconnect = false;
  stopRequested = false;
  await start();
}

export async function reconnect() {
  if (manualDisconnect) {
    manualDisconnect = false;
    pushEvent('api', 'Reconnexion demandée par l’utilisateur.');
  }
  stopRequested = false;
  if (waSocket) return;
  await start();
}

export async function shutdown() {
  stopRequested = true;
  manualDisconnect = true;
  relinking = false;
  clearReconnectTimer();
  const sock = waSocket;
  waSocket = null;
  if (sock) {
    try {
      sock.end(undefined);
    } catch {
      /* ignore */
    }
  }
}

export async function sendText(phone, text) {
  if (!waSocket) throw new Error('WhatsApp not connected');
  const SEND_TIMEOUT_MS = 30000;
  const p = waSocket.sendMessage(phone + '@s.whatsapp.net', { text });
  const timer = new Promise((_, reject) =>
    setTimeout(() => reject(Object.assign(new Error('WhatsApp send timed out'), { code: 'SEND_TIMEOUT' })), SEND_TIMEOUT_MS),
  );
  return Promise.race([p, timer]);
}

function extractDisconnectCode(lastDisconnect) {
  if (!lastDisconnect || !lastDisconnect.error) return 0;
  const err = lastDisconnect.error;
  return (err.output && err.output.statusCode) || err.status || 0;
}