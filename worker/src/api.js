import express from 'express';
import crypto from 'node:crypto';
import config from './config.js';
import { getSnapshot } from './status.js';
import { reconnect, disconnect, isConnected } from './whatsapp.js';

function createApp() {
  const app = express();
  app.use(express.json());

  app.get('/api/health', (_req, res) => {
    res.json({ ok: true, ts: new Date().toISOString() });
  });

  app.use((req, res, next) => {
    const auth = req.headers.authorization || '';
    const token = auth.startsWith('Bearer ') ? auth.slice(7) : '';
    const a = Buffer.from(token);
    const b = Buffer.from(config.apiSecret);
    const ok = a.length > 0 && a.length === b.length && crypto.timingSafeEqual(a, b);
    if (!ok) {
      return res.status(401).json({ ok: false, error: 'Unauthorized' });
    }
    next();
  });

  app.get('/api/status', (_req, res) => {
    const snap = getSnapshot();
    res.json({
      state: snap.state,
      connected: snap.connected,
      connecting: snap.connecting,
      phone: snap.phone,
      lastError: snap.lastError,
      disconnectedAt: snap.disconnectedAt,
      reconnectInMs: snap.reconnectInMs,
      workerStartedAt: snap.workerStartedAt,
      uptimeSeconds: Math.floor((Date.now() - new Date(snap.workerStartedAt).getTime()) / 1000),
      qrAvailable: !!snap.qr,
      lastEvent: snap.events.length ? snap.events[snap.events.length - 1] : null,
      events: snap.events,
    });
  });

  app.get('/api/qr', (_req, res) => {
    const snap = getSnapshot();
    if (!snap.qr) {
      return res.json({ qr: null });
    }
    res.json({ qr: snap.qr, qrAt: snap.qrAt });
  });

  app.post('/api/reconnect', async (_req, res) => {
    if (isConnected()) {
      return res.json({ ok: true, alreadyConnected: true });
    }
    await reconnect();
    res.json({ ok: true });
  });

  app.post('/api/disconnect', async (_req, res) => {
    await disconnect();
    res.json({ ok: true });
  });

  return app;
}

async function startApi() {
  const app = createApp();
  await new Promise((resolve, reject) => {
    const server = app.listen(config.port, config.host, () => {
      console.log(`[api] control API listening on port ${config.port}`);
      resolve(server);
    });
    server.on('error', reject);
  });
}

export { createApp, startApi };