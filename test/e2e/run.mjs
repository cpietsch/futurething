#!/usr/bin/env node
// End-to-end run of the first minute, in a real browser.
//   npm run e2e           mock LLM (FS_MOCK=1), deterministic, fails on any missing milestone
//   npm run e2e:live      real Fireworks calls (NODE_USE_ENV_PROXY=1); draft milestones only warn
// Options: --live, --headed, --keep-server, --timeout=<ms for the draft>
// Starts server/index.js on a free port, types the library-of-things question, measures the
// milestones from the concept on screen, steps through the four semantic zoom levels on the
// Three.js layered graph (selection, threads, Detail card actions, +/−/Fit), runs Compare on
// the contested link (or an assumption), keeps both, checks the console stays clean,
// screenshots each step into test-results/ and prints a JSON report. Exit code 1 on failure.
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

const report = { ok: false, mode: LIVE ? 'live' : 'mock', url: null, timings: {}, milestones: {}, zoom: {}, compare: {}, pause: {}, counts: {}, consoleErrors: [], failures: [], warnings: [], screenshots: [] };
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
  delete env.FS_PASSCODE; // from .env; the passcode screen has its own test (gate.mjs)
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
    if (!seen.firstMap && fs.graph) {
      for (const n of nodes) {
        if (n.id === 'idea') continue;
        let q = null;
        try { q = fs.graph.project(n.id); } catch (err) { seen.projectErrors = (seen.projectErrors || 0) + 1; seen.projectError = String(err); }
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

/** Per-level facts read off the screen and the graph API. */
function levelFacts(ids) {
  const g = window.__fs.graph, s = window.__fs.store.state;
  const folded = (id) => { try { return g.project(id)?.cluster || null; } catch { return 'error'; } };
  const labels = document.querySelectorAll('.gx-label.on').length;
  const cards = document.querySelectorAll('.gx-card.on').length;
  const clusters = document.querySelectorAll('.gx-count.on, .gx-label.on .gx-more').length;
  const never = ids.filter((id) => folded(id));
  const sel = s.selection[0];
  return { z: g.getZoom?.().z, level: g.getZoom?.().level, aria: document.querySelector('[data-testid=zoom-level]')?.getAttribute('aria-valuetext'),
    labels, cards, clusters, foldedButShouldNot: never, selectionFolded: sel ? folded(sel) : null,
    selectionVisible: sel ? !!g.project(sel)?.visible : null };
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

async function zoomTour(page) {
  const z = report.zoom;
  const zshot = async (name) => {
    const file = path.join(OUT, `e2e-zoom-${name}.png`);
    await page.screenshot({ path: file });
    report.screenshots.push(file);
  };
  const caps = await page.evaluate(() => { const g = window.__fs.graph; return g ? ['setZoom', 'zoomBy', 'zoomToLevel', 'fit', 'getZoom', 'setInsets'].filter((k) => typeof g[k] !== 'function') : ['graph']; });
  if (caps.length) {
    fail(`the graph cannot zoom (missing: ${caps.join(', ')}); skipped the zoom tour`);
    z.skipped = caps;
    return;
  }
  step('Helix | Graph toggle and four semantic zoom levels');
  const blur = () => page.evaluate(() => document.activeElement?.blur?.());
  const waitLevel = (id, name) => page.waitForFunction(([id, name]) => window.__fs.graph.getZoom().level === id
    && document.querySelector('[data-testid=zoom-level]')?.getAttribute('aria-valuetext') === name, [id, name], { timeout: 4000 }).then(() => true).catch(() => false);
  const waitView = (mode) => page.waitForFunction((m) => window.__fs.graph.mode === m
    && document.querySelector(`[data-testid=view-${m}]`)?.getAttribute('aria-checked') === 'true', mode, { timeout: 4000 }).then(() => true).catch(() => false);

  if (!await waitView('helix')) fail('initial view was not Helix');

  z.disagree = await disagree(page);
  if (!z.disagree.contested) fail(`objecting to ${z.disagree.claim} did not mark it contested`);
  if (!z.disagree.preferred) fail(`preferring ${z.disagree.scenario} was not recorded`);
  const protectedIds = await page.evaluate(() => {
    const s = window.__fs.store.state;
    return [...s.nodes.values()].filter((n) => n.status === 'contested' || (n.prefs || []).length).map((n) => n.id);
  });

  const sel = await page.evaluate(() => {
    const s = window.__fs.store.state;
    const live = [...s.nodes.values()].filter((n) => n.id !== 'idea' && n.status !== 'superseded' && n.status !== 'held' && n.branch === 'main');
    const shown = new Set([...document.querySelectorAll('.gx-label.on[data-id]')].map((e) => e.dataset.id));
    const pick = live.find((n) => n.status === 'contested' && shown.has(n.id)) || live.find((n) => shown.has(n.id) && n.type !== 'scenario') || live[0];
    return pick ? { id: pick.id, labelled: shown.has(pick.id) } : null;
  });
  if (!sel) { fail('nothing to select on the graph'); return; }
  if (sel.labelled) await page.click(`.gx-label.on[data-id="${sel.id}"]`).catch(() => page.evaluate((id) => window.__fs.store.setSelection([id]), sel.id));
  else await page.evaluate((id) => window.__fs.store.setSelection([id]), sel.id);
  await page.waitForSelector('[data-testid=inspector]:not([hidden])', { timeout: 3000 }).catch(() => fail('selecting on the graph opened no inspector'));
  await sleep(350);
  z.selection = sel.id;
  z.insets = await page.evaluate(() => window.__fs.view.insets);
  if (!z.insets || !(z.insets.right >= 300)) fail(`the inspector did not tell the graph what it covers (insets ${JSON.stringify(z.insets)})`);
  await zshot('selected');

  // Switch Helix -> Graph via toolbar toggle and verify state, URL, localStorage, threads.
  await page.click('[data-testid=view-graph]');
  await sleep(900);
  if (!await waitView('graph')) fail('clicking Graph did not switch to Graph view');
  const gInfo = await page.evaluate(() => ({
    url: location.search,
    stored: localStorage.getItem('ft-view'),
    inspector: !document.querySelector('[data-testid=inspector]').hidden,
  }));
  if (!/view=graph/.test(gInfo.url)) fail(`?view=graph missing after switching (${gInfo.url})`);
  if (gInfo.stored !== 'graph') fail(`ft-view localStorage was ${gInfo.stored}, expected graph`);
  if (!gInfo.inspector) fail('inspector closed switching from Helix to Graph');
  await zshot('graph');

  z.threads = await page.evaluate(threadLandings);
  if (!z.threads.count) warn('no threads drawn in Graph');
  if (z.threads.outside) fail(`${z.threads.outside} thread(s) end outside the map`);
  if (z.threads.underCard) fail(`${z.threads.underCard} thread(s) end under the inspector`);

  // Step through all four zoom levels with number keys 1-4.
  z.levels = {};
  await blur();
  for (const [i, id] of LEVEL_IDS.entries()) {
    await page.keyboard.press(String(i + 1));
    if (!await waitLevel(id, LEVEL_NAMES[id])) fail(`key ${i + 1} did not reach ${LEVEL_NAMES[id]}`);
    await sleep(650);
    const facts = await page.evaluate(levelFacts, protectedIds);
    facts.threads = await page.evaluate(threadLandings);
    z.levels[id] = facts;
    if (facts.foldedButShouldNot.length) fail(`${id}: contested or preferred items folded: ${facts.foldedButShouldNot.join(', ')}`);
    if (facts.selectionFolded) fail(`${id}: the selection is folded`);
    if (facts.threads.outside || facts.threads.underCard) fail(`${id}: ${facts.threads.outside + facts.threads.underCard} thread(s) end outside the map or under the inspector`);
    if (!facts.selectionVisible) warn(`${id}: the selected item is off screen`);
    await zshot(`${i + 1}-${id}`);
    if (id === 'detail') z.cardAction = await cardAction(page);
  }

  // + and − step the continuous zoom; Fit brings the whole graph back.
  await page.keyboard.press('2');
  await waitLevel('structure', 'Structure');
  await sleep(400);
  const zs = [await page.evaluate(() => window.__fs.graph.getZoom().z)];
  await page.keyboard.press('+'); await sleep(450);
  zs.push(await page.evaluate(() => window.__fs.graph.getZoom().z));
  await page.keyboard.press('-'); await page.keyboard.press('-'); await sleep(450);
  zs.push(await page.evaluate(() => window.__fs.graph.getZoom().z));
  z.plusMinus = zs.map((v) => Math.round(v * 100) / 100);
  if (!(zs[1] > zs[0] && zs[2] < zs[1])) fail(`+ / − did not zoom in and out (${z.plusMinus.join(' -> ')})`);
  await page.click('[data-testid=zoom-fit]');
  await sleep(600);
  z.afterFit = await page.evaluate(() => window.__fs.graph.getZoom());

  // Switch back to Helix using V shortcut.
  await blur();
  await page.keyboard.press('v');
  await sleep(900);
  if (!await waitView('helix')) fail('pressing V did not switch back to Helix view');
  const hUrl = await page.evaluate(() => location.search);
  if (/view=graph/.test(hUrl)) fail(`?view=graph remained in URL after switching back to Helix (${hUrl})`);
  await zshot('helix');

  // Keyboard on the zoom slider: ArrowUp steps up one level.
  await page.focus('[data-testid=zoom-level]');
  const curLevel = await page.evaluate(() => window.__fs.graph.getZoom().level);
  const curIdx = LEVEL_IDS.indexOf(curLevel);
  if (curIdx >= 0 && curIdx < LEVEL_IDS.length - 1) {
    await page.keyboard.press('ArrowUp');
    const nextId = LEVEL_IDS[curIdx + 1];
    if (!await waitLevel(nextId, LEVEL_NAMES[nextId])) fail(`ArrowUp on zoom slider did not step to ${LEVEL_NAMES[nextId]}`);
  }
  await page.keyboard.press('2');
  await waitLevel('structure', 'Structure');
  await blur();

  await page.evaluate(() => window.__fs.store.setSelection([]));
  await sleep(300);
  z.insetsAfterClose = await page.evaluate(() => window.__fs.view.insets);
  if (z.insetsAfterClose?.right) fail(`closing the inspector left the graph inset by ${z.insetsAfterClose.right}px`);
}

/** A count shows what it holds and folds it again, Tab leaves the map, and a phone opens on names one can read. */
async function readingTour(page, browser) {
  step('groups, keyboard and phone');
  const z = report.zoom;
  await page.click('[data-testid=zoom-fit]');
  await page.click('.zc-stop[data-level=overview]');
  await sleep(900);
  const group = await page.evaluate(() => {
    const e = document.querySelector('.gx-label.on .gx-more, .gx-count.on');
    return e ? { id: e.dataset.cluster, text: e.textContent } : null;
  });
  if (!group) fail('no count of folded items at Overview');
  else {
    const pill = `.gx-label.on .gx-more[data-cluster="${group.id}"], .gx-count.on[data-cluster="${group.id}"]`;
    const seen = () => page.evaluate((sel) => ({ level: window.__fs.graph.getZoom().level, text: document.querySelector(sel)?.textContent, names: [...document.querySelectorAll('.gx-label.on[data-id]')].map((e) => e.dataset.id) }), pill);
    const before = await seen();
    await page.click(pill);
    await sleep(1100);
    const open = await seen();
    await page.click(pill);
    await sleep(700);
    const shut = await seen();
    z.group = { ...group, open: open.text, newNames: open.names.filter((id) => !before.names.includes(id)).length };
    if (open.level !== 'overview') fail(`opening a group changed the reading level to ${open.level}`);
    if (open.text !== group.text.replace('+', '\u2212')) fail(`the count of an open group reads ${open.text}, not how to fold it`);
    if (!z.group.newNames) fail('opening a group named none of its items');
    if (shut.text !== group.text) fail(`the group did not fold again (${shut.text})`);
  }

  await page.focus('.gx-root canvas');
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Tab');
  if (await page.evaluate(() => document.activeElement?.tagName === 'CANVAS')) fail('Tab did not leave the map');

  const phone = await browser.newContext({ viewport: { width: 390, height: 664 }, hasTouch: true, isMobile: true, deviceScaleFactor: 2 });
  const small = await phone.newPage();
  await small.goto(page.url());
  await small.waitForFunction(() => window.__fs?.graph && window.__fs.store.state.nodes.size > 10, null, { timeout: 10000 });
  await small.click('[data-testid=pane-map]');
  await sleep(1500);
  z.phone = await small.evaluate(() => {
    const map = document.querySelector('[data-testid=map]').getBoundingClientRect(), s = window.__fs.store.state, g = window.__fs.graph;
    const names = [...document.querySelectorAll('.gx-label.on[data-id]')].map((e) => ({ id: e.dataset.id, r: e.getBoundingClientRect() }));
    const xs = [...s.nodes.keys()].map((id) => g.project(id)).filter(Boolean).map((q) => q.x);
    return { names: names.length, question: names.some((n) => n.id === 'idea'), cut: names.filter((n) => n.r.left < map.left || n.r.right > map.right).length, leftmost: Math.round(Math.min(...xs)), scenarios: names.filter((n) => s.nodes.get(n.id)?.type === 'scenario').length };
  });
  const file = path.join(OUT, 'e2e-phone.png');
  await small.screenshot({ path: file });
  report.screenshots.push(file);
  await phone.close();
  if (!z.phone.question || z.phone.names < 5 || z.phone.scenarios < 4) fail(`the phone opens on ${z.phone.names} names, ${z.phone.scenarios} of them scenarios${z.phone.question ? '' : ', without the question'}`);
  if (z.phone.cut || z.phone.leftmost < 4) fail(`on the phone ${z.phone.cut} names run off the map and the leftmost mark stands at ${z.phone.leftmost}px`);
}

/** Object to the deepest claim and prefer a scenario, the way a reader would (the inspector). */
async function disagree(page) {
  const pick = await page.evaluate(() => {
    const s = window.__fs.store.state, P = window.__fs.graph._debug?.places?.();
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
  const has = await page.$('.gx-card.on [data-act]');
  if (!has) { warn('no quick action on any Detail card'); return null; }
  await page.evaluate(() => {
    const ws = window.__fs.ws; window.__sent = []; window.__send0 = ws.send;
    ws.send = (o) => { if (o.t === 'action' || o.t === 'op') window.__sent.push(o); else window.__send0(o); };
  });
  const btn = await page.evaluate(() => { const b = document.querySelector('.gx-card.on [data-act]'); return { kind: b.dataset.act, id: b.dataset.id }; });
  await page.click(`.gx-card.on [data-act="${btn.kind}"][data-id="${btn.id}"]`);
  await sleep(300);
  const res = await page.evaluate(() => {
    window.__fs.ws.send = window.__send0;
    return { sent: window.__sent, form: !!document.querySelector('[data-testid=inspector] [data-testid=inspector-form]') };
  });
  const routed = res.sent.some((o) => (o.t === 'action' && o.kind === btn.kind && (o.target === btn.id)) || (o.t === 'op' && o.op?.id === btn.id)) || (btn.kind === 'compare' && res.form);
  if (!routed) fail(`the card's ${btn.kind} action was not routed (${JSON.stringify(res)})`);
  return { ...btn, routed, sent: res.sent.map((o) => o.t + ':' + (o.kind || o.op?.type)) };
}

/** Pick an item or a link in the Outline, the way a reader would: an item's links are folded until opened. */
async function pickInOutline(page, id) {
  if (!await page.locator('[data-testid=outline]').count()) await page.click('[data-testid=outline-toggle]');
  await page.waitForSelector('[data-testid=outline] [data-testid=outline-item]');
  const edge = page.locator(`[data-testid=outline-edge][data-id="${id}"]`);
  if (!await edge.count()) return page.click(`[data-testid=outline-item][data-id="${id}"] [data-testid=outline-open]`);
  if (!await edge.isVisible()) await page.locator('[data-testid=outline-item]', { has: edge }).locator('[data-testid=outline-links]').click();
  await edge.locator('.verb').click();
}

/** The card and the panels: mistakes can be undone, the keyboard keeps its place, a phone's Back closes a panel. */
async function panels(page, browser, branch) {
  const has = (sel) => page.locator(sel).count().then((n) => n > 0);
  const status = (id) => page.evaluate((id) => (window.__fs.store.item(id) || {}).status, id);
  const until = (fn, arg, ms = 4000) => page.waitForFunction(fn, arg, { timeout: ms }).then(() => true).catch(() => false);
  const id = await page.evaluate(() => {
    const s = window.__fs.store.state;
    return [...s.nodes.values()].find((n) => n.branch === 'main' && n.type === 'consequence' && n.status === 'proposed')?.id;
  });
  if (!id) { warn('no claim to try the card on'); return; }

  // Remove, Undo; Remove, and put it back from the Outline.
  await page.evaluate((id) => window.__fs.store.setSelection([id]), id);
  await page.click('[data-testid=ctl-more]');
  await page.click('[data-testid=ctl-remove]');
  if (!await until((id) => window.__fs.store.item(id).status === 'superseded', id)) fail('Remove from map did not remove the item');
  await page.click('[data-testid=notice-action]');
  if (!await until((id) => window.__fs.store.item(id).status !== 'superseded', id)) fail('Undo did not bring the item back');
  await page.click('[data-testid=ctl-more]');
  await page.click('[data-testid=ctl-remove]');
  await until((id) => window.__fs.store.item(id).status === 'superseded', id);
  await page.click('[data-testid=outline-toggle]');
  await page.click(`[data-testid=outline-restore][data-key="restore:${id}"]`);
  if (!await until((id) => window.__fs.store.item(id).status !== 'superseded', id)) fail(`Put back on the map did not restore the item (${await status(id)})`);

  // The keyboard goes into the card and comes back to the row it left.
  await page.focus(`[data-testid=outline-item][data-id="${id}"] [data-testid=outline-open]`);
  await page.keyboard.press('Enter');
  if (!await until(() => document.querySelector('[data-testid=inspector]').contains(document.activeElement))) fail('opening an item with the keyboard did not move the focus to its card');
  await page.keyboard.press('Escape');
  if (!await until((id) => document.activeElement?.dataset.key === id, id)) fail('closing the card did not bring the focus back to its row');
  await page.keyboard.press('Escape');
  if (await has('[data-testid=outline]')) fail('Escape did not close the Outline');

  // On a phone: the comparison closed before a reload can be opened again, and Back closes a panel.
  const phone = await browser.newContext({ viewport: { width: 390, height: 700 }, hasTouch: true, isMobile: true });
  const p = await phone.newPage();
  p.on('pageerror', (e) => report.consoleErrors.push(`pageerror (phone): ${e.message}`));
  await p.goto(page.url());
  await p.waitForFunction(() => window.__fs?.store.state.nodes.size > 5 && window.__fs.graph, null, { timeout: 10000 });
  await p.evaluate((b) => window.__fs.openCompare(b), branch);
  await p.waitForSelector('[data-testid=compare-regenerated] [data-testid=compare-card]', { timeout: 4000 }).catch(() => fail('a comparison opened after a reload lost the claims written for the change'));
  await p.goBack();
  await p.waitForSelector('[data-testid=compare-view]', { state: 'detached', timeout: 4000 }).catch(() => fail('Back did not close Compare'));
  if (!await p.evaluate(() => !!window.__fs)) fail('Back left the page');
  // The actions of the card stay in view above the switch, however much there is to read.
  await p.evaluate((id) => window.__fs.store.setSelection([id]), id);
  await p.waitForSelector('[data-testid=inspector]:not([hidden])');
  const fits = await p.evaluate(() => { const b = document.querySelector('[data-testid=ctl-object]').getBoundingClientRect(); return b.height > 0 && b.bottom <= document.querySelector('[data-testid=pane-switch]').getBoundingClientRect().top; });
  if (!fits) fail('on a phone the actions of the card are out of view');
  await phone.close();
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
    report.consoleErrors.push(m.text());
  });
  page.on('pageerror', (e) => report.consoleErrors.push(`pageerror: ${e.message}`));
  let n = 0;
  const shot = async (name) => {
    const file = path.join(OUT, `e2e-${String(++n).padStart(2, '0')}-${name}.png`);
    await page.screenshot({ path: file });
    report.screenshots.push(file);
  };

  const mapCounts = () => page.evaluate(() => {
    const s = window.__fs.store.state;
    return { nodes: s.nodes.size, edges: s.edges.size, messages: s.messages.length, threadsDrawn: window.__fs.threads.count() };
  });

  try {
    await page.goto(`${srv.url}/`);
    await page.waitForFunction(() => window.__fs?.store.state.connection === 'open' && window.__fs.store.state.session, null, { timeout: 10000 });
    await page.waitForFunction(() => window.__fs.graph, null, { timeout: 10000 }).catch(() => fail('graph did not load'));
    await page.evaluate(() => document.fonts?.ready);
    await shot('empty');

    // ---- the start page ----------------------------------------------------------------------------
    const start = await page.evaluate(() => ({
      controls: [...document.querySelectorAll('.map .hint, .map .phase-nav, .map .zoom-ctl')].filter((el) => el.offsetParent).length,
      examples: document.querySelectorAll('[data-testid=starter-prompt]').length,
    }));
    if (start.controls) fail(`${start.controls} map controls shown before there is a map`);
    if (start.examples !== 3) fail(`${start.examples} example questions on the start page`);
    await page.press('[data-testid=composer-input]', 'Enter');
    if (!/^Type a question first/.test(await page.textContent('[data-testid=agents-line]'))) fail('sending nothing said nothing');
    await page.fill('[data-testid=composer-input]', 'Should we lend tools?');
    const guessedMethod = await page.textContent('[data-testid=method-picker] [aria-checked=true]');
    if (!/Decision/.test(guessedMethod)) fail(`"Should" was read as ${guessedMethod}`);
    await page.click('[data-testid=method-undo]');
    await page.press('[data-testid=composer-input]', 'Shift+Enter');
    if (!/\n/.test(await page.inputValue('[data-testid=composer-input]'))) fail('Shift+Enter did not break the line');

    // ---- the first minute ------------------------------------------------------------------------
    step('sending the question');
    await page.evaluate(installProbe);
    await page.fill('[data-testid=composer-input]', QUESTION);
    await page.press('[data-testid=composer-input]', 'Enter');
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
    if (probe.projectErrors) fail(`graph.project threw ${probe.projectErrors} times: ${probe.projectError}`);
    if (!probe.firstMap) report.projectSample = await page.evaluate(() => [...window.__fs.store.state.nodes.keys()].slice(0, 5).map((id) => [id, window.__fs.graph.project(id)]));
    if (!done) (LIVE ? warn : fail)(`first draft incomplete after ${DRAFT_TIMEOUT / 1000}s; missing: ${missing.join(', ')}`);
    if (report.timings.ideaVisibleMs != null && report.timings.ideaVisibleMs > 200) warn(`idea took ${report.timings.ideaVisibleMs}ms to appear`);
    await page.evaluate(() => { const c = document.querySelector('[data-testid=chat-scroll]'); c.scrollTop = 0; });
    await shot('draft');

    // ---- four semantic zoom levels ---------------------------------------------------------------
    await zoomTour(page);
    if (!report.zoom.skipped) await readingTour(page, browser);

    // ---- reading: Outline ------------------------------------------------------------------------
    step('opening the outline');
    await page.click('[data-testid=outline-toggle]');
    await page.waitForSelector('[data-testid=outline] [data-testid=outline-item]');
    report.counts.outlineItems = await page.locator('[data-testid=outline-item]').count();
    await sleep(450);
    await shot('outline');

    await page.click('[data-testid=outline-toggle]'); // close it again
    await page.waitForSelector('[data-testid=outline]', { state: 'detached' });

    // ---- whose turn it is ----------------------------------------------------------------------------
    const turn = await page.waitForFunction(() => /^Your turn/.test(document.querySelector('[data-testid=agents-line]').textContent), null, { timeout: LIVE ? 90000 : 15000 })
      .then(() => true).catch(() => false);
    if (!turn) fail('the chat never said that it is the reader\'s turn');
    report.offers = await page.evaluate(() => [...document.querySelectorAll('.actions .btn-primary')].map((el) => el.textContent));
    if (report.offers.length !== 1 || !/\?$/.test(report.offers[0])) fail(`one question should lead on, found: ${JSON.stringify(report.offers)}`);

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
      await pickInOutline(page, link);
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
    await pickInOutline(page, target.id);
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
    const stray = await page.evaluate(() => /^(null|undefined|false|\[object.*)$/m.exec(document.querySelector('.messages').innerText)?.[0]);
    if (stray) fail(`the chat prints "${stray}"`);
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
    await shot('back-to-graph');

    step('undo, put back, keyboard and phone');
    await panels(page, browser, branch);

    // ---- people steer: Pause -----------------------------------------------------------------------
    step('pause and resume');
    await page.click('[data-testid=pause]');
    report.pause.paused = await page.waitForFunction(() => window.__fs.store.state.settings.paused === true && document.querySelector('[data-testid=pause]').getAttribute('aria-label') === 'Resume agents', null, { timeout: 4000 })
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

    // ---- another method means another map, with the question brought along -----------------------------
    step('starting a Decision map of the same question');
    await page.selectOption('[data-testid=method-select]', 'decision');
    await page.waitForSelector('[data-testid=method-offer]:not([hidden])');
    if (await page.evaluate(() => window.__fs.store.state.settings.method) !== 'futures') fail('the menu relabelled a map that has content');
    report.counts = { ...report.counts, ...await mapCounts() };
    await page.click('[data-testid=method-offer-start]');
    await page.waitForFunction(() => window.__fs?.store.state.session && !window.__fs.store.state.messages.length, null, { timeout: 10000 });
    const brought = await page.waitForFunction((q) => document.querySelector('[data-testid=composer-input]').value === q && window.__fs.store.state.settings.method === 'decision', QUESTION, { timeout: 4000 })
      .then(() => true).catch(() => false);
    if (!brought) fail('the question or the method did not come along to the new map');
    if (page.url().includes('neighbourhood')) fail('the question is in the address');
    await shot('same-question-as-decision');
  } catch (err) {
    fail(`run aborted: ${err.message.split('\n')[0]}`);
    try { await shot('failure'); } catch { /* page gone */ }
  } finally {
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
