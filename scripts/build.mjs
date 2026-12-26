// Static build for Vercel into dist/: the pages, their pictures, fonts and examples as they are, and the
// 50 or so scripts and stylesheets joined into a few files. `npm start` serves the sources as they are.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PUBLIC = path.join(ROOT, 'public');
const DIST = path.join(ROOT, 'dist');

const STYLES = /(?:<link rel="stylesheet" href="[^"]+">\s*)+/;

fs.rmSync(DIST, { recursive: true, force: true });
fs.cpSync(PUBLIC, DIST, { recursive: true, filter: (file) => !/\.(js|css)$/.test(file) });
for (const dir of fs.readdirSync(DIST, { withFileTypes: true })) if (dir.isDirectory() && !fs.readdirSync(path.join(DIST, dir.name)).length) fs.rmdirSync(path.join(DIST, dir.name));

/** The pages, each with the script it starts. */
const PAGES = [{ file: 'index.html', script: 'app.js' }, { file: 'studio/index.html', script: 'studio/studio.js' }];
for (const page of PAGES) {
  page.html = fs.readFileSync(path.join(PUBLIC, page.file), 'utf8');
  /** Takes the one place in the page that matches out, and puts `by` there. */
  page.swap = (what, by) => {
    const found = page.html.match(new RegExp(what.source, 'g'))?.length || 0;
    if (found !== 1) throw new Error(`public/${page.file} has ${found} places that match ${what}, not one`);
    page.html = page.html.replace(what, () => by);
  };
  page.sheets = [...(page.html.match(STYLES)?.[0] || '').matchAll(/href="([^"]+)"/g)].map(([, file]) => `@import "${file}";`).join('\n');
}

const out = await build({
  absWorkingDir: ROOT, outdir: DIST, write: true, metafile: true, bundle: true, minify: true, splitting: true, format: 'esm',
  // A name changes with its content, so a browser may keep each file for good (vercel.json).
  entryNames: 'assets/[name]-[hash]', chunkNames: 'assets/[name]-[hash]',
  target: ['safari16.4', 'firefox121', 'chrome111'], logLevel: 'warning',
  entryPoints: Object.fromEntries(PAGES.flatMap(({ script }) => [[path.basename(script, '.js'), `public/${script}`], [`${path.basename(script, '.js')}-styles`, `styles:${script}`]])),
  plugins: [{
    name: 'site-paths', // an address that starts with / is one of the site: /shared/ beside public/, fonts as they are
    setup(b) {
      b.onResolve({ filter: /^styles:/ }, ({ path: name }) => ({ path: name.slice(7), namespace: 'styles' }));
      b.onLoad({ filter: /.*/, namespace: 'styles' }, ({ path: script }) => ({ contents: PAGES.find((p) => p.script === script).sheets, loader: 'css', resolveDir: PUBLIC }));
      b.onResolve({ filter: /^\// }, ({ path: file, kind }) => {
        if (kind === 'entry-point') return null;
        if (kind === 'url-token') return { path: file, external: true };
        return { path: file.startsWith('/shared/') ? path.join(ROOT, file) : path.join(PUBLIC, file) };
      });
    },
  }],
});
const built = Object.entries(out.metafile.outputs);
const url = (file) => `/${path.relative('dist', file).split(path.sep).join('/')}`;

// Vercel Web Analytics, in its plain-HTML form (there is no React here, so no <Analytics/>). Only in
// the Vercel build: `npm start` on your own machine counts nobody. The query string is cut off before
// anything is sent, because it holds the session id and may hold a visitor's name.
const ANALYTICS = `<script>
window.va = window.va || function () { (window.vaq = window.vaq || []).push(arguments); };
window.va('beforeSend', (event) => { const url = new URL(event.url); url.search = ''; url.hash = ''; return { ...event, url: url.toString() }; });
</script>
<script defer src="/_vercel/insights/script.js"></script>
</head>`;

for (const { script, html, swap } of PAGES) {
  const name = path.basename(script, '.js');
  const [entry, { imports }] = built.find(([, o]) => o.entryPoint === `public/${script}`);
  const [sheet] = built.find(([f]) => path.basename(f).startsWith(`${name}-styles-`) && f.endsWith('.css'));
  // What the script needs before it can answer, named in the page, so that the browser fetches it side by
  // side. The map (a dynamic import) is not among them.
  const first = imports.filter((i) => i.kind === 'import-statement').map((i) => `<link rel="modulepreload" href="${url(i.path)}">\n`).join('');
  swap(STYLES, `<link rel="stylesheet" href="${url(sheet)}">\n`);
  if (html.includes('type="importmap"')) swap(/<script type="importmap">[^<]*<\/script>\s*/, '');
  swap(new RegExp(`<script type="module" src="/${script}"></script>`), `${first}<script type="module" src="${url(entry)}"></script>`);
  swap(/<\/head>/, ANALYTICS);
}
for (const page of PAGES) fs.writeFileSync(path.join(DIST, page.file), page.html);

console.log(`Built dist/: ${built.map(([file, o]) => `${path.basename(file)} ${Math.round(o.bytes / 1024)} kB`).join(', ')}`);
