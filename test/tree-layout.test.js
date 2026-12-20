// The tree view (2D form of the map): the helix untwisted into rails, columns and lanes. Pure
// module: same y as the helix, tidy and non-overlapping, deterministic, stable while items arrive.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createTreeLayout, TREE, railX, yOfYear, boundsFor } from '../public/view/tree-layout.js';
import { createLayout } from '../public/helix/layout.js';
import { yOf } from '../public/helix/geometry.js';
import { fold } from '../public/view/zoom.js';
import { fixture, stress } from '../public/helix/fixture.js';

const { nodes, edges, settings } = fixture;
const run = (g, L = createTreeLayout(), H = createLayout()) => {
  const hp = H.compute(g.nodes, g.edges, g.settings).places;
  return { hp, tree: L.compute(g.nodes, g.edges, g.settings, hp) };
};
const sys = { kind: 'agent', id: 'systems', name: 'Systems' };
const loose = (id, text = id) => ({ id, type: 'consequence', text, author: sys, status: 'proposed', branch: 'main', version: 1 });

test('every node has a place; y is the helix y (scenarios on the board, undated in the tray)', () => {
  const g = { ...fixture, nodes: [...nodes, loose('undated')] };
  const { hp, tree } = run(g);
  assert.equal(tree.places.size, g.nodes.length);
  for (const n of g.nodes) {
    const p = tree.places.get(n.id);
    for (const k of ['x', 'y', 'col', 'lane']) assert.ok(Number.isFinite(p[k]), `${n.id}.${k}`);
    assert.ok([-1, 0, 1].includes(p.side), `${n.id}.side`);
    if (n.type === 'scenario') assert.ok(p.scenario && p.y < yOf(1), 'scenarios below the horizon');
    else if (n.id === 'undated') assert.ok(p.tray && p.y > 0, 'undated: tray above Now');
    else assert.ok(p.y === hp.get(n.id).y, `${n.id}: same y as in 3D`);
  }
  const idea = tree.places.get('idea');
  assert.deepEqual([idea.x, idea.y, idea.side, idea.parent], [0, 0, 0, null]);
  assert.deepEqual(tree.rails, { ground: -70, future: 70 });
  assert.deepEqual(tree.tray, ['undated']);
});

test('rails: on-strand claims sit on their strand\'s rail with a rung to the other', () => {
  const { hp, tree } = run(fixture);
  for (const [id, h] of hp) {
    if (!h.on || id === 'idea') continue;
    const p = tree.places.get(id);
    const side = h.strand === 'ground' ? -1 : 1;
    assert.equal(p.side, side);
    assert.equal(p.x, side * railX(h.t));
    assert.equal(p.col, 0);
    assert.deepEqual(p.port, { x: -p.x, y: p.y });
  }
  assert.equal(railX(0), 0); assert.equal(railX(0.2), 70); assert.ok(railX(0.05) > 0 && railX(0.05) < 70);
  assert.equal(tree.places.get('c_nearby').x, 70);
  assert.equal(tree.places.get('d_climate').x, -70);
});

test('branches grow outward as a tree: a column per causal step, ground branches left, future right', () => {
  const { tree } = run(fixture);
  const P = tree.places;
  assert.ok(P.get('d_share').x < -TREE.RAIL_X, 'a branch of a ground claim grows left');
  assert.ok(P.get('s_leipzig').x < P.get('d_share').x, 'and further left one step on');
  assert.ok(P.get('c_fares').x > TREE.RAIL_X, 'a branch of a future claim grows right');
  for (const [id, p] of P) {
    if (p.kind !== 'column') continue;
    const q = P.get(p.parent);
    if (!q) { assert.equal(p.col, 1); continue; }
    if (q.kind === 'column') {
      assert.equal(p.side, q.side, `${id} on its parent's side`);
      if (!p.replaces) {
        assert.equal(p.col, q.col + 1, `${id}: one column further out`);
        assert.ok(Math.abs(p.x) >= Math.abs(q.x) + TREE.COL_W - 1e-9, `${id}: outward of its parent`);
      }
    } else assert.equal(p.col, 1, `${id}: first ring`);
    assert.equal(p.x, p.side * (TREE.RAIL_X + TREE.COL_W * p.col + TREE.LANE_W * p.lane), `${id}: on its slot`);
  }
  assert.equal(P.get('c_unwanted').col, 2);
  assert.equal(P.get('c_unwanted').parent, 'c_fares');
});

function overlaps(places) {
  const cols = [...places.entries()].filter(([, p]) => p.kind === 'column' || p.kind === 'tray');
  const bad = [];
  for (let i = 0; i < cols.length; i++) for (let j = i + 1; j < cols.length; j++) {
    const [a, p] = cols[i], [b, q] = cols[j];
    if (p.side === q.side && Math.abs(p.x - q.x) < TREE.LANE_W - 1e-6 && Math.abs(p.y - q.y) < TREE.GAP - 1e-6) bad.push(`${a}~${b}`);
  }
  const cards = [...places.entries()].filter(([, p]) => p.kind === 'scenario');
  for (let i = 0; i < cards.length; i++) for (let j = i + 1; j < cards.length; j++) {
    const [a, p] = cards[i], [b, q] = cards[j];
    if (Math.abs(p.x - q.x) < (p.w + q.w) / 2 && Math.abs(p.y - q.y) < (p.h + q.h) / 2) bad.push(`${a}#${b}`);
  }
  return bad;
}

test('nothing overlaps: lanes keep a lane width apart or the minimum vertical gap (fixture and 300 nodes)', () => {
  assert.deepEqual(overlaps(run(fixture).tree.places), []);
  const g = stress(300);
  const t0 = performance.now();
  const { tree } = run(g);
  const ms = performance.now() - t0;
  assert.ok(ms < 400, `helix + tree took ${ms.toFixed(0)}ms`);
  assert.deepEqual(overlaps(tree.places), []);
  // column items stay clear of the rail labels and of the other side
  for (const p of tree.places.values()) if (p.kind === 'column') assert.ok(Math.abs(p.x) >= TREE.RAIL_X + TREE.COL_W);
});

test('deterministic, and the tree alone is quick', () => {
  const g = stress(300);
  const hp = createLayout().compute(g.nodes, g.edges, g.settings).places;
  const t0 = performance.now();
  const a = createTreeLayout().compute(g.nodes, g.edges, g.settings, hp);
  const ms = performance.now() - t0;
  const b = createTreeLayout().compute(g.nodes, g.edges, g.settings, hp);
  assert.ok(ms < 60, `tree layout took ${ms.toFixed(1)}ms`);
  assert.deepEqual([...a.places], [...b.places]);
  assert.deepEqual(a.board, b.board);
  // without helix places it computes them itself, with the same result
  const c = createTreeLayout().compute(g.nodes, g.edges, g.settings);
  assert.deepEqual([...c.places], [...a.places]);
});

test('arrivals never move what is already placed (incremental, cached like the helix)', () => {
  for (const [g, cut] of [[fixture, 25], [stress(300), 150]]) {
    const H = createLayout(), L = createTreeLayout();
    const half = g.nodes.slice(0, cut), ids = new Set(half.map((n) => n.id));
    const first = run({ ...g, nodes: half, edges: g.edges.filter((e) => ids.has(e.from) && ids.has(e.to)) }, L, H).tree.places;
    const later = run(g, L, H).tree.places;
    let moved = [];
    for (const [id, p] of first) {
      if (p.scenario) continue; // the board can form once its scenarios arrive
      const q = later.get(id);
      if (p.x !== q.x || p.y !== q.y || p.col !== q.col || p.lane !== q.lane) moved.push(id);
    }
    assert.deepEqual(moved, []);
    assert.deepEqual(overlaps(later), []);
  }
  // streaming one item at a time: earlier places stay put at every step
  const g = stress(120), H = createLayout(), L = createTreeLayout();
  let prev = new Map();
  for (let k = 45; k <= g.nodes.length; k += 5) {
    const part = g.nodes.slice(0, k), ids = new Set(part.map((n) => n.id));
    const cur = run({ ...g, nodes: part, edges: g.edges.filter((e) => ids.has(e.from) && ids.has(e.to)) }, L, H).tree.places;
    for (const [id, p] of prev) if (!p.scenario && !p.tray) assert.deepEqual([cur.get(id).x, cur.get(id).y], [p.x, p.y], `${id} moved at ${k}`);
    prev = cur;
  }
  // repeating a compute with unchanged inputs changes nothing
  const again = run(g, L, H).tree.places;
  for (const [id, p] of prev) assert.deepEqual(again.get(id), p);
});

test('scenario board: two uncertainties varying four scenarios make a 2x2 board below the horizon', () => {
  const { tree } = run(fixture);
  const b = tree.board;
  assert.ok(b, 'board detected');
  assert.equal(b.axes.u1.id, 'u_pay'); assert.equal(b.axes.u1.text, 'Who pays?');
  assert.equal(b.axes.u2.id, 'u_move'); assert.equal(b.axes.u2.text, 'Do tools travel, or people?');
  assert.deepEqual(b.cells.map((c) => c.id), ['sc_trail', 'sc_van', 'sc_counter', 'sc_slot'], 'cells in arrival order: TL, TR, BL, BR');
  assert.ok(b.y + b.h / 2 < yOf(1), 'below the horizon');
  assert.equal(b.x, 0, 'centred under the idea');
  for (const c of b.cells) {
    const p = tree.places.get(c.id);
    assert.deepEqual([p.x, p.y, p.w, p.h], [c.x, c.y, c.w, c.h], 'scenario place = its cell');
    assert.ok(Math.abs(c.x - b.x) + c.w / 2 <= b.w / 2 + 1e-9 && Math.abs(c.y - b.y) + c.h / 2 <= b.h / 2 + 1e-9, 'cell inside the board');
  }
  const [tl, tr, bl, br] = b.cells;
  assert.ok(tl.x < tr.x && tl.y === tr.y && bl.y < tl.y && br.x === tr.x);
  assert.equal(b.slots.length, 4);
  assert.ok(tree.bounds.minY <= b.y - b.h / 2);
});

test('a partial matrix shows its empty quadrants; cells keep their place as the set completes', () => {
  const without = (ids) => ({ ...fixture, nodes: nodes.filter((n) => !ids.includes(n.id)), edges: edges.filter((e) => !ids.includes(e.from) && !ids.includes(e.to)) });
  const H = createLayout(), L = createTreeLayout();
  const two = run(without(['sc_counter', 'sc_slot']), L, H).tree;
  assert.ok(two.board, 'two scenarios on the same two axes already open the board');
  assert.deepEqual(two.board.cells.map((c) => c.id), ['sc_trail', 'sc_van']);
  assert.deepEqual(two.board.slots.map((s) => s.id), ['sc_trail', 'sc_van', null, null]);
  const four = run(fixture, L, H).tree;
  for (const id of ['sc_trail', 'sc_van']) assert.deepEqual([four.places.get(id).x, four.places.get(id).y], [two.places.get(id).x, two.places.get(id).y], `${id} stays in its cell`);
  assert.deepEqual(four.board.slots.map((s) => s.id), ['sc_trail', 'sc_van', 'sc_counter', 'sc_slot']);
});

test('no shared axes: scenarios in one row by band, probable on the centre line', () => {
  const extra = { ...nodes.find((n) => n.id === 'sc_trail'), id: 'sc_guild', text: 'The repair guild', band: 'preposterous' };
  const g = { ...fixture, nodes: [...nodes, extra], edges: edges.filter((e) => e.verb !== 'varies') };
  const { tree } = run(g);
  assert.equal(tree.board, null);
  const P = tree.places;
  const x = (id) => Math.abs(P.get(id).x);
  assert.equal(P.get('sc_counter').x, 0, 'probable on the centre line');
  assert.ok(x('sc_counter') < x('sc_trail') && x('sc_trail') === x('sc_van') && x('sc_van') < x('sc_slot') && x('sc_slot') < x('sc_guild'));
  assert.ok(Math.sign(P.get('sc_trail').x) !== Math.sign(P.get('sc_van').x), 'two plausible futures on either side');
  const ys = new Set(['sc_counter', 'sc_trail', 'sc_van', 'sc_slot', 'sc_guild'].map((id) => P.get(id).y));
  assert.equal(ys.size, 1, 'one row');
  assert.deepEqual(overlaps(P), []);
  // one shared uncertainty is not a matrix
  const one = { ...fixture, edges: edges.filter((e) => !(e.verb === 'varies' && e.from === 'u_move')) };
  assert.equal(run(one).tree.board, null);
});

test('comparison items take the lane right next to the item they would replace', () => {
  const { tree } = run(fixture);
  const P = tree.places;
  const check = (ghost, main) => {
    const g = P.get(ghost), m = P.get(main);
    assert.equal(g.ghost, true); assert.equal(g.replaces, main);
    assert.equal(g.side, m.side); assert.equal(g.col, m.col);
    assert.equal(g.y, m.y, 'same time as the claim it varies');
    assert.ok(g.lane > m.lane, 'outward of it');
    // nearest free lane: nothing could have gone between them
    for (let l = m.lane + 1; l < g.lane; l++) {
      const x = g.side * (TREE.RAIL_X + TREE.COL_W * g.col + TREE.LANE_W * l);
      assert.ok([...P.values()].some((q) => q !== g && q.side === g.side && Math.abs(q.x - x) < TREE.LANE_W && Math.abs(q.y - g.y) < TREE.GAP), `lane ${l} was free`);
    }
  };
  check('v_travel', 'a_stock');
  check('v_transfer', 'c_weekend');
  const late = P.get('v_late');
  assert.equal(late.ghost, true); assert.equal(late.parent, 'v_transfer'); assert.equal(late.col, P.get('v_transfer').col + 1);
  assert.equal(P.get('c_fares').ghost, undefined);
});

test('undated tray: a column above Now at the top left, in arrival order; new items never move it', () => {
  const L = createTreeLayout(), H = createLayout();
  const a = run({ ...fixture, nodes: [...nodes, loose('u1'), loose('u2')] }, L, H).tree;
  const b = run({ ...fixture, nodes: [...nodes, loose('u1'), loose('u2'), loose('u3')] }, L, H).tree;
  assert.deepEqual(b.tray, ['u1', 'u2', 'u3']);
  for (const id of ['u1', 'u2']) assert.deepEqual(b.places.get(id), a.places.get(id));
  const [p1, p2, p3] = ['u1', 'u2', 'u3'].map((id) => b.places.get(id));
  assert.ok(p1.x < 0 && p1.y > 0 && p2.y - p1.y === TREE.TRAY_GAP && p3.y > p2.y);
  assert.ok(b.trayBox && b.bounds.maxY >= p3.y);
  assert.equal(run(fixture).tree.trayBox, null);
});

test('year rows from Now to the horizon on the helix scale; bounds hold everything', () => {
  const { tree } = run(fixture);
  assert.equal(tree.rows.length, settings.horizon - settings.now + 1);
  assert.deepEqual(tree.rows[0], { year: 2026, y: 0, major: true });
  assert.equal(tree.rows.at(-1).y, yOf(1));
  assert.equal(yOfYear(2033, settings), yOf(0.5));
  assert.equal(tree.rows.find((r) => r.year === 2033).major, false);
  const { minX, maxX, minY, maxY } = tree.bounds;
  for (const p of tree.places.values()) assert.ok(p.x >= minX && p.x <= maxX && p.y >= minY && p.y <= maxY);
  // framing what a folded level shows is much tighter than the full layout
  const g = stress(300), r = run(g);
  const { visible } = fold(r.hp, g.edges, { level: 'structure' });
  const vb = boundsFor(r.tree, visible), full = r.tree.bounds;
  assert.ok(vb.maxX - vb.minX < (full.maxX - full.minX) / 2, JSON.stringify({ vb, full }));
  for (const id of visible) { const p = r.tree.places.get(id); assert.ok(p.x >= vb.minX && p.x <= vb.maxX); }
});

test('changing the horizon relays everything on the new time scale', () => {
  const L = createTreeLayout();
  const a = L.compute(nodes, edges, settings);
  const b = L.compute(nodes, edges, { ...settings, horizon: 2050 });
  assert.ok(b.places.get('c_fares').y > a.places.get('c_fares').y, '2033 is nearer the top of a longer map');
  assert.equal(b.rows.length, 25);
});

test('stages axis (decision and research): named stage rows and non-overlapping tree columns', () => {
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
  const { tree } = run(dec);
  assert.deepEqual(tree.rows.map((r) => r.label), ['Frame', 'Options', 'Consequences', 'Choice']);
  assert.equal(tree.rows[0].y, 0);
  assert.equal(tree.rows.at(-1).y, yOf(1));
  assert.equal(tree.board, null);
  assert.deepEqual(tree.tray, ['unplaced']);
  assert.deepEqual(overlaps(tree.places), []);
  assert.ok(tree.places.get('c1').y < tree.places.get('o1').y);
  assert.ok(tree.places.get('rec').y < tree.places.get('c1').y);
});
