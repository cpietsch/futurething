// Branch actions, in two layers. CORE actions work in every method: expand, critique, object,
// compare, keep, connect, comment, prefer. METHOD actions come from the session's method pack
// (shared/methods/<id>.js `actions`, specs in server/methods/<id>.js): futures: scenarios, wildcard,
// tangible, backcast; decision: options, premortem, weigh, recommend; research: hypotheses,
// design-test, synthesise. Called as runAction(orchestrator, {...}).
// Person decisions (object, prefer, keep, premises) are ops under the person's name and work
// while paused; anything that needs an agent is refused while paused.

import { S2C, isCausal, shortId } from '../shared/protocol.js';
import { CORE_ACTIONS } from '../shared/methods/index.js';
import { whatIf } from '../shared/questions.js';
import { startCompare } from './compare.js';

const clip = (s, n) => (s && s.length > n ? s.slice(0, n - 1).trimEnd() + '…' : s || '');
const live = (x) => x && x.status !== 'superseded' && x.status !== 'held';
const SUPPORT = new Set(['may_lead_to', 'affects', 'requires', 'amplifies', 'dampens', 'evidence_for', 'varies', 'part_of']);
export const FULL = 'This map is full. Start a new one with New.';
const PERSON_ONLY = new Set(['object', 'keep', 'prefer', 'comment']);
const CORE_REPLIER = { assumption: 'critic', tension: 'critic', signal: 'scout', stakeholder: 'systems', consequence: 'systems' };

const claims = (store) => [...store.nodes.values()].map((n) => n.text);

/** What a Compare button asks: the model's short question, else the change itself, else which assumption it opens. */
export function compareLabel(store, { target, replacement, label }) {
  if (/[?？؟]\s*$/.test(label || '')) return clip(label, 90);
  return replacement ? whatIf(clip(replacement, 90), claims(store)) : `Change “${clip(store.node(target)?.text, 48)}”`;
}

export async function runAction(o, { kind, target, params = {}, actor, clientId }) {
  const { store } = o;
  const err = (message) => { o.emit(S2C.error, { message, clientId }); return { ok: false, error: message }; };
  const method = o.method;
  const spec = o.serverMethod.actions?.[kind];
  // The method decides which actions a session offers (a decision has no "Make tangible").
  if (!method.actions.includes(kind) || (!CORE_ACTIONS.includes(kind) && !spec)) {
    return err(`${kind} is not part of the ${method.name.toLowerCase()} method`);
  }
  const needsAgent = !PERSON_ONLY.has(kind) && kind !== 'keep';
  if (needsAgent && store.settings.paused) return err('Paused. Resume to let the agents work on this.');
  if (needsAgent && store.full) return err(FULL);
  const targets = [].concat(target ?? []).filter(Boolean);
  const t0 = targets[0];
  const needsTarget = ['expand', 'critique', 'object', 'prefer', 'comment'].includes(kind) || (spec?.target && !spec.targetOptional);
  if ((needsTarget || (spec?.target && t0)) && !(store.node(t0) || store.edge(t0))) {
    return err(`${kind} needs a target that exists`);
  }
  // Preferences and keep decisions are not rounds of agent work, and belong to none: the browser would
  // take a line in the round of a stopped question for its answer.
  const round = kind === 'prefer' || kind === 'keep' ? undefined : o.nextRound();
  const ask = (text) => o.personMessage({ text, selection: targets, actor, round, clientId });
  const label = (id) => clip(store.node(id)?.text || (store.edge(id) ? 'this link' : id), 60);

  // A new focus for the same kind of task makes the previous one obsolete.
  const start = (task, args) => {
    const prev = o.actionRuns.get(task);
    if (prev && prev.target !== t0) prev.cancel();
    const ctl = new AbortController();
    const handle = { target: t0, cancel: () => ctl.abort() };
    o.actionRuns.set(task, handle);
    return o.track(o.runAgent({ task, round, signal: ctl.signal, focusIds: targets, ...args })
      .finally(() => { if (o.actionRuns.get(task) === handle) o.actionRuns.delete(task); }));
  };
  const user = (args) => o.userFor({ focus: targets, ...args });

  switch (kind) {
    case 'expand': {
      const m = ask(`Expand: ${label(t0)}`);
      return start('systems:expand', { prompt: m.id, user: user({ target: o.describe(t0), limit: 5, task: 'Add 3-5 possible effects of the TARGET, each with its condition. Start every edge "from" the TARGET id (or from one of your new effects for a second step).' }) });
    }
    case 'critique': {
      const m = ask(`Critique: ${label(t0)}`);
      const e = store.edge(t0);
      const links = e ? [o.linkLine(e)] : store.edgesOf(t0).in.filter((x) => live(x) && isCausal(x.verb)).slice(0, 4).map((x) => o.linkLine(x));
      return start('critic:critique', { prompt: m.id, user: user({ target: o.describe(t0), links, limit: 3, extra: [`CLAIM: ${e ? e.to : t0}`], task: 'Give a counterexample, a missing stakeholder or a condition under which the TARGET fails. Record hidden premises as inferred assumptions.' }) });
    }
    case 'object': return object(o, { t0, params, actor, clientId, round, ask, start, user });
    case 'compare': return compare(o, { t0, params, actor, round, ask, err });
    case 'keep': {
      const branch = params.branch || t0;
      const r = store.apply({ opId: shortId('op'), actor, op: { type: 'resolve_branch', branch, keep: params.keep } });
      if (!r.ok) return err(r.error);
      const words = { original: 'The map keeps the original. The change is set aside, not deleted.', variant: 'The map now follows the change. What no longer follows from it is set aside, not deleted.', both: 'Both versions stay on the map.' };
      const b = store.branches.get(branch);
      o.say(words[params.keep], { actions: o.buttons([], { created: [], changed: [b?.changed, b?.variantAssumption] }) });
      return r;
    }
    case 'connect': {
      if (targets.length < 2 || !store.node(targets[0]) || !store.node(targets[1])) return err('connect needs two items');
      const m = ask(`Connect: ${label(targets[0])} and ${label(targets[1])}`);
      return start('systems:connect', { prompt: m.id, user: user({ target: o.describe(targets[0]), extra: [`OTHER: ${o.describe(targets[1])}`], limit: 1, task: 'Propose ONE relationship from TARGET to OTHER (or the reverse), with its explanation, for review.' }) });
    }
    case 'prefer': {
      const r = store.apply({ opId: shortId('op'), actor, op: { type: 'prefer', id: t0, ...(typeof params.on === 'boolean' ? { on: params.on } : {}) } });
      return r.ok ? r : err(r.error);
    }
    case 'comment': {
      const text = String(params.text || '').trim();
      if (!text) return err('comment needs text');
      const m = ask(text);
      if (!params.ask) return { ok: true, message: m };
      const agent = replier(o, t0);
      return start(`${agent}:reply`, { prompt: m.id, user: user({ target: o.describe(t0), extra: [`COMMENT: ${text}`], limit: 2, task: 'Reply to the COMMENT on the TARGET.' }) });
    }
    default:
      if (spec) return methodAction(o, spec, { t0, params, ask, start, user, label, err });
      return err(`unknown action ${kind}`);
  }
}

/** A method action from its spec (server/methods/<id>.js actions). */
function methodAction(o, spec, { t0, params, ask, start, user, label, err }) {
  const { store } = o;
  const val = (v, ...args) => (typeof v === 'function' ? v(...args) : v);
  const node = t0 && store.node(t0);
  if (spec.target && t0 && node?.type !== spec.target) return err(spec.error || `${spec.target} needed`);
  const ctx = { target: node ? t0 : null, settings: store.settings, method: o.method };
  const task = val(spec.task, params, ctx);
  const m = ask(val(spec.say, node ? label(t0) : '', params, ctx));
  const limit = val(spec.limit, params, ctx);
  const target = node ? o.describe(t0) + (spec.withDetail ? ` | ${clip(node.detail, 1200)}` : '') : undefined;
  return start(task, { prompt: m.id, user: user({ target, limit, extra: val(spec.extra, params, ctx) || [], task: val(spec.ask, params, ctx) }) });
}

/** Which agent answers a comment, by the target's type and the session's method. */
function replier(o, id) {
  const n = o.store.node(id);
  if (!n) return 'critic'; // links: the critic reads conditions
  const agent = o.serverMethod.replier?.[n.type] || CORE_REPLIER[n.type] || 'systems';
  return o.method.agents.some((a) => a.id === agent) ? agent : 'systems';
}

// "I don't think that follows."
async function object(o, { t0, params, actor, clientId, round, ask, start, user }) {
  const { store } = o;
  const kind = store.edge(t0) ? 'edge' : 'node';
  const text = String(params.text || "I don't think that follows.").trim();
  const m = ask(text);
  const premise = String(params.premise || '').trim();
  const r = store.apply({ opId: shortId('op'), actor, prompt: m.id, round, op: { type: 'object', target: { kind, id: t0 }, objection: { text, ...(premise ? { premise } : {}) } } });
  if (!r.ok) { o.emit(S2C.error, { message: r.error, clientId }); return r; }
  const edge = store.edge(t0);
  const claim = edge ? edge.to : t0;
  if (premise) {
    // The answer to "what would have to be true?" becomes an assumption on that link.
    const aId = shortId('n');
    const a = store.apply({ opId: shortId('op'), actor, prompt: m.id, round, op: { type: 'add_node', node: { id: aId, type: 'assumption', text: clip(premise, 160), author: actor } } });
    if (a.ok) {
      store.apply({ opId: shortId('op'), actor, prompt: m.id, round, op: { type: 'add_edge', edge: { id: shortId('e'), from: claim, to: aId, verb: 'rests_on', because: text, assumptions: [], evidence: [], author: actor } } });
      if (edge && !(edge.assumptions || []).includes(aId)) {
        store.apply({ opId: shortId('op'), actor, prompt: m.id, round, op: { type: 'update_edge', id: edge.id, patch: { assumptions: [...(edge.assumptions || []), aId] }, baseVersion: edge.version } });
      }
      m.contributions = [aId]; m.anchor = t0; o.upsert(m);
      o.say(`Recorded as a premise of that link: “${clip(premise, 90)}”. Change it to see what still follows.`, { round, anchor: aId, actions: [{ kind: 'compare', label: compareLabel(store, { target: aId }), params: { target: aId, replacement: '' } }] });
    }
    return { ok: true, assumption: aId };
  }
  m.anchor = t0; o.upsert(m);
  // From the Object control the person is asked for the premise; from chat the Critic names it.
  if (!params.fromChat || store.settings.paused) o.say('What would have to be true for it to follow?', { round, anchor: t0 });
  if (store.settings.paused) return r;
  const links = edge ? [o.linkLine(edge)] : store.edgesOf(t0).in.filter((x) => live(x) && isCausal(x.verb)).slice(0, 3).map((x) => o.linkLine(x));
  return start('critic:object', {
    prompt: m.id,
    user: user({ target: o.describe(t0), links, extra: [`CLAIM: ${claim}`, `OBJECTION: ${text}`], limit: 1, task: 'Name the one tacit premise behind the disputed link and a contrasting premise to compare.' }),
    onSuggest: (s, run) => {
      if (s.kind !== 'compare') return;
      run.message.actions = [{ kind: 'compare', label: compareLabel(store, s), params: { target: s.target, replacement: s.replacement } }];
      // The reply is about the disputed link even when the premise it names was already on the map.
      run.message.anchor ||= t0;
      o.upsert(run.message);
    },
  });
}

// Change one premise on a copy of the branch; regenerate only what needs review or fails.
async function compare(o, { t0, params, actor, round, ask, err }) {
  const { store } = o;
  const replacement = String(params.replacement || '').trim();
  // On a link, the person may say which of its premises changes (params.assumption); default: the first.
  const edge = store.edge(t0);
  const named = edge && (edge.assumptions || []).includes(params.assumption) ? params.assumption : null;
  const assumption = edge ? named || (edge.assumptions || [])[0] : t0;
  if (!assumption || store.node(assumption)?.type !== 'assumption') return err('Compare needs an assumption, or a link that names one');
  if (!replacement) {
    o.say(`What should be true instead of “${clip(store.node(assumption).text, 80)}”?`, { round, anchor: assumption });
    return { ok: false, error: 'needs replacement' };
  }
  const m = ask(whatIf(replacement, claims(store)));
  let started;
  try {
    started = startCompare(store, { assumptionId: named || t0, replacement, actor, prompt: m.id });
  } catch (e) { return err(e.message); }
  const { branch, groups, variantAssumptionId } = started;
  const base = { branch: branch.id, changed: branch.changed, replacement, groups };
  o.emit(S2C.compare, { ...base, regenerated: [], state: 'walking' });
  m.contributions = [variantAssumptionId]; m.anchor = branch.changed; o.upsert(m);

  const regen = order(store, [...groups.fails, ...groups.review], branch.changed).slice(0, 8);
  const regenerated = [];
  const ctl = new AbortController();
  const finish = (run) => {
    // Pausing (or muting Systems) ends the rewriting, not the comparison: the three groups stand and
    // the person can still choose, so say how far it got instead of leaving it "regenerating".
    const stopped = ctl.signal.aborted || !!run?.cancelled;
    o.emit(S2C.compare, { ...base, regenerated, pairs: run?.pairs || {}, state: 'ready', ...(stopped ? { stopped } : {}) });
    const n = (k) => groups[k].length;
    const cut = stopped ? ` Stopped after rewriting ${Math.min(regenerated.length, regen.length)} of ${regen.length}.` : '';
    o.say(`${n('holds')} still hold, ${n('review')} need review, ${n('fails')} no longer follow.${cut} Both versions stay until you choose.`, {
      round, anchor: variantAssumptionId, contributions: regenerated,
      actions: [
        { kind: 'keep', label: 'Keep both', params: { branch: branch.id, keep: 'both' } },
        { kind: 'keep', label: 'Keep the original', params: { branch: branch.id, keep: 'original' } },
        { kind: 'keep', label: 'Keep the change', params: { branch: branch.id, keep: 'variant' } },
      ],
    });
  };
  if (!regen.length) { finish(null); return { ok: true, branch: branch.id }; }
  o.emit(S2C.compare, { ...base, regenerated, state: 'regenerating' });
  const lines = regen.map(({ id, parent }) => `- ${id} [${groups.fails.includes(id) ? 'fails' : 'review'}] ${store.node(id).text} | parent ${parent}`);
  o.compareCtl = ctl;
  const p = o.runAgent({
    task: 'systems:compare', round, prompt: m.id, branch: branch.id, signal: ctl.signal, limit: regen.length + 1,
    user: o.userFor({
      focus: [branch.changed, ...regen.map((r) => r.id)], limit: regen.length,
      extra: [`ORIGINAL: ${branch.changed} ${store.node(branch.changed).text}`, `REPLACEMENT: ${variantAssumptionId} ${replacement}`, 'REGENERATE:', ...lines],
      task: 'Regenerate only the REGENERATE claims under the REPLACEMENT premise. A parent that is itself listed means: use your regenerated version of it.',
    }),
    onItem: (id, run) => {
      if (store.node(id) && store.node(id).type !== 'assumption') {
        regenerated.push(id);
        o.emit(S2C.compare, { ...base, regenerated: [...regenerated], pairs: run.pairs, state: 'regenerating' });
      }
    },
  }).then((run) => { if (!o.closed) finish(run); return run; });
  return o.track(p);
}

/** Claims to regenerate, parents first, each with the parent its new version hangs from. */
function order(store, ids, changed) {
  const set = new Set(ids);
  const parentOf = (id) => {
    const ins = store.edgesOf(id).in.filter((e) => live(e) && e.branch === 'main' && SUPPORT.has(e.verb));
    const pick = ins.find((e) => (e.assumptions || []).includes(changed)) || ins.find((e) => set.has(e.from)) || ins[0];
    return pick ? pick.from : 'idea';
  };
  const out = [];
  const seen = new Set();
  const visit = (id, depth = 0) => {
    if (seen.has(id) || depth > 50) return;
    seen.add(id);
    const p = parentOf(id);
    if (set.has(p)) visit(p, depth + 1);
    out.push({ id, parent: p });
  };
  ids.forEach((id) => visit(id));
  return out;
}
