// Per-op validation and mutation for GraphStore. Each handler has:
//   check(store, env) -> null | { code, error }   validates and NORMALISES env.op in place (fills ids,
//                                                  defaults, timestamps) so the stored op replays exactly
//   run(store, env)   -> effects                   deterministic mutation; returns touched records
// check() runs only on live ops; replay calls run() alone on logged (already normalised) envelopes.

import {
  NODE_TYPES, VERBS, isCausal, STATUSES, BANDS, SOURCE_STATES, INTENTS, MODES, DEFAULT_SETTINGS, shortId,
} from '../shared/protocol.js';
import { METHODS, methodOf, phaseIds, preferable, typeInfo } from '../shared/methods/index.js';
import { STUDIO, STUDIO_LIMITS, cleanStudio } from '../shared/methods/studio.js';
import { walk } from './compare.js';
import { LIMITS, isAgentId, isHttpUrl, isId, isMethod, isYearSetting } from './validate.js';

// NODE_TYPES is the union of every method pack's types: a node made under one method stays valid
// (and editable) after the session switches to another.
const NODE_PATCH = ['text', 'detail', 'year', 'stage', 'band', 'bandReason', 'status', 'inferred', 'source'];
const MAX_STAGE = Math.max(STUDIO_LIMITS.stages, ...Object.values(METHODS).map((m) => (m.axis.stops || []).length)) - 1;
const EDGE_PATCH = ['because', 'verb', 'assumptions', 'evidence', 'status'];
// What a new record may carry; anything else a client adds is dropped, not stored.
const NODE_KEYS = ['id', 'type', ...NODE_PATCH, 'author', 'branch', 'prompt'];
const EDGE_KEYS = ['id', 'from', 'to', ...EDGE_PATCH, 'author', 'branch', 'prompt'];
const SOURCE_KEYS = ['publisher', 'url', 'location', 'passage', 'observed', 'retrieved', 'state'];
const SETTINGS_KEYS = [...Object.keys(DEFAULT_SETTINGS), 'studio'];
// The same for the op around it.
const OP_KEYS = {
  add_node: ['node'], add_edge: ['edge'], update_node: ['id', 'patch', 'baseVersion'], update_edge: ['id', 'patch', 'baseVersion'],
  object: ['target', 'objection'], prefer: ['id', 'on'], move_band: ['id', 'band', 'reason'], supersede: ['kind', 'id', 'by'],
  restore: ['kind', 'id'], set_settings: ['patch'], branch: ['branch'], resolve_branch: ['branch', 'keep'],
};
const AGENT_STATUSES = ['proposed', 'held'];

const fail = (code, error) => ({ code, error });
const isStr = (s) => typeof s === 'string';
const nonEmpty = (s) => isStr(s) && s.trim().length > 0;
const isPerson = (a) => a && a.kind === 'person';
const isAgent = (a) => a && a.kind === 'agent';
const dead = (item) => !item || item.status === 'superseded';
const keepOnly = (rec, keys) => { for (const k of Object.keys(rec)) if (!keys.includes(k)) delete rec[k]; };
const pick = (rec, keys) => Object.fromEntries(keys.filter((k) => rec[k] !== undefined).map((k) => [k, rec[k]]));
/** A failure for the first [value, limit, name] whose text is over its limit. */
function tooLong(...checks) {
  const hit = checks.find(([v, max]) => isStr(v) && v.length > max);
  return hit ? fail('invalid', `${hit[2]} exceeds ${hit[1]} characters`) : null;
}
/** Items a person made, or edited by hand, are off limits for agents. */
const humanOwned = (item) => isPerson(item.author) || item.protected === true;

// ---------------------------------------------------------------------------------------------
// Field validators
// ---------------------------------------------------------------------------------------------

/** Accept integers and 4-digit numeric strings (models sometimes quote years). */
function normYear(y) {
  if (y === undefined || y === null) return { ok: true, value: y };
  if (isStr(y) && /^-?\d{1,4}$/.test(y.trim())) y = Number(y.trim());
  if (typeof y !== 'number' || !Number.isFinite(y)) return { ok: false };
  return { ok: true, value: Math.round(y) };
}

/** Stage index on a stages axis: a non-negative integer (numeric strings accepted). */
function normStage(v) {
  if (v === undefined || v === null) return { ok: true, value: v };
  if (isStr(v) && /^\d{1,2}$/.test(v.trim())) v = Number(v.trim());
  if (!Number.isInteger(v) || v < 0 || v > Math.max(0, MAX_STAGE)) return { ok: false };
  return { ok: true, value: v };
}

/** Source states follow the evidence rules: a lead without a passage stays unverified,
 *  "checked" is a mark only a person adds after reading the passage. */
function normSource(src, prev, actor, at) {
  if (!src || typeof src !== 'object' || Array.isArray(src)) return fail('invalid', 'source must be an object');
  const s = { ...(prev || {}), ...pick(src, SOURCE_KEYS) };
  if (!nonEmpty(s.publisher)) return fail('invalid', 'source.publisher is required');
  for (const k of ['url', 'location', 'passage', 'observed', 'retrieved']) {
    if (s[k] !== undefined && s[k] !== null && !isStr(s[k])) return fail('invalid', `source.${k} must be a string`);
  }
  if (nonEmpty(s.url) && !isHttpUrl(s.url)) return fail('invalid', 'source.url must be a web address');
  const long = tooLong([s.publisher, LIMITS.short, 'source.publisher'], [s.location, LIMITS.text, 'source.location'], [s.passage, LIMITS.text, 'source.passage'],
    [s.observed, LIMITS.short, 'source.observed'], [s.retrieved, 40, 'source.retrieved']);
  if (long) return long;
  if (s.state === undefined) s.state = nonEmpty(s.passage) && (nonEmpty(s.url) || nonEmpty(s.location)) ? 'attached' : 'unverified';
  if (!SOURCE_STATES.includes(s.state)) return fail('invalid', `source.state must be one of ${SOURCE_STATES.join(', ')}`);
  if (s.state === 'checked' && (!prev || prev.state !== 'checked')) {
    if (!isPerson(actor)) return fail('forbidden', 'only a person can mark a source as checked');
    s.checkedBy = actor;
    s.checkedAt = at;
  }
  if (!s.retrieved) s.retrieved = at.slice(0, 10);
  return { source: s };
}

/** Validate node fields shared by add_node and update_node (on the merged record). */
function checkNodeFields(n) {
  if (!NODE_TYPES.includes(n.type)) return fail('invalid', `unknown node type "${n.type}"`);
  if (!nonEmpty(n.text)) return fail('invalid', 'node.text must be a non-empty string');
  if (n.detail !== undefined && n.detail !== null && !isStr(n.detail)) return fail('invalid', 'node.detail must be a string');
  if (n.band !== undefined && n.band !== null && !BANDS.includes(n.band)) return fail('invalid', `band must be one of ${BANDS.join(', ')}`);
  if (n.bandReason !== undefined && n.bandReason !== null && !isStr(n.bandReason)) return fail('invalid', 'bandReason must be a string');
  if (n.inferred !== undefined && typeof n.inferred !== 'boolean') return fail('invalid', 'inferred must be a boolean');
  if (!STATUSES.includes(n.status)) return fail('invalid', `status must be one of ${STATUSES.join(', ')}`);
  return tooLong([n.text, LIMITS.text, 'the text'], [n.detail, LIMITS.detail, 'the detail'], [n.bandReason, LIMITS.text, 'the reason']);
}

/** A referenced node must exist, and may live on main or on the same compare branch. */
function refNode(store, id, branch, what) {
  const n = isStr(id) ? store.nodes.get(id) : null;
  if (!n) return fail('missing_ref', `${what} "${id}" does not exist`);
  if (n.branch !== 'main' && n.branch !== branch) return fail('invalid', `${what} "${id}" lives on another branch`);
  return null;
}

/** Validate a full edge record (after defaults or after a patch merge). */
function checkEdgeFields(store, e) {
  if (!VERBS.includes(e.verb)) return fail('invalid', `unknown verb "${e.verb}"`);
  if (!Array.isArray(e.assumptions) || !e.assumptions.every(isStr)) return fail('invalid', 'edge.assumptions must be an array of ids');
  if (!Array.isArray(e.evidence) || !e.evidence.every(isStr)) return fail('invalid', 'edge.evidence must be an array of ids');
  if (e.because !== undefined && e.because !== null && !isStr(e.because)) return fail('invalid', 'edge.because must be a string');
  const long = tooLong([e.because, LIMITS.text, 'the reason']);
  if (long) return long;
  if (e.assumptions.length > LIMITS.refs || e.evidence.length > LIMITS.refs) return fail('invalid', `a link can name at most ${LIMITS.refs} assumptions or signals`);
  if (!STATUSES.includes(e.status)) return fail('invalid', `status must be one of ${STATUSES.join(', ')}`);
  if (e.from === e.to) return fail('invalid', 'an edge cannot point at its own source');
  for (const [id, what] of [[e.from, 'from'], [e.to, 'to']]) {
    const err = refNode(store, id, e.branch, what);
    if (err) return err;
  }
  for (const id of e.assumptions) {
    const err = refNode(store, id, e.branch, 'assumption');
    if (err) return err;
    if (store.nodes.get(id).type !== 'assumption') return fail('invalid', `"${id}" is not an assumption`);
  }
  for (const id of e.evidence) {
    const err = refNode(store, id, e.branch, 'evidence');
    if (err) return err;
    if (store.nodes.get(id).type !== 'signal') return fail('invalid', `evidence "${id}" is not a signal`);
  }
  // Every causal link names its condition: a reason, and what it rests on.
  if (isCausal(e.verb)) {
    if (!nonEmpty(e.because)) return fail('needs_because', `a "${e.verb}" link needs a non-empty because`);
    if (e.assumptions.length === 0 && e.evidence.length === 0) {
      return fail('needs_because', `a "${e.verb}" link must list the assumptions or signals it rests on`);
    }
  }
  return null;
}

function checkBranchRef(store, branch) {
  if (branch === 'main') return null;
  const b = store.branches.get(branch);
  if (!b) return fail('missing_ref', `branch "${branch}" does not exist`);
  if (b.state !== 'open') return fail('conflict', `branch "${branch}" is already resolved`);
  return null;
}

function target(store, kind, id) {
  if (kind !== 'node' && kind !== 'edge') return { err: fail('invalid', 'kind must be "node" or "edge"') };
  const item = kind === 'node' ? store.nodes.get(id) : store.edges.get(id);
  if (!item) return { err: fail('missing_ref', `${kind} "${id}" does not exist`) };
  return { item };
}

/** Default status for new items: agents propose, people accept. */
function defaultStatus(given, author) {
  if (given === undefined) return isPerson(author) ? 'accepted' : 'proposed';
  return given;
}

function checkAuthor(env, rec) {
  const actor = env.actor;
  // People sign with their own name: nobody adds a claim as someone else, or as the Critic.
  if (rec.author === undefined || isPerson(actor)) { rec.author = actor; return null; }
  const a = rec.author;
  if (!a || !['agent', 'person'].includes(a.kind) || !isId(a.id)) return fail('invalid', 'author must be { kind, id, name }');
  rec.author = { kind: a.kind, id: a.id, ...(isStr(a.name) ? { name: a.name.slice(0, 60) } : {}) };
  // An agent may not put words in a person's mouth. Exception: the orchestrator seeds the idea
  // node from the person's own first message.
  if (isAgent(actor) && isPerson(a) && rec.type !== 'idea') return fail('forbidden', 'an agent cannot author items as a person');
  return null;
}

// ---------------------------------------------------------------------------------------------
// Handlers
// ---------------------------------------------------------------------------------------------

/** The op with the fields its type has, and nothing else. */
export const cleanOp = (op) => {
  const out = { type: op.type, ...pick(op, OP_KEYS[op.type]) };
  if (op.type === 'object' && out.target && typeof out.target === 'object') out.target = pick(out.target, ['kind', 'id']);
  return out;
};

const clone = (x) => structuredClone(x);
const fx = (store, { nodes = [], edges = [], branches = [], settings = false } = {}) => {
  const out = {
    nodes: nodes.map((id) => clone(store.nodes.get(id))),
    edges: edges.map((id) => clone(store.edges.get(id))),
    branches: branches.map((id) => clone(store.branches.get(id))),
  };
  if (settings) out.settings = clone(store.settings);
  return out;
};

export const HANDLERS = {
  add_node: {
    check(store, env) {
      const { op } = env;
      if (!op.node || typeof op.node !== 'object') return fail('invalid', 'add_node needs a node');
      const n = op.node;
      keepOnly(n, NODE_KEYS); // among others prefs, bandMoves and objections: they have their own ops
      n.id ??= shortId('n');
      if (!isId(n.id)) return fail('invalid', 'node.id must be a short id without spaces');
      if ((n.id === 'idea') !== (n.type === 'idea')) return fail('invalid', 'the id "idea" belongs to the idea');
      if (store.nodes.size >= LIMITS.nodes) return fail('full', `this map is full (${LIMITS.nodes} items)`);
      if (store.nodes.has(n.id) || store.edges.has(n.id)) return fail('conflict', `id "${n.id}" already exists`);
      const err = checkAuthor(env, n);
      if (err) return err;
      n.branch ??= env.branch;
      env.branch = n.branch;
      const be = checkBranchRef(store, n.branch);
      if (be) return be;
      n.status = defaultStatus(n.status, n.author);
      if (isAgent(env.actor) && STATUSES.includes(n.status) && !AGENT_STATUSES.includes(n.status)) return fail('forbidden', `an agent cannot create a ${n.status} item`);
      const y = normYear(n.year);
      if (!y.ok) return fail('invalid', 'node.year must be a number');
      if (y.value === undefined || y.value === null) delete n.year; else n.year = y.value;
      const st = normStage(n.stage);
      if (!st.ok) return fail('invalid', `node.stage must be an integer from 0 to ${MAX_STAGE}`);
      if (st.value === undefined || st.value === null) delete n.stage; else n.stage = st.value;
      if (isStr(n.text)) n.text = n.text.trim();
      const fe = checkNodeFields(n);
      if (fe) return fe;
      if (n.source !== undefined) {
        const s = normSource(n.source, null, env.actor, env.at);
        if (s.code) return s;
        n.source = s.source;
      }
      n.version = 1;
      if (!isId(n.prompt)) delete n.prompt;
      if (env.prompt !== undefined && n.prompt === undefined) n.prompt = env.prompt;
      return null;
    },
    run(store, env) {
      const n = clone(env.op.node);
      store.nodes.set(n.id, n);
      return fx(store, { nodes: [n.id] });
    },
  },

  add_edge: {
    check(store, env) {
      const { op } = env;
      if (!op.edge || typeof op.edge !== 'object') return fail('invalid', 'add_edge needs an edge');
      const e = op.edge;
      keepOnly(e, EDGE_KEYS);
      e.id ??= shortId('e');
      if (!isId(e.id) || e.id === 'idea') return fail('invalid', 'edge.id must be a short id without spaces, and not "idea"');
      if (store.edges.size >= LIMITS.edges) return fail('full', `this map is full (${LIMITS.edges} links)`);
      if (store.nodes.has(e.id) || store.edges.has(e.id)) return fail('conflict', `id "${e.id}" already exists`);
      const err = checkAuthor(env, e);
      if (err) return err;
      e.branch ??= env.branch;
      env.branch = e.branch;
      const be = checkBranchRef(store, e.branch);
      if (be) return be;
      e.assumptions ??= [];
      e.evidence ??= [];
      e.status = defaultStatus(e.status, e.author);
      if (isAgent(env.actor) && STATUSES.includes(e.status) && !AGENT_STATUSES.includes(e.status)) return fail('forbidden', `an agent cannot create a ${e.status} item`);
      if (isStr(e.because)) e.because = e.because.trim();
      const fe = checkEdgeFields(store, e);
      if (fe) return fe;
      // A late agent link that leans on something superseded is held for review, not drawn.
      if (isAgent(env.actor) && [e.from, e.to, ...e.assumptions, ...e.evidence].some((id) => dead(store.nodes.get(id)))) {
        e.status = 'held';
      }
      e.version = 1;
      if (!isId(e.prompt)) delete e.prompt;
      if (env.prompt !== undefined && e.prompt === undefined) e.prompt = env.prompt;
      return null;
    },
    run(store, env) {
      const e = clone(env.op.edge);
      store.edges.set(e.id, e);
      return fx(store, { edges: [e.id] });
    },
  },

  update_node: {
    check(store, env) {
      const { op, actor } = env;
      const n = store.nodes.get(op.id);
      if (!n) return fail('missing_ref', `node "${op.id}" does not exist`);
      env.branch = n.branch;
      const patch = op.patch;
      if (!patch || typeof patch !== 'object' || Object.keys(patch).length === 0) return fail('invalid', 'update_node needs a non-empty patch');
      const bad = Object.keys(patch).filter((k) => !NODE_PATCH.includes(k));
      if (bad.length) return fail('invalid', `cannot patch ${bad.join(', ')}`);
      if (op.baseVersion !== undefined && op.baseVersion !== n.version) {
        return fail('conflict', `node "${n.id}" is at version ${n.version}, not ${op.baseVersion}`);
      }
      if (isAgent(actor)) {
        if (humanOwned(n)) return fail('forbidden', 'agents may propose changes to human items but not overwrite them');
        if (patch.status !== undefined && patch.status === 'accepted') return fail('forbidden', 'only a person can accept an item');
      }
      if ('year' in patch) {
        const y = normYear(patch.year);
        if (!y.ok) return fail('invalid', 'year must be a number or null');
        patch.year = y.value ?? null;
      }
      if ('stage' in patch) {
        const st = normStage(patch.stage);
        if (!st.ok) return fail('invalid', `stage must be an integer from 0 to ${MAX_STAGE}, or null`);
        patch.stage = st.value ?? null;
      }
      if (isStr(patch.text)) patch.text = patch.text.trim();
      if (patch.source !== undefined) {
        const s = normSource(patch.source, n.source, actor, env.at);
        if (s.code) return s;
        patch.source = s.source; // full merged source, so a shallow client merge is right
      }
      const merged = { ...n, ...patch };
      if (merged.year === null) delete merged.year;
      if (merged.stage === null) delete merged.stage;
      return checkNodeFields(merged);
    },
    run(store, env) {
      const n = store.nodes.get(env.op.id);
      Object.assign(n, clone(env.op.patch));
      if (n.year === null) delete n.year;
      if (n.stage === null) delete n.stage;
      n.version += 1;
      if (isPerson(env.actor)) n.protected = true;
      return fx(store, { nodes: [n.id] });
    },
  },

  update_edge: {
    check(store, env) {
      const { op, actor } = env;
      const e = store.edges.get(op.id);
      if (!e) return fail('missing_ref', `edge "${op.id}" does not exist`);
      env.branch = e.branch;
      const patch = op.patch;
      if (!patch || typeof patch !== 'object' || Object.keys(patch).length === 0) return fail('invalid', 'update_edge needs a non-empty patch');
      const bad = Object.keys(patch).filter((k) => !EDGE_PATCH.includes(k));
      if (bad.length) return fail('invalid', `cannot patch ${bad.join(', ')}`);
      if (op.baseVersion !== undefined && op.baseVersion !== e.version) {
        return fail('conflict', `edge "${e.id}" is at version ${e.version}, not ${op.baseVersion}`);
      }
      if (isAgent(actor)) {
        if (humanOwned(e)) return fail('forbidden', 'agents may propose changes to human items but not overwrite them');
        if (patch.status === 'accepted') return fail('forbidden', 'only a person can accept an item');
      }
      if (isStr(patch.because)) patch.because = patch.because.trim();
      return checkEdgeFields(store, { ...e, ...patch });
    },
    run(store, env) {
      const e = store.edges.get(env.op.id);
      Object.assign(e, clone(env.op.patch));
      e.version += 1;
      if (isPerson(env.actor)) e.protected = true;
      return fx(store, { edges: [e.id] });
    },
  },

  object: {
    check(store, env) {
      const { op } = env;
      const t = op.target || {};
      const { item, err } = target(store, t.kind, t.id);
      if (err) return err;
      env.branch = item.branch;
      const o = op.objection;
      if (!o || !nonEmpty(o.text)) return fail('invalid', 'objection.text is required');
      if (o.premise !== undefined && o.premise !== null && !isStr(o.premise)) return fail('invalid', 'objection.premise must be a string');
      const long = tooLong([o.text, LIMITS.text, 'the objection'], [o.premise, LIMITS.text, 'the premise']);
      if (long) return long;
      if ((item.objections || []).length >= LIMITS.notes) return fail('full', `at most ${LIMITS.notes} objections to one item`);
      keepOnly(o, ['id', 'text', 'premise']);
      if (!isId(o.id)) o.id = shortId('o');
      o.by = env.actor; // an objection is always recorded under whoever raised it
      o.at = env.at;
      o.text = o.text.trim();
      return null;
    },
    run(store, env) {
      const { target: t, objection } = env.op;
      const item = t.kind === 'node' ? store.nodes.get(t.id) : store.edges.get(t.id);
      item.objections = [...(item.objections || []), clone(objection)];
      // A challenge never removes: superseded stays superseded, everything else becomes contested.
      if (item.status !== 'superseded') item.status = 'contested';
      return fx(store, t.kind === 'node' ? { nodes: [t.id] } : { edges: [t.id] });
    },
  },

  prefer: {
    check(store, env) {
      const { op, actor } = env;
      if (!isPerson(actor)) return fail('forbidden', 'simulated perspectives cannot record a preference');
      const n = store.nodes.get(op.id);
      if (!n) return fail('missing_ref', `node "${op.id}" does not exist`);
      // What people can star depends on the method: scenarios, options, hypotheses.
      const ok = preferable(store.settings);
      if (!ok.includes(n.type) && !preferable().includes(n.type)) {
        return fail('invalid', `only ${ok.map((t) => typeInfo(t, store.settings).plural.toLowerCase()).join(' or ')} can be preferred`);
      }
      env.branch = n.branch;
      if (op.on === undefined) op.on = !(n.prefs || []).some((p) => p.by.id === actor.id); // toggle
      if (typeof op.on !== 'boolean') return fail('invalid', 'prefer.on must be a boolean');
      return null;
    },
    run(store, env) {
      const n = store.nodes.get(env.op.id);
      const prefs = (n.prefs || []).filter((p) => p.by.id !== env.actor.id);
      if (env.op.on) prefs.push({ by: clone(env.actor), at: env.at });
      n.prefs = prefs;
      return fx(store, { nodes: [n.id] });
    },
  },

  move_band: {
    check(store, env) {
      const { op, actor } = env;
      if (!isPerson(actor)) return fail('forbidden', 'only a person can move a scenario between bands');
      const n = store.nodes.get(op.id);
      if (!n) return fail('missing_ref', `node "${op.id}" does not exist`);
      if (n.type !== 'scenario') return fail('invalid', 'only scenarios sit in plausibility bands');
      if (!BANDS.includes(op.band)) return fail('invalid', `band must be one of ${BANDS.join(', ')}`);
      if (op.reason !== undefined && op.reason !== null && !isStr(op.reason)) return fail('invalid', 'reason must be a string');
      const long = tooLong([op.reason, LIMITS.text, 'the reason']);
      if (long) return long;
      if ((n.bandMoves || []).length >= LIMITS.notes) return fail('full', `at most ${LIMITS.notes} moves of one item`);
      env.branch = n.branch;
      return null;
    },
    run(store, env) {
      const n = store.nodes.get(env.op.id);
      const move = { by: clone(env.actor), at: env.at, from: n.band ?? null, band: env.op.band };
      if (env.op.reason) move.reason = env.op.reason;
      n.bandMoves = [...(n.bandMoves || []), move];
      n.band = env.op.band;
      return fx(store, { nodes: [n.id] });
    },
  },

  supersede: {
    check(store, env) {
      const { op, actor } = env;
      const { item, err } = target(store, op.kind, op.id);
      if (err) return err;
      env.branch = item.branch;
      if (isAgent(actor) && humanOwned(item)) return fail('forbidden', 'agents cannot hide human items');
      if (item.status === 'superseded') return fail('conflict', `${op.kind} "${op.id}" is already superseded`);
      if (op.by !== undefined && op.by !== null && !isId(op.by)) return fail('invalid', 'by must be an id');
      return null;
    },
    run(store, env) {
      const { kind, id, by } = env.op;
      const item = kind === 'node' ? store.nodes.get(id) : store.edges.get(id);
      supersedeItem(item, env.actor, by);
      return fx(store, kind === 'node' ? { nodes: [id] } : { edges: [id] });
    },
  },

  restore: {
    check(store, env) {
      const { op, actor } = env;
      const { item, err } = target(store, op.kind, op.id);
      if (err) return err;
      env.branch = item.branch;
      if (item.status !== 'superseded') return fail('conflict', `${op.kind} "${op.id}" is not superseded`);
      if (isAgent(actor) && (humanOwned(item) || isPerson(item.supersededBy))) {
        return fail('forbidden', 'agents cannot undo a person\'s decision');
      }
      return null;
    },
    run(store, env) {
      const { kind, id } = env.op;
      const item = kind === 'node' ? store.nodes.get(id) : store.edges.get(id);
      item.status = item.prevStatus || (isPerson(item.author) ? 'accepted' : 'proposed');
      delete item.prevStatus; delete item.supersededBy; delete item.replacedBy;
      return fx(store, kind === 'node' ? { nodes: [id] } : { edges: [id] });
    },
  },

  set_settings: {
    check(store, env) {
      const { op, actor } = env;
      env.branch = 'main';
      const p = op.patch;
      if (!p || typeof p !== 'object' || Object.keys(p).length === 0) return fail('invalid', 'set_settings needs a patch');
      const bad = Object.keys(p).filter((k) => !SETTINGS_KEYS.includes(k));
      if (bad.length) return fail('invalid', `unknown settings ${bad.join(', ')}`);
      if ('now' in p && !isYearSetting(p.now)) return fail('invalid', 'now must be a year');
      if ('horizon' in p && !isYearSetting(p.horizon)) return fail('invalid', 'horizon must be a year');
      if ((p.horizon ?? store.settings.horizon) <= (p.now ?? store.settings.now)) return fail('invalid', 'horizon must be after now');
      if ('method' in p && !isMethod(p.method)) return fail('invalid', `method must be one of ${Object.keys(METHODS).join(', ')}`);
      // The phase belongs to the method. Switching method without naming a phase moves to the new
      // method's first phase when the current one does not exist there (normalised into the op).
      if ('studio' in p || p.method === STUDIO) {
        if ((p.method ?? store.settings.method) !== STUDIO) return fail('invalid', 'only the method "studio" brings its own description');
        p.studio = cleanStudio(p.studio ?? store.settings.studio);
        if (!p.studio) return fail('invalid', 'This method is not complete. Finish it in the Studio.');
      }
      const method = methodOf({ ...store.settings, ...p });
      const phases = phaseIds(method);
      if ('phase' in p && !phases.includes(p.phase)) return fail('invalid', `phase must be one of ${phases.join(', ')}`);
      if ('method' in p && !('phase' in p) && !phases.includes(store.settings.phase)) p.phase = phases[0];
      if ('intent' in p && !INTENTS.includes(p.intent)) return fail('invalid', `intent must be one of ${INTENTS.join(', ')}`);
      if ('mode' in p && !MODES.includes(p.mode)) return fail('invalid', `mode must be one of ${MODES.join(', ')}`);
      if ('paused' in p && typeof p.paused !== 'boolean') return fail('invalid', 'paused must be a boolean');
      if ('muted' in p && !(Array.isArray(p.muted) && p.muted.length <= LIMITS.refs && p.muted.every(isAgentId))) return fail('invalid', 'muted must be an array of agent ids');
      if (p.muted) p.muted = [...new Set(p.muted)];
      // People steer: an agent may pause itself into silence, never resume or unmute.
      if (isAgent(actor)) {
        if (p.paused === false) return fail('forbidden', 'only a person can resume');
        if ('muted' in p) return fail('forbidden', 'only a person can mute or unmute agents');
      }
      return null;
    },
    run(store, env) {
      Object.assign(store.settings, clone(env.op.patch));
      if (store.settings.method !== STUDIO) delete store.settings.studio;
      return fx(store, { settings: true });
    },
  },

  branch: {
    check(store, env) {
      const { op } = env;
      env.branch = 'main';
      const b = op.branch;
      if (!b || typeof b !== 'object') return fail('invalid', 'branch op needs a branch');
      keepOnly(b, ['id', 'base', 'changed', 'replacement', 'label', 'variantAssumption']);
      b.id ??= shortId('b');
      if (store.branches.size >= LIMITS.branches) return fail('full', `at most ${LIMITS.branches} comparisons on one map`);
      if (!isId(b.id) || b.id === 'main') return fail('invalid', 'branch.id must be a string other than "main"');
      if (store.branches.has(b.id)) return fail('conflict', `branch "${b.id}" already exists`);
      b.base ??= 'main';
      if (b.base !== 'main') return fail('invalid', 'branches start from main');
      const a = store.nodes.get(b.changed);
      if (!a) return fail('missing_ref', `assumption "${b.changed}" does not exist`);
      if (a.type !== 'assumption' || a.branch !== 'main') return fail('invalid', 'a comparison changes one assumption on main');
      if (a.status === 'superseded') return fail('conflict', 'That assumption is no longer on the map. Put it back from the Outline, or change another one.');
      if (!nonEmpty(b.replacement)) return fail('invalid', 'branch.replacement is required');
      b.replacement = b.replacement.trim();
      if (!nonEmpty(b.label)) b.label = b.replacement.length > 60 ? `${b.replacement.slice(0, 57)}…` : b.replacement;
      const long = tooLong([b.replacement, LIMITS.text, 'the replacement'], [b.label, LIMITS.short, 'the label']);
      if (long) return long;
      b.groups = walk(store, b.changed);
      if (b.variantAssumption !== undefined && !isId(b.variantAssumption)) return fail('invalid', 'variantAssumption must be an id');
      b.state = 'open';
      b.createdBy = env.actor;
      b.at = env.at;
      return null;
    },
    run(store, env) {
      const b = clone(env.op.branch);
      store.branches.set(b.id, b);
      return fx(store, { branches: [b.id] });
    },
  },

  resolve_branch: {
    check(store, env) {
      const { op, actor } = env;
      env.branch = 'main';
      if (op.branch && typeof op.branch === 'object') op.branch = op.branch.id; // accept the record too
      const b = store.branches.get(op.branch);
      if (!b) return fail('missing_ref', `branch "${op.branch}" does not exist`);
      if (b.state !== 'open') return fail('conflict', `branch "${b.id}" is already resolved`);
      if (!['original', 'variant', 'both'].includes(op.keep)) return fail('invalid', 'keep must be original, variant or both');
      if (!isPerson(actor)) return fail('forbidden', 'only a participant decides which version to keep');
      return null;
    },
    run(store, env) {
      return resolveBranch(store, env);
    },
  },
};

function supersedeItem(item, actor, by) {
  if (item.status === 'superseded') return false;
  item.prevStatus = item.status;
  item.status = 'superseded';
  item.supersededBy = clone(actor);
  if (by) item.replacedBy = by;
  return true;
}

/** Keep original: hide the branch. Keep variant: hide what no longer follows and bring the branch to
 *  main. Keep both: bring the branch to main. Nothing is deleted. */
function resolveBranch(store, env) {
  const b = store.branches.get(env.op.branch);
  const keep = env.op.keep;
  const touchedNodes = new Set();
  const touchedEdges = new Set();
  const live = (item) => item.branch === b.id && item.status !== 'superseded';
  const branchNodes = [...store.nodes.values()].filter(live);
  const branchEdges = [...store.edges.values()].filter(live);

  if (keep === 'original') {
    for (const item of branchNodes) if (supersedeItem(item, env.actor, null)) touchedNodes.add(item.id);
    for (const item of branchEdges) if (supersedeItem(item, env.actor, null)) touchedEdges.add(item.id);
  }
  if (keep === 'variant') {
    const gone = new Set([...(b.groups?.fails || []), b.changed]);
    for (const id of gone) {
      const n = store.nodes.get(id);
      if (n && n.branch === 'main' && supersedeItem(n, env.actor, b.variantAssumption && id === b.changed ? b.variantAssumption : null)) {
        touchedNodes.add(id);
      }
    }
    for (const e of store.edges.values()) {
      if (e.branch !== 'main') continue;
      if ((gone.has(e.from) || gone.has(e.to)) && supersedeItem(e, env.actor, null)) touchedEdges.add(e.id);
    }
  }
  if (keep === 'variant' || keep === 'both') {
    const goneNow = (id) => store.nodes.get(id)?.status === 'superseded';
    for (const item of branchNodes) { item.branch = 'main'; item.fromBranch = b.id; touchedNodes.add(item.id); }
    for (const item of branchEdges) {
      // A branch link that still points at a claim the variant retired retires with it.
      if (goneNow(item.from) || goneNow(item.to)) supersedeItem(item, env.actor, null);
      item.branch = 'main'; item.fromBranch = b.id; touchedEdges.add(item.id);
    }
  }
  if (keep === 'variant') {
    // A premise that only carried what is gone goes with it: alone it would stand undated above the question.
    const named = (e) => [e.from, e.to, ...(e.assumptions || []), ...(e.evidence || [])];
    const used = new Set([...store.edges.values()].filter((e) => e.status !== 'superseded').flatMap(named));
    for (const id of new Set([...touchedEdges].flatMap((x) => named(store.edges.get(x))))) {
      const n = store.nodes.get(id);
      if (n?.type === 'assumption' && n.branch === 'main' && !used.has(id) && id !== b.variantAssumption && supersedeItem(n, env.actor, null)) touchedNodes.add(id);
    }
  }
  b.state = 'resolved';
  b.keep = keep;
  b.resolvedBy = clone(env.actor);
  b.resolvedAt = env.at;
  return fx(store, { nodes: [...touchedNodes], edges: [...touchedEdges], branches: [b.id] });
}
