import http from 'node:http';
import crypto from 'node:crypto';
import config from './config.js';
import { getSnapshot } from './status.js';
import { reconnect, disconnect, isConnected } from './whatsapp.js';

// Native node:http control API (was Express). The response bodies, the
// Bearer scheme and the timing-safe token comparison are unchanged, so the
// Mini Website and the four Vercel proxies keep working untouched.
// Express is gone: it cost ~5 MB of the 128 MB Deplexo budget and pulled
// in body-parser/accepts/router for a surface that is five routes.

let server = null;

function sendJson(res, statusCode, body) {
  const payload = JSON.stringify(body);
  res.writeHead(statusCode, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(payload),
  });
  res.end(payload);
}

function isAuthorized(req) {
  const auth = req.headers.authorization || '';
  const token = auth.startsWith('Bearer ') ? auth.slice(7) : '';
  const a = Buffer.from(token);
  const b = Buffer.from(config.apiSecret);
  return a.length > 0 && a.length === b.length && crypto.timingSafeEqual(a, b);
}

function statusBody() {
  const snap = getSnapshot();
  return {
    state: snap.state,
    connected: snap.connected,
    connecting: snap.connecting,
    phone: snap.phone,
    lastError: snap.lastError,
    disconnectedAt: snap.disconnectedAt,
    reconnectInMs: snap.reconnectInMs,
    workerStartedAt: snap.workerStartedAt,
    uptimeSeconds: Math.floor(
      (Date.now() - new Date(snap.workerStartedAt).getTime()) / 1000,
    ),
    qrAvailable: !!snap.qr,
    lastEvent: snap.events.length ? snap.events[snap.events.length - 1] : null,
    events: snap.events,
  };
}

const routes = new Map([
  [
    'GET /api/health',
    (_req, res) => sendJson(res, 200, { ok: true, ts: new Date().toISOString() }),
  ],
  ['GET /api/status', (_req, res) => sendJson(res, 200, statusBody())],
  [
    'GET /api/qr',
    (_req, res) => {
      const snap = getSnapshot();
      if (!snap.qr) return sendJson(res, 200, { qr: null });
      return sendJson(res, 200, { qr: snap.qr, qrAt: snap.qrAt });
    },
  ],
  [
    'POST /api/reconnect',
    async (_req, res) => {
      if (isConnected()) {
        return sendJson(res, 200, { ok: true, alreadyConnected: true });
      }
      await reconnect();
      return sendJson(res, 200, { ok: true });
    },
  ],
  [
    'POST /api/disconnect',
    async (_req, res) => {
      await disconnect();
      return sendJson(res, 200, { ok: true });
    },
  ],
]);

function pathnameOf(req) {
  try {
    return new URL(req.url, `http://${req.headers.host || '127.0.0.1'}`).pathname;
  } catch {
    return req.url || '/';
  }
}

function createRequestListener() {
  return async (req, res) => {
    // No request body is ever needed (the POST routes take none), so drain
    // and ignore it instead of running a body parser.
    req.resume();

    const pathname = pathnameOf(req);
    const method = (req.method || 'GET').toUpperCase();

    if (pathname !== '/api/health' && !isAuthorized(req)) {
      return sendJson(res, 401, { ok: false, error: 'Unauthorized' });
    }

    const handler = routes.get(`${method} ${pathname}`);
    if (handler) {
      try {
        await handler(req, res);
      } catch (err) {
        console.error('[api] handler failed:', err.message || err);
        if (res.headersSent) {
          res.end();
          return undefined;
        }
        return sendJson(res, 500, { ok: false, error: 'Internal error' });
      }
      return undefined;
    }

    const pathExists = [...routes.keys()].some((key) =>
      key.endsWith(` ${pathname}`),
    );
    if (pathExists) {
      return sendJson(res, 405, { ok: false, error: 'Method not allowed' });
    }
    return sendJson(res, 404, { ok: false, error: 'Not found' });
  };
}

async function startApi() {
  const created = http.createServer(createRequestListener());
  created.keepAliveTimeout = 5000;
  created.headersTimeout = 10000;

  await new Promise((resolve, reject) => {
    created.once('error', reject);
    created.listen(config.port, config.host, () => {
      created.removeListener('error', reject);
      console.log(`[api] control API listening on port ${config.port}`);
      resolve();
    });
  });

  created.on('error', (err) => console.error('[api] server error:', err.message));
  server = created;
  return created;
}

async function shutdownApi() {
  const current = server;
  server = null;
  if (!current) return;
  await new Promise((resolve) => {
    current.close(() => resolve());
    current.closeAllConnections?.();
  });
}

export { createRequestListener, startApi, shutdownApi };