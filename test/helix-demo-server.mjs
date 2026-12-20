// Tiny static server for the helix demo: serves public/ at /, shared/ at /shared/,
// three's build at /vendor/three/ and its addons at /vendor/three/addons/, like the real server.
// Usage: node test/helix-demo-server.mjs [port]   (default 8788). Also importable: start(port).

import http from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, join, normalize, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const MOUNTS = [
  ['/vendor/three/addons/', join(ROOT, 'node_modules/three/examples/jsm')],
  ['/vendor/three/', join(ROOT, 'node_modules/three/build')],
  ['/shared/', join(ROOT, 'shared')],
  ['/', join(ROOT, 'public')],
];
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json', '.png': 'image/png', '.svg': 'image/svg+xml' };

export function start(port = 8788) {
  const server = http.createServer(async (req, res) => {
    const path = decodeURIComponent(new URL(req.url, 'http://x').pathname);
    for (const [prefix, dir] of MOUNTS) {
      if (!path.startsWith(prefix)) continue;
      const rel = normalize(path.slice(prefix.length) || 'index.html');
      if (rel.startsWith('..')) break;
      try {
        const body = await readFile(join(dir, rel));
        res.writeHead(200, { 'content-type': TYPES[extname(rel)] || 'application/octet-stream', 'cache-control': 'no-store' });
        res.end(body);
        return;
      } catch { break; }
    }
    res.writeHead(404); res.end('not found');
  });
  return new Promise((resolve) => server.listen(port, () => resolve(server)));
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const port = +process.argv[2] || 8788;
  start(port).then(() => console.log(`helix demo: http://localhost:${port}/helix-demo.html`));
}
