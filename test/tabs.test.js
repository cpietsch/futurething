// One map in several tabs of a browser (public/tabs.js), and what a change is (public/changes.js).
import { test, mock } from 'node:test';
import assert from 'node:assert/strict';
import { browserModule } from './browser-module.js';

const { serverView, changed } = await browserModule('changes.js');
const { joinTabs, digest } = await browserModule('tabs.js');
const { createStore } = await browserModule('store.js');

const critic = { kind: 'agent', id: 'critic', name: 'Critic' };
const me = { kind: 'person', id: 'p_me', name: 'Ada' };
const NODE = { id: 'x', type: 'consequence', text: 'X', status: 'proposed', version: 1, branch: 'main', author: critic };
const EDGE = { id: 'e', from: 'idea', to: 'x', verb: 'may_lead_to', because: 'b', assumptions: ['a'], evidence: [], status: 'proposed', version: 1, branch: 'main', author: critic };
const map = (nodes = [NODE], edges = []) => ({ seq: 0, settings: { horizon: 2040 }, nodes, edges, branches: [] });
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

function storeWith(snapshot) {
  const s = createStore();
  s.applyWelcome({ session: 's_test', you: me, settings: snapshot.settings, snapshot, messages: [] });
  let seq = 0;
  return Object.assign(s, { put: (env) => s.applyOps([{ ...env, seq: ++seq }]) });
}

test('an answer changes only what it changed, not what happened since it was asked', () => {
  const s = storeWith(map([NODE], [EDGE])), news = serverView(s.exportSnapshot());
  const ask = (env) => serverView(s.exportSnapshot())(env); // a request made and answered now
  s.put(ask({ actor: me, effects: { nodes: [{ ...NODE, text: 'X, by me', version: 2, protected: true }] } }));
  s.put(ask({ actor: me, effects: { edges: [{ ...EDGE, status: 'superseded', prevStatus: 'proposed', supersededBy: me }] } }));
  // Asked before both: whole copies of the map as it was then.
  s.put(news({ actor: me, effects: { nodes: [{ ...NODE, status: 'contested', objections: [{ id: 'o1', by: me, text: 'No' }] }] } }));
  s.put(news({ actor: critic, effects: { edges: [{ ...EDGE, assumptions: ['a', 'a2'], status: 'held', version: 2 }] } }));
  const x = s.state.nodes.get('x'), e = s.state.edges.get('e');
  assert.deepEqual([x.text, x.status, x.version, x.protected, x.objections.length], ['X, by me', 'contested', 2, true, 1]);
  assert.deepEqual([e.status, e.prevStatus, e.assumptions, e.version], ['superseded', 'proposed', ['a', 'a2'], 2]);
});

test('two changes of one item come out the same in either order', () => {
  const news = () => serverView(map());
  const object = (id) => news()({ effects: { nodes: [{ ...NODE, status: 'contested', objections: [{ id, by: me, text: id }] }] } }).changes.nodes[0];
  const star = news()({ effects: { nodes: [{ ...NODE, prefs: [{ by: me, at: '1' }] }] } }).changes.nodes[0];
  const remove = news()({ effects: { nodes: [{ ...NODE, status: 'superseded', prevStatus: 'proposed', supersededBy: me }] } }).changes.nodes[0];
  const both = changed(changed(NODE, object('o1'), true), object('o2'), true);
  assert.deepEqual(both.objections.map((o) => o.id), ['o1', 'o2']);
  assert.equal(changed(changed(both, star, true), star, true).prefs.length, 1, 'one star each');
  for (const [a, b] of [[object('o1'), remove], [remove, object('o1')]]) assert.equal(changed(changed(NODE, a, true), b, true).status, 'superseded');
});

test('settings somebody picked meanwhile stay', () => {
  const s = storeWith(map()), news = serverView(s.exportSnapshot());
  s.setSettingsLocal({ intent: 'critique' });
  s.put(news({ actor: critic, effects: { settings: { ...s.state.settings, intent: 'speculation', horizon: 2050 } } }));
  assert.deepEqual([s.state.settings.intent, s.state.settings.horizon], ['critique', 2050]);
});

/** A tab: its map is the list of texts it shows. */
function tab(t, lines = [], extra = {}) {
  const me = { lines, stopped: [], left: 0 };
  me.give = () => ({ snapshot: map([]), messages: me.lines.map((text) => ({ id: text, text })) });
  me.tabs = joinTabs('s_test', {
    show: (msg) => { me.lines = [...new Set([...me.lines, msg.message?.text || `${msg.agent} ${msg.state}`])]; },
    stop: (...a) => me.stopped.push(a), give: me.give, running: () => me.running || [], busy: () => false,
    take: (m) => { me.lines = m.messages.map((x) => x.text); return true; }, alone: () => { me.left++; }, ...extra,
  });
  t.after(() => me.tabs.close());
  return me;
}
const line = (text, state = 'done') => ({ t: 'message', message: { id: text, text, state } });

test('tabs tell each other what happens, and a later one gets the whole', async (t) => {
  const a = tab(t, ['question']), b = tab(t, ['question']);
  a.tabs.tell(line('from a'), 'r1');
  b.tabs.tell(line('from b'), 'r2');
  a.tabs.stop('asks', [1, a.tabs.id]);
  await wait(30);
  assert.deepEqual([a.lines, b.lines], [['question', 'from b'], ['question', 'from a']], 'its own it shows itself');
  assert.deepEqual([a.stopped, b.stopped], [[], [['asks', [1, a.tabs.id]]]]);
  a.lines = b.lines = ['question', 'from a', 'from b'];
  const c = tab(t, ['question']);
  c.tabs.ask();
  await wait(30);
  assert.deepEqual(c.lines, ['question', 'from a', 'from b']);
  await wait(550);
  assert.equal(c.left, 0);
});

test('what is said while a tab waits for the map is not lost with the one it had', async (t) => {
  const a = tab(t, ['question', 'old']), c = tab(t, []);
  a.give = () => ({ snapshot: map([]), messages: [{ id: 'question', text: 'question' }] }); // the tab that answers has not heard the news yet
  a.tabs.close();
  const slow = tab(t, [], { give: () => ({ snapshot: map([]), messages: [{ id: 'question', text: 'question' }] }) });
  c.tabs.ask();
  c.tabs.tell(line('mine'));
  await wait(30);
  assert.deepEqual(c.lines, ['question', 'mine']);
  assert.ok(slow.lines.includes('mine'));
});

test('a tab with the same map is left as it is, and one alone finds out', async (t) => {
  const a = tab(t, ['question']);
  a.tabs.ask();
  await wait(550);
  assert.equal(a.left, 1);
  let taken = 0;
  const b = tab(t, ['question'], { take: () => { taken++; return true; } });
  b.tabs.ask();
  await wait(550);
  assert.deepEqual([taken, b.left], [0, 0]);
  assert.notEqual(digest(a.give()), digest({ ...a.give(), messages: [] }));
});

test('two tabs that both ask do not confirm each other: only one that knows answers', async (t) => {
  const b = tab(t, ['question']), c = tab(t, ['question']), a = tab(t, ['question', 'newer']); // a hears them last
  b.tabs.ask(); c.tabs.ask();
  await wait(30);
  assert.deepEqual([b.lines, c.lines], [['question', 'newer'], ['question', 'newer']]);
});

test('an answer that comes late still counts, with what happened since', async (t) => {
  const b = tab(t, ['question']);
  const asked = b.tabs.ask();
  await asked; // nobody in time: it goes on by itself
  assert.equal(b.left, 1);
  b.tabs.tell(line('mine'));
  b.lines.push('mine');
  const late = new BroadcastChannel('ft-map:s_test');
  t.after(() => late.close());
  late.postMessage({ kind: 'map', from: 't_slow', to: b.tabs.id, ask: 1, map: { snapshot: map([]), messages: [{ id: 'question', text: 'question' }, { id: 'missed', text: 'missed' }] }, at: [] });
  await wait(30);
  assert.deepEqual(b.lines, ['question', 'missed', 'mine']);
});

test('a tab that slept answers every question it missed: only the answer to the last one counts', async (t) => {
  const b = tab(t, ['question']), slow = new BroadcastChannel('ft-map:s_test');
  t.after(() => slow.close());
  const answer = (ask, texts) => slow.postMessage({ kind: 'map', from: 't_slow', to: b.tabs.id, ask, map: { snapshot: map([]), messages: texts.map((text) => ({ id: text, text })) }, at: [] });
  await b.tabs.ask();
  b.tabs.tell(line('mine'));
  b.lines.push('mine');
  await b.tabs.ask();
  answer(1, ['question']); // the map as it was before 'mine' reached it
  await wait(30);
  assert.deepEqual(b.lines, ['question', 'mine']);
  answer(2, ['question', 'missed', 'mine']);
  await wait(30);
  assert.deepEqual(b.lines, ['question', 'missed', 'mine']);
});

test('a tab that is asked while it asks itself answers once it knows', async (t) => {
  const a = tab(t, ['question', 'newer']);
  a.tabs.ask();
  await wait(100);
  const b = tab(t, ['question']);
  await b.tabs.ask();
  assert.deepEqual([a.left, b.left, b.lines], [1, 0, ['question', 'newer']]);
});

test('an agent at work in two tabs is at rest once both are done', async (t) => {
  const a = tab(t), b = tab(t);
  a.tabs.tell({ t: 'agent', agent: 'systems', state: 'writing' }, 'r1');
  await wait(20);
  assert.ok(b.tabs.isBusy('systems'));
  a.tabs.end('r1'); // stopped, but it did not say idle: b had the same agent at work
  await wait(20);
  assert.deepEqual([b.lines, b.tabs.isBusy('systems')], [['systems writing', 'systems idle'], false]);
});

test('a tab that goes silent leaves nothing at work in the others', async (t) => {
  const a = tab(t), b = tab(t);
  mock.timers.enable({ apis: ['setTimeout'] });
  t.after(() => mock.timers.reset());
  a.tabs.tell({ t: 'agent', agent: 'systems', state: 'writing' }, 'r1');
  await new Promise(setImmediate); await new Promise(setImmediate);
  assert.deepEqual([b.lines, b.tabs.isBusy('systems')], [['systems writing'], true]);
  mock.timers.tick(39000);
  a.tabs.alive('r1');
  await new Promise(setImmediate); await new Promise(setImmediate);
  mock.timers.tick(39000);
  assert.ok(b.tabs.isBusy('systems'), 'a sign of life is enough');
  mock.timers.tick(2000);
  assert.deepEqual([b.lines, b.tabs.isBusy('systems')], [['systems writing', 'systems idle'], false]);
});
