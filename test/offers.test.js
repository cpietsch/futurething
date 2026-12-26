// What the chat reads out of a message (public/ui/offers.js), under Node: its one import from
// /shared is rewritten to a file URL.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const src = fs.readFileSync(path.join(ROOT, 'public/ui/offers.js'), 'utf8')
  .replace(/(['"])\/shared\/([^'"]+)\1/g, (_, q, p) => `${q}${pathToFileURL(path.join(ROOT, 'shared', p)).href}${q}`);
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ft-offers-'));
const tmp = path.join(dir, 'offers.mjs');
fs.writeFileSync(tmp, src);
process.on('exit', () => fs.rmSync(dir, { recursive: true, force: true }));
const { offerLabel, claimInQuestion } = await import(pathToFileURL(tmp).href);

test('buttons of maps made earlier are put as questions; new ones stay as they are', () => {
  const compare = (label, replacement) => offerLabel({ kind: 'compare', label, params: { replacement } }, 'Borrowing stays free');
  assert.equal(compare('Compare: borrowing costs more', 'Deposits make borrowing cost more'), 'What if deposits make borrowing cost more?');
  assert.equal(compare('Compare', ''), 'Change “Borrowing stays free”');
  assert.equal(compare('What if borrowing costs more?', 'Deposits make borrowing cost more'), 'What if borrowing costs more?');
  assert.equal(offerLabel({ kind: 'tangible', label: 'Make tangible: Saturday rota' }), 'Show a day in “Saturday rota”');
  assert.equal(offerLabel({ kind: 'premortem', label: 'Pre-mortem: Saturday-only closure' }), 'How could “Saturday-only closure” fail?');
  assert.equal(offerLabel({ kind: 'design-test', label: 'Design a test: agency churn' }), 'How could we check “agency churn”?');
  assert.equal(offerLabel({ kind: 'keep', label: 'Keep both' }), 'Keep both');
});

test('a Critic’s line is traced to the claim it is about, by the premise it repeats', () => {
  const items = {
    n_shop: { text: 'Traders campaign to end the trial early' }, n_van: { text: 'Traders lose the 8am van slot' },
    a_read: { text: 'Shopkeepers can read a dip as a trend' }, a_bays: { text: 'Shoppers occupy timed bays before the delivery slot' },
    e1: { from: 'n_shop', to: 'a_read', verb: 'rests_on' }, e2: { from: 'n_van', to: 'a_bays', verb: 'rests_on' },
    e3: { from: 'n_shop', to: 'a_bays', verb: 'contradicts' },
  };
  const item = (id) => items[id] || null;
  const contributions = ['a_read', 'e1', 'a_bays', 'e2', 'e3', 'gone'];
  assert.equal(claimInQuestion({ text: 'That link assumes shoppers occupy timed bays before 8am.', contributions }, item), 'n_van');
  assert.equal(claimInQuestion({ text: 'Jeder Laden hat Personal.', contributions }, item), 'n_shop');
  assert.equal(claimInQuestion({ text: 'Nothing to add.', contributions: [] }, item), null);
});
