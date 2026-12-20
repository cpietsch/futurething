// Orchestrator: one per session. Turns chat messages and branch actions into agent runs,
// following the concept's "round from request to review":
//   show the person's words at once -> start scout + systems in parallel with framing ->
//   scenarios once a few consequences exist (or after ~4s) -> critic as soon as causal links
//   exist (and once more on the last batch) -> a short hand-back message with buttons.
// People steer: pause() aborts every stream at once; human edits stay protected (the store
// enforces it); late lines that lean on a revised premise are applied as 'held'.

import { AGENTS, S2C, isCausal, shortId, nowIso } from '../shared/protocol.js';
import { AgentRun, agentAuthor, plural } from './agents.js';
import { SYSTEM, userPrompt } from './prompts.js';
import { runAction } from './actions.js';

const ORCH = agentAuthor('orchestrator');
const clip = (s, n) => (s && s.length > n ? s.slice(0, n - 1).trimEnd() + '…' : s || '');
const live = (x) => x && x.status !== 'superseded' && x.status !== 'held';

export const DEFAULT_OPTIONS = {
  extraRounds: 1,              // draft mode: automatic rounds after the first (settings has no field for it)
  scenariosAfterMs: 4000,      // start Scenarios after this long even without consequences
  scenariosAfterConsequences: 3,
  criticDelayMs: 900,          // let a few links land before the Critic reads them
  draftDeadlineMs: 60000,      // report what is missing from the first draft at this mark
  summaryBudgetMs: 9000,
};

export class Orchestrator {
  constructor({ store, llm, emit, log = console, options = {} }) {
    Object.assign(this, { store, llm, emit, log });
    this.options = { ...DEFAULT_OPTIONS, ...options };
    this.messages = [];
    this.metrics = { sentAt: null, firstContributionMs: null, firstDraftMs: null };
    this.runs = new Set();        // AgentRuns in flight
    this.tasks = new Set();       // promises of rounds/actions in flight (for idle())
    this.timers = new Set();
    this.current = null;          // the round in progress { round, ctl, ... }
    this.critiqued = new Set();   // edge ids the Critic has already read
    this.actionRuns = new Map();  // task key -> latest run (a new focus cancels the old one)
    this.stats = { rejected: 0, accepted: 0, dropped: 0, bad: 0 };
  }

  // ------------------------------------------------------------------------------------------
  // Chat messages

  upsert(message) {
    const i = this.messages.findIndex((m) => m.id === message.id);
    if (i >= 0) this.messages[i] = message; else this.messages.push(message);
    this.emit(S2C.message, { message: structuredClone(message) });
    return message;
  }

  say(text, { role = 'orchestrator', actions, round, contributions = [], anchor, selection } = {}) {
    const m = { id: shortId('m'), role, author: role === 'system' ? { kind: 'agent', id: 'system', name: 'Futurescape' } : ORCH, text, contributions, at: nowIso(), state: 'done' };
    if (actions?.length) m.actions = actions;
    if (round !== undefined) m.round = round;
    if (anchor) m.anchor = anchor;
    if (selection?.length) m.selection = selection;
    return this.upsert(m);
  }

  personMessage({ text, selection = [], actor, round }) {
    return this.upsert({ id: shortId('m'), role: 'person', author: actor, text, selection, contributions: [], round, at: nowIso() });
  }

  nextRound() {
    if (this.roundNo === undefined) this.roundNo = Math.max(0, ...this.messages.map((m) => m.round || 0));
    return ++this.roundNo;
  }

  // ------------------------------------------------------------------------------------------
  // Person message: show it, seed the idea, start a round.

  async send({ text, selection = [], actor, clientId } = {}) {
    // A message about one link is a challenge to that link (concept: "Our local branch has a
    // sewing machine…"): mark it contested, let the Critic name the premise and offer Compare.
    // It does not set the whole map in motion, so the round in progress keeps going.
    if (this.store.node('idea') && selection.length === 1 && this.store.edge(selection[0])) {
      return runAction(this, { kind: 'object', target: selection[0], params: { text, fromChat: true }, actor, clientId });
    }
    const round = this.nextRound();
    const msg = this.personMessage({ text, selection, actor, round });
    const isFirst = !this.store.node('idea');
    if (isFirst) {
      this.metrics = { sentAt: Date.now(), firstContributionMs: null, firstDraftMs: null };
      this.emitMetrics();
      const r = this.store.apply({
        opId: `idea:${msg.id}`, actor, prompt: msg.id, round,
        op: { type: 'add_node', node: { id: 'idea', type: 'idea', text: clip(text, 300), year: this.store.settings.now, author: actor } },
      });
      if (r.ok) { msg.contributions = ['idea']; msg.anchor = 'idea'; this.upsert(msg); }
      else this.emit(S2C.error, { message: r.error, clientId });
      this.adoptHorizon(text);
      this.armDraftDeadline();
    }
    if (this.store.settings.paused) {
      this.say('Paused. Your message is saved; resume to let the agents respond.', { role: 'system', round });
      return msg;
    }
    // A new message is a change of focus: what the previous round was still doing is obsolete.
    this.cancelRound('superseded by a new message');
    this.track(this.runRound({ round, question: text, focus: selection, prompt: msg.id, kind: isFirst ? 'first' : 'followup' }));
    return msg;
  }

  /** "…by 2040?" sets the horizon when it is later than now (an agent may change settings). */
  adoptHorizon(text) {
    const m = text.match(/\b(?:by|in|until)\s+(2\d{3})\b/i);
    const year = m && +m[1];
    const { now, horizon } = this.store.settings;
    if (year && year > now && year !== horizon && year <= now + 200) {
      this.store.apply({ opId: shortId('op'), actor: ORCH, op: { type: 'set_settings', patch: { horizon: year } } });
    }
  }

  // ------------------------------------------------------------------------------------------
  // Agent runs

  /** Context for prompts: idea text, settings, map summary around the focus. */
  userFor({ question, task, target, extra, limit, focus = [], links }) {
    return userPrompt({
      idea: this.store.node('idea')?.text, settings: this.store.settings, question, task, target, extra, limit, links,
      map: this.store.summary({ focus, limit: 40 }),
    });
  }

  describe(id) {
    const n = this.store.node(id);
    if (n) return `${id} [${n.type}] ${n.text}${n.year ? ` (${n.year})` : ''}`;
    const e = this.store.edge(id);
    if (e) return `${id} link: "${this.store.node(e.from)?.text}" -${e.verb}-> "${this.store.node(e.to)?.text}"${e.because ? ` | because: ${e.because}` : ''}`;
    return id;
  }

  linkLine(e) {
    const t = (id) => clip(this.store.node(id)?.text || id, 80);
    return `${e.id}: ${e.from} "${t(e.from)}" -${e.verb}-> ${e.to} "${t(e.to)}" | because: ${e.because || ''} | assumes: ${(e.assumptions || []).join(',') || 'none'}`;
  }

  /**
   * Start one AgentRun. opts: task, user, round, prompt, branch, signal, focusIds, onItem, onSuggest.
   * Resolves with the finished run (never rejects).
   */
  async runAgent({ task, user, round, prompt, branch = 'main', signal, focusIds = [], onItem, onSuggest, limit }) {
    const agentId = task.split(':')[0];
    if ((this.store.settings.muted || []).includes(agentId)) {
      this.emit(S2C.agent, { agent: agentId, state: 'muted', round, count: 0 });
      return null;
    }
    if (this.store.settings.paused || signal?.aborted) return null;
    const startVersions = new Map();
    for (const n of this.store.nodes.values()) if (n.type === 'assumption') startVersions.set(n.id, `${n.version}:${n.status}`);
    const run = new AgentRun({
      store: this.store, llm: this.llm, task, user, round, prompt, branch, signal, log: this.log, limit,
      hooks: {
        message: (m) => this.upsert(m),
        agentState: (p) => this.emit(S2C.agent, p),
        blocked: () => this.store.settings.paused || (this.store.settings.muted || []).includes(agentId),
        // A premise revised (edited, contested, superseded) since this run started -> hold.
        revised: (ids) => ids.some((id) => {
          const n = this.store.node(id);
          return n && n.type === 'assumption' && startVersions.has(id) && startVersions.get(id) !== `${n.version}:${n.status}`;
        }),
        item: ({ id }) => { this.onAccepted(id); onItem?.(id, run); },
        suggest: (s) => onSuggest?.(s, run),
      },
    });
    run.focusIds = focusIds;
    this.runs.add(run);
    try {
      await run.run();
    } catch (e) {
      this.log.error?.('[orchestrator] run failed', task, e);
    } finally {
      this.runs.delete(run);
      this.stats.rejected += run.counts.rejected;
      this.stats.dropped += run.counts.dropped;
      this.stats.bad += run.counts.bad;
      if (run.counts.rejected) this.log.warn?.(`[orchestrator] ${task}: ${run.counts.rejected} line(s) rejected`, run.rejections.slice(0, 3).map((r) => `${r.code}: ${r.error} :: ${JSON.stringify(r.line).slice(0, 160)}`));
    }
    return run;
  }

  track(promise) {
    const p = promise.catch((e) => this.log.error?.('[orchestrator]', e)).finally(() => this.tasks.delete(p));
    this.tasks.add(p);
    return p;
  }

  /** Resolves when no round or action is running (tests, scripts). */
  async idle() {
    while (this.tasks.size) await Promise.allSettled([...this.tasks]);
  }

  timer(fn, ms) {
    const t = setTimeout(() => { this.timers.delete(t); fn(); }, ms);
    this.timers.add(t);
    return t;
  }

  // ------------------------------------------------------------------------------------------
  // A round

  async runRound({ round, question, focus = [], prompt, kind, extraIndex = 0 }) {
    const ctl = new AbortController();
    const R = { round, ctl, question, focus, prompt, kind, extraIndex, created: [], causal: [], consequences: 0, suggestions: [], frame: null };
    this.current = R;
    const signal = ctl.signal;
    this.emit(S2C.round, { round, state: 'started', question, focus });

    const onItem = (id) => {
      R.created.push(id);
      const e = this.store.edge(id);
      if (e && isCausal(e.verb) && e.branch === 'main') { R.causal.push(id); R.wake?.(); }
      const n = this.store.node(id);
      if (n?.type === 'consequence') { R.consequences++; R.wake?.(); }
    };
    const common = { round, prompt, signal, onItem, focusIds: focus };
    const tasks = [];

    // 1. Framing (smart) runs alongside the first proposals instead of before them.
    if (kind !== 'extra') {
      tasks.push(this.runAgent({ ...common, task: 'orchestrator:frame', user: this.userFor({ question, focus, task: 'Frame this round.' }) })
        .then((run) => { if (run?.said) R.frame = run.said; }));
    }
    // 2. Scout and Systems start immediately.
    if (kind !== 'extra') {
      tasks.push(this.runAgent({ ...common, task: 'scout:signals', user: this.userFor({ question, focus, limit: 6, task: 'Find 2-3 signals relevant to the idea and question, from different STEEP areas, each with the driver it is evidence for.' }) }));
    }
    const sysTask = kind === 'extra' ? 'systems:round' : 'systems:consequences';
    const sysAsk = kind === 'extra'
      ? `Open a second ring: trace effects of the FOCUS consequences, and where honest one feedback loop.`
      : focus.length ? 'Trace consequences of the QUESTION for the FOCUS items: first ring, then a second ring.' : 'Trace the first ring of consequences of the idea, then a second ring from them.';
    const sysFocus = kind === 'extra' ? this.frontier() : focus;
    tasks.push(this.runAgent({ ...common, focusIds: sysFocus, task: sysTask, user: this.userFor({ question, focus: sysFocus, limit: kind === 'extra' ? 4 : 5, task: sysAsk, extra: sysFocus.length ? [`FOCUS: ${sysFocus.join(', ')}`] : [] }) }));

    // 3. Scenarios: once a few consequences exist, or after a few seconds.
    const hasScenarios = [...this.store.nodes.values()].some((n) => n.type === 'scenario' && live(n) && n.branch === 'main');
    if (kind !== 'extra' && !hasScenarios) {
      tasks.push(this.waitFor(R, () => R.consequences >= this.options.scenariosAfterConsequences, this.options.scenariosAfterMs).then(() => {
        if (signal.aborted) return null;
        return this.runAgent({ ...common, task: 'scenarios:matrix', user: this.userFor({ question: R.frame || question, focus, limit: 6, task: `Build a 2x2 of two independent critical uncertainties and sketch all four scenarios at ${this.store.settings.horizon}.` }) });
      }));
    }

    // 4. Critic: as soon as the first causal links exist; again on the last batch.
    const critic = this.waitFor(R, () => R.causal.length > 0, 20000).then(async () => {
      if (signal.aborted || !R.causal.length) return;
      await this.sleep(this.options.criticDelayMs, signal);
      await this.critique(R, common);
    });
    tasks.push(critic);

    await Promise.allSettled(tasks);
    // Check the last batch before closing: links that arrived after the Critic's first read.
    if (!signal.aborted && this.uncritiqued(R).length) await this.critique(R, common);
    if (signal.aborted) return;
    await this.closeRound(R);
  }

  uncritiqued(R) {
    return R.causal.filter((id) => !this.critiqued.has(id) && live(this.store.edge(id)) && this.store.edge(id).author?.id !== 'critic');
  }

  async critique(R, common) {
    const ids = this.uncritiqued(R).slice(0, 6);
    if (!ids.length) return;
    ids.forEach((id) => this.critiqued.add(id));
    const links = ids.map((id) => this.linkLine(this.store.edge(id)));
    await this.runAgent({ ...common, task: 'critic:links', user: this.userFor({ question: R.frame || R.question, focus: ids, limit: 3, links, task: 'Find the tacit premises of these new LINKS (2-3), and at most one challenge.' }) });
  }

  /** Resolve when cond() holds (checked on each round item) or after ms. */
  waitFor(R, cond, ms) {
    return new Promise((resolve) => {
      if (cond()) return resolve();
      const prev = R.wake;
      const t = this.timer(() => { done(); }, ms);
      const done = () => { clearTimeout(t); this.timers.delete(t); R.wake = prev; resolve(); };
      R.wake = () => { prev?.(); if (cond()) done(); };
      R.ctl.signal.addEventListener('abort', done, { once: true });
    });
  }

  sleep(ms, signal) {
    return new Promise((res) => {
      const t = this.timer(res, ms);
      signal?.addEventListener('abort', () => { clearTimeout(t); this.timers.delete(t); res(); }, { once: true });
    });
  }

  /** Consequences with no outgoing causal link yet: where a second ring should grow. */
  frontier() {
    const out = [];
    for (const n of this.store.nodes.values()) {
      if (n.type !== 'consequence' || !live(n) || n.branch !== 'main') continue;
      if (!this.store.edgesOf(n.id).out.some((e) => isCausal(e.verb) && live(e))) out.push(n.id);
    }
    return out.slice(-3);
  }

  cancelRound(reason) {
    const R = this.current;
    if (!R || R.ctl.signal.aborted) return;
    R.ctl.abort();
    this.emit(S2C.round, { round: R.round, state: 'cancelled', question: R.question, summary: reason });
  }

  // ------------------------------------------------------------------------------------------
  // Hand back to the group

  async closeRound(R) {
    this.emit(S2C.round, { round: R.round, state: 'closing', question: R.question });
    const ids = R.created.filter((id) => this.store.node(id));
    const parts = { say: '', tension: '', next: '' };
    const suggestions = [];
    if (ids.length && !this.store.settings.paused) {
      const res = await this.llm.streamLines({
        model: 'smart', agent: 'orchestrator:summary', maxTokens: 500, temperature: 0.4, firstTokenMs: 3500,
        signal: AbortSignal.any([R.ctl.signal, AbortSignal.timeout(this.options.summaryBudgetMs)]),
        system: SYSTEM.orchestrator_summary(this.store.settings),
        user: this.userFor({ question: R.frame || R.question, focus: ids.slice(0, 20), task: 'Summarise this round for the group.' }),
        onLine: (l) => readSummaryLine(l, parts, suggestions),
      });
      if (res.error) this.log.warn?.('[orchestrator] summary failed:', res.error);
      else if (!parts.say) this.log.warn?.('[orchestrator] summary had no say line:', clip(res.text || '', 300));
    }
    if (R.ctl.signal.aborted) return;
    const counts = {};
    for (const id of ids) { const t = this.store.node(id).type; counts[t] = (counts[t] || 0) + 1; }
    if (!parts.say) parts.say = ids.length ? `Added ${Object.entries(counts).map(([t, k]) => plural(k, t)).join(', ')}.` : 'Nothing new this round.';
    const actions = this.buttons(suggestions, R);
    const text = [parts.say, parts.tension && `Unresolved: ${parts.tension}`, parts.next].filter(Boolean).join(' ');
    const scenario = ids.find((id) => this.store.node(id)?.type === 'scenario');
    this.say(text, { round: R.round, actions, contributions: ids, anchor: scenario || ids[0] });
    this.emit(S2C.round, { round: R.round, state: 'done', question: R.question, summary: text });
    if (this.current === R) this.current = null;

    // Draft mode may continue on its own within the limit; workshop mode waits.
    const s = this.store.settings;
    const extraSoFar = R.extraIndex;
    if (s.mode === 'draft' && !s.paused && extraSoFar < this.options.extraRounds && this.frontier().length) {
      const round = this.nextRound();
      this.track(this.runRound({ round, question: parts.next || R.question, focus: [], prompt: R.prompt, kind: 'extra', extraIndex: extraSoFar + 1 })
        .then(() => {}));
    }
  }

  /** Action buttons for the hand-back message, from the summary's suggestions with fallbacks. */
  buttons(suggestions, R) {
    const actions = [];
    const node = (id) => this.store.node(id);
    const cmp = suggestions.find((s) => s.kind === 'compare' && node(s.target)?.type === 'assumption' && live(node(s.target)) && node(s.target).branch === 'main');
    if (cmp) actions.push({ kind: 'compare', label: clip(cmp.label || 'Compare', 48), params: { target: cmp.target, replacement: cmp.replacement || '' } });
    else {
      const a = this.mostLeanedOn();
      if (a) actions.push({ kind: 'compare', label: 'Compare', params: { target: a.id, replacement: '' } });
    }
    const tan = suggestions.find((s) => s.kind === 'tangible' && node(s.target)?.type === 'scenario' && live(node(s.target)));
    const sc = tan?.target || R.created.find((id) => node(id)?.type === 'scenario');
    if (sc) actions.push({ kind: 'tangible', label: clip(tan?.label || `Make tangible: ${node(sc).text}`, 48), params: { target: sc } });
    return actions;
  }

  /** The live main assumption the most links rest on (contested and inferred ones first). */
  mostLeanedOn() {
    let best = null, bestScore = 0;
    for (const n of this.store.nodes.values()) {
      if (n.type !== 'assumption' || !live(n) || n.branch !== 'main') continue;
      let score = 0;
      for (const e of this.store.edges.values()) if (live(e) && ((e.assumptions || []).includes(n.id) || (e.verb === 'rests_on' && e.to === n.id))) score++;
      if (n.status === 'contested') score += 3;
      if (n.inferred) score += 1;
      if (score > bestScore) { best = n; bestScore = score; }
    }
    return best;
  }

  // ------------------------------------------------------------------------------------------
  // Actions (see actions.js)

  async action({ kind, target, params = {}, actor, clientId } = {}) {
    return runAction(this, { kind, target: target ?? params.target, params, actor, clientId });
  }

  // ------------------------------------------------------------------------------------------
  // People steer

  pause(actor) {
    // Set paused first: from this instant the store refuses agent ops, then abort the streams.
    const r = this.store.settings.paused ? { ok: true } : this.store.apply({ opId: shortId('op'), actor, op: { type: 'set_settings', patch: { paused: true } } });
    this.abortAll('paused');
    return r;
  }

  resume(actor) {
    if (!this.store.settings.paused) return { ok: true };
    return this.store.apply({ opId: shortId('op'), actor, op: { type: 'set_settings', patch: { paused: false } } });
  }

  settings(patch = {}, actor) {
    if (patch.paused === true) { const { paused, ...rest } = patch; this.pause(actor); patch = rest; }
    if (patch.paused === false) { const { paused, ...rest } = patch; this.resume(actor); patch = rest; }
    if (!Object.keys(patch).length) return { ok: true };
    const r = this.store.apply({ opId: shortId('op'), actor, op: { type: 'set_settings', patch } });
    if (r.ok && patch.muted) for (const run of this.runs) if (patch.muted.includes(run.agent)) run.cancel();
    return r;
  }

  abortAll(reason) {
    this.cancelRound(reason);
    for (const run of this.runs) run.cancel();
    for (const t of this.timers) clearTimeout(t);
    this.timers.clear();
    for (const [, run] of this.actionRuns) run.cancel?.();
    this.compareCtl?.abort();
  }

  close() { this.abortAll('closed'); clearTimeout(this.draftTimer); }

  // ------------------------------------------------------------------------------------------
  // Metrics: first contribution and first draft, measured from the first send.

  emitMetrics(extra = {}) {
    this.emit(S2C.metrics, { ...this.metrics, ...extra });
  }

  onAccepted(id) {
    this.stats.accepted++;
    const m = this.metrics;
    if (!m.sentAt) return;
    let changed = false;
    if (m.firstContributionMs === null) { m.firstContributionMs = Date.now() - m.sentAt; changed = true; }
    if (m.firstDraftMs === null && this.draftMissing().length === 0) { m.firstDraftMs = Date.now() - m.sentAt; changed = true; clearTimeout(this.draftTimer); }
    if (changed) this.emitMetrics();
  }

  armDraftDeadline() {
    clearTimeout(this.draftTimer);
    this.draftTimer = setTimeout(() => {
      if (this.metrics.firstDraftMs === null) this.emitMetrics({ missing: this.draftMissing() });
    }, this.options.draftDeadlineMs);
    this.draftTimer.unref?.();
  }

  /** What the first draft still lacks (concept: "What the first minute should deliver"). */
  draftMissing() {
    const nodes = [...this.store.nodes.values()].filter((n) => live(n) && n.branch === 'main');
    const edges = [...this.store.edges.values()].filter((e) => live(e) && e.branch === 'main');
    const type = (id) => this.store.node(id)?.type;
    const missing = [];
    // "A draft awaiting evidence counts as incomplete": a search lead is not yet a supporting passage.
    if (!nodes.some((n) => n.type === 'signal' && n.source?.passage)) missing.push('a signal with a supporting passage');
    if (!edges.some((e) => isCausal(e.verb) && type(e.from) === 'consequence' && type(e.to) === 'consequence')) missing.push('a chain of two consequences');
    const byYear = {};
    for (const n of nodes) if (n.type === 'scenario' && n.year) byYear[n.year] = (byYear[n.year] || 0) + 1;
    if (!Object.values(byYear).some((k) => k >= 4)) missing.push('four scenario sketches at a common horizon');
    const challenged = edges.some((e) => e.verb === 'contradicts' && type(e.to) === 'assumption')
      || nodes.some((n) => n.type === 'assumption' && (n.objections?.length || (n.inferred && edges.some((e) => e.verb === 'rests_on' && e.to === n.id))));
    if (!challenged) missing.push('a challenge to an explicit assumption');
    return missing;
  }
}

/** Accept the summary in the asked shape ({"t":"say","text"}) or as keyed fields ({"say": …}). */
function readSummaryLine(l, parts, suggestions) {
  const text = (v) => (typeof v === 'string' ? v.trim() : '');
  if (['say', 'tension', 'next'].includes(l.t) && text(l.text)) parts[l.t] = text(l.text);
  if (l.t === 'suggest') suggestions.push(l);
  for (const [k, alias] of [['say', 'say'], ['changed', 'say'], ['tension', 'tension'], ['next', 'next'], ['question', 'next']]) {
    if (!l.t && text(l[k]) && !parts[alias]) parts[alias] = text(l[k]);
  }
  if (!l.t && Array.isArray(l.suggest)) suggestions.push(...l.suggest.filter((x) => x && typeof x === 'object'));
}

export { AGENTS };
