// Mock scripts for the decision method, topic-aware for any "Should we…?" seed: criteria and a
// stakeholder, options (the named ones for "A or B"), evidence per option, consequences per option,
// a pre-mortem and a recommendation that names its conditions. Stages: 0 Frame, 1 Options,
// 2 Consequences, 3 Choice.

import { cap, lc, short, clip, ofType } from './mock-core.js';

const whoFor = (t) => (/^(we|I)$/i.test(t.actor) ? 'us' : t.actor || 'the people involved');

/** The options a seed suggests: "A or B" gives both plus a combination and a wait; otherwise four shapes. */
export function optionsFor(t) {
  if (t.options.length === 2) {
    const [a, b] = t.options.map((o) => cap(o));
    return [
      [a, `${a}, as the main move this year.`],
      [b, `${b}, as the main move this year.`],
      ['Do both, one after the other', `Start with the cheaper of the two, add the other once the first is running.`],
      ['Neither yet: measure for three months first', 'Collect the numbers both options depend on, then decide with them.'],
    ];
  }
  return [
    [`Do it fully: ${clip(t.action, 70)}`, `Make the change everywhere at once, with a date and a budget.`],
    [`Pilot first in one ${t.lex.unit} for three months`, `Try ${clip(t.subject, 70)} in one ${t.lex.unit}, measure, then decide on the rest.`],
    ['Keep things as they are and fix the worst pain point', 'No big change; spend the effort on the single problem people complain about most.'],
    ['Middle way: only for those who opt in', `Offer ${clip(t.subject, 70)} to those who want it; everyone else keeps today’s arrangement.`],
  ];
}

export const DECISION = {};

DECISION['orchestrator:frame'] = (p) => {
  const t = p.t;
  return [
    { t: 'say', text: `What would make ${clip(t.subject, 70)} the right call for ${whoFor(t)}, and who lives with it?` },
    { t: 'node', ref: 'cr1', type: 'criterion', text: `Moves ${t.lex.metric} in the right direction within a year`, stage: 0 },
    { t: 'edge', from: 'cr1', to: 'idea', verb: 'part_of' },
    { t: 'node', ref: 'cr2', type: 'criterion', text: 'Stays within this year’s budget', stage: 0 },
    { t: 'edge', from: 'cr2', to: 'idea', verb: 'part_of' },
    { t: 'node', ref: 'cr3', type: 'criterion', text: `${cap(t.lex.people[0])} keep the access they have today`, stage: 0 },
    { t: 'edge', from: 'cr3', to: 'idea', verb: 'part_of' },
    { t: 'node', ref: 'a1', type: 'assumption', text: `${cap(t.lex.people[1])} have no say in how it is rolled out` },
    { t: 'node', ref: 'k1', type: 'stakeholder', text: cap(t.lex.people[1]), stage: 0 },
    { t: 'edge', from: 'idea', to: 'k1', verb: 'affects', because: 'They carry the day-to-day change whichever option wins.', assumes: ['a1'] },
  ];
};

DECISION['options:generate'] = (p) => {
  const t = p.t;
  const opts = optionsFor(t);
  const conds = [null, `The pilot ${t.lex.unit} is typical of the others`, null, `Enough ${t.lex.people[0]} opt in to make it worth running`];
  const out = [];
  opts.forEach(([text, detail], i) => {
    out.push({ t: 'node', ref: `o${i + 1}`, type: 'option', text, stage: 1, detail });
    out.push({ t: 'edge', from: `o${i + 1}`, to: 'idea', verb: 'responds_to' });
    if (conds[i]) {
      out.push({ t: 'node', ref: `a${i + 1}`, type: 'assumption', text: conds[i] });
      out.push({ t: 'edge', from: `o${i + 1}`, to: `a${i + 1}`, verb: 'rests_on', because: 'Without it the option does not deliver what it promises.' });
    }
  });
  out.push({ t: 'say', text: `${opts[1][0]} looks worth a closer look: it can be undone.` });
  return out;
};

DECISION['scout:evidence'] = (p) => {
  const t = p.t;
  const opts = ofType(p, 'option');
  const [pub1, pub2] = t.lex.publishers;
  const o = (i) => opts[i % Math.max(1, opts.length)]?.id || 'idea';
  return [
    { t: 'node', ref: 's1', type: 'signal', text: `Most pilots of ${clip(t.subject, 60)} elsewhere were extended after a year`, stage: 0, lead: true,
      source: { publisher: pub1, location: `Search: ${pub1} pilot evaluation ${t.label}` } },
    { t: 'edge', from: 's1', to: o(1), verb: 'evidence_for', because: 'A pilot that usually survives is a cheap way to find out.' },
    { t: 'node', ref: 's2', type: 'signal', text: `First-year costs of ${clip(t.label, 50)} ran over budget in most reported cases`, stage: 0, lead: true,
      source: { publisher: pub2, location: `Search: ${pub2} cost overrun ${t.label}` } },
    { t: 'edge', from: 's2', to: o(0), verb: 'contradicts', because: 'A full switch takes the whole overrun at once.' },
    { t: 'node', ref: 's3', type: 'signal', text: `Complaints from ${t.lex.people[0]} concentrate on one recurring problem`, stage: 0, lead: true,
      source: { publisher: pub1, location: `Search: ${pub1} complaints ${t.lex.people[0]}` } },
    { t: 'edge', from: 's3', to: o(2), verb: 'evidence_for', because: 'If one problem dominates, fixing it may be enough for now.' },
    { t: 'say', text: 'Comparable changes tend to overrun in year one.' },
  ];
};

const OPTION_EFFECTS = [
  [(t) => `${cap(t.lex.providers)} get no transition period`, (t) => `${cap(t.lex.people[1])} have to change routines within weeks`, 'A full switch leaves no time to adjust.'],
  [(t) => `The pilot ${t.lex.unit} records ${t.lex.metric} before and after`, (t) => `A clear answer on ${t.lex.metric} arrives after one season`, 'A short, measured trial turns opinions into numbers.'],
  [(t) => `The main complaint of ${t.lex.people[0]} does not get worse on its own`, (t) => `The main complaint of ${t.lex.people[0]} stays, but nothing breaks`, 'Without a change the known problem simply continues.'],
  [(t) => `Keeping today’s arrangement costs ${t.lex.providers} little extra`, (t) => `Two ways of working run side by side in every ${t.lex.unit}`, 'Opting in means the old arrangement has to stay.'],
];

DECISION['systems:consequences'] = (p) => {
  const t = p.t;
  const opts = p.focus.length ? p.focus.map((id) => p.map.find((m) => m.id === id)).filter((m) => m && m.type === 'option') : ofType(p, 'option');
  const out = [];
  const list = opts.length ? opts : [{ id: 'idea' }];
  list.slice(0, 4).forEach((o, i) => {
    const [cond, text, because] = OPTION_EFFECTS[i % OPTION_EFFECTS.length];
    out.push({ t: 'node', ref: `a${i + 1}`, type: 'assumption', text: cond(t) });
    out.push({ t: 'node', ref: `c${i + 1}`, type: 'consequence', text: text(t), stage: 2 });
    out.push({ t: 'edge', from: o.id, to: `c${i + 1}`, verb: 'may_lead_to', because, assumes: [`a${i + 1}`] });
  });
  out.push({ t: 'node', ref: 'a9', type: 'assumption', text: `${cap(t.lex.people[1])} judge a change by its first month` });
  out.push({ t: 'node', ref: 'c9', type: 'consequence', text: `Early frustration among ${t.lex.people[1]} hardens into resistance to the next change`, stage: 2 });
  out.push({ t: 'edge', from: 'c1', to: 'c9', verb: 'may_lead_to', because: 'A rough start becomes the story people tell about it.', assumes: ['a9'] });
  out.push({ t: 'say', text: 'A rough first month could cost more than the change itself.' });
  return out;
};

DECISION['advocate:premortem'] = (p) => {
  const t = p.t;
  const opts = ofType(p, 'option');
  const target = p.target && opts.find((o) => o.id === p.target);
  const lead = target ? [target, target] : [opts[0] || { id: 'idea' }, opts[1] || opts[0] || { id: 'idea' }];
  const risks = [
    [`The budget has no reserve for year one`, `Costs ran over and ${t.lex.providers} quietly scaled it back`, 'The first invoices came in higher than planned. By spring the scope had shrunk to what the budget allowed.', 'Overruns land on the part of the budget nobody protected.', 0],
    [`Nobody asked ${t.lex.people[1]} whether it fits their hours`, `${cap(t.lex.people[1])} stopped taking part after a month`, 'It worked on paper and in the launch week. Then the times clashed with everything else they had to do.', 'A change that does not fit people’s week fades out.', 0],
    [`The pilot ${t.lex.unit} was chosen for its enthusiasm`, `The pilot looked good because the pilot ${t.lex.unit} was unusual`, 'The keenest team volunteered. Their results did not carry over to the others.', 'Results from volunteers rarely carry over to everyone.', 1],
  ];
  // Two to three failure stories within the LIMIT, then the trade-off they reveal if there is room.
  const room = p.limit || 4;
  const n = Math.max(2, Math.min(3, room - 1));
  const out = [];
  risks.slice(0, n).forEach(([cond, text, detail, because, k], i) => {
    out.push({ t: 'node', ref: `a${i + 1}`, type: 'assumption', text: cond });
    out.push({ t: 'node', ref: `r${i + 1}`, type: 'risk', text, stage: 2, detail });
    out.push({ t: 'edge', from: lead[k].id, to: `r${i + 1}`, verb: 'may_lead_to', because, assumes: [`a${i + 1}`] });
  });
  if (room > n) {
    out.push({ t: 'node', ref: 't1', type: 'tension', text: 'The favourite is also the hardest option to undo', stage: 3 });
    out.push({ t: 'edge', from: 't1', to: lead[0].id, verb: 'contradicts', because: 'Its benefits arrive later than its costs.' });
  }
  out.push({ t: 'say', text: 'Most worth preventing: costs that quietly shrink the scope.' });
  return out;
};

/** Options weighed against criteria (amplifies / dampens, each with its condition); `shift` pairs them differently. */
function weighLines(p, shift = 0) {
  const t = p.t;
  const opts = ofType(p, 'option');
  const crit = ofType(p, 'criterion');
  if (!opts.length || !crit.length) return [];
  const o = (i) => opts[(i + shift) % opts.length].id;
  const c = (i) => crit[(i + shift * 2) % crit.length].id;
  const cond = shift ? [
    `${cap(t.lex.providers)} can run two arrangements for a season`,
    `Delays cost ${t.lex.people[0]} more than the change itself`,
    `${cap(t.lex.people[1])} accept a slower start`,
  ] : [
    `Results from one ${t.lex.unit} carry over to the rest`,
    `Most of the cost of ${clip(t.label, 50)} falls in the first year`,
    `Today’s arrangement keeps working for ${t.lex.people[0]}`,
  ];
  return [
    { t: 'node', ref: 'w1', type: 'assumption', text: cond[0] },
    { t: 'edge', from: o(1), to: c(0), verb: 'amplifies', because: 'A measured trial shows whether the numbers move before everyone commits.', assumes: ['w1'] },
    { t: 'node', ref: 'w2', type: 'assumption', text: cond[1] },
    { t: 'edge', from: o(0), to: c(1), verb: 'dampens', because: 'A full switch pays most of its cost up front.', assumes: ['w2'] },
    { t: 'node', ref: 'w3', type: 'assumption', text: cond[2] },
    { t: 'edge', from: o(2), to: c(2), verb: 'amplifies', because: 'Nothing is taken away from anyone.', assumes: ['w3'] },
  ];
}

DECISION['recommender:weigh'] = (p) => {
  const opts = ofType(p, 'option');
  const out = weighLines(p, 1);
  if (opts.length) {
    out.push({ t: 'node', ref: 't1', type: 'tension', text: `Speed against cost: the quickest option for ${p.t.lex.people[0]} is the dearest`, stage: 3 });
    out.push({ t: 'edge', from: 't1', to: opts[0].id, verb: 'contradicts', because: 'What it gains in speed it pays for in the first-year budget.' });
  }
  out.push({ t: 'say', text: 'Speed against cost: the trade-off that decides it.' });
  return out;
};

DECISION['recommender:recommend'] = (p) => {
  const t = p.t;
  const opts = ofType(p, 'option');
  const pick = opts[1] || opts[0];
  const name = pick ? short(pick.text.replace(/^[^:]+:\s*/, ''), 6) : 'the pilot';
  const out = [...weighLines(p)];
  out.push(
    { t: 'node', ref: 'a1', type: 'assumption', text: `The first step can be reversed without lasting cost to ${t.lex.providers}` },
    { t: 'node', ref: 'r1', type: 'recommendation', text: `Choose ${lc(name)}: learn cheaply before committing`, stage: 3, detail: 'Would change if the trial cannot be undone, or if waiting a season costs more than the trial saves.' },
  );
  if (pick) out.push({ t: 'edge', from: 'r1', to: pick.id, verb: 'favours', because: 'It answers the open questions before the expensive part starts.', assumes: ['a1'] });
  out.push(
    { t: 'edge', from: 'r1', to: 'a1', verb: 'rests_on', because: 'If the trial cannot be undone, it is not a cheap way to learn.' },
    { t: 'node', ref: 'x1', type: 'action', text: `Run it in one ${t.lex.unit} for three months and track ${t.lex.metric}`, stage: 3 },
    { t: 'edge', from: 'x1', to: 'r1', verb: 'part_of' },
    { t: 'say', text: `Choose ${lc(name)} unless the first step cannot be undone.` },
  );
  return out;
};
