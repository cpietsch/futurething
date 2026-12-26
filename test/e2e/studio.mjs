// The Studio in a browser, on the build and the functions as Vercel serves them and on the Node server,
// with the stand-in model: make a method, try it, pass it on, and what happens around that.
//   node test/e2e/studio.mjs [--only=make,pass] [--shots=dir]
import { createRequire } from 'node:module';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { serveVercel } from './vercel-server.mjs';

const { chromium } = createRequire(import.meta.url)('playwright');
const arg = (name) => process.argv.find((a) => a.startsWith(`--${name}=`))?.split('=')[1];
const only = arg('only')?.split(','), shots = arg('shots');
let failed = 0;
const check = (what, ok, more = '') => { if (!ok) failed++; console.log(`${ok ? '✓' : '✗'} ${what}${ok || !more ? '' : ` ${more}`}`); };

const site = await serveVercel({ FS_MOCK_SPEED: '0.2' });
const browser = await chromium.launch();

async function visitor(options = {}) {
  const context = await browser.newContext({ viewport: { width: 1280, height: 860 }, permissions: ['clipboard-read', 'clipboard-write'], ...options });
  const errors = [];
  const tab = async (url) => {
    const page = await context.newPage();
    page.on('pageerror', (e) => errors.push(e.message));
    page.setDefaultTimeout(8000);
    if (url) await page.goto(url);
    const id = (name) => page.getByTestId(name);
    return { page, id, errors, context, tab,
      state: () => page.evaluate(() => { const s = window.__fs.store.state; return { method: s.settings.method, studio: s.settings.studio, items: s.nodes.size, types: [...new Set([...s.nodes.values()].map((n) => n.type))], authors: [...new Set([...s.nodes.values()].map((n) => n.author?.name))] }; }),
      finished: () => page.waitForFunction(() => { const r = [...(window.__fs?.store.state.rounds.values() || [])]; return r.length && r.every((x) => x.state === 'done'); }, null, { timeout: 25000 }),
      shot: (name) => shots && page.screenshot({ path: path.join(shots, `${name}.png`) }) };
  };
  return tab(options.at);
}
/** Fill a small method from nothing. */
async function build(v, base, name = 'Two questions') {
  await v.page.goto(`${base}studio/`);
  await v.id('studio-start').last().click();
  await v.id('studio-name').fill(name);
  for (const [i, s] of ['Doubt', 'Proof', 'Verdict'].entries()) await v.id('studio-stage').nth(i).fill(s);
  await v.id('studio-agent-name').first().fill('Sceptic');
  await v.id('studio-agent-job').first().fill('Say what could be wrong with it.');
  await v.id('studio-agent-makes').first().selectOption('risk');
  await v.id('studio-agent-label').first().fill('Weak spot');
  await v.id('studio-add-agent').click();
  await v.id('studio-agent-name').nth(1).fill('Judge');
  await v.id('studio-agent-job').nth(1).fill('Decide what to do about each weak spot.');
  await v.id('studio-agent-makes').nth(1).selectOption('recommendation');
}

const STEPS = {
  async make() {
    const v = await visitor({ at: site.url });
    await v.id('make-own').click();
    await build(v, site.url);
    check('make: the picture follows what is typed', /Doubt.*Weak spot.*Sceptic.*Verdict.*Recommendation.*Judge/s.test((await v.id('studio-picture').innerText()).replace(/\n/g, ' ')), await v.id('studio-picture').innerText());
    await v.id('studio-try').click();
    check('make: Try says what is missing and goes there', /Type a question/.test(await v.id('studio-gaps').innerText()) && await v.id('studio-question').evaluate((el) => el === document.activeElement));
    await v.shot('studio-edit');
    await v.id('studio-question').fill('Should we move the team to a new office?');
    await v.id('studio-try').click();
    await v.finished();
    const s = await v.state();
    check('make: the map follows the method', s.method === 'studio' && s.studio.name === 'Two questions' && s.types.includes('risk') && s.types.includes('recommendation') && ['Sceptic', 'Judge'].every((a) => s.authors.includes(a)), JSON.stringify(s));
    await v.shot('studio-map');
    await v.page.reload();
    await v.page.waitForFunction((n) => window.__fs?.store.state.nodes.size === n, s.items);
    check('make: it is still there after a reload', (await v.state()).studio?.name === 'Two questions' && (await v.id('method-select').locator('option').first().innerText()) === 'Two questions');

    await v.id('composer-input').fill('What would the cheapest answer be?');
    await v.page.keyboard.press('Enter');
    await v.page.waitForFunction((n) => window.__fs.store.state.nodes.size > n, s.items);
    await v.finished();
    check('make: a second question goes on with the same team', (await v.state()).items > s.items);

    const second = await v.tab(v.page.url());
    await second.page.waitForFunction(() => window.__fs?.store.state.nodes.size > 5);
    check('make: another tab has the method too', (await second.state()).studio?.name === 'Two questions');
    check('make: no errors on the page', !v.errors.length, v.errors.join(' | '));
    await v.context.close();
  },
  async pass() {
    const v = await visitor();
    await build(v, site.url);
    await v.id('studio-link').click();
    await v.id('studio-link').filter({ hasText: 'Link copied' }).waitFor();
    const link = await v.page.evaluate(() => navigator.clipboard.readText());
    const other = await visitor({ at: link });
    await other.id('studio-name').waitFor();
    check(`pass: a link brings the whole method (${link.length} characters)`, await other.id('studio-name').inputValue() === 'Two questions' && await other.id('studio-agent-label').first().inputValue() === 'Weak spot' && /shared/.test(await other.id('studio-note').innerText()));
    check('pass: and leaves no trace in the address', new URL(other.page.url()).hash === '');
    await other.page.goto(`${link.slice(0, -9)}`);
    await other.id('studio-note').waitFor();
    check('pass: a damaged link says so', /incomplete/.test(await other.id('studio-note').innerText()) && await other.id('studio-own-open').count() === 1);

    await v.id('studio-question').fill('Should we move the team?');
    await v.id('studio-try').click();
    await v.finished();
    await v.id('share').click();
    const map = await v.page.evaluate(async () => { const { packMap } = window.__fs.share || {}; return packMap ? packMap() : null; });
    const button = v.page.getByRole('button', { name: /copy.*link/i }).first();
    await button.click();
    await v.page.waitForFunction(() => navigator.clipboard.readText().then((t) => /#m1=/.test(t)));
    const third = await visitor({ at: map || await v.page.evaluate(() => navigator.clipboard.readText()) });
    await third.page.waitForFunction(() => window.__fs?.store.state.nodes.size > 5);
    check('pass: a shared map brings its method', (await third.state()).studio?.name === 'Two questions');
    await third.id('method-select').selectOption('to-studio');
    await third.id('method-offer-start').click();
    await third.id('studio-name').waitFor();
    check('pass: which can be opened and changed from there', await third.id('studio-name').inputValue() === 'Two questions');
    await third.id('studio-name').fill('Mine now');
    await third.page.goBack();
    await third.page.waitForFunction(() => window.__fs?.store.state.nodes.size > 5);
    check('pass: the map keeps the method it was made with', (await third.state()).studio?.name === 'Two questions');
    check('pass: no errors on the pages', ![...v.errors, ...other.errors, ...third.errors].length, [...v.errors, ...other.errors, ...third.errors].join(' | '));
    for (const x of [v, other, third]) await x.context.close();
  },
  async edit() {
    const v = await visitor({ at: `${site.url}studio/` });
    await v.id('studio-start').first().click();
    const stages = () => v.id('studio-stage').evaluateAll((els) => els.map((e) => e.value));
    const at = () => v.id('studio-agent-stage').evaluateAll((els) => els.map((e) => e.selectedOptions[0].textContent));
    const was = await at();
    await v.page.getByRole('button', { name: 'Move stage 2 down' }).click();
    check('edit: agents stay with their stage when it moves', (await stages())[2] === 'What happened' && JSON.stringify(await at()) === JSON.stringify(was), JSON.stringify(await at()));
    await v.page.getByRole('button', { name: 'Remove stage 2' }).click();
    check('edit: and go to a neighbour when it is removed', (await stages()).length === 3 && (await at()).every((x) => ['Looking back', 'What happened', 'Next time'].includes(x)), JSON.stringify(await at()));
    for (let i = 0; i < 3; i++) await v.id('studio-add-stage').click();
    check('edit: six stages at most', !await v.id('studio-add-stage').count());
    await v.id('studio-agent-job').nth(1).focus();
    await v.id('studio-agent-makes').nth(1).selectOption('option');
    check('edit: the focus stays where it was', await v.id('studio-agent-makes').nth(1).evaluate((el) => el === document.activeElement));
    await v.page.reload();
    await v.id('studio-own-open').click();
    check('edit: everything typed is kept', (await stages()).length === 6 && await v.id('studio-agent-makes').nth(1).inputValue() === 'option');
    await v.id('studio-all').click();
    await v.page.getByRole('button', { name: 'Delete “Retrospective”' }).click();
    await v.page.getByRole('button', { name: 'Delete', exact: true }).click();
    check('edit: a method goes after a second press', !await v.id('studio-own-open').count());
    check('edit: no errors on the page', !v.errors.length, v.errors.join(' | '));
    await v.context.close();
  },
  async choose() {
    const v = await visitor();
    for (const name of ['First one', 'Second one']) await build(v, site.url, name);
    await v.page.goto(site.url);
    await v.id('method-studio').click();
    await v.id('own-select').waitFor();
    check('choose: the last one worked on comes first', (await v.state()).studio.name === 'Second one');
    await v.id('own-select').selectOption({ label: 'First one' });
    await v.page.waitForFunction(() => window.__fs.store.state.settings.studio.name === 'First one');
    check('choose: the start page follows', await v.page.getByRole('heading', { level: 1, name: 'First one' }).count() === 1);
    await v.shot('studio-choose');
    await v.id('method-futures').click();
    await v.page.waitForFunction(() => !window.__fs.store.state.settings.studio);
    check('choose: back to a method of the house', (await v.state()).method === 'futures');
    await v.id('starter-prompt').first().click();
    await v.finished();
    await v.id('method-select').selectOption({ label: 'Second one' });
    await v.id('method-offer-start').click();
    await v.page.waitForFunction(() => window.__fs?.store.state.settings.studio?.name === 'Second one');
    check('choose: a map leads to a new one with the same question', /library of things/.test(await v.id('composer-input').inputValue()));
    check('choose: no errors on the page', !v.errors.length, v.errors.join(' | '));
    await v.context.close();
    const m = await visitor({ viewport: { width: 360, height: 740 }, isMobile: true, hasTouch: true });
    await build(m, site.url);
    check('choose: the Studio fits a phone', await m.page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    await m.page.goto(site.url);
    await m.id('method-studio').tap();
    await m.page.waitForFunction(() => window.__fs.store.state.settings.studio);
    check('choose: and so do four tabs', await m.id('method-studio').evaluate((el) => el.getBoundingClientRect().right <= innerWidth));
    await m.context.close();
  },
  async together() { // one map with an own method, open in two tabs
    const v = await visitor();
    for (const name of ['First one', 'Second one']) await build(v, site.url, name);
    await v.page.goto(site.url);
    const named = (t, name) => t.page.waitForFunction((n) => (window.__fs?.store.state.settings.studio?.name ?? null) === n, name, { timeout: 4000 }).then(() => true, () => false);
    await v.id('method-studio').click();
    await v.page.waitForURL(/\?s=/);
    const other = await v.tab(v.page.url());
    check('together: a second tab opens with the method', await named(other, 'Second one'));
    await v.id('own-select').selectOption({ label: 'First one' });
    check('together: another one picked is picked in both', await named(other, 'First one') && await other.page.getByRole('heading', { level: 1, name: 'First one' }).count() === 1);
    await other.id('method-research').click();
    check('together: and a method of the house leaves nothing of it', await named(v, null) && (await v.state()).method === 'research');
    await v.id('method-studio').click();
    await named(other, 'First one');
    await other.id('composer-input').fill('Should we move the team to a new office?');
    await other.page.keyboard.press('Enter');
    await Promise.all([v.finished(), other.finished()]);
    const [one, two] = [await v.state(), await other.state()];
    check('together: the team works in both', two.authors.includes('Judge') && one.types.includes('risk') && JSON.stringify([one.items, one.studio, one.method]) === JSON.stringify([two.items, two.studio, two.method]), JSON.stringify([one, two]));
    check('together: no errors on the page', !v.errors.length, v.errors.join(' | '));
    await v.context.close();
  },
  async twice() { // the same method in two tabs, on an older map, behind Back
    const v = await visitor();
    await build(v, site.url);
    const b = await v.tab(`${site.url}studio/`);
    await b.id('studio-own-open').click();
    await b.id('studio-agent-job').first().fill('Say what could be wrong, and for whom.');
    await v.page.waitForFunction(() => document.querySelector('[data-testid=studio-agent-job]').value.endsWith('for whom.'));
    await v.id('studio-name').fill('Three questions');
    await b.page.waitForFunction(() => document.querySelector('[data-testid=studio-name]').value === 'Three questions');
    const kept = await v.page.evaluate(() => JSON.parse(localStorage.getItem('ft-methods')));
    check('twice: two tabs keep what was typed in either', kept.length === 1 && kept[0].draft.name === 'Three questions' && kept[0].draft.team[0].job.endsWith('for whom.'), JSON.stringify(kept));
    await b.page.close();

    await v.page.goto(site.url);
    await v.id('method-studio').click();
    await v.id('welcome-studio').click();
    await v.id('studio-name').fill('Four questions');
    await v.page.goBack();
    await v.page.waitForFunction(() => window.__fs?.store.state.settings.studio?.name === 'Four questions');
    check('twice: Back to a start page brings the method as it is now', true);
    await v.id('composer-input').fill('Should we move?');
    await v.page.keyboard.press('Enter');
    await v.finished();
    const map = v.page.url();
    await v.page.goto(`${site.url}studio/`);
    await v.id('studio-own-open').click();
    await v.id('studio-name').fill('Five questions');
    await v.page.goto(map);
    await v.page.waitForFunction(() => window.__fs?.store.state.nodes.size > 5);
    await v.id('method-select').selectOption('to-studio');
    await v.id('method-offer-start').click();
    await v.id('studio-name').waitFor();
    check('twice: the method of an older map opens as it was', await v.id('studio-name').inputValue() === 'Four questions' && /as this map has it/.test(await v.id('studio-note').innerText()));
    await v.page.goto(`${site.url}studio/`);
    check('twice: looking at it does not bring it back into the list', await v.id('studio-own-open').count() === 1 && /Five/.test(await v.id('studio-own-open').innerText()));

    await v.page.goto(map);
    await v.page.waitForFunction(() => window.__fs?.store.state.nodes.size > 5);
    await v.id('method-select').focus();
    await v.page.keyboard.press('End');
    await v.page.waitForTimeout(400);
    check('twice: a key in the menu of a map asks before it leaves', v.page.url() === map && await v.id('method-offer-start').isVisible());
    check('twice: no errors on the page', !v.errors.length, v.errors.join(' | '));
    await v.context.close();
  },
  async gaps() {
    const v = await visitor({ viewport: { width: 360, height: 740 }, isMobile: true, hasTouch: true });
    await build(v, site.url);
    await v.id('studio-add-stage').tap();
    await v.id('studio-question').fill('Should we move?');
    await v.id('studio-try').tap();
    const seen = () => v.id('studio-gaps').evaluate((el) => { const r = el.getBoundingClientRect(); return r.top >= 0 && r.bottom <= innerHeight; });
    check('gaps: a stage without a name is named, where one can see it', /Name stage 4/.test(await v.id('studio-gaps').innerText()) && await seen(), await v.id('studio-gaps').innerText());
    await v.id('studio-stage').nth(3).fill('After');
    check('gaps: and it goes when that is done', await v.id('studio-gaps').isHidden());
    await v.id('studio-agent-job').nth(1).fill('');
    await v.id('studio-link').tap();
    check('gaps: so does an agent without a job, also for a link', /Tell agent 2/.test(await v.id('studio-gaps').innerText()) && await seen());
    await v.context.close();
    const many = await visitor({ at: `${site.url}studio/` });
    await many.page.evaluate((own) => localStorage.setItem('ft-methods', JSON.stringify([own, ...Array.from({ length: 25 }, (_, i) => ({ id: `x${i}`, at: 1, shared: true, draft: { name: `S${i}` } })), { ...own, id: 'old', draft: { ...own.draft, name: 'My oldest' } }])),
      { id: 'mine', at: 2, draft: { name: 'Mine', stages: ['A', 'B'], team: [{ name: 'X', job: 'Look.', makes: 'risk', stage: 1 }], names: {}, examples: [] } });
    const link = await many.page.evaluate(async () => { const m = JSON.parse(localStorage.getItem('ft-methods'))[0].draft; m.name = 'From a link'; const s = new Blob([JSON.stringify(m)]).stream().pipeThrough(new CompressionStream('deflate')); const b = new Uint8Array(await new Response(s).arrayBuffer()); return btoa(String.fromCharCode(...b)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, ''); });
    await many.page.goto(`${site.url}#x`);
    await many.page.goto(`${site.url}studio/#s1=${link}`);
    await many.id('studio-name').waitFor();
    const names = await many.page.evaluate(() => JSON.parse(localStorage.getItem('ft-methods')).map((m) => m.draft.name));
    check('gaps: a method from a link never pushes out one of the visitor\'s own', names[0] === 'From a link' && names.includes('Mine') && names.includes('My oldest') && names.length === 22, names.join());
    await many.context.close();
  },
  async blocked() {
    const v = await visitor();
    await v.page.addInitScript(() => { for (const k of ['localStorage', 'sessionStorage']) Object.defineProperty(window, k, { get() { throw new DOMException('blocked', 'SecurityError'); } }); });
    await build(v, site.url);
    check('blocked: the Studio says that nothing is kept', /does not keep/.test(await v.id('studio-kept').innerText()));
    await v.id('studio-question').fill('Should we move?');
    await v.id('studio-try').click();
    await v.page.waitForTimeout(1200);
    check('blocked: Try does not lose the method without a word', await v.id('studio-gaps').isVisible().catch(() => false), v.page.url());
    check('blocked: no errors on the page', !v.errors.length, v.errors.join(' | '));
    await v.context.close();
  },
  async node() { // the server that keeps the maps itself
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ft-studio-'));
    const server = spawn(process.execPath, ['server/index.js'], { env: { ...process.env, VERCEL: '', FS_MOCK: '1', FS_MOCK_SPEED: '0.2', FS_DATA_DIR: dir, PORT: '4791' }, stdio: 'ignore' });
    try {
      const base = 'http://localhost:4791/';
      for (let i = 0; i < 50 && !await fetch(`${base}healthz`).then((r) => r.ok, () => false); i++) await new Promise((r) => setTimeout(r, 100));
      const v = await visitor();
      await build(v, base);
      await v.id('studio-question').fill('Should we move the team?');
      await v.id('studio-try').click();
      await v.finished();
      const s = await v.state();
      check('node: the map follows the method', s.studio?.name === 'Two questions' && s.authors.includes('Judge'));
      const other = await visitor({ at: v.page.url() });
      await other.page.waitForFunction(() => window.__fs?.store.state.nodes.size > 5);
      check('node: whoever opens the map has it too', (await other.state()).studio?.name === 'Two questions');
      check('node: no errors on the pages', ![...v.errors, ...other.errors].length, [...v.errors, ...other.errors].join(' | '));
      await v.context.close(); await other.context.close();
    } finally { server.kill(); fs.rmSync(dir, { recursive: true, force: true }); }
  },
};

if (shots) fs.mkdirSync(shots, { recursive: true });
for (const [name, step] of Object.entries(STEPS)) {
  if (only && !only.includes(name)) continue;
  try { await step(); } catch (err) { check(`${name}: finished`, false, String(err.message).split('\n').slice(0, 3).join(' ')); }
}
await browser.close();
site.close();
console.log(failed ? `${failed} failed` : 'all good');
process.exit(failed ? 1 : 0);
