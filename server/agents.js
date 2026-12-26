// Agent definitions and the line applier: validated NDJSON lines from a model become
// store.apply() calls. One AgentRun = one streaming call by one agent for one task, with
// its own chat line (ChatMessage role 'agent') that grows as items are accepted.

import { AGENTS, BANDS, VERBS, isCausal, shortId, nowIso } from '../shared/protocol.js';
import { methodOf, methodTypes, typeInfo, agentOf, defaultStage, stageIndex } from '../shared/methods/index.js';
import { systemPrompt as buildPrompt } from './prompts.js';
import { SERVER_METHODS } from './methods/index.js';
import { STUDIO_TASKS } from './methods/studio.js';

// Task table. key = "<agent>:<task>", also passed to the LLM as `agent` (the mock reads it).
//   prompt: prompt key (core persona + the session's method fragment, see prompts.js); tier: model
//   tier; limit: new non-assumption nodes; budgetMs: time box. Core tasks serve every method; method
//   perspectives add theirs (server/methods/<id>.js tasks); every agent can reply to a comment.
export const CORE_TASKS = {
  'orchestrator:frame':  { agent: 'orchestrator', prompt: 'frame', tier: 'smart', limit: 2, budgetMs: 15000, maxTokens: 600 },
  'scout:evidence':      { agent: 'scout', prompt: 'scout', tier: 'fast', limit: 4, budgetMs: 30000, maxTokens: 1100 },
  'systems:consequences':{ agent: 'systems', prompt: 'systems', tier: 'fast', limit: 5, budgetMs: 30000, maxTokens: 1300 },
  'systems:expand':      { agent: 'systems', prompt: 'systems', tier: 'fast', limit: 5, budgetMs: 30000, maxTokens: 1300 },
  'systems:round':       { agent: 'systems', prompt: 'systems', tier: 'fast', limit: 4, budgetMs: 30000, maxTokens: 1100 },
  'systems:compare':     { agent: 'systems', prompt: 'compare', tier: 'fast', limit: 8, budgetMs: 30000, maxTokens: 1300 },
  'systems:connect':     { agent: 'systems', prompt: 'connect', tier: 'smart', limit: 1, budgetMs: 20000, maxTokens: 500 },
  'critic:links':        { agent: 'critic', prompt: 'critic', tier: 'smart', limit: 3, budgetMs: 25000, maxTokens: 900 },
  'critic:critique':     { agent: 'critic', prompt: 'critic', tier: 'smart', limit: 3, budgetMs: 25000, maxTokens: 900 },
  'critic:object':       { agent: 'critic', prompt: 'object', tier: 'smart', limit: 1, budgetMs: 20000, maxTokens: 500 },
};
const SMART_REPLIERS = new Set(['critic', 'strategist', 'recommender', 'analyst']);
/** What a model writes when it has nothing to say: no claim, so nothing for the map. */
const FILLER = /^\W*(placeholder|tbd|todo|n\/?a|none|null|undefined|text)?\W*$/i;

export const TASKS = {
  ...CORE_TASKS,
  ...Object.assign({}, ...Object.values(SERVER_METHODS).map((m) => m.tasks || {})),
  ...STUDIO_TASKS,
  ...Object.fromEntries(Object.keys(AGENTS).filter((id) => id !== 'orchestrator').map((id) => [`${id}:reply`,
    { agent: id, prompt: 'reply', tier: SMART_REPLIERS.has(id) ? 'smart' : 'fast', limit: 2, budgetMs: 20000, maxTokens: 600 }])),
};

/** Author record for an agent; the name follows the session's method when it describes the agent. */
export const agentAuthor = (id, method) => ({ kind: 'agent', id, name: (method && agentOf(id, method)?.name) || AGENTS[id]?.name || id });

export function systemPrompt(taskKey, settings) {
  return buildPrompt(TASKS[taskKey].prompt, settings);
}

export const plural = (k, noun) => `${k} ${k === 1 ? noun : noun.endsWith('y') ? noun.slice(0, -1) + 'ies' : noun + 's'}`;
/** "3 options", "1 risk", "2 pieces of evidence" for a node type in a method. */
export function countLabel(k, type, method) {
  const t = typeInfo(type, method);
  const one = (type === 'action' && methodOf(method).id === 'futures') ? 'step' : t.label.toLowerCase();
  const many = (type === 'action' && methodOf(method).id === 'futures') ? 'steps' : t.plural.toLowerCase();
  if (methodOf(method).spec?.names[type]) return `${k} × ${t.label}`;
  if (one === many) return k === 1 ? `1 piece of ${one}` : `${k} pieces of ${one}`;
  return `${k} ${k === 1 ? one : many}`;
}
const clip = (s, n) => (s.length > n ? s.slice(0, n - 1).trimEnd() + '…' : s);
const str = (v) => (typeof v === 'string' ? v.trim() : '');
const normVerb = (v) => str(v).toLowerCase().replace(/[\s-]+/g, '_');
const ISO_DAY = () => new Date().toISOString().slice(0, 10);

/**
 * One streaming agent call. hooks:
 *   message(msg)            upsert of this run's ChatMessage (emit it)
 *   agentState(payload)     S2C.agent payload
 *   item({id, kind, run})   an item was accepted
 *   suggest(s, run)         a {"t":"suggest"} line (compare/tangible buttons), refs resolved
 *   blocked()               true while contributions must stop (paused/muted) -> drop lines
 *   revised(ids, run)       true if any id is a premise revised since the run started -> 'held'
 */
export class AgentRun {
  constructor({ store, llm, task, user, round, prompt, branch = 'main', signal, hooks = {}, log = console, limit, budgetMs }) {
    const def = TASKS[task];
    if (!def) throw new Error(`unknown task ${task}`);
    Object.assign(this, { store, llm, task, def, user, round, prompt, branch, hooks, log });
    this.agent = def.agent;
    this.method = methodOf(store.settings);
    this.types = new Set(methodTypes(this.method));
    this.author = agentAuthor(def.agent, this.method);
    this.limit = limit ?? def.limit;
    this.budgetMs = budgetMs ?? def.budgetMs;
    this.controller = new AbortController();
    this.signal = signal ? AbortSignal.any([signal, this.controller.signal]) : this.controller.signal;
    this.refs = new Map();       // local ref -> id
    this.created = new Set();    // ids this run created
    this.newAssumptions = new Set(); // assumptions created here that still need a rests_on link
    this.pairs = {};             // original id -> regenerated id (compare)
    this.counts = { accepted: 0, rejected: 0, dropped: 0, overLimit: 0, bad: 0, nodes: 0, edges: 0 };
    this.rejections = [];
    this.said = '';
    this.lastItemText = '';
    this.startedAt = Date.now();
    this.message = {
      id: shortId('m'), role: def.agent === 'orchestrator' ? 'orchestrator' : 'agent', author: this.author, text: '', contributions: [],
      round, state: 'streaming', at: nowIso(), task,
    };
  }

  cancel() { this.controller.abort(); }
  get cancelled() { return this.controller.signal.aborted; }

  async run() {
    const { hooks } = this;
    hooks.message?.(this.message);
    hooks.agentState?.({ agent: this.agent, state: 'thinking', round: this.round, count: 0 });
    const settings = this.store.settings;
    let result;
    for (let attempt = 0; attempt < 2; attempt++) {
      const timeout = AbortSignal.timeout(this.budgetMs);
      const signal = AbortSignal.any([this.signal, timeout]);
      result = await this.llm.streamLines({
        model: this.def.tier, agent: this.task, signal,
        system: systemPrompt(this.task, settings), user: this.user,
        maxTokens: this.def.maxTokens, temperature: 0.7,
        onLine: (line) => { if (!this.signal.aborted) this.handle(line); },
      });
      this.counts.bad += result.bad || 0;
      if (result.error) this.log.warn?.(`[agents] ${this.task} error: ${result.error}`);
      else if (result.unusable?.length) this.log.info?.(`[agents] ${this.task}: no usable lines from ${result.unusable.join(', ')}; used ${result.model}`);
      // One retry when the call failed outright and produced nothing. An empty reply is not retried:
      // every model in the chain has already been asked.
      if (result.error && !result.empty && this.counts.accepted === 0 && !this.signal.aborted) continue;
      break;
    }
    if (!this.signal.aborted && !this.hooks.blocked?.(this)) this.retryPending(true);
    else if (this.pending?.length) this.counts.dropped += this.pending.length;
    this.result = result;
    const cancelled = this.signal.aborted;
    const timedOut = !cancelled && result.aborted && !this.said; // the time box ended before anything came
    this.message.state = cancelled ? 'cancelled' : ((result.error || timedOut) && !this.counts.accepted ? 'error' : 'done');
    // Say what went wrong: "Nothing to add" is an opinion about the map, never a cover for a failure.
    if (!this.said) this.message.text = this.summaryText() || (cancelled ? 'Stopped.' : result.empty ? 'The model’s reply could not be used.' : result.error ? 'Could not reach the model.' : timedOut ? 'Ran out of time.' : 'Nothing to add this time.');
    hooks.message?.(this.message);
    hooks.agentState?.({ agent: this.agent, state: this.message.state === 'error' ? 'error' : cancelled ? 'idle' : 'done', round: this.round, count: this.counts.accepted, note: result.error ? 'the model did not answer' : undefined }); // the reason is in the log
    return this;
  }

  /** Generated one-liner when the agent did not say anything itself. */
  summaryText() {
    const by = {};
    for (const id of this.message.contributions) { const n = this.store.node(id); if (n) by[n.type] = (by[n.type] || 0) + 1; }
    const parts = Object.entries(by).filter(([t]) => t !== 'assumption').map(([t, k]) => countLabel(k, t, this.method));
    if (by.assumption) parts.push(`${by.assumption} assumption${by.assumption > 1 ? 's' : ''}`);
    return parts.length ? `Added ${parts.join(', ')}.` : '';
  }

  // ------------------------------------------------------------------------------------------
  // Line handling. Never throws: a bad line is counted and skipped.

  handle(line) {
    if (this.signal.aborted || this.hooks.blocked?.(this)) { this.counts.dropped++; return; }
    try {
      if (this.counts.accepted === 0 && !this.wrote) { this.wrote = true; this.hooks.agentState?.({ agent: this.agent, state: 'writing', round: this.round, count: 0 }); }
      switch (line?.t) {
        case 'node': return this.onNode(line);
        case 'edge': return this.onEdge(line);
        case 'say': return this.onSay(line);
        case 'suggest': return this.onSuggest(line);
        default: this.reject(line, 'invalid', `unknown line type ${line?.t}`);
      }
    } catch (e) {
      this.reject(line, 'invalid', e.message);
    }
  }

  reject(line, code, error) {
    this.counts.rejected++;
    if (this.rejections.length < 20) this.rejections.push({ code, error, line });
  }

  apply(op, opIdHint) {
    const res = this.store.apply({
      opId: `${this.agent}:${clip(opIdHint || '', 80) || shortId('op')}`,
      actor: this.author, branch: this.branch, prompt: this.prompt, round: this.round, op,
    });
    return res;
  }

  accepted(id, text) {
    this.counts.accepted++;
    this.created.add(id);
    this.message.contributions.push(id);
    if (!this.message.anchor) this.message.anchor = id;
    if (text && !this.said) { this.lastItemText = text; this.message.text = clip(text, 140); }
    this.hooks.message?.(this.message);
    this.hooks.agentState?.({ agent: this.agent, state: 'writing', round: this.round, count: this.counts.accepted });
    this.hooks.item?.({ id, run: this });
  }

  /** ref | existing node id | "idea" -> node id, or null. */
  resolveNode(ref) {
    const r = str(ref);
    if (!r) return null;
    if (this.refs.has(r)) return this.refs.get(r);
    // In a comparison, a parent that was regenerated is replaced by its new version.
    if (this.branch !== 'main' && this.pairs[r]) return this.pairs[r];
    const n = this.store.node(r);
    if (n && n.status !== 'superseded') return n.id;
    return null;
  }

  isLiveAssumptionText(text) {
    // Agents write at most 160 characters. Skipping longer texts also keeps this pattern, which is
    // slow on a long run of dots, away from whatever people paste.
    const bare = (s) => s.toLowerCase().replace(/[.\s]+$/, '');
    const want = bare(text.slice(0, 200));
    for (const n of this.store.nodes.values()) {
      if (n.type === 'assumption' && n.status !== 'superseded' && (n.branch === this.branch || n.branch === 'main')
        && n.text.length <= 200 && bare(n.text) === want) return n.id;
    }
    return null;
  }

  /** The axis field of a new node: { year } on a time axis, { stage } on a stages axis, or {}. */
  normAxis(type, line) {
    if (this.method.axis.kind !== 'stages') {
      const year = this.normYear(type, line.year);
      return year === undefined ? {} : { year };
    }
    if (type === 'assumption') return {};
    const stage = stageIndex(line.stage, this.method) ?? defaultStage(type, this.method);
    return stage === undefined ? {} : { stage };
  }

  normYear(type, year) {
    const { now, horizon } = this.store.settings;
    let y = typeof year === 'string' ? parseInt(year, 10) : year;
    if (type === 'assumption') return undefined;
    if (!Number.isFinite(y)) return type === 'scenario' ? horizon : type === 'signal' ? undefined : undefined;
    y = Math.round(y);
    if (type === 'signal') return Math.min(Math.max(y, now - 40), now);
    return Math.min(Math.max(y, now), horizon);
  }

  onNode(line) {
    const type = str(line.type).toLowerCase();
    const text = str(line.text);
    // Agents write the session method's types only (a decision has options, not scenarios).
    if (!this.types.has(type) || type === 'idea') return this.reject(line, 'invalid', `bad node type ${type} for the ${this.method.id} method`);
    if (!text || FILLER.test(text)) return this.reject(line, 'invalid', 'empty text');
    const ref = str(line.ref);
    if (type === 'assumption') {
      const existing = this.isLiveAssumptionText(text);
      if (existing) { if (ref) this.refs.set(ref, existing); this.retryPending(); return; } // reuse, never duplicate a premise
    } else if (this.counts.nodes >= this.limit) {
      this.counts.overLimit++;
      return;
    }
    const node = { id: shortId('n'), type, text: clip(text, 160), author: this.author, branch: this.branch };
    const detail = str(line.detail);
    if (detail) node.detail = clip(detail, 1200);
    if ((type === 'persona' || type === 'artefact') && !/fiction/i.test(node.detail || '')) node.detail = `Fiction. ${node.detail || ''}`.trim();
    Object.assign(node, this.normAxis(type, line));
    if (type === 'assumption' && (line.inferred === true || this.agent === 'critic')) node.inferred = true;
    if (type === 'signal') {
      node.source = this.makeSource(line);
      // Be explicit about the limits of the evidence: the scout cannot open the page here.
      const note = node.source.passage ? 'Passage recalled by the Scout without opening the source; check it before relying on it.' : 'Search lead: no passage yet.';
      node.detail = node.detail ? `${node.detail} ${note}` : note;
    }
    if (type === 'scenario') {
      const band = str(line.band).toLowerCase();
      node.band = BANDS.includes(band) ? band : 'plausible';
      const reason = str(line.bandReason || line.band_reason);
      if (reason) node.bandReason = clip(reason, 160);
    }
    if (this.hooks.revised?.(this.focusIds || [], this)) node.status = 'held';
    const res = this.apply({ type: 'add_node', node }, `${ref || 'n'}:${node.id}`);
    if (!res.ok) return this.reject(line, res.code, res.error);
    if (ref) this.refs.set(ref, node.id);
    if (type === 'assumption') this.newAssumptions.add(node.id);
    else this.counts.nodes++;
    const replaces = str(line.replaces);
    if (replaces && this.store.node(replaces)) this.pairs[replaces] = node.id;
    this.accepted(node.id, type === 'assumption' ? '' : node.text);
    this.retryPending();
  }

  makeSource(line) {
    const s = line.source && typeof line.source === 'object' ? line.source : {};
    const src = { publisher: str(s.publisher) || 'Unknown publisher', retrieved: ISO_DAY(), state: 'unverified' };
    const url = str(s.url);
    if (/^https?:\/\/\S+$/.test(url)) src.url = url;
    // The scout cannot browse: a passage is the model's recollection, never 'attached' or 'checked'.
    const passage = str(s.passage);
    if (passage && line.lead !== true) src.passage = clip(passage, 400);
    const location = str(s.location || line.location);
    if (location) src.location = clip(location, 200);
    else if (!src.passage) src.location = `Search: ${clip(str(line.text), 120)}`;
    const observed = str(String(s.observed ?? ''));
    if (observed) src.observed = observed;
    return src;
  }

  /** Resolve assumption refs; inline text becomes a new assumption node first. */
  resolveAssumptions(list) {
    const out = [];
    for (const raw of [].concat(list || [])) {
      const r = str(raw);
      if (!r) continue;
      const id = this.resolveNode(r);
      if (id) { if (this.store.node(id)?.type === 'assumption') out.push(id); continue; }
      if (r.includes(' ') && r.length > 8) {
        const existing = this.isLiveAssumptionText(r);
        if (existing) { out.push(existing); continue; }
        const node = { id: shortId('n'), type: 'assumption', text: clip(r, 160), author: this.author, branch: this.branch };
        if (this.agent === 'critic') node.inferred = true;
        const res = this.apply({ type: 'add_node', node });
        if (res.ok) { this.newAssumptions.add(node.id); this.accepted(node.id, ''); out.push(node.id); }
      }
    }
    return [...new Set(out)];
  }

  // Models sometimes write an edge before the node or assumption it names. Such an edge waits
  // (in order) until its local refs exist, and is judged at the end of the stream otherwise.
  unresolvedLocal(line) {
    const refs = [line.from, line.to, ...[].concat(line.assumes ?? line.assumptions ?? []), ...[].concat(line.evidence ?? [])];
    return refs.some((r) => typeof r === 'string' && /^[a-z]{1,3}\d{1,2}$/i.test(r.trim()) && !this.resolveNode(r));
  }

  retryPending(final = false) {
    if (!this.pending?.length) return;
    const waiting = this.pending;
    this.pending = [];
    for (const line of waiting) {
      if (!final && this.unresolvedLocal(line)) this.pending.push(line);
      else this.onEdge(line, true);
    }
  }

  onEdge(line, retried = false) {
    const verb = normVerb(line.verb);
    if (!VERBS.includes(verb)) return this.reject(line, 'invalid', `bad verb ${line.verb}`);
    if (!retried && this.unresolvedLocal(line)) { (this.pending ||= []).push(line); return; }
    const from = this.resolveNode(line.from);
    const to = this.resolveNode(line.to);
    if (!from || !to) return this.reject(line, 'missing_ref', `unknown ${!from ? 'from' : 'to'} ${!from ? line.from : line.to}`);
    if (from === to) return this.reject(line, 'invalid', 'self link');
    if (this.counts.edges >= this.limit * 3 + 4) { this.counts.overLimit++; return; }
    for (const e of this.store.edges.values()) {
      if (e.from === from && e.to === to && e.verb === verb && e.status !== 'superseded' && e.branch === this.branch) {
        return this.linkPremise(line, from, to); // already there; still record a premise on the named link
      }
    }
    const because = str(line.because);
    const assumptions = this.resolveAssumptions(line.assumes ?? line.assumptions);
    const evidence = [].concat(line.evidence || []).map((r) => this.resolveNode(r)).filter((id) => id && this.store.node(id)?.type === 'signal');
    if (isCausal(verb) && (!because || (!assumptions.length && !evidence.length))) {
      return this.reject(line, 'needs_because', 'causal link without because and assumptions/evidence');
    }
    const edge = { id: shortId('e'), from, to, verb, assumptions, evidence: [...new Set(evidence)], author: this.author, branch: this.branch };
    if (because) edge.because = clip(because, 300);
    const touched = [from, to, ...assumptions, ...evidence];
    const held = this.hooks.revised?.(touched, this);
    if (held) edge.status = 'held';
    const res = this.apply({ type: 'add_edge', edge }, `e:${edge.id}`);
    if (!res.ok) return this.reject(line, res.code, res.error);
    this.counts.edges++;
    this.accepted(edge.id, '');
    if (held) this.holdCreated([from, to]);
    if (isCausal(verb)) this.drawPremises(to, assumptions, edge.because);
    if (verb === 'rests_on') { this.newAssumptions.delete(to); this.linkPremise(line, from, to); }
  }

  // Assumptions created for a causal link also get a rests_on edge from the claim, so every
  // premise is visibly attached in the map (Compare reads both forms).
  drawPremises(claimId, assumptions, because) {
    for (const a of assumptions) {
      // The changed assumption of a comparison was put there before the agent began: draw its links too.
      const changed = a === this.store.branches.get(this.branch)?.variantAssumption && !this.store.edgesOf(claimId).out.some((e) => e.verb === 'rests_on' && e.to === a);
      if (!changed && !this.newAssumptions.has(a)) continue;
      this.newAssumptions.delete(a);
      const edge = { id: shortId('e'), from: claimId, to: a, verb: 'rests_on', assumptions: [], evidence: [], author: this.author, branch: this.branch };
      if (because) edge.because = because;
      const res = this.apply({ type: 'add_edge', edge }, `r:${edge.id}`);
      if (res.ok) { this.counts.edges++; this.accepted(edge.id, ''); }
    }
  }

  // The protocol has no agent "update" line: a Critic rests_on line may name the causal link
  // it explains in "link"; we add the premise to that link's assumptions so Compare can walk it.
  linkPremise(line, from, assumptionId) {
    const linkId = str(line.link);
    const link = linkId && this.store.edge(linkId);
    if (!link || this.store.node(assumptionId)?.type !== 'assumption') return;
    if ((link.assumptions || []).includes(assumptionId)) return;
    this.apply({ type: 'update_edge', id: link.id, patch: { assumptions: [...(link.assumptions || []), assumptionId] }, baseVersion: link.version });
  }

  holdCreated(ids) {
    for (const id of ids) {
      const n = this.created.has(id) && this.store.node(id);
      if (n && n.status !== 'held') this.apply({ type: 'update_node', id, patch: { status: 'held' }, baseVersion: n.version });
    }
  }

  onSay(line) {
    const text = str(line.text);
    if (!text) return;
    this.said = clip(text, 220);
    this.message.text = this.said;
    this.hooks.message?.(this.message);
  }

  onSuggest(line) {
    const target = this.resolveNode(line.target) || (this.store.edge(str(line.target)) ? str(line.target) : null);
    if (!target) return;
    this.hooks.suggest?.({ kind: str(line.kind), target, replacement: str(line.replacement), label: str(line.label) }, this);
  }
}
