// The app the way Vercel serves it: dist/ from scripts/build.mjs plus the real api/ functions in this
// process, with the mock LLM. The functions read process.env, so a test changes it to change them.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const TYPES = { '.js': 'text/javascript', '.css': 'text/css', '.html': 'text/html' };
// Stands in for Vercel's script: takes the queued calls, and notes every address it would report,
// at the start and whenever the page changes its own.
const INSIGHTS = `let f = (e) => e; for (const [name, arg] of window.vaq || []) if (name === "beforeSend") f = arg;
window.__reported = [];
const report = () => window.__reported.push(f({ type: "pageview", url: location.href }).url);
for (const k of ["pushState", "replaceState"]) { const was = history[k]; history[k] = function () { was.apply(this, arguments); report(); }; }
report();`;

/** @returns {Promise<{ url: string, referers: string[], drop: () => void, close: () => void }>} drop() cuts what is being answered */
export async function serveVercel(env = {}) {
  execFileSync(process.execPath, [path.join(ROOT, 'scripts/build.mjs')], { stdio: 'ignore' });
  for (const k of ['FS_OPEN', 'FS_PASSCODE']) delete process.env[k];
  Object.assign(process.env, { VERCEL: '1', FS_MOCK: '1', FS_MOCK_SPEED: '0.3' }, env);
  const api = {};
  for (const f of ['health', 'login', 'run']) api[`/api/${f}`] = (await import(`../../api/${f}.js`)).default;
  const referers = [];
  const server = http.createServer((req, res) => {
    if (req.headers.referer) referers.push(req.headers.referer);
    const { pathname } = new URL(req.url, 'http://x');
    if (api[pathname]) { req.headers['x-vercel-forwarded-for'] = '203.0.113.5'; api[pathname](req, res); return; }
    if (pathname === '/_vercel/insights/script.js') { res.writeHead(200, { 'content-type': TYPES['.js'] }); res.end(INSIGHTS); return; }
    const file = path.join(ROOT, 'dist', pathname === '/' ? 'index.html' : /^\/studio\/?$/.test(pathname) ? 'studio/index.html' : pathname);
    fs.readFile(file, (err, data) => { res.writeHead(err ? 404 : 200, { 'content-type': TYPES[path.extname(file)] || 'application/octet-stream' }); res.end(data); });
  });
  await new Promise((r) => server.listen(0, r));
  return { url: `http://localhost:${server.address().port}/`, referers, drop: () => server.closeAllConnections(), close() { server.close(); server.closeAllConnections(); } };
}
