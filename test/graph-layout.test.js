// Layout rules for the layered top-to-bottom DAG graph (pure module, no browser):
// deterministic, incremental, non-overlapping, time/stages running downward.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createGraphLayout, GRAPH, yOf, yOfYear, tOfYear, boundsFor, edgeCurve2D } from '../public/graph/layout.js';
import { createHelixLayout, helixEdgeCurve, helixStrandPts, HELIX } from '../public/graph/helix-layout.js';
import { fixture, stress } from '../public/graph/fixture.js';
import { NODE_TYPES, VERBS, isCausal, BANDS } from '../shared/protocol.js';
import { methodTypes } from '../shared/methods/index.js';
import { fold } from '../public/view/zoom.js';

const { nodes, edges, settings } = fixture;
const sys = { kind: 'agent', id: 'systems', name: 'Systems' };
const loose = (id, text = id) => ({ id, type: 'consequence', text, author: sys, status: 'proposed', branch: 'main', version: 1 });

function overlaps(places) {
  const main = [...places.entries()].filter(([, p]) => p.kind !== 'scenario' && !p.tray);
  const bad = [];
  for (let i = 0; i < main.length; i++) for (let j = i + 1; j < main.length; j++) {
    const [a, p] = main[i], [b, q] = main[j];
    if (Math.abs(p.x - q.x) < GRAPH.NODE_W - 0.5 && Math.abs(p.y - q.y) < GRAPH.NODE_H - 0.5) bad.push(`${a}~${b}`);
  }
  const cards = [...places.entries()].filter(([, p]) => p.kind === 'scenario');
  for (let i = 0; i < cards.length; i++) for (let j = i + 1; j < cards.length; j++) {
    const [a, p] = cards[i], [b, q] = cards[j];
    if (Math.abs(p.x - q.x) < (p.w + q.w) / 2 && Math.abs(p.y - q.y) < (p.h + q.h) / 2) bad.push(`${a}#${b}`);
  }
  return bad;
}

test('fixture is protocol-shaped: all types, valid verbs, causal links name their condition', () => {
  const types = new Set(nodes.map((n) => n.type));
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

test('every node gets a finite place; idea at (0, 0); time runs downward', () => {
  const { places } = createGraphLayout().compute(nodes, edges, settings);
  assert.equal(places.size, nodes.length);
  for (const n of nodes) {
    const p = places.get(n.id);
    assert.ok(p, `${n.id} not placed`);
    assert.ok(Number.isFinite(p.x) && Number.isFinite(p.y) && Number.isFinite(p.t), `${n.id}`);
  }
  const idea = places.get('idea');
  assert.deepEqual([idea.x, idea.y, idea.t, idea.parentId], [0, 0, 0, null]);
  assert.ok(places.get('c_fares').y < places.get('c_nearby').y, '2033 below 2030');
  assert.ok(places.get('c_nearby').y < 0, 'non-idea nodes sit below idea');
  assert.equal(tOfYear(2040, settings), 1);
  assert.equal(tOfYear(2033, settings), 0.5);
  assert.equal(yOfYear(2033, settings), yOf(0.5));
  assert.ok(tOfYear(2025, settings, 's_mitte') >= 0.09 && tOfYear(2025, settings, 's_mitte') <= 0.14);
});

test('nothing overlaps on the fixture or a 300-node stress graph', () => {
  assert.deepEqual(overlaps(createGraphLayout().compute(nodes, edges, settings).places), []);
  const g = stress(300);
  const t0 = performance.now();
  const res = createGraphLayout().compute(g.nodes, g.edges, g.settings);
  const ms = performance.now() - t0;
  assert.ok(ms < 200, `layout took ${ms.toFixed(1)}ms`);
  assert.deepEqual(overlaps(res.places), []);
});

test('deterministic and incremental: streaming arrivals never move already-placed nodes', () => {
  const a = createGraphLayout().compute(nodes, edges, settings);
  const b = createGraphLayout().compute(nodes, edges, settings);
  for (const [id, p] of a.places) assert.deepEqual([p.x, p.y], [b.places.get(id).x, b.places.get(id).y], id);

  for (const [g, cut] of [[fixture, 25], [stress(300), 150]]) {
    const L = createGraphLayout();
    const half = g.nodes.slice(0, cut), ids = new Set(half.map((n) => n.id));
    const first = L.compute(half, g.edges.filter((e) => ids.has(e.from) && ids.has(e.to)), g.settings).places;
    const later = L.compute(g.nodes, g.edges, g.settings).places;
    const moved = [];
    for (const [id, p] of first) {
      if (p.scenario) continue;
      const q = later.get(id);
      if (p.x !== q.x || p.y !== q.y) moved.push(id);
    }
    assert.deepEqual(moved, []);
    assert.deepEqual(overlaps(later), []);
  }
});

test('scenario board: two uncertainties varying four scenarios make a 2x2 board below horizon', () => {
  const res = createGraphLayout().compute(nodes, edges, settings);
  const b = res.board;
  assert.ok(b, 'board detected');
  assert.equal(b.axes.u1.id, 'u_pay');
  assert.equal(b.axes.u2.id, 'u_move');
  assert.deepEqual(b.cells.map((c) => c.id), ['sc_trail', 'sc_van', 'sc_counter', 'sc_slot']);
  assert.ok(b.y + b.h / 2 < yOf(1), 'below the horizon');
  assert.equal(b.slots.length, 4);
  const [tl, tr, bl, br] = b.cells;
  assert.ok(tl.x < tr.x && tl.y === tr.y && bl.y < tl.y && br.x === tr.x);

  // Partial matrix shows empty slots and preserves cell placement as more arrive.
  const without = (ids) => ({ ...fixture, nodes: nodes.filter((n) => !ids.includes(n.id)), edges: edges.filter((e) => !ids.includes(e.from) && !ids.includes(e.to)) });
  const L = createGraphLayout();
  const two = L.compute(without(['sc_counter', 'sc_slot']).nodes, without(['sc_counter', 'sc_slot']).edges, settings);
  assert.deepEqual(two.board.slots.map((s) => s.id), ['sc_trail', 'sc_van', null, null]);
  const four = L.compute(nodes, edges, settings);
  for (const id of ['sc_trail', 'sc_van']) {
    assert.deepEqual([four.places.get(id).x, four.places.get(id).y], [two.places.get(id).x, two.places.get(id).y]);
  }
});

test('no shared axes: scenarios sit in one row ordered by plausibility band', () => {
  const extra = { ...nodes.find((n) => n.id === 'sc_trail'), id: 'sc_guild', text: 'The repair guild', band: 'preposterous' };
  const g = { ...fixture, nodes: [...nodes, extra], edges: edges.filter((e) => e.verb !== 'varies') };
  const res = createGraphLayout().compute(g.nodes, g.edges, g.settings);
  assert.equal(res.board, null);
  const P = res.places;
  assert.equal(P.get('sc_counter').x, 0, 'probable on the centre line');
  assert.ok(Math.abs(P.get('sc_trail').x) === Math.abs(P.get('sc_van').x));
  assert.ok(Math.sign(P.get('sc_trail').x) !== Math.sign(P.get('sc_van').x));
  assert.deepEqual(BANDS, ['probable', 'plausible', 'possible', 'preposterous']);
  assert.deepEqual(overlaps(P), []);
});

test('comparison items sit to the right of the item they replace', () => {
  const { places } = createGraphLayout().compute(nodes, edges, settings);
  for (const [ghost, main] of [['v_travel', 'a_stock'], ['v_transfer', 'c_weekend']]) {
    const g = places.get(ghost), m = places.get(main);
    assert.equal(g.ghost, true);
    assert.equal(g.replaces, main);
    assert.equal(g.y, m.y);
    assert.ok(g.x >= m.x + GRAPH.NODE_W, `${ghost} sits right of ${main}`);
  }
});

test('undated orphans go to the tray above Now; horizon change relays the time scale', () => {
  const L = createGraphLayout();
  const a = L.compute([...nodes, loose('u1'), loose('u2')], edges, settings);
  assert.deepEqual(a.tray, ['u1', 'u2']);
  assert.ok(a.places.get('u1').y > 0 && a.places.get('u2').y > a.places.get('u1').y);
  assert.ok(a.trayBox);

  const b = createGraphLayout().compute(nodes, edges, { ...settings, horizon: 2050 });
  assert.ok(b.places.get('c_fares').y > a.places.get('c_fares').y, '2033 moves closer to top on longer horizon');
  assert.equal(b.rows.length, 25);

  const { visible } = fold(a.places, edges, { level: 'structure' });
  const vb = boundsFor(a, visible);
  assert.ok(vb.minX < vb.maxX && vb.minY < vb.maxY);
});

test('edgeCurve2D produces vertical S-curves for DAG links and bowed arcs for feedback links', () => {
  const dag = edgeCurve2D({ x: 0, y: 0 }, { x: 120, y: -200 }, true, 12);
  assert.equal(dag.length, 24);
  assert.equal(dag[0], 0); assert.equal(dag[1], 0);
  assert.equal(dag[22], 120); assert.equal(dag[23], -200);

  const arc = edgeCurve2D({ x: 100, y: -300 }, { x: 100, y: -100 }, false, 12);
  assert.equal(arc.length, 24);
  assert.ok(arc[12] > 100, 'bows outward away from centre line');
});

test('stages axis (decision): named stage rows run downward and tray catches unplaced items', () => {
  const dec = {
    settings: { method: 'decision', now: 2026, horizon: 2040 },
    nodes: [
      { id: 'idea', type: 'idea', text: 'Should we merge?', stage: 0, branch: 'main' },
      { id: 'k1', type: 'criterion', text: 'Reach within 30 minutes', stage: 0, branch: 'main' },
      { id: 'o1', type: 'option', text: 'Merge into one centre', stage: 1, branch: 'main' },
      { id: 'o2', type: 'option', text: 'Hub and spokes', stage: 1, branch: 'main' },
      { id: 'c1', type: 'consequence', text: 'More same-day slots', stage: 2, branch: 'main' },
      { id: 'r1', type: 'risk', text: 'Bus route cut', stage: 2, branch: 'main' },
      { id: 'rec', type: 'recommendation', text: 'Pilot hub and spokes', stage: 3, branch: 'main' },
      { id: 'unplaced', type: 'risk', text: 'Unplaced risk', branch: 'main' },
    ],
    edges: [
      { id: 'e1', from: 'k1', to: 'idea', verb: 'part_of' },
      { id: 'e2', from: 'o1', to: 'idea', verb: 'responds_to' },
      { id: 'e3', from: 'o2', to: 'idea', verb: 'responds_to' },
      { id: 'e4', from: 'o1', to: 'c1', verb: 'may_lead_to' },
      { id: 'e5', from: 'o1', to: 'r1', verb: 'may_lead_to' },
      { id: 'e6', from: 'rec', to: 'o2', verb: 'favours' },
    ],
  };
  const res = createGraphLayout().compute(dec.nodes, dec.edges, dec.settings);
  assert.deepEqual(res.rows.map((r) => r.label), ['Frame', 'Options', 'Consequences', 'Choice']);
  assert.equal(res.rows[0].y, 0);
  assert.equal(res.rows.at(-1).y, yOf(1));
  assert.deepEqual(res.tray, ['unplaced']);
  assert.deepEqual(overlaps(res.places), []);
  assert.ok(res.places.get('o1').y < res.places.get('k1').y);
  assert.ok(res.places.get('c1').y < res.places.get('o1').y);
  assert.ok(res.places.get('rec').y < res.places.get('c1').y);
});

test('helix layout: finite 3D coordinates, idea at origin, time runs downward, deterministic & spaced', () => {
  const gp = createGraphLayout().compute(nodes, edges, settings).places;
  const H1 = createHelixLayout().compute(nodes, edges, settings, gp);
  const H2 = createHelixLayout().compute(nodes, edges, settings, gp);
  assert.equal(H1.size, nodes.length);
  for (const n of nodes) {
    const p = H1.get(n.id), q = H2.get(n.id);
    assert.ok(Number.isFinite(p.x) && Number.isFinite(p.y) && Number.isFinite(p.z), n.id);
    assert.deepEqual([p.x, p.y, p.z], [q.x, q.y, q.z], `deterministic ${n.id}`);
  }
  const idea = H1.get('idea');
  assert.deepEqual([idea.x, idea.y, idea.z], [0, 0, 0]);
  assert.ok(H1.get('c_fares').y < H1.get('c_nearby').y);
  assert.ok(HELIX.TURNS < 2 && HELIX.MIN_DIST >= 50);

  // Strands and edge curves return valid 3D Float32Arrays.
  assert.equal(helixStrandPts('ground', 32).length, 96);
  const c3 = helixEdgeCurve(H1.get('idea'), H1.get('c_nearby'), 16);
  assert.equal(c3.length, 48);

  // 300-node stress test runs quickly with finite coords.
  const g = stress(300);
  const gpS = createGraphLayout().compute(g.nodes, g.edges, g.settings).places;
  const t0 = performance.now();
  const hS = createHelixLayout().compute(g.nodes, g.edges, g.settings, gpS);
  const ms = performance.now() - t0;
  assert.ok(ms < 250, `helix layout took ${ms.toFixed(1)}ms`);
  assert.equal(hS.size, g.nodes.length);

  // Stages axis support
  const dec = {
    settings: { method: 'decision', now: 2026, horizon: 2040 },
    nodes: [
      { id: 'idea', type: 'idea', text: 'Merge?', stage: 0, branch: 'main' },
      { id: 'o1', type: 'option', text: 'Hub', stage: 1, branch: 'main' },
      { id: 'c1', type: 'consequence', text: 'Slots', stage: 2, branch: 'main' },
    ],
    edges: [
      { id: 'e1', from: 'o1', to: 'idea', verb: 'responds_to' },
      { id: 'e2', from: 'o1', to: 'c1', verb: 'may_lead_to' },
    ],
  };
  const dgp = createGraphLayout().compute(dec.nodes, dec.edges, dec.settings).places;
  const dh = createHelixLayout().compute(dec.nodes, dec.edges, dec.settings, dgp);
  assert.ok(dh.get('c1').y < dh.get('o1').y && dh.get('o1').y < 0);
});
