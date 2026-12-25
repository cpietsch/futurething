import { test } from 'node:test';
import assert from 'node:assert/strict';
import { GraphStore } from '../server/graph.js';

const ana = { kind: 'person', id: 'p_ana', name: 'Ana' };
const ben = { kind: 'person', id: 'p_ben', name: 'Ben' };
const scout = { kind: 'agent', id: 'scout', name: 'Scout' };
const systems = { kind: 'agent', id: 'systems', name: 'Systems' };

let n = 0;
const opId = () => `op${++n}`;

function base() {
  const s = new GraphStore({ session: 's_test', settings: {} });
  const ok = (r) => { assert.equal(r.ok, true, r.error); return r.envelope; };
  ok(s.apply({ opId: opId(), actor: ana, op: { type: 'add_node', node: { id: 'idea', type: 'idea', text: 'A library of things in every neighbourhood', year: 2026 } } }));
  ok(s.apply({ opId: opId(), actor: systems, op: { type: 'add_node', node: { id: 'a1', type: 'assumption', text: 'Every branch stocks what its neighbours need' } } }));
  ok(s.apply({ opId: opId(), actor: scout, op: { type: 'add_node', node: { id: 's1', type: 'signal', text: 'Mitte lends drills at the owning branch', year: 2025, source: { publisher: 'Stadtbibliothek Mitte', url: 'https://example.org', passage: 'Collect and return at the branch.' } } } }));
  ok(s.apply({ opId: opId(), actor: systems, op: { type: 'add_node', node: { id: 'c1', type: 'consequence', text: 'Everyone borrows tools close to home', year: 2030 } } }));
  ok(s.apply({ opId: opId(), actor: systems, op: { type: 'add_edge', edge: { id: 'e1', from: 'idea', to: 'c1', verb: 'may_lead_to', because: 'a branch is near everyone', assumptions: ['a1'] } } }));
  return { s, ok };
}

const addNode = (s, actor, node, extra = {}) => s.apply({ opId: opId(), actor, op: { type: 'add_node', node }, ...extra });
const addEdge = (s, actor, edge, extra = {}) => s.apply({ opId: opId(), actor, op: { type: 'add_edge', edge }, ...extra });

test('add_node fills defaults by author kind', () => {
  const { s } = base();
  const r = addNode(s, scout, { type: 'driver', text: 'Budget pressure', year: '2027' }, { prompt: 'm_1', round: 2 });
  assert.equal(r.ok, true);
  const node = s.node(r.envelope.op.node.id);
  assert.match(node.id, /^n_/);
  assert.equal(node.status, 'proposed');
  assert.equal(node.version, 1);
  assert.equal(node.branch, 'main');
  assert.equal(node.year, 2027);
  assert.equal(node.prompt, 'm_1');
  assert.deepEqual(node.author, scout);
  assert.equal(r.envelope.round, 2);
  assert.equal(r.envelope.seq, s.seq);
  assert.equal(s.node('idea').status, 'accepted');
  assert.equal(r.envelope.effects.nodes[0].id, node.id);
});

test('structure validation', () => {
  const { s } = base();
  const bad = [
    [{ type: 'nope', text: 'x' }, 'invalid'],
    [{ type: 'driver', text: '   ' }, 'invalid'],
    [{ type: 'scenario', text: 'x', band: 'likely' }, 'invalid'],
    [{ type: 'consequence', text: 'x', year: 'soon' }, 'invalid'],
    [{ type: 'signal', text: 'x', source: { url: 'https://x' } }, 'invalid'],
    [{ type: 'signal', text: 'x', source: { publisher: 'P', state: 'sure' } }, 'invalid'],
    [{ type: 'assumption', text: 'x', inferred: 'yes' }, 'invalid'],
    [{ type: 'driver', text: 'x', status: 'maybe' }, 'invalid'],
  ];
  for (const [node, code] of bad) assert.equal(addNode(s, scout, node).code, code, JSON.stringify(node));
  assert.equal(s.apply({ actor: ana, op: { type: 'frobnicate' } }).code, 'invalid');
  assert.equal(s.apply({ actor: { kind: 'robot', id: 'x' }, op: { type: 'add_node', node: { type: 'driver', text: 'x' } } }).code, 'invalid');
  assert.equal(s.apply({ actor: ana, op: null }).code, 'invalid');
  assert.equal(s.apply({ actor: ana, op: { type: 'add_node' } }).code, 'invalid');
  assert.equal(addNode(s, ana, { id: 'c1', type: 'driver', text: 'dup id' }).code, 'conflict');
  assert.equal(addNode(s, ana, { id: 'e1', type: 'driver', text: 'clashes with an edge id' }).code, 'conflict');
});

test('agents cannot create accepted items or author as a person', () => {
  const { s } = base();
  assert.equal(addNode(s, scout, { type: 'driver', text: 'x', status: 'accepted' }).code, 'forbidden');
  assert.match(addNode(s, scout, { type: 'driver', text: 'x', status: 'proposed', author: ana }).error, /as a person/);
  assert.equal(addNode(s, scout, { type: 'driver', text: 'late', status: 'held' }).ok, true);
});

test('source states: unverified lead, attached passage, checked only by a person', () => {
  const { s, ok } = base();
  assert.equal(s.node('s1').source.state, 'attached');
  assert.ok(s.node('s1').source.retrieved);
  const lead = ok(addNode(s, scout, { type: 'signal', text: 'lead', source: { publisher: 'Blog', url: 'https://b' } }));
  assert.equal(s.node(lead.op.node.id).source.state, 'unverified');
  assert.equal(addNode(s, scout, { type: 'signal', text: 'x', source: { publisher: 'P', state: 'checked' } }).code, 'forbidden');
  assert.equal(s.apply({ opId: opId(), actor: scout, op: { type: 'update_node', id: lead.op.node.id, patch: { source: { state: 'checked' } } } }).code, 'forbidden');
  const r = ok(s.apply({ opId: opId(), actor: ana, op: { type: 'update_node', id: 's1', patch: { source: { state: 'checked' } } } }));
  const src = s.node('s1').source;
  assert.equal(src.state, 'checked');
  assert.equal(src.publisher, 'Stadtbibliothek Mitte'); // merged, not replaced
  assert.deepEqual(src.checkedBy, ana);
  assert.equal(r.op.patch.source.publisher, 'Stadtbibliothek Mitte'); // the stored patch is the full source
});

test('edge validation: refs, verbs, causal conditions', () => {
  const { s } = base();
  assert.equal(addEdge(s, systems, { from: 'idea', to: 'ghost', verb: 'affects', because: 'x', assumptions: ['a1'] }).code, 'missing_ref');
  assert.equal(addEdge(s, systems, { from: 'ghost', to: 'c1', verb: 'affects', because: 'x', assumptions: ['a1'] }).code, 'missing_ref');
  assert.equal(addEdge(s, systems, { from: 'idea', to: 'c1', verb: 'causes', because: 'x', assumptions: ['a1'] }).code, 'invalid');
  assert.equal(addEdge(s, systems, { from: 'c1', to: 'c1', verb: 'contradicts' }).code, 'invalid');
  assert.equal(addEdge(s, systems, { from: 'idea', to: 'c1', verb: 'may_lead_to', assumptions: ['a1'] }).code, 'needs_because');
  assert.equal(addEdge(s, systems, { from: 'idea', to: 'c1', verb: 'amplifies', because: '  ', assumptions: ['a1'] }).code, 'needs_because');
  assert.equal(addEdge(s, systems, { from: 'idea', to: 'c1', verb: 'requires', because: 'it does' }).code, 'needs_because');
  assert.equal(addEdge(s, systems, { from: 'idea', to: 'c1', verb: 'affects', because: 'x', assumptions: ['a_missing'] }).code, 'missing_ref');
  assert.equal(addEdge(s, systems, { from: 'idea', to: 'c1', verb: 'affects', because: 'x', assumptions: ['c1'] }).code, 'invalid');
  assert.equal(addEdge(s, systems, { from: 'idea', to: 'c1', verb: 'affects', because: 'x', evidence: ['a1'] }).code, 'invalid');
  assert.equal(addEdge(s, systems, { from: 'idea', to: 'c1', verb: 'affects', because: 'x', evidence: 'a1' }).code, 'invalid');
  // Evidence alone is enough for a causal link; non-causal links need no because.
  assert.equal(addEdge(s, systems, { from: 'idea', to: 'c1', verb: 'dampens', because: 'mitte shows it', evidence: ['s1'] }).ok, true);
  const r = addEdge(s, scout, { from: 's1', to: 'c1', verb: 'evidence_for' });
  assert.equal(r.ok, true);
  assert.deepEqual(s.edge(r.envelope.op.edge.id).assumptions, []);
});

test('idempotency: the same opId twice is not applied twice', () => {
  const { s } = base();
  const op = { type: 'add_node', node: { type: 'driver', text: 'Budget pressure' } };
  const r1 = s.apply({ opId: 'retry-1', actor: scout, op });
  const r2 = s.apply({ opId: 'retry-1', actor: scout, op });
  assert.equal(r1.ok, true);
  assert.equal(r2.code, 'duplicate');
  assert.equal([...s.nodes.values()].filter((x) => x.text === 'Budget pressure').length, 1);
  // A refused op does not burn its opId.
  assert.equal(s.apply({ opId: 'retry-2', actor: scout, op: { type: 'add_node', node: { type: 'nope', text: 'x' } } }).ok, false);
  assert.equal(s.apply({ opId: 'retry-2', actor: scout, op }).ok, true);
});

test('updates: version bump, stale baseVersion conflicts, patch keys', () => {
  const { s } = base();
  const r = s.apply({ opId: opId(), actor: systems, op: { type: 'update_node', id: 'c1', baseVersion: 1, patch: { text: 'Most people borrow nearby' } } });
  assert.equal(r.ok, true);
  assert.equal(s.node('c1').version, 2);
  assert.equal(s.node('c1').protected, undefined);
  const stale = s.apply({ opId: opId(), actor: ana, op: { type: 'update_node', id: 'c1', baseVersion: 1, patch: { text: 'Mine' } } });
  assert.equal(stale.code, 'conflict');
  assert.equal(s.node('c1').text, 'Most people borrow nearby');
  assert.equal(s.apply({ opId: opId(), actor: ana, op: { type: 'update_node', id: 'c1', patch: { author: ana } } }).code, 'invalid');
  assert.equal(s.apply({ opId: opId(), actor: ana, op: { type: 'update_node', id: 'zz', patch: { text: 'x' } } }).code, 'missing_ref');
  assert.equal(s.apply({ opId: opId(), actor: ana, op: { type: 'update_node', id: 'c1', patch: { year: null } } }).ok, true);
  assert.equal('year' in s.node('c1'), false);
  const e = s.apply({ opId: opId(), actor: systems, op: { type: 'update_edge', id: 'e1', baseVersion: 1, patch: { because: '' } } });
  assert.equal(e.code, 'needs_because');
  assert.equal(s.apply({ opId: opId(), actor: systems, op: { type: 'update_edge', id: 'e1', baseVersion: 3, patch: { because: 'y' } } }).code, 'conflict');
  assert.equal(s.apply({ opId: opId(), actor: systems, op: { type: 'update_edge', id: 'e1', patch: { verb: 'evidence_for', because: '', assumptions: [] } } }).ok, true);
});

test('agents cannot overwrite human-made or human-edited items', () => {
  const { s, ok } = base();
  ok(s.apply({ opId: opId(), actor: ana, op: { type: 'update_node', id: 'c1', baseVersion: 1, patch: { text: 'People borrow nearby if the stock is right' } } }));
  assert.equal(s.node('c1').protected, true);
  assert.equal(s.apply({ opId: opId(), actor: systems, op: { type: 'update_node', id: 'c1', patch: { text: 'agent rewrite' } } }).code, 'forbidden');
  assert.equal(s.apply({ opId: opId(), actor: systems, op: { type: 'supersede', kind: 'node', id: 'c1' } }).code, 'forbidden');
  assert.equal(s.apply({ opId: opId(), actor: systems, op: { type: 'update_node', id: 'idea', patch: { text: 'x' } } }).code, 'forbidden');
  ok(s.apply({ opId: opId(), actor: ana, op: { type: 'update_edge', id: 'e1', patch: { because: 'branches are close' } } }));
  assert.equal(s.apply({ opId: opId(), actor: systems, op: { type: 'update_edge', id: 'e1', patch: { because: 'no' } } }).code, 'forbidden');
  // Agents may still challenge: objecting never removes.
  assert.equal(s.apply({ opId: opId(), actor: { kind: 'agent', id: 'critic', name: 'Critic' }, op: { type: 'object', target: { kind: 'node', id: 'c1' }, objection: { text: 'Who carries the drill?' } } }).ok, true);
  assert.equal(s.apply({ opId: opId(), actor: systems, op: { type: 'update_node', id: 'a1', patch: { status: 'accepted' } } }).code, 'forbidden');
});

test('pause blocks agent ops at once; people still edit; only people resume or mute', () => {
  const { s, ok } = base();
  ok(s.apply({ opId: opId(), actor: ana, op: { type: 'set_settings', patch: { paused: true } } }));
  assert.equal(addNode(s, scout, { type: 'driver', text: 'x' }).code, 'forbidden');
  assert.equal(addEdge(s, systems, { from: 'idea', to: 'c1', verb: 'contradicts' }).code, 'forbidden');
  assert.equal(addNode(s, ana, { type: 'driver', text: 'person while paused' }).ok, true);
  assert.equal(s.apply({ opId: opId(), actor: scout, op: { type: 'set_settings', patch: { paused: false } } }).code, 'forbidden');
  assert.equal(s.apply({ opId: opId(), actor: scout, op: { type: 'set_settings', patch: { paused: true } } }).ok, true);
  ok(s.apply({ opId: opId(), actor: ana, op: { type: 'set_settings', patch: { paused: false, muted: ['scout'] } } }));
  assert.equal(addNode(s, scout, { type: 'driver', text: 'x' }).code, 'forbidden');
  assert.equal(addNode(s, systems, { type: 'driver', text: 'x' }).ok, true);
  assert.equal(s.apply({ opId: opId(), actor: systems, op: { type: 'set_settings', patch: { muted: [] } } }).code, 'forbidden');
});

test('settings validation', () => {
  const { s } = base();
  const bad = [{ phase: 'dream' }, { intent: 'x' }, { mode: 'auto' }, { paused: 'yes' }, { horizon: 2020 }, { now: 'today' }, { muted: 'scout' }, { colour: 'red' }, {}];
  for (const patch of bad) assert.equal(s.apply({ opId: opId(), actor: ana, op: { type: 'set_settings', patch } }).code, 'invalid', JSON.stringify(patch));
  const r = s.apply({ opId: opId(), actor: ana, op: { type: 'set_settings', patch: { phase: 'imagine', horizon: 2050 } } });
  assert.equal(r.ok, true);
  assert.equal(s.settings.horizon, 2050);
  assert.equal(r.envelope.effects.settings.phase, 'imagine');
});

test('object marks the target contested and keeps every objection', () => {
  const { s } = base();
  const r = s.apply({ opId: opId(), actor: ana, op: { type: 'object', target: { kind: 'edge', id: 'e1' }, objection: { text: 'The drill is two buses away', premise: 'Every branch stocks the same tools' } } });
  assert.equal(r.ok, true);
  const e = s.edge('e1');
  assert.equal(e.status, 'contested');
  assert.equal(e.objections.length, 1);
  assert.deepEqual(e.objections[0].by, ana);
  assert.match(e.objections[0].id, /^o_/);
  assert.equal(e.objections[0].premise, 'Every branch stocks the same tools');
  s.apply({ opId: opId(), actor: ben, op: { type: 'object', target: { kind: 'edge', id: 'e1' }, objection: { text: 'Second view' } } });
  assert.equal(s.edge('e1').objections.length, 2);
  assert.equal(s.apply({ opId: opId(), actor: ana, op: { type: 'object', target: { kind: 'edge', id: 'e1' }, objection: { text: '' } } }).code, 'invalid');
  assert.equal(s.apply({ opId: opId(), actor: ana, op: { type: 'object', target: { kind: 'node', id: 'nope' }, objection: { text: 'x' } } }).code, 'missing_ref');
  assert.equal(s.apply({ opId: opId(), actor: ana, op: { type: 'object', target: { kind: 'thing', id: 'e1' }, objection: { text: 'x' } } }).code, 'invalid');
});

test('prefer toggles the acting person; agents cannot vote', () => {
  const { s, ok } = base();
  ok(addNode(s, { kind: 'agent', id: 'scenarios', name: 'Scenarios' }, { id: 'sc1', type: 'scenario', text: 'The night van', year: 2040, band: 'plausible', bandReason: 'a van exists' }));
  ok(s.apply({ opId: opId(), actor: ana, op: { type: 'prefer', id: 'sc1' } }));
  ok(s.apply({ opId: opId(), actor: ben, op: { type: 'prefer', id: 'sc1', on: true } }));
  assert.deepEqual(s.node('sc1').prefs.map((p) => p.by.id), ['p_ana', 'p_ben']);
  ok(s.apply({ opId: opId(), actor: ana, op: { type: 'prefer', id: 'sc1' } })); // toggle off
  assert.deepEqual(s.node('sc1').prefs.map((p) => p.by.id), ['p_ben']);
  ok(s.apply({ opId: opId(), actor: ben, op: { type: 'prefer', id: 'sc1', on: true } })); // idempotent on
  assert.equal(s.node('sc1').prefs.length, 1);
  assert.equal(s.apply({ opId: opId(), actor: scout, op: { type: 'prefer', id: 'sc1', on: true } }).code, 'forbidden');
  assert.equal(s.apply({ opId: opId(), actor: ana, op: { type: 'prefer', id: 'c1', on: true } }).code, 'invalid');
});

test('move_band records who moved it; agents cannot', () => {
  const { s, ok } = base();
  ok(addNode(s, { kind: 'agent', id: 'scenarios', name: 'Scenarios' }, { id: 'sc1', type: 'scenario', text: 'The night van', band: 'plausible' }));
  ok(s.apply({ opId: opId(), actor: ana, op: { type: 'move_band', id: 'sc1', band: 'possible', reason: 'no van budget' } }));
  const node = s.node('sc1');
  assert.equal(node.band, 'possible');
  assert.deepEqual(node.bandMoves[0], { by: ana, at: node.bandMoves[0].at, from: 'plausible', band: 'possible', reason: 'no van budget' });
  assert.equal(s.apply({ opId: opId(), actor: scout, op: { type: 'move_band', id: 'sc1', band: 'probable' } }).code, 'forbidden');
  assert.equal(s.apply({ opId: opId(), actor: ana, op: { type: 'move_band', id: 'sc1', band: 'certain' } }).code, 'invalid');
  assert.equal(s.apply({ opId: opId(), actor: ana, op: { type: 'move_band', id: 'c1', band: 'possible' } }).code, 'invalid');
});

test('supersede and restore keep items; agents cannot undo a person', () => {
  const { s, ok } = base();
  ok(s.apply({ opId: opId(), actor: ana, op: { type: 'supersede', kind: 'node', id: 'c1' } }));
  assert.equal(s.node('c1').status, 'superseded');
  assert.ok(s.node('c1'), 'never deleted');
  assert.equal(s.apply({ opId: opId(), actor: ana, op: { type: 'supersede', kind: 'node', id: 'c1' } }).code, 'conflict');
  assert.equal(s.apply({ opId: opId(), actor: systems, op: { type: 'restore', kind: 'node', id: 'c1' } }).code, 'forbidden');
  ok(s.apply({ opId: opId(), actor: ana, op: { type: 'restore', kind: 'node', id: 'c1' } }));
  assert.equal(s.node('c1').status, 'proposed');
  assert.equal(s.apply({ opId: opId(), actor: ana, op: { type: 'restore', kind: 'node', id: 'c1' } }).code, 'conflict');
  // Agents may retire their own proposals.
  ok(s.apply({ opId: opId(), actor: systems, op: { type: 'supersede', kind: 'edge', id: 'e1', by: 'e_new' } }));
  assert.equal(s.edge('e1').replacedBy, 'e_new');
  ok(s.apply({ opId: opId(), actor: systems, op: { type: 'restore', kind: 'edge', id: 'e1' } }));
});

test('late agent links that lean on superseded items are held', () => {
  const { s, ok } = base();
  ok(s.apply({ opId: opId(), actor: ana, op: { type: 'supersede', kind: 'node', id: 'a1' } }));
  const r = addEdge(s, systems, { from: 'idea', to: 'c1', verb: 'affects', because: 'x', assumptions: ['a1'] });
  assert.equal(r.ok, true);
  assert.equal(s.edge(r.envelope.op.edge.id).status, 'held');
});

test('branch refs: unknown branch, cross-branch links', () => {
  const { s } = base();
  assert.equal(addNode(s, systems, { type: 'consequence', text: 'x' }, { branch: 'b_nope' }).code, 'missing_ref');
  const r = s.apply({ opId: opId(), actor: ana, op: { type: 'branch', branch: { id: 'b_1', changed: 'a1', replacement: 'One drill serves several branches' } } });
  assert.equal(r.ok, true);
  const v = addNode(s, systems, { id: 'cb', type: 'consequence', text: 'Staff arrange a transfer' }, { branch: 'b_1' });
  assert.equal(s.node('cb').branch, 'b_1');
  assert.equal(v.envelope.branch, 'b_1');
  assert.equal(addEdge(s, systems, { from: 'c1', to: 'cb', verb: 'contradicts' }).code, 'invalid'); // main edge to branch node
  assert.equal(addEdge(s, systems, { from: 'c1', to: 'cb', verb: 'contradicts' }, { branch: 'b_1' }).ok, true);
  assert.equal(s.apply({ opId: opId(), actor: ana, op: { type: 'branch', branch: { changed: 'c1', replacement: 'x' } } }).code, 'invalid');
  assert.equal(s.apply({ opId: opId(), actor: ana, op: { type: 'branch', branch: { changed: 'a1', replacement: ' ' } } }).code, 'invalid');
  assert.equal(s.apply({ opId: opId(), actor: ana, op: { type: 'resolve_branch', branch: 'b_1', keep: 'neither' } }).code, 'invalid');
  assert.equal(s.apply({ opId: opId(), actor: systems, op: { type: 'resolve_branch', branch: 'b_1', keep: 'both' } }).code, 'forbidden');
  assert.equal(s.apply({ opId: opId(), actor: ana, op: { type: 'resolve_branch', branch: 'b_1', keep: 'both' } }).ok, true);
  assert.equal(s.apply({ opId: opId(), actor: ana, op: { type: 'resolve_branch', branch: 'b_1', keep: 'both' } }).code, 'conflict');
  assert.equal(addNode(s, systems, { type: 'consequence', text: 'too late' }, { branch: 'b_1' }).code, 'conflict');
});

test('events, log, since, snapshot copies, edgesOf', () => {
  const { s } = base();
  const seen = [];
  s.on('op', (env) => seen.push(env.seq));
  addNode(s, scout, { type: 'driver', text: 'x' });
  assert.deepEqual(seen, [6]);
  assert.equal(s.log.length, 6);
  assert.deepEqual(s.since(4).map((e) => e.seq), [5, 6]);
  const snap = s.snapshot();
  snap.nodes[0].text = 'mutated';
  assert.notEqual(s.node(snap.nodes[0].id).text, 'mutated');
  assert.equal(snap.seq, 6);
  assert.deepEqual(Object.keys(snap).sort(), ['branches', 'edges', 'nodes', 'seq', 'settings']);
  assert.deepEqual(s.edgesOf('c1').in.map((e) => e.id), ['e1']);
  assert.deepEqual(s.edgesOf('idea').out.map((e) => e.id), ['e1']);
  // The envelope keeps its own copy: the caller's object is not stored.
  const node = { type: 'driver', text: 'mine' };
  const r = addNode(s, scout, node);
  node.text = 'changed after';
  assert.equal(s.node(r.envelope.op.node.id).text, 'mine');
});

test('summary lists live main items with links, focus first', () => {
  const { s, ok } = base();
  ok(addNode(s, scout, { id: 'gone', type: 'driver', text: 'Hidden one' }));
  ok(s.apply({ opId: opId(), actor: ana, op: { type: 'supersede', kind: 'node', id: 'gone' } }));
  const text = s.summary();
  assert.match(text, /^idea \[idea\] A library of things in every neighbourhood \(2026\) \| links: may_lead_to->c1 \(assumes a1\)/);
  assert.match(text, /s1 \[signal\] Mitte lends drills at the owning branch \(2025\) \{source attached\}/);
  assert.doesNotMatch(text, /Hidden one/);
  const focused = s.summary({ focus: ['s1'], limit: 2 }).split('\n');
  assert.equal(focused[0].startsWith('s1 '), true);
  assert.equal(focused.length, 3);
  assert.match(focused[2], /more items not listed/);
});

test('replay(upTo) reproduces state exactly', () => {
  const { s, ok } = base();
  ok(s.apply({ opId: opId(), actor: ana, op: { type: 'object', target: { kind: 'edge', id: 'e1' }, objection: { text: 'Two buses' } } }));
  const mid = s.snapshot();
  ok(s.apply({ opId: opId(), actor: ana, op: { type: 'update_node', id: 'c1', patch: { text: 'Edited' } } }));
  ok(s.apply({ opId: opId(), actor: ana, op: { type: 'set_settings', patch: { paused: true } } }));
  const full = GraphStore.replay({ session: 's_test', settings: {}, envelopes: s.log });
  assert.deepEqual(full.snapshot(), s.snapshot());
  assert.equal(full.log.length, s.log.length);
  assert.deepEqual(full.log.map((e) => e.effects), s.log.map((e) => e.effects));
  const partial = GraphStore.replay({ session: 's_test', settings: {}, envelopes: s.log, upTo: mid.seq });
  assert.deepEqual(partial.snapshot(), mid);
  // The replayed store keeps idempotency and keeps counting.
  assert.equal(full.apply({ opId: s.log[0].opId, actor: ana, op: { type: 'add_node', node: { type: 'driver', text: 'x' } } }).code, 'duplicate');
  assert.equal(full.apply({ actor: ana, op: { type: 'add_node', node: { type: 'driver', text: 'x' } } }).envelope.seq, s.seq + 1);
});
