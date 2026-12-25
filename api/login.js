// Vercel: POST { passcode } -> a signed cookie that /api/run accepts.
import { accessConfig, createLimits, login, readJson, sendJson } from '../server/guard.js';

const { logins } = createLimits(process.env, { vercel: true });

export default async function handler(req, res) {
  if (req.method !== 'POST') return sendJson(res, 405, { error: 'method not allowed' }, { allow: 'POST' });
  try {
    const r = await login(req, await readJson(req, 2048), accessConfig(process.env, { vercel: true }), logins);
    return sendJson(res, r.status, r.body, r.headers);
  } catch (err) {
    if (!err.status) console.error('[api/login]', err);
    return sendJson(res, err.status || 500, { error: err.status ? err.message : 'internal error' });
  }
}
