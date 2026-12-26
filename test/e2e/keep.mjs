#!/usr/bin/env node
// Nothing is lost, nothing hangs, a map can be shared, in a real browser with the mock LLM.
//   npm run e2e:keep      add --shots to keep screenshots in test-results/, --only=<word> for some steps
// Mostly on dist/ plus the api/ functions, the way Vercel serves it: there the browser keeps the map
// and has to close what a stream leaves open. One step runs server/index.js for its own share link.
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { serveVercel } from './vercel-server.mjs';

const { chromium } = createRequire(import.meta.url)('playwright');
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const OUT = path.join(ROOT, 'test-results');
const SHOTS = process.argv.includes('--shots');
const ONLY = process.argv.find((a) => a.startsWith('--only='))?.slice(7);
const QUESTION = 'What if every neighbourhood had a library of things by 2040?';

let failures = 0;
const check = (name, ok, extra = '') => { if (!ok) failures++; console.log(`${ok ? '✓' : '✗'} ${name}${ok ? '' : ` ${extra}`}`); };
const browser = await chromium.launch();
const { url, drop, close } = await serveVercel();

/** One visitor: a fresh browser profile with the few things every step needs. */
async function visitor(address = url, { init, ...options } = {}) {
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 }, permissions: ['clipboard-read', 'clipboard-write'], ...options });
  if (init) await context.addInitScript(init);
  const v = onPage(await context.newPage(), context, []);
  if (address) await v.go(address);
  return v;
}

/** What a step does and reads in one tab. */
function onPage(page, context, errors) {
  page.on('pageerror', (e) => errors.push(e.message));
  const id = (x) => page.getByTestId(x);
  return {
    page, context, errors, id,
    /** The same map in one more tab. */
    tab: async () => { const t = onPage(await context.newPage(), context, errors); await t.go(page.url()); await t.open(); return t; },
    /** The map and its chat, without what only this tab knows. */
    content: () => page.evaluate(() => {
      const s = window.__fs.store.state, sorted = (x) => (x && typeof x === 'object' && !Array.isArray(x) ? Object.fromEntries(Object.keys(x).sort().filter((k) => k !== '_seq' && x[k] !== undefined).map((k) => [k, sorted(x[k])])) : Array.isArray(x) ? x.map(sorted) : x);
      const list = (l) => [...l].map((x) => JSON.stringify(sorted(x))).sort();
      return [...list(s.nodes.values()), ...list(s.edges.values()), ...list(s.messages.filter((m) => !m._synthetic && !m._local)), JSON.stringify(sorted(s.settings))];
    }),
    calm: (timeout = 40000) => page.waitForFunction(() => { const s = window.__fs.store.state; // nobody at work
      return !s.messages.some((m) => m.state === 'streaming' || m._local) && !Object.values(s.agents).some((a) => a.state === 'thinking' || a.state === 'writing')
        && ![...s.rounds.values()].some((r) => r.state === 'started' || r.state === 'closing') && ![...s.compares.values()].some((c) => c.state !== 'ready'); }, null, { timeout }),
    go: (to) => page.goto(to, { waitUntil: 'commit' }),
    open: () => page.waitForFunction(() => window.__fs?.store.state.connection === 'open', null, { timeout: 10000 }),
    ask: async (text) => { await id('composer-input').fill(text); await page.keyboard.press('Enter'); },
    until: (fn, arg, timeout = 15000) => page.waitForFunction(fn, arg, { timeout }),
    nodes: (n) => page.waitForFunction((x) => window.__fs?.store.state.nodes.size >= x, n, { timeout: 15000 }),
    /** What still claims to be at work. */
    busy: () => page.evaluate(() => {
      const s = window.__fs.store.state;
      return [...s.messages.filter((m) => m.state === 'streaming' || m._local).map((m) => `line ${m.id}`),
        ...Object.values(s.agents).filter((a) => a.state === 'thinking' || a.state === 'writing').map((a) => `agent ${a.agent}`),
        ...[...s.rounds.values()].filter((r) => r.state === 'started' || r.state === 'closing').map((r) => `round ${r.round}`),
        ...[...s.compares.values()].filter((c) => c.state !== 'ready').map((c) => `compare ${c.branch}`)];
    }),
    finished: () => page.waitForFunction(() => { // the first draft was handed back
      const s = window.__fs.store.state;
      return s.messages.some((m) => m.task === 'orchestrator:summary') && ![...s.rounds.values()].some((r) => r.state === 'started' || r.state === 'closing');
    }, null, { timeout: 40000 }),
    lines: () => page.evaluate(() => window.__fs.store.state.messages.filter((m) => m._synthetic).map((m) => m.text)),
    line: (text) => page.waitForFunction((t) => window.__fs?.store.state.messages.some((m) => m._synthetic && m.text.includes(t)), text, { timeout: 8000 }),
    shot: async (name) => { if (SHOTS) { fs.mkdirSync(OUT, { recursive: true }); await page.waitForTimeout(500); await page.screenshot({ path: path.join(OUT, `keep-${name}.png`) }); } },
  };
}
const slowly = async (speed, run) => { process.env.FS_MOCK_SPEED = String(speed); try { return await run(); } finally { process.env.FS_MOCK_SPEED = '0.3'; } };
const alike = (a, b) => a.length === b.length && a.every((x, i) => x === b[i]);

const steps = {
  async early() {
    const v = await visitor(null);
    let files = 0;
    v.page.on('request', () => { files++; });
    await v.page.route(/\/app[-\w]*\.js$/, async (r) => { await new Promise((ok) => setTimeout(ok, 1200)); await r.continue(); });
    await v.go(url);
    await v.page.getByRole('heading', { level: 1 }).waitFor({ timeout: 1000 });
    check('early: the start page is there before the app', await v.id('starter-prompt').count() === 3 && !await v.page.evaluate(() => !!window.__fs));
    await v.page.evaluate(() => { window.__same = true; });
    await v.ask(QUESTION);
    check('early: a question is taken before the app is there', /Starting/.test(await v.id('agents-line').textContent()));
    await v.shot('early');
    await v.nodes(3);
    check(`early: the public build asks for few files (${files})`, files < 20);
    check('early: and answered without a reload or a trace in the address', await v.page.evaluate(() => window.__same) && !/library/.test(v.page.url())
      && (await v.id('idea').textContent()).includes(QUESTION) && await v.id('composer-input').inputValue() === '');
    return v;
  },

  async reload() {
    const v = await visitor();
    await v.open();
    await slowly(1, async () => { // not finished before the reload, on a busy computer either
      await v.ask(QUESTION);
      await v.nodes(4);
      await v.page.waitForTimeout(300);
      await v.page.reload();
    });
    await v.line('The first draft was stopped');
    check('reload: a half-finished draft is not shown as running', !(await v.busy()).length, (await v.busy()).join());
    await v.shot('reload');
    await v.id('action-ask').click();
    await v.finished();
    await v.page.waitForTimeout(900);
    const early = await visitor(); // the very moment the first item shows
    await early.open();
    await early.page.evaluate(() => { const look = () => (window.__fs.store.state.nodes.size ? location.reload() : requestAnimationFrame(look)); look(); });
    await early.ask(QUESTION);
    await early.page.waitForEvent('load');
    await early.open();
    check('reload: also in the first moment, the map is still there', await early.line('The first draft was stopped').then(() => true, () => false), early.page.url());
    await early.context.close();
    check('reload: asking again finishes it', !(await v.lines()).some((t) => t.includes('stopped')) && !(await v.busy()).length, (await v.lines()).join(' | '));
    return v;
  },

  async pause() {
    const v = await visitor();
    await v.open();
    await v.ask(QUESTION);
    await v.nodes(4);
    await v.id('pause').click();
    await v.line('The first draft was stopped');
    check('pause: every line, agent and round stops', !(await v.busy()).length, (await v.busy()).join());
    const before = await v.page.evaluate(() => window.__fs.store.state.messages.filter((m) => m.role === 'person').length);
    await v.ask('Who repairs the things?');
    await v.line('Paused. Press Resume to send this.');
    check('pause: a message waits in the field', await v.id('composer-input').inputValue() === 'Who repairs the things?'
      && await v.page.evaluate(() => window.__fs.store.state.messages.filter((m) => m.role === 'person').length) === before);
    await v.shot('paused');
    await v.id('pause').click();
    await v.until(() => window.__fs.store.state.messages.some((m) => m.text === 'Who repairs the things?' && !m._local));
    check('pause: Resume sends it', await v.id('composer-input').inputValue() === '' && !(await v.lines()).some((t) => t.startsWith('Paused')));
    return v;
  },

  async second() {
    const v = await visitor();
    await v.open();
    await v.ask(QUESTION);
    await v.nodes(4);
    await v.ask('What about tools that need a licence?');
    await v.until(() => window.__fs.store.state.rounds.get(1)?.state === 'cancelled');
    await v.until(() => { const s = window.__fs.store.state; return s.rounds.size > 1 && [...s.rounds.values()].every((r) => r.state === 'done' || r.state === 'cancelled') && !s.messages.some((m) => m.state === 'streaming'); }, null, 40000);
    await v.page.waitForTimeout(900);
    check('second: a newer question ends the first without leftovers', !(await v.busy()).length, (await v.busy()).join());
    return v;
  },

  async link() {
    const v = await visitor();
    await v.open();
    await v.ask(QUESTION);
    await v.until(() => window.__fs.store.state.edges.size > 1);
    await v.page.evaluate(() => window.__fs.store.setSelection([[...window.__fs.store.state.edges.keys()][0]]));
    await v.ask('I doubt this link');
    await v.until(() => window.__fs.store.state.messages.some((m) => m.text === 'I doubt this link' && !m._local));
    await v.finished();
    check('link: a remark on one link leaves the first draft running', await v.page.evaluate(() => window.__fs.store.state.rounds.get(1)?.state) === 'done');
    return v;
  },

  async offline() {
    const v = await visitor();
    await v.open();
    await v.ask(QUESTION);
    await v.finished();
    await v.context.setOffline(true);
    const node = await v.page.evaluate(() => { const n = [...window.__fs.store.state.nodes.values()].find((x) => x.type === 'consequence'); window.__fs.store.setSelection([n.id]); return n; });
    await v.id('ctl-more').click();
    await v.id('ctl-edit').click();
    await v.id('form-text').fill('A claim typed on a train');
    await v.id('form-submit').click();
    await v.until(() => document.querySelector('[data-testid=form-text]')?.value === 'A claim typed on a train');
    await v.ask('And who pays for it?');
    await v.until(() => document.querySelector('[data-testid=composer-input]').value === 'And who pays for it?');
    const said = await v.lines();
    check('offline: one plain line, and the header says it', said.filter((t) => t === 'No connection. Your map is safe in this browser.').length === 1
      && !said.some((t) => /fetch/i.test(t)) && await v.id('connection').textContent() === 'No connection', said.join(' | '));
    await v.shot('offline');
    await v.context.setOffline(false);
    await v.until(() => window.__fs.store.state.connection === 'open');
    check('offline: back to normal by itself', !(await v.lines()).some((t) => t.startsWith('No connection')) && await v.id('connection').textContent() === '');
    await v.id('form-submit').click();
    await v.until((x) => window.__fs.store.state.nodes.get(x)?.text === 'A claim typed on a train', node.id);
    check('offline: the edit goes through on the second try', true);
    return v;
  },

  async cut() {
    const v = await visitor();
    await v.open();
    await v.ask(QUESTION);
    await v.nodes(4);
    drop();
    await v.line('The connection was lost before the first draft was finished.');
    check('cut: a lost connection ends the draft and says so once', !(await v.busy()).length && (await v.lines()).length === 1, `${await v.busy()} ${await v.lines()}`);
    await v.shot('cut');
    return v;
  },

  async limit() {
    process.env.FS_VERCEL_TIMEOUT_MS = '1200';
    const v = await visitor();
    await v.open();
    await v.ask(QUESTION);
    await v.line('The first draft took too long and was stopped');
    check('limit: the time limit ends the draft and says so once', !(await v.busy()).length && (await v.lines()).filter((t) => /long/.test(t)).length === 1, `${await v.busy()} ${await v.lines()}`);
    delete process.env.FS_VERCEL_TIMEOUT_MS;
    return v;
  },

  async compare() {
    const v = await visitor();
    await v.open();
    await v.ask(QUESTION);
    await v.finished();
    const offer = v.id('action-compare').first();
    await offer.click();
    await v.until(() => [...window.__fs.store.state.compares.values()].some((c) => c.state === 'regenerating'));
    await v.id('pause').click();
    await v.until(() => [...window.__fs.store.state.compares.values()].some((c) => c.state === 'ready' && c.stopped));
    check('compare: its button works again', await offer.isEnabled());
    check('compare: a stopped Compare still offers its choice', !(await v.busy()).length
      && await v.page.evaluate(() => window.__fs.store.state.messages.some((m) => (m.actions || []).some((a) => a.kind === 'keep'))), (await v.busy()).join());
    await v.shot('compare');
    return v;
  },

  async share() {
    const v = await visitor();
    await v.open();
    check('share: no button before there is a map', !await v.id('share').isVisible());
    await v.ask(QUESTION);
    await v.finished();
    await v.id('share').click();
    await v.until(() => !document.querySelector('[data-testid=share-link]').disabled);
    await v.shot('share');
    await v.id('share-link').click();
    await v.until(() => document.querySelector('[data-testid=share-link]').textContent === 'Copied');
    const link = await v.page.evaluate(() => navigator.clipboard.readText());
    await v.id('share-text').click();
    await v.until(() => document.querySelector('[data-testid=share-text]').textContent === 'Copied');
    const text = await v.page.evaluate(() => navigator.clipboard.readText());
    check('share: the text is readable Markdown', text.startsWith(`# ${QUESTION}`) && /^## /m.test(text) && !/undefined|\[object/.test(text), text.slice(0, 200));
    await v.page.keyboard.press('Escape');
    check('share: Escape closes the panel and goes back to the button', !await v.id('share-panel').count() && await v.page.evaluate(() => document.activeElement.dataset.testid) === 'share');

    const count = () => { const s = window.__fs.store.state; return [s.nodes.size, s.edges.size, s.messages.filter((m) => !m._synthetic).length].join(); };
    const other = await visitor(link);
    await other.nodes(10);
    await other.line('This is your own copy');
    check('share: the link opens the whole map as a copy', await other.page.evaluate(count) === await v.page.evaluate(count)
      && await other.page.evaluate(() => window.__fs.store.state.session) !== await v.page.evaluate(() => window.__fs.store.state.session));
    check('share: the address is clean, for analytics too', /\/\?s=s_[a-z0-9]+$/.test(other.page.url()) && await other.page.evaluate((u) => window.__reported.every((r) => r === u), url), other.page.url());
    await other.shot('copy');
    await other.page.reload();
    await other.nodes(10);
    check('share: the copy is still there after a reload', await other.page.evaluate(count) === await v.page.evaluate(count));
    v.errors.push(...other.errors);
    await other.context.close();

    const broken = await visitor(link.slice(0, -200));
    await broken.id('start-note').waitFor();
    check('share: a cut-off link says so on a normal start page', /incomplete/.test(await broken.id('start-note').textContent())
      && await broken.id('starter-prompt').count() === 3 && broken.page.url() === url, broken.page.url());
    await broken.shot('broken');
    await broken.go(link); // the same page, so the browser only changes the part after the #
    await broken.line('This is your own copy');
    check('share: a link pasted into an open tab opens too', await broken.page.evaluate(count) === await v.page.evaluate(count) && !broken.page.url().includes('#'));
    v.errors.push(...broken.errors);
    await broken.context.close();
    return v;
  },

  async example() {
    const v = await visitor(url, { viewport: { width: 390, height: 700 }, hasTouch: true, isMobile: true });
    await v.open();
    await v.id('welcome-example').click();
    await v.page.waitForURL(/\?s=/);
    await v.nodes(30);
    check('example: opens on the map, with a next step', await v.page.locator('.app').getAttribute('data-pane') === 'map' && await v.id('action-compare').count() === 1);
    const first = v.page.url();
    await v.go(url);
    await v.open();
    check('example: is among the maps this browser keeps', await v.id('kept-map').count() === 1);
    await v.id('welcome-example').click();
    await v.page.waitForURL(first);
    check('example: the same copy opens again', true);
    return v;
  },

  async early_method() {
    const v = await visitor(null);
    await v.page.route(/\/app[-\w]*\.js$/, async (r) => { await new Promise((ok) => setTimeout(ok, 900)); await r.continue(); });
    await v.go(url);
    await v.ask('Should our town close the main street to cars?');
    await v.nodes(5);
    const types = await v.page.evaluate(() => [...window.__fs.store.state.nodes.values()].map((n) => n.type));
    check('early: a “Should …” question typed before the app is there becomes a decision', types.includes('option') && !types.includes('scenario'), types.join());
    return v;
  },

  /** What a person does while agents write stays: the server only knows the map as it was at Send. */
  async beside() {
    process.env.FS_MOCK_SPEED = '3';
    try {
      const v = await visitor();
      await v.open();
      await v.ask(QUESTION);
      const causal = () => [...window.__fs.store.state.edges.values()].filter((e) => e.verb === 'may_lead_to').map((e) => e.id);
      await v.until(() => [...window.__fs.store.state.edges.values()].filter((e) => e.verb === 'may_lead_to').length >= 2);
      const [first, second] = await v.page.evaluate(causal);
      await v.page.evaluate((id) => window.__fs.store.setSelection([id]), first);
      await v.ask('Most people never borrow anything, so this does not follow.');
      await v.page.evaluate((id) => window.__fs.store.setSelection([id]), second);
      await v.id('ctl-more').click();
      await v.id('ctl-remove').click();
      const kept = () => v.page.evaluate(([x, y]) => { const e = window.__fs.store.state.edges; return [e.get(x).objections?.length, e.get(y).status].join(); }, [first, second]);
      await v.until((y) => window.__fs.store.state.edges.get(y).status === 'superseded', second);
      await v.finished();
      check('beside: an objection and a removal made during the draft are still there after it', await kept() === '1,superseded', await kept());
      return v;
    } finally { process.env.FS_MOCK_SPEED = '0.3'; }
  },

  /** The browser holds the only copy, so an older view of a map must never be written over a newer one. */
  async tabs() {
    const v = await visitor();
    await v.open();
    await v.ask(QUESTION);
    await v.finished();
    const size = (page) => page.evaluate(() => window.__fs.store.state.nodes.size);
    const before = await size(v.page);
    const other = await v.context.newPage();
    other.on('pageerror', (e) => v.errors.push(e.message));
    await other.goto(v.page.url());
    await other.waitForFunction((n) => window.__fs?.store.state.nodes.size === n, before);
    await v.ask('Who loses if this happens?');
    await v.nodes(before + 2);
    await v.until(() => ![...window.__fs.store.state.rounds.values()].some((r) => r.state === 'started' || r.state === 'closing'));
    await v.page.waitForTimeout(800); // written down a moment after the last line
    const after = await size(v.page);
    check('tabs: the other tab shows what was added', await size(other) === after, `${await size(other)} of ${after}`);
    await other.getByTestId('pause').click();
    await other.waitForTimeout(800);
    await v.page.reload();
    await v.nodes(before);
    check('tabs: a click in the other tab loses nothing', await size(v.page) === after, `${await size(v.page)} of ${after}`);
    return v;
  },

  /** Agents at work in two tabs of one map at the same moment: both tabs, and what is kept, have all of it. */
  async both() {
    const v = await visitor();
    await v.open();
    await v.ask(QUESTION);
    await v.finished();
    const other = await v.tab();
    await other.nodes(5);
    // Everything that was ever there: a tab that takes over the other's map would hide what got lost.
    const note = () => { const s = window.__fs.store; window.__seen = new Set(); s.subscribe(() => { for (const x of [...s.state.nodes.keys(), ...s.state.edges.keys(), ...s.state.messages.filter((m) => !m._local && !m._synthetic).map((m) => m.id)]) window.__seen.add(x); }); };
    const targets = await v.page.evaluate(() => [...window.__fs.store.state.nodes.values()].filter((n) => n.type === 'consequence').slice(0, 3).map((n) => n.id));
    await slowly(2, async () => {
      await Promise.all([v, other].map((t) => t.page.evaluate(note)));
      await Promise.all([v, other].map(async (t, i) => {
        await t.page.evaluate((x) => window.__fs.store.setSelection([x]), targets[i]);
        await t.id('ctl-expand').click();
      }));
      await v.page.waitForTimeout(1200);
      // A person's edit in one tab, while the other tab's agents answer from the map before it.
      await other.page.evaluate((x) => window.__fs.store.setSelection([x]), targets[2]);
      await other.id('ctl-more').click();
      await other.id('ctl-remove').click();
      await v.until((x) => window.__fs.store.state.nodes.get(x).status === 'superseded', targets[2]);
      check('both: each tab shows the other’s agents at work', (await v.busy()).length > 0 && (await other.busy()).length > 0, `${(await v.busy()).join()} / ${(await other.busy()).join()}`);
      await Promise.all([v.calm(), other.calm()]);
    });
    await v.page.waitForTimeout(700);
    const [one, two] = [await v.content(), await other.content()];
    const seen = new Set([...await v.page.evaluate(() => [...window.__seen]), ...await other.page.evaluate(() => [...window.__seen])]);
    const missing = (list) => [...seen].filter((x) => !list.some((l) => l.includes(`"id":"${x}"`)));
    check(`both: two tabs at work end with the same map, and all of it (${seen.size})`, alike(one, two) && !missing(one).length, `${missing(one).length} lost, ${one.filter((x) => !two.includes(x)).length} differ: ${one.find((x) => !two.includes(x))}`);
    await other.page.close();
    await v.page.reload();
    await v.nodes(5);
    check('both: and all of it is kept', alike(await v.content(), one), `${missing(await v.content()).length} lost`);
    return v;
  },

  /** A tab opened, paused, closed or asked in while another one is at work. */
  async together() {
    const v = await visitor();
    await v.open();
    await slowly(2, async () => {
      await v.ask(QUESTION);
      await v.nodes(5);
      const other = await v.tab();
      await other.nodes(5);
      await other.page.waitForTimeout(400);
      check('together: a tab opened during a draft shows it going on', (await other.busy()).length > 0 && !(await other.lines()).length, (await other.lines()).join(' | '));
      const before = (await other.content()).length;
      await other.page.waitForTimeout(1500);
      check('together: and what is added to it', (await other.content()).length > before);
      await other.id('pause').click();
      await v.line('The first draft was stopped');
      await v.calm(3000);
      check('together: Pause in one tab stops the other', !(await other.busy()).length && await v.page.evaluate(() => window.__fs.store.state.settings.paused) && alike(await v.content(), await other.content()), (await other.busy()).join());
      await other.id('pause').click();
      await v.until(() => !window.__fs.store.state.settings.paused);
      await v.id('action-ask').click();
      await other.until(() => [...window.__fs.store.state.rounds.values()].some((r) => r.state === 'started'));
      await other.page.waitForTimeout(700);
      check('together: asking again in one tab takes the offer away in the other', !(await other.lines()).length, (await other.lines()).join(' | '));
      const third = await other.tab();
      await third.page.waitForTimeout(400);
      await v.page.close({ runBeforeUnload: true }); // as a person closes it
      await other.line('was stopped before');
      await third.line('was stopped before');
      check('together: closing the tab that asked leaves nothing at work in the others', !(await other.busy()).length && !(await third.busy()).length, [...await other.busy(), ...await third.busy()].join());
      await other.id('action-ask').click();
      await third.until(() => [...window.__fs.store.state.rounds.values()].some((r) => r.state === 'started'));
      await other.page.waitForTimeout(500);
      await third.ask('What about tools that need a licence?');
      await other.until(() => window.__fs.store.state.messages.some((m) => m.text === 'What about tools that need a licence?'));
      await Promise.all([other.calm(), third.calm()]);
      await other.page.waitForTimeout(700);
      const [one, two] = [await other.content(), await third.content()];
      check('together: a newer question in another tab takes over, and both show the same', alike(one, two) && (await third.page.evaluate(() => [...window.__fs.store.state.rounds.values()].map((r) => r.state))).at(-1) === 'done', `${one.filter((x) => !two.includes(x)).length} differ: ${one.find((x) => !two.includes(x))}`);
      v.page = other.page;
    });
    return v;
  },

  /** What a review of these tabs found: a full storage, one agent in both, what is picked before a question. */
  async beyond() {
    const v = await visitor(url, { init: () => { // sessionStorage and the rest of the page as they are; only maps are refused, once the test says so
      const set = Storage.prototype.setItem;
      Storage.prototype.setItem = function (k, x) { if (window.name === 'full' && k.startsWith('ft-session:')) throw new DOMException('full', 'QuotaExceededError'); return set.call(this, k, x); };
    } });
    await v.open();
    await v.id('method-decision').click();
    await v.page.waitForURL(/\?s=/);
    const other = await v.tab();
    await other.id('method-research').click();
    await v.until(() => window.__fs.store.state.settings.method === 'research', undefined, 4000).then(() => check('beyond: a method picked in one tab is picked in the other', true), () => check('beyond: a method picked in one tab is picked in the other', false));
    await other.ask('Why do people stop using tool libraries?');
    await other.nodes(5);
    await other.finished();
    await Promise.all([v.calm(), other.calm()]);
    await v.page.waitForTimeout(400);
    check('beyond: and the question is answered with it in both', alike(await v.content(), await other.content()) && await v.page.evaluate(() => [...window.__fs.store.state.nodes.values()].some((n) => n.type === 'hypothesis')));

    await slowly(2, async () => {
      const ids = await v.page.evaluate(() => [...window.__fs.store.state.nodes.values()].filter((n) => n.type === 'hypothesis').map((n) => n.id));
      for (const [t, x] of [[v, ids[0]], [other, ids[1]]]) { await t.page.evaluate((i) => window.__fs.store.setSelection([i]), x); await t.id('ctl-expand').click(); }
      await v.until(() => window.__fs.store.state.agents.systems?.state === 'writing');
      await v.page.waitForTimeout(500);
      await v.id('pause').click();
      await v.page.waitForTimeout(700);
      check('beyond: Pause ends one agent at work in both tabs', !(await v.busy()).length && !(await other.busy()).length, [...await v.busy(), ...await other.busy()].join());
      await v.id('pause').click();
    });
    await other.page.close();

    await v.page.evaluate(() => { window.name = 'full'; });
    const kept = await v.page.evaluate(() => window.__fs.store.state.nodes.size);
    await v.ask('What about tools that need a licence?');
    await v.nodes(kept + 3);
    await v.calm();
    await v.line('This browser does not keep the map');
    const before = await v.content();
    await v.page.evaluate(() => document.dispatchEvent(new Event('visibilitychange'))); // as after a look at another tab
    await v.page.waitForTimeout(900);
    check('beyond: with a full storage a look at another tab takes nothing away', alike(before, await v.content()), `${before.length} -> ${(await v.content()).length}`);
    await v.page.evaluate(() => window.dispatchEvent(new PageTransitionEvent('pagehide', { persisted: true })));
    await v.page.evaluate(() => window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true })));
    await v.page.waitForTimeout(900);
    check('beyond: nor does Back', alike(before, await v.content()), `${before.length} -> ${(await v.content()).length}`);
    return v;
  },

  /** The outline and Compare grow while somebody reads them: what is being read stays where it is. */
  async steady() {
    const v = await visitor(url, { viewport: { width: 1400, height: 820 } });
    const row = (id) => `[data-testid=outline-item][data-id="${id}"]`;
    const topOf = (sel, t = v) => t.page.evaluate((x) => document.querySelector(x)?.getBoundingClientRect().top, sel);
    /** Scroll into the middle of the list; the third row in sight is the one being read. */
    const readOn = (t = v) => t.page.evaluate(async () => {
      const box = document.querySelector('.outline .panel-body');
      box.scrollTop = box.scrollHeight * 0.45;
      await new Promise((r) => setTimeout(r, 250));
      const from = Math.max(box.getBoundingClientRect().top, document.querySelector('.outline-toolbar').getBoundingClientRect().bottom);
      return [...document.querySelectorAll('[data-testid=outline-item]')].filter((x) => x.getBoundingClientRect().top > from)[2].dataset.id;
    });
    const above = (id, t = v) => t.page.evaluate((x) => [...document.querySelectorAll('[data-testid=outline-item]')].findIndex((r) => r.dataset.id === x), id);
    await v.open();
    await v.ask(QUESTION);
    await v.finished();
    await v.id('outline-toggle').click();
    const id = await readOn();
    const [was, before] = [await topOf(row(id)), await above(id)];
    await v.page.evaluate((x) => { // how far it is ever away from its place
      const top = document.querySelector(x).getBoundingClientRect().top;
      window.__far = 0;
      const look = () => { window.__far = Math.max(window.__far, Math.abs((document.querySelector(x)?.getBoundingClientRect().top ?? 1e4) - top)); window.__look = requestAnimationFrame(look); };
      look();
    }, row(id));
    await v.ask('What about tools that need a licence?');
    const marked = await v.page.evaluate((x) => { getSelection().selectAllChildren(document.querySelector(`${x} .ol-text`)); return getSelection().toString(); }, row(id));
    await v.calm();
    await v.page.waitForTimeout(900);
    const far = await v.page.evaluate(() => { cancelAnimationFrame(window.__look); return window.__far; });
    check('steady: the row being read stays in its place while agents write above it', await above(id) > before && far < 3, `${before} -> ${await above(id)} rows above it, moved ${far} px`);
    check('steady: and so does marked text', marked.length > 10 && await v.page.evaluate(() => getSelection().toString()) === marked, await v.page.evaluate(() => getSelection().toString()));

    await v.page.locator(`${row(id)} [data-testid=outline-open]`).click();
    await v.id('inspector').waitFor();
    await v.page.waitForTimeout(500);
    check('steady: a row stays under the pointer when its card opens beside the list', Math.abs(await topOf(row(id)) - was) < 3, `${was} -> ${await topOf(row(id))}`);
    const at = await topOf(row(id));
    await v.id('outline-toggle').click();
    await v.id('outline-toggle').click();
    await v.page.waitForTimeout(500);
    check('steady: closed and opened again, the list is where it was', Math.abs(await topOf(row(id)) - at) < 3, `${at} -> ${await topOf(row(id))}`);
    await v.id('outline-toggle').click();

    // Compare: reading further down while claims are written above.
    await v.id('action-compare').last().click();
    await v.id('compare-regenerated').waitFor();
    const card = await v.page.evaluate(() => { const box = document.querySelector('.compare .panel-body'); box.scrollTop = 150; const x = [...box.querySelectorAll('[data-testid=compare-card], h3')].find((e) => e.getBoundingClientRect().top > box.getBoundingClientRect().top + 20); x.id ||= 'read'; window.__card = x.textContent; return x.getBoundingClientRect().top; });
    await v.calm();
    await v.page.waitForTimeout(700);
    const now = await v.page.evaluate(() => [...document.querySelectorAll('.compare [data-testid=compare-card], .compare h3')].map((x) => x.getBoundingClientRect().top));
    check('steady: Compare does not move what is being read either', now.some((x) => Math.abs(x - card) < 3), `${card} -> ${now.map(Math.round)}`);
    await v.shot('steady');

    // On a phone the list is behind the chat while the question is asked; and somebody who wants no motion gets none.
    const m = await visitor(url, { viewport: { width: 390, height: 780 }, hasTouch: true, isMobile: true, reducedMotion: 'reduce' });
    await m.open();
    await m.ask(QUESTION);
    await m.finished();
    await m.id('to-map').click();
    await m.id('outline-toggle').click();
    const mine = await readOn(m), top = await topOf(row(mine), m), rows = await above(mine, m);
    await m.id('pane-chat').click();
    await m.ask('What about tools that need a licence?');
    await m.page.waitForTimeout(300);
    await m.calm();
    await m.id('pane-map').click();
    await m.page.waitForTimeout(400);
    check('steady: on a phone the list is where it was after a look at the chat', await above(mine, m) > rows && Math.abs(await topOf(row(mine), m) - top) < 3, `${top} -> ${await topOf(row(mine), m)}, ${rows} -> ${await above(mine, m)} rows above`);
    check('steady: no motion for who wants none', await m.page.evaluate(() => { const list = document.querySelector('.outline-list'); return !list.getAnimations({ subtree: true }).length; }));
    check('steady: no errors on the phone', !m.errors.length, m.errors.join(' | '));
    await m.context.close();
    return v;
  },

  /** Somebody has a hand on the outline while something new arrives above. */
  async hands() {
    const v = await visitor(url, { viewport: { width: 1280, height: 700 } });
    await v.open();
    await v.ask(QUESTION);
    await v.finished();
    await v.id('outline-toggle').click();
    let year = 2029;
    /** One more claim, as an agent sends it: before all others, and maybe with a link to an item. */
    const arrives = (key, to = '') => v.page.evaluate(([key, to, year]) => {
      const s = window.__fs.store, claim = [...s.state.nodes.values()].find((n) => n.type === 'consequence');
      const id = `n_${key}`, link = [...s.state.edges.values()].find((e) => e.because);
      s.applyOps([{ seq: s.state.seq + 1, opId: `op_${key}`, actor: { kind: 'agent', id: 'systems', name: 'Systems' }, branch: 'main', effects: {
        nodes: [{ ...claim, id, text: `A new claim (${key}) that arrives above all the others while somebody has a hand on the list`, year, status: 'proposed' }],
        edges: to ? [{ ...link, id: `e_${key}`, from: id, to, because: `a reason (${key}) long enough for a line of its own under the row, as agents write them` }] : [],
      } }]);
    }, [key, to, year -= 0.2]);
    const listed = (key) => v.page.locator(`[data-testid=outline-item][data-id="n_${key}"]`).count();
    const top = (sel) => v.page.evaluate((x) => document.querySelector(x).getBoundingClientRect().top, sel);
    const settle = () => v.page.waitForTimeout(1100);

    // The row whose links were just opened gets one more of them, and a claim lands above it.
    const id = await v.page.evaluate(async () => {
      const box = document.querySelector('.outline .panel-body');
      box.scrollTop = 420;
      await new Promise((r) => setTimeout(r, 250));
      const from = document.querySelector('.outline-toolbar').getBoundingClientRect().bottom;
      return [...document.querySelectorAll('.is-futures [data-testid=outline-item]')].find((x) => x.getBoundingClientRect().top > from + 10 && x.querySelector('summary')).dataset.id;
    });
    const row = `[data-testid=outline-item][data-id="${id}"]`;
    await v.page.locator(`${row} summary`).click();
    const at = await top(row);
    await arrives('fold', id);
    await settle();
    check('hands: a row whose links were just opened stays in its place', await listed('fold') === 1 && Math.abs(await top(row) - at) < 3, `${at} -> ${await top(row)}`);
    check('hands: its links stay open, and the keyboard stays on them', await v.page.evaluate((x) => { const d = document.querySelector(`${x} details`); return d.open && d.contains(document.activeElement); }, row));

    // The browser's own menu keeps the release of the button to itself.
    await v.page.evaluate((x) => {
      const el = document.querySelector(x);
      el.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 2 }));
      el.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, button: 2 }));
    }, row);
    await arrives('menu');
    await settle();
    check('hands: a right click does not stop the list', await listed('menu') === 1);

    // While a button is held, nothing moves under it.
    await v.page.mouse.move(700, await top(row) + 8);
    await v.page.mouse.down();
    await arrives('held');
    await settle();
    const during = await listed('held');
    await v.page.mouse.up();
    await settle();
    check('hands: nothing moves under a pressed button, and it shows once released', !during && await listed('held') === 1, `${during}, ${await listed('held')}`);

    // The links to the sections: the keyboard stays there, and they lead to the same place while rows glide.
    await v.page.locator('[data-section=judgement], [data-section=premises]').last().focus();
    await arrives('key');
    await settle();
    check('hands: the keyboard stays on a section link', await v.page.evaluate(() => !!document.activeElement.dataset.section), await v.page.evaluate(() => document.activeElement.outerHTML.slice(0, 80)));
    const lead = async (key) => {
      await v.page.evaluate(() => { const box = document.querySelector('.outline .panel-body'); box.scrollTop += document.querySelector('#ol-premises').getBoundingClientRect().top - 520; });
      await settle();
      if (key) {
        await arrives(key);
        await v.page.waitForFunction((x) => document.querySelector(`[data-testid=outline-item][data-id="n_${x}"]`), key);
      }
      await v.page.evaluate(() => document.querySelector('[data-section=premises]').click());
      await settle();
      return top('#ol-premises');
    };
    const [calm, glide] = [await lead(), await lead('lead')];
    check('hands: a section link leads to the same place while rows glide', Math.abs(calm - glide) < 3, `${calm} and ${glide}`);

    // At the very top with a row picked, that row stays: the title leaves as softly as everything else.
    await v.page.evaluate(() => { document.querySelector('.outline .panel-body').scrollTop = 0; });
    await v.page.waitForTimeout(300);
    await v.page.locator('.is-futures [data-testid=outline-open]').nth(3).click();
    await v.page.waitForTimeout(500);
    await v.page.evaluate(() => {
      const el = document.querySelector('.outline .panel-title');
      let was = el.getBoundingClientRect().top, t0 = performance.now();
      window.__step = 0;
      const look = (t) => {
        const now = el.getBoundingClientRect().top;
        window.__step = Math.max(window.__step, Math.abs(now - was) / Math.max(1, (t - t0) / 16.7));
        [was, t0] = [now, t];
        window.__look = requestAnimationFrame(look);
      };
      window.__look = requestAnimationFrame(look);
    });
    await arrives('title');
    await settle();
    const step = await v.page.evaluate(() => { cancelAnimationFrame(window.__look); return window.__step; });
    check('hands: the title glides, too', step > 0 && step < 20, `${step.toFixed(1)} px in one frame`);

    // Compare, seen from its top while it is written.
    await v.id('outline-toggle').click();
    await v.page.evaluate(() => { // nothing may come flying: a line that was hidden has no place to come from
      window.__flown = 0;
      let was = new Set();
      const look = () => {
        const now = [...document.querySelectorAll('.compare .panel-body > *, .compare [data-row]')].filter((x) => x.offsetHeight);
        for (const x of now) if (!was.has(x)) window.__flown = Math.max(window.__flown, Math.abs(new DOMMatrixReadOnly(getComputedStyle(x).transform).m42));
        was = new Set(now);
        window.__look = requestAnimationFrame(look);
      };
      look();
    });
    await slowly(1.5, async () => { // slow enough for the line that says what is being written
      await v.id('action-compare').last().click();
      await v.page.locator('.compare .cmp-state:not(:empty)').waitFor();
      await v.until(() => [...window.__fs.store.state.compares.values()].some((c) => c.state === 'ready'));
    });
    await settle();
    const flown = await v.page.evaluate(() => { cancelAnimationFrame(window.__look); return window.__flown; });
    check('hands: what is new in Compare shows in its place', flown < 3, `came from ${flown} px away`);
    await v.shot('hands');
    return v;
  },

  /** A tap opens the card under the finger; the click the browser sends after it must not press what is there now. */
  async tap() {
    const v = await visitor(url, { viewport: { width: 390, height: 664 }, hasTouch: true, isMobile: true });
    await v.open();
    await v.id('welcome-example').click();
    await v.page.waitForURL(/\?s=/);
    await v.nodes(30);
    await v.until(() => document.querySelectorAll('.gx-label.on').length > 3);
    let runs = 0, taps = 0, opened = 0;
    v.page.on('request', (r) => { if (r.url().includes('/api/run')) runs++; });
    const names = await v.page.evaluate(() => [...document.querySelectorAll('.gx-label.on')].map((el) => el.textContent));
    for (const name of names) {
      await v.page.waitForTimeout(450);
      const at = await v.page.evaluate((t) => { const r = [...document.querySelectorAll('.gx-label.on')].find((el) => el.textContent === t)?.getBoundingClientRect(); return r && [r.left + Math.min(60, r.width / 2), r.bottom - 6]; }, name);
      if (!at) continue;
      taps++;
      await v.page.touchscreen.tap(...at);
      if (await v.id('inspector').waitFor({ timeout: 1500 }).then(() => true, () => false)) opened++;
      await v.page.waitForTimeout(450);
      await v.page.goBack({ timeout: 1500 }).catch(() => null); // Back closes the card and stays on the map
      check(`tap: Back from “${name.slice(0, 24)}” stays on the map`, await v.page.evaluate(() => /\?s=/.test(location.search) && document.querySelector('.app').dataset.pane === 'map'));
    }
    check(`tap: ${taps} names tapped, each opens its card and nothing else`, taps > 3 && opened === taps && runs === 0, `${opened} opened, ${runs} requests`);
    return v;
  },

  async elsewhere() {
    const v = await visitor(`${url}?s=s_notmine1`);
    await v.open();
    check('elsewhere: an address without a map says where it is', /kept only in the browser that made it/.test(await v.id('start-note').textContent())
      && await v.id('welcome').isVisible() && await v.page.evaluate(() => window.__fs.store.state.session) !== 's_notmine1');
    await v.shot('elsewhere');
    await v.page.reload();
    await v.open();
    check('elsewhere: once, not again after a reload', !await v.id('start-note').isVisible());
    return v;
  },

  async full() {
    const v = await visitor(url, { init: () => { Storage.prototype.setItem = () => { throw new DOMException('full', 'QuotaExceededError'); }; } });
    await v.open();
    await v.ask(QUESTION);
    await v.finished();
    check('full: says once that this browser keeps nothing', (await v.lines()).filter((t) => t.startsWith('This browser does not keep the map')).length === 1, (await v.lines()).join(' | '));
    await v.shot('full');
    return v;
  },

  async nowebgl() {
    const v = await visitor(url, { init: () => { const was = HTMLCanvasElement.prototype.getContext; HTMLCanvasElement.prototype.getContext = function (kind, ...a) { return /webgl/.test(kind) ? null : was.call(this, kind, ...a); }; } });
    await v.open();
    await v.id('outline-note').waitFor();
    await v.ask(QUESTION);
    await v.finished();
    check('nowebgl: the outline stands in for the map', await v.id('outline-item').count() > 5 && !await v.id('view-helix').isVisible() && !await v.id('zoom-ctl').isVisible()
      && /cannot draw the map/.test(await v.id('outline-note').textContent()));
    await v.shot('nowebgl');
    return v;
  },

  async node() {
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ft-keep-'));
    const { FS_PASSCODE, VERCEL, ...env } = process.env;
    const child = spawn(process.execPath, [path.join(ROOT, 'server/index.js')], { env: { ...env, PORT: '0', FS_DATA_DIR: dataDir }, stdio: ['ignore', 'pipe', 'inherit'] });
    try {
      const at = /http:\S+:\d+/.exec(await new Promise((r) => child.stdout.once('data', (d) => r(String(d)))))[0];
      const v = await visitor(`${at}/`);
      await v.open();
      await v.ask(QUESTION);
      await v.nodes(3);
      await v.id('share').click();
      await v.id('share-link').click();
      await v.until(() => document.querySelector('[data-testid=share-link]').textContent === 'Copied');
      const link = await v.page.evaluate(() => navigator.clipboard.readText());
      const other = await visitor(link);
      await other.nodes(3);
      check('node: the link opens the same map', link === `${at}/?s=${await other.page.evaluate(() => window.__fs.store.state.session)}`, link);
      await v.shot('node');
      await v.page.keyboard.press('Escape');
      await v.id('pause').click();
      await v.line('The first draft was stopped');
      await v.page.reload();
      await v.line('The first draft was stopped');
      check('node: a draft that was paused says so, after a reload too', !(await v.busy()).length && await v.id('action-ask').textContent() === 'Resume and ask again', (await v.busy()).join());
      await other.context.close();
      return v;
    } finally { child.kill('SIGINT'); await new Promise((r) => child.once('exit', r)); fs.rmSync(dataDir, { recursive: true, force: true }); }
  },
};

for (const [name, run] of Object.entries(steps)) {
  if (ONLY && !ONLY.split(',').includes(name)) continue;
  try {
    const v = await run();
    if (v.errors.length) check(`${name}: no page errors`, false, v.errors.join(' | '));
    await v.context.close();
  } catch (e) { check(`${name}: finished`, false, e.message); }
}
await browser.close();
close();
process.exit(failures ? 1 : 0);
