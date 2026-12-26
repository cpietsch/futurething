// Static build for Vercel into dist/: the page, its pictures, fonts and examples as they are, and the
// 50 or so scripts and stylesheets joined into a few files. `npm start` serves the sources as they are.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PUBLIC = path.join(ROOT, 'public');
const DIST = path.join(ROOT, 'dist');

fs.rmSync(DIST, { recursive: true, force: true });
fs.cpSync(PUBLIC, DIST, { recursive: true, filter: (file) => !/\.(js|css)$/.test(file) });
for (const dir of fs.readdirSync(DIST, { withFileTypes: true })) if (dir.isDirectory() && !fs.readdirSync(path.join(DIST, dir.name)).length) fs.rmdirSync(path.join(DIST, dir.name));

let html = fs.readFileSync(path.join(PUBLIC, 'index.html'), 'utf8');
/** Takes the one place in the page that matches out, and puts `by` there. */
function swap(what, by) {
  const found = html.match(new RegExp(what.source, 'g'))?.length || 0;
  if (found !== 1) throw new Error(`public/index.html has ${found} places that match ${what}, not one`);
  html = html.replace(what, () => by);
}

const STYLES = /(?:<link rel="stylesheet" href="[^"]+">\s*)+/;
const sheets = [...(html.match(STYLES)?.[0] || '').matchAll(/href="([^"]+)"/g)].map(([, file]) => `@import "${file}";`).join('\n');
const out = await build({
  absWorkingDir: ROOT, outdir: DIST, write: true, metafile: true, bundle: true, minify: true, splitting: true, format: 'esm',
  // A name changes with its content, so a browser may keep each file for good (vercel.json).
  entryNames: 'assets/[name]-[hash]', chunkNames: 'assets/[name]-[hash]',
  target: ['safari16.4', 'firefox121', 'chrome111'], logLevel: 'warning',
  entryPoints: { app: 'public/app.js', styles: 'styles:all' },
  plugins: [{
    name: 'site-paths', // an address that starts with / is one of the site: /shared/ beside public/, fonts as they are
    setup(b) {
      b.onResolve({ filter: /^styles:all$/ }, () => ({ path: 'all', namespace: 'styles' }));
      b.onLoad({ filter: /.*/, namespace: 'styles' }, () => ({ contents: sheets, loader: 'css', resolveDir: PUBLIC }));
      b.onResolve({ filter: /^\// }, ({ path: file, kind }) => {
        if (kind === 'entry-point') return null;
        if (kind === 'url-token') return { path: file, external: true };
        return { path: file.startsWith('/shared/') ? path.join(ROOT, file) : path.join(PUBLIC, file) };
      });
    },
  }],
});
const built = Object.entries(out.metafile.outputs);
const named = (test) => { const [file] = built.find(([f, o]) => test(f, o)); return `/${path.relative('dist', file).split(path.sep).join('/')}`; };
const app = named((f, o) => o.entryPoint === 'public/app.js');
// What app.js needs before it can answer, named in the page, so that the browser fetches it side by side.
// The map (a dynamic import) is not among them.
const first = built.find(([, o]) => o.entryPoint === 'public/app.js')[1].imports.filter((i) => i.kind === 'import-statement').map((i) => `/${path.relative('dist', i.path).split(path.sep).join('/')}`);

// Vercel Web Analytics, in its plain-HTML form (there is no React here, so no <Analytics/>). Only in
// the Vercel build: `npm start` on your own machine counts nobody. The query string is cut off before
// anything is sent, because it holds the session id and may hold a visitor's name.
const ANALYTICS = `<script>
window.va = window.va || function () { (window.vaq = window.vaq || []).push(arguments); };
window.va('beforeSend', (event) => { const url = new URL(event.url); url.search = ''; url.hash = ''; return { ...event, url: url.toString() }; });
</script>
<script defer src="/_vercel/insights/script.js"></script>
</head>`;

swap(STYLES, `<link rel="stylesheet" href="${named((f) => f.endsWith('.css'))}">\n`);
swap(/<script type="importmap">[^<]*<\/script>\s*/, '');
swap(/<script type="module" src="\/app\.js"><\/script>/, `${first.map((file) => `<link rel="modulepreload" href="${file}">\n`).join('')}<script type="module" src="${app}"></script>`);
swap(/<\/head>/, ANALYTICS);
fs.writeFileSync(path.join(DIST, 'index.html'), html);

console.log(`Built dist/: ${built.map(([file, o]) => `${path.basename(file)} ${Math.round(o.bytes / 1024)} kB`).join(', ')}`);
