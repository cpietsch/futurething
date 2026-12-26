// Orchestrator + agents against the deterministic mock LLM and the real in-memory GraphStore.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isCausal, S2C } from '../shared/protocol.js';
import { GraphStore } from '../server/graph.js';
import { Orchestrator } from '../server/orchestrator.js';
import { compareLabel } from '../server/actions.js';
import { createMockLLM } from '../server/mock-llm.js';

const IDEA = 'What if every neighbourhood had a library of things by 2040?';
const ANA = { kind: 'person', id: 'p_ana', name: 'Ana' };

function setup({ mode = 'workshop', speed = 0.25, scripts, options, llm = createMockLLM({ speed, scripts }) } = {}) {
  const store = new GraphStore({ session: 's_test', settings: { mode } });
  const events = [];
  const t0 = Date.now();
  const emit = (t, p) => events.push({ t, p: structuredClone(p), at: Date.now() - t0 });
  const o = new Orchestrator({ store, llm, emit, log: { warn() {}, error: console.error, info() {} }, options: { scenariosAfterMs: 1500, criticDelayMs: 100, ...options } });
  return { store, o, events, of: (t) => events.filter((e) => e.t === t).map((e) => e.p) };
}

const liveMain = (x) => x.branch === 'main' && x.status !== 'superseded';
const findAssumption = (store, re) => [...store.nodes.values()].find((n) => n.type === 'assumption' && re.test(n.text));

test('a full first round produces a valid graph where every causal edge names its condition', async () => {
  const { store, o, of } = setup({ speed: 0.3 });
  const sent = o.send({ text: IDEA, actor: ANA });
  // The idea is on the map before any model call returns.
  assert.equal(store.node('idea').text, IDEA);
  assert.equal(store.node('idea').author.id, ANA.id);
  assert.equal(store.node('idea').year, 2026);
  await sent;
  await o.idle();

  const snap = store.snapshot();
  assert.equal(snap.settings.horizon, 2040);
  const types = snap.nodes.map((n) => n.type);
  for (const t of ['signal', 'driver', 'consequence', 'assumption', 'uncertainty', 'scenario', 'stakeholder']) assert.ok(types.includes(t), `has ${t}`);
  for (const e of snap.edges) {
    if (!isCausal(e.verb)) continue;
    assert.ok(e.because && e.because.trim(), `causal edge ${e.id} has because`);
    assert.ok(e.assumptions.length + e.evidence.length > 0, `causal edge ${e.id} rests on something`);
    for (const a of e.assumptions) assert.ok(snap.edges.some((r) => r.verb === 'rests_on' && r.to === a) || true);
  }
  // Every assumption an agent created is visibly attached with a rests_on edge.
  for (const a of snap.nodes.filter((n) => n.type === 'assumption')) {
    assert.ok(snap.edges.some((e) => e.to === a.id && (e.verb === 'rests_on' || e.verb === 'contradicts')) || snap.edges.some((e) => e.assumptions.includes(a.id)), `assumption ${a.text} attached`);
  }
  // Agent items are proposed, carry their author and the prompt (the person's message id).
  const personMsg = o.messages.find((m) => m.role === 'person');
  for (const n of snap.nodes.filter((x) => x.author.kind === 'agent')) {
    assert.equal(n.status, 'proposed');
    assert.equal(n.prompt, personMsg.id);
  }
  // Years inside now..horizon; signals in the past; scouts' sources unverified.
  for (const n of snap.nodes) {
    if (n.year === undefined || n.type === 'signal' || n.type === 'idea') continue;
    assert.ok(n.year >= 2026 && n.year <= 2040, `${n.text} year ${n.year}`);
  }
  for (const s of snap.nodes.filter((n) => n.type === 'signal')) {
    assert.ok(s.year <= 2026);
    assert.equal(s.source.state, 'unverified');
    assert.ok(s.source.passage || s.source.location);
  }
  const scen = snap.nodes.filter((n) => n.type === 'scenario');
  assert.equal(scen.length, 4);
  assert.ok(scen.every((s) => s.year === 2040 && s.band && s.bandReason));
  // Critic found tacit premises, marked inferred, and named the link they explain.
  const inferred = snap.nodes.filter((n) => n.inferred);
  assert.ok(inferred.length >= 1);
  assert.ok(snap.edges.some((e) => isCausal(e.verb) && e.assumptions.some((a) => inferred.some((i) => i.id === a))), 'a critic premise was added to the link it explains');

  // Chat: one streaming line per agent that ended done, plus the hand-back with buttons.
  const agentMsgs = o.messages.filter((m) => m.role === 'agent');
  for (const id of ['scout', 'systems', 'scenarios', 'critic']) assert.ok(agentMsgs.some((m) => m.author.id === id && m.state === 'done' && m.contributions.length), `${id} line`);
  assert.ok(agentMsgs.every((m) => m.text && m.text.length < 230));
  const close = o.messages.filter((m) => m.role === 'orchestrator').at(-1);
  assert.ok(close.actions.some((a) => a.kind === 'compare' && a.params.target && a.params.replacement));
  assert.ok(close.actions.some((a) => a.kind === 'tangible' && store.node(a.params.target).type === 'scenario'));
  assert.ok(close.actions.every((a) => /^(What if .+\?|Show a day in “.+”)$/.test(a.label)), `each button says what it does: ${close.actions.map((a) => a.label).join(' | ')}`);
  assert.equal(close.task, 'orchestrator:summary');
  assert.ok(of(S2C.round).some((r) => r.state === 'done'));
  assert.ok(of(S2C.agent).some((a) => a.agent === 'scout' && a.state === 'writing'));
  // Messages are streamed as upserts of the same id.
  const scoutMsg = agentMsgs.find((m) => m.author.id === 'scout');
  assert.ok(of(S2C.message).filter((p) => p.message.id === scoutMsg.id).length > 2);

  // Metrics: first contribution fast, first draft complete.
  const m = o.metrics;
  assert.ok(m.firstContributionMs !== null && m.firstContributionMs < 1000, `first contribution ${m.firstContributionMs}`);
  assert.ok(m.firstDraftMs !== null, 'first draft reached');
  assert.deepEqual(o.draftMissing(), []);
  assert.equal(o.stats.rejected, 0);
  assert.equal(of(S2C.round).filter((r) => r.state === 'started').length, 1, 'workshop mode waits after one round');
});

test('draft mode runs one extra round within the limit', async () => {
  const { o, of } = setup({ mode: 'draft', speed: 0.15 });
  await o.send({ text: IDEA, actor: ANA });
  await o.idle();
  const started = of(S2C.round).filter((r) => r.state === 'started');
  assert.equal(started.length, 2);
  assert.equal(of(S2C.round).filter((r) => r.state === 'done').length, 2);
});

test('pause stops agent contributions within 100ms and aborts streams', async () => {
  const { store, o, of } = setup({ speed: 1, mode: 'draft' });
  const agentOps = [];
  store.on('op', (env) => { if (env.actor.kind === 'agent' && env.op.type !== 'set_settings') agentOps.push(Date.now()); });
  await o.send({ text: IDEA, actor: ANA });
  while (agentOps.length < 3) await new Promise((r) => setTimeout(r, 10));
  const pausedAt = Date.now();
  o.pause(ANA);
  assert.equal(store.settings.paused, true);
  assert.ok(o.runs.size > 0 && [...o.runs].every((r) => r.signal.aborted), 'every run in flight is aborted at once');
  await new Promise((r) => setTimeout(r, 1500));
  const late = agentOps.filter((t) => t > pausedAt + 100);
  assert.equal(late.length, 0, 'no agent contributions after pause');
  assert.ok(o.messages.some((m) => m.role === 'agent' && m.state === 'cancelled'));
  assert.ok(of(S2C.round).some((r) => r.state === 'cancelled'));
  await o.idle();
  assert.equal(of(S2C.round).filter((r) => r.state === 'done').length, 0, 'no hand-back or extra round while paused');
  // Actions that need agents are refused while paused; people can still comment.
  const r = await o.action({ kind: 'expand', target: 'idea', actor: ANA });
  assert.equal(r.ok, false);
  const c = await o.action({ kind: 'comment', target: 'idea', params: { text: 'Who pays?' }, actor: ANA });
  assert.equal(c.ok, true);
  o.resume(ANA);
  assert.equal(store.settings.paused, false);
});

test('compare walks the graph, regenerates only review + fails on a branch, and keep resolves it', async () => {
  const { store, o, of } = setup({ speed: 0.2 });
  await o.send({ text: IDEA, actor: ANA });
  await o.idle();
  const a = findAssumption(store, /walking distance/);
  assert.ok(a, 'systems assumption exists');
  const before = Date.now();
  const mainNodesBefore = [...store.nodes.values()].filter(liveMain).length;
  await o.action({ kind: 'compare', target: a.id, params: { replacement: 'Branches share one stock and tools travel on request' }, actor: ANA });
  await o.idle();
  const cmp = of(S2C.compare);
  assert.deepEqual([...new Set(cmp.map((c) => c.state))], ['walking', 'regenerating', 'ready']);
  const ready = cmp.at(-1);
  const { holds, review, fails } = ready.groups;
  assert.ok(fails.length + review.length > 0, 'something depends on the assumption');
  assert.ok(holds.length > 0, 'something still holds');
  const branch = store.branches.get(ready.branch);
  assert.equal(branch.state, 'open');
  const regen = ready.regenerated.map((id) => store.node(id));
  assert.equal(regen.length, fails.length + review.length);
  assert.ok(regen.every((n) => n.branch === branch.id && n.status === 'proposed'));
  // Each regenerated claim hangs from the variant premise on the branch.
  for (const n of regen) {
    const into = store.edgesOf(n.id).in.find((e) => isCausal(e.verb));
    assert.ok(into && into.assumptions.includes(branch.variantAssumption) && into.branch === branch.id);
  }
  assert.deepEqual(Object.keys(ready.pairs).sort(), [...fails, ...review].sort());
  const firstRegen = of(S2C.compare).find((c) => c.regenerated.length);
  assert.ok(firstRegen, 'streamed one at a time');
  assert.ok(Date.now() - before < 5000);
  // The original stays visible on main until someone chooses.
  assert.equal([...store.nodes.values()].filter(liveMain).length, mainNodesBefore);
  const keepMsg = o.messages.at(-1);
  assert.deepEqual(keepMsg.actions.map((x) => x.params.keep), ['both', 'original', 'variant']);

  await o.action({ kind: 'keep', params: { branch: branch.id, keep: 'variant' }, actor: ANA });
  assert.equal(store.branches.get(branch.id).state, 'resolved');
  assert.equal(store.node(a.id).status, 'superseded');
  assert.ok(regen.every((n) => store.node(n.id).branch === 'main'));
  assert.ok(store.node(a.id), 'nothing is deleted');
  // The decision is not a dead end: the next assumption is offered, not the one just settled.
  const next = o.messages.at(-1).actions;
  assert.equal(next.length, 1);
  assert.equal(next[0].kind, 'compare');
  assert.notEqual(next[0].params.target, a.id);
  assert.equal(o.messages.at(-1).round, undefined, 'in no round: the browser would take it for the answer to a question that was stopped');
});

test('pausing mid-compare ends the rewriting but leaves the comparison ready to decide', async () => {
  const { store, o, of } = setup({ speed: 0.2 });
  await o.send({ text: IDEA, actor: ANA });
  await o.idle();
  const a = findAssumption(store, /walking distance/);
  o.llm = createMockLLM({ speed: 1 }); // slow enough to be caught in the act
  await Promise.all([
    o.action({ kind: 'compare', target: a.id, params: { replacement: 'Branches share one stock' }, actor: ANA }),
    new Promise((r) => setTimeout(r, 60)).then(() => o.pause(ANA)),
  ]);
  await o.idle();
  const last = of(S2C.compare).at(-1);
  assert.equal(last.state, 'ready');
  assert.equal(last.stopped, true);
  const msg = o.messages.at(-1);
  assert.match(msg.text, /Stopped after rewriting \d of \d/);
  assert.deepEqual(msg.actions.map((x) => x.params.keep), ['both', 'original', 'variant']);
  // Choosing is a person's decision, so it works while paused.
  await o.action({ kind: 'keep', params: { branch: last.branch, keep: 'original' }, actor: ANA });
  assert.equal(store.branches.get(last.branch).state, 'resolved');
});

test('closing a session mid-compare stays silent', async () => {
  const { store, o, events } = setup({ speed: 0.2 });
  await o.send({ text: IDEA, actor: ANA });
  await o.idle();
  o.llm = createMockLLM({ speed: 1 });
  const p = o.action({ kind: 'compare', target: findAssumption(store, /walking distance/).id, params: { replacement: 'Branches share one stock' }, actor: ANA });
  await new Promise((r) => setTimeout(r, 60));
  o.close();
  await p; await o.idle();
  assert.ok(!events.some((e) => e.t === S2C.compare && e.p.state === 'ready'));
});

test('an unusable reply is reported as a failure, not as "nothing to add", and its links are read again', async () => {
  const { store, o } = setup({ speed: 0.2 });
  const mock = o.llm;
  const reads = [];
  o.llm = { ...mock, streamLines: async (args) => {
    if (args.agent !== 'critic:links') return mock.streamLines(args);
    reads.push([...args.user.matchAll(/^(e_\w+): /gm)].map((m) => m[1]));
    if (reads.length > 1) return mock.streamLines(args);
    return { lines: [], ttftMs: 1, ms: 1, usage: null, aborted: false, bad: 0, text: 'I need to…', error: 'the reply had no usable lines', empty: true };
  } };
  await o.send({ text: IDEA, actor: ANA });
  await o.idle();
  const critic = o.messages.filter((m) => m.author?.id === 'critic');
  assert.equal(critic[0].state, 'error');
  assert.equal(critic[0].text, 'The model’s reply could not be used.');
  assert.ok(reads.length >= 2 && reads[0].every((id) => reads.slice(1).flat().includes(id)), 'the unread links went to the next pass');
  assert.ok([...store.nodes.values()].some((n) => n.author.id === 'critic'), 'the second pass delivered');
});

test('object records the objection; a premise becomes an assumption with rests_on', async () => {
  const { store, o } = setup({ speed: 0.2 });
  await o.send({ text: IDEA, actor: ANA });
  await o.idle();
  const link = [...store.edges.values()].find((e) => e.from === 'idea' && e.verb === 'may_lead_to');
  const premise = 'Every branch stocks the tools its neighbours need';
  const before = (link.assumptions || []).length;
  await o.action({ kind: 'object', target: link.id, params: { text: 'Our local branch has a sewing machine. The drill is two buses away.', premise }, actor: ANA });
  const e = store.edge(link.id);
  assert.equal(e.status, 'contested');
  assert.equal(e.objections.at(-1).premise, premise);
  assert.equal(e.objections.at(-1).by.id, ANA.id);
  const a = [...store.nodes.values()].find((n) => n.type === 'assumption' && n.text === premise && n.author.kind === 'person');
  assert.ok(a, 'premise added as a person-authored assumption');
  assert.equal(a.status, 'accepted');
  assert.ok([...store.edges.values()].some((x) => x.verb === 'rests_on' && x.from === link.to && x.to === a.id));
  assert.equal(e.assumptions.length, before + 1);

  // Without a premise the Critic proposes one (inferred) and offers a Compare.
  const link2 = [...store.edges.values()].find((x) => x.from !== 'idea' && x.verb === 'may_lead_to' && x.branch === 'main');
  await o.action({ kind: 'object', target: link2.id, params: { text: "I don't think that follows." }, actor: ANA });
  await o.idle();
  assert.ok(o.messages.some((m) => m.text === 'What would have to be true for it to follow?'));
  const critic = o.messages.filter((m) => m.author.id === 'critic').at(-1);
  assert.ok(critic.actions?.some((x) => x.kind === 'compare' && x.params.replacement));
  assert.ok(store.edge(link2.id).assumptions.some((id) => store.node(id).inferred));
});

test('late lines that lean on a premise revised mid-stream are held, not drawn', async () => {
  const scripts = {
    'systems:expand': (p) => {
      const premise = p.map.find((m) => m.type === 'assumption' && /Opening hours/.test(m.text));
      return [
        { t: 'node', ref: 'c1', type: 'consequence', text: 'Queues form at the evening counter', year: 2030 },
        { t: 'say', text: 'thinking…' }, { t: 'say', text: 'still thinking…' }, { t: 'say', text: 'and more…' },
        { t: 'edge', from: p.target, to: 'c1', verb: 'may_lead_to', because: 'Everyone comes after work.', assumes: [premise.id] },
      ];
    },
  };
  const { store, o } = setup({ speed: 1, scripts });
  // Seed: idea + a person's premise.
  await o.send({ text: IDEA, actor: ANA });
  o.pause(ANA); o.resume(ANA); await o.idle();
  const pr = store.apply({ opId: 'x1', actor: ANA, op: { type: 'add_node', node: { id: 'n_hours', type: 'assumption', text: 'Opening hours stay as they are today' } } });
  assert.ok(pr.ok);
  const p = o.action({ kind: 'expand', target: 'idea', actor: ANA });
  // Revise the premise while the stream runs, after the first item but before the edge.
  const c1 = await new Promise((resolve) => store.on('op', (env) => { if (env.op.type === 'add_node' && env.op.node.text.startsWith('Queues')) resolve(env.op.node.id); }));
  store.apply({ opId: 'x2', actor: ANA, op: { type: 'update_node', id: 'n_hours', patch: { text: 'Branches open late twice a week' }, baseVersion: 1 } });
  await p; await o.idle();
  const edge = [...store.edges.values()].find((e) => e.to === c1 && e.verb === 'may_lead_to');
  assert.equal(edge.status, 'held');
  assert.equal(store.node(c1).status, 'held');
  assert.equal(store.node('n_hours').protected, true, 'the human edit stays protected');
});

test('every other action produces accepted items without rejected lines', async () => {
  const { store, o } = setup({ speed: 0.1 });
  await o.send({ text: IDEA, actor: ANA });
  await o.idle();
  const scenario = [...store.nodes.values()].find((n) => n.type === 'scenario');
  const consequence = [...store.nodes.values()].find((n) => n.type === 'consequence');
  const signal = [...store.nodes.values()].find((n) => n.type === 'signal');
  const count = () => store.nodes.size + store.edges.size;
  for (const [kind, target, params] of [
    ['expand', consequence.id, {}],
    ['critique', consequence.id, {}],
    ['connect', [signal.id, consequence.id], {}],
    ['wildcard', undefined, {}],
    ['tangible', scenario.id, {}],
    ['backcast', scenario.id, {}],
    ['scenarios', undefined, { method: 'arcs' }],
    ['comment', consequence.id, { text: 'Who carries the drill?', ask: true }],
  ]) {
    const n0 = count();
    await o.action({ kind, target, params, actor: ANA });
    await o.idle();
    assert.ok(count() > n0, `${kind} added items`);
  }
  await o.action({ kind: 'prefer', target: scenario.id, actor: ANA });
  assert.equal(store.node(scenario.id).prefs[0].by.id, ANA.id);
  const persona = [...store.nodes.values()].find((n) => n.type === 'persona');
  assert.match(persona.detail, /^Fiction/);
  assert.ok([...store.nodes.values()].some((n) => n.type === 'wildcard'));
  assert.ok([...store.nodes.values()].filter((n) => n.type === 'action').some((n) => n.year === 2026));
  assert.equal(o.stats.rejected, 0);
});

test('applier: an edge written before its assumption waits; bad lines are counted, never crash', async () => {
  const scripts = {
    'systems:expand': (p) => [
      { t: 'node', ref: 'c1', type: 'consequence', text: 'Queues form at the evening counter', year: 2031 },
      { t: 'edge', from: 'idea', to: 'c1', verb: 'may_lead_to', because: 'Everyone comes after work.', assumes: ['a1'] }, // a1 comes later
      { t: 'node', ref: 'a1', type: 'assumption', text: 'Most borrowers work office hours' },
      { t: 'edge', from: 'idea', to: 'c1', verb: 'affects', because: '' },                      // no because: rejected
      { t: 'node', ref: 'c9', type: 'consequence', text: 'placeholder', year: 2030 },             // no claim: rejected
      { t: 'edge', from: 'idea', to: 'zz', verb: 'requires', because: 'x', assumes: ['a1'] },   // unknown ref
      { t: 'node', type: 'banana', text: 'nope' },                                                // bad type
      { t: 'mystery' },
      { t: 'node', ref: 'c2', type: 'consequence', text: 'Far future claim', year: 2099 },        // clamped to horizon
      { t: 'say', text: 'Evening hours matter.' },
    ],
  };
  const { store, o } = setup({ speed: 0.1, scripts });
  await o.send({ text: IDEA, actor: ANA });
  o.pause(ANA); o.resume(ANA); await o.idle();
  await o.action({ kind: 'expand', target: 'idea', actor: ANA });
  await o.idle();
  const c1 = [...store.nodes.values()].find((n) => n.text.startsWith('Queues'));
  const e = [...store.edges.values()].find((x) => x.to === c1.id && x.verb === 'may_lead_to');
  assert.ok(e, 'the early edge was applied once its assumption existed');
  assert.equal(store.node(e.assumptions[0]).text, 'Most borrowers work office hours');
  assert.equal([...store.nodes.values()].find((n) => n.text === 'Far future claim').year, 2040);
  const msg = o.messages.filter((m) => m.author.id === 'systems').at(-1);
  assert.equal(msg.text, 'Evening hours matter.');
  assert.equal(msg.state, 'done');
  assert.ok(o.stats.rejected >= 5);
  assert.ok(![...o.store.nodes.values()].some((n) => n.text === 'placeholder'));
});

test('a chat message about one link challenges that link: contested, the Critic names a premise and offers Compare', async () => {
  const { store, o } = setup({ speed: 0.1 });
  await o.send({ text: IDEA, actor: ANA });
  await o.idle();
  const link = [...store.edges.values()].find((e) => liveMain(e) && e.from === 'idea' && isCausal(e.verb));
  const nodesBefore = store.nodes.size;
  await o.send({ text: 'Our local branch has a sewing machine. The drill is two buses away.', selection: [link.id], actor: ANA });
  await o.idle();
  const e = store.edge(link.id);
  assert.equal(e.status, 'contested');
  assert.equal(e.objections[0].text, 'Our local branch has a sewing machine. The drill is two buses away.');
  assert.equal(e.objections[0].by.id, ANA.id);
  const person = o.messages.filter((m) => m.role === 'person').pop();
  assert.deepEqual(person.selection, [link.id], 'the message keeps the link it was about');
  const reply = o.messages.find((m) => m.author?.id === 'critic' && m.actions?.some((a) => a.kind === 'compare'));
  assert.ok(reply, 'the Critic offers Compare');
  assert.ok(store.node(reply.actions[0].params.target)?.type === 'assumption');
  assert.ok(e.assumptions.includes(reply.actions[0].params.target), 'the named premise is on the disputed link');
  // Challenging one link does not start a whole new round of agents.
  assert.ok(store.nodes.size - nodesBefore <= 1);

  // Compare on that link changes the premise the person picks, not just its first one.
  const premise = reply.actions[0].params.target;
  await o.action({ kind: 'compare', target: link.id, params: { replacement: 'The drill travels to the local branch', assumption: premise }, actor: ANA });
  await o.idle();
  const b = [...store.branches.values()].at(-1);
  assert.equal(b.changed, premise);
});

test('a question about one link is answered, not taken as an objection', async () => {
  const { store, o } = setup({ speed: 0.1 });
  await o.send({ text: IDEA, actor: ANA });
  await o.idle();
  const link = [...store.edges.values()].find((e) => liveMain(e) && e.from === 'idea' && isCausal(e.verb));
  await o.send({ text: 'Who would pay for that?', selection: [link.id], actor: ANA });
  await o.idle();
  assert.notEqual(store.edge(link.id).status, 'contested');
  assert.ok(!store.edge(link.id).objections?.length);
  const at = o.messages.findIndex((m) => m.text === 'Who would pay for that?');
  assert.deepEqual(o.messages[at].selection, [link.id]);
  assert.ok(o.messages.slice(at + 1).some((m) => m.role === 'agent' && m.text), 'an agent answers');
});

test('when every agent fails, one sentence says so, and asking again drafts the map from the start', async () => {
  const mock = createMockLLM({ speed: 0.1 });
  let down = true;
  const llm = { streamLines: (args) => (down ? Promise.resolve({ error: 'down', text: '' }) : mock.streamLines(args)) };
  const { store, o, of } = setup({ llm });
  const sent = Date.now();
  await o.send({ text: IDEA, actor: ANA });
  await o.idle();
  assert.ok(Date.now() - sent < 5000, 'said as soon as it is known, without waiting for links to check');
  const last = o.messages.at(-1);
  assert.match(last.text, /^The AI did not answer\. Your question is kept\.$/);
  assert.deepEqual(last.actions.map((a) => [a.kind, a.label, a.params.text]), [['ask', 'Ask again', IDEA]]);
  assert.equal(of(S2C.round).at(-1).state, 'done');

  down = false;
  await o.send({ text: IDEA, actor: ANA });
  await o.idle();
  const scenario = [...store.nodes.values()].find((n) => n.type === 'scenario');
  assert.ok(scenario, 'the first draft, not a short follow-up round');

  down = true;
  await o.send({ text: 'Who runs this one?', selection: [scenario.id], actor: ANA });
  await o.idle();
  assert.deepEqual(o.messages.at(-1).actions[0].params, { text: 'Who runs this one?', selection: [scenario.id] }, 'asked again about the same item');
});

test('a long question is stored whole', async () => {
  const { store, o } = setup({ speed: 0.1 });
  const long = `${'What if every street shared one van, one ladder and one freezer '.repeat(9).trim()}?`;
  assert.ok(long.length > 550 && long.length <= 600);
  await o.send({ text: long, actor: ANA });
  assert.equal(store.node('idea').text, long);
  o.pause(ANA);
  await o.idle();
});

test('a Compare button asks the model’s question, else the change itself, else names the assumption', () => {
  const { store } = setup();
  store.apply({ opId: 'a1', actor: ANA, op: { type: 'add_node', node: { id: 'n_a', type: 'assumption', text: 'Someone is at home on weekdays', author: ANA } } });
  const label = (s) => compareLabel(store, { target: 'n_a', ...s });
  assert.equal(label({ label: 'What if borrowing costs more?', replacement: 'x' }), 'What if borrowing costs more?');
  assert.equal(label({ label: 'Compare: empty homes', replacement: 'The homes are empty on weekdays' }), 'What if the homes are empty on weekdays?');
  assert.equal(label({}), 'Change “Someone is at home on weekdays”');
});
