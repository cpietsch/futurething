import { test } from 'node:test';
import assert from 'node:assert/strict';
import { GraphStore } from '../server/graph.js';
import { walk, startCompare } from '../server/compare.js';

const ana = { kind: 'person', id: 'p_ana', name: 'Ana' };
const systems = { kind: 'agent', id: 'systems', name: 'Systems' };
const scout = { kind: 'agent', id: 'scout', name: 'Scout' };

/** The drill example from the concept, with a feedback loop between budget pressure and the idea. */
function drill() {
  const s = new GraphStore({ session: 's_drill' });
  let i = 0;
  const ap = (actor, op, branch) => {
    const r = s.apply({ opId: `d${++i}`, actor, op, branch });
    assert.equal(r.ok, true, r.error);
    return r.envelope;
  };
  const node = (actor, n, branch) => ap(actor, { type: 'add_node', node: n }, branch);
  const edge = (actor, e, branch) => ap(actor, { type: 'add_edge', edge: e }, branch);
  node(ana, { id: 'idea', type: 'idea', text: 'What if every neighbourhood had a library of things by 2040?', year: 2026 });
  node(scout, { id: 'mitte', type: 'signal', text: 'Mitte lends drills; collect and return at the listing branch', year: 2025,
    source: { publisher: 'Stadtbibliothek Berlin-Mitte', url: 'https://www.berlin.de/stadtbibliothek-mitte/', passage: 'Borrowers collect and return each item at the branch that lists it.' } });
  node(systems, { id: 'stock', type: 'assumption', text: 'Every branch stocks what its neighbours need' });
  node(systems, { id: 'flat', type: 'assumption', text: 'The city lending budget does not grow' });
  node(systems, { id: 'fares', type: 'consequence', text: 'A free loan costs two bus fares', year: 2030 });
  node(systems, { id: 'budget', type: 'driver', text: 'Pressure on branch budgets', year: 2028 });
  node(systems, { id: 'saturday', type: 'consequence', text: 'The borrower misses Saturday', year: 2031 });
  edge(systems, { id: 'e_fares', from: 'idea', to: 'fares', verb: 'may_lead_to', because: 'the tool is listed at another branch and must be collected there', assumptions: ['stock'], evidence: ['mitte'] });
  edge(systems, { id: 'e_rests', from: 'fares', to: 'stock', verb: 'rests_on' });
  edge(systems, { id: 'e_budget', from: 'idea', to: 'budget', verb: 'affects', because: 'more branches share one budget', assumptions: ['flat'] });
  edge(systems, { id: 'e_loop', from: 'budget', to: 'idea', verb: 'dampens', because: 'pressure makes a branch in every neighbourhood harder to keep', assumptions: ['flat'] });
  edge(systems, { id: 'e_sat1', from: 'fares', to: 'saturday', verb: 'may_lead_to', because: 'the trip takes the morning', evidence: ['mitte'] });
  edge(systems, { id: 'e_sat2', from: 'budget', to: 'saturday', verb: 'may_lead_to', because: 'a tight budget buys one drill, so it is often already on loan', assumptions: ['flat'] });
  return { s, ap, node, edge };
}

test('walk() sorts the drill example exactly as the concept table', () => {
  const { s } = drill();
  assert.deepEqual(walk(s, 'stock'), { holds: ['budget'], review: ['saturday'], fails: ['fares'] });
});

test('walk() is cycle safe: circular support does not rescue a dependent claim', () => {
  const { s, node, edge } = drill();
  node(systems, { id: 'x', type: 'consequence', text: 'Fewer completed loans' });
  node(systems, { id: 'y', type: 'consequence', text: 'Recorded demand falls' });
  edge(systems, { from: 'fares', to: 'x', verb: 'may_lead_to', because: 'people give up', evidence: ['mitte'] });
  edge(systems, { from: 'x', to: 'y', verb: 'amplifies', because: 'counts drop', evidence: ['mitte'] });
  edge(systems, { from: 'y', to: 'x', verb: 'amplifies', because: 'fewer tools bought', evidence: ['mitte'] });
  let g = walk(s, 'stock');
  assert.deepEqual(g.fails.sort(), ['fares', 'x', 'y']);
  assert.deepEqual(g.review, ['saturday']);
  // An independent cause entering the loop moves the whole loop to review.
  edge(systems, { from: 'budget', to: 'y', verb: 'may_lead_to', because: 'stock shrinks', assumptions: ['flat'] });
  g = walk(s, 'stock');
  assert.deepEqual(g.fails, ['fares']);
  assert.deepEqual(g.review.sort(), ['saturday', 'x', 'y']);
  assert.deepEqual(g.holds, ['budget']);
});

test('walk(): rests_on marks dependence; superseded items and other components are ignored', () => {
  const { s, node, edge, ap } = drill();
  node(systems, { id: 'r', type: 'consequence', text: 'Branches swap tools informally' });
  edge(systems, { from: 'idea', to: 'r', verb: 'may_lead_to', because: 'neighbours talk', evidence: ['mitte'] });
  edge(systems, { from: 'r', to: 'stock', verb: 'rests_on' });
  node(systems, { id: 'q', type: 'consequence', text: 'Only stocked branches stay busy' });
  edge(systems, { from: 'q', to: 'stock', verb: 'rests_on' });
  node(systems, { id: 'island', type: 'driver', text: 'Unconnected thought' });
  node(systems, { id: 'old', type: 'consequence', text: 'Retired claim' });
  edge(systems, { id: 'e_old', from: 'idea', to: 'old', verb: 'may_lead_to', because: 'x', assumptions: ['stock'] });
  ap(ana, { type: 'supersede', kind: 'node', id: 'old' });
  const g = walk(s, 'stock');
  assert.deepEqual(g.fails, ['fares', 'q']);
  assert.deepEqual(g.review, ['saturday', 'r']);
  assert.deepEqual(g.holds, ['budget']);
});

test('startCompare records the walk and adds the variant assumption on the branch', () => {
  const { s } = drill();
  const ops = [];
  s.on('op', (e) => ops.push(e.op.type));
  const { branch, groups, variantAssumptionId } = startCompare(s, { assumptionId: 'stock', replacement: 'One drill serves several branches; the drill travels', actor: ana, prompt: 'm_9' });
  assert.deepEqual(ops, ['branch', 'add_node']);
  assert.deepEqual(groups, { holds: ['budget'], review: ['saturday'], fails: ['fares'] });
  assert.equal(branch.state, 'open');
  assert.equal(branch.base, 'main');
  assert.equal(branch.changed, 'stock');
  assert.deepEqual(branch.groups, groups);
  assert.equal(branch.variantAssumption, variantAssumptionId);
  const v = s.node(variantAssumptionId);
  assert.equal(v.type, 'assumption');
  assert.equal(v.branch, branch.id);
  assert.equal(v.text, 'One drill serves several branches; the drill travels');
  assert.equal(v.prompt, 'm_9');
  // Nothing on main changed.
  assert.equal(s.node('fares').status, 'proposed');
});

test('startCompare accepts an edge id and refuses while paused for agents', () => {
  const { s, ap } = drill();
  const r = startCompare(s, { assumptionId: 'e_fares', replacement: 'The drill travels', actor: systems });
  assert.equal(r.branch.changed, 'stock');
  assert.throws(() => startCompare(s, { assumptionId: 'e_rests', replacement: 'x', actor: ana }), /names no assumption/);
  ap(ana, { type: 'set_settings', patch: { paused: true } });
  assert.throws(() => startCompare(s, { assumptionId: 'stock', replacement: 'y', actor: systems }), (e) => e.code === 'forbidden');
});

/** Open the comparison and let an agent regenerate two claims on the branch. */
function compared() {
  const ctx = drill();
  const { s, node, edge } = ctx;
  const { branch, variantAssumptionId: va } = startCompare(s, { assumptionId: 'stock', replacement: 'One drill serves several branches', actor: ana });
  node(systems, { id: 'transfer', type: 'consequence', text: 'Staff have to arrange a transfer' }, branch.id);
  node(systems, { id: 'late', type: 'consequence', text: 'The drill might arrive too late for the job' }, branch.id);
  edge(systems, { id: 'eb1', from: 'idea', to: 'transfer', verb: 'may_lead_to', because: 'the drill moves, not the borrower', assumptions: [va] }, branch.id);
  edge(systems, { id: 'eb2', from: 'transfer', to: 'late', verb: 'may_lead_to', because: 'transfers take days', assumptions: [va] }, branch.id);
  edge(systems, { id: 'eb3', from: 'late', to: 'saturday', verb: 'may_lead_to', because: 'the job was on Saturday', assumptions: [va] }, branch.id);
  return { ...ctx, branch, va };
}

const branchIds = (va) => ['transfer', 'late', va];

test('resolve_branch keep original: the branch is superseded, main untouched', () => {
  const { s, ap, branch, va } = compared();
  const env = ap(ana, { type: 'resolve_branch', branch: branch.id, keep: 'original' });
  for (const id of branchIds(va)) assert.equal(s.node(id).status, 'superseded', id);
  for (const id of ['eb1', 'eb2', 'eb3']) assert.equal(s.edge(id).status, 'superseded');
  for (const id of ['fares', 'stock', 'saturday', 'budget']) assert.notEqual(s.node(id).status, 'superseded');
  assert.equal(s.branches.get(branch.id).state, 'resolved');
  assert.equal(s.branches.get(branch.id).keep, 'original');
  assert.equal(s.node('transfer').branch, branch.id);
  assert.equal(env.effects.nodes.length, 3);
  assert.equal(env.effects.branches[0].state, 'resolved');
});

test('resolve_branch keep variant: what no longer follows is superseded, the branch moves to main', () => {
  const { s, ap, branch, va } = compared();
  ap(ana, { type: 'resolve_branch', branch: branch.id, keep: 'variant' });
  assert.equal(s.node('fares').status, 'superseded');
  assert.equal(s.node('stock').status, 'superseded');
  assert.equal(s.node('stock').replacedBy, va);
  for (const id of ['e_fares', 'e_rests', 'e_sat1']) assert.equal(s.edge(id).status, 'superseded', id);
  for (const id of ['saturday', 'budget', 'idea']) assert.notEqual(s.node(id).status, 'superseded', id);
  for (const id of ['e_sat2', 'e_budget', 'e_loop']) assert.notEqual(s.edge(id).status, 'superseded', id);
  for (const id of branchIds(va)) {
    assert.equal(s.node(id).branch, 'main');
    assert.equal(s.node(id).fromBranch, branch.id);
    assert.notEqual(s.node(id).status, 'superseded');
  }
  assert.equal(s.edge('eb3').branch, 'main');
  assert.ok(s.nodes.has('fares'), 'nothing is deleted');
  // After the switch, the new premise drives the walk.
  assert.deepEqual(walk(s, va).fails, ['transfer', 'late']);
});

test('resolve_branch keep variant: a premise that only carried what is gone goes with it', () => {
  const { s, ap, branch, va } = compared();
  const add = (id, text) => ap(systems, { type: 'add_node', node: { id, type: 'assumption', text } });
  add('only', 'Fares stay under two pounds');
  add('alone', 'Someone wrote this down for later');
  ap(systems, { type: 'update_edge', id: 'e_fares', patch: { assumptions: [...s.edge('e_fares').assumptions, 'only'] } });
  ap(ana, { type: 'resolve_branch', branch: branch.id, keep: 'variant' });
  assert.equal(s.node('only').status, 'superseded');
  assert.notEqual(s.node('alone').status, 'superseded', 'it never carried anything, so nothing changed for it');
  assert.notEqual(s.node(va).status, 'superseded');
});

test('resolve_branch keep both: branch items join main, nothing superseded', () => {
  const { s, ap, branch, va } = compared();
  const before = [...s.nodes.values()].filter((n) => n.status === 'superseded').length;
  ap(ana, { type: 'resolve_branch', branch: branch.id, keep: 'both' });
  assert.equal([...s.nodes.values()].filter((n) => n.status === 'superseded').length, before);
  assert.equal([...s.edges.values()].filter((e) => e.status === 'superseded').length, 0);
  for (const id of branchIds(va)) assert.equal(s.node(id).branch, 'main');
  assert.equal(s.node('stock').status, 'proposed');
  assert.equal(s.branches.get(branch.id).keep, 'both');
});

test('replay reproduces a resolved comparison, and replay(upTo) the open one', () => {
  const { s, ap, branch } = compared();
  const openSeq = s.seq;
  const open = s.snapshot();
  ap(ana, { type: 'resolve_branch', branch: branch.id, keep: 'variant' });
  assert.deepEqual(GraphStore.replay({ session: 's_drill', envelopes: s.log }).snapshot(), s.snapshot());
  assert.deepEqual(GraphStore.replay({ session: 's_drill', envelopes: s.log, upTo: openSeq }).snapshot(), open);
});

test('walk(): a dampening link from an independent claim does not keep a dependent claim alive', () => {
  const { s, edge } = drill();
  // Budget pressure (independent) weakens the bus-fare claim: that is an effect, not a reason it holds.
  edge(systems, { from: 'budget', to: 'fares', verb: 'dampens', because: 'fewer branches, longer trips priced in', assumptions: ['flat'] });
  assert.deepEqual(walk(s, 'stock'), { holds: ['budget'], review: ['saturday'], fails: ['fares'] });
  // An amplifying link from the same claim would be a second cause.
  edge(systems, { from: 'budget', to: 'fares', verb: 'amplifies', because: 'cuts close the nearest branch', assumptions: ['flat'] });
  assert.deepEqual(walk(s, 'stock').review.sort(), ['fares', 'saturday']);
});
