// Method registry: the layer between the general core (shared/protocol.js) and the method packs.
// Plain ES module, no dependencies beyond the protocol; served to the browser as /shared/methods/index.js.
//
// A METHOD PACK (shared/methods/<id>.js) is plain data:
//   id, name, tagline, description, seedPrompt
//   axis      { kind: 'time', label } | { kind: 'stages', label, stops: [names] }
//   strands   { ground: label, future: label }    two strands everywhere: grounded material vs possibilities
//   families  { premises|context|futures|judgement: display name }
//   types     { [type]: { family, label, plural, stage?, prefer? } }
//             family is a protocol FAMILIES id; stage is the default stop on a stages axis;
//             prefer marks what people can star (scenario, option, hypothesis).
//             Core types in every pack: idea, assumption, signal, stakeholder, consequence, tension, action.
//   phases    [{ id, name, hint }]                 the phase navigation; settings.phase is one of these ids
//   agents    [{ id, name, role, tier: 'fast'|'smart', limit }]
//             core perspectives in every pack: scout, systems, critic
//   actions   [ids]                                 core: expand critique object compare keep connect comment prefer
//   draft     { label, requires: [{ what, test }] }  see draftStatus() for the test rules
//   examples  [{ field, text }]                     seed questions from different fields
//   defaults  { horizon? }

import { PACKS } from './packs.js';
import { STUDIO, studioPack } from './studio.js';
import { isCausal, familyOf } from '../protocol.js';

export const METHODS = Object.fromEntries(PACKS.map((m) => [m.id, m]));
export const DEFAULT_METHOD = PACKS[0].id; // 'futures'
export const CORE_TYPES = ['idea', 'assumption', 'signal', 'stakeholder', 'consequence', 'tension', 'action'];
export const CORE_PERSPECTIVES = ['scout', 'systems', 'critic'];
export const CORE_ACTIONS = ['expand', 'critique', 'object', 'compare', 'keep', 'connect', 'comment', 'prefer'];

/**
 * The method pack for a settings object, a method id or a pack. Unknown or missing -> futures. A method
 * made in the Studio is in the settings themselves: its id alone only names a plain one.
 * @param {string | { method?: string } | object} [settingsOrId]
 */
export function methodOf(settingsOrId) {
  if (settingsOrId && typeof settingsOrId === 'object' && settingsOrId.types && settingsOrId.axis) return settingsOrId;
  const id = typeof settingsOrId === 'string' ? settingsOrId : settingsOrId?.method;
  if (id === STUDIO) return studioPack(settingsOrId.studio);
  return Object.hasOwn(METHODS, id ?? '') ? METHODS[id] : METHODS[DEFAULT_METHOD];
}

const cap = (s) => s.charAt(0).toUpperCase() + s.slice(1);

/**
 * Display information for a node type in a method: { family, label, plural }. A type the method does
 * not define (left over from another method) borrows the first pack that does.
 */
export function typeInfo(type, method) {
  const m = methodOf(method);
  const own = m.types[type] || PACKS.map((p) => p.types[type]).find(Boolean);
  if (own) return { family: own.family, label: own.label, plural: own.plural || `${own.label}s` };
  const label = cap(String(type || 'item'));
  return { family: familyOf(type) || 'futures', label, plural: `${label}s` };
}

/** Types an agent may write in this method (the pack's own types). */
export const methodTypes = (method) => Object.keys(methodOf(method).types);

/** The default stage index for a type on a stages axis, or undefined. */
export function defaultStage(type, method) {
  const m = methodOf(method);
  const s = (m.types[type] || {}).stage;
  return Number.isInteger(s) ? s : undefined;
}

/** A stage given as an index, a numeric string or a stop name -> clamped index, or undefined. */
export function stageIndex(value, method) {
  const m = methodOf(method);
  const stops = m.axis.stops || [];
  if (!stops.length) return undefined;
  let i;
  if (typeof value === 'number' && Number.isFinite(value)) i = Math.round(value);
  else if (typeof value === 'string' && /^\s*\d+\s*$/.test(value)) i = Number(value);
  else if (typeof value === 'string' && value.trim()) {
    const want = value.trim().toLowerCase();
    i = stops.findIndex((s) => s.toLowerCase() === want);
    if (i < 0) return undefined;
  } else return undefined;
  return Math.min(Math.max(i, 0), stops.length - 1);
}

/** Phase ids of a method (settings.phase must be one of them). */
export const phaseIds = (method) => methodOf(method).phases.map((p) => p.id);

/** Types people can prefer (star) in a method; with no method, in any method. */
export function preferable(method) {
  const packs = method ? [methodOf(method)] : PACKS;
  return [...new Set(packs.flatMap((p) => Object.entries(p.types).filter(([, t]) => t.prefer).map(([k]) => k)))];
}

/** A perspective as this method describes it, falling back to any pack that has it. */
export function agentOf(id, method) {
  const m = methodOf(method);
  return (m.agents || []).find((a) => a.id === id) || PACKS.flatMap((p) => p.agents || []).find((a) => a.id === id) || null;
}

// ---------------------------------------------------------------------------------------------
// The axis
// ---------------------------------------------------------------------------------------------

const clamp01 = (x) => Math.min(1, Math.max(0, x));

/**
 * Where a node sits on the method's axis: 0 (top, the seed) .. 1 (horizon / last stage), or null
 * when it is unplaced (no year on a time axis, no stage on a stages axis) and belongs in the tray
 * unless the layout infers a place from its first parent.
 */
export function axisPos(node, settings = {}, method) {
  if (!node) return null;
  if (node.id === 'idea' || node.type === 'idea') return 0;
  const m = methodOf(method ?? settings);
  if (m.axis.kind === 'stages') {
    const n = (m.axis.stops || []).length;
    if (!Number.isInteger(node.stage) || n < 1) return null;
    return n === 1 ? 0 : clamp01(node.stage / (n - 1));
  }
  const y = node.year;
  if (typeof y !== 'number' || !Number.isFinite(y)) return null;
  const now = settings.now ?? 2026;
  const horizon = settings.horizon ?? now + 14;
  if (y <= now) return 0;
  return clamp01((y - now) / Math.max(1, horizon - now));
}

/**
 * Labelled positions along the axis: [{ pos, label, key }]. Time: one tick per year (label 'Now' at
 * settings.now, then every 5th year and the horizon; minor ticks have label null). Stages: one per stop.
 */
export function axisTicks(settings = {}, method) {
  const m = methodOf(method ?? settings);
  if (m.axis.kind === 'stages') {
    const stops = m.axis.stops || [];
    return stops.map((label, i) => ({ pos: stops.length === 1 ? 0 : i / (stops.length - 1), label, key: i }));
  }
  const now = settings.now ?? 2026;
  const horizon = settings.horizon ?? now + 14;
  const span = Math.max(1, horizon - now);
  const step = Math.max(1, Math.ceil(span / 60));
  const every = span > 40 ? 10 : 5;
  const ticks = [];
  for (let y = now; y <= horizon; y += step) {
    const label = y === now ? 'Now' : (y % every === 0 || y === horizon) ? String(y) : null;
    ticks.push({ pos: (y - now) / span, label, key: y });
  }
  if (ticks.at(-1).key !== horizon) ticks.push({ pos: 1, label: String(horizon), key: horizon });
  return ticks;
}

/** Short text for where a node sits: '2031', 'Options', or '' (unplaced). */
export function axisLabel(node, settings = {}, method) {
  const m = methodOf(method ?? settings);
  if (m.axis.kind === 'stages') return Number.isInteger(node?.stage) ? (m.axis.stops[node.stage] ?? '') : '';
  return Number.isFinite(node?.year) ? String(node.year) : '';
}

// ---------------------------------------------------------------------------------------------
// First draft
// ---------------------------------------------------------------------------------------------

/**
 * Test rules for draft.requires[].test (all keys optional unless noted):
 *   { challenge: true }               an explicit assumption is challenged: a "contradicts" link into it,
 *                                     an objection on it, or an inferred premise attached with rests_on
 *   type: 'x' | ['x', 'y']            the nodes counted (required unless challenge)
 *   min: n                            how many (default 1)
 *   has: 'dot.path'                   only nodes where that field is non-empty (e.g. 'source.passage')
 *   linked: 'type' | [types]          only nodes linked (any verb, either direction) to a node of that type
 *   conditions: true                  only nodes that name their conditions: a causal or other link with
 *                                     because + assumptions/evidence, or rests_on to an assumption
 *   chain: true                       a causal path through `min` nodes of the type
 *   sameAxis: true                    `min` nodes at one axis position (same year / same stage)
 *   per: 'type'                       every node of that type (at least one) is linked to `min` counted nodes
 * Only live main-branch items count (not superseded, held or on a comparison branch).
 */
export const DRAFT_RULE_KEYS = ['challenge', 'type', 'min', 'has', 'linked', 'conditions', 'chain', 'sameAxis', 'per'];

const liveMain = (x) => x && (x.branch || 'main') === 'main' && x.status !== 'superseded' && x.status !== 'held';
const values = (c) => (c instanceof Map ? [...c.values()] : Array.isArray(c) ? c : []);
const nonEmpty = (v) => (typeof v === 'string' ? v.trim().length > 0 : v !== undefined && v !== null && v !== false);
const dig = (o, path) => path.split('.').reduce((v, k) => (v == null ? v : v[k]), o);

function view(graph) {
  const nodes = values(graph?.nodes).filter(liveMain);
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const edges = values(graph?.edges).filter((e) => liveMain(e) && byId.has(e.from) && byId.has(e.to));
  const nbr = new Map(nodes.map((n) => [n.id, []]));
  const touching = new Map(nodes.map((n) => [n.id, []]));
  for (const e of edges) {
    nbr.get(e.from).push(e.to); nbr.get(e.to).push(e.from);
    touching.get(e.from).push(e); touching.get(e.to).push(e);
  }
  return { nodes, edges, byId, nbr, touching, type: (id) => byId.get(id)?.type };
}

function namesConditions(g, id) {
  return g.touching.get(id).some((e) => {
    const rests = (e.assumptions || []).length + (e.evidence || []).length > 0;
    if (isCausal(e.verb) && nonEmpty(e.because) && rests) return true;
    if (e.verb === 'rests_on' && e.from === id && g.type(e.to) === 'assumption') return true;
    return e.from === id && nonEmpty(e.because) && rests;
  });
}

function challenged(g) {
  return g.edges.some((e) => e.verb === 'contradicts' && g.type(e.to) === 'assumption')
    || g.nodes.some((n) => n.type === 'assumption' && ((n.objections || []).length
      || (n.inferred && g.edges.some((e) => e.verb === 'rests_on' && e.to === n.id))));
}

function longestChain(g, ids, want) {
  const out = new Map([...ids].map((id) => [id, []]));
  for (const e of g.edges) if (isCausal(e.verb) && ids.has(e.from) && ids.has(e.to)) out.get(e.from).push(e.to);
  let best = ids.size ? 1 : 0;
  const dfs = (id, seen) => {
    best = Math.max(best, seen.size);
    if (best >= want) return;
    for (const nx of out.get(id)) if (!seen.has(nx)) { seen.add(nx); dfs(nx, seen); seen.delete(nx); if (best >= want) return; }
  };
  for (const id of ids) { if (best >= want) break; dfs(id, new Set([id])); }
  return best;
}

function passes(rule, g, m) {
  if (!rule || typeof rule !== 'object') return false;
  if (rule.challenge) return challenged(g);
  const types = [].concat(rule.type || []);
  const min = Number.isInteger(rule.min) ? rule.min : 1;
  let set = g.nodes.filter((n) => types.includes(n.type));
  if (rule.has) set = set.filter((n) => nonEmpty(dig(n, rule.has)));
  if (rule.linked) {
    const lt = [].concat(rule.linked);
    set = set.filter((n) => g.nbr.get(n.id).some((id) => lt.includes(g.type(id))));
  }
  if (rule.conditions) set = set.filter((n) => namesConditions(g, n.id));
  if (rule.per) {
    const pt = [].concat(rule.per);
    const owners = g.nodes.filter((n) => pt.includes(n.type));
    const ids = new Set(set.map((n) => n.id));
    return owners.length > 0 && owners.every((o) => new Set(g.nbr.get(o.id).filter((id) => ids.has(id))).size >= min);
  }
  if (rule.chain) return longestChain(g, new Set(set.map((n) => n.id)), min) >= min;
  if (rule.sameAxis) {
    const key = m.axis.kind === 'stages' ? 'stage' : 'year';
    const groups = {};
    for (const n of set) if (n[key] !== undefined && n[key] !== null) groups[n[key]] = (groups[n[key]] || 0) + 1;
    return Object.values(groups).some((k) => k >= min);
  }
  return set.length >= min;
}

/**
 * How far the map is from the method's first draft.
 * @param {{ nodes: Map|Array, edges: Map|Array }} graph   a GraphStore, a snapshot or a client state
 * @returns {{ done: boolean, missing: string[] }}  missing: the `what` of each unmet requirement, in order
 */
export function draftStatus(graph, method) {
  const m = methodOf(method ?? graph?.settings);
  const g = view(graph);
  const missing = (m.draft?.requires || []).filter((r) => !passes(r.test, g, m)).map((r) => r.what);
  return { done: missing.length === 0, missing };
}
