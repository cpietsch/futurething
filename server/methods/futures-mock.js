// Mock scripts for the futures method. FUTURES: topic-aware scripts for any seed. LIBRARY: the
// richer fixture for the concept's worked example ("a library of things"), used only when the seed is
// about it; tests and the end-to-end run lean on its exact wording.

import { ax, cap, lc, short, clip, ofType, ringScript, premises, hashStr } from './mock-core.js';

export const isLibrary = (idea) => /library of things|tool library/i.test(idea || '');

export const FUTURES = {};

FUTURES['orchestrator:frame'] = (p) => {
  const t = p.t;
  return [
    { t: 'say', text: `Who gains from ${clip(t.subject, 80)}, and who carries its cost?` },
    { t: 'node', ref: 'a1', type: 'assumption', text: `${cap(t.lex.people[1])} have time to adapt their routines` },
    { t: 'node', ref: 'k1', type: 'stakeholder', text: cap(t.lex.people[1]), year: p.now },
    { t: 'edge', from: 'idea', to: 'k1', verb: 'affects', because: 'They have the least room to adjust when routines change.', assumes: ['a1'] },
  ];
};

FUTURES['scout:signals'] = (p) => {
  const t = p.t;
  const [pub1, pub2] = t.lex.publishers;
  const [up, down] = t.lex.drivers;
  return [
    { t: 'node', ref: 's1', type: 'signal', text: `A one-year pilot of ${clip(t.label, 50)} ran in a single ${t.lex.unit}`, year: p.now - 1,
      source: { publisher: pub1, location: `Search: ${pub1} pilot ${t.label}`, passage: `The pilot ran for twelve months in one ${t.lex.unit}.`, observed: String(p.now - 1) } },
    { t: 'node', ref: 'd1', type: 'driver', text: up, year: p.now },
    { t: 'edge', from: 's1', to: 'd1', verb: 'evidence_for' },
    { t: 'edge', from: 'd1', to: 'idea', verb: 'amplifies', because: `${up} makes the idea look like a practical answer.`, evidence: ['s1'] },
    { t: 'node', ref: 's2', type: 'signal', text: `A survey finds most ${t.lex.people[2]} have not tried anything like it`, year: p.now - 2, lead: true,
      source: { publisher: pub2, location: `Search: ${pub2} survey ${t.label}` } },
    { t: 'node', ref: 'd2', type: 'driver', text: down, year: p.now },
    { t: 'edge', from: 's2', to: 'd2', verb: 'evidence_for' },
    { t: 'edge', from: 'd2', to: 'idea', verb: 'dampens', because: `${down} slows how fast it spreads.`, evidence: ['s2'] },
    { t: 'say', text: 'One pilot with a passage to check, one search lead.' },
  ];
};

FUTURES['systems:consequences'] = (p) => ringScript(p);

FUTURES['scenarios:matrix'] = (p) => {
  const t = p.t;
  const s = t.subject;
  const quads = [
    ['Common ground', `Public money pays and users run it: ${s} depends on volunteer rotas.`, 'plausible', 'Builds on groups that already exist.'],
    ['The public desk', `Public money pays and ${t.lex.providers} run it: ${s} keeps long hours on a fixed budget.`, 'probable', 'Fits how basic services are usually funded.'],
    ['Members only', `Users pay and run it themselves: ${s} works well for members, others drift away.`, 'possible', 'Fees and volunteer control rarely mix well.'],
    ['Pay as you go', `Users pay and ${t.lex.providers} run it: ${s} is priced by demand, and peaks cost more.`, 'possible', 'Needs a market for a small public service.'],
  ];
  const out = [
    { t: 'node', ref: 'u1', type: 'uncertainty', text: `Who pays for ${clip(t.label, 50)}: public budget or users?`, year: p.horizon },
    { t: 'node', ref: 'u2', type: 'uncertainty', text: `Who runs it: ${t.lex.providers} or the people who use it?`, year: p.horizon },
  ];
  quads.forEach(([text, detail, band, bandReason], i) => {
    out.push({ t: 'node', ref: `sc${i + 1}`, type: 'scenario', text, detail, year: p.horizon, band, bandReason });
    out.push({ t: 'edge', from: 'u1', to: `sc${i + 1}`, verb: 'varies' });
    out.push({ t: 'edge', from: 'u2', to: `sc${i + 1}`, verb: 'varies' });
  });
  out.push({ t: 'say', text: `Four futures for ${p.horizon}: who pays, who runs it.` });
  return out;
};

FUTURES['scenarios:arcs'] = (p) => {
  const t = p.t;
  const arcs = [
    ['Growth', 'Everywhere at once', `${cap(t.subject)} spreads to every ${t.lex.unit}, faster than the rules around it.`, 'Demand and funding keep rising together', 'plausible'],
    ['Collapse', 'Left to decay', `Funding stops after the pilots; ${t.subject} survives only where volunteers carry it.`, 'Funding dries up after the first pilots', 'possible'],
    ['Discipline', 'Strict quotas', `Access to ${t.subject} is rationed by quota and waiting list.`, 'Capacity stays scarce relative to demand', 'plausible'],
    ['Transformation', 'A new normal', `${cap(t.subject)} stops being a project and becomes how ${t.lex.providers} work.`, 'The old way is withdrawn entirely', 'possible'],
  ];
  const out = [];
  arcs.forEach(([arc, name, detail, cond, band], i) => {
    out.push({ t: 'node', ref: `a${i + 1}`, type: 'assumption', text: cond });
    out.push({ t: 'node', ref: `sc${i + 1}`, type: 'scenario', text: `${arc}: ${name}`, detail, year: p.horizon, band, bandReason: `A ${arc.toLowerCase()} arc from today’s trend.` });
    out.push({ t: 'edge', from: 'idea', to: `sc${i + 1}`, verb: 'may_lead_to', because: `If ${lc(cond)}.`, assumes: [`a${i + 1}`] });
  });
  out.push({ t: 'say', text: 'Four arcs: growth, collapse, discipline, transformation.' });
  return out;
};

FUTURES['scenarios:wildcard'] = (p) => {
  const out = [{ t: 'node', ref: 'w1', type: 'wildcard', text: 'A two-week regional power cut', year: Math.min(p.horizon, p.now + 7), detail: `Unlikely, large impact: everything that depends on ${clip(p.t.subject, 80)} stops at once.` }];
  for (const sc of ofType(p, 'scenario').slice(0, 4)) {
    out.push({ t: 'edge', from: sc.id, to: 'w1', verb: 'responds_to', because: `${sc.text} absorbs it unevenly; whoever has the least slack waits longest.` });
  }
  out.push({ t: 'say', text: 'Arrangements with spare capacity recover first.' });
  return out;
};

FUTURES['narrator:tangible'] = (p) => {
  const t = p.t;
  const [who, day] = t.lex.persona;
  const [thing, copy] = t.lex.artefact;
  const sc = p.target;
  return [
    { t: 'node', ref: 'p1', type: 'persona', text: who, year: p.horizon, detail: `Fiction. ${day}` },
    { t: 'edge', from: 'p1', to: sc, verb: 'part_of' },
    { t: 'node', ref: 'x1', type: 'artefact', text: thing, year: p.horizon, detail: `Fiction. ${copy}` },
    { t: 'edge', from: 'x1', to: sc, verb: 'part_of' },
    { t: 'node', ref: 'a1', type: 'assumption', text: 'Attempts that fail are not recorded anywhere' },
    { t: 'node', ref: 'c1', type: 'consequence', text: 'Unmet need never shows up in the figures', year: p.horizon },
    { t: 'edge', from: sc, to: 'c1', verb: 'may_lead_to', because: 'Only completed uses are counted.', assumes: ['a1'] },
    { t: 'say', text: `${who.split(',')[0]} gives up; nobody records it.` },
  ];
};

FUTURES['strategist:backcast'] = (p) => {
  const t = p.t;
  const sc = p.target;
  const mid = Math.round((p.now + p.horizon) / 2);
  return [
    { t: 'node', ref: 'm1', type: 'action', text: `It works for ${t.lex.people[1]} as well as for everyone else`, year: p.horizon },
    { t: 'edge', from: 'm1', to: sc, verb: 'backcasts_to' },
    { t: 'node', ref: 'm2', type: 'action', text: `${cap(t.lex.providers)} share what works and agree one way to measure it`, year: mid },
    { t: 'edge', from: 'm2', to: sc, verb: 'backcasts_to' },
    { t: 'node', ref: 'a1', type: 'assumption', text: 'Staff have time to run trials alongside their work' },
    { t: 'edge', from: 'm1', to: 'm2', verb: 'requires', because: 'Nobody can improve what is not measured the same way.', assumes: ['a1'] },
    { t: 'node', ref: 'm3', type: 'action', text: `Two ${t.lex.unit}s trial it for a month and log every request`, year: p.now },
    { t: 'edge', from: 'm3', to: sc, verb: 'backcasts_to' },
    { t: 'node', ref: 'a2', type: 'assumption', text: 'Requests that are not met can be recorded' },
    { t: 'edge', from: 'm2', to: 'm3', verb: 'requires', because: 'Shared measures need evidence from a real trial.', assumes: ['a2'] },
    { t: 'node', ref: 't1', type: 'tension', text: 'The trial takes time away from day-to-day work', year: mid },
    { t: 'say', text: `Next month: two ${t.lex.unit}s, one trial, count the requests that are not met.` },
  ];
};

// ---------------------------------------------------------------------------------------------
// The library-of-things fixture (the concept's worked example). Only for seeds about it.

export const LIBRARY = {};

LIBRARY['orchestrator:frame'] = (p) => [
  { t: 'say', text: 'Who can actually reach the tool they need, in time for the job?' },
  { t: 'node', ref: 'a1', type: 'assumption', text: 'Older and disabled residents can reach their branch' },
  { t: 'node', ref: 'k1', type: 'stakeholder', text: 'Residents with limited mobility', year: p.now },
  { t: 'edge', from: 'idea', to: 'k1', verb: 'affects', because: 'They depend most on what is close by.', assumes: ['a1'] },
];

LIBRARY['scout:signals'] = (p) => [
  { t: 'node', ref: 's1', type: 'signal', text: 'Berlin-Mitte libraries lend drills; items return to the lending branch', year: 2024,
    source: { publisher: 'Stadtbibliothek Berlin-Mitte', url: 'https://www.berlin.de/stadtbibliothek-mitte/angebote-fuer-jugendliche-und-erwachsene/bibliothek-der-dinge/artikel.1700953.php', passage: 'Borrowers collect and return each item at the branch that lists it.', observed: '2024' } },
  { t: 'node', ref: 'd1', type: 'driver', text: 'Libraries redefine themselves as neighbourhood infrastructure', year: p.now },
  { t: 'edge', from: 's1', to: 'd1', verb: 'evidence_for' },
  { t: 'edge', from: 'd1', to: 'idea', verb: 'amplifies', because: 'Branches already lending objects make a network easier to imagine.', evidence: ['s1'] },
  { t: 'node', ref: 's2', type: 'signal', text: 'Toronto Tool Library charges an annual membership for tool loans', year: 2023, lead: true,
    source: { publisher: 'Toronto Tool Library', location: 'Search: Toronto Tool Library membership tiers' } },
  { t: 'node', ref: 'd2', type: 'driver', text: 'Pressure on municipal library budgets', year: p.now },
  { t: 'edge', from: 's2', to: 'd2', verb: 'evidence_for' },
  { t: 'edge', from: 'd2', to: 'idea', verb: 'dampens', because: 'Fees appear where public budgets do not cover lending.', evidence: ['s2'] },
  { t: 'say', text: 'Mitte lends drills. Collect at the branch that lists them.' },
];

LIBRARY['systems:consequences'] = (p) => {
  const y = (k) => Math.min(p.horizon, p.now + k);
  return [
    { t: 'node', ref: 'a1', type: 'assumption', text: 'Branches are within walking distance for most residents' },
    { t: 'node', ref: 'c1', type: 'consequence', text: 'Everyone could borrow the tools they need close to home', year: y(4) },
    { t: 'edge', from: 'idea', to: 'c1', verb: 'may_lead_to', because: 'A branch nearby puts lending within reach of a short walk.', assumes: ['a1'] },
    { t: 'node', ref: 'a2', type: 'assumption', text: 'Popular tools are often already on loan' },
    { t: 'node', ref: 'c2', type: 'consequence', text: 'The borrower misses Saturday because the drill is out', year: y(6) },
    { t: 'edge', from: 'c1', to: 'c2', verb: 'may_lead_to', because: 'Closer lending raises demand for the same few popular tools.', assumes: ['a2'] },
    { t: 'node', ref: 'a5', type: 'assumption', text: 'Borrowers collect at the branch that owns the tool' },
    { t: 'node', ref: 'c5', type: 'consequence', text: 'A free loan can still cost two bus fares', year: y(5) },
    { t: 'edge', from: 'idea', to: 'c5', verb: 'may_lead_to', because: 'The tool you need may sit at a branch across town.', assumes: ['a5'] },
    { t: 'edge', from: 'c5', to: 'c2', verb: 'may_lead_to', because: 'The trip takes long enough to miss the weekend slot.', assumes: ['a5'] },
    { t: 'node', ref: 'a3', type: 'assumption', text: 'Households keep buying fewer rarely used tools' },
    { t: 'node', ref: 'c3', type: 'consequence', text: 'Hardware shops shift from selling drills to servicing them', year: y(8) },
    { t: 'edge', from: 'idea', to: 'c3', verb: 'may_lead_to', because: 'Shared tools need maintenance more than new sales.', assumes: ['a3'] },
    { t: 'node', ref: 'a4', type: 'assumption', text: 'Budgets follow completed loans, not requests' },
    { t: 'node', ref: 'c4', type: 'consequence', text: 'Longer waits depress recorded demand and the next budget', year: y(10) },
    { t: 'edge', from: 'c2', to: 'c4', verb: 'may_lead_to', because: 'Requests that give up never show as loans.', assumes: ['a4'] },
    { t: 'edge', from: 'c4', to: 'c1', verb: 'dampens', because: 'A smaller budget means fewer tools near home.', assumes: ['a4'] },
    { t: 'say', text: 'Longer waits could depress recorded demand and the next budget.' },
  ];
};

LIBRARY['systems:round'] = (p) => {
  // Second ring for the drill example: effects of the frontier consequence on staff and counting.
  const f = p.map.find((m) => m.id === p.focus[0]) || p.map.find((m) => m.type === 'consequence');
  const y = (k) => Math.min(p.horizon, p.now + k);
  return [
    { t: 'node', ref: 'a1', type: 'assumption', text: 'Staff hours per branch stay fixed' },
    { t: 'node', ref: 'c1', type: 'consequence', text: 'Staff spend Saturdays chasing overdue tools', year: y(9) },
    { t: 'edge', from: f?.id || 'idea', to: 'c1', verb: 'may_lead_to', because: 'More lending with the same hours pushes work to the busiest day.', assumes: ['a1'] },
    { t: 'node', ref: 'k1', type: 'stakeholder', text: 'Lending staff at the counter', year: y(9) },
    { t: 'edge', from: 'c1', to: 'k1', verb: 'affects', because: 'The chasing happens at the counter, between other borrowers.', assumes: ['a1'] },
    { t: 'node', ref: 'a2', type: 'assumption', text: 'Only completed loans are counted' },
    { t: 'node', ref: 'c2', type: 'consequence', text: 'Slow service makes a tool look unwanted', year: y(11) },
    { t: 'edge', from: f?.id || 'idea', to: 'c2', verb: 'may_lead_to', because: 'People who give up never appear in the loan figures.', assumes: ['a2'] },
    { t: 'say', text: 'Could slow service make a tool look unwanted?' },
  ];
};

LIBRARY['systems:expand'] = (p) => {
  const t = p.target || 'idea';
  const y = (k) => Math.min(p.horizon, p.now + k);
  return [
    { t: 'node', ref: 'a1', type: 'assumption', text: 'Opening hours stay as they are today' },
    { t: 'node', ref: 'c1', type: 'consequence', text: 'Evening demand outstrips the hours staff can cover', year: y(5) },
    { t: 'edge', from: t, to: 'c1', verb: 'may_lead_to', because: 'Most people can only collect after work.', assumes: ['a1'] },
    { t: 'node', ref: 'a2', type: 'assumption', text: 'Volunteers are available on weekday evenings' },
    { t: 'node', ref: 'c2', type: 'consequence', text: 'Volunteer rotas decide which nights the service runs', year: y(6) },
    { t: 'edge', from: t, to: 'c2', verb: 'may_lead_to', because: 'Without paid evening staff, volunteers fill the gap.', assumes: ['a2'] },
    { t: 'node', ref: 'c3', type: 'consequence', text: 'Missed collections leave items idle on reserved shelves', year: y(7) },
    { t: 'edge', from: 'c1', to: 'c3', verb: 'may_lead_to', because: 'Reserved items wait for people who cannot come in time.', assumes: ['a1'] },
    { t: 'say', text: 'Opening hours may matter more than distance.' },
  ];
};

// The concept's drill table, keyed by the claim being regenerated.
const REGEN_LIB = [
  [/close to home|borrow the tools/i, 'Staff have to arrange a transfer between branches'],
  [/misses saturday|drill is out/i, 'The drill might arrive too late for the job'],
  [/bus fares/i, 'The loan stays free; the wait replaces the fare'],
  [/longer waits|recorded demand/i, 'Transfer delays, not distance, now shape recorded demand'],
  [/saturdays|overdue/i, 'Transfers take staff time away from the counter'],
  [/lending staff/i, 'Staff who now also pack and log transfers'],
  [/unwanted/i, 'A late delivery can still make a tool look unwanted'],
];
LIBRARY['systems:compare'] = (p) => {
  const lines = [];
  const refOf = new Map();
  const alt = ['Staff have to arrange a transfer between branches', 'The drill might arrive too late for the job', 'Transfers take staff time away from the counter'];
  p.regenerate.forEach((r, i) => {
    const ref = `r${i + 1}`;
    refOf.set(r.id, ref);
    const m = p.map.find((x) => x.id === r.id);
    let text = REGEN_LIB.find(([re]) => re.test(r.text || ''))?.[1];
    if (!text) text = i < alt.length ? alt[i] : `When the change holds, ${lc(r.text)} only in part`;
    lines.push({ t: 'node', ref, type: m?.type && m.type !== 'assumption' ? m.type : 'consequence', text, year: m?.year || p.now + 5, replaces: r.id });
    lines.push({ t: 'edge', from: refOf.get(r.parent) || r.parent || 'idea', to: ref, verb: 'may_lead_to', because: `Under the new premise: ${p.replacement.toLowerCase()}.`, assumes: [p.replacementId] });
  });
  lines.push({ t: 'say', text: 'The drill travels instead of the borrower.' });
  return lines;
};

LIBRARY['systems:connect'] = (p) => [
  { t: 'node', ref: 'a1', type: 'assumption', text: 'Budget decisions read completed loans as demand' },
  { t: 'edge', from: p.target, to: p.other, verb: 'may_lead_to', because: 'A slow or cancelled service can make the need look smaller than it is.', assumes: ['a1'] },
  { t: 'say', text: 'Could slow service make the need look unwanted?' },
];

const QUADS_LIB = [
  ['The tool trail', 'Branches specialise; residents trade tips on which bus routes reach the best collections.', 'plausible', 'Matches today’s collection rule with steady funding.'],
  ['The night van', 'A public service moves tools between branches overnight. The van timetable decides which repairs happen this weekend.', 'possible', 'Needs new logistics money and staff time.'],
  ['The hire counter', 'Popular tools earn their shelf space through fees; rare tools mean a longer trip.', 'probable', 'Fees already fund tool libraries in several cities.'],
  ['The delivery slot', 'Every branch offers the full city catalogue; a surcharge buys a faster transfer.', 'possible', 'Requires both fees and a transfer network.'],
];
LIBRARY['scenarios:matrix'] = (p) => {
  const out = [
    { t: 'node', ref: 'u1', type: 'uncertainty', text: 'Who pays: shared budget or fee per loan?', year: p.horizon },
    { t: 'node', ref: 'u2', type: 'uncertainty', text: 'What travels: the borrower or the tool?', year: p.horizon },
  ];
  QUADS_LIB.forEach(([text, detail, band, bandReason], i) => {
    out.push({ t: 'node', ref: `sc${i + 1}`, type: 'scenario', text, detail, year: p.horizon, band, bandReason });
    out.push({ t: 'edge', from: 'u1', to: `sc${i + 1}`, verb: 'varies' });
    out.push({ t: 'edge', from: 'u2', to: `sc${i + 1}`, verb: 'varies' });
  });
  out.push({ t: 'say', text: `Who pays? Four futures for ${p.horizon} hang on the answer.` });
  return out;
};

LIBRARY['scenarios:arcs'] = (p) => {
  const arcs = [
    ['Growth', 'An expanding network', 'Every district adds branches and longer hours.', 'Demand and funding keep rising together', 'plausible'],
    ['Collapse', 'Broken and unrepaired', 'Maintenance lapses and shelves fill with broken items.', 'Maintenance funding dries up', 'possible'],
    ['Discipline', 'Strict quotas', 'Scarce items are rationed by quota and waiting list.', 'Shared items stay scarce relative to demand', 'plausible'],
    ['Transformation', 'Repairs, guaranteed', 'Lending gives way to a guarantee that anything can be repaired.', 'Repair becomes a public right', 'possible'],
  ];
  const out = [];
  arcs.forEach(([arc, name, detail, cond, band], i) => {
    out.push({ t: 'node', ref: `a${i + 1}`, type: 'assumption', text: cond });
    out.push({ t: 'node', ref: `sc${i + 1}`, type: 'scenario', text: `${arc}: ${name}`, detail, year: p.horizon, band, bandReason: `A ${arc.toLowerCase()} arc from today’s trend.` });
    out.push({ t: 'edge', from: 'idea', to: `sc${i + 1}`, verb: 'may_lead_to', because: `If ${cond.toLowerCase()}.`, assumes: [`a${i + 1}`] });
  });
  out.push({ t: 'say', text: 'Four arcs: growth, collapse, discipline, transformation.' });
  return out;
};

LIBRARY['scenarios:wildcard'] = (p) => {
  const out = [{ t: 'node', ref: 'w1', type: 'wildcard', text: 'A recall takes every cordless drill out of circulation', year: Math.min(p.horizon, p.now + 7), detail: 'Unlikely, large impact.' }];
  for (const sc of ofType(p, 'scenario').slice(0, 4)) {
    out.push({ t: 'edge', from: sc.id, to: 'w1', verb: 'responds_to', because: `${sc.text} absorbs it unevenly; whoever has the least slack waits longest.` });
  }
  out.push({ t: 'say', text: 'Shared stock recovers faster than private stock.' });
  return out;
};

const PREMISES_LIB = ['Every branch stocks the tools its neighbours need', 'Borrowers can travel to another branch at no cost', 'Staff have time to handle each extra loan', 'Residents trust shared items to work'];
LIBRARY['critic:links'] = (p) => {
  const out = [];
  const links = p.links.length ? p.links : p.map.filter((m) => m.type === 'consequence').slice(0, 2).map((m) => ({ id: '', to: m.id }));
  const offset = p.map.filter((m) => /\{[^}]*inferred/.test(m.raw || '')).length + (p.links.length ? hashStr(p.links.map((l) => l.id).join()) % 3 : 0);
  links.slice(0, 2).forEach((l, i) => {
    out.push({ t: 'node', ref: `a${i + 1}`, type: 'assumption', text: PREMISES_LIB[(i + offset) % PREMISES_LIB.length], inferred: true });
    out.push({ t: 'edge', from: l.to, to: `a${i + 1}`, verb: 'rests_on', because: 'Without it the link does not follow.', link: l.id });
  });
  if (out.length && !p.map.some((m) => m.type === 'tension')) {
    out.push({ t: 'node', ref: 't1', type: 'tension', text: 'Our local branch has a sewing machine; the drill is two buses away', year: p.now + 2 });
    out.push({ t: 'edge', from: 't1', to: 'a1', verb: 'contradicts', because: 'Stock differs from branch to branch.' });
  }
  out.push({ t: 'say', text: `That link assumes ${PREMISES_LIB[offset % PREMISES_LIB.length].toLowerCase()}.` });
  return out;
};
LIBRARY['critic:critique'] = (p) => {
  const claim = p.claim || p.target;
  const lines = LIBRARY['critic:links']({ ...p, links: [{ id: p.target.startsWith('e_') ? p.target : '', to: claim }] });
  const say = lines.pop();
  lines.push(
    { t: 'node', ref: 'k1', type: 'stakeholder', text: 'Residents who cannot travel across town', year: p.now + 4 },
    { t: 'edge', from: claim, to: 'k1', verb: 'affects', because: 'The claim holds for those who can make the trip, not for everyone.', assumes: ['Borrowers can travel to another branch at no cost'] },
    say,
  );
  return lines;
};
LIBRARY['critic:object'] = (p) => [
  { t: 'node', ref: 'a1', type: 'assumption', text: PREMISES_LIB[0], inferred: true },
  { t: 'edge', from: p.claim || p.target, to: 'a1', verb: 'rests_on', because: 'The link only holds if the nearby branch has the tool.', link: p.target },
  { t: 'suggest', kind: 'compare', target: 'a1', replacement: 'Branches share one stock and tools travel on request', label: 'What if the tools travel instead?' },
  { t: 'say', text: 'That link assumes every branch stocks the tools its neighbours need. What if the drill travels?' },
];

LIBRARY['narrator:tangible'] = (p) => {
  const sc = p.target;
  return [
    { t: 'node', ref: 'p1', type: 'persona', text: 'Mira, 67, needs a drill to put up shelves on Saturday', year: p.horizon,
      detail: 'Fiction. Mira has asked a friend to help with shelves on Saturday. She reserves a drill on Tuesday. On Friday a slip arrives. She cancels, and borrows a neighbour’s instead.' },
    { t: 'edge', from: 'p1', to: sc, verb: 'part_of' },
    { t: 'node', ref: 'x1', type: 'artefact', text: 'Reservation slip 014', year: p.horizon,
      detail: 'Fiction. Neighbourhood Tool Library · Reservation 014 · Cordless drill · Collection at your local branch · Ready Monday morning · No charge · Still need it? Confirm by Friday evening.' },
    { t: 'edge', from: 'x1', to: sc, verb: 'part_of' },
    { t: 'node', ref: 'a1', type: 'assumption', text: 'Cancelled reservations are not counted anywhere' },
    { t: 'node', ref: 'c1', type: 'consequence', text: 'The loan counter stays at zero though the need was real', year: p.horizon },
    { t: 'edge', from: sc, to: 'c1', verb: 'may_lead_to', because: 'Only completed loans are recorded.', assumes: ['a1'] },
    { t: 'say', text: 'Mira cancels. The loan counter stays at zero.' },
  ];
};

LIBRARY['strategist:backcast'] = (p) => {
  const sc = p.target;
  const mid = Math.round((p.now + p.horizon) / 2);
  return [
    { t: 'node', ref: 'm1', type: 'action', text: 'Residents collect a tool nearby in time for the job', year: p.horizon },
    { t: 'edge', from: 'm1', to: sc, verb: 'backcasts_to' },
    { t: 'node', ref: 'm2', type: 'action', text: 'Branches share availability and offer a collection date upfront', year: mid },
    { t: 'edge', from: 'm2', to: sc, verb: 'backcasts_to' },
    { t: 'node', ref: 'a1', type: 'assumption', text: 'Staff have time for handovers' },
    { t: 'edge', from: 'm1', to: 'm2', verb: 'requires', because: 'People only commit when they know when the tool arrives.', assumes: ['a1'] },
    { t: 'node', ref: 'm3', type: 'action', text: 'Two branches try one transfer route and log every enquiry', year: p.now },
    { t: 'edge', from: 'm3', to: sc, verb: 'backcasts_to' },
    { t: 'node', ref: 'a2', type: 'assumption', text: 'Requests that never become loans can be recorded' },
    { t: 'edge', from: 'm2', to: 'm3', verb: 'requires', because: 'Shared availability needs evidence that transfers work.', assumes: ['a2'] },
    { t: 'node', ref: 't1', type: 'tension', text: 'Transfers take staff time away from helping borrowers', year: mid },
    { t: 'say', text: 'Next week: two branches, one transfer route, count abandoned requests.' },
  ];
};

LIBRARY['orchestrator:summary'] = (p) => {
  const ass = p.map.find((m) => m.type === 'assumption' && /stock|branch|walk/i.test(m.text)) || p.map.find((m) => m.type === 'assumption');
  const sc = p.map.find((m) => m.type === 'scenario');
  const later = p.question === 'Which assumption would you change first?';
  const out = later ? [
    { t: 'say', text: 'The second ring reaches budgets and staff time: slow service can make a tool look unwanted.' },
    { t: 'tension', text: 'Transfers take staff time away from helping borrowers.' },
    { t: 'next', text: 'Which future would you make tangible?' },
  ] : [
    { t: 'say', text: `The map now holds ${p.map.length} items: signals, a chain of consequences${sc ? ' and four scenarios' : ''}.` },
    { t: 'tension', text: 'Closer lending raises demand for the same few tools.' },
    { t: 'next', text: 'Which assumption would you change first?' },
  ];
  if (ass) out.push({ t: 'suggest', kind: 'compare', target: ass.id, replacement: 'Branches share one stock and tools travel on request', label: 'What if the tools travel instead?' });
  if (sc) out.push({ t: 'suggest', kind: 'tangible', target: sc.id, label: `Show a day in “${sc.text}”` });
  return out;
};

export { premises, short };
