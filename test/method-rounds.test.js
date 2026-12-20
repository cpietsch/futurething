// Every method runs a first round against the mock LLM and the real GraphStore: a valid graph,
// every causal link names its conditions, the method's first draft completes, only the method's
// types appear, stages (not years) on a stages axis, and the method's actions work.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isCausal } from '../shared/protocol.js';
import { methodOf, methodTypes, draftStatus } from '../shared/methods/index.js';
import { GraphStore } from '../server/graph.js';
import { Orchestrator } from '../server/orchestrator.js';
import { createMockLLM } from '../server/mock-llm.js';

const ANA = { kind: 'person', id: 'p_ana', name: 'Ana' };

function setup(method, { speed = 0.1 } = {}) {
  const store = new GraphStore({ session: `s_${method}`, settings: { mode: 'workshop', ...(method ? { method } : {}) } });
  const warnings = [];
  const llm = createMockLLM({ speed });
  const o = new Orchestrator({ store, llm, emit() {}, log: { warn: (...a) => warnings.push(a), error: console.error, info() {} }, options: { scenariosAfterMs: 800, criticDelayMs: 50 } });
  return { store, o, warnings };
}

async function firstRound(method, seed) {
  const env = setup(method);
  await env.o.send({ text: seed, actor: ANA });
  await env.o.idle();
  return { ...env, snap: env.store.snapshot() };
}

function assertValid(snap, method) {
  const m = methodOf(method);
  const allowed = new Set(methodTypes(m));
  const ids = new Set(snap.nodes.map((n) => n.id));
  for (const n of snap.nodes) assert.ok(allowed.has(n.type), `${m.id}: ${n.type} belongs to the method`);
  for (const e of snap.edges) {
    assert.ok(ids.has(e.from) && ids.has(e.to), `${e.id} is not dangling`);
    if (!isCausal(e.verb)) continue;
    assert.ok(e.because?.trim(), `${m.id}: causal ${e.id} has because`);
    assert.ok(e.assumptions.length + e.evidence.length > 0, `${m.id}: causal ${e.id} names its conditions`);
  }
  if (m.axis.kind === 'stages') {
    for (const n of snap.nodes) {
      assert.equal(n.year, undefined, `${m.id}: ${n.type} "${n.text}" carries no year`);
      if (n.type === 'assumption') continue;
      assert.ok(Number.isInteger(n.stage) && n.stage >= 0 && n.stage < m.axis.stops.length, `${m.id}: ${n.type} "${n.text}" stage ${n.stage}`);
    }
  }
}

const ROUNDS = [
  ['futures', 'What if GP appointments happened by video by 2032?', ['signal', 'consequence', 'scenario', 'uncertainty']],
  ['decision', 'Should our school replace homework with supervised practice time?', ['option', 'criterion', 'consequence', 'risk', 'recommendation']],
  ['research', 'Why do households hesitate to install heat pumps?', ['hypothesis', 'signal', 'consequence', 'test', 'finding']],
];

for (const [method, seed, expect] of ROUNDS) {
  test(`${method}: a first round in mock mode gives a valid graph and completes the first draft`, async () => {
    const { store, o, snap, warnings } = await firstRound(method, seed);
    assert.equal(snap.settings.method, method);
    assertValid(snap, method);
    const types = new Set(snap.nodes.map((n) => n.type));
    for (const t of expect) assert.ok(types.has(t), `${method} round has a ${t}`);
    assert.deepEqual(draftStatus(store, method), { done: true, missing: [] });
    assert.equal(o.metrics.firstDraftMs !== null, true, 'the orchestrator saw the draft complete');
    assert.equal(o.stats.rejected, 0, JSON.stringify(warnings).slice(0, 600));
    assert.equal(o.stats.bad, 0);
    // Topic-aware, not the worked example: nothing about libraries or tools.
    for (const n of snap.nodes) assert.doesNotMatch(`${n.text} ${n.detail || ''}`, /librar|drill|borrow/i);
    // The summary offers the method's own hand-back.
    const last = o.messages.at(-1);
    const hb = { futures: 'tangible', decision: 'premortem', research: 'design-test' }[method];
    assert.ok(last.actions.some((a) => a.kind === hb), `${method} hand-back ${hb}`);
  });
}

test('without a method the session is a futures session with the original round', async () => {
  const { snap, store } = await firstRound(undefined, 'What if every street had a repair café by 2040?');
  assert.equal(snap.settings.method, 'futures');
  assert.equal(store.node('idea').year, 2026);
  assertValid(snap, 'futures');
  assert.equal(snap.nodes.filter((n) => n.type === 'scenario').length, 4);
});

test('decision: options per seed, named options for "A or B", one consequence or risk for every option', async () => {
  const { snap } = await firstRound('decision', 'Should we buy carbon offsets or cut business travel first?');
  const options = snap.nodes.filter((n) => n.type === 'option');
  assert.ok(options.length >= 3);
  assert.ok(options.some((n) => /carbon offsets/i.test(n.text)) && options.some((n) => /business travel/i.test(n.text)));
  for (const opt of options) assert.ok(snap.edges.some((e) => e.from === opt.id && isCausal(e.verb)), `option "${opt.text}" has a traced effect`);
  const rec = snap.nodes.find((n) => n.type === 'recommendation');
  assert.ok(snap.edges.some((e) => e.from === rec.id && e.verb === 'favours' && e.assumptions.length));
  assert.ok(snap.edges.some((e) => e.verb === 'amplifies' || e.verb === 'dampens'), 'options are weighed against criteria');
});

test('research: a yes/no question gets competing answers, and tests link to two hypotheses', async () => {
  const { snap } = await firstRound('research', 'Does remote work change how often people switch jobs?');
  const hyps = snap.nodes.filter((n) => n.type === 'hypothesis');
  assert.ok(hyps.some((h) => /does not/i.test(h.text)) && hyps.some((h) => /remote work does change/i.test(h.text)));
  for (const t of snap.nodes.filter((n) => n.type === 'test')) {
    assert.ok(snap.edges.filter((e) => e.from === t.id && e.verb === 'tests').length >= 2, `test "${t.text}" tells two hypotheses apart`);
  }
  const ev = snap.edges.filter((e) => e.verb === 'contradicts' && snap.nodes.find((n) => n.id === e.from)?.type === 'signal');
  assert.ok(ev.length >= 1, 'some evidence counts against a hypothesis');
});

test('method actions add items; actions of another method are refused', async () => {
  for (const [method, seed, actions, foreign] of [
    ['decision', 'Should our team move to a four-day week?', [['options'], ['premortem', 'option'], ['weigh'], ['recommend']], 'tangible'],
    ['research', 'Why do people abandon fitness apps after a few weeks?', [['hypotheses'], ['design-test', 'hypothesis'], ['synthesise']], 'premortem'],
    ['futures', 'What if a four-day week became the legal standard by 2035?', [['scenarios'], ['wildcard'], ['tangible', 'scenario'], ['backcast', 'scenario']], 'options'],
  ]) {
    const { store, o } = setup(method);
    await o.send({ text: seed, actor: ANA });
    await o.idle();
    const count = () => store.nodes.size + store.edges.size;
    for (const [kind, type] of actions) {
      const target = type ? [...store.nodes.values()].find((n) => n.type === type)?.id : undefined;
      if (type) assert.ok(target, `${method}: a ${type} to act on`);
      const n0 = count();
      await o.action({ kind, target, actor: ANA });
      await o.idle();
      assert.ok(count() > n0, `${method}: ${kind} added items`);
    }
    const r = await o.action({ kind: foreign, actor: ANA });
    assert.equal(r.ok, false);
    assert.match(r.error, /not part of the/);
    assertValid(store.snapshot(), method);
    assert.equal(o.stats.rejected, 0, `${method}: no rejected lines`);
  }
});

test('settings.method switches the method; the phase follows; unknown methods are refused', () => {
  const { store, o } = setup('futures');
  assert.equal(store.settings.phase, 'explore');
  assert.equal(o.settings({ method: 'decision' }, ANA).ok, true);
  assert.equal(store.settings.method, 'decision');
  assert.equal(store.settings.phase, 'frame', 'a phase the new method lacks moves to its first phase');
  assert.equal(o.settings({ phase: 'weigh' }, ANA).ok, true);
  assert.equal(o.settings({ phase: 'imagine' }, ANA).ok, false, 'phases come from the session method');
  assert.equal(o.settings({ method: 'research', phase: 'conclude' }, ANA).ok, true);
  assert.equal(store.settings.phase, 'conclude');
  const bad = o.settings({ method: 'astrology' }, ANA);
  assert.equal(bad.ok, false);
  assert.equal(store.settings.method, 'research');
  assert.equal(o.settings({ method: 'futures' }, ANA).ok, true);
  assert.equal(store.settings.phase, 'explore');
});

test('the mock is topic-aware: different seeds give different items in every method', async () => {
  for (const [method, a, b] of [
    ['futures', 'What if cars were banned from city centres by 2035?', 'What if schools replaced grades with portfolios by 2035?'],
    ['decision', 'Should our clinic offer evening appointments?', 'Should we rebuild our mobile app as a web app?'],
    ['research', 'Why do patients skip follow-up appointments after a hospital stay?', 'Why do bike-share schemes fold in some cities?'],
  ]) {
    const x = (await firstRound(method, a)).snap.nodes.map((n) => n.text);
    const y = (await firstRound(method, b)).snap.nodes.map((n) => n.text);
    const same = x.filter((t) => y.includes(t) && !/^(Should|Why|What)/.test(t));
    assert.ok(same.length < x.length * 0.6, `${method}: ${same.length} of ${x.length} items identical across seeds`);
  }
});
