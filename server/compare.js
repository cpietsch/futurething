// Compare: which claims depend on an assumption, and starting a comparison branch.
//
// walk() sorts the live main graph into three groups for a changed assumption A:
//   fails  - depends on A and has no support that survives without A
//   review - depends on A but is also reachable from support that does not involve A
//   holds  - every other claim connected to A's part of the map
// "Support" is an incoming edge with a causal verb, evidence_for, varies or part_of (dampens
// spreads a dependency but never keeps a claim alive).
// A claim depends on A when an edge into it lists A (or starts at A), when it rests_on A, or when
// it is supported by a dependent claim. Survival is plain reachability over the support edges
// that do not involve A, starting from everything that does not depend on A. That makes feedback
// loops safe: support that only circles back through a dependent claim does not rescue it.

import { CAUSAL_VERBS, familyOf, shortId } from '../shared/protocol.js';

const SUPPORT = new Set([...CAUSAL_VERBS, 'evidence_for', 'varies', 'part_of']);
// Premises (idea, assumption, and method premises such as a decision's criteria) and present-day
// observations are not "claims" that can stop following.
const notClaim = (type) => type === 'signal' || familyOf(type) === 'premises';

function liveMain(store) {
  const nodeOk = (n) => n && n.branch === 'main' && n.status !== 'superseded' && n.status !== 'held';
  const nodes = [...store.nodes.values()].filter(nodeOk);
  const edges = [...store.edges.values()].filter((e) => e.branch === 'main'
    && e.status !== 'superseded' && e.status !== 'held'
    && nodeOk(store.nodes.get(e.from)) && nodeOk(store.nodes.get(e.to)));
  return { nodes, edges };
}

/**
 * @param {import('./graph.js').GraphStore} store
 * @param {string} assumptionId
 * @returns {{ holds: string[], review: string[], fails: string[] }}
 */
export function walk(store, assumptionId) {
  const A = assumptionId;
  const { nodes, edges } = liveMain(store);
  const isClaim = (id) => {
    const n = store.nodes.get(id);
    return n && !notClaim(n.type) && id !== A;
  };
  const support = edges.filter((e) => SUPPORT.has(e.verb));
  const direct = new Set(support.filter((e) => e.from === A || (e.assumptions || []).includes(A)).map((e) => e.id));
  const outOf = new Map();
  for (const e of support) {
    if (!outOf.has(e.from)) outOf.set(e.from, []);
    outOf.get(e.from).push(e);
  }

  // 1. Which claims depend on A at all (forward closure from the direct dependencies).
  const depends = new Set();
  const queue = [];
  const mark = (id) => { if (isClaim(id) && !depends.has(id)) { depends.add(id); queue.push(id); } };
  for (const e of support) if (direct.has(e.id)) mark(e.to);
  for (const e of edges) if (e.verb === 'rests_on' && e.to === A) mark(e.from);
  while (queue.length) {
    const id = queue.shift();
    for (const e of outOf.get(id) || []) mark(e.to);
  }

  // 2. Which of them still have support without A: reachable from any independent node over
  //    support edges that do not themselves involve A.
  const reached = new Set();
  const frontier = nodes.map((n) => n.id).filter((id) => id !== A && !depends.has(id));
  for (const id of frontier) reached.add(id);
  while (frontier.length) {
    const id = frontier.shift();
    for (const e of outOf.get(id) || []) {
      // A dampening link carries an effect, not a reason: it can spread a dependency (step 1) but
      // cannot keep a claim alive. Otherwise a feedback loop like "waits dampen lending" would
      // rescue the very claim it weakens.
      if (direct.has(e.id) || e.verb === 'dampens' || reached.has(e.to)) continue;
      reached.add(e.to);
      frontier.push(e.to);
    }
  }

  // 3. A's connected component, counting assumption/evidence references as connections.
  const adj = new Map();
  const link = (a, b) => {
    if (!adj.has(a)) adj.set(a, new Set());
    if (!adj.has(b)) adj.set(b, new Set());
    adj.get(a).add(b); adj.get(b).add(a);
  };
  for (const e of edges) {
    link(e.from, e.to);
    for (const r of [...(e.assumptions || []), ...(e.evidence || [])]) link(r, e.to);
  }
  const component = new Set([A]);
  const stack = [A];
  while (stack.length) {
    for (const next of adj.get(stack.pop()) || []) if (!component.has(next)) { component.add(next); stack.push(next); }
  }

  const holds = [], review = [], fails = [];
  for (const n of nodes) {
    if (!isClaim(n.id)) continue;
    if (depends.has(n.id)) (reached.has(n.id) ? review : fails).push(n.id);
    else if (component.has(n.id)) holds.push(n.id);
  }
  return { holds, review, fails };
}

/**
 * Open a comparison: a 'branch' op recording the walk, plus the variant assumption on the branch.
 * `assumptionId` may also be an edge id: its first listed assumption is the one that changes.
 * Throws an Error with .code (the store's error code) when an op is refused.
 * @returns {{ branch: object, groups: {holds: string[], review: string[], fails: string[]}, variantAssumptionId: string }}
 */
export function startCompare(store, { assumptionId, replacement, actor, prompt, label } = {}) {
  let changed = assumptionId;
  const edge = store.edges.get(assumptionId);
  if (edge) {
    changed = (edge.assumptions || []).find((id) => store.nodes.get(id)?.status !== 'superseded');
    if (!changed) throw Object.assign(new Error('that link names no assumption to change'), { code: 'invalid' });
  }
  const branchId = shortId('b');
  const variantAssumptionId = shortId('n');
  const groups = walk(store, changed);
  const branchRec = { id: branchId, base: 'main', changed, replacement, groups, variantAssumption: variantAssumptionId };
  if (label) branchRec.label = label;

  const r1 = store.apply({ opId: `cmp_${branchId}`, actor, branch: 'main', prompt, op: { type: 'branch', branch: branchRec } });
  if (!r1.ok) throw Object.assign(new Error(r1.error), { code: r1.code });
  const r2 = store.apply({
    opId: `cmp_${branchId}_variant`, actor, branch: branchId, prompt,
    op: { type: 'add_node', node: { id: variantAssumptionId, type: 'assumption', text: replacement.trim(), branch: branchId } },
  });
  if (!r2.ok) throw Object.assign(new Error(r2.error), { code: r2.code });
  return { branch: store.branches.get(branchId), groups, variantAssumptionId };
}
