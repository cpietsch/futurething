// Screenshots and a frame-time measurement of the helix demo in Chromium (Playwright).
// Usage: node test/helix-shot.mjs   -> test-results/helix-*.png, prints console errors and timings.

import { createRequire } from 'node:module';
const { chromium } = createRequire(import.meta.url)('playwright'); // global dev tooling, resolved via NODE_PATH
import { mkdir } from 'node:fs/promises';
import { start } from './helix-demo-server.mjs';

const PORT = 8799;
const OUT = new URL('../test-results/', import.meta.url).pathname;
await mkdir(OUT, { recursive: true });
const server = await start(PORT);
const browser = await chromium.launch();
const errors = [];
const only = process.argv[2];

async function open(query = '', viewport = { width: 1440, height: 900 }) {
  const page = await browser.newPage({ viewport, deviceScaleFactor: 1 });
  page.on('console', (m) => { if ((m.type() === 'error' || m.type() === 'warning') && !/GPU stall due to ReadPixels/.test(m.text())) errors.push(`[${query}] ${m.type()}: ${m.text()}`); });
  page.on('pageerror', (e) => errors.push(`[${query}] pageerror: ${e.message}`));
  await page.goto(`http://localhost:${PORT}/helix-demo.html${query}`);
  await page.waitForFunction(() => window.__ready && window.helix);
  await page.evaluate(() => document.fonts?.ready);
  return page;
}
const settle = (page, ms = 900) => page.waitForTimeout(ms);
const want = (name) => !only || name.includes(only);

try {
  if (want('main')) {
    const page = await open('');
    await settle(page, 1500);
    await page.screenshot({ path: OUT + 'helix-main.png' });
    // turn by dragging, then let inertia settle
    const box = await page.locator('#map').boundingBox();
    await page.mouse.move(box.x + box.width * 0.45, box.y + 400);
    await page.mouse.down();
    for (let i = 1; i <= 10; i++) await page.mouse.move(box.x + box.width * 0.45 + i * 22, box.y + 400);
    await page.mouse.up();
    await settle(page, 2200);
    await page.screenshot({ path: OUT + 'helix-rotated.png' });
    // hover and select a node: c_fares
    const pos = await page.evaluate(() => window.helix.project('c_nearby'));
    console.log('project(c_nearby) after turn', pos);
    const sel = await page.evaluate(() => { const p = window.helix._debug.places().get('sc_van'); return p && { x: p.x }; });
    await page.evaluate(() => window.helix.frame('sc_van'));
    await settle(page, 1200);
    const van = await page.evaluate(() => window.helix.project('sc_van'));
    await page.mouse.click(box.x + van.x, box.y + van.y);
    await settle(page, 600);
    console.log('selected after click:', await page.locator('#out').textContent());
    await page.screenshot({ path: OUT + 'helix-selected.png' });
    const ft = await page.evaluate(() => window.helix._debug.measure(120));
    console.log('frame time (fixture, turning):', ft);
    await page.close();
  }
  if (want('travel')) {
    const page = await open('');
    await settle(page, 800);
    const box = await page.locator('#map').boundingBox();
    await page.mouse.move(box.x + 500, box.y + 450);
    // pinch-zoom (ctrl+wheel), then scroll down in time
    await page.keyboard.down('Control'); await page.mouse.wheel(0, -60); await page.keyboard.up('Control');
    await page.mouse.wheel(0, 500);
    await settle(page, 900);
    const v = await page.evaluate(() => ({ zoom: window.helix._debug.view.zoom, camY: window.helix._debug.view.camY }));
    console.log('after zoom+scroll', v);
    await page.screenshot({ path: OUT + 'helix-travel.png' });
    await page.close();
  }
  if (want('early')) {
    const page = await open('?grow');
    for (const ms of [250, 500, 1000]) { await page.waitForTimeout(ms === 250 ? 250 : ms / 2); await page.screenshot({ path: OUT + `helix-early-${ms}.png`, clip: { x: 600, y: 0, width: 600, height: 300 } }); }
    await page.close();
  }
  if (want('grow')) {
    const page = await open('?grow');
    await settle(page, 700);
    await page.screenshot({ path: OUT + 'helix-grow-0.7s.png' });
    await settle(page, 2300);
    await page.screenshot({ path: OUT + 'helix-grow-3s.png' });
    await page.close();
  }
  if (want('idea')) {
    const page = await open('?idea');
    await settle(page, 1000);
    await page.screenshot({ path: OUT + 'helix-idea-1s.png' });
    await page.close();
  }
  if (want('stress')) {
    const page = await open('?stress=300');
    await settle(page, 1500);
    await page.screenshot({ path: OUT + 'helix-stress.png' });
    const ft = await page.evaluate(() => window.helix._debug.measure(120));
    console.log('frame time (300 nodes, turning):', ft);
    await page.close();
  }
  if (want('checks')) {
    const page = await open('');
    await settle(page, 800);
    const box = await page.locator('#map').boundingBox();
    const r = await page.evaluate(async () => {
      const h = window.helix, out = {};
      const { fixture } = await import('./helix/fixture.js');
      const v = h._debug.view;
      // 1. new items never move the camera or the selection
      h.select(['c_fares']);
      const before = { rot: v.rot, camY: v.camY };
      const extra = Array.from({ length: 20 }, (_, i) => ({ id: 'new' + i, type: 'consequence', text: 'New claim ' + i, year: 2031 + (i % 8), author: { kind: 'agent', id: 'systems', name: 'Systems' }, status: 'proposed', branch: 'main', version: 1 }));
      const extraE = extra.map((n, i) => ({ id: 'ne' + i, from: 'c_fares', to: n.id, verb: 'may_lead_to', because: 'Test.', assumptions: ['a_travel'], evidence: [], author: n.author, status: 'proposed', branch: 'main', version: 1 }));
      h.update({ nodes: [...fixture.nodes, ...extra], edges: [...fixture.edges, ...extraE], settings: fixture.settings, selection: ['c_fares'] });
      const rel0 = h._debug.released();
      await new Promise((r) => setTimeout(r, 300));
      const rel1 = h._debug.released();
      await new Promise((r) => setTimeout(r, 260));
      const rel2 = h._debug.released();
      out.paced = [rel0 - fixture.nodes.length, rel1 - fixture.nodes.length, rel2 - fixture.nodes.length];
      out.cameraStill = v.rot === before.rot && v.camY === before.camY;
      h.flushArrivals();
      out.afterFlush = h._debug.released() - fixture.nodes.length;
      // 2. project is cheap
      const t0 = performance.now();
      for (let i = 0; i < 10000; i++) h.project(i % 2 ? 'c_nearby' : 'sc_van');
      out.project10k = performance.now() - t0;
      out.port = h.project('c_nearby');
      out.missing = h.project('nope');
      return out;
    });
    console.log('checks:', JSON.stringify(r));
    // 3. keyboard: focus the canvas, arrow down twice, Enter selects
    await page.locator('#map canvas').focus();
    await page.keyboard.press('ArrowDown'); await page.keyboard.press('ArrowDown');
    await page.keyboard.press('Enter');
    await settle(page, 300);
    console.log('keyboard selected:', await page.locator('#out').textContent());
    // clicking a label selects its node
    const lab = page.locator('.hx-label.on', { hasText: 'Branches specialise' });
    await lab.click();
    console.log('label click selected:', await page.locator('#out').textContent());
    await page.keyboard.press('Escape');
    // 4. hover a node shows its label, hover an edge
    const p = await page.evaluate(() => window.helix.project('c_fares'));
    await page.mouse.move(box.x + 10, box.y + 10);
    const q = await page.evaluate(() => { const pl = window.helix._debug.places().get('c_fares'); return pl; });
    await page.evaluate(() => window.helix.select(['c_nearby']));
    await settle(page, 400);
    await page.screenshot({ path: OUT + 'helix-select-contested.png' });
    // 5. reduced motion and dispose
    await page.evaluate(() => { window.helix.setReducedMotion(true); });
    await settle(page, 200);
    const disposed = await page.evaluate(() => { window.helix.dispose(); return document.querySelectorAll('.hx-root, .hx-label').length; });
    console.log('after dispose, helix DOM nodes left:', disposed);
    await page.close();
  }
} finally {
  await browser.close();
  server.close();
}
console.log(errors.length ? 'CONSOLE:\n' + errors.join('\n') : 'no console errors');
