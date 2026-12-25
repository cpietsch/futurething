// Vercel health endpoint: advertises SSE transport so the browser switches off WebSockets, and says
// whether this visitor may start, must enter the passcode, or finds the copy closed.
import { accessConfig, accessInfo, sendJson } from '../server/guard.js';

export default function handler(req, res) {
  sendJson(res, 200, { ok: true, transport: 'sse', ...accessInfo(req, accessConfig(process.env, { vercel: true })) });
}
