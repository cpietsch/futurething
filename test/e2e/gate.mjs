#!/usr/bin/env node
// The passcode screen in a real browser, on both transports, with the mock LLM.
//   npm run e2e:gate      add --shots to keep screenshots in test-results/
// "node" runs server/index.js; "vercel" serves dist/ plus the api/ functions the way Vercel does.
// Checks: it asks, refuses a wrong passcode, lets the right one in, does not ask again after a
// reload, asks when the passcode changes (and then does what was asked), says so when the owner has
// set none, and that the analytics tag of the Vercel build never sees the session id or a name.
import { spawn, execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const { chromium } = createRequire(import.meta.url)('playwright');
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const OUT = path.join(ROOT, 'test-results');
const SHOTS = process.argv.includes('--shots');
const FIRST = 'open sesame 42 ü';
const SECOND = 'a brand new passcode';
const PROXIED = { 'x-forwarded-for': '203.0.113.5' }; // reached from outside: nothing counts as local

let failures = 0;
const check = (name, ok, extra = '') => { if (!ok) failures++; console.log(`${ok ? '✓' : '✗'} ${name}${ok ? '' : ` ${extra}`}`); };

/** transport: { name, url, restart(passcode | null) } */
async function flow({ name, url, restart }) {
  const browser = await chromium.launch();
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 }, deviceScaleFactor: SHOTS ? 2 : 1 });
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  const id = (x) => page.getByTestId(x);
  const gone = () => id('gate').waitFor({ state: 'detached', timeout: 5000 });
  const enter = async (passcode) => { await id('gate-input').fill(passcode); await page.keyboard.press('Enter'); };
  const items = (type) => page.evaluate((t) => [...window.__fs.store.state.nodes.values()].filter((n) => n.type === t).map((n) => n.id), type);
  const shot = async (what) => { if (SHOTS) { fs.mkdirSync(OUT, { recursive: true }); await page.waitForTimeout(400); await page.screenshot({ path: path.join(OUT, `gate-${name}-${what}.png`) }); } };
  try {
    await page.goto(url);
    await id('gate').waitFor({ timeout: 8000 });
    await page.keyboard.press('Escape');
    check(`${name}: asks for the passcode, and Escape does not get past it`, await id('gate').isVisible());
    await enter('wrong one');
    await page.waitForFunction(() => document.querySelector('[data-testid=gate-error]').textContent);
    check(`${name}: refuses a wrong passcode`, /not right/.test(await id('gate-error').textContent()));
    await shot('wrong');
    await enter(FIRST);
    await gone();
    await id('composer-input').fill('What if every neighbourhood had a library of things by 2040?');
    await page.keyboard.press('Enter');
    await page.waitForFunction(() => [...window.__fs.store.state.nodes.values()].filter((n) => n.type === 'scenario').length >= 4, null, { timeout: 20000 });
    check(`${name}: works after signing in`, true);
    await page.waitForTimeout(2500); // let the round end: a reload would cut it short
    await page.reload();
    await page.waitForFunction(() => window.__fs.store.state.nodes.size > 10, null, { timeout: 8000 });
    check(`${name}: a reload does not ask again`, !(await id('gate').count()));

    await restart(SECOND);
    const [star] = await items('scenario');
    const prefer = (node) => page.evaluate((n) => window.__fs.ws.send({ t: 'op', opId: 'op_star', op: { type: 'prefer', id: n, on: true } }), node);
    if (name === 'vercel') await prefer(star); // no open connection to notice it: the next request does
    await id('gate').waitFor({ timeout: 12000 });
    await enter(SECOND);
    await gone();
    if (name === 'node') { await page.waitForFunction(() => window.__fs.store.state.connection === 'open', null, { timeout: 8000 }); await prefer(star); }
    await page.waitForFunction((n) => window.__fs.store.state.nodes.get(n)?.prefs?.length === 1, star, { timeout: 8000 });
    check(`${name}: asks again when the passcode changes, then carries on`, true);

    await restart(null);
    await page.route('**/api/health', (r) => r.continue({ headers: { ...r.request().headers(), ...PROXIED } }));
    await page.goto(url);
    await id('gate').waitFor({ timeout: 8000 });
    check(`${name}: without a passcode it is closed and says why`, /FS_PASSCODE/.test(await id('gate-text').textContent()) && !(await id('gate-input').count()));
    await shot('closed');
    check(`${name}: no page errors`, !errors.length, errors.join(' | '));
  } finally { await browser.close(); }
}

async function onNode() {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ft-gate-'));
  let child;
  let port = 0;
  const stop = async () => { if (!child || child.exitCode !== null) return; child.kill('SIGINT'); await new Promise((r) => child.once('exit', r)); };
  const restart = async (passcode) => {
    await stop();
    const { FS_MOCK, FS_PASSCODE, FS_OPEN, ...env } = process.env;
    Object.assign(env, { PORT: String(port), FS_DATA_DIR: dataDir, FS_MOCK_SPEED: '0.3' }, passcode ? { FS_MOCK: '1', FS_PASSCODE: passcode } : {});
    child = spawn(process.execPath, [path.join(ROOT, 'server/index.js')], { env, stdio: ['ignore', 'pipe', 'inherit'] });
    const line = await new Promise((r) => child.stdout.once('data', (d) => r(String(d))));
    port = Number(/localhost:(\d+)/.exec(line)[1]);
  };
  try {
    await restart(FIRST);
    await flow({ name: 'node', url: `http://localhost:${port}/`, restart });
  } finally { await stop(); fs.rmSync(dataDir, { recursive: true, force: true }); }
}

async function onVercel() {
  execFileSync(process.execPath, [path.join(ROOT, 'scripts/build.mjs')], { stdio: 'ignore' });
  for (const k of ['FS_OPEN', 'FS_PASSCODE']) delete process.env[k];
  Object.assign(process.env, { VERCEL: '1', FS_MOCK: '1', FS_MOCK_SPEED: '0.3', FS_PASSCODE: FIRST });
  const api = {};
  for (const f of ['health', 'login', 'run']) api[`/api/${f}`] = (await import(`../../api/${f}.js`)).default;
  const TYPES = { '.js': 'text/javascript', '.css': 'text/css', '.html': 'text/html' };
  // Stands in for Vercel's script: takes the queued calls and notes the address it would report.
  const INSIGHTS = 'let f = (e) => e; for (const [name, arg] of window.vaq || []) if (name === "beforeSend") f = arg; window.__reported = f({ type: "pageview", url: location.href }).url;';
  const server = http.createServer((req, res) => {
    const { pathname } = new URL(req.url, 'http://x');
    if (api[pathname]) { req.headers['x-vercel-forwarded-for'] = '203.0.113.5'; api[pathname](req, res); return; }
    if (pathname === '/_vercel/insights/script.js') { res.writeHead(200, { 'content-type': TYPES['.js'] }); res.end(INSIGHTS); return; }
    const file = path.join(ROOT, 'dist', pathname === '/' ? 'index.html' : pathname);
    fs.readFile(file, (err, data) => { res.writeHead(err ? 404 : 200, { 'content-type': TYPES[path.extname(file)] || 'application/octet-stream' }); res.end(data); });
  });
  await new Promise((r) => server.listen(0, r));
  const url = `http://localhost:${server.address().port}/`;
  const restart = async (passcode) => { if (passcode) process.env.FS_PASSCODE = passcode; else { delete process.env.FS_PASSCODE; delete process.env.FS_MOCK; } };
  try {
    const browser = await chromium.launch();
    const page = await browser.newPage();
    await page.goto(`${url}?s=s_secret1&name=Ana#x`);
    await page.waitForFunction(() => window.__reported);
    const reported = await page.evaluate(() => window.__reported);
    check('vercel: analytics sees the page, not the session or the name', reported === url, reported);
    await browser.close();
    await flow({ name: 'vercel', url, restart });
  } finally { server.close(); server.closeAllConnections(); }
}

// One after the other: they share this process's environment.
for (const [name, run] of [['node', onNode], ['vercel', onVercel]]) {
  try { await run(); } catch (e) { check(`${name}: finished`, false, e.message); }
}
process.exit(failures ? 1 : 0);
