// Orchestrator: one per session. Turns chat messages and branch actions into agent runs,
// following the concept's "round from request to review":
//   show the person's words at once -> start the session method's perspectives in parallel with
//   framing (server/methods/<id>.js `plan`: futures runs scout + systems at once and scenarios once a
//   few consequences exist; decision runs options, then consequences and a pre-mortem per option,
//   then a recommendation; research runs hypotheses, then evidence, implications and tests, then
//   findings) -> the Critic as soon as causal links exist (and once more on the last batch) -> a short
//   hand-back message with buttons.
// People steer: pause() aborts every stream at once; human edits stay protected (the store
// enforces it); late lines that lean on a revised premise are applied as 'held'.
// The method is read from settings.method at the start of every round and action.

import { AGENTS, S2C, isCausal, shortId, nowIso } from '../shared/protocol.js';
import { methodOf, draftStatus } from '../shared/methods/index.js';
import { AgentRun, agentAuthor, countLabel } from './agents.js';
import { systemPrompt, userPrompt } from './prompts.js';
import { serverMethod, DEFAULT_EXTRA } from './methods/index.js';
import { FULL, runAction, compareLabel } from './actions.js';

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

  /** The session's method pack (shared) and its server half. */
  get method() { return methodOf(this.store.settings); }
  get serverMethod() { return serverMethod(this.store.settings); }

  // ------------------------------------------------------------------------------------------
  // Chat messages

  upsert(message) {
    const i = this.messages.findIndex((m) => m.id === message.id);
    if (i >= 0) this.messages[i] = message; else this.messages.push(message);
    this.emit(S2C.message, { message: structuredClone(message) });
    return message;
  }

  say(text, { role = 'orchestrator', task, actions, round, contributions = [], anchor, selection } = {}) {
    const m = { id: shortId('m'), role, author: role === 'system' ? { kind: 'agent', id: 'system', name: 'FutureThing' } : ORCH, text, contributions, at: nowIso(), state: 'done' };
    if (task) m.task = task;
    if (actions?.length) m.actions = actions;
    if (round !== undefined) m.round = round;
    if (anchor) m.anchor = anchor;
    if (selection?.length) m.selection = selection;
    return this.upsert(m);
  }

  personMessage({ text, selection = [], actor, round, clientId }) {
    return this.upsert({ id: shortId('m'), ...(clientId ? { clientId } : {}), role: 'person', author: actor, text, selection, contributions: [], round, at: nowIso() });
  }

  nextRound() {
    if (this.roundNo === undefined) this.roundNo = Math.max(0, ...this.messages.map((m) => m.round || 0));
    return ++this.roundNo;
  }

  // ------------------------------------------------------------------------------------------
  // Person message: show it, seed the idea, start a round.

  async send({ text, selection = [], actor, clientId } = {}) {
    if (this.store.full) { this.emit(S2C.error, { message: FULL, clientId }); return; }
    // A message about one link is a challenge to that link (concept: "Our local branch has a
    // sewing machine…"): mark it contested, let the Critic name the premise and offer Compare.
    // It does not set the whole map in motion, so the round in progress keeps going.
    // A question about a link is not an objection to it: it gets an answer, and the link stays as it is.
    if (this.store.node('idea') && selection.length === 1 && this.store.edge(selection[0])) {
      if (/[?？]\s*$/.test(text)) return runAction(this, { kind: 'comment', target: selection[0], params: { text, ask: true }, actor, clientId });
      return runAction(this, { kind: 'object', target: selection[0], params: { text, fromChat: true }, actor, clientId });
    }
    const round = this.nextRound();
    const msg = this.personMessage({ text, selection, actor, round, clientId });
    const isFirst = !this.store.node('idea');
    // The first round of this map gave nothing, and the question is asked again: draft it from the start.
    const isRetry = !isFirst && this.store.nodes.size === 1;
    if (isFirst) {
      this.metrics = { sentAt: Date.now(), firstContributionMs: null, firstDraftMs: null };
      this.emitMetrics();
      // The seed sits at the top of the axis: at "now" on a time axis, the first stop on a stages axis.
      const axis = this.method.axis.kind === 'stages' ? { stage: 0 } : { year: this.store.settings.now };
      const r = this.store.apply({
        opId: `idea:${msg.id}`, actor, prompt: msg.id, round,
        op: { type: 'add_node', node: { id: 'idea', type: 'idea', text: clip(text, 600), ...axis, author: actor } },
      });
      if (r.ok) { msg.contributions = ['idea']; msg.anchor = 'idea'; this.upsert(msg); }
      else this.emit(S2C.error, { message: r.error, clientId });
      this.adoptHorizon(text);
      this.armDraftDeadline();
    }
    if (this.store.settings.paused) {
      this.say('Paused, so nobody answers this. Resume, then ask again.', { role: 'system', round });
      return msg;
    }
    // A new message is a change of focus: what the previous round was still doing is obsolete.
    this.cancelRound('superseded by a new message');
    this.track(this.runRound({ round, question: text, focus: selection, prompt: msg.id, kind: isFirst || isRetry ? 'first' : 'followup' }));
    return msg;
  }

  /** "…by 2040?" sets the horizon when it is later than now (an agent may change settings). */
  adoptHorizon(text) {
    if (this.method.axis.kind !== 'time') return;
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
      idea: clip(this.store.node('idea')?.text, 600), settings: this.store.settings, question, task, target, extra, limit, links,
      map: this.store.summary({ focus, limit: 40 }),
    });
  }

  describe(id) {
    const T = 600; // a person may write a longer claim; its start says what it is about
    const n = this.store.node(id);
    if (n) {
      const axis = this.method.axis;
      const where = axis.kind === 'stages' ? (Number.isInteger(n.stage) ? ` (stage ${n.stage}: ${axis.stops[n.stage]})` : '') : (n.year ? ` (${n.year})` : '');
      return `${id} [${n.type}] ${clip(n.text, T)}${where}`;
    }
    const e = this.store.edge(id);
    if (e) return `${id} link: "${clip(this.store.node(e.from)?.text, T)}" -${e.verb}-> "${clip(this.store.node(e.to)?.text, T)}"${e.because ? ` | because: ${clip(e.because, T)}` : ''}`;
    return id;
  }

  linkLine(e) {
    const t = (id) => clip(this.store.node(id)?.text || id, 80);
    return `${e.id}: ${e.from} "${t(e.from)}" -${e.verb}-> ${e.to} "${t(e.to)}" | because: ${clip(e.because, 300)} | assumes: ${(e.assumptions || []).slice(0, 12).join(',') || 'none'}`;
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
    const R = { round, ctl, question, focus, prompt, kind, extraIndex, created: [], causal: [], consequences: 0, counts: {}, done: new Set(), planned: new Set(), runs: [], suggestions: [], frame: null };
    this.current = R;
    const signal = ctl.signal;
    this.emit(S2C.round, { round, state: 'started', question, focus });

    const onItem = (id) => {
      R.created.push(id);
      const e = this.store.edge(id);
      if (e && isCausal(e.verb) && e.branch === 'main') { R.causal.push(id); R.wake?.(); }
      const n = this.store.node(id);
      if (n) {
        R.counts[n.type] = (R.counts[n.type] || 0) + 1;
        if (n.type === 'consequence') R.consequences++;
        R.wake?.();
      }
    };
    const common = { round, prompt, signal, onItem, focusIds: focus };
    const sm = this.serverMethod;

    // The method's plan for this kind of round. A draft's extra round opens a second ring.
    let steps;
    if (kind === 'extra') steps = [sm.extra || DEFAULT_EXTRA];
    else if (kind === 'first') steps = sm.plan.filter((st) => st.first !== false);
    else steps = sm.plan.filter((st) => st.followup || (st.once && !this.hasLive(st.once)));
    steps = steps.filter((st) => !(st.once && kind !== 'extra' && this.hasLive(st.once)));
    for (const st of steps) R.planned.add(st.task);
    const tasks = steps.map((st) => this.runStep(st, R, common));

    // The Critic: as soon as the first causal links exist; again on the last batch. Once every step is
    // done no link can come any more: a round without one closes at once.
    const settled = () => [...R.planned].every((t) => R.done.has(t));
    const critic = this.waitFor(R, () => R.causal.length > 0 || settled(), 20000).then(async () => {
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

  /** A live main node of this type exists. */
  hasLive(type) {
    for (const n of this.store.nodes.values()) if (n.type === type && live(n) && n.branch === 'main') return true;
    return false;
  }

  /** A plan value that may name an orchestrator option ('scenariosAfterMs') instead of a number. */
  opt(v) { return typeof v === 'string' ? this.options[v] : v; }

  /** Has a plan step's wait condition been met: its item counts this round, or its tasks finished. */
  waitMet(wait, R) {
    if (wait.types && Object.entries(wait.types).every(([t, k]) => (R.counts[t] || 0) >= this.opt(k))) return true;
    if (wait.tasks && wait.tasks.every((t) => R.done.has(t) || !R.planned.has(t))) return true;
    return false;
  }

  /** Ids a step works on: the round's focus, the frontier, or the live nodes of some types. */
  stepFocus(st, R) {
    if (st.focus === 'frontier') return this.frontier();
    if (st.focus && st.focus.types) {
      const want = new Set(st.focus.types);
      const ids = [...this.store.nodes.values()].filter((n) => want.has(n.type) && live(n) && n.branch === 'main').map((n) => n.id);
      return [...new Set([...R.focus, ...ids])].slice(0, 10);
    }
    return R.focus;
  }

  /** Run one plan step: wait for its condition, then start its agent with the step's task text. */
  async runStep(st, R, common) {
    const signal = R.ctl.signal;
    if (st.wait) {
      await this.waitFor(R, () => this.waitMet(st.wait, R), this.opt(st.wait.ms) ?? 6000);
      if (signal.aborted) { R.done.add(st.task); return null; }
    }
    const focusIds = this.stepFocus(st, R);
    const ctx = { settings: this.store.settings, method: this.method, focus: focusIds, round: R };
    const ask = typeof st.ask === 'function' ? st.ask(ctx) : st.ask;
    const shown = focusIds.filter((id) => this.store.node(id) || this.store.edge(id)).slice(0, 20);
    const extra = [...(st.extra || []), ...(st.showFocus && shown.length ? [`FOCUS: ${shown.join(', ')}`] : [])];
    const question = st.useFrame ? (R.frame || R.question) : R.question;
    const run = await this.runAgent({ ...common, focusIds, task: st.task, limit: st.limit, user: this.userFor({ question, focus: focusIds, limit: st.limit, task: ask, extra }) });
    if (run) R.runs.push(run);
    if (st.task === 'orchestrator:frame' && run?.said) R.frame = run.said;
    R.done.add(st.task);
    R.wake?.();
    return run;
  }

  uncritiqued(R) {
    return R.causal.filter((id) => !this.critiqued.has(id) && live(this.store.edge(id)) && this.store.edge(id).author?.id !== 'critic');
  }

  async critique(R, common) {
    const ids = this.uncritiqued(R).slice(0, 6);
    if (!ids.length) return;
    ids.forEach((id) => this.critiqued.add(id));
    const links = ids.map((id) => this.linkLine(this.store.edge(id)));
    const run = await this.runAgent({ ...common, task: 'critic:links', user: this.userFor({ question: R.frame || R.question, focus: ids, limit: 3, links, task: 'Find the tacit premises of these new LINKS (2-3), and at most one challenge.' }) });
    // A failed read is no read: leave these links for the round's last pass.
    if (run?.message.state === 'error') ids.forEach((id) => this.critiqued.delete(id));
  }

  /**
   * Resolve when cond() holds (checked on each round item and when a step finishes) or after ms.
   * Waiters are kept in a set: several plan steps can wait at once and each leaves on its own.
   */
  waitFor(R, cond, ms) {
    return new Promise((resolve) => {
      if (cond()) return resolve();
      R.waiters ??= new Set();
      const check = () => { if (cond()) done(); };
      const t = this.timer(() => { done(); }, ms);
      const done = () => { clearTimeout(t); this.timers.delete(t); R.waiters.delete(check); resolve(); };
      R.waiters.add(check);
      R.wake ??= () => { for (const w of [...R.waiters]) w(); };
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
    if (!R.created.length && R.runs.length && R.runs.every((run) => run.message.state === 'error')) return this.closeUnanswered(R);
    const parts = { say: '', tension: '', next: '' };
    const suggestions = [];
    if (ids.length && !this.store.settings.paused) {
      const res = await this.llm.streamLines({
        model: 'smart', agent: 'orchestrator:summary', maxTokens: 500, temperature: 0.4, firstTokenMs: 3500,
        signal: AbortSignal.any([R.ctl.signal, AbortSignal.timeout(this.options.summaryBudgetMs)]),
        system: systemPrompt('summary', this.store.settings),
        user: this.userFor({ question: R.frame || R.question, focus: ids.slice(0, 20), task: 'Summarise this round for the group.' }),
        onLine: (l) => readSummaryLine(l, parts, suggestions),
        rescue: (text) => salvageSummary(text, parts),
      });
      if (res.error) this.log.warn?.('[orchestrator] summary failed:', res.error);
      else if (!parts.say && !salvageSummary(res.text, parts)) this.log.warn?.('[orchestrator] summary had no say line:', clip(res.text || '', 300));
    }
    if (R.ctl.signal.aborted) return;
    for (const k of Object.keys(parts)) parts[k] = clip(parts[k], 300);
    const counts = {};
    for (const id of ids) { const t = this.store.node(id).type; counts[t] = (counts[t] || 0) + 1; }
    if (!parts.say) parts.say = ids.length ? `Added ${Object.entries(counts).map(([t, k]) => countLabel(k, t, this.method)).join(', ')}.` : 'Nothing new this round.';
    const actions = this.buttons(suggestions, R);
    const text = [parts.say, parts.tension, parts.next].filter(Boolean).join(' ');
    const hbType = this.serverMethod.handback?.type;
    const highlight = hbType && ids.find((id) => this.store.node(id)?.type === hbType);
    this.say(text, { round: R.round, task: 'orchestrator:summary', actions, contributions: ids, anchor: highlight || ids[0] });
    this.emit(S2C.round, { round: R.round, state: 'done', question: R.question, summary: text });
    if (this.current === R) this.current = null;

    // Draft mode may continue on its own within the limit; workshop mode waits.
    const s = this.store.settings;
    const extraSoFar = R.extraIndex;
    if (s.mode === 'draft' && !s.paused && extraSoFar < this.options.extraRounds && this.serverMethod.extra !== null && this.frontier().length) {
      const round = this.nextRound();
      this.track(this.runRound({ round, question: parts.next || R.question, focus: [], prompt: R.prompt, kind: 'extra', extraIndex: extraSoFar + 1 })
        .then(() => {}));
    }
  }

  /** Every agent of the round failed: one sentence instead of a summary, and a way to ask once more. */
  closeUnanswered(R) {
    const text = R.kind === 'extra' ? 'The AI did not answer this time. The map stays as it was.' : 'The AI did not answer. Your question is kept.';
    // "ask" is no server action: the browser sends the question once more.
    const actions = R.kind === 'extra' ? [] : [{ kind: 'ask', label: 'Ask again', params: { text: R.question, selection: R.focus } }];
    this.say(text, { round: R.round, actions });
    this.emit(S2C.round, { round: R.round, state: 'done', question: R.question, summary: text });
    if (this.current === R) this.current = null;
  }

  /** Action buttons for the hand-back message, from the summary's suggestions with fallbacks. */
  buttons(suggestions, R) {
    const actions = [];
    const node = (id) => this.store.node(id);
    const cmp = suggestions.find((s) => s.kind === 'compare' && node(s.target)?.type === 'assumption' && live(node(s.target)) && node(s.target).branch === 'main');
    if (cmp) actions.push({ kind: 'compare', label: compareLabel(this.store, cmp), params: { target: cmp.target, replacement: cmp.replacement || '' } });
    else {
      const a = this.mostLeanedOn(R.changed);
      if (a) actions.push({ kind: 'compare', label: compareLabel(this.store, { target: a.id }), params: { target: a.id, replacement: '' } });
    }
    // The method's next step on one of its own items (futures: a day in a scenario;
    // decision: a pre-mortem on an option; research: a test for a hypothesis).
    const hb = this.serverMethod.handback;
    if (hb) {
      const pick = suggestions.find((s) => s.kind === hb.kind && node(s.target)?.type === hb.type && live(node(s.target)));
      const id = pick?.target || R.created.find((x) => node(x)?.type === hb.type && live(node(x)));
      if (id) actions.push({ kind: hb.kind, label: clip(pick?.label || hb.label(clip(node(id).text, 60)), 90), params: { target: id } });
    }
    return actions;
  }

  /** The live main assumption the most links rest on (contested and inferred ones first), but not `except`. */
  mostLeanedOn(except) {
    let best = null, bestScore = 0;
    const leaning = new Map(); // assumption -> links that name it
    for (const e of this.store.edges.values()) {
      if (!live(e)) continue;
      for (const id of new Set([...(e.assumptions || []), ...(e.verb === 'rests_on' ? [e.to] : [])])) leaning.set(id, (leaning.get(id) || 0) + 1);
    }
    for (const n of this.store.nodes.values()) {
      if (n.type !== 'assumption' || !live(n) || n.branch !== 'main' || [except].flat().includes(n.id)) continue;
      let score = leaning.get(n.id) || 0;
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

  close() { this.closed = true; this.abortAll('closed'); clearTimeout(this.draftTimer); }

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

  /** What the first draft still lacks, by the session method's draft definition (shared/methods). */
  draftMissing() {
    return draftStatus(this.store, this.method).missing;
  }
}

/** Accept the summary in the asked shape ({"t":"say","text"}) or as keyed fields ({"say": …}). */
/**
 * Rescue say/tension/next from a summary the model merged into one malformed object
 * ({"t":"say","text":"…","t":"tension":"…"}). Returns true when a say was found.
 */
export function salvageSummary(raw, parts) {
  if (typeof raw !== 'string' || !raw) return false;
  const re = /"(say|tension|next)"\s*[,:]\s*(?:"text"\s*:\s*)?"((?:[^"\\]|\\.)*)"/g;
  for (const [, k, v] of raw.matchAll(re)) {
    let text = v;
    try { text = JSON.parse(`"${v}"`); } catch { /* keep the raw text */ }
    if (text.trim() && !parts[k]) parts[k] = text.trim();
  }
  return !!parts.say;
}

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
