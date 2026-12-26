// What keeps a map whole in the browser: closing what a stream left open (settle.js), the link that
// carries a map and the map as text (share.js), copies (saved.js), and the start page in index.html.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import zlib from 'node:zlib';
import { S2C } from '../shared/protocol.js';
import { LIMITS, cleanMap, cleanMessages } from '../shared/clean.js';
import { browserModule } from './browser-module.js';

const stored = new Map();
const localStorage = { getItem: (k) => stored.get(k) ?? null, setItem: (k, v) => { stored.set(k, v); }, removeItem: (k) => { stored.delete(k); } };
globalThis.window = { localStorage };
const { openWork, settledMessages, unfinishedDraft, stoppedQuestion } = await browserModule('settle.js');
const { packMap, unpackMap, mapAsText } = await browserModule('share.js');
const { copyMap, listMaps, loadMap } = await browserModule('saved.js');

const read = (f) => fs.readFileSync(new URL(`../public/${f}`, import.meta.url), 'utf8');
const you = { kind: 'person', id: 'p_ada12', name: 'Ada' };
const systems = { kind: 'agent', id: 'systems', name: 'Systems' };
const node = (id, type, text, extra = {}) => ({ id, type, text, status: 'proposed', version: 1, branch: 'main', author: systems, at: '2026-12-20T10:00:00.000Z', ...extra });
const edge = (id, from, verb, to, extra = {}) => ({ id, from, verb, to, status: 'proposed', version: 1, branch: 'main', author: systems, ...extra });
const map = () => ({
  snapshot: {
    seq: 9, settings: { method: 'futures', horizon: 2040, paused: false },
    nodes: [
      node('idea', 'idea', 'What if tools were shared?', { author: you, status: 'accepted' }),
      node('n_shelf', 'consequence', 'Every street has a shelf', { detail: 'With a lock.', prefs: [{ by: you, at: '2026-12-20T10:00:00.000Z' }] }),
      node('n_trust', 'assumption', 'Neighbours bring things back', { status: 'contested', inferred: true, objections: [{ text: 'Mine never came back', by: you, at: '2026-12-20T10:00:00.000Z' }] }),
      node('n_pilot', 'signal', 'A pilot in three streets', { source: { publisher: 'City report', passage: 'Nine in ten came back.', url: 'https://example.org/pilot', state: 'attached' } }),
    ],
    edges: [
      edge('e_lead', 'idea', 'may_lead_to', 'n_shelf', { because: 'Short walks matter.', assumptions: ['n_trust'] }),
      edge('e_rest', 'n_shelf', 'rests_on', 'n_trust'),
      edge('e_proof', 'n_pilot', 'evidence_for', 'n_trust', { because: 'Most returned them' }),
    ],
    branches: [],
  },
  messages: [
    { id: 'm_ask', role: 'person', author: you, text: 'What if tools were shared?', round: 1, contributions: ['idea'], state: 'done', at: '2026-12-20T10:00:00.000Z' },
    { id: 'm_sys', role: 'agent', author: systems, text: 'Every street has a shelf', round: 1, contributions: ['n_shelf', 'e_lead'], state: 'done' },
    { id: 'm_back', role: 'orchestrator', author: { kind: 'agent', id: 'orchestrator', name: 'FutureThing' }, text: 'Who looks after it?', round: 1, contributions: [], state: 'done',
      actions: [{ kind: 'compare', label: 'Compare: a caretaker', params: { target: 'e_lead', assumption: 'n_trust', replacement: 'A caretaker lends them' } }] },
  ],
});

test('a stream that ends early leaves nothing at work', () => {
  const work = openWork();
  const line = (state, text = '') => ({ t: S2C.message, message: { id: `m_${state}${text}`, role: 'agent', text, state, round: 2 } });
  for (const m of [{ t: S2C.round, round: 2, state: 'started', question: 'Q' }, line('streaming'), line('streaming', 'Half a'), line('done', 'Whole'),
    { t: S2C.agent, agent: 'systems', state: 'writing' }, { t: S2C.agent, agent: 'critic', state: 'thinking' }, { t: S2C.agent, agent: 'scout', state: 'done' }]) work.note(m);
  assert.ok(work.isOpen);
  const out = work.close((agent) => agent === 'critic'); // busy in another stream
  assert.deepEqual(out.filter((m) => m.t === S2C.message).map((m) => [m.message.state, m.message.text]), [['cancelled', 'Stopped.'], ['cancelled', 'Half a']]);
  assert.deepEqual(out.filter((m) => m.t === S2C.agent).map((m) => [m.agent, m.state]), [['systems', 'idle']]);
  assert.deepEqual(out.filter((m) => m.t === S2C.round).map((m) => [m.round, m.state, m.question]), [[2, 'cancelled', 'Q']]);

  const whole = openWork();
  for (const state of ['started', 'closing', 'done']) whole.note({ t: S2C.round, round: 1, state });
  assert.ok(!whole.isOpen && !whole.close().length);
});

test('a Compare that was cut off still offers the choice between the two', () => {
  const work = openWork();
  work.note({ t: S2C.compare, branch: 'b_1', changed: 'n_trust', state: 'regenerating', regenerated: ['n_x'], groups: {} });
  const [ready, offer] = work.close();
  assert.deepEqual([ready.state, ready.stopped, ready.regenerated], ['ready', true, ['n_x']]);
  assert.deepEqual(offer.message.actions.map((a) => [a.kind, a.params.branch, a.params.keep]), [['keep', 'b_1', 'both'], ['keep', 'b_1', 'original'], ['keep', 'b_1', 'variant']]);

  const branch = { id: 'b_1', base: 'main', changed: 'n_trust', replacement: 'x', state: 'open' };
  const saved = settledMessages({ snapshot: { branches: [branch, { ...branch, id: 'b_2', keep: 'both' }] }, messages: [{ id: 'm1', role: 'agent', text: '', state: 'streaming' }] });
  assert.deepEqual(saved.map((m) => [m.state, m.actions?.[0].params.branch]), [['cancelled', undefined], ['done', 'b_1']], 'only the open one without an offer');
  assert.equal(settledMessages({ snapshot: { branches: [branch] }, messages: saved }).length, 2, 'and only once');
});

test('a stopped question is offered again until something answers it', () => {
  const ask = { id: 'm1', role: 'person', text: 'Q', round: 1 };
  const frame = { id: 'm2', role: 'orchestrator', task: 'orchestrator:frame', text: 'Who?', round: 1 };
  const back = { id: 'm3', role: 'orchestrator', task: 'orchestrator:summary', text: 'Done', round: 1 };
  const rounds = (state) => new Map([[1, { round: 1, state, question: 'Q' }]]);
  assert.equal(unfinishedDraft([ask, frame])?.id, 'm1');
  assert.equal(unfinishedDraft([ask, frame, back]), null);
  assert.equal(stoppedQuestion({ messages: [ask, frame], rounds: rounds('cancelled') })?.id, 'm1');
  assert.equal(stoppedQuestion({ messages: [ask, frame], rounds: rounds('started') }), null, 'still running');
  assert.equal(stoppedQuestion({ messages: [ask, { id: 'x', role: 'person', _local: true }], rounds: rounds('cancelled') }), null, 'a new one is on its way');
  const later = { id: 'm4', role: 'orchestrator', text: '…', round: 2, contributions: ['n1'] };
  assert.equal(stoppedQuestion({ messages: [ask, later], rounds: rounds('cancelled') }), null);
  assert.equal(stoppedQuestion({ messages: [ask, { ...later, actions: [{ kind: 'keep' }] }], rounds: rounds('cancelled') })?.id, 'm1', 'a Compare is no answer');
});

test('the example maps are whole: nothing is dropped, everything a link or a button names is there', () => {
  for (const method of ['futures', 'decision', 'research']) {
    const map = JSON.parse(read(`examples/${method}.json`)), { snapshot: s, messages } = cleanMap(map);
    assert.equal(s.settings.method, method);
    assert.deepEqual([s.nodes.length, s.edges.length, messages.length], [map.snapshot.nodes.length, map.snapshot.edges.length, map.messages.length], method);
    const ids = new Set([...s.nodes, ...s.edges].map((x) => x.id));
    const named = [...s.edges.flatMap((e) => [e.from, e.to, ...e.assumptions, ...e.evidence]), ...messages.flatMap((m) => [...(m.contributions || []), ...(m.actions || []).map((a) => a.params.target)])];
    assert.deepEqual(named.filter((id) => !ids.has(id)), [], method);
    assert.equal(unfinishedDraft(messages), null, 'an example was answered');
    assert.ok(messages.find((m) => m.task === 'orchestrator:summary' && m.round === 2).actions.length, 'and offers a next step');
  }
});

test('a link carries the whole map, and nothing the page does not show', async () => {
  const link = await packMap(map());
  assert.match(link, /^m1=[\w-]+$/);
  const { snapshot, messages } = await unpackMap(link);
  assert.deepEqual(snapshot.nodes.map((n) => [n.type, n.text, n.status, n.branch]), map().snapshot.nodes.map((n) => [n.type, n.text, n.status, n.branch]));
  assert.deepEqual(snapshot.edges.map((e) => [e.verb, e.because || '']), map().snapshot.edges.map((e) => [e.verb, e.because || '']));
  const [ask, sys, back] = messages, shelf = snapshot.nodes[1], trust = snapshot.nodes[2];
  assert.deepEqual([snapshot.edges[0].from, snapshot.edges[0].to, snapshot.edges[0].assumptions], ['idea', shelf.id, [trust.id]], 'short ids still point at each other');
  assert.deepEqual([ask.contributions, sys.contributions], [['idea'], [shelf.id, snapshot.edges[0].id]]);
  assert.deepEqual(back.actions[0].params, { target: snapshot.edges[0].id, assumption: trust.id, replacement: 'A caretaker lends them' });
  assert.deepEqual([shelf.detail, shelf.prefs[0].by.name, trust.objections[0].text, snapshot.nodes[3].source.url], ['With a lock.', 'Ada', 'Mine never came back', 'https://example.org/pilot']);
  assert.ok(!JSON.stringify({ snapshot, messages }).includes(you.id), 'the ids of persons stay behind');
});

const deflated = (value) => `m1=${zlib.deflateSync(typeof value === 'string' ? value : JSON.stringify(value)).toString('base64url')}`;

test('a damaged, foreign or oversized link opens nothing', async () => {
  const link = await packMap(map());
  assert.ok(await unpackMap(`${link}.`), 'a full stop a chat app added does no harm');
  for (const bad of [link.slice(0, -9), link.replace('m1=', 'm9='), 'm1=', 'm1=####', deflated('no json'), deflated('null'), deflated({ snapshot: { nodes: [node('n1', 'claim', 'no question')] } }), `m1=${'A'.repeat(600000)}`]) {
    assert.equal(await unpackMap(bad), null, bad.slice(0, 40));
  }
  const bomb = deflated(' '.repeat(LIMITS.body * 20));
  assert.ok(bomb.length < 100000);
  assert.equal(await unpackMap(bomb), null, 'a small link must not unpack into something huge');
});

test('a map from outside is rebuilt from what the rules know', () => {
  const raw = map();
  raw.snapshot.nodes.push(node('n_bad', 'nonsense', 'x'), node('n_link', 'signal', 'y', { source: { publisher: 'p', url: 'javascript:alert(1)' } }));
  raw.snapshot.edges.push(edge('e_gone', 'idea', 'affects', 'n_nowhere'));
  raw.snapshot.nodes[1].evil = '<img onerror=1>';
  const { snapshot, messages } = cleanMap(raw);
  assert.ok(!snapshot.nodes.some((n) => n.id === 'n_bad') && !JSON.stringify(snapshot).includes('evil') && !JSON.stringify(snapshot).includes('javascript:'));
  assert.equal(snapshot.edges.length, 3, 'a link without both ends is left out');
  assert.equal(messages.length, 3);
  assert.equal(cleanMap({ snapshot: { nodes: [] } }), null);

  const say = { id: 'm1', role: 'agent', text: 'Hi' };
  const clean = cleanMessages([null, { ...say, role: 'admin' }, { ...say, id: '../x' }, { ...say, text: 5 },
    { ...say, text: 'a'.repeat(99999), state: 'dancing', task: 'x y', extra: 1, actions: [{ kind: 'explode', label: 'Go' }, { kind: 'keep', label: 'Keep', params: { branch: 'b1', keep: 'all', other: 1 } }] }]);
  assert.equal(clean.length, 1);
  assert.equal(clean[0].text.length, LIMITS.text);
  assert.deepEqual([clean[0].state, clean[0].task, clean[0].extra], [undefined, undefined, undefined]);
  assert.deepEqual(clean[0].actions, [{ kind: 'keep', label: 'Keep', params: { branch: 'b1' } }]);
});

test('a copied map is one of the visitor’s own, under a new id', () => {
  const id = copyMap(map());
  assert.match(id, /^s_[a-z0-9]{4,24}$/);
  assert.equal(loadMap(id).snapshot.nodes.length, 4);
  assert.equal(listMaps()[0].id, id);
  assert.notEqual(copyMap(map()), id);
  assert.equal(copyMap({ snapshot: {} }), null);
  const { setItem } = localStorage;
  localStorage.setItem = () => { throw new Error('full'); };
  assert.equal(copyMap(map()), null, 'the browser refuses');
  localStorage.setItem = setItem;
});

test('the map as text reads as sentences', () => {
  const { settings, nodes, edges } = map().snapshot;
  const text = mapAsText({ settings, nodes, edges });
  assert.match(text, /^# What if tools were shared\?\n/);
  assert.match(text, /- \*\*Every street has a shelf\*\* \(consequence.*preferred\)\n {2}- With a lock\.\n/);
  assert.match(text, /“What if tools were shared\?” may lead to this\. Why: Short walks matter\. This assumes “Neighbours bring things back”\./);
  assert.match(text, /Rests on “Neighbours bring things back”\./);
  assert.match(text, /Objection by Ada: Mine never came back\./);
  assert.match(text, /Source: City report, “Nine in ten came back”, https:\/\/example\.org\/pilot \(not checked\)/);
  assert.doesNotMatch(text, /undefined|null|\.\./);
});

test('the start page in index.html says what chat.js says when it takes over', () => {
  const welcome = /<div class="welcome"[\s\S]*?<\/div>\s*<\/div>/.exec(read('index.html'))[0];
  const shown = [...welcome.matchAll(/<(?:h1|p|span) class="(?:welcome-title|welcome-sub|starter-text)">([^<]*)</g)].map((m) => m[1]);
  const copy = /futures: \{([\s\S]*?)\n {2}\},/.exec(read('chat.js'))[1];
  const said = [...copy.matchAll(/'([^'\n]+)'/g)].map((m) => m[1]);
  assert.ok(said.length >= 5);
  assert.deepEqual(shown, said);
});
