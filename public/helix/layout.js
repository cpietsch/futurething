// Graph layout on the helix, following the client layout notes in shared/protocol.js.
// Positions are derived, never stored. The layout is incremental: a node keeps its place as
// long as its inputs (year, parent, strand, band...) stay the same, so arrivals never shuffle
// what people are already reading. Everything is deterministic (id hashes, no Math.random).

import { familyOf, STRAND_OF_FAMILY, BANDS } from '../../shared/protocol.js';
import { methodOf, axisPos } from '../../shared/methods/index.js';
import { RAD, TH, STRAND_OFF, cyl, hash01, clamp, edgeCurve, TAU, tubeRadius } from './geometry.js';

const BAND_R = { probable: 165, plausible: 205, possible: 248, preposterous: 292 };
export const BAND_RADII = BANDS.map((b) => BAND_R[b]);
export const SCENARIO_T = 0.965; // where the band rings sit
const MIN_DIST = 36;             // minimum world distance between off-strand nodes
const STRAND_GAP = 0.03;         // minimum t between two nodes on the same strand

export const strandOf = (node) => (node.id === 'idea' || node.type === 'idea' ? null : STRAND_OF_FAMILY[familyOf(node.type)] || 'future');

/** year -> t. Present and past material sits near the top with a little stable spread. */
export function tOfYear(year, settings, id = '') {
  const { now, horizon } = settings;
  if (year <= now) return 0.035 + 0.05 * hash01(id, 7);
  return clamp((year - now) / Math.max(1, horizon - now), 0.03, 1);
}

/** node -> t on the method's axis, or null when unplaced (inherits from parent or goes to the tray). */
export function tOfNode(node, settings) {
  if (!node) return null;
  if (node.id === 'idea' || node.type === 'idea') return 0;
  const m = methodOf(settings);
  if (m.axis.kind === 'stages') {
    const pos = axisPos(node, settings, m);
    if (pos == null) return null;
    // Stage 0 items sit near the top just below the seed, with a small deterministic spread
    // so multiple criteria / facts / stakeholders do not stack on top of the seed.
    if (pos <= 0) return 0.035 + 0.05 * hash01(node.id || '', 7);
    const stops = Math.max(2, (m.axis.stops || []).length);
    const jitter = (hash01(node.id || '', 13) - 0.5) * Math.min(0.06, 0.25 / (stops - 1));
    return clamp(pos + jitter, 0.04, 1);
  }
  return Number.isFinite(node.year) ? tOfYear(node.year, settings, node.id) : null;
}

export function createLayout() {
  const cache = new Map(); // id -> place (with .sig)
  let lastSettingsKey = '';

  /**
   * @returns {{ places: Map<string, Place>, tray: string[] }}
   * Place: { id, t, a, r, x, y, z, strand, on, depth, port?: {t,a,r,x,y,z}, parent, scenario }
   */
  function compute(nodes, edges, settings) {
    const s = settings || {};
    const m = methodOf(s);
    const sKey = `${m.id}|${s.now}|${s.horizon}`;
    if (sKey !== lastSettingsKey) { cache.clear(); lastSettingsKey = sKey; }

    const byId = new Map(nodes.map((n) => [n.id, n]));
    const nbr = new Map(nodes.map((n) => [n.id, []]));   // undirected, edge order
    const outgoing = new Map(nodes.map((n) => [n.id, []]));
    const incoming = new Map(nodes.map((n) => [n.id, []]));
    for (const e of edges) {
      if (!byId.has(e.from) || !byId.has(e.to) || e.from === e.to) continue;
      nbr.get(e.from).push(e.to); nbr.get(e.to).push(e.from);
      outgoing.get(e.from).push(e.to); incoming.get(e.to).push(e.from);
    }
    const strand = new Map(nodes.map((n) => [n.id, strandOf(n)]));

    // 1. Which nodes sit ON their strand: linked with the idea (either direction), or linking
    //    to an on-strand node of the other strand. Scenarios and comparison items never do.
    const on = new Set(byId.has('idea') ? ['idea'] : []);
    const eligible = (n) => n.id !== 'idea' && n.type !== 'scenario' && (n.branch || 'main') === 'main';
    for (let changed = true; changed;) {
      changed = false;
      for (const n of nodes) {
        if (on.has(n.id) || !eligible(n)) continue;
        const s = strand.get(n.id);
        const ok = nbr.get(n.id).includes('idea') && byId.has('idea')
          || outgoing.get(n.id).some((m) => m !== 'idea' && on.has(m) && strand.get(m) !== s);
        if (ok) { on.add(n.id); changed = true; }
      }
    }

    // 2. Placement order: breadth-first from the idea so parents come first; then the rest.
    const order = [], seen = new Set();
    const visit = (start) => {
      const q = [start]; seen.add(start);
      while (q.length) { const u = q.shift(); order.push(u); for (const v of nbr.get(u)) if (!seen.has(v)) { seen.add(v); q.push(v); } }
    };
    if (byId.has('idea')) visit('idea');
    for (const n of nodes) if (!seen.has(n.id)) visit(n.id);

    const places = new Map(), tray = [];
    const parentOf = (id) => {
      for (const p of incoming.get(id)) if (places.has(p)) return p;  // first parent: first incoming edge
      for (const p of nbr.get(id)) if (places.has(p)) return p;
      return null;
    };

    // 3. One pass in order. Parents are final before their children. A node whose inputs are
    //    unchanged keeps its cached place; a fresh node avoids everything placed before
    //    (including last time's places of nodes still to come, so old items never get crowded).
    const occupied = new Map();
    for (const [id, c] of cache) if (byId.has(id) && !c.on) occupied.set(id, c);
    const onStrandTs = { ground: new Map(), future: new Map() };
    for (const [id, c] of cache) if (byId.has(id) && c.on && c.strand) onStrandTs[c.strand].set(id, c.t);
    for (const id of order) {
      const n = byId.get(id);
      const parentId = id === 'idea' ? null : parentOf(id);
      const parent = parentId ? places.get(parentId) : null;
      const isStages = m.axis.kind === 'stages';
      let year = !isStages && Number.isFinite(n.year) ? n.year : null;
      let stage = isStages && Number.isInteger(n.stage) ? n.stage : null;
      if (id === 'idea') { if (isStages) stage = 0; else year = s.now; }
      const placed = isStages ? stage != null : year != null;
      if (!placed && !parent) { tray.push(id); continue; }
      const sig = [m.id, on.has(id), strand.get(id), isStages ? stage : year, n.type, n.band || '', n.branch || 'main', parentId,
        parent ? `${parent.t.toFixed(3)},${parent.a.toFixed(3)},${parent.r.toFixed(1)}` : ''].join('|');
      const hit = cache.get(id);
      let p;
      if (hit && hit.sig === sig) p = { ...hit, node: n };
      else {
        p = { id, sig, year, stage, parentId, on: on.has(id), strand: strand.get(id), node: n, t: 0, a: 0, r: 0, depth: 0 };
        occupied.delete(id); onStrandTs.ground.delete(id); onStrandTs.future.delete(id);
        provisional(p, parent, s);
        place(p, parent, s, [...occupied.values()], onStrandTs);
        finish(p);
        cache.set(id, strip(p));
      }
      if (p.on && p.strand) onStrandTs[p.strand].set(id, p.t); else occupied.set(id, p);
      places.set(id, p);
    }
    for (const id of cache.keys()) if (!byId.has(id)) cache.delete(id);
    return { places, tray, on };
  }

  return { compute, edgePath, reset: () => cache.clear() };
}

function strip(p) { const { node, ...rest } = p; return rest; }

function provisional(p, parent, settings) {
  const n = p.node;
  if (p.id === 'idea') { p.t = 0; p.a = 0; p.r = 0; return; }
  const ownT = tOfNode(n, settings);
  p.t = ownT != null ? ownT : clamp((parent?.t ?? 0) + 0.035, 0.03, 1);
  if (n.type === 'scenario') p.t = clamp(p.t, 0.9, 1) - 0.045 * (hash01(p.id, 3) > 0.5 ? 1 : 0);
  if (p.on) { p.a = TH(p.t) + STRAND_OFF[p.strand]; p.r = RAD(p.t); p.depth = 0; }
  else { p.a = parent ? parent.a : hash01(p.id) * TAU; p.r = 200; p.depth = parent ? (parent.on || parent.id === 'idea' ? 1 : parent.depth + 1) : 1; }
}

function place(p, parent, settings, occupied, onStrandTs) {
  const n = p.node;
  if (p.id === 'idea') return;
  if (p.on) {
    // slide down the strand until it does not crowd a neighbour
    const ts = [...onStrandTs[p.strand].values()];
    for (let guard = 0; guard < 40 && ts.some((t) => Math.abs(t - p.t) < STRAND_GAP); guard++) p.t += STRAND_GAP * 0.5;
    p.t = Math.min(p.t, 1);
    p.a = TH(p.t) + STRAND_OFF[p.strand]; p.r = RAD(p.t); p.depth = 0;
    return;
  }
  const h = hash01(p.id), h2 = hash01(p.id, 11);
  let baseA, baseR;
  if (n.type === 'scenario') {
    // scenarios take turns on the front-right and front-left, then the sides (stable by arrival)
    const SLOTS = [0.45, 2.75, 6.0, 3.45, 1.15, 2.05, 5.2, 4.2];
    const k = occupied.filter((o) => o.node?.type === 'scenario' || o.scenario).length;
    baseA = SLOTS[k % SLOTS.length] + (h - 0.5) * 0.3;
    p.scenario = true;
    baseR = BAND_R[n.band] || BAND_R.plausible;
    p.depth = 1;
  } else {
    p.depth = parent ? (parent.on || parent.id === 'idea' ? 1 : parent.depth + 1) : 1;
    baseA = parent && parent.r > 1 ? parent.a + (h - 0.5) * (p.depth === 1 ? 2.2 : 1.4) : h * TAU;
    // one ring further out per causal step (Futures Wheel)
    baseR = Math.max(RAD(p.t) + 78, 178) + 40 * Math.min(p.depth - 1, 3) + (h2 - 0.5) * 24;
  }
  const occ = occupied;
  // deterministic search for a free angle: 0, +d, -d, +2d, ...
  const step = n.type === 'scenario' ? 0.3 : 0.2, minD = n.type === 'scenario' ? 110 : MIN_DIST;
  let best = null;
  for (let k = 0; k < 24; k++) {
    const da = (k === 0 ? 0 : Math.ceil(k / 2) * step * (k % 2 ? 1 : -1));
    const a = baseA + da, xyz = cyl(p.t, a, baseR);
    let dmin = Infinity;
    for (const o of occ) {
      const dx = o.x - xyz[0], dy = o.y - xyz[1], dz = o.z - xyz[2];
      const d = Math.sqrt(dx * dx + dy * dy + dz * dz); if (d < dmin) dmin = d;
    }
    // also keep clear of the strands themselves
    for (const off of [0, Math.PI]) {
      const s = cyl(p.t, TH(p.t) + off, RAD(p.t));
      const d = Math.hypot(s[0] - xyz[0], s[1] - xyz[1], s[2] - xyz[2]) - tubeRadius(p.t, off) - 10;
      if (d < dmin) dmin = d;
    }
    if (!best || dmin > best.dmin + 0.01) best = { a, dmin };
    if (dmin >= minD) { best = { a, dmin }; break; }
  }
  p.a = best.a; p.r = baseR;
}

function finish(p) {
  const xyz = cyl(p.t, p.a, p.r); p.x = xyz[0]; p.y = xyz[1]; p.z = xyz[2];
  if (p.on) { // the far end of the rung: where chat threads land
    const a = p.a + Math.PI, r = RAD(p.t), q = cyl(p.t, a, r);
    p.port = { t: p.t, a, r, x: q[0], y: q[1], z: q[2] };
  } else p.port = null;
}

/** Curve for an edge between two places. Loops (pointing back up in time) bulge outwards. */
export function edgePath(A, B) {
  const loop = B.t < A.t - 0.04 && A.r > 1 && B.r > 1;
  return edgeCurve(A, B, loop ? 42 : 0);
}
