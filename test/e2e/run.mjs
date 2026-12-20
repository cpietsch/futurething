#!/usr/bin/env node
// End-to-end run of the first minute, in a real browser.
//   npm run e2e           mock LLM (FS_MOCK=1), deterministic, fails on any missing milestone
//   npm run e2e:live      real Fireworks calls (NODE_USE_ENV_PROXY=1); draft milestones only warn
// Options: --live, --headed, --helix=stub, --keep-server, --timeout=<ms for the draft>
// Starts server/index.js on a free port, types the library-of-things question, measures the
// milestones from the concept on screen, runs Compare on the contested link (or an assumption),
// keeps both, checks the console stays clean, screenshots each step into test-results/ and
// prints a JSON report. Exit code 1 on failure.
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

const report = { ok: false, mode: LIVE ? 'live' : 'mock', helix: null, url: null, timings: {}, milestones: {}, compare: {}, pause: {}, counts: {}, consoleErrors: [], failures: [], warnings: [], screenshots: [] };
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
      await page.fill('[data-testid=composer-input]', 'Our local branch has a sewing machine. The drill is two buses away.');
      await page.click('[data-testid=send]');
      const label = await page.waitForSelector('[data-testid=person-message].on-sel .lbl', { timeout: 3000 }).then((e) => e.textContent()).catch(() => null);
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
