// GraphStore: the session's graph, changed only through validated ops appended to a log.
// Every applied op becomes an OpEnvelope with a strictly increasing seq; the log replays exactly
// because check() normalises each op (ids, defaults, timestamps) before it is stored.

import { EventEmitter } from 'node:events';
import { OPS, DEFAULT_SETTINGS, shortId, nowIso } from '../shared/protocol.js';
import { HANDLERS, cleanOp } from './graph-ops.js';
import { LIMITS, cleanSnapshot } from './validate.js';
import { methodOf } from '../shared/methods/index.js';

const isStr = (s) => typeof s === 'string' && s.length > 0;
const clip = (s, n) => (s.length > n ? s.slice(0, n - 1).trimEnd() + '…' : s);
const oneLine = (s) => s.replace(/\s+/g, ' ');
// Per line of a prompt's map: a long text or a hub with a hundred links must not crowd out the rest.
const LINE_TEXT = 300;
const LINE_LINKS = 12;

export class GraphStore extends EventEmitter {
  /** @param {{ session?: string, settings?: Partial<import('../shared/protocol.js').Settings> }} opts */
  constructor({ session = null, settings = {} } = {}) {
    super();
    this.session = session;
    this.settings = { ...structuredClone(DEFAULT_SETTINGS), ...structuredClone(settings || {}) };
    this.initialSettings = structuredClone(this.settings);
    this.seq = 0;
    this.nodes = new Map();
    this.edges = new Map();
    this.branches = new Map();
    this.log = [];
    this.size = 0; // of all ops so far, in characters
    this.opIds = new Set();
  }

  /**
   * Validate and apply one op.
   * @returns {{ ok: true, envelope: object } | { ok: false, code: string, error: string }}
   */
  apply({ opId, actor, branch = 'main', prompt, round, op } = {}) {
    if (opId !== undefined && (!isStr(opId) || opId.length > 200)) return { ok: false, code: 'invalid', error: 'opId must be a string of at most 200 characters' };
    if (opId && this.opIds.has(opId)) return { ok: false, code: 'duplicate', error: `op ${opId} was already applied` };
    if (!actor || !['agent', 'person'].includes(actor.kind) || !isStr(actor.id)) {
      return { ok: false, code: 'invalid', error: 'actor must be { kind: agent|person, id, name }' };
    }
    if (!op || typeof op !== 'object' || !OPS.includes(op.type)) {
      return { ok: false, code: 'invalid', error: `unknown op type "${op && op.type}"` };
    }
    if (actor.kind === 'agent' && op.type !== 'set_settings') {
      if (this.settings.paused) return { ok: false, code: 'forbidden', error: 'paused: agents cannot contribute' };
      if ((this.settings.muted || []).includes(actor.id)) return { ok: false, code: 'forbidden', error: `${actor.id} is muted` };
    }
    const env = {
      seq: this.seq + 1,
      opId: opId || shortId('op'),
      actor: { kind: actor.kind, id: actor.id, name: actor.name ?? actor.id },
      branch: isStr(branch) ? branch : 'main',
      at: nowIso(),
      op: structuredClone(cleanOp(op)), // never keep a caller's object: they may reuse it
    };
    if (prompt !== undefined) env.prompt = prompt;
    if (round !== undefined) env.round = round;

    const handler = HANDLERS[op.type];
    let err;
    try {
      err = handler.check(this, env);
    } catch (e) {
      err = { code: 'invalid', error: `malformed op: ${e.message}` };
    }
    if (err) return { ok: false, code: err.code, error: err.error };
    // Settings get a little more room, so that a full map can still be paused.
    if (this.size > LIMITS.session * (op.type === 'set_settings' ? 1.25 : 1)) return { ok: false, code: 'full', error: 'this map has reached its size limit' };
    return { ok: true, envelope: this.#commit(env) };
  }

  /** No room for another item: a run could only talk, not add anything. */
  get full() { return this.nodes.size >= LIMITS.nodes || this.size > LIMITS.session; }

  /** The log keeps the op alone. `effects` (a copy of every touched item) goes to the listeners and is
   *  gone: kept for each op, a few long items would fill the memory. */
  #commit(op) {
    const env = { ...op, effects: HANDLERS[op.op.type].run(this, op) };
    this.seq = op.seq;
    this.size += JSON.stringify(op.op).length + LIMITS.perOp;
    this.opIds.add(op.opId);
    this.log.push(op);
    this.emit('op', env);
    return env;
  }

  /** Full graph state (copies), for welcome messages and exports. */
  snapshot() {
    return structuredClone({
      seq: this.seq,
      nodes: [...this.nodes.values()],
      edges: [...this.edges.values()],
      branches: [...this.branches.values()],
      settings: this.settings,
    });
  }

  /** Envelopes after `seq`, for a client that missed some. */
  since(seq = 0) {
    return this.log.filter((e) => e.seq > seq);
  }

  node(id) { return this.nodes.get(id); }
  edge(id) { return this.edges.get(id); }

  edgesOf(id) {
    const out = { in: [], out: [] };
    for (const e of this.edges.values()) {
      if (e.to === id) out.in.push(e);
      if (e.from === id) out.out.push(e);
    }
    return out;
  }

  /**
   * Compact text listing of the live main graph for prompts. One line per node:
   *   id [type] text (year) | links: verb->id, verb->id (assumes a1)
   * On a stages axis (decision, research) the year is replaced by "(stage 1: Options)".
   * Focus ids and their neighbours come first, then the idea, then the rest in creation order.
   */
  summary({ focus = [], limit = 40 } = {}) {
    const liveNode = (n) => n && n.branch === 'main' && n.status !== 'superseded' && n.status !== 'held';
    const liveEdge = (e) => e.branch === 'main' && e.status !== 'superseded' && e.status !== 'held'
      && liveNode(this.nodes.get(e.from)) && liveNode(this.nodes.get(e.to));
    const edges = [...this.edges.values()].filter(liveEdge);
    const order = [];
    const seen = new Set();
    const push = (id) => { if (!seen.has(id) && liveNode(this.nodes.get(id))) { seen.add(id); order.push(id); } };
    for (const id of focus) {
      const e = this.edges.get(id);
      if (e) { push(e.from); push(e.to); e.assumptions.forEach(push); } else push(id);
    }
    for (const id of [...order]) {
      for (const e of edges) { if (e.from === id) push(e.to); if (e.to === id) push(e.from); }
    }
    push('idea');
    for (const n of this.nodes.values()) push(n.id);

    const axis = methodOf(this.settings).axis;
    const lines = order.slice(0, limit).map((id) => {
      const n = this.nodes.get(id);
      let line = `${id} [${n.type}] ${clip(oneLine(n.text), LINE_TEXT)}`;
      if (axis.kind === 'stages') { if (Number.isInteger(n.stage)) line += ` (stage ${n.stage}: ${axis.stops[n.stage] ?? '?'})`; }
      else if (n.year !== undefined) line += ` (${n.year})`;
      const marks = [];
      if (n.status === 'contested') marks.push('contested');
      if (n.inferred) marks.push('inferred');
      if (n.band) marks.push(n.band);
      if (n.source) marks.push(`source ${n.source.state}`);
      if (marks.length) line += ` {${marks.join(', ')}}`;
      const links = edges.filter((e) => e.from === id).slice(0, LINE_LINKS).map((e) => {
        let l = `${e.verb}->${e.to}`;
        if (e.assumptions.length) l += ` (assumes ${e.assumptions.slice(0, LINE_LINKS).join(',')})`;
        if (e.status === 'contested') l += ' (contested)';
        return l;
      });
      if (links.length) line += ` | links: ${links.join(', ')}`;
      return line;
    });
    if (order.length > limit) lines.push(`… ${order.length - limit} more items not listed`);
    return lines.join('\n');
  }

  /**
   * Rebuild a store from a snapshot that a browser sent (stateless serverless endpoints). The sender
   * may be anyone, so every record passes through cleanSnapshot() first.
   */
  static fromSnapshot({ session = null, ...raw } = {}) {
    const { settings, seq, nodes, edges, branches } = cleanSnapshot(raw);
    const store = new GraphStore({ session, settings });
    store.seq = seq;
    for (const n of nodes) store.nodes.set(n.id, n);
    for (const e of edges) store.edges.set(e.id, e);
    for (const b of branches) store.branches.set(b.id, b);
    return store;
  }

  /** Rebuild a store from logged envelopes, optionally only up to (and including) seq `upTo`. */
  static replay({ session = null, settings = {}, envelopes = [], upTo } = {}) {
    const store = new GraphStore({ session, settings });
    const sorted = [...envelopes].sort((a, b) => a.seq - b.seq);
    for (const e of sorted) {
      if (upTo !== undefined && upTo !== null && e.seq > upTo) break;
      const env = structuredClone(e);
      delete env.effects;
      store.#commit(env);
    }
    return store;
  }
}
