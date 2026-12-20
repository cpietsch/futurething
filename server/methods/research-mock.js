// Mock scripts for the research method, topic-aware for any open question ("Why…?", "Does…?",
// "How…?"): a framed question, competing hypotheses (one mundane), evidence for and against,
// observable implications, tests that tell hypotheses apart and a provisional finding with its
// conditions. Stages: 0 Question, 1 Hypotheses, 2 Evidence, 3 Tests, 4 Findings.

import { cap, lc, clip, short, ofType } from './mock-core.js';

/** Competing hypotheses for the seed: yes/no/depends/selection for "Does…?", four explanations otherwise. */
export function hypothesesFor(t) {
  if (t.kind === 'does') {
    return [
      [cap(clip(t.yes, 90)), `There is a direct mechanism: ${lc(t.cause)} changes the conditions people decide under.`, null, 'a real effect'],
      [cap(clip(t.no, 90)), 'Any change people notice comes from other trends happening at the same time.', 'Other trends can be told apart from this one', 'other trends'],
      [`It does for ${t.lex.people[1]}, but hardly for anyone else`, 'The effect is real but concentrated in one group, so averages hide it.', null, 'an effect for one group'],
      [`Any link reflects who ends up with ${short(t.cause, 4)}, not ${short(t.cause, 4)} itself`, 'People who differ in other ways are the ones most exposed to it.', `Exposure to ${short(t.cause, 4)} is not random`, 'selection'],
    ];
  }
  return [
    [`Practical barriers for ${t.lex.people[0]} (time, cost, travel) explain most of it`, `For many people, ${clip(t.explain, 80)} comes down to logistics rather than choice.`, `${cap(t.lex.people[0])} would act differently without those barriers`, 'practical barriers'],
    [`${cap(t.lex.people[0])} see too little benefit to justify the effort`, 'The gain is real but arrives late or is invisible to the person who has to act.', null, 'low perceived benefit'],
    [`How ${t.lex.providers} organise it pushes people away`, 'Rules, schedules and handovers make the easy path the wrong one.', null, 'how it is organised'],
    [`Part of the pattern is how ${t.lex.metric} are recorded, not what people do`.replace(/(attendance|take-up) are/, '$1 is'), 'Records count some groups and situations more completely than others.', `Records from every ${t.lex.unit} cover all groups equally`, 'measurement'],
  ];
}

export const RESEARCH = {};

RESEARCH['orchestrator:frame'] = (p) => {
  const t = p.t;
  return [
    { t: 'say', text: `The open part: ${clip(t.explain, 80)}, and for whom.` },
    { t: 'node', ref: 'a1', type: 'assumption', text: `The question means the same thing for ${t.lex.people[0]} and ${t.lex.people[1]}` },
    { t: 'edge', from: 'idea', to: 'a1', verb: 'rests_on', because: 'If the groups mean different things by it, there are two questions.' },
    { t: 'node', ref: 'k1', type: 'stakeholder', text: cap(t.who), stage: 0 },
    { t: 'node', ref: 'a2', type: 'assumption', text: `The answer will change what ${t.lex.providers} offer them` },
    { t: 'edge', from: 'idea', to: 'k1', verb: 'affects', because: 'They are the group the answer is most likely to change things for.', assumes: ['a2'] },
  ];
};

RESEARCH['hypothesiser:generate'] = (p) => {
  const t = p.t;
  const taken = new Set(ofType(p, 'hypothesis').map((h) => h.text));
  const hs = hypothesesFor(t).filter(([text]) => !taken.has(text)).slice(0, Math.max(1, p.limit || 4));
  const out = [];
  hs.forEach(([text, detail, premise], i) => {
    out.push({ t: 'node', ref: `h${i + 1}`, type: 'hypothesis', text, stage: 1, detail });
    out.push({ t: 'edge', from: `h${i + 1}`, to: 'idea', verb: 'responds_to' });
    if (premise) {
      out.push({ t: 'node', ref: `a${i + 1}`, type: 'assumption', text: premise });
      out.push({ t: 'edge', from: `h${i + 1}`, to: `a${i + 1}`, verb: 'rests_on', because: 'The hypothesis does not hold without it.' });
    }
  });
  if (!hs.length) {
    out.push({ t: 'node', ref: 'h1', type: 'hypothesis', text: 'Chance: the pattern is too small to be real', stage: 1, detail: 'With few cases, differences this size appear by accident.' });
    out.push({ t: 'edge', from: 'h1', to: 'idea', verb: 'responds_to' });
  }
  out.push({ t: 'say', text: t.kind === 'does' ? 'A real effect or other trends: that contrast matters most.' : 'Logistics or motivation: that contrast matters most.' });
  return out;
};

const EVIDENCE = {
  explain: (t) => [
    [`In surveys of ${t.lex.people[0]}, the pattern tracks travel time and working hours`, 'survey', 0, 'evidence_for', 'The pattern follows practical constraints, not attitudes.'],
    [`Most ${t.lex.people[0]} asked say the benefit is worth it in principle`, 'attitudes', 1, 'contradicts', 'People value the benefit, so low benefit is not the obvious cause.'],
    [`Records from different ${t.lex.unit}s use different definitions`, 'data quality', 3, 'evidence_for', 'Different definitions can create a gap that is not there.'],
  ],
  does: (t) => [
    [`Before-and-after studies find a modest shift once ${short(t.cause, 4)} arrives`, 'evaluation', 0, 'evidence_for', 'A shift that follows the change in time fits a direct effect.'],
    [`Comparable groups without ${short(t.cause, 4)} changed almost as much`, 'trend data', 0, 'contradicts', 'If others changed too, the shift may not come from it.'],
    [`The largest differences show up among ${t.lex.people[1]}`, 'survey', 2, 'evidence_for', 'An effect concentrated in one group fits the “only for some” explanation.'],
  ],
};

RESEARCH['scout:evidence'] = (p) => {
  const t = p.t;
  const hs = ofType(p, 'hypothesis');
  const h = (i) => hs[i % Math.max(1, hs.length)]?.id || 'idea';
  const out = [];
  (t.kind === 'does' ? EVIDENCE.does : EVIDENCE.explain)(t).forEach(([text, kind, k, verb, because], i) => {
    const pub = t.lex.publishers[i % t.lex.publishers.length];
    out.push({ t: 'node', ref: `s${i + 1}`, type: 'signal', text, stage: 2, lead: true, source: { publisher: pub, location: `Search: ${pub} ${kind} ${t.label}` } });
    out.push({ t: 'edge', from: `s${i + 1}`, to: h(k), verb: hs.length ? verb : 'evidence_for', because });
  });
  out.push({ t: 'say', text: t.kind === 'does' ? 'Others changed too: the effect may be smaller than it looks.' : 'People value it, so the barrier may be practical.' });
  return out;
};

const IMPLICATIONS = {
  explain: [
    [(t) => `Travel time to the nearest ${t.lex.unit} is on record`, (t) => `It is concentrated among ${t.lex.people[0]} with the longest journeys or least time`, 'If logistics drive it, the people with the hardest logistics show it most.'],
    [(t) => `Records show when ${t.lex.people[0]} first took part`, () => 'Most of it happens in the first weeks, among those who saw no early benefit', 'If benefit drives it, people decide early, once they see whether it pays off.'],
    [(t) => `Arrangements differ enough between ${t.lex.providers} to compare`, (t) => `It varies between ${t.lex.providers} with different arrangements`, 'If organisation drives it, places organised differently look different.'],
    [(t) => `Each ${t.lex.unit}’s definitions can be aligned after the fact`, () => 'The gap shrinks when everyone is counted the same way', 'If measurement drives it, a common definition makes it smaller.'],
  ],
  does: [
    [(t) => `The timing of the change is known for each ${t.lex.unit}`, (t) => `The shift starts soon after ${short(t.cause, 4)} arrives, not before`, 'A direct effect cannot come before its cause.'],
    [(t) => `Comparable ${t.lex.unit}s without it can be found`, () => 'Groups with and without it follow the same trend', 'If other trends drive it, exposure makes no difference.'],
    [(t) => `${cap(t.lex.people[1])} can be told apart in the data`, (t) => `The average effect is small but large for ${t.lex.people[1]}`, 'A concentrated effect is diluted in the average.'],
    [(t) => `Background differences among ${t.lex.people[0]} are recorded`, () => 'The difference disappears when otherwise similar people are compared', 'If selection drives it, matching on background removes it.'],
  ],
};

RESEARCH['systems:consequences'] = (p) => {
  const t = p.t;
  const hs = p.focus.length ? p.focus.map((id) => p.map.find((m) => m.id === id)).filter((m) => m && m.type === 'hypothesis') : ofType(p, 'hypothesis');
  const list = hs.length ? hs : [{ id: 'idea' }];
  const out = [];
  list.slice(0, 4).forEach((h, i) => {
    const imp = t.kind === 'does' ? IMPLICATIONS.does : IMPLICATIONS.explain;
    const [cond, text, because] = imp[i % imp.length];
    out.push({ t: 'node', ref: `a${i + 1}`, type: 'assumption', text: cond(t) });
    out.push({ t: 'node', ref: `c${i + 1}`, type: 'consequence', text: text(t), stage: 2 });
    out.push({ t: 'edge', from: h.id, to: `c${i + 1}`, verb: 'may_lead_to', because, assumes: [`a${i + 1}`] });
  });
  out.push({ t: 'say', text: t.kind === 'does' ? 'Timing and comparison groups would tell these apart.' : 'Timing could tell these explanations apart.' });
  return out;
};

RESEARCH['methodologist:design'] = (p) => {
  const t = p.t;
  const hs = ofType(p, 'hypothesis');
  const target = p.target && hs.find((h) => h.id === p.target);
  const pick = (i) => (target && i === 0 ? target : hs[i % Math.max(1, hs.length)]);
  const out = [
    { t: 'node', ref: 'x1', type: 'test', text: `Compare ${t.lex.unit}s with different arrangements over the same six months`, stage: 3,
      detail: 'Pick pairs that are similar except for how it is organised. The direction of any gap shows which hypothesis it counts against.' },
    { t: 'node', ref: 'x2', type: 'test', text: t.kind === 'does' ? `Ask a sample of ${t.who} what changed for them, and when` : `Ask a sample of ${t.who} what stopped them last time`, stage: 3,
      detail: 'One open question, coded afterwards. The share of each kind of answer counts for or against each hypothesis.' },
  ].slice(0, Math.max(1, Math.min(2, p.limit || 2)));
  const pairs = [[2, 0], [0, 1]];
  out.slice().forEach((x, i) => {
    for (const k of pairs[i]) {
      const h = pick(k);
      if (h) out.push({ t: 'edge', from: x.ref, to: h.id, verb: 'tests', because: `If “${short(h.text, 6)}” holds, the results should point its way; if not, they point elsewhere.` });
    }
  });
  out.push(
    { t: 'node', ref: 'a1', type: 'assumption', text: `The ${t.lex.unit}s compared are alike in everything else that matters` },
    { t: 'edge', from: 'x1', to: 'a1', verb: 'rests_on', because: 'Otherwise a difference could come from the groups, not the arrangement.' },
    { t: 'say', text: `Quickest test: ask ${t.who} directly.` },
  );
  return out;
};

RESEARCH['analyst:synthesise'] = (p) => {
  const t = p.t;
  const hs = ofType(p, 'hypothesis');
  const sig = ofType(p, 'signal');
  const lead = hs[0];
  const rival = hs[1];
  // A short handle for the leading hypothesis: the mock's own name for it, or its first words.
  const known = lead && hypothesesFor(t).find(([text]) => text === lead.text);
  const handle = lead ? (known ? known[3] : lc(short(lead.text, 6))) : '';
  const out = [
    { t: 'node', ref: 'a1', type: 'assumption', text: `The evidence so far is representative of ${t.who}` },
    { t: 'node', ref: 'f1', type: 'finding', text: lead ? `Early evidence leans towards ${handle} over its rivals` : 'Nothing yet separates the competing explanations', stage: 4,
      detail: 'Would change if a test on the map points the other way, or if the evidence turns out to miss the groups most affected.' },
  ];
  if (lead) out.push({ t: 'edge', from: 'f1', to: lead.id, verb: 'favours', because: 'More of the evidence on the map fits it than fits its rivals, though none of it is decisive.', assumes: ['a1'], ...(sig.length ? { evidence: sig.slice(0, 2).map((s) => s.id) } : {}) });
  out.push({ t: 'edge', from: 'f1', to: 'a1', verb: 'rests_on', because: 'If the evidence misses the most affected group, the finding may not hold for them.' });
  if (rival) {
    out.push({ t: 'node', ref: 't1', type: 'tension', text: t.kind === 'does' ? 'The shift is real, but others shifted too' : 'People say it is worth it, yet many still stop', stage: 4 });
    out.push({ t: 'edge', from: 't1', to: rival.id, verb: 'contradicts', because: 'Stated value and actual behaviour point in different directions.' });
  }
  out.push({ t: 'say', text: lead ? `Leaning towards ${handle}, provisionally.` : 'Too early to separate the explanations.' });
  return out;
};
