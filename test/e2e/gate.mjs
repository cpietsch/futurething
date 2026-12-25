#!/usr/bin/env node
// The passcode screen in a real browser, on both transports, with the mock LLM.
//   npm run e2e:gate      add --shots to keep screenshots in test-results/
// "node" runs server/index.js; "vercel" serves dist/ plus the api/ functions the way Vercel does.
// Checks: it asks, refuses a wrong passcode, lets the right one in, does not ask again after a
// reload, asks when the passcode changes (and then does what was asked), says so when the owner has
// set none, hands back a question the server refused, and that the analytics tag of the Vercel build
// never sees the session id or a name.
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
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 }, deviceScaleFactor: SHOTS ? 2 : 1 });
  const page = await context.newPage();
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
    for (let i = 0; i < 4; i++) await page.keyboard.press('Escape'); // Chromium lets a page refuse only the first
    await id('gate-submit').focus();
    const view = () => page.evaluate(() => document.querySelector('.app').dataset.view);
    const before = await view();
    await page.keyboard.press('v');
    check(`${name}: asks for the passcode, and no key gets past it`, await id('gate').isVisible() && await view() === before);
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

    // The server refuses: what was typed comes back, on the first question and in a form.
    const refuse = await context.newPage();
    refuse.on('pageerror', (e) => errors.push(e.message));
    await refuse.goto(`${url}?name=Ana`);
    await refuse.waitForFunction(() => window.__fs.store.state.connection === 'open');
    const long = 'What if a question were refused?';
    // Use up this address's runs with requests that need no agent: there is nothing to expand.
    await refuse.evaluate(() => { for (let i = 0; i < 31; i++) window.__fs.ws.send({ t: 'action', kind: 'expand', clientId: `used_${i}` }); });
    await refuse.waitForFunction(() => window.__fs.store.state.messages.filter((m) => m.state === 'error').length === 31, null, { timeout: 8000 });
    await refuse.getByTestId('composer-input').fill(long);
    await refuse.keyboard.press('Enter');
    await refuse.waitForFunction(() => window.__fs.store.state.messages.filter((m) => m.state === 'error').length === 32, null, { timeout: 8000 });
    check(`${name}: a refused question goes back to the composer`, await refuse.getByTestId('composer-input').inputValue() === long
      && await refuse.evaluate(() => !window.__fs.store.state.pendingIdea && !window.__fs.store.state.messages.some((m) => m.role === 'person')));
    if (SHOTS) await refuse.screenshot({ path: path.join(OUT, `gate-${name}-refused.png`) });
    await refuse.close();
    const target = (await items('scenario'))[0];
    await page.evaluate((x) => window.__fs.store.setSelection([x]), target);
    await page.getByRole('button', { name: 'Object', exact: true }).click();
    await id('form-text').fill('Not in our street');
    await id('form-submit').click();
    await page.waitForFunction(() => document.querySelector('[data-testid=form-text]')?.value === 'Not in our street', null, { timeout: 8000 });
    check(`${name}: a refused objection goes back to its form`, true);

    const restarted = restart(SECOND);
    const late = 'And who repairs them?';
    if (name === 'node') { // sent while the page is reconnecting: it must wait for the passcode, not vanish
      await page.waitForFunction(() => window.__fs.store.state.connection !== 'open', null, { timeout: 8000 });
      await id('composer-input').fill(late);
      await page.keyboard.press('Enter');
    }
    await restarted;
    const [star] = await items('scenario');
    const prefer = (node) => page.evaluate((n) => window.__fs.ws.send({ t: 'op', opId: 'op_star', op: { type: 'prefer', id: n, on: true } }), node);
    if (name === 'vercel') await prefer(star); // no open connection to notice it: the next request does
    await id('gate').waitFor({ timeout: 12000 });
    await enter(SECOND);
    await gone();
    if (name === 'node') { await page.waitForFunction((t) => window.__fs.store.state.messages.some((m) => m.text === t && !m._local), late, { timeout: 8000 }); await prefer(star); }
    await page.waitForFunction((n) => window.__fs.store.state.nodes.get(n)?.prefs?.length === 1, star, { timeout: 8000 });
    check(`${name}: asks again when the passcode changes, then carries on`, true);

    if (name === 'vercel') {
      await restart(null);
      await page.goto(url);
      await page.waitForFunction(() => window.__fs?.store.state.connection === 'open', null, { timeout: 8000 });
      check('vercel: without a passcode everyone gets in', !(await id('gate').count()));
    }
    await restart(name === 'vercel' ? 'short' : null);
    await page.route('**/api/health', (r) => r.continue({ headers: { ...r.request().headers(), ...PROXIED } }));
    await page.goto(url);
    await id('gate').waitFor({ timeout: 8000 });
    check(`${name}: ${name === 'vercel' ? 'with a passcode that is too short' : 'without a passcode'} it is closed and says why`, /FS_PASSCODE/.test(await id('gate-text').textContent()) && !(await id('gate-input').count()));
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
  const referers = [];
  const server = http.createServer((req, res) => {
    if (req.headers.referer) referers.push(req.headers.referer);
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
    check('vercel: analytics sees the page, not the session or the name', reported === url && !referers.length, `${reported} ${referers[0]}`);
    await browser.close();
    await flow({ name: 'vercel', url, restart });
  } finally { server.close(); server.closeAllConnections(); }
}

// One after the other: they share this process's environment.
for (const [name, run] of [['node', onNode], ['vercel', onVercel]]) {
  try { await run(); } catch (e) { check(`${name}: finished`, false, e.message); }
}
process.exit(failures ? 1 : 0);
