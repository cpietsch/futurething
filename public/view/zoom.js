// Semantic zoom: which of four reading levels a continuous zoom value means, and what each level
// folds away. Pure (no DOM, no three) so the helix (3D) and the tree (2D) fold the same way and
// the rules can be tested in node.
//
// The levels follow the concept ("At a distance, the helix shows year rings, named scenarios and
// clusters with counts. Selecting a cluster reveals its members."): far away you see the shape of
// the argument, close up you read it. Disagreement is never folded away at any level.

import { preferable } from '../../shared/methods/index.js';

export const LEVELS = [
  { id: 'overview', name: 'Overview', shows: 'The question and the main lines' },
  { id: 'structure', name: 'Structure', shows: 'What follows, and what it rests on' },
  { id: 'claims', name: 'Claims', shows: 'Every item, by name' },
  { id: 'detail', name: 'Detail', shows: 'Every item as a card' },
];

/** Canonical zoom for each level: where a click on a level stop lands. Each sits well inside its band. */
export const LEVEL_ZOOM = { overview: 0.6, structure: 1, claims: 1.9, detail: 3.4 };

/** Zoom values where one level hands over to the next (overview|structure|claims|detail). */
export const THRESHOLDS = [0.70, 1.45, 2.6];
/** ±4% around each threshold (an ~8% band) in which the current level holds, so a pinch that
 *  rests near a boundary does not flicker between two levels. */
export const HYSTERESIS = 0.04;

const INDEX = Object.fromEntries(LEVELS.map((l, i) => [l.id, i]));
export const levelIndex = (id) => (id in INDEX ? INDEX[id] : INDEX.structure);

/**
 * The level for zoom z. With prevLevelId, the level only changes once z is clearly past a
 * threshold (by HYSTERESIS); a big jump crosses several levels at once.
 * @param {number} z
 * @param {string} [prevLevelId]
 * @returns {'overview'|'structure'|'claims'|'detail'}
 */
export function levelFor(z, prevLevelId) {
  const prev = prevLevelId in INDEX ? INDEX[prevLevelId] : -1;
  if (!Number.isFinite(z)) return LEVELS[prev >= 0 ? prev : INDEX.structure].id;
  let plain = 0;
  while (plain < THRESHOLDS.length && z >= THRESHOLDS[plain]) plain++;
  if (prev < 0 || plain === prev) return LEVELS[plain].id;
  let k = prev;
  if (plain > prev) while (k < THRESHOLDS.length && z >= THRESHOLDS[k] * (1 + HYSTERESIS)) k++;
  else while (k > 0 && z < THRESHOLDS[k - 1] * (1 - HYSTERESIS)) k--;
  return LEVELS[k].id;
}

// How deep (in causal steps from the strand, the helix layout's `depth`) a level shows items.
// Overview keeps only the strands; Structure keeps the first ring (today's look); Claims and
// Detail show everything.
const FOLD_DEPTH = { overview: 0, structure: 1, claims: Infinity, detail: Infinity };

const parentOf = (p) => (p ? (p.parentId !== undefined ? p.parentId : p.parent) ?? null : null);
const nodeOf = (p) => p?.node || null;
// Structural anchors are never folded: the idea, the claims on the strands, each method's anchors
// (scenarios in futures, options in decision, hypotheses in research) and the answer they lead to
// (a recommendation or finding). Each anchor also anchors its own branch (persona, artefact, consequences or risks fold into the scenario, option
// or hypothesis they belong to, not into a strand claim several steps up).
const ANCHOR_TYPES = new Set([...preferable(), 'recommendation', 'finding']);
function isAnchor(id, p) {
  const t = nodeOf(p)?.type;
  return id === 'idea' || t === 'idea' || !!p.on || !!p.scenario || ANCHOR_TYPES.has(t);
}
const isContestedNode = (p) => nodeOf(p)?.status === 'contested';
const isPreferredNode = (p) => (nodeOf(p)?.prefs?.length || 0) > 0;

/**
 * Fold the map for a level.
 *
 * Overview folds every node with depth >= 1 into a cluster at its root (the nearest anchor:
 * a strand claim, the idea or a scenario); Structure folds depth >= 2 into its depth-1 ancestor;
 * Claims and Detail fold nothing.
 *
 * Never folded: the idea, on-strand claims, scenarios, `pinned` and `recent` items, contested
 * and preferred items, both ends of a contested or `contradicts` link, and the ancestor path of any
 * of these (so a kept item stays connected to the strand). Cluster ids depend only on the structure,
 * never on what is pinned, so a group keeps its id while the selection moves. A group whose root is
 * in `opened` stays unfolded in place and is reported in `open` instead of `clusters`.
 *
 * @param {Map<string, {depth:number, parentId?:string, parent?:string, on?:boolean, scenario?:boolean, year?:number, node?:object}>} places
 *   helix layout places (layout.compute(...).places); use them in 2D too, folding is the same in both forms
 * @param {Iterable<{from:string,to:string,status?:string}>} edges
 * @param {{ level: string, pinned?: Set<string>, recent?: Set<string>, opened?: Set<string> }} opts
 * @returns {{ visible: Set<string>, clusters: Cluster[], open: Cluster[], clusterOf: Map<string, string> }}
 *   Cluster = { id: 'cl_'+root, root, members: id[] (places order), count, types: {type: n},
 *   years: [min, max] | null, contested: n, preferred: n } where contested/preferred count the
 *   disputed items (nodes and links) and preferred items in the whole branch, folded or kept
 *   visible, so a count can say "there is disagreement in here". clusterOf maps folded ids only.
 *   Counts are conserved: visible.size + sum(members) === places.size.
 */
export function fold(places, edges = [], { level = 'structure', pinned, recent, opened } = {}) {
  const maxDepth = level in FOLD_DEPTH ? FOLD_DEPTH[level] : FOLD_DEPTH.structure;
  const visible = new Set();
  const clusters = [], open = [];
  const clusterOf = new Map();
  if (maxDepth === Infinity) {
    for (const id of places.keys()) visible.add(id);
    return { visible, clusters, open, clusterOf };
  }

  const par = (id) => {
    const q = parentOf(places.get(id));
    return q != null && q !== id && places.has(q) ? q : null;
  };
  const depthOf = (id) => {
    const p = places.get(id);
    if (isAnchor(id, p)) return 0;
    return Number.isFinite(p.depth) ? p.depth : 1;
  };

  // Root of a node's branch at this level: the nearest ancestor that stays (an anchor or shallow
  // enough), or the top of a parentless chain. Independent of pins, so cluster ids are stable.
  const rootMemo = new Map();
  const rootOf = (id) => {
    if (rootMemo.has(id)) return rootMemo.get(id);
    let a = par(id), root = null;
    for (let guard = places.size; a != null && guard > 0; guard--) {
      const up = par(a);
      if (isAnchor(a, places.get(a)) || depthOf(a) <= maxDepth || up == null) { root = a; break; }
      a = up;
    }
    rootMemo.set(id, root);
    return root;
  };

  // Items that must stay on screen, plus the path that connects each of them to its strand.
  const keepSeeds = new Set();
  for (const s of [pinned, recent]) if (s) for (const id of s) if (places.has(id)) keepSeeds.add(id);
  for (const [id, p] of places) if (isContestedNode(p) || isPreferredNode(p)) keepSeeds.add(id);
  const contestedEdges = [];
  for (const e of edges || []) {
    if (e?.status === 'contested') contestedEdges.push(e);
    else if (e?.verb !== 'contradicts') continue;
    if (places.has(e.from)) keepSeeds.add(e.from);
    if (places.has(e.to)) keepSeeds.add(e.to);
  }
  // Walk up from each kept item until an anchor: anchors are visible and connected already (a
  // preferred scenario must not drag its whole causal chain into the overview).
  const keep = new Set();
  for (const id of keepSeeds) {
    for (let a = id, guard = places.size + 1; a != null && !keep.has(a) && guard > 0; guard--) {
      keep.add(a);
      if (isAnchor(a, places.get(a))) break;
      a = par(a);
    }
  }

  // Branch of each root: every node that would fold into it at this level (folded or kept).
  const branchOf = new Map();  // id -> root
  const branches = new Map();  // root -> { members: [], all: [] }
  for (const id of places.keys()) {
    const p = places.get(id);
    const deep = !isAnchor(id, p) && depthOf(id) > maxDepth;
    const root = deep ? rootOf(id) : null;
    if (!root) { visible.add(id); continue; }
    branchOf.set(id, root);
    let b = branches.get(root);
    if (!b) branches.set(root, (b = { members: [], all: [] }));
    b.all.push(id);
    if (keep.has(id)) visible.add(id); else b.members.push(id);
  }

  // Clusters in the order their roots appear in places (deterministic), only where something folded.
  const contestedEdgeCount = new Map();
  for (const e of contestedEdges) {
    const roots = new Set([branchOf.get(e.from), branchOf.get(e.to)].filter(Boolean));
    for (const r of roots) contestedEdgeCount.set(r, (contestedEdgeCount.get(r) || 0) + 1);
  }
  for (const root of places.keys()) {
    const b = branches.get(root);
    if (!b || !b.members.length) continue;
    const id = 'cl_' + root, unfolded = !!opened?.has(root);
    const types = {};
    let y0 = Infinity, y1 = -Infinity;
    for (const m of b.members) {
      const p = places.get(m), n = nodeOf(p);
      const type = n?.type || p.type || 'item';
      types[type] = (types[type] || 0) + 1;
      const year = Number.isFinite(p.year) ? p.year : Number.isFinite(n?.year) ? n.year : null;
      if (year != null) { if (year < y0) y0 = year; if (year > y1) y1 = year; }
      if (unfolded) visible.add(m); else clusterOf.set(m, id);
    }
    let contested = contestedEdgeCount.get(root) || 0, preferred = 0;
    for (const m of b.all) {
      const p = places.get(m);
      if (isContestedNode(p)) contested++;
      if (isPreferredNode(p)) preferred++;
    }
    (unfolded ? open : clusters).push({
      id, root, members: b.members, count: b.members.length, types,
      years: y0 <= y1 ? [y0, y1] : null, contested, preferred,
    });
  }
  return { visible, clusters, open, clusterOf };
}

// What text each level can afford. textMode:
//   'short' the claim wrapped over a few lines, with its tag line. Whole wherever possible: a few
//           names that can be read say more than many that are cut off
//   'card'  Detail cards (HTML, virtualised: at most maxLabels on screen, the rest one short line)
// edgeVerbs: 'none' | 'hover' (hovered/selected edges, and rests on/evidence for next to a
// selected end, as today) | 'always' (every visible edge carries its verb; 'because' on hover).
const BUDGET = {
  overview: { maxLabels: 12, textMode: 'short', edgeVerbs: 'none', maxChars: 90 },
  structure: { maxLabels: 48, textMode: 'short', edgeVerbs: 'hover', maxChars: 90 },
  claims: { maxLabels: 160, textMode: 'short', edgeVerbs: 'hover', maxChars: 140 },
  detail: { maxLabels: 60, textMode: 'card', edgeVerbs: 'always', maxChars: Infinity },
};

/** @returns {{ maxLabels: number, textMode: 'short'|'card', edgeVerbs: 'none'|'hover'|'always', maxChars: number }} */
export function labelBudget(level) {
  return { ...(BUDGET[level] || BUDGET.structure) };
}
