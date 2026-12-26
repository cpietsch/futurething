// Client state. Applies S2C envelopes from the server and notifies subscribers once per microtask.
// Items are replaced, never mutated, so the graph view (and anyone else) can diff by reference.
import { DEFAULT_SETTINGS, familyOf } from '/shared/protocol.js';
import { methodOf } from '/shared/methods/index.js';
import { changed } from './changes.js';

const HIDDEN_STATUSES = new Set(['superseded', 'held']);

export function createStore() {
  const state = {
    session: null,
    you: null,
    settings: { ...DEFAULT_SETTINGS },
    seq: 0,
    nodes: new Map(),
    edges: new Map(),
    branches: new Map(),     // id -> { id, base, changed, replacement, label, resolved: null|'original'|'variant'|'both' }
    messages: [],            // ChatMessage[] in arrival order
    selection: [],           // node/edge ids picked on the map (become chips + inspector)
    focusMessage: null,      // message id whose threads are drawn bright
    presence: [],
    agents: {},              // agent id -> last S2C.agent payload
    rounds: new Map(),       // round number -> last S2C.round payload
    compares: new Map(),     // branch id -> last S2C.compare payload
    metrics: null,
    connection: 'connecting',
    pendingIdea: null,       // { text, at } shown instantly before the server echoes the idea node
    sentAt: null,            // performance.now() of the first Send, for the first-minute marks
  };

  const listeners = new Set();
  let pending = new Set();
  let scheduled = false;

  function notify(kind) {
    pending.add(kind);
    if (scheduled) return;
    scheduled = true;
    queueMicrotask(() => {
      scheduled = false;
      const changes = pending;
      pending = new Set();
      for (const fn of listeners) {
        try { fn(changes, state); } catch (err) { console.error('[store] listener failed', err); }
      }
    });
  }

  function subscribe(fn) { listeners.add(fn); return () => listeners.delete(fn); }

  // ---- welcome / reset ------------------------------------------------------------------------

  function applyWelcome(w) {
    state.session = w.session ?? state.session;
    state.you = w.you ?? state.you;
    state.settings = { ...DEFAULT_SETTINGS, ...(w.settings || {}) };
    const snap = w.snapshot || {};
    state.seq = snap.seq ?? 0;
    state.nodes = new Map((snap.nodes || []).map((n) => [n.id, withDefaults(n)]));
    state.edges = new Map((snap.edges || []).map((e) => [e.id, withDefaults(e)]));
    // The snapshot carries no branch records (protocol gap): use them if a server adds them,
    // otherwise derive placeholders from the branch field of items.
    state.branches = new Map((snap.branches || w.branches || []).map((b) => [b.id, normBranch(b)]));
    for (const item of [...state.nodes.values(), ...state.edges.values()]) ensureBranch(item.branch);
    // Keep optimistic local messages that the server has not echoed yet.
    const local = state.messages.filter((m) => m._local);
    state.messages = [];
    for (const m of w.messages || []) upsertMessage(m, true);
    const known = state.messages.slice(); // what the server has, not the other waiting ones
    for (const m of local) if (!known.some((x) => matchesLocal(x, m))) state.messages.push(m);
    if (state.nodes.has('idea')) state.pendingIdea = null;
    // Whoever is still at work says so again; what ended meanwhile would look busy for ever.
    state.agents = {};
    for (const [n, r] of state.rounds) if (r.state === 'started' || r.state === 'closing') state.rounds.delete(n);
    state.presence = (w.presence && w.presence.people) || w.presence || [];
    // Drop selections that point at nothing.
    state.selection = state.selection.filter((id) => state.nodes.has(id) || state.edges.has(id));
    for (const k of ['graph', 'messages', 'settings', 'selection', 'session', 'agents']) notify(k);
  }

  function withDefaults(item) {
    return { status: 'proposed', version: 1, branch: 'main', objections: [], ...item };
  }

  // Server branch records say state 'open'|'resolved' + keep; the client reads `resolved`.
  function normBranch(b, prev = {}) {
    const n = { resolved: null, ...prev, ...b };
    if (b.state === 'resolved') n.resolved = b.keep || n.resolved || 'both';
    return n;
  }

  function ensureBranch(id) {
    if (!id || id === 'main' || state.branches.has(id)) return;
    state.branches.set(id, { id, base: 'main', resolved: null, label: id });
  }

  // ---- ops ------------------------------------------------------------------------------------

  /** Apply envelopes in seq order. Returns { gap: true } when a seq is missing (caller re-hellos). */
  function applyOps(batch) {
    const sorted = [...(batch || [])].sort((a, b) => a.seq - b.seq);
    let changed = false;
    for (const env of sorted) {
      if (typeof env.seq !== 'number' || env.seq <= state.seq) continue;
      if (env.seq > state.seq + 1) { if (changed) notify('graph'); return { gap: true }; }
      try { applyOp(env); } catch (err) { console.error('[store] op failed', env, err); }
      state.seq = env.seq;
      changed = true;
    }
    if (changed) notify('graph');
    return { gap: false };
  }

  function getItem(kind, id) { return kind === 'edge' ? state.edges.get(id) : state.nodes.get(id); }
  function setItem(kind, item) { (kind === 'edge' ? state.edges : state.nodes).set(item.id, item); }
  function kindOf(id) { return state.edges.has(id) ? 'edge' : state.nodes.has(id) ? 'node' : null; }

  // The server attaches `effects` (full post-op copies of every touched record) to each envelope.
  // Not in the protocol, but exact: prefer it, and fall back to re-deriving the op locally.
  function applyEffects(env) {
    const fx = env.effects;
    for (const n of fx.nodes || []) {
      if (!n) continue;
      const prev = state.nodes.get(n.id);
      state.nodes.set(n.id, withDefaults({ ...n, _seq: prev?._seq ?? env.seq }));
      ensureBranch(n.branch);
      if (n.id === 'idea') state.pendingIdea = null;
    }
    for (const e of fx.edges || []) {
      if (!e) continue;
      const prev = state.edges.get(e.id);
      state.edges.set(e.id, withDefaults({ ...e, _seq: prev?._seq ?? env.seq }));
      ensureBranch(e.branch);
    }
    for (const b of fx.branches || []) if (b) state.branches.set(b.id, normBranch(b, state.branches.get(b.id)));
    if (fx.branches?.length) notify('branches');
    if (fx.settings) { state.settings = { ...state.settings, ...fx.settings }; notify('settings'); }
  }

  // Where the browser keeps the map, it goes on while the server answers: ws.js then sends only what changed.
  function applyChanges(env) {
    const { settings, ...lists } = env.changes, byPerson = env.actor?.kind === 'person';
    for (const [kind, list] of Object.entries(lists)) {
      for (const c of list) {
        const prev = state[kind].get(c.id), placeholder = kind === 'branches' && !prev?.state;
        if (prev && !placeholder ? c.item : !c.item) continue; // already here, or not known here
        const next = c.item ? { ...c.item, _seq: env.seq } : changed(prev, c, byPerson);
        state[kind].set(c.id, kind === 'branches' ? normBranch(next, prev) : withDefaults(next));
        if (kind !== 'branches') ensureBranch(next.branch);
        if (c.id === 'idea') state.pendingIdea = null;
      }
    }
    if (lists.branches?.length) notify('branches');
    if (settings) { state.settings = changed(state.settings, settings, byPerson); notify('settings'); }
  }

  function applyOp(env) {
    if (env.changes) return applyChanges(env);
    if (env.effects && typeof env.effects === 'object') return applyEffects(env);
    const op = env.op || {};
    const actor = env.actor;
    const at = env.at;
    switch (op.type) {
      case 'add_node': {
        const n = withDefaults({ branch: env.branch || 'main', author: actor, prompt: env.prompt, ...op.node });
        n._seq = env.seq;
        state.nodes.set(n.id, n);
        ensureBranch(n.branch);
        if (n.id === 'idea') state.pendingIdea = null;
        break;
      }
      case 'add_edge': {
        const e = withDefaults({ assumptions: [], evidence: [], branch: env.branch || 'main', author: actor, prompt: env.prompt, ...op.edge });
        e._seq = env.seq;
        state.edges.set(e.id, e);
        ensureBranch(e.branch);
        break;
      }
      case 'update_node':
      case 'update_edge': {
        const kind = op.type === 'update_edge' ? 'edge' : 'node';
        const cur = getItem(kind, op.id);
        if (!cur) break;
        const next = { ...cur, ...op.patch, version: (cur.version || 1) + 1 };
        if (actor && actor.kind === 'person') next.protected = true;
        setItem(kind, next);
        break;
      }
      case 'object': {
        const t = op.target || {};
        const kind = t.kind || kindOf(t.id);
        const cur = getItem(kind, t.id);
        if (!cur) break;
        const objection = { by: actor, at, ...op.objection };
        const status = cur.status === 'superseded' || cur.status === 'held' ? cur.status : 'contested';
        setItem(kind, { ...cur, status, objections: [...(cur.objections || []), objection] });
        break;
      }
      case 'prefer': {
        const cur = state.nodes.get(op.id);
        if (!cur) break;
        const prefs = (cur.prefs || []).filter((p) => p.by?.id !== actor?.id);
        if (op.on) prefs.push({ by: actor, at });
        state.nodes.set(cur.id, { ...cur, prefs });
        break;
      }
      case 'move_band': {
        const cur = state.nodes.get(op.id);
        if (!cur) break;
        state.nodes.set(cur.id, {
          ...cur, band: op.band, bandReason: op.reason ?? cur.bandReason,
          bandMoves: [...(cur.bandMoves || []), { by: actor, at, band: op.band, reason: op.reason }],
        });
        break;
      }
      case 'supersede': {
        const kind = op.kind || kindOf(op.id);
        const cur = getItem(kind, op.id);
        if (!cur || cur.status === 'superseded') break;
        setItem(kind, { ...cur, status: 'superseded', supersededBy: actor, replacedBy: op.by, prevStatus: cur.status });
        break;
      }
      case 'restore': {
        const kind = op.kind || kindOf(op.id);
        const cur = getItem(kind, op.id);
        if (!cur) break;
        setItem(kind, { ...cur, status: cur.prevStatus || (cur.author?.kind === 'person' ? 'accepted' : 'proposed'), supersededBy: undefined, replacedBy: undefined });
        break;
      }
      case 'set_settings':
        state.settings = { ...state.settings, ...op.patch };
        notify('settings');
        break;
      case 'branch': {
        const b = op.branch || {};
        state.branches.set(b.id, normBranch(b, state.branches.get(b.id)));
        notify('branches');
        break;
      }
      case 'resolve_branch': {
        const id = typeof op.branch === 'string' ? op.branch : op.branch?.id;
        const cur = state.branches.get(id) || { id };
        state.branches.set(id, { ...cur, resolved: op.keep });
        notify('branches');
        break;
      }
      default:
        console.warn('[store] unknown op', op.type);
    }
  }

  // ---- messages -------------------------------------------------------------------------------

  // A locally shown message waits for the server echo, which names it (clientId). An older server
  // does not: then match on author + text.
  function matchesLocal(server, local) {
    if (server.id === local.id || server.clientId === local.id) return true;
    if (server.clientId) return false; // the echo of another message, perhaps with the same words
    return server.role === 'person' && local.role === 'person' && server.text === local.text
      && (!state.you || server.author?.id === state.you.id);
  }

  function upsertMessage(m, silent = false) {
    let i = state.messages.findIndex((x) => x.id === m.id);
    if (i < 0) i = state.messages.findIndex((x) => x._local && matchesLocal(m, x));
    if (i >= 0) state.messages[i] = m; else state.messages.push(m);
    if (!silent) notify('messages');
  }

  function addLocalMessage(m) {
    state.messages.push({ ...m, _local: true });
    notify('messages');
  }

  /** Take a line of the app's own out again: what it said is over. */
  function removeMessage(id) {
    const i = state.messages.findIndex((m) => m.id === id);
    if (i < 0) return;
    state.messages.splice(i, 1);
    notify('messages');
  }

  /** Take back a message the server refused. Returns it, or null when the server already has it. */
  function dropLocalMessage(id) {
    const i = state.messages.findIndex((m) => m._local && m.id === id);
    if (i < 0) return null;
    const [m] = state.messages.splice(i, 1);
    if (state.pendingIdea && !state.messages.some((x) => x.role === 'person')) setPendingIdea(null);
    notify('messages');
    return m;
  }

  // ---- other server events --------------------------------------------------------------------

  function setAgent(a) { state.agents = { ...state.agents, [a.agent]: a }; notify('agents'); }
  function setRound(r) { state.rounds.set(r.round, { ...state.rounds.get(r.round), ...r }); notify('rounds'); }
  function setCompare(c) {
    const prev = state.compares.get(c.branch) || {};
    state.compares.set(c.branch, { ...prev, ...c, regenerated: c.regenerated || prev.regenerated || [] });
    // Which claim was written for which is only in this message: keep it with the branch, for a reopened Compare.
    const b = state.branches.get(c.branch);
    if (b && c.pairs) state.branches.set(c.branch, { ...b, pairs: c.pairs });
    notify('compare');
  }
  function setMetrics(m) { state.metrics = { ...state.metrics, ...m }; notify('metrics'); }
  function setPresence(people) { state.presence = people || []; notify('presence'); }
  function setConnection(c) { if (state.connection !== c) { state.connection = c; notify('connection'); } }
  function setSettingsLocal(patch) { state.settings = { ...state.settings, ...patch }; notify('settings'); }
  function setPendingIdea(text) { state.pendingIdea = text ? { text } : null; notify('graph'); }

  function setSelection(ids) {
    const next = [...new Set(ids)];
    if (next.join() === state.selection.join()) return;
    state.selection = next;
    notify('selection');
  }
  function toggleSelection(id) {
    setSelection(state.selection.includes(id) ? state.selection.filter((x) => x !== id) : [...state.selection, id]);
  }
  function setFocusMessage(id) { if (state.focusMessage !== id) { state.focusMessage = id; notify('focus'); } }

  // ---- derived views --------------------------------------------------------------------------

  function branchVisible(id) {
    if (!id || id === 'main') return true;
    const b = state.branches.get(id);
    // Open comparisons show; once resolved, only kept variants remain on the map.
    return !b || !b.resolved || b.resolved !== 'original';
  }

  /** What the helix draws: live main items plus open/kept branch items. */
  function liveGraph() {
    const nodes = [];
    for (const n of state.nodes.values()) if (!HIDDEN_STATUSES.has(n.status) && branchVisible(n.branch)) nodes.push(n);
    if (state.pendingIdea && !state.nodes.has('idea')) {
      const axis = methodOf(state.settings).axis.kind === 'stages' ? { stage: 0 } : { year: state.settings.now };
      nodes.unshift({ id: 'idea', type: 'idea', text: state.pendingIdea.text, status: 'accepted', version: 0, branch: 'main',
        author: state.you || { kind: 'person', id: 'me', name: 'You' }, ...axis, _pending: true });
    }
    const ids = new Set(nodes.map((n) => n.id));
    const edges = [];
    for (const e of state.edges.values()) {
      if (HIDDEN_STATUSES.has(e.status) || !branchVisible(e.branch)) continue;
      if (ids.has(e.from) && ids.has(e.to)) edges.push(e);
    }
    return { nodes, edges };
  }

  function item(id) { return state.nodes.get(id) || state.edges.get(id) || null; }

  /** The message that produced an item (by contributions, then by the item's prompt). */
  function messageFor(id) {
    const it = item(id);
    let found = null;
    for (const m of state.messages) if ((m.contributions || []).includes(id)) { found = m; break; }
    if (!found && it?.prompt) found = state.messages.find((m) => m.id === it.prompt) || null;
    if (!found && id === 'idea') found = state.messages.find((m) => m.role === 'person') || null;
    return found;
  }

  function label(id) {
    const it = item(id);
    if (!it) return id;
    if (it.from) return `${item(it.from)?.text || it.from} → ${item(it.to)?.text || it.to}`;
    return it.text;
  }

  function exportSnapshot() {
    return {
      seq: state.seq,
      settings: { ...state.settings },
      nodes: [...state.nodes.values()],
      edges: [...state.edges.values()],
      branches: [...state.branches.values()],
      messages: state.messages.filter((m) => !m._local && !m._synthetic),
    };
  }

  return {
    state, subscribe, notify,
    applyWelcome, applyOps, upsertMessage, addLocalMessage, removeMessage, dropLocalMessage,
    setAgent, setRound, setCompare, setMetrics, setPresence, setConnection, setSettingsLocal, setPendingIdea,
    setSelection, toggleSelection, setFocusMessage,
    liveGraph, item, kindOf, messageFor, label, familyOf, exportSnapshot,
  };
}
