// What clients may send. Everything a browser hands over (a chat message, an action, an edit, and on
// Vercel the whole map) ends up in the store and in model prompts, so records are rebuilt here field
// by field: known fields only, right types, bounded lengths. What does not fit is left out.
//
// Edits (graph-ops.js) refuse a text over its limit; a stored map only loses what no edit could have
// written. test/validate.test.js checks that a map the app itself produced comes through unchanged.

import {
  NODE_TYPES, VERBS, STATUSES, BANDS, SOURCE_STATES, INTENTS, MODES, ACTIONS, AGENTS, DEFAULT_SETTINGS,
} from '../shared/protocol.js';
import { METHODS, phaseIds } from '../shared/methods/index.js';

export const LIMITS = {
  body: 2 * 1024 * 1024, // bytes of one /api/run request
  text: 2000,            // a chat message, a claim, a reason
  detail: 8000,
  short: 300,            // labels, publishers, dates
  url: 2000,
  id: 64,
  refs: 50,              // assumptions or evidence on one link, items in a selection
  records: 200,          // stars on one item
  notes: 50,             // objections or band moves on one item: each may be a long text
  nodes: 2000,
  edges: 4000,
  branches: 200,
  session: 20 * 1024 * 1024, // characters of all edits together on the Node server, kept in memory and on disk
  perOp: 300,            // counted for each edit on top of its text: who, when, which
};

export const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
const ID = /^[A-Za-z0-9][\w:.-]*$/;
/** Ids are printed into prompts: no spaces, no quotes, nothing that reads as a sentence. */
export const isId = (v) => typeof v === 'string' && v.length <= LIMITS.id && ID.test(v);
export const isHttpUrl = (v) => typeof v === 'string' && v.length <= LIMITS.url && /^https?:\/\/\S+$/i.test(v);
/** Unlike `METHODS[id]`, not fooled by "constructor". */
export const isMethod = (v) => typeof v === 'string' && Object.hasOwn(METHODS, v);
export const isAgentId = (v) => typeof v === 'string' && Object.hasOwn(AGENTS, v);
export const isYearSetting = (v) => Number.isInteger(v) && v > 1900 && v < 3000;

const str = (v, max) => (typeof v === 'string' ? v.slice(0, max) : undefined);
const oneOf = (v, list) => (list.includes(v) ? v : undefined);
const bool = (v) => (typeof v === 'boolean' ? v : undefined);
const int = (v, lo, hi) => (Number.isInteger(v) && v >= lo && v <= hi ? v : undefined);
const id = (v) => (isId(v) ? v : undefined);
/** Distinct valid ids, at most `max`. */
export const ids = (v, max = LIMITS.refs) => (Array.isArray(v) ? [...new Set(v.filter(isId))].slice(0, max) : []);
const list = (v, clean, max = LIMITS.records) => (Array.isArray(v) ? v.slice(-max).map(clean).filter(Boolean) : undefined);

/** Drop undefined fields, so an absent field stays absent. */
function pack(o) {
  for (const k of Object.keys(o)) if (o[k] === undefined) delete o[k];
  return o;
}

function author(v) {
  if (!isObj(v) || !['agent', 'person'].includes(v.kind) || !isId(v.id)) return undefined;
  return pack({ kind: v.kind, id: v.id, name: str(v.name, 60) });
}

const stamp = (v) => str(v, 40);

const objection = (o) => (isObj(o) && typeof o.text === 'string' && o.text
  ? pack({ id: id(o.id), text: str(o.text, LIMITS.text), premise: str(o.premise, LIMITS.text), by: author(o.by), at: stamp(o.at) }) : null);
const pref = (p) => { const by = isObj(p) && author(p.by); return by ? pack({ by, at: stamp(p.at) }) : null; };
const move = (m) => { const by = isObj(m) && author(m.by); return by && BANDS.includes(m.band)
  ? pack({ by, at: stamp(m.at), from: m.from === null ? null : oneOf(m.from, BANDS), band: m.band, reason: str(m.reason, LIMITS.text) }) : null; };

function source(s) {
  if (!isObj(s) || typeof s.publisher !== 'string' || !s.publisher.trim()) return undefined;
  return pack({
    publisher: str(s.publisher, LIMITS.short), url: isHttpUrl(s.url) ? s.url : undefined, location: str(s.location, LIMITS.text),
    passage: str(s.passage, LIMITS.text), observed: str(s.observed, LIMITS.short), retrieved: stamp(s.retrieved),
    state: oneOf(s.state, SOURCE_STATES) || 'unverified', checkedBy: author(s.checkedBy), checkedAt: stamp(s.checkedAt),
  });
}

/** Fields nodes and links share. */
const common = (r) => ({
  author: author(r.author), status: oneOf(r.status, STATUSES) || 'proposed', prevStatus: oneOf(r.prevStatus, STATUSES),
  branch: id(r.branch) || 'main', fromBranch: id(r.fromBranch), version: int(r.version, 1, 1e6) || 1,
  protected: bool(r.protected), prompt: id(r.prompt), objections: list(r.objections, objection, LIMITS.notes),
  supersededBy: author(r.supersededBy), replacedBy: id(r.replacedBy),
});

function node(n) {
  if (!isObj(n) || !isId(n.id) || !NODE_TYPES.includes(n.type) || typeof n.text !== 'string' || !n.text.trim()) return null;
  return pack({
    id: n.id, type: n.type, text: str(n.text, LIMITS.text), detail: str(n.detail, LIMITS.detail),
    year: int(n.year, -9999, 9999), stage: int(n.stage, 0, 20), band: oneOf(n.band, BANDS), bandReason: str(n.bandReason, LIMITS.text),
    inferred: bool(n.inferred), source: source(n.source), prefs: list(n.prefs, pref), bandMoves: list(n.bandMoves, move, LIMITS.notes),
    ...common(n),
  });
}

function edge(e) {
  if (!isObj(e) || !isId(e.id) || !isId(e.from) || !isId(e.to) || !VERBS.includes(e.verb)) return null;
  return pack({
    id: e.id, from: e.from, to: e.to, verb: e.verb, because: str(e.because, LIMITS.text),
    assumptions: ids(e.assumptions), evidence: ids(e.evidence), ...common(e),
  });
}

function branch(b) {
  if (!isObj(b) || !isId(b.id) || b.id === 'main') return null;
  const keep = oneOf(b.keep ?? b.resolved, ['original', 'variant', 'both']);
  const groups = isObj(b.groups) ? { holds: ids(b.groups.holds, LIMITS.nodes), review: ids(b.groups.review, LIMITS.nodes), fails: ids(b.groups.fails, LIMITS.nodes) } : undefined;
  return pack({
    id: b.id, base: 'main', changed: id(b.changed), replacement: str(b.replacement, LIMITS.text), label: str(b.label, LIMITS.short),
    groups, variantAssumption: id(b.variantAssumption), state: oneOf(b.state, ['open', 'resolved']) || (keep ? 'resolved' : 'open'),
    keep, createdBy: author(b.createdBy), at: stamp(b.at), resolvedBy: author(b.resolvedBy), resolvedAt: stamp(b.resolvedAt),
  });
}

/** Settings are printed into the SYSTEM prompt: every value is a known word or a year. */
export function cleanSettings(raw) {
  const s = isObj(raw) ? raw : {};
  const d = DEFAULT_SETTINGS;
  const method = isMethod(s.method) ? s.method : d.method;
  const phases = phaseIds(method);
  const now = isYearSetting(s.now) ? s.now : d.now;
  const wanted = isYearSetting(s.horizon) ? s.horizon : d.horizon;
  return {
    now, horizon: wanted > now ? wanted : now + 14, phase: phases.includes(s.phase) ? s.phase : phases[0],
    intent: oneOf(s.intent, INTENTS) || d.intent, mode: oneOf(s.mode, MODES) || d.mode, paused: s.paused === true,
    muted: Array.isArray(s.muted) ? [...new Set(s.muted.filter(isAgentId))] : [], method,
  };
}

/** A map from outside: { settings, seq, nodes, edges, branches }, rebuilt record by record. */
export function cleanSnapshot(raw) {
  const s = isObj(raw) ? raw : {};
  const all = (v, clean, max) => (Array.isArray(v) ? v.slice(0, max).map(clean).filter(Boolean) : []);
  return {
    settings: cleanSettings(s.settings), seq: int(s.seq, 0, 1e9) ?? 0,
    nodes: all(s.nodes, node, LIMITS.nodes), edges: all(s.edges, edge, LIMITS.edges), branches: all(s.branches, branch, LIMITS.branches),
  };
}

/** The number of the last round: sent on its own, or read off the messages of an older client. */
export function cleanRound(body) {
  const rounds = Array.isArray(body.messages) ? body.messages.slice(-5000).map((m) => int(m?.round, 0, 1e6) || 0) : [];
  return rounds.reduce((a, b) => Math.max(a, b), int(body.round, 0, 1e6) || 0);
}

// ---------------------------------------------------------------------------------------------
// Requests
// ---------------------------------------------------------------------------------------------

const bad = (error) => ({ error });
const PARAM_TEXTS = { text: 'the text', premise: 'the premise', replacement: 'the replacement' };
const PARAM_IDS = ['assumption', 'branch', 'message', 'target'];

/** The echo fields a reply carries back to the sender. */
export const echo = (m) => pack({ clientId: str(m?.clientId, 100), opId: str(m?.opId, 200) });

/** C2S.send -> { text, selection } or { error }. */
export function cleanSend(m) {
  if (typeof m.text !== 'string' || !m.text.trim()) return bad('empty message');
  if (m.text.length > LIMITS.text) return bad(`message exceeds ${LIMITS.text} characters`);
  return { text: m.text.trim(), selection: ids(m.selection) };
}

/** C2S.action -> { kind, target, params } or { error }. Unknown params are left out. */
export function cleanAction(m) {
  if (typeof m.kind !== 'string' || !ACTIONS.includes(m.kind)) return bad(`unknown action ${str(String(m.kind), 40)}`);
  if (m.params !== undefined && !isObj(m.params)) return bad('action params must be an object');
  const p = m.params || {};
  const params = {};
  for (const [k, what] of Object.entries(PARAM_TEXTS)) {
    if (typeof p[k] !== 'string') continue;
    if (p[k].length > LIMITS.text) return bad(`${what} exceeds ${LIMITS.text} characters`);
    params[k] = p[k];
  }
  for (const k of PARAM_IDS) if (isId(p[k])) params[k] = p[k];
  for (const k of ['on', 'ask']) if (typeof p[k] === 'boolean') params[k] = p[k];
  if (['matrix', 'arcs'].includes(p.method)) params.method = p.method;
  if (['original', 'variant', 'both'].includes(p.keep)) params.keep = p.keep;
  const target = Array.isArray(m.target) ? ids(m.target, 10) : id(m.target);
  return pack({ kind: m.kind, target, params });
}
