// Zero-dependency local preview server for the Mini Web App.
// Serves the static files AND proxies the 4 /api/* routes to the Worker,
// exactly like the Vercel serverless functions (Bearer held server-side).
//
//   node local-server.js        (reads web/.env)
const http = require('http');
const fs = require('fs');
const path = require('path');
const { URL } = require('url');

const ROOT = __dirname;

function loadEnv() {
  const env = Object.assign({}, process.env);
  try {
    for (const line of fs.readFileSync(path.join(ROOT, '.env'), 'utf8').split(/\r?\n/)) {
      const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/);
      if (m && !m[1].startsWith('#')) env[m[1]] = m[2].replace(/^["']|["']$/g, '');
    }
  } catch (_) {}
  return env;
}

const env = loadEnv();
const PORT = Number(env.PORT || 3000);
const WORKER = (env.WORKER_URL || 'http://localhost:8747').replace(/\/+$/, '');
const SECRET = env.WORKER_API_SECRET || '';

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
};

function sendJson(res, status, body) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(body));
}

function serveStatic(req, res, pathname) {
  let rel = pathname === '/' ? 'index.html' : pathname.slice(1);
  rel = rel.split(/[/\\]/).map(String).join(path.sep);
  const full = path.resolve(ROOT, rel);
  if (full !== ROOT && !full.startsWith(ROOT + path.sep)) {
    return sendJson(res, 403, { ok: false, error: 'Forbidden' });
  }
  fs.readFile(full, (err, data) => {
    if (err) {
      return sendJson(res, 404, { ok: false, error: 'Not found' });
    }
    const type = MIME[path.extname(full).toLowerCase()] || 'application/octet-stream';
    res.writeHead(200, { 'Content-Type': type, 'Cache-Control': 'no-store' });
    res.end(data);
  });
}

async function proxy(req, res) {
  const target = WORKER + req.url;
  const headers = { Authorization: 'Bearer ' + SECRET };
  if (req.method === 'POST') headers['Content-Type'] = req.headers['content-type'] || 'application/json';
  try {
    const r = await fetch(target, { method: req.method, headers });
    const body = await r.json();
    sendJson(res, r.status, body);
  } catch (err) {
    sendJson(res, 502, { ok: false, error: 'Worker unreachable (' + (err && err.message) + ')' });
  }
}

const server = http.createServer((req, res) => {
  const { pathname } = new URL(req.url, 'http://localhost');
  if (pathname.startsWith('/api/')) return proxy(req, res);
  return serveStatic(req, res, pathname);
});

server.on('error', (err) => {
  console.error('[web] server error:', err.message);
  process.exit(1);
});

server.listen(PORT, () => {
  console.log('[web] Mini Web App running at http://localhost:' + PORT);
  console.log('[web] proxying Worker at ' + WORKER);
});