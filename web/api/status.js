// GET /api/status -> Worker /api/status (Bearer forwarded server-side).
export default async function handler(req, res) {
  if (req.method !== 'GET') {
    return res.status(405).json({ ok: false, error: 'Method not allowed' });
  }
  try {
    const r = await fetch(`${process.env.WORKER_URL}/api/status`, {
      headers: { Authorization: `Bearer ${process.env.WORKER_API_SECRET}` },
    });
    const body = await r.json();
    res.status(r.status).json(body);
  } catch {
    res.status(502).json({ ok: false, error: 'Worker unreachable', state: 'disconnected' });
  }
}