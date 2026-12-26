// Client store (public/store.js) under Node: the browser import path for the protocol is rewritten
// to a file URL so the module loads without a server.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const src = fs.readFileSync(path.join(ROOT, 'public/store.js'), 'utf8')
  .replace(/(['"])\/shared\/([^'"]+)\1/g, (_, q, p) => `${q}${pathToFileURL(path.join(ROOT, 'shared', p)).href}${q}`);
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fs-store-'));
const tmp = path.join(dir, 'store.mjs');
fs.writeFileSync(tmp, src);
process.on('exit', () => fs.rmSync(dir, { recursive: true, force: true }));
const { createStore } = await import(pathToFileURL(tmp).href);

const agent = { kind: 'agent', id: 'systems', name: 'Systems' };
const me = { kind: 'person', id: 'p_me', name: 'Ada' };
const env = (seq, op, extra = {}) => ({ seq, opId: `op${seq}`, actor: agent, branch: 'main', at: '2026-12-20T10:00:00Z', op, ...extra });
const tick = () => new Promise((r) => setTimeout(r, 0));

function welcomed(nodes = [], edges = [], seq = 0) {
  const s = createStore();
  s.applyWelcome({ session: 's_test', you: me, settings: { horizon: 2040 }, snapshot: { seq, nodes, edges }, messages: [] });
  return s;
}

test('ops apply in seq order, old seqs are ignored and a gap is reported', () => {
  const s = welcomed([{ id: 'idea', type: 'idea', text: 'Idea', status: 'accepted', version: 1, branch: 'main' }], [], 1);
  const r1 = s.applyOps([
    env(3, { type: 'add_node', node: { id: 'b', type: 'consequence', text: 'B' } }),
    env(2, { type: 'add_node', node: { id: 'a', type: 'consequence', text: 'A' } }),
    env(1, { type: 'add_node', node: { id: 'dup', type: 'consequence', text: 'old' } }),
  ]);
  assert.equal(r1.gap, false);
  assert.equal(s.state.seq, 3);
  assert.ok(s.state.nodes.has('a') && s.state.nodes.has('b') && !s.state.nodes.has('dup'));
  assert.equal(s.state.nodes.get('a').status, 'proposed');
  const r2 = s.applyOps([env(5, { type: 'add_node', node: { id: 'c', type: 'consequence', text: 'C' } })]);
  assert.equal(r2.gap, true);
  assert.equal(s.state.seq, 3);
  assert.ok(!s.state.nodes.has('c'));
});

test('server effects replace records exactly, including branch resolution', () => {
  const s = welcomed([{ id: 'a1', type: 'assumption', text: 'Every branch stocks it', status: 'proposed', version: 1, branch: 'main' }]);
  s.applyOps([env(1, { type: 'branch', branch: { id: 'b1', changed: 'a1', replacement: 'The drill travels' } },
    { effects: { nodes: [], edges: [], branches: [{ id: 'b1', base: 'main', changed: 'a1', replacement: 'The drill travels', state: 'open' }] } })]);
  s.applyOps([env(2, { type: 'add_node', node: { id: 'v1', type: 'consequence', text: 'Staff arrange transfers', branch: 'b1' } },
    { branch: 'b1', effects: { nodes: [{ id: 'v1', type: 'consequence', text: 'Staff arrange transfers', branch: 'b1', status: 'proposed', version: 1, author: agent }] } })]);
  assert.ok(s.liveGraph().nodes.some((n) => n.id === 'v1'), 'open branch items are drawn');
  s.applyOps([env(3, { type: 'resolve_branch', branch: 'b1', keep: 'original' }, {
    actor: me,
    effects: {
      nodes: [{ id: 'v1', type: 'consequence', text: 'Staff arrange transfers', branch: 'b1', status: 'superseded', prevStatus: 'proposed', version: 1 }],
      branches: [{ id: 'b1', state: 'resolved', keep: 'original' }],
    },
  })]);
  assert.equal(s.state.branches.get('b1').resolved, 'original');
  assert.equal(s.state.nodes.get('v1').status, 'superseded', 'nothing is deleted');
  assert.ok(!s.liveGraph().nodes.some((n) => n.id === 'v1'));
});

test('local op fallback: objections contest, supersede hides, restore brings back, person edits protect', () => {
  const s = welcomed([
    { id: 'x', type: 'consequence', text: 'X', status: 'proposed', version: 1, branch: 'main' },
    { id: 'y', type: 'consequence', text: 'Y', status: 'proposed', version: 1, branch: 'main' },
  ], [{ id: 'e', from: 'x', to: 'y', verb: 'may_lead_to', because: 'b', assumptions: [], evidence: [], status: 'proposed', version: 1, branch: 'main' }]);
  s.applyOps([
    env(1, { type: 'object', target: { kind: 'edge', id: 'e' }, objection: { text: 'Two buses away' } }, { actor: me }),
    env(2, { type: 'update_node', id: 'x', patch: { text: 'X edited' }, baseVersion: 1 }, { actor: me }),
    env(3, { type: 'supersede', kind: 'node', id: 'y' }, { actor: me }),
  ]);
  const e = s.state.edges.get('e');
  assert.equal(e.status, 'contested');
  assert.equal(e.objections[0].text, 'Two buses away');
  assert.equal(s.state.nodes.get('x').protected, true);
  assert.equal(s.state.nodes.get('x').version, 2);
  const g = s.liveGraph();
  assert.ok(!g.nodes.some((n) => n.id === 'y'));
  assert.ok(!g.edges.some((x) => x.id === 'e'), 'an edge to a hidden node is not drawn');
  s.applyOps([env(4, { type: 'restore', kind: 'node', id: 'y' }, { actor: me })]);
  assert.equal(s.state.nodes.get('y').status, 'proposed');
});

test('items are replaced, never mutated, so the helix can diff by reference', () => {
  const s = welcomed([{ id: 'sc', type: 'scenario', text: 'The night van', status: 'proposed', version: 1, branch: 'main' }]);
  const before = s.state.nodes.get('sc');
  s.applyOps([env(1, { type: 'prefer', id: 'sc', on: true }, { actor: me })]);
  const after = s.state.nodes.get('sc');
  assert.notEqual(before, after);
  assert.equal(before.prefs, undefined);
  assert.equal(after.prefs[0].by.id, 'p_me');
});

test('the idea shows instantly as a pending node until the server adds it', () => {
  const s = welcomed();
  s.setPendingIdea('What if every neighbourhood had a library of things?');
  assert.equal(s.liveGraph().nodes[0].id, 'idea');
  assert.equal(s.liveGraph().nodes[0]._pending, true);
  assert.equal(s.liveGraph().nodes[0].year, 2026);
  s.applyOps([env(1, { type: 'add_node', node: { id: 'idea', type: 'idea', text: 'What if…' } }, { actor: me })]);
  assert.equal(s.state.pendingIdea, null);
  assert.equal(s.liveGraph().nodes.filter((n) => n.id === 'idea').length, 1);

  // On a stages axis (decision / research), a pending idea gets stage 0 instead of a year.
  const d = createStore();
  d.applyWelcome({ session: 's_dec', you: me, settings: { method: 'decision', phase: 'frame' }, snapshot: { seq: 0, nodes: [], edges: [] }, messages: [] });
  d.setPendingIdea('Should our surgeries merge?');
  assert.equal(d.liveGraph().nodes[0].stage, 0);
  assert.equal(d.liveGraph().nodes[0].year, undefined);
});

test('an optimistic message is replaced in place by the server echo', () => {
  const s = welcomed();
  s.addLocalMessage({ id: 'm_local', role: 'person', author: me, text: 'Hello', contributions: [] });
  s.upsertMessage({ id: 'm_agent', role: 'agent', author: agent, text: 'Hi', contributions: [] });
  s.upsertMessage({ id: 'm_server', role: 'person', author: me, text: 'Hello', contributions: [] });
  assert.deepEqual(s.state.messages.map((m) => m.id), ['m_server', 'm_agent']);
});

test('subscribers hear once per microtask with the kinds that changed', async () => {
  const s = welcomed();
  await tick();
  const calls = [];
  s.subscribe((changes) => calls.push([...changes].sort()));
  s.setSelection(['a']);
  s.setSettingsLocal({ paused: true });
  await tick();
  assert.deepEqual(calls, [['selection', 'settings']]);
  s.setSelection(['a']); // unchanged: no notification
  await tick();
  assert.equal(calls.length, 1);
});

test('which claim was written for which stays with the branch, for a comparison opened again later', async () => {
  const s = welcomed([{ id: 'a', type: 'consequence', text: 'A', status: 'proposed', version: 1, branch: 'main' }], [], 1);
  s.applyOps([env(2, { type: 'branch', branch: { id: 'b1', changed: 'a', replacement: 'Not A' } })]);
  s.setCompare({ branch: 'b1', state: 'ready', groups: { holds: [], review: [], fails: ['a'] }, pairs: { a: 'x' } });
  await tick();
  assert.deepEqual(s.state.branches.get('b1').pairs, { a: 'x' });
});
