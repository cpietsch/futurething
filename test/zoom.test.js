// Semantic zoom rules (pure module): which level a zoom value means, with hysteresis, and what
// each level folds into clusters. Disagreement and the reader's own context are never folded.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { LEVELS, LEVEL_ZOOM, THRESHOLDS, HYSTERESIS, levelFor, fold, labelBudget } from '../public/view/zoom.js';
import { createGraphLayout } from '../public/graph/layout.js';
import { fixture, stress } from '../public/graph/fixture.js';

const places = (g) => createGraphLayout().compute(g.nodes, g.edges, g.settings).places;
const ALL = LEVELS.map((l) => l.id);

test('four levels with canonical zooms that sit inside their own band from any previous level', () => {
  assert.deepEqual(ALL, ['overview', 'structure', 'claims', 'detail']);
  assert.deepEqual(LEVELS.map((l) => l.name), ['Overview', 'Structure', 'Claims', 'Detail']);
  assert.deepEqual(THRESHOLDS, [0.70, 1.45, 2.6]);
  for (const id of ALL) {
    assert.equal(levelFor(LEVEL_ZOOM[id]), id);
    for (const prev of ALL) assert.equal(levelFor(LEVEL_ZOOM[id], prev), id, `${id} from ${prev}`);
  }
  assert.equal(levelFor(0.1), 'overview');
  assert.equal(levelFor(1.44), 'structure');
  assert.equal(levelFor(1.45), 'claims');
  assert.equal(levelFor(9), 'detail');
  assert.equal(levelFor(NaN, 'claims'), 'claims');
  assert.equal(levelFor(1, 'nonsense'), 'structure');
});

test('hysteresis: a zoom resting near a threshold keeps the level it came from', () => {
  for (let i = 0; i < THRESHOLDS.length; i++) {
    const T = THRESHOLDS[i], below = ALL[i], above = ALL[i + 1];
    // inside the band: the previous level holds, from either side
    for (const z of [T * 0.97, T * 0.99, T, T * 1.01, T * 1.03]) {
      assert.equal(levelFor(z, below), below, `${z} from ${below}`);
      assert.equal(levelFor(z, above), above, `${z} from ${above}`);
    }
    // clearly past it: the level changes
    assert.equal(levelFor(T * (1 + HYSTERESIS) * 1.001, below), above);
    assert.equal(levelFor(T * (1 - HYSTERESIS) * 0.999, above), below);
  }
  assert.ok(HYSTERESIS * 2 >= 0.07 && HYSTERESIS * 2 <= 0.09, 'an ~8% band');
  // a big jump crosses several levels; it lands in the band's held level only for the threshold it rests on
  assert.equal(levelFor(3.4, 'overview'), 'detail');
  assert.equal(levelFor(0.5, 'detail'), 'overview');
  assert.equal(levelFor(1.46, 'overview'), 'structure', 'resting just past 1.45 coming from below holds structure');
  // sweeping a pinch back and forth over a threshold flips once each way, not on every frame
  let lvl = 'structure', flips = 0;
  for (const z of [1.40, 1.44, 1.46, 1.48, 1.44, 1.47, 1.43, 1.46, 1.52, 1.49, 1.44, 1.47, 1.38]) {
    const next = levelFor(z, lvl); if (next !== lvl) flips++; lvl = next;
  }
  assert.equal(flips, 2);
});

test('fold conserves every node at every level, deterministically', () => {
  for (const g of [fixture, stress(300)]) {
    const P = places(g);
    for (const level of ALL) {
      const a = fold(P, g.edges, { level });
      const b = fold(P, g.edges, { level });
      let members = 0;
      const seen = new Set(a.visible);
      for (const c of a.clusters) {
        members += c.count;
        assert.equal(c.count, c.members.length);
        assert.equal(c.id, 'cl_' + c.root);
        assert.ok(a.visible.has(c.root), `${c.id}: root is visible`);
        assert.ok(c.count > 0, 'no empty clusters');
        assert.equal(Object.values(c.types).reduce((s, n) => s + n, 0), c.count);
        for (const m of c.members) { assert.ok(!seen.has(m), `${m} counted twice`); seen.add(m); assert.equal(a.clusterOf.get(m), c.id); }
      }
      assert.equal(a.visible.size + members, P.size, `${level}: counts conserved`);
      assert.equal(seen.size, P.size);
      assert.equal(a.clusterOf.size, members);
      assert.deepEqual([...a.visible], [...b.visible]);
      assert.deepEqual(a.clusters, b.clusters);
    }
  }
});

test('levels fold by depth: overview keeps the strands, structure the first ring, claims and detail everything', () => {
  const g = stress(300), P = places(g);
  const anchor = (p) => p.id === 'idea' || p.on || p.node?.type === 'scenario';
  const kept = (p) => p.node?.status === 'contested' || p.node?.prefs?.length;
  for (const [level, max] of [['overview', 0], ['structure', 1]]) {
    const { visible, clusters } = fold(P, g.edges, { level });
    assert.ok(clusters.length > 0);
    for (const id of visible) {
      const p = P.get(id);
      if (anchor(p) || kept(p) || !p.parentId) continue;
      // anything else that stays is on the path to a contested item
      const onPath = [...P.values()].some((q) => kept(q) && ancestors(P, q.id).has(id)) || g.edges.some((e) => e.status === 'contested' && (e.from === id || e.to === id));
      assert.ok(p.depth <= max || onPath, `${level}: ${id} depth ${p.depth} visible`);
    }
  }
  for (const level of ['claims', 'detail']) {
    const r = fold(P, g.edges, { level });
    assert.equal(r.visible.size, P.size); assert.equal(r.clusters.length, 0); assert.equal(r.clusterOf.size, 0);
  }
});

function ancestors(P, id) {
  const out = new Set();
  for (let a = P.get(id)?.parentId, g = 0; a && g < 500; g++) { out.add(a); a = P.get(a)?.parentId; }
  return out;
}

test('structure folds into the depth-1 ancestor, overview into the strand claim (or scenario) it hangs from', () => {
  const P = places(fixture);
  const s = fold(P, fixture.edges, { level: 'structure' });
  // c_unwanted (depth 2 under c_fares) folds into c_fares; the persona into its scenario
  assert.equal(s.clusterOf.get('c_unwanted'), 'cl_c_fares');
  assert.equal(s.clusterOf.get('p_mira'), 'cl_sc_van');
  assert.ok(s.visible.has('c_fares') && s.visible.has('c_weekend'));
  const o = fold(P, fixture.edges, { level: 'overview' });
  assert.equal(o.clusterOf.get('c_fares'), 'cl_c_nearby');
  assert.equal(o.clusterOf.get('c_unwanted'), 'cl_c_nearby');
  assert.equal(o.clusterOf.get('d_share'), 'cl_d_climate');
  assert.equal(o.clusterOf.get('p_mira'), 'cl_sc_van', 'a persona folds into its scenario, not into a strand claim');
  const c = o.clusters.find((x) => x.id === 'cl_c_nearby');
  assert.ok(c.count >= 10 && c.years[0] <= 2027 && c.years[1] >= 2037, JSON.stringify(c.years));
  assert.equal(c.contested, 0, 'the contested claim is the root itself, not inside its branch');
});

test('never folded: idea, strands, scenarios, contested, preferred, pinned and recent with their path', () => {
  const P = places(fixture);
  const deep = 'v_late';  // depth 2 off a comparison item
  const r = fold(P, fixture.edges, { level: 'overview', pinned: new Set(['c_unwanted']), recent: new Set([deep]) });
  for (const id of ['idea', 'c_nearby', 'd_climate', 's_mitte', 'sc_van', 'sc_trail', 'sc_counter', 'sc_slot']) assert.ok(r.visible.has(id), id);
  assert.ok(r.visible.has('c_nearby'), 'contested claim');
  assert.ok(r.visible.has('sc_van'), 'preferred scenario');
  // pinned and recent, and the path up to the strand so they stay connected
  for (const id of ['c_unwanted', 'c_fares', deep, 'v_transfer']) assert.ok(r.visible.has(id), id);
  // a preferred scenario does not drag its causal chain into the overview
  const plain = fold(P, fixture.edges, { level: 'overview' });
  for (const id of ['u_pay', 'd_budget', 'c_unwanted']) assert.ok(!plain.visible.has(id), `${id} folded`);
  // contested link ends stay at every level
  const contested = { ...fixture.nodes.find((n) => n.id === 'c_unwanted'), status: 'contested' };
  const nodes2 = fixture.nodes.map((n) => (n.id === 'c_unwanted' ? contested : n));
  const edges2 = fixture.edges.map((e) => (e.from === 'c_cancel' && e.to === 'c_unwanted' ? { ...e, status: 'contested' } : e));
  const P2 = createGraphLayout().compute(nodes2, edges2, fixture.settings).places;
  for (const level of ['overview', 'structure']) {
    const q = fold(P2, edges2, { level });
    for (const id of ['c_unwanted', 'c_cancel', 'c_fares']) assert.ok(q.visible.has(id), `${level}: ${id}`);
  }
  // the bubble of a branch that holds disagreement says so (the contested claim and link, kept visible)
  const q = fold(P2, edges2, { level: 'overview' });
  assert.equal(q.clusters.find((x) => x.id === 'cl_c_nearby').contested, 2);
});

test('a group opened by the visitor stays unfolded in place and is reported apart', () => {
  const P = places(fixture);
  const shut = fold(P, fixture.edges, { level: 'overview' });
  const open = fold(P, fixture.edges, { level: 'overview', opened: new Set(['c_nearby']) });
  const group = shut.clusters.find((c) => c.root === 'c_nearby');
  assert.deepEqual(open.open.map((c) => [c.id, c.count]), [[group.id, group.count]], 'so its count can still fold it');
  assert.ok(!open.clusters.some((c) => c.root === 'c_nearby'));
  for (const id of group.members) assert.ok(open.visible.has(id) && !open.clusterOf.has(id), id);
  assert.equal(open.clusters.length, shut.clusters.length - 1, 'the other groups stay as they are');
  assert.equal(fold(P, fixture.edges, { level: 'claims', opened: new Set(['c_nearby']) }).open.length, 0);
});

test('both ends of a link that speaks against something stay visible', () => {
  const P = places(fixture);
  const edges = [...fixture.edges, { id: 'against', from: 'c_cancel', to: 'c_unwanted', verb: 'contradicts', status: 'proposed' }];
  for (const level of ['overview', 'structure']) {
    const r = fold(P, edges, { level });
    for (const id of ['c_cancel', 'c_unwanted']) assert.ok(r.visible.has(id), `${level}: ${id}`);
    assert.equal(r.clusters.reduce((n, c) => n + c.contested, 0), fold(P, fixture.edges, { level }).clusters.reduce((n, c) => n + c.contested, 0), 'and no group turns red for it');
  }
});

test('cluster ids are stable: pins and arrivals never rename or move a bubble', () => {
  const g = stress(300), L = createGraphLayout();
  const half = g.nodes.slice(0, 180), ids = new Set(half.map((n) => n.id));
  const P1 = L.compute(half, g.edges.filter((e) => ids.has(e.from) && ids.has(e.to)), g.settings).places;
  const a = fold(P1, g.edges, { level: 'overview' });
  const P2 = L.compute(g.nodes, g.edges, g.settings).places;
  const b = fold(P2, g.edges, { level: 'overview' });
  const bIds = new Map(b.clusters.map((c) => [c.root, c]));
  for (const c of a.clusters) {
    const d = bIds.get(c.root);
    assert.ok(d, `${c.id} survives arrivals`);
    assert.ok(d.count >= c.count, 'counts only grow while items arrive');
    for (const m of c.members) assert.equal(b.clusterOf.get(m), c.id, `${m} stays in ${c.id}`);
  }
  // pinning an item inside a cluster takes it (and its path) out, but leaves every id as it was
  const victim = a.clusters[0].members.at(-1);
  const pinned = fold(P1, g.edges, { level: 'overview', pinned: new Set([victim]) });
  assert.ok(pinned.visible.has(victim));
  for (const c of pinned.clusters) assert.ok(a.clusters.some((x) => x.id === c.id));
  for (const [m, cid] of pinned.clusterOf) assert.equal(a.clusterOf.get(m), cid);
});

test('label budget per level', () => {
  const o = labelBudget('overview'), s = labelBudget('structure'), c = labelBudget('claims'), d = labelBudget('detail');
  for (const b of [o, s, c, d]) {
    assert.ok(['short', 'card'].includes(b.textMode));
    assert.ok(['none', 'hover', 'always'].includes(b.edgeVerbs));
    assert.ok(b.maxLabels > 0);
  }
  assert.ok(o.maxLabels < s.maxLabels && s.maxLabels < c.maxLabels, 'more text the closer you get');
  assert.equal(o.edgeVerbs, 'none');
  assert.equal(c.textMode, 'short'); assert.ok(c.maxChars >= 140, 'at Claims a name is whole');
  assert.equal(d.textMode, 'card'); assert.equal(d.edgeVerbs, 'always'); assert.ok(d.maxLabels <= 60);
  assert.deepEqual(labelBudget('unknown'), s);
  labelBudget('claims').maxLabels = 1;
  assert.equal(labelBudget('claims').maxLabels, c.maxLabels, 'callers get a copy');
});

test('fold is fast enough to run on every pin change (300 nodes)', () => {
  const g = stress(300), P = places(g);
  const t0 = performance.now();
  for (let i = 0; i < 50; i++) fold(P, g.edges, { level: i % 2 ? 'overview' : 'structure', pinned: new Set(['c_nearby', 'x_200']) });
  const ms = (performance.now() - t0) / 50;
  assert.ok(ms < 5, `${ms.toFixed(2)}ms per fold`);
});

test('method anchors: options in decision and hypotheses in research never fold at Overview', () => {
  const dec = {
    settings: { method: 'decision', now: 2026, horizon: 2040 },
    nodes: [
      { id: 'idea', type: 'idea', text: 'Should we merge?', stage: 0, branch: 'main' },
      { id: 'o1', type: 'option', text: 'Merge', stage: 1, branch: 'main' },
      { id: 'c1', type: 'consequence', text: 'Same-day slots', stage: 2, branch: 'main' },
      { id: 'c2', type: 'consequence', text: 'Pharmacy loses trade', stage: 2, branch: 'main' },
    ],
    edges: [
      { id: 'e1', from: 'o1', to: 'idea', verb: 'responds_to' },
      { id: 'e2', from: 'o1', to: 'c1', verb: 'may_lead_to' },
      { id: 'e3', from: 'c1', to: 'c2', verb: 'may_lead_to' },
    ],
  };
  const P = places(dec);
  const ov = fold(P, dec.edges, { level: 'overview' });
  assert.ok(ov.visible.has('idea') && ov.visible.has('o1'), 'option stays visible at Overview');
  assert.equal(ov.clusterOf.get('c1'), 'cl_o1');
  assert.equal(ov.clusterOf.get('c2'), 'cl_o1');

  const res = {
    settings: { method: 'research', now: 2026, horizon: 2040 },
    nodes: [
      { id: 'idea', type: 'idea', text: 'Why do starters leave?', stage: 0, branch: 'main' },
      { id: 'h1', type: 'hypothesis', text: 'Night shifts drive leaving', stage: 1, branch: 'main' },
      { id: 'i1', type: 'consequence', text: 'Peak after week three', stage: 2, branch: 'main' },
      { id: 't1', type: 'test', text: 'Delay night shifts', stage: 3, branch: 'main' },
    ],
    edges: [
      { id: 'e1', from: 'h1', to: 'idea', verb: 'responds_to' },
      { id: 'e2', from: 'h1', to: 'i1', verb: 'may_lead_to' },
      { id: 'e3', from: 't1', to: 'h1', verb: 'tests' },
    ],
  };
  const P2 = places(res);
  const ov2 = fold(P2, res.edges, { level: 'overview' });
  assert.ok(ov2.visible.has('idea') && ov2.visible.has('h1'), 'hypothesis stays visible at Overview');
  assert.equal(ov2.clusterOf.get('i1'), 'cl_h1');
  assert.equal(ov2.clusterOf.get('t1'), 'cl_h1');
});
