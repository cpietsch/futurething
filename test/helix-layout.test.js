// Layout rules for the helix (pure module, no browser): placement follows the protocol's client
// layout notes, is deterministic and stays put when new items arrive.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createLayout, tOfYear } from '../public/helix/layout.js';
import { fixture, stress } from '../public/helix/fixture.js';
import { NODE_TYPES, VERBS, isCausal, BANDS } from '../shared/protocol.js';
import { methodTypes } from '../shared/methods/index.js';

const { nodes, edges, settings } = fixture;

test('fixture is protocol-shaped: all types, valid verbs, causal links name their condition', () => {
  const types = new Set(nodes.map((n) => n.type));
  // The fixture is a futures session: it holds every type of that method (other methods add their own).
  for (const t of methodTypes('futures')) assert.ok(types.has(t), `fixture lacks a ${t}`);
  for (const t of types) assert.ok(NODE_TYPES.includes(t), `unknown type ${t}`);
  const ids = new Set(nodes.map((n) => n.id));
  for (const e of edges) {
    assert.ok(VERBS.includes(e.verb), e.verb);
    assert.ok(ids.has(e.from) && ids.has(e.to), `dangling ${e.id}`);
    if (isCausal(e.verb)) {
      assert.ok(e.because && e.because.trim(), `${e.id} lacks because`);
      assert.ok(e.assumptions.length + e.evidence.length > 0, `${e.id} rests on nothing`);
    }
  }
  assert.ok(edges.some((e) => e.status === 'contested'));
  assert.ok(nodes.some((n) => n.inferred));
  assert.equal(nodes.filter((n) => n.type === 'scenario').length, 4);
  assert.ok(nodes.some((n) => n.prefs?.length));
});

test('every node gets a finite place; undated orphans go to the tray', () => {
  const extra = { id: 'loose', type: 'consequence', text: 'No year, no links', author: { kind: 'agent', id: 'systems', name: 'Systems' }, status: 'proposed', branch: 'main', version: 1 };
  const { places, tray } = createLayout().compute([...nodes, extra], edges, settings);
  assert.deepEqual(tray, ['loose']);
  for (const n of nodes) {
    const p = places.get(n.id);
    assert.ok(p, `${n.id} not placed`);
    for (const k of ['x', 'y', 'z', 't', 'a', 'r']) assert.ok(Number.isFinite(p[k]), `${n.id}.${k}`);
  }
});

test('time runs downwards; idea on the axis at the top', () => {
  const { places } = createLayout().compute(nodes, edges, settings);
  const idea = places.get('idea');
  assert.equal(idea.t, 0); assert.equal(idea.r, 0);
  assert.ok(places.get('c_fares').y < places.get('c_nearby').y, '2033 below 2030');
  assert.ok(tOfYear(2040, settings) === 1 && tOfYear(2033, settings) === 0.5);
});

test('strand rule: idea neighbours and links into the other strand are on-strand; scenarios and comparison items are not', () => {
  const { places } = createLayout().compute(nodes, edges, settings);
  assert.ok(places.get('c_nearby').on && places.get('c_nearby').strand === 'future');
  assert.ok(places.get('d_climate').on && places.get('d_climate').strand === 'ground');
  assert.ok(places.get('s_mitte').on, 'signal pointing into an on-strand consequence');
  assert.ok(!places.get('c_fares').on, 'second ring branches outward');
  assert.ok(!places.get('sc_van').on && !places.get('v_transfer').on);
  assert.ok(places.get('c_nearby').port, 'on-strand nodes have a port on the far strand');
});

test('branches go one ring further out per step; scenarios near the horizon, probable nearest', () => {
  const { places } = createLayout().compute(nodes, edges, settings);
  assert.ok(places.get('c_unwanted').r > places.get('c_fares').r - 1);
  const sc = nodes.filter((n) => n.type === 'scenario').map((n) => places.get(n.id));
  for (const p of sc) assert.ok(p.t >= 0.9, 'scenario near horizon');
  const r = (id) => places.get(id).r;
  assert.ok(r('sc_counter') < r('sc_van') && r('sc_van') < r('sc_slot'));
  assert.deepEqual(BANDS, ['probable', 'plausible', 'possible', 'preposterous']);
});

test('deterministic, and arrivals never move what is already placed', () => {
  const a = createLayout().compute(nodes, edges, settings).places;
  const b = createLayout().compute(nodes, edges, settings).places;
  for (const [id, p] of a) assert.equal(p.x, b.get(id).x, id);
  // incremental: place half, then everything; the first half must not move
  const L = createLayout();
  const half = nodes.slice(0, 25), ids = new Set(half.map((n) => n.id));
  const first = L.compute(half, edges.filter((e) => ids.has(e.from) && ids.has(e.to)), settings).places;
  const later = L.compute(nodes, edges, settings).places;
  let moved = 0;
  for (const [id, p] of first) if (Math.hypot(p.x - later.get(id).x, p.y - later.get(id).y, p.z - later.get(id).z) > 1e-6) moved++;
  assert.equal(moved, 0);
});

test('nodes keep apart (300-node stress graph)', () => {
  const g = stress(300);
  const t0 = performance.now();
  const { places } = createLayout().compute(g.nodes, g.edges, g.settings);
  const ms = performance.now() - t0;
  assert.ok(ms < 400, `layout took ${ms}ms`);
  const off = [...places.values()].filter((p) => !p.on && p.id !== 'idea');
  let close = 0;
  for (let i = 0; i < off.length; i++) for (let j = i + 1; j < off.length; j++) {
    if (Math.hypot(off[i].x - off[j].x, off[i].y - off[j].y, off[i].z - off[j].z) < 8) close++;
  }
  assert.ok(close < off.length * 0.05, `${close} near-collisions`);
});

test('stages axis (decision and research): stages run downwards; unplaced orphans go to the tray', () => {
  const decNodes = [
    { id: 'idea', type: 'idea', text: 'Should our surgeries merge?', stage: 0, branch: 'main' },
    { id: 'k1', type: 'criterion', text: 'Reach within 30 minutes', stage: 0, branch: 'main' },
    { id: 'o1', type: 'option', text: 'Merge into one centre', stage: 1, branch: 'main' },
    { id: 'c1', type: 'consequence', text: 'Holiday cover needs no locums', stage: 2, branch: 'main' },
    { id: 'r1', type: 'recommendation', text: 'Hub and spokes', stage: 3, branch: 'main' },
    { id: 'loose', type: 'risk', text: 'Unplaced risk', branch: 'main' },
  ];
  const decEdges = [
    { id: 'e1', from: 'k1', to: 'idea', verb: 'part_of' },
    { id: 'e2', from: 'o1', to: 'idea', verb: 'responds_to' },
    { id: 'e3', from: 'o1', to: 'c1', verb: 'may_lead_to', because: 'larger team', assumptions: [] },
    { id: 'e4', from: 'r1', to: 'o1', verb: 'favours', because: 'best fit' },
  ];
  const { places, tray } = createLayout().compute(decNodes, decEdges, { method: 'decision', now: 2026, horizon: 2040 });
  assert.deepEqual(tray, ['loose']);
  assert.equal(places.get('idea').t, 0);
  assert.ok(places.get('o1').y < places.get('k1').y, 'Options sit below Frame');
  assert.ok(places.get('c1').y < places.get('o1').y, 'Consequences sit below Options');
  assert.ok(places.get('r1').y < places.get('c1').y, 'Choice sits below Consequences');
  assert.equal(places.get('k1').strand, 'ground');
  assert.equal(places.get('o1').strand, 'future');
});
