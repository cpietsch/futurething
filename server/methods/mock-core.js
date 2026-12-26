// Mock scripts for the CORE tasks every method shares (critic, expand, second ring, compare, connect,
// replies, the hand-back summary), plus the helpers the method mocks use. Each script reads the
// parsed prompt `p` (see mock-llm.js parsePrompt: idea, method, now, horizon, map, links, target…) and
// `p.t`, the topic of the seed (topic.js), and returns NDJSON line objects. Nothing here assumes one
// topic: wording comes from the seed and a small field lexicon.

import { methodOf, defaultStage, typeInfo } from '../../shared/methods/index.js';
import { cap, lower, short, clip } from './topic.js';

export { cap, lower, short, clip };

/** The axis field for a mock node: { year } on a time axis (k years after now), { stage } otherwise. */
export function ax(p, type, k = 4) {
  const m = methodOf(p.method);
  if (m.axis.kind === 'stages') {
    const s = defaultStage(type, m);
    return s === undefined ? {} : { stage: s };
  }
  if (type === 'scenario') return { year: p.horizon };
  return { year: Math.min(p.horizon, p.now + k) };
}

/** Live map items of some types, in map order. */
export const ofType = (p, ...types) => p.map.filter((m) => types.includes(m.type));
export const lc = (s) => lower(String(s || '').replace(/[.]$/, ''));

/** The method's handback suggestion for the summary: a day in a scenario, a pre-mortem on an option, a test. */
const HANDBACK = {
  futures: ['tangible', 'scenario', (x) => `Show a day in “${x}”`],
  decision: ['premortem', 'option', (x) => `How could “${x}” fail?`],
  research: ['design-test', 'hypothesis', (x) => `How could we check “${x}”?`],
};

/** Premises the critic names: about access and capacity for changes, about evidence for research. */
export const premises = (t, method = 'futures') => (methodOf(method).id === 'research' ? [
  'The people who answered are like those who did not',
  'The measure means the same thing in every group',
  'Nothing else changed over the same period',
  'The cause comes first, not the other way round',
] : [
  `${cap(t.lex.people[0])} can take part on equal terms`,
  `${cap(t.lex.providers)} have staff time to absorb the extra work`,
  `${cap(t.lex.people[2])} trust it enough to rely on it`,
  'The money keeps coming after the first year',
]);

/** Generic consequences of a source node: a first ring, a second ring and an affected stakeholder. */
export function ringScript(p, from = 'idea', fromText = '') {
  const t = p.t;
  const base = fromText ? lc(fromText) : t.subject;
  return [
    { t: 'node', ref: 'a1', type: 'assumption', text: `Most ${t.lex.people[0]} can take part without extra cost or travel` },
    { t: 'node', ref: 'c1', type: 'consequence', text: `${cap(t.lex.providers)} reorganise their week around ${clip(base, 70)}`, ...ax(p, 'consequence', 4) },
    { t: 'edge', from, to: 'c1', verb: 'may_lead_to', because: `Once it is expected, every ${t.lex.unit} routine has to make room for it.`, assumes: ['a1'] },
    { t: 'node', ref: 'a2', type: 'assumption', text: 'Demand clusters in the same few hours of the week' },
    { t: 'node', ref: 'c2', type: 'consequence', text: `${cap(t.lex.people[1])} lose the slots that used to suit them`, ...ax(p, 'consequence', 6) },
    { t: 'edge', from: 'c1', to: 'c2', verb: 'may_lead_to', because: 'Reorganised routines concentrate use where most people already are.', assumes: ['a2'] },
    { t: 'node', ref: 'a3', type: 'assumption', text: 'Someone is paid to keep it working after the launch' },
    { t: 'node', ref: 'c3', type: 'consequence', text: `Keeping it running becomes a standing cost for every ${t.lex.unit}`, ...ax(p, 'consequence', 7) },
    { t: 'edge', from, to: 'c3', verb: 'may_lead_to', because: 'What everyone relies on needs maintenance, not just a launch.', assumes: ['a3'] },
    { t: 'node', ref: 'k1', type: 'stakeholder', text: cap(t.lex.people[2]), ...ax(p, 'stakeholder', 5) },
    { t: 'node', ref: 'a4', type: 'assumption', text: 'The old way stays available alongside the new one' },
    { t: 'edge', from: 'c1', to: 'k1', verb: 'affects', because: 'They depend on the arrangements that get reorganised first.', assumes: ['a4'] },
    { t: 'say', text: `${cap(t.lex.people[1])} could lose the slots that used to suit them.` },
  ];
}

export const CORE = {};

CORE['systems:consequences'] = (p) => ringScript(p);

CORE['systems:round'] = (p) => {
  const focus = p.map.find((m) => m.id === (p.focus[0] || p.target) && m.type !== 'idea') || p.map.find((m) => m.type === 'consequence');
  if (!focus) return ringScript(p);
  const t = p.t;
  return [
    { t: 'node', ref: 'a1', type: 'assumption', text: `${cap(t.lex.providers)} keep today's staffing levels` },
    { t: 'node', ref: 'c1', type: 'consequence', text: 'Staff spend their busiest day catching up on exceptions', ...ax(p, 'consequence', 8) },
    { t: 'edge', from: focus.id, to: 'c1', verb: 'may_lead_to', because: 'The same people absorb the change on top of their usual work.', assumes: ['a1'] },
    { t: 'node', ref: 'a2', type: 'assumption', text: 'Only completed uses are counted, not attempts' },
    { t: 'node', ref: 'c2', type: 'consequence', text: 'Unmet requests never show up in the figures', ...ax(p, 'consequence', 10) },
    { t: 'edge', from: focus.id, to: 'c2', verb: 'may_lead_to', because: 'People who give up leave no trace in what is recorded.', assumes: ['a2'] },
    { t: 'say', text: 'Could the figures hide the people who gave up?' },
  ];
};

CORE['systems:expand'] = (p) => {
  const t = p.t;
  const from = p.target || 'idea';
  return [
    { t: 'node', ref: 'a1', type: 'assumption', text: 'Capacity stays at today’s level' },
    { t: 'node', ref: 'c1', type: 'consequence', text: `Demand outgrows the hours ${t.lex.providers} can cover`, ...ax(p, 'consequence', 5) },
    { t: 'edge', from, to: 'c1', verb: 'may_lead_to', because: 'Most people can only take part outside working hours.', assumes: ['a1'] },
    { t: 'node', ref: 'a2', type: 'assumption', text: 'Volunteers or extra staff can fill the gaps' },
    { t: 'node', ref: 'c2', type: 'consequence', text: 'Rotas decide on which days it really works', ...ax(p, 'consequence', 6) },
    { t: 'edge', from, to: 'c2', verb: 'may_lead_to', because: 'Without paid cover at peak times, whoever is available fills in.', assumes: ['a2'] },
    { t: 'node', ref: 'c3', type: 'consequence', text: 'Requests that wait too long are quietly dropped', ...ax(p, 'consequence', 7) },
    { t: 'edge', from: 'c1', to: 'c3', verb: 'may_lead_to', because: 'People stop waiting when the answer comes too late to help.', assumes: ['a1'] },
    { t: 'say', text: 'Capacity at peak times may matter more than the idea itself.' },
  ];
};

CORE['systems:compare'] = (p) => {
  const t = p.t;
  const alt = [`The burden moves to ${t.lex.providers} instead`, 'Delays now decide who can use it in time', 'Coordination becomes the main cost'];
  const lines = [];
  const refOf = new Map();
  p.regenerate.forEach((r, i) => {
    const ref = `r${i + 1}`;
    refOf.set(r.id, ref);
    const m = p.map.find((x) => x.id === r.id);
    const type = m?.type && m.type !== 'assumption' ? m.type : 'consequence';
    const text = i < alt.length ? alt[i] : `Under the change, ${lc(r.text)} only in part`;
    const axis = m?.year ? { year: m.year } : Number.isInteger(m?.stage) ? { stage: m.stage } : ax(p, type, 5);
    lines.push({ t: 'node', ref, type, text, ...axis, replaces: r.id });
    lines.push({ t: 'edge', from: refOf.get(r.parent) || r.parent || 'idea', to: ref, verb: 'may_lead_to', because: `Under the new premise: ${lc(p.replacement)}.`, assumes: [p.replacementId] });
  });
  lines.push({ t: 'say', text: `The burden moves from people to ${t.lex.providers}.` });
  return lines;
};

CORE['systems:connect'] = (p) => [
  { t: 'node', ref: 'a1', type: 'assumption', text: 'Decisions read recorded use as the measure of need' },
  { t: 'edge', from: p.target, to: p.other, verb: 'may_lead_to', because: 'A slow or cancelled service can make the need look smaller than it is.', assumes: ['a1'] },
  { t: 'say', text: 'Could one make the other look less needed than it is?' },
];

CORE['critic:links'] = (p) => {
  const t = p.t;
  // Premises not yet on the map first, so a second pass names different ones.
  const onMap = new Set(p.map.map((m) => m.text));
  const all = premises(t, p.method);
  const P = [...all.filter((x) => !onMap.has(x)), ...all.filter((x) => onMap.has(x))];
  const out = [];
  const links = p.links.length ? p.links : p.map.filter((m) => m.type === 'consequence').slice(0, 2).map((m) => ({ id: '', to: m.id }));
  // Later passes find other premises: offset by the inferred ones already on the map and the links read.
  const fresh = all.filter((x) => !onMap.has(x)).length;
  const offset = fresh >= 2 ? 0 : p.map.filter((m) => /\{[^}]*inferred/.test(m.raw || '')).length + (p.links.length ? hashStr(p.links.map((l) => l.id).join()) % 3 : 0);
  links.slice(0, 2).forEach((l, i) => {
    out.push({ t: 'node', ref: `a${i + 1}`, type: 'assumption', text: P[(i + offset) % P.length], inferred: true });
    out.push({ t: 'edge', from: l.to, to: `a${i + 1}`, verb: 'rests_on', because: 'Without it the link does not follow.', link: l.id });
  });
  if (out.length && !p.map.some((m) => m.type === 'tension')) {
    out.push({ t: 'node', ref: 't1', type: 'tension', text: `${cap(t.lex.people[0])} and ${t.lex.people[1]} need different things from it`, ...ax(p, 'tension', 2) });
    out.push({ t: 'edge', from: 't1', to: 'a1', verb: 'contradicts', because: 'What works for one group is a barrier for the other.' });
  }
  out.push({ t: 'say', text: `That link assumes ${lc(P[offset % P.length])}.` });
  return out;
};

CORE['critic:critique'] = (p) => {
  const t = p.t;
  const claim = p.claim || p.target;
  const lines = CORE['critic:links']({ ...p, links: [{ id: p.target.startsWith('e_') ? p.target : '', to: claim }] });
  const say = lines.pop();
  lines.push(
    { t: 'node', ref: 'k1', type: 'stakeholder', text: `${cap(t.lex.people[2])} it does not reach`, ...ax(p, 'stakeholder', 4) },
    { t: 'edge', from: claim, to: 'k1', verb: 'affects', because: 'The claim holds for those it reaches, not for everyone.', assumes: [premises(t, p.method)[0]] },
    say,
  );
  return lines;
};

CORE['critic:object'] = (p) => {
  const P = premises(p.t, p.method);
  return [
    { t: 'node', ref: 'a1', type: 'assumption', text: P[0], inferred: true },
    { t: 'edge', from: p.claim || p.target, to: 'a1', verb: 'rests_on', because: 'The link only holds if everyone can use it in the same way.', link: p.target },
    { t: 'suggest', kind: 'compare', target: 'a1', replacement: 'Access is uneven and has to be arranged case by case', label: 'What if access is arranged case by case?' },
    { t: 'say', text: `That link assumes ${lc(P[0])}. What if access has to be arranged case by case?` },
  ];
};

CORE['orchestrator:summary'] = (p) => {
  const m = methodOf(p.method);
  const [kind, type, label] = HANDBACK[m.id] || HANDBACK.futures;
  const ass = p.map.find((x) => x.type === 'assumption');
  const item = p.map.find((x) => x.type === type);
  const later = /would you change first\?$/.test(p.question);
  const what = Object.entries(p.map.reduce((acc, x) => ({ ...acc, [x.type]: (acc[x.type] || 0) + 1 }), {}))
    .filter(([k]) => k !== 'idea' && k !== 'assumption').slice(0, 3).map(([k, n]) => { const ti = typeInfo(k, m); return ti.plural === ti.label ? `${n} piece${n > 1 ? 's' : ''} of ${lc(ti.label)}` : `${n} ${lc(n > 1 ? ti.plural : ti.label)}`; }).join(', ');
  const out = later ? [
    { t: 'say', text: 'The second ring reaches staff time and the figures: unmet requests may never be counted.' },
    { t: 'tension', text: 'Catching up on exceptions takes time away from everyone else.' },
    { t: 'next', text: `Which ${type} would you look at more closely?` },
  ] : [
    { t: 'say', text: `The map now holds ${p.map.length} items${what ? `: ${what}` : ''}.` },
    { t: 'tension', text: `${cap(p.t.lex.people[0])} and ${p.t.lex.people[1]} need different things from it.` },
    { t: 'next', text: 'Which assumption would you change first?' },
  ];
  if (ass) out.push({ t: 'suggest', kind: 'compare', target: ass.id, replacement: `The opposite: ${lc(ass.text)} does not hold`, label: 'What if the opposite were true?' });
  if (item) out.push({ t: 'suggest', kind, target: item.id, label: label(short(item.text, 5)) });
  return out;
};

export function replyScript(agent) {
  return (p) => [
    { t: 'say', text: `Good point. ${agent === 'critic' ? 'It rests on who gets counted.' : 'Here is one effect worth checking.'}` },
    { t: 'node', ref: 'a1', type: 'assumption', text: 'The comment describes a common situation' },
    { t: 'node', ref: 'c1', type: 'consequence', text: 'Some people quietly stop asking', ...ax(p, 'consequence', 3) },
    { t: 'edge', from: p.target || 'idea', to: 'c1', verb: 'may_lead_to', because: 'Repeated friction discourages requests.', assumes: ['a1'] },
  ];
}

export function hashStr(s) { let h = 2166136261; for (const c of s) { h ^= c.charCodeAt(0); h = Math.imul(h, 16777619); } return h >>> 0; }
