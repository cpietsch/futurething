// One live first round against Fireworks (no mock). Prints timings, counts, rejections and the
// resulting map so the prompts can be judged by eye.
//   NODE_USE_ENV_PROXY=1 node test/live-round.mjs [--method futures|decision|research] ["seed question"]
import { GraphStore } from '../server/graph.js';
import { Orchestrator } from '../server/orchestrator.js';
import { createLLM } from '../server/llm.js';
import { S2C, isCausal } from '../shared/protocol.js';
import { methodOf, typeInfo } from '../shared/methods/index.js';

if (process.env.FS_MOCK === '1') console.warn('FS_MOCK=1 is set: this run uses the mock.');
const args = process.argv.slice(2);
const mi = args.indexOf('--method');
const method = methodOf(mi >= 0 ? args.splice(mi, 2)[1] : process.env.FS_METHOD).id;
const idea = args[0] || (method === 'futures' ? 'What if every neighbourhood had a library of things by 2040?' : methodOf(method).examples[0].text);
const store = new GraphStore({ session: 's_live', settings: { mode: 'workshop', method } });
console.log(`method: ${method}  seed: ${idea}`);
const t0 = Date.now();
const ms = () => String(Date.now() - t0).padStart(6);
const rejections = [];
const log = {
  info() {}, error: (...a) => console.error(ms(), ...a),
  warn: (...a) => { console.warn(ms(), ...a); },
};
const llm = createLLM();
const wrapped = {
  ...llm,
  streamLines: async (args) => {
    const r = await llm.streamLines(args);
    console.log(`${ms()} [llm] ${args.agent.padEnd(22)} ttft ${String(r.ttftMs).padStart(5)}ms  total ${String(r.ms).padStart(6)}ms  lines ${r.lines.length}  bad ${r.bad}${r.error ? '  ERROR ' + r.error : ''}${r.aborted ? '  (aborted)' : ''}`);
    return r;
  },
};
const emit = (t, p) => {
  if (t === S2C.metrics) console.log(`${ms()} [metrics]`, JSON.stringify(p));
  if (t === S2C.round) console.log(`${ms()} [round] ${p.round} ${p.state}${p.summary ? ' :: ' + p.summary : ''}`);
};
const o = new Orchestrator({ store, llm: wrapped, emit, log });
store.on('op', (env) => {
  const n = env.op.node || env.op.edge;
  if (env.op.type === 'add_node') console.log(`${ms()} + ${env.actor.id.padEnd(12)} [${n.type}] ${n.text}${n.year ? ` (${n.year})` : ''}${Number.isInteger(n.stage) ? ` (stage ${n.stage})` : ''}`);
});
await o.send({ text: idea, actor: { kind: 'person', id: 'p_live', name: 'Tester' } });
await o.idle();

const snap = store.snapshot();
const byType = {};
for (const n of snap.nodes) byType[n.type] = (byType[n.type] || 0) + 1;
const t = (id) => store.node(id)?.text;
console.log('\n=== MAP ===');
for (const e of snap.edges) {
  console.log(`  ${t(e.from)}  -${e.verb}->  ${t(e.to)}${e.because ? `\n      because: ${e.because}` : ''}${e.assumptions.length ? `\n      assumes: ${e.assumptions.map(t).join(' | ')}` : ''}${e.evidence.length ? `\n      evidence: ${e.evidence.map(t).join(' | ')}` : ''}`);
}
console.log('\n=== SIGNALS ===');
for (const s of snap.nodes.filter((n) => n.type === 'signal')) console.log(' ', s.text, '\n   ', JSON.stringify(s.source));
console.log('\n=== SCENARIOS ===');
for (const s of snap.nodes.filter((n) => n.type === 'scenario')) console.log(`  ${s.text} (${s.year}, ${s.band}: ${s.bandReason})\n    ${s.detail}`);
console.log('\n=== CHAT ===');
for (const m of o.messages) console.log(`  ${m.author.name.padEnd(12)} ${m.state || ''} ${m.text}${m.actions ? '  ' + m.actions.map((a) => `[${a.label}]`).join(' ') : ''}`);
const causal = snap.edges.filter((e) => isCausal(e.verb));
const years = snap.nodes.filter((n) => n.year !== undefined && n.type !== 'signal' && n.type !== 'idea');
const m = methodOf(method);
const foreign = snap.nodes.filter((n) => !m.types[n.type]);
const stageless = m.axis.kind === 'stages' ? snap.nodes.filter((n) => n.type !== 'assumption' && !Number.isInteger(n.stage)) : [];
console.log('\n=== NUMBERS ===');
console.log('time to first contribution:', o.metrics.firstContributionMs, 'ms');
console.log('time to first draft:', o.metrics.firstDraftMs, 'ms', o.metrics.firstDraftMs === null ? `missing: ${o.draftMissing().join('; ')}` : '');
console.log('round total:', Date.now() - t0, 'ms');
console.log('items:', snap.nodes.length, 'nodes', snap.edges.length, 'edges', JSON.stringify(byType));
console.log('causal edges:', causal.length, 'all with because + rests:', causal.every((e) => e.because && e.assumptions.length + e.evidence.length > 0));
console.log('years out of range:', years.filter((n) => n.year < snap.settings.now || n.year > snap.settings.horizon).length, m.axis.kind === 'stages' ? `nodes with a year: ${years.length}, without a stage: ${stageless.length}` : '');
console.log('types outside the method:', foreign.map((n) => n.type).join(', ') || 'none');
console.log('by label:', Object.entries(byType).map(([k, v]) => `${v} ${typeInfo(k, m)[v > 1 ? 'plural' : 'label']}`).join(', '));
console.log('rejected lines:', o.stats.rejected, 'unparseable lines:', o.stats.bad, 'dropped:', o.stats.dropped);
process.exit(0);
