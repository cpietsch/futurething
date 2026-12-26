// Static build for Vercel: copies public/, shared/, and the vendored Three.js files into dist/.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DIST = path.join(ROOT, 'dist');

fs.rmSync(DIST, { recursive: true, force: true });
fs.mkdirSync(DIST, { recursive: true });

fs.cpSync(path.join(ROOT, 'public'), DIST, { recursive: true });
fs.cpSync(path.join(ROOT, 'shared'), path.join(DIST, 'shared'), { recursive: true });
fs.cpSync(path.join(ROOT, 'node_modules/three/build'), path.join(DIST, 'vendor/three'), { recursive: true });
fs.cpSync(path.join(ROOT, 'node_modules/three/examples/jsm'), path.join(DIST, 'vendor/three/addons'), { recursive: true });

// Vercel Web Analytics, in its plain-HTML form (there is no React here, so no <Analytics/>). Only in
// the Vercel build: `npm start` on your own machine counts nobody. The query string is cut off before
// anything is sent, because it holds the session id and may hold a visitor's name.
const ANALYTICS = `<script>
window.va = window.va || function () { (window.vaq = window.vaq || []).push(arguments); };
window.va('beforeSend', (event) => { const url = new URL(event.url); url.search = ''; url.hash = ''; return { ...event, url: url.toString() }; });
</script>
<script defer src="/_vercel/insights/script.js"></script>
</head>`;
// The modules app.js needs before it can answer, named in the page: the browser fetches them side by
// side instead of finding them one level after the other. The map (a dynamic import) is not among them.
function imports(file, found = new Set()) {
  if (found.has(file)) return found;
  found.add(file);
  for (const [, to] of fs.readFileSync(path.join(DIST, file), 'utf8').matchAll(/^(?:import|export)\s[^'"]*from\s+'([./][^']+)'/gm)) imports(path.posix.resolve(path.posix.dirname(file), to), found);
  return found;
}
const PRELOAD = [...imports('/app.js')].map((file) => `<link rel="modulepreload" href="${file}">`).join('\n');

const page = path.join(DIST, 'index.html');
const html = fs.readFileSync(page, 'utf8');
if (!html.includes('</head>')) throw new Error('public/index.html has no </head> to put the analytics script in');
fs.writeFileSync(page, html.replace('</head>', () => `${PRELOAD}\n${ANALYTICS}`));

console.log('Built static assets into dist/');
