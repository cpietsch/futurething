// Vercel health endpoint: advertises SSE transport so the browser switches off WebSockets.
export default function handler(req, res) {
  res.setHeader('content-type', 'application/json; charset=utf-8');
  res.setHeader('cache-control', 'no-store');
  res.setHeader('x-content-type-options', 'nosniff');
  res.statusCode = 200;
  res.end(JSON.stringify({ ok: true, transport: 'sse' }));
}
