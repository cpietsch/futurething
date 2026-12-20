#!/usr/bin/env node
// End-to-end run of the first minute, in a real browser.
//   npm run e2e           mock LLM (FS_MOCK=1), deterministic, fails on any missing milestone
//   npm run e2e:live      real Fireworks calls (NODE_USE_ENV_PROXY=1); draft milestones only warn
// Options: --live, --headed, --helix=stub, --keep-server, --timeout=<ms for the draft>
// Starts server/index.js on a free port, types the library-of-things question, measures the
// milestones from the concept on screen, switches the map between its 3D and 2D forms and steps
// through the four zoom levels in each (frame pacing during the morph, selection and threads
// carried over, screenshots as e2e-zoom-*.png), runs Compare on the contested link (or an
// assumption), keeps both, checks the console stays clean, screenshots each step into
// test-results/ and prints a JSON report. Exit code 1 on failure.
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const { chromium } = require('playwright');

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const OUT = path.join(ROOT, 'test-results');
const args = process.argv.slice(2);
const flag = (name) => args.includes(`--${name}`);
const opt = (name, dflt) => { const a = args.find((x) => x.startsWith(`--${name}=`)); return a ? a.split('=')[1] : dflt; };
const LIVE = flag('live');
const QUESTION = 'What if every neighbourhood had a library of things by 2040?';
const REPLACEMENT = 'One drill serves several branches and travels to the borrower’s local branch';
const DRAFT_TIMEOUT = Number(opt('timeout', LIVE ? 75000 : 30000));

const report = { ok: false, mode: LIVE ? 'live' : 'mock', helix: null, url: null, timings: {}, milestones: {}, zoom: {}, compare: {}, pause: {}, counts: {}, consoleErrors: [], failures: [], warnings: [], screenshots: [] };
const fail = (msg) => { report.failures.push(msg); console.error(`✗ ${msg}`); };
const warn = (msg) => { report.warnings.push(msg); console.error(`! ${msg}`); };
const step = (msg) => console.error(`· ${msg}`);

async function freePort() {
  return new Promise((resolve, reject) => {
    const s = net.createServer();
    s.listen(0, () => { const { port } = s.address(); s.close(() => resolve(port)); });
    s.on('error', reject);
  });
}

async function startServer() {
  const port = Number(opt('port', 0)) || await freePort();
  const dataDir = path.join(OUT, `e2e-data-${Date.now()}`);
  const env = { ...process.env, PORT: String(port), FS_DATA_DIR: dataDir };
  if (LIVE) { env.NODE_USE_ENV_PROXY = '1'; delete env.FS_MOCK; } else env.FS_MOCK = '1';
  const child = spawn(process.execPath, [path.join(ROOT, 'server/index.js')], { env, stdio: ['ignore', 'pipe', 'pipe'] });
  const log = [];
  child.stdout.on('data', (d) => log.push(String(d)));
  child.stderr.on('data', (d) => log.push(String(d)));
  const url = `http://localhost:${port}`;
  for (let i = 0; i < 100; i++) {
    if (child.exitCode !== null) throw new Error(`server exited early:\n${log.join('')}`);
    try { const r = await fetch(`${url}/healthz`); if (r.ok) return { child, url, log, dataDir }; } catch { /* not yet */ }
    await sleep(100);
  }
  throw new Error(`server did not start:\n${log.join('')}`);
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Installed in the page: watches the screen every frame and records when each milestone appears,
// relative to the app's own Send mark (performance.now()).
function installProbe() {
  const fs = window.__fs;
  const seen = {};
  const at = () => performance.now();
  const isCausal = (v) => ['may_lead_to', 'affects', 'requires', 'amplifies', 'dampens'].includes(v);
  function tick() {
    const s = fs.store.state;
    const live = (n) => n.status !== 'superseded' && n.status !== 'held';
    const nodes = [...s.nodes.values()].filter(live);
    const edges = [...s.edges.values()].filter(live);
    const idea = document.querySelector('[data-testid=idea]');
    if (!seen.ideaVisible && idea && !idea.hidden && idea.textContent.trim()) seen.ideaVisible = at();
    if (!seen.firstChat && document.querySelector('[data-testid=agent-line]:not([data-contribs="0"])')) seen.firstChat = at();
    if (!seen.firstMap && fs.helix) {
      for (const n of nodes) {
        if (n.id === 'idea') continue;
        let q = null;
        try { q = fs.helix.project(n.id); } catch (err) { seen.projectErrors = (seen.projectErrors || 0) + 1; seen.projectError = String(err); }
        if (q?.visible) { seen.firstMap = at(); seen.firstMapId = n.id; break; }
      }
    }
    if (!seen.signal && nodes.some((n) => n.type === 'signal' && n.source?.passage)) seen.signal = at();
    if (!seen.chain) {
      const cons = new Set(nodes.filter((n) => n.type === 'consequence').map((n) => n.id));
      if (edges.some((e) => isCausal(e.verb) && cons.has(e.from) && cons.has(e.to))) seen.chain = at();
    }
    if (!seen.scenarios) {
      const byYear = {};
      for (const n of nodes) if (n.type === 'scenario') byYear[n.year ?? 'none'] = (byYear[n.year ?? 'none'] || 0) + 1;
      if (Object.values(byYear).some((c) => c >= 4)) seen.scenarios = at();
    }
    if (!seen.challenge) {
      const assumptions = new Set(nodes.filter((n) => n.type === 'assumption').map((n) => n.id));
      const hit = nodes.some((n) => n.type === 'assumption' && (n.objections || []).length)
        || edges.some((e) => e.verb === 'contradicts' && assumptions.has(e.to))
        || nodes.some((n) => n.author?.id === 'critic') || edges.some((e) => e.author?.id === 'critic')
        || [...s.nodes.values(), ...s.edges.values()].some((x) => (x.objections || []).length);
      if (hit) seen.challenge = at();
    }
    requestAnimationFrame(tick);
  }
  tick();
  window.__probe = seen;
}

const LEVEL_NAMES = { overview: 'Overview', structure: 'Structure', claims: 'Claims', detail: 'Detail' };
const LEVEL_IDS = Object.keys(LEVEL_NAMES);
const HINTS = { '3d': 'Drag to turn · Scroll to travel in time · Pinch to zoom', '2d': 'Drag to pan · Scroll to travel in time · Pinch to zoom' };

/** Records requestAnimationFrame intervals until stopFrames() (installed in the page). */
function startFrames() {
  window.__frames = []; window.__recording = true;
  let last = 0;
  const rec = (ts) => { if (last) window.__frames.push(ts - last); last = ts; if (window.__recording) requestAnimationFrame(rec); };
  requestAnimationFrame(rec);
}
function stopFrames() {
  window.__recording = false;
  const all = window.__frames.slice();
  const f = all.slice(3); // warm-up: the first frames after the switch include the layout build
  const sorted = [...f].sort((a, b) => a - b);
  const r = (v) => Math.round(v * 10) / 10;
  return { frames: f.length, avg: r(f.reduce((a, b) => a + b, 0) / Math.max(1, f.length)), p95: r(sorted[Math.floor(sorted.length * 0.95)] || 0), max: r(Math.max(0, ...f)), warmup: all.slice(0, 3).map(r) };
}

/** Per-level facts read off the screen and the helix API. */
function levelFacts(ids) {
  const h = window.__fs.helix, s = window.__fs.store.state;
  const folded = (id) => { try { return h.project(id)?.cluster || null; } catch { return 'error'; } };
  const labels = document.querySelectorAll('.hx-label.on').length;
  const cards = document.querySelectorAll('.hx-card.on').length;
  const clusters = document.querySelectorAll('.hx-count.on').length;
  const never = ids.filter((id) => folded(id));
  const sel = s.selection[0];
  return { z: h.getZoom?.().z, level: h.getZoom?.().level, aria: document.querySelector('[data-testid=zoom-level]')?.getAttribute('aria-valuetext'),
    labels, cards, clusters, foldedButShouldNot: never, selectionFolded: sel ? folded(sel) : null,
    selectionVisible: sel ? !!h.project(sel)?.visible : null };
}

/** Every drawn thread ends inside the map and not under the inspector. Returns { count, outside, underCard, toClusters }. */
function threadLandings() {
  const map = document.querySelector('[data-testid=map]').getBoundingClientRect();
  const base = document.querySelector('[data-testid=threads]').getBoundingClientRect();
  const ins = document.querySelector('[data-testid=inspector]');
  const card = ins && !ins.hidden ? ins.getBoundingClientRect() : null;
  const paths = [...document.querySelectorAll('[data-testid=threads] path[data-thread]')];
  let outside = 0, underCard = 0, toClusters = 0;
  for (const p of paths) {
    const nums = (p.getAttribute('d').match(/-?[\d.]+/g) || []).map(Number);
    const x = nums[nums.length - 2] + base.left, y = nums[nums.length - 1] + base.top;
    if (!(x >= map.left - 2 && x <= map.right + 2 && y >= map.top - 2 && y <= map.bottom + 2)) outside++;
    if (card && x > card.left && x < card.right && y > card.top && y < card.bottom) underCard++;
    if ((p.dataset.land || '').startsWith('cl:')) toClusters++;
  }
  return { count: paths.length, outside, underCard, toClusters };
}

async function zoomTour(page, srv, browser, helixKind) {
  const z = report.zoom;
  const zshot = async (name) => {
    const file = path.join(OUT, `e2e-zoom-${name}.png`);
    await page.screenshot({ path: file });
    report.screenshots.push(file);
  };
  const caps = await page.evaluate(() => { const h = window.__fs.helix; return h ? ['setMode', 'setZoom', 'zoomBy', 'zoomToLevel', 'fit', 'getZoom', 'setInsets'].filter((k) => typeof h[k] !== 'function') : ['helix']; });
  if (caps.length) {
    (helixKind === 'stub' ? warn : fail)(`the map cannot switch form or zoom (missing: ${caps.join(', ')}); skipped the zoom tour`);
    z.skipped = caps;
    return;
  }
  step('3D | 2D and the four zoom levels');
  const blur = () => page.evaluate(() => document.activeElement?.blur?.());
  const waitMode = (m) => page.waitForFunction((m) => window.__fs.helix.mode === m
    && document.querySelector(`[data-testid=form-${m}]`)?.getAttribute('aria-checked') === 'true', m, { timeout: 4000 }).then(() => true).catch(() => false);
  const waitLevel = (id, name) => page.waitForFunction(([id, name]) => window.__fs.helix.getZoom().level === id
    && document.querySelector('[data-testid=zoom-level]')?.getAttribute('aria-valuetext') === name, [id, name], { timeout: 4000 }).then(() => true).catch(() => false);
  // Disagreement and preference must survive every level: object to a claim deep in a branch and
  // prefer a scenario first, through the inspector, so the never-folded checks below have teeth.
  z.disagree = await disagree(page);
  if (!z.disagree.contested) fail(`objecting to ${z.disagree.claim} did not mark it contested`);
  if (!z.disagree.preferred) fail(`preferring ${z.disagree.scenario} was not recorded`);
  const protectedIds = await page.evaluate(() => {
    const s = window.__fs.store.state;
    return [...s.nodes.values()].filter((n) => n.status === 'contested' || (n.prefs || []).length).map((n) => n.id);
  });

  // Select an item the way a reader would: its label on the map (else through the store).
  const sel = await page.evaluate(() => {
    const s = window.__fs.store.state;
    const live = [...s.nodes.values()].filter((n) => n.id !== 'idea' && n.status !== 'superseded' && n.status !== 'held' && n.branch === 'main');
    const shown = new Set([...document.querySelectorAll('.hx-label.on[data-id]')].map((e) => e.dataset.id));
    const pick = live.find((n) => n.status === 'contested' && shown.has(n.id)) || live.find((n) => shown.has(n.id) && n.type !== 'scenario') || live[0];
    return pick ? { id: pick.id, labelled: shown.has(pick.id) } : null;
  });
  if (!sel) { fail('nothing to select on the map'); return; }
  if (sel.labelled) await page.click(`.hx-label.on[data-id="${sel.id}"]`).catch(() => page.evaluate((id) => window.__fs.store.setSelection([id]), sel.id));
  else await page.evaluate((id) => window.__fs.store.setSelection([id]), sel.id);
  await page.waitForSelector('[data-testid=inspector]:not([hidden])', { timeout: 3000 }).catch(() => fail('selecting on the map opened no inspector'));
  await sleep(350);
  z.selection = sel.id;
  z.insets = await page.evaluate(() => window.__fs.view.insets);
  if (!z.insets || !(z.insets.right >= 300)) fail(`the inspector did not tell the map what it covers (insets ${JSON.stringify(z.insets)})`);
  const before = await page.evaluate((id) => ({ sel: window.__fs.store.state.selection.slice(), q: window.__fs.helix.project(id), zoom: window.__fs.helix.getZoom() }), sel.id);
  await zshot('3d-selected');

  // 3D -> 2D with the switch, measuring frame pacing through the morph.
  await page.evaluate(startFrames);
  await page.click('[data-testid=form-2d]');
  await sleep(1300);
  z.morphTo2d = await page.evaluate(stopFrames);
  if (!await waitMode('2d')) fail('the map did not switch to 2D');
  if (z.morphTo2d.max > 50) (LIVE ? warn : fail)(`a frame took ${z.morphTo2d.max}ms during the morph to 2D (avg ${z.morphTo2d.avg}ms)`);
  if (z.morphTo2d.frames < 20) warn(`only ${z.morphTo2d.frames} frames during the morph: was it animated?`);
  await sleep(200);
  const after = await page.evaluate((id) => ({
    sel: window.__fs.store.state.selection.slice(), q: window.__fs.helix.project(id), zoom: window.__fs.helix.getZoom(),
    hint: document.querySelector('[data-testid=map-hint]').textContent, url: location.search,
    inspector: !document.querySelector('[data-testid=inspector]').hidden, remembered: localStorage.getItem('fs-view'),
  }), sel.id);
  z.after2d = { hint: after.hint, url: after.url, zoom: after.zoom, selectionProjected: after.q };
  if (after.sel.join() !== before.sel.join()) fail(`the selection changed with the form: ${before.sel} -> ${after.sel}`);
  if (!after.inspector) fail('the inspector closed when the form changed');
  if (!after.q) fail('the selected item has no place in 2D');
  else if (!after.q.visible) warn('the selected item is off screen after the switch to 2D');
  if (after.q?.cluster) fail('the selected item is folded into a cluster in 2D');
  if (before.q && after.q) z.selectionMovedPx = { x: Math.round(after.q.x - before.q.x), y: Math.round(after.q.y - before.q.y) };
  if (after.zoom?.level !== before.zoom?.level) warn(`the zoom level changed with the form (${before.zoom?.level} -> ${after.zoom?.level})`);
  if (after.hint !== HINTS['2d']) fail(`2D hint text is "${after.hint}"`);
  if (!/view=2d/.test(after.url)) fail(`?view=2d missing from the URL after switching (${after.url})`);
  if (after.remembered !== '2d') fail(`the form was not remembered for this person (localStorage fs-view = ${after.remembered})`);
  await sleep(250);
  z.threads2d = await page.evaluate(threadLandings);
  if (!z.threads2d.count) fail('no threads drawn in 2D');
  if (z.threads2d.outside) fail(`${z.threads2d.outside} thread(s) in 2D end outside the map`);
  if (z.threads2d.underCard) fail(`${z.threads2d.underCard} thread(s) in 2D end under the inspector`);
  await zshot('2d-structure');

  // Four levels in 2D, with the number keys.
  z.levels2d = {};
  await blur();
  for (const [i, id] of LEVEL_IDS.entries()) {
    await page.keyboard.press(String(i + 1));
    if (!await waitLevel(id, LEVEL_NAMES[id])) fail(`2D: key ${i + 1} did not reach ${LEVEL_NAMES[id]}`);
    await sleep(700);
    const facts = await page.evaluate(levelFacts, protectedIds);
    facts.threads = await page.evaluate(threadLandings);
    z.levels2d[id] = facts;
    if (facts.foldedButShouldNot.length) fail(`2D ${id}: contested or preferred items folded: ${facts.foldedButShouldNot.join(', ')}`);
    if (facts.selectionFolded) fail(`2D ${id}: the selection is folded`);
    if (facts.threads.outside || facts.threads.underCard) fail(`2D ${id}: ${facts.threads.outside + facts.threads.underCard} thread(s) end outside the map or under the inspector`);
    if (!facts.selectionVisible) warn(`2D ${id}: the selected item is off screen`);
    await zshot(`2d-${i + 1}-${id}`);
    if (id === 'detail') z.cardAction = await cardAction(page);
  }
  // + and − step the continuous zoom; Fit (the button) brings the whole map back
  await page.keyboard.press('2');
  await waitLevel('structure', 'Structure');
  await sleep(400);
  const zs = [await page.evaluate(() => window.__fs.helix.getZoom().z)];
  await page.keyboard.press('+'); await sleep(450);
  zs.push(await page.evaluate(() => window.__fs.helix.getZoom().z));
  await page.keyboard.press('-'); await page.keyboard.press('-'); await sleep(450);
  zs.push(await page.evaluate(() => window.__fs.helix.getZoom().z));
  z.plusMinus = zs.map((v) => Math.round(v * 100) / 100);
  if (!(zs[1] > zs[0] && zs[2] < zs[1])) fail(`+ / − did not zoom in and out (${z.plusMinus.join(' -> ')})`);
  await page.click('[data-testid=zoom-fit]');
  await sleep(600);
  z.afterFit = await page.evaluate(() => window.__fs.helix.getZoom());

  // 2D -> 3D with V; a picture mid-morph.
  await blur();
  await page.evaluate(startFrames);
  await page.keyboard.press('v');
  await sleep(380);
  await zshot('morph-to-3d');
  await sleep(900);
  z.morphTo3d = await page.evaluate(stopFrames); // includes the screenshot stall: reported, not judged
  if (!await waitMode('3d')) fail('V did not switch the map back to 3D');
  const back = await page.evaluate(() => ({ hint: document.querySelector('[data-testid=map-hint]').textContent, url: location.search, sel: window.__fs.store.state.selection.slice() }));
  if (back.hint !== HINTS['3d']) fail(`3D hint text is "${back.hint}"`);
  if (/view=2d/.test(back.url)) fail('?view=2d stayed in the URL after switching back');
  if (back.sel.join() !== before.sel.join()) fail('the selection changed switching back to 3D');

  // Four levels in 3D, clicking the stops on the zoom control.
  z.levels3d = {};
  for (const [i, id] of LEVEL_IDS.entries()) {
    await page.click(`[data-testid=zoom-control] .zc-stop[data-level="${id}"]`, { force: true });
    if (!await waitLevel(id, LEVEL_NAMES[id])) fail(`3D: clicking ${LEVEL_NAMES[id]} did not reach it`);
    await sleep(700);
    const facts = await page.evaluate(levelFacts, protectedIds);
    facts.threads = await page.evaluate(threadLandings);
    z.levels3d[id] = facts;
    if (facts.foldedButShouldNot.length) fail(`3D ${id}: contested or preferred items folded: ${facts.foldedButShouldNot.join(', ')}`);
    if (facts.selectionFolded) fail(`3D ${id}: the selection is folded`);
    if (facts.threads.outside || facts.threads.underCard) fail(`3D ${id}: ${facts.threads.outside + facts.threads.underCard} thread(s) end outside the map or under the inspector`);
    if (!facts.selectionVisible) warn(`3D ${id}: the selected item is off screen`);
    await zshot(`3d-${i + 1}-${id}`);
  }
  // keyboard on the slider: ArrowDown from Detail steps to Claims
  await page.focus('[data-testid=zoom-level]');
  await page.keyboard.press('ArrowDown');
  if (!await waitLevel('claims', 'Claims')) fail('ArrowDown on the zoom slider did not step to Claims');
  await page.keyboard.press('2');
  await waitLevel('structure', 'Structure');
  await blur();

  // A shared link with ?view=2d opens in 2D (and wins over the remembered 3D).
  const session = await page.evaluate(() => window.__fs.store.state.session);
  const p2 = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  p2.on('console', (m) => { if (m.type() === 'error') report.consoleErrors.push(`[?view=2d page] ${m.text()}`); });
  p2.on('pageerror', (e) => report.consoleErrors.push(`[?view=2d page] pageerror: ${e.message}`));
  try {
    await p2.emulateMedia({ reducedMotion: 'reduce' }); // and with reduced motion the switch is instant
    await p2.goto(`${srv.url}/?s=${encodeURIComponent(session)}&view=2d`);
    await p2.waitForFunction(() => window.__fs?.helix?.mode && window.__fs.store.state.nodes.size > 0, null, { timeout: 10000 });
    await sleep(900);
    z.restored = await p2.evaluate(() => ({ mode: window.__fs.helix.mode, checked: document.querySelector('[data-testid=form-2d]')?.getAttribute('aria-checked'), hint: document.querySelector('[data-testid=map-hint]').textContent }));
    if (z.restored.mode !== '2d' || z.restored.checked !== 'true') fail(`?view=2d did not open the map in 2D (${JSON.stringify(z.restored)})`);
    const file = path.join(OUT, 'e2e-zoom-restored-2d.png');
    await p2.screenshot({ path: file }); report.screenshots.push(file);
    await p2.evaluate(() => document.activeElement?.blur?.());
    await p2.keyboard.press('v');
    z.reducedSwitch = await p2.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() =>
      r({ mode: window.__fs.helix.mode, morph: window.__fs.helix._debug?.morph?.() ?? null })))));
    if (z.reducedSwitch.mode !== '3d') fail('V did not switch the reduced-motion page to 3D');
    else if (z.reducedSwitch.morph != null && z.reducedSwitch.morph !== 0) fail(`with reduced motion the switch animated (morph ${z.reducedSwitch.morph} two frames later)`);
  } catch (err) { fail(`?view=2d page: ${err.message.split('\n')[0]}`); }
  await p2.close();

  // leave the map as the rest of the run expects it: 3D, Structure, nothing selected
  await page.evaluate(() => window.__fs.store.setSelection([]));
  await sleep(300);
  z.insetsAfterClose = await page.evaluate(() => window.__fs.view.insets);
  if (z.insetsAfterClose?.right) fail(`closing the inspector left the map inset by ${z.insetsAfterClose.right}px`);
}

/** Object to the deepest claim and prefer a scenario, the way a reader would (the inspector). */
async function disagree(page) {
  const pick = await page.evaluate(() => {
    const s = window.__fs.store.state, P = window.__fs.helix._debug?.places?.();
    const live = (x) => x.branch === 'main' && x.status !== 'superseded' && x.status !== 'held';
    const depth = (id) => P?.get(id)?.depth ?? 0;
    const claim = [...s.nodes.values()].filter((n) => live(n) && n.id !== 'idea' && n.type !== 'scenario').sort((a, b) => depth(b.id) - depth(a.id))[0];
    const scenario = [...s.nodes.values()].filter((n) => live(n) && n.type === 'scenario').at(-1);
    return { claim: claim?.id || null, depth: claim ? depth(claim.id) : null, scenario: scenario?.id || null };
  });
  const open = async (id) => {
    await page.evaluate((id) => window.__fs.store.setSelection([id]), id);
    await page.waitForSelector('[data-testid=inspector]:not([hidden])', { timeout: 3000 });
  };
  if (pick.claim) {
    await open(pick.claim);
    await page.click('[data-testid=ctl-object]');
    await page.fill('[data-testid=form-text]', 'Not here: the bus is free for over-65s.');
    await page.click('[data-testid=form-submit]');
    pick.contested = await page.waitForFunction((id) => window.__fs.store.state.nodes.get(id)?.status === 'contested', pick.claim, { timeout: 4000 }).then(() => true).catch(() => false);
  }
  if (pick.scenario) {
    await open(pick.scenario);
    await page.click('[data-testid=ctl-prefer]');
    pick.preferred = await page.waitForFunction((id) => (window.__fs.store.state.nodes.get(id)?.prefs || []).length > 0, pick.scenario, { timeout: 4000 }).then(() => true).catch(() => false);
  }
  await page.evaluate(() => window.__fs.store.setSelection([]));
  await sleep(400);
  return pick;
}

/** A quick action on a Detail card goes where the inspector's button goes (the frame is caught, not sent). */
async function cardAction(page) {
  const has = await page.$('.hx-card.on [data-act]');
  if (!has) { warn('no quick action on any Detail card'); return null; }
  await page.evaluate(() => {
    const ws = window.__fs.ws; window.__sent = []; window.__send0 = ws.send;
    ws.send = (o) => { if (o.t === 'action' || o.t === 'op') window.__sent.push(o); else window.__send0(o); };
  });
  const btn = await page.evaluate(() => { const b = document.querySelector('.hx-card.on [data-act]'); return { kind: b.dataset.act, id: b.dataset.id }; });
  await page.click(`.hx-card.on [data-act="${btn.kind}"][data-id="${btn.id}"]`);
  await sleep(300);
  const res = await page.evaluate(() => {
    window.__fs.ws.send = window.__send0;
    return { sent: window.__sent, form: !!document.querySelector('[data-testid=inspector] [data-testid=inspector-form]') };
  });
  const routed = res.sent.some((o) => (o.t === 'action' && o.kind === btn.kind && (o.target === btn.id)) || (o.t === 'op' && o.op?.id === btn.id)) || (btn.kind === 'compare' && res.form);
  if (!routed) fail(`the card's ${btn.kind} action was not routed (${JSON.stringify(res)})`);
  return { ...btn, routed, sent: res.sent.map((o) => o.t + ':' + (o.kind || o.op?.type)) };
}

async function main() {
  fs.mkdirSync(OUT, { recursive: true });
  step(`starting server (${report.mode})`);
  const srv = await startServer();
  report.url = srv.url;
  const browser = await chromium.launch({ headless: !flag('headed') });
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  page.on('console', (m) => {
    if (m.type() !== 'error') return;
    const text = m.text();
    // A missing or half-built helix falls back to the stub on purpose: its 404s are judged after the run.
    const url = m.location()?.url || '';
    if (/Failed to load resource.*404/.test(text) && /\/helix(\.js$|\/)/.test(url)) { helix404.push(url); return; }
    report.consoleErrors.push(text);
  });
  const helix404 = [];
  page.on('pageerror', (e) => report.consoleErrors.push(`pageerror: ${e.message}`));
  let n = 0;
  const shot = async (name) => {
    const file = path.join(OUT, `e2e-${String(++n).padStart(2, '0')}-${name}.png`);
    await page.screenshot({ path: file });
    report.screenshots.push(file);
  };

  try {
    const helixOpt = opt('helix', '');
    await page.goto(`${srv.url}/${helixOpt ? `?helix=${helixOpt}` : ''}`);
    await page.waitForFunction(() => window.__fs?.store.state.connection === 'open' && window.__fs.store.state.session, null, { timeout: 10000 });
    await page.waitForFunction(() => window.__fs.helix, null, { timeout: 10000 }).catch(() => fail('helix did not load'));
    report.helix = await page.evaluate(() => window.__fs.helix?.kind || null);
    if (report.helix === 'stub') warn('public/helix.js not available: ran with the 2D stub');
    await page.evaluate(() => document.fonts?.ready);
    await shot('empty');

    // ---- the first minute ------------------------------------------------------------------------
    step('sending the question');
    await page.evaluate(installProbe);
    await page.fill('[data-testid=composer-input]', QUESTION);
    await page.click('[data-testid=send]');
    const t0 = await page.evaluate(() => window.__fs.marks.sent);
    await page.waitForFunction(() => window.__probe.ideaVisible, null, { timeout: 5000 }).catch(() => fail('idea never became visible'));
    await shot('idea');
    const firstTimeout = LIVE ? 30000 : 15000;
    await page.waitForFunction(() => window.__probe.firstChat && window.__probe.firstMap, null, { timeout: firstTimeout })
      .catch(() => fail(`no first contribution in chat and on the map within ${firstTimeout / 1000}s`));
    await shot('first-contribution');

    step('waiting for the first draft');
    const done = await page.waitForFunction(() => { const p = window.__probe; return p.signal && p.chain && p.scenarios && p.challenge; }, null, { timeout: DRAFT_TIMEOUT })
      .then(() => true).catch(() => false);
    await sleep(LIVE ? 500 : 1500); // let the stream settle for the picture
    const probe = await page.evaluate(() => ({ ...window.__probe }));
    const rel = (v) => (v == null ? null : Math.round(v - t0));
    report.timings = {
      ideaVisibleMs: rel(probe.ideaVisible),
      firstContributionChatMs: rel(probe.firstChat),
      firstContributionMapMs: rel(probe.firstMap),
    };
    report.milestones = {
      signalWithPassageMs: rel(probe.signal), chainOfTwoConsequencesMs: rel(probe.chain),
      fourScenariosMs: rel(probe.scenarios), challengeMs: rel(probe.challenge),
    };
    const missing = Object.entries(report.milestones).filter(([, v]) => v == null).map(([k]) => k);
    report.timings.firstDraftMs = missing.length ? null : Math.max(...Object.values(report.milestones));
    report.serverMetrics = await page.evaluate(() => window.__fs.store.state.metrics);
    if (probe.projectErrors) fail(`helix.project threw ${probe.projectErrors} times: ${probe.projectError}`);
    if (!probe.firstMap) report.projectSample = await page.evaluate(() => [...window.__fs.store.state.nodes.keys()].slice(0, 5).map((id) => [id, window.__fs.helix.project(id)]));
    if (!done) (LIVE ? warn : fail)(`first draft incomplete after ${DRAFT_TIMEOUT / 1000}s; missing: ${missing.join(', ')}`);
    if (report.timings.ideaVisibleMs != null && report.timings.ideaVisibleMs > 200) warn(`idea took ${report.timings.ideaVisibleMs}ms to appear`);
    await page.evaluate(() => { const c = document.querySelector('[data-testid=chat-scroll]'); c.scrollTop = 0; });
    await shot('draft');

    // ---- one map, two forms, four levels ------------------------------------------------------------
    await zoomTour(page, srv, browser, report.helix);

    // ---- reading: Outline ------------------------------------------------------------------------
    step('opening the outline');
    await page.click('[data-testid=outline-toggle]');
    await page.waitForSelector('[data-testid=outline] [data-testid=outline-item]');
    report.counts.outlineItems = await page.locator('[data-testid=outline-item]').count();
    await sleep(450);
    await shot('outline');

    await page.click('[data-testid=outline-toggle]'); // close it again
    await page.waitForSelector('[data-testid=outline]', { state: 'detached' });

    // ---- a participant brings a link into the chat ---------------------------------------------------
    const link = await page.evaluate(() => {
      const s = window.__fs.store.state;
      const live = (x) => x.branch === 'main' && x.status !== 'superseded' && x.status !== 'held';
      const causal = [...s.edges.values()].filter((e) => live(e) && ['may_lead_to', 'affects', 'requires', 'amplifies', 'dampens'].includes(e.verb));
      const e = causal.find((x) => x.from === 'idea' && (x.assumptions || []).length) || causal.find((x) => (x.assumptions || []).length) || causal[0];
      return e ? e.id : null;
    });
    if (link) {
      step(`bringing link ${link} into the chat`);
      await page.click('[data-testid=outline-toggle]');
      await page.click(`[data-testid=outline-edge][data-id="${link}"] .verb`);
      await page.waitForSelector('[data-testid=chip]');
      const before = await page.locator('[data-testid=orchestrator-message], [data-testid=agent-line]').count();
      const onSelBefore = await page.locator('[data-testid=person-message].on-sel').count(); // the objection made earlier is one
      await page.fill('[data-testid=composer-input]', 'Our local branch has a sewing machine. The drill is two buses away.');
      await page.click('[data-testid=send]');
      const label = await page.waitForFunction((n) => {
        const els = document.querySelectorAll('[data-testid=person-message].on-sel .lbl');
        return els.length > n && els[els.length - 1].textContent;
      }, onSelBefore, { timeout: 3000 }).then((h) => h.jsonValue()).catch(() => null);
      if (!label || !/on a link/.test(label)) fail(`participant message did not carry the link (label: ${label})`);
      report.onALink = { link, label };
      // Reading at your own pace: scroll up while the reply streams in; the chat must stay put.
      await page.evaluate(() => { const c = document.querySelector('[data-testid=chat-scroll]'); c.scrollTop = 0; c.dispatchEvent(new Event('scroll')); });
      await page.waitForFunction((n) => document.querySelectorAll('[data-testid=orchestrator-message], [data-testid=agent-line]').length > n, before, { timeout: LIVE ? 20000 : 8000 })
        .then(() => { report.onALink.replied = true; }).catch(() => warn('no reply to the message on a link'));
      await sleep(LIVE ? 3000 : 1500);
      report.reading = await page.evaluate(() => ({
        scrollTop: document.querySelector('[data-testid=chat-scroll]').scrollTop,
        newBelowShown: !document.querySelector('[data-testid=new-below]').hidden,
      }));
      if (report.reading.scrollTop !== 0) fail(`new lines moved the chat scroll to ${report.reading.scrollTop}`);
      if (!report.reading.newBelowShown) warn('no "New below" pill after new lines arrived off-screen');
      await shot('reading-scrolled-up');
      await page.click('[data-testid=new-below]').catch(() => {});
      await sleep(600);
      await shot('on-a-link');
    } else warn('no causal link to bring into the chat');

    // ---- Compare -----------------------------------------------------------------------------------
    const target = await page.evaluate(() => {
      const s = window.__fs.store.state;
      const live = (x) => x.branch === 'main' && x.status !== 'superseded' && x.status !== 'held';
      const named = (x) => (x.assumptions || []).some((a) => s.nodes.get(a)?.type === 'assumption' && s.nodes.get(a).branch === 'main');
      const e = [...s.edges.values()].find((x) => live(x) && x.status === 'contested' && named(x));
      if (e) return { kind: 'edge', id: e.id };
      const a = [...s.nodes.values()].find((x) => live(x) && x.type === 'assumption'
        && [...s.edges.values()].some((y) => (y.assumptions || []).includes(x.id)));
      if (a) return { kind: 'node', id: a.id };
      const any = [...s.nodes.values()].find((x) => live(x) && x.type === 'assumption');
      return any ? { kind: 'node', id: any.id } : null;
    });
    if (!target) throw new Error('nothing to compare: no contested link and no assumption on the map');
    report.compare.target = target;
    step(`selecting ${target.kind} ${target.id}`);
    await page.click('[data-testid=outline-toggle]');
    await page.waitForSelector('[data-testid=outline] [data-testid=outline-item]');
    if (target.kind === 'node') await page.click(`[data-testid=outline-item][data-id="${target.id}"] > button`);
    else await page.click(`[data-testid=outline-edge][data-id="${target.id}"] .verb`);
    await page.waitForSelector('[data-testid=inspector]:not([hidden])');
    await sleep(400);
    await shot('inspector');

    step('running Compare');
    await page.click('[data-testid=inspector] [data-testid=ctl-compare]');
    await page.fill('[data-testid=inspector] [data-testid=form-replacement]', REPLACEMENT);
    const tc = await page.evaluate(() => performance.now());
    await page.click('[data-testid=inspector] [data-testid=form-submit]');
    await page.waitForSelector('[data-testid=compare-view]', { timeout: 10000 });
    const groupsAt = await page.waitForFunction(() => {
      const v = document.querySelector('[data-testid=compare-view]');
      return v && ['holds', 'review', 'fails'].every((k) => v.querySelector(`[data-testid=compare-${k}]`))
        && v.querySelectorAll('[data-testid=compare-card]').length > 0 && performance.now();
    }, null, { timeout: 10000 }).then((h) => h.jsonValue()).catch(() => null);
    if (!groupsAt) fail('Compare did not show the three groups');
    const regenAt = await page.waitForFunction(() => document.querySelector('[data-testid=compare-regenerated] [data-testid=compare-card]') && performance.now(),
      null, { timeout: LIVE ? 20000 : 10000 }).then((h) => h.jsonValue()).catch(() => null);
    await page.waitForFunction(() => document.querySelector('[data-testid=compare-view]')?.dataset.state === 'ready', null, { timeout: LIVE ? 30000 : 10000 })
      .catch(() => warn('Compare never reported ready'));
    report.compare.groupsMs = groupsAt ? Math.round(groupsAt - tc) : null;
    report.compare.firstRegeneratedMs = regenAt ? Math.round(regenAt - tc) : null;
    if (!regenAt) (LIVE ? warn : fail)('no regenerated item arrived in Compare');
    report.compare.groups = await page.evaluate(() => Object.fromEntries(['holds', 'review', 'fails', 'regenerated'].map((k) =>
      [k, document.querySelectorAll(`[data-testid=compare-${k}] [data-testid=compare-card]`).length])));
    await shot('compare');

    step('keeping both');
    const branch = await page.evaluate(() => window.__fs.store.state.compares.size ? [...window.__fs.store.state.compares.keys()].pop() : null);
    report.compare.branch = branch;
    await page.click('[data-testid=keep-both]');
    const kept = await page.waitForFunction((b) => window.__fs.store.state.branches.get(b)?.resolved === 'both', branch, { timeout: 8000 })
      .then(() => true).catch(() => false);
    if (!kept) fail('keep both was not confirmed by the server');
    report.compare.kept = kept;
    report.compare.originalStillLive = await page.evaluate((id) => {
      const s = window.__fs.store.state; const x = s.nodes.get(id) || s.edges.get(id);
      return !!x && x.status !== 'superseded';
    }, target.id);
    if (!report.compare.originalStillLive) fail('keep both hid the original');
    await shot('kept-both');
    await page.click('[data-testid=compare-close]');
    await page.waitForSelector('[data-testid=compare-view]', { state: 'detached' });
    const selAfter = await page.evaluate(() => window.__fs.store.state.selection);
    if (!selAfter.includes(target.id)) warn('selection changed while comparing');
    await shot('back-to-helix');

    // ---- people steer: Pause -----------------------------------------------------------------------
    step('pause and resume');
    await page.click('[data-testid=pause]');
    report.pause.paused = await page.waitForFunction(() => window.__fs.store.state.settings.paused === true && document.querySelector('[data-testid=pause]').getAttribute('aria-pressed') === 'true', null, { timeout: 4000 })
      .then(() => true).catch(() => false);
    const agentItems = () => page.evaluate(() => {
      const s = window.__fs.store.state;
      return [...s.nodes.values(), ...s.edges.values()].filter((x) => x.author?.kind === 'agent').length;
    });
    const before = await agentItems();
    await sleep(1200);
    report.pause.agentItemsAddedWhilePaused = (await agentItems()) - before;
    if (report.pause.agentItemsAddedWhilePaused > 0) fail('agents kept adding items while paused');
    await page.click('[data-testid=pause]');
    report.pause.resumed = await page.waitForFunction(() => window.__fs.store.state.settings.paused === false, null, { timeout: 4000 })
      .then(() => true).catch(() => false);
    if (!report.pause.paused || !report.pause.resumed) fail('pause/resume did not round-trip');

    report.counts = {
      ...report.counts,
      ...(await page.evaluate(() => {
        const s = window.__fs.store.state;
        return { nodes: s.nodes.size, edges: s.edges.size, messages: s.messages.length, threadsDrawn: window.__fs.threads.count() };
      })),
    };
  } catch (err) {
    fail(`run aborted: ${err.message.split('\n')[0]}`);
    try { await shot('failure'); } catch { /* page gone */ }
  } finally {
    if (helix404.length) (report.helix === 'stub' ? warn : fail)(`helix module(s) missing: ${helix404.join(', ')}`);
    if (report.consoleErrors.length) fail(`${report.consoleErrors.length} console error(s)`);
    report.ok = report.failures.length === 0;
    await browser.close();
    if (!report.ok) report.serverLogTail = srv.log.join('').split('\n').slice(-30);
    if (!flag('keep-server')) {
      const exited = new Promise((r) => srv.child.once('exit', r));
      srv.child.kill('SIGTERM');
      await Promise.race([exited, sleep(3000)]);
      try { fs.rmSync(srv.dataDir, { recursive: true, force: true }); } catch { /* best effort */ }
    }
  }
  fs.writeFileSync(path.join(OUT, `e2e-report-${report.mode}.json`), JSON.stringify(report, null, 2));
  console.log(JSON.stringify(report, null, 2));
  process.exit(report.ok ? 0 : 1);
}

main().catch((err) => { console.error(err); process.exit(1); });
