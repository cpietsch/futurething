// The method-pack registry (shared/methods): core + packs (futures, decision, research), their
// shape, the axis helpers, the declarative first draft, and protocol back-compat.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  METHODS, DEFAULT_METHOD, CORE_TYPES, CORE_PERSPECTIVES, CORE_ACTIONS, DRAFT_RULE_KEYS,
  methodOf, typeInfo, methodTypes, axisPos, axisTicks, draftStatus, defaultStage, stageIndex, preferable, phaseIds,
} from '../shared/methods/index.js';
import {
  NODE_TYPES, FAMILIES, STRAND_OF_FAMILY, familyOf, VERBS, ACTIONS, AGENTS, PHASES, DEFAULT_SETTINGS, METHOD_IDS, isCausal,
} from '../shared/protocol.js';
import { SERVER_METHODS } from '../server/methods/index.js';
import { TASKS } from '../server/agents.js';

const IDS = ['futures', 'decision', 'research'];

test('registry: three packs, futures the default, every pack has the full contract', () => {
  assert.deepEqual(Object.keys(METHODS), IDS);
  assert.equal(DEFAULT_METHOD, 'futures');
  assert.deepEqual(METHOD_IDS, IDS);
  for (const m of Object.values(METHODS)) {
    for (const k of ['id', 'name', 'tagline', 'description', 'axis', 'strands', 'types', 'phases', 'agents', 'actions', 'draft', 'examples', 'defaults']) {
      assert.ok(m[k] !== undefined, `${m.id} has ${k}`);
    }
    assert.ok(['time', 'stages'].includes(m.axis.kind), `${m.id} axis kind`);
    if (m.axis.kind === 'stages') assert.ok(m.axis.stops.length >= 3 && m.axis.stops.every((s) => typeof s === 'string'));
    assert.ok(m.strands.ground && m.strands.future, `${m.id} names both strands`);
    // Core types, perspectives and actions are in every method.
    for (const t of CORE_TYPES) assert.ok(m.types[t], `${m.id} has core type ${t}`);
    for (const a of CORE_PERSPECTIVES) assert.ok(m.agents.some((x) => x.id === a), `${m.id} has ${a}`);
    for (const a of CORE_ACTIONS) assert.ok(m.actions.includes(a), `${m.id} has action ${a}`);
    // Types: a known family, labels, and on a stages axis a stage within range.
    for (const [type, info] of Object.entries(m.types)) {
      assert.ok(NODE_TYPES.includes(type), `${type} is a protocol type`);
      assert.equal(info.family, familyOf(type), `${m.id}.${type} family matches the protocol`);
      assert.ok(info.label && info.plural, `${m.id}.${type} labels`);
      if (m.axis.kind === 'stages' && info.stage !== undefined) assert.ok(info.stage >= 0 && info.stage < m.axis.stops.length);
    }
    assert.ok(Object.values(m.types).some((t) => t.prefer), `${m.id} has something people can prefer`);
    // Phases, agents and actions are known to the protocol and the server.
    assert.ok(m.phases.length >= 3 && m.phases.every((p) => p.id && p.name && p.hint));
    for (const a of m.agents) assert.ok(AGENTS[a.id], `${a.id} in AGENTS`);
    for (const a of m.actions) assert.ok(ACTIONS.includes(a), `${a} in ACTIONS`);
    const server = SERVER_METHODS[m.id];
    assert.ok(server, `${m.id} has a server half`);
    for (const a of m.actions.filter((x) => !CORE_ACTIONS.includes(x))) assert.ok(server.actions[a], `${m.id} action ${a} has a server spec`);
    for (const step of server.plan) assert.ok(TASKS[step.task], `${m.id} plan task ${step.task} exists`);
    // Six seed examples from different fields, and a draft made of known rule keys.
    assert.equal(m.examples.length, 6);
    assert.equal(new Set(m.examples.map((e) => e.field)).size, 6, `${m.id} examples span six fields`);
    assert.ok(m.draft.requires.length >= 3);
    for (const r of m.draft.requires) {
      assert.ok(r.what && r.test);
      for (const k of Object.keys(r.test)) assert.ok(DRAFT_RULE_KEYS.includes(k), `${m.id} draft key ${k}`);
    }
  }
});

test('no pack, example or prompt assumes the library-of-things example', async () => {
  const { readFile, readdir } = await import('node:fs/promises');
  for (const dir of ['shared/methods', 'server/methods']) {
    for (const f of await readdir(new URL(`../${dir}/`, import.meta.url))) {
      if (f === 'futures-mock.js') continue; // holds the one library fixture
      const src = await readFile(new URL(`../${dir}/${f}`, import.meta.url), 'utf8');
      assert.doesNotMatch(src, /library of things|tool library|\bdrills?\b|lending library|borrowed/i, `${dir}/${f}`);
    }
  }
  for (const f of ['server/prompts.js', 'server/agents.js', 'server/orchestrator.js', 'server/actions.js']) {
    const src = await readFile(new URL(`../${f}`, import.meta.url), 'utf8');
    assert.doesNotMatch(src, /library of things|tool library|\bdrills?\b|branch stocks/i, f);
  }
});

test('methodOf: settings, id or nothing; unknown falls back to futures', () => {
  assert.equal(methodOf().id, 'futures');
  assert.equal(methodOf({ method: 'decision' }).id, 'decision');
  assert.equal(methodOf('research').id, 'research');
  assert.equal(methodOf(METHODS.decision).id, 'decision');
  assert.equal(methodOf('nope').id, 'futures');
  assert.equal(methodOf({}).id, 'futures');
  assert.deepEqual(phaseIds('futures'), ['explore', 'imagine', 'strategise']);
  assert.deepEqual(phaseIds('futures'), PHASES, 'futures keeps the original phases');
});

test('typeInfo: method labels first, protocol family always', () => {
  assert.deepEqual(typeInfo('signal', 'decision'), { family: 'context', label: 'Evidence', plural: 'Evidence' });
  assert.equal(typeInfo('idea', 'research').label, 'Question');
  assert.equal(typeInfo('idea', 'decision').label, 'Decision');
  assert.equal(typeInfo('option', 'decision').family, 'futures');
  assert.equal(typeInfo('finding', 'research').family, 'judgement');
  // A type outside the method still has a family and a readable label.
  const t = typeInfo('scenario', 'decision');
  assert.equal(t.family, 'futures');
  assert.ok(t.label && t.plural);
  assert.ok(methodTypes('decision').includes('option') && !methodTypes('decision').includes('scenario'));
  assert.ok(methodTypes('futures').includes('scenario') && !methodTypes('futures').includes('option'));
});

test('axisPos and axisTicks: years on a time axis, stops on a stages axis', () => {
  const s = { now: 2026, horizon: 2046 };
  assert.equal(axisPos({ type: 'idea' }, s, 'futures'), 0);
  assert.equal(axisPos({ type: 'consequence', year: 2036 }, s, 'futures'), 0.5);
  assert.equal(axisPos({ type: 'signal', year: 2020 }, s, 'futures'), 0);
  assert.equal(axisPos({ type: 'scenario', year: 2060 }, s, 'futures'), 1);
  assert.equal(axisPos({ type: 'assumption' }, s, 'futures'), null);
  const ticks = axisTicks(s, 'futures');
  assert.equal(ticks[0].pos, 0);
  assert.equal(ticks.at(-1).pos, 1);
  assert.ok(ticks.some((t) => t.label === 'Now') && ticks.some((t) => t.label === '2046'));

  assert.equal(axisPos({ type: 'idea' }, s, 'decision'), 0);
  assert.equal(axisPos({ type: 'option', stage: 1 }, s, 'decision'), 1 / 3);
  assert.equal(axisPos({ type: 'recommendation', stage: 3 }, s, 'decision'), 1);
  assert.equal(axisPos({ type: 'option', year: 2030 }, s, 'decision'), null, 'years mean nothing on a stages axis');
  assert.deepEqual(axisTicks(s, 'decision').map((t) => t.label), ['Frame', 'Options', 'Consequences', 'Choice']);
  assert.deepEqual(axisTicks(s, 'research').map((t) => t.pos), [0, 0.25, 0.5, 0.75, 1]);

  assert.equal(defaultStage('option', 'decision'), 1);
  assert.equal(defaultStage('assumption', 'decision'), undefined);
  assert.equal(stageIndex('Consequences', 'decision'), 2);
  assert.equal(stageIndex('3', 'decision'), 3);
  assert.equal(stageIndex(9, 'decision'), 3, 'clamped');
  assert.deepEqual(preferable('decision'), ['option']);
  assert.ok(preferable().includes('scenario') && preferable().includes('hypothesis'));
});

// A tiny graph builder for draft checks.
function graph(nodes, edges = []) {
  return {
    nodes: nodes.map(([id, type, extra = {}]) => ({ id, type, text: id, status: 'proposed', branch: 'main', ...extra })),
    edges: edges.map(([from, verb, to, extra = {}], i) => ({ id: `e${i}`, from, to, verb, status: 'proposed', branch: 'main', assumptions: [], evidence: [], ...extra })),
  };
}

test('draftStatus: futures keeps the original four requirements', () => {
  assert.deepEqual(draftStatus(graph([['idea', 'idea']]), 'futures').missing, [
    'a signal with a supporting passage', 'a chain of two consequences', 'four scenario sketches at a common horizon', 'a challenge to an explicit assumption',
  ]);
  const g = graph([
    ['idea', 'idea'], ['s1', 'signal', { source: { passage: 'quoted' } }], ['a1', 'assumption', { inferred: true }],
    ['c1', 'consequence'], ['c2', 'consequence'],
    ...[1, 2, 3, 4].map((k) => [`sc${k}`, 'scenario', { year: 2040 }]),
  ], [
    ['c1', 'may_lead_to', 'c2', { because: 'x', assumptions: ['a1'] }],
    ['c1', 'rests_on', 'a1'],
  ]);
  assert.deepEqual(draftStatus(g, 'futures'), { done: true, missing: [] });
  // Superseded or comparison-branch items do not count.
  g.nodes.find((n) => n.id === 'sc4').status = 'superseded';
  assert.deepEqual(draftStatus(g, 'futures').missing, ['four scenario sketches at a common horizon']);
});

test('draftStatus: decision needs options, criteria, a consequence per option, a pre-mortem and a conditioned recommendation', () => {
  const nodes = [
    ['idea', 'idea'], ['o1', 'option'], ['o2', 'option'], ['o3', 'option'], ['k1', 'criterion'], ['k2', 'criterion'],
    ['c1', 'consequence'], ['c2', 'consequence'], ['r1', 'risk'], ['r2', 'risk'], ['a1', 'assumption'], ['rec', 'recommendation'],
  ];
  const edges = [
    ['o1', 'may_lead_to', 'c1', { because: 'x', assumptions: ['a1'] }], ['o2', 'may_lead_to', 'c2', { because: 'x', assumptions: ['a1'] }],
    ['o3', 'may_lead_to', 'r1', { because: 'x', assumptions: ['a1'] }], ['o1', 'may_lead_to', 'r2', { because: 'x', assumptions: ['a1'] }],
    ['x', 'contradicts', 'a1'],
  ];
  let st = draftStatus(graph(nodes, edges), 'decision');
  assert.deepEqual(st.missing, ['a recommendation that names its conditions', 'a challenge to an explicit assumption']);
  st = draftStatus(graph([...nodes, ['x', 'tension']], [...edges, ['rec', 'favours', 'o1', { because: 'y', assumptions: ['a1'] }]]), 'decision');
  assert.deepEqual(st, { done: true, missing: [] });
  // An option with nothing traced from it keeps the draft open.
  st = draftStatus(graph([...nodes, ['x', 'tension'], ['o4', 'option']], [...edges, ['rec', 'rests_on', 'a1']]), 'decision');
  assert.deepEqual(st.missing, ['a consequence for every option']);
});

test('draftStatus: research needs hypotheses, evidence, an implication, a test and a conditioned finding', () => {
  const st = draftStatus(graph([['idea', 'idea'], ['h1', 'hypothesis']]), 'research');
  assert.equal(st.done, false);
  assert.equal(st.missing[0], 'two competing hypotheses');
  const g = graph([
    ['idea', 'idea'], ['h1', 'hypothesis'], ['h2', 'hypothesis'], ['s1', 'signal'], ['c1', 'consequence'], ['x1', 'test'],
    ['a1', 'assumption', { inferred: true }], ['f1', 'finding'],
  ], [
    ['s1', 'contradicts', 'h2', { because: 'z' }], ['h1', 'may_lead_to', 'c1', { because: 'x', assumptions: ['a1'] }],
    ['x1', 'tests', 'h1', { because: 't' }], ['f1', 'rests_on', 'a1'],
  ]);
  assert.deepEqual(draftStatus(g, 'research'), { done: true, missing: [] });
});

test('protocol stays backward compatible and knows every method type', () => {
  assert.equal(DEFAULT_SETTINGS.method, 'futures');
  for (const t of ['idea', 'assumption', 'signal', 'driver', 'stakeholder', 'consequence', 'uncertainty', 'scenario', 'wildcard', 'persona', 'artefact', 'tension', 'action']) {
    assert.ok(NODE_TYPES.includes(t), `still has ${t}`);
  }
  for (const m of Object.values(METHODS)) for (const t of Object.keys(m.types)) assert.ok(NODE_TYPES.includes(t), `${m.id}.${t}`);
  assert.equal(familyOf('option'), 'futures');
  assert.equal(familyOf('criterion'), 'premises');
  assert.equal(familyOf('recommendation'), 'judgement');
  assert.equal(familyOf('hypothesis'), 'futures');
  assert.equal(familyOf('signal'), 'context');
  assert.equal(familyOf('consequence'), 'futures', 'original families unchanged');
  for (const types of Object.values(FAMILIES)) for (const t of types) assert.ok(NODE_TYPES.includes(t));
  for (const f of Object.keys(FAMILIES)) assert.ok(['ground', 'future'].includes(STRAND_OF_FAMILY[f]), `${f} has a strand`);
  assert.ok(VERBS.includes('favours') && VERBS.includes('tests'));
  assert.ok(!isCausal('favours') && !isCausal('tests'));
  for (const k of ['expand', 'critique', 'object', 'compare', 'keep', 'connect', 'comment', 'prefer', 'wildcard', 'tangible', 'backcast', 'scenarios']) {
    assert.ok(ACTIONS.includes(k), `still has action ${k}`);
  }
});

// --- the store knows stages and method types --------------------------------------------------

test('store: stage is an integer on the axis; option and hypothesis can be preferred in their method', async () => {
  const { GraphStore } = await import('../server/graph.js');
  const ana = { kind: 'person', id: 'p_ana', name: 'Ana' };
  const agent = { kind: 'agent', id: 'options', name: 'Options' };
  let k = 0;
  const apply = (s, actor, op) => s.apply({ opId: `op${++k}`, actor, op });
  const s = new GraphStore({ session: 's_dec', settings: { method: 'decision' } });
  assert.equal(apply(s, ana, { type: 'add_node', node: { id: 'idea', type: 'idea', text: 'Should we?', stage: 0 } }).ok, true);
  let r = apply(s, agent, { type: 'add_node', node: { id: 'o1', type: 'option', text: 'Pilot first', stage: '1' } });
  assert.equal(r.ok, true, r.error);
  assert.equal(s.node('o1').stage, 1, 'numeric strings become integers');
  for (const bad of [-1, 1.5, 'Options', 99]) {
    assert.equal(apply(s, agent, { type: 'add_node', node: { type: 'option', text: `bad ${bad}`, stage: bad } }).code, 'invalid', `stage ${bad}`);
  }
  assert.equal(apply(s, ana, { type: 'update_node', id: 'o1', patch: { stage: 2 } }).ok, true);
  assert.equal(s.node('o1').stage, 2);
  assert.equal(apply(s, ana, { type: 'update_node', id: 'o1', patch: { stage: null } }).ok, true);
  assert.equal(s.node('o1').stage, undefined);
  assert.equal(apply(s, ana, { type: 'prefer', id: 'o1' }).ok, true);
  assert.equal(s.node('o1').prefs[0].by.id, 'p_ana');
  apply(s, agent, { type: 'add_node', node: { id: 'k1', type: 'criterion', text: 'Cost', stage: 0 } });
  r = apply(s, ana, { type: 'prefer', id: 'k1' });
  assert.equal(r.ok, false);
  assert.match(r.error, /only options can be preferred/i);
  // New verbs carry the same validation as the rest: favours and tests are not causal.
  apply(s, agent, { type: 'add_node', node: { id: 'rec', type: 'recommendation', text: 'Pilot', stage: 3 } });
  assert.equal(apply(s, agent, { type: 'add_edge', edge: { from: 'rec', to: 'o1', verb: 'favours', because: 'cheap to learn' } }).ok, true);

  const res = new GraphStore({ session: 's_res', settings: { method: 'research' } });
  apply(res, ana, { type: 'add_node', node: { id: 'idea', type: 'idea', text: 'Why?', stage: 0 } });
  apply(res, agent, { type: 'add_node', node: { id: 'h1', type: 'hypothesis', text: 'Logistics', stage: 1 } });
  apply(res, agent, { type: 'add_node', node: { id: 'x1', type: 'test', text: 'Compare sites', stage: 3 } });
  assert.equal(apply(res, agent, { type: 'add_edge', edge: { from: 'x1', to: 'h1', verb: 'tests', because: 'tells them apart' } }).ok, true);
  assert.equal(apply(res, ana, { type: 'prefer', id: 'h1' }).ok, true);
  // Items made under another method stay preferable after a switch; other types never are.
  const fut = new GraphStore({ session: 's_fut', settings: {} });
  apply(fut, agent, { type: 'add_node', node: { id: 'h1', type: 'hypothesis', text: 'Left from research', stage: 1 } });
  apply(fut, agent, { type: 'add_node', node: { id: 'c1', type: 'consequence', text: 'Not a choice', year: 2030 } });
  assert.equal(apply(fut, ana, { type: 'prefer', id: 'h1' }).ok, true);
  r = apply(fut, ana, { type: 'prefer', id: 'c1' });
  assert.equal(r.ok, false);
  assert.match(r.error, /only scenarios can be preferred/i);
});
