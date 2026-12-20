// Deterministic stand-in for the LLM (FS_MOCK=1). Same interface as createLLM(): streamLines
// and complete. It reads the calling task from `agent` ("systems:expand") and the labelled user
// prompt (IDEA:, NOW:, TARGET:, MAP:, LINKS:, REGENERATE: ...) and streams plausible,
// idea-aware NDJSON: ~300ms to the first line, 60-250ms between lines, chunked at random
// points so the line splitter is exercised exactly as with a real stream.

import { createLineSplitter } from './llm.js';

function hash(s) { let h = 2166136261; for (const c of s) { h ^= c.charCodeAt(0); h = Math.imul(h, 16777619); } return h >>> 0; }
function rng(seed) { let s = seed || 1; return () => ((s = Math.imul(s ^ (s >>> 15), 2246822507) ^ Math.imul(s ^ (s >>> 13), 3266489909)) >>> 0) / 4294967296; }

/** Read the labelled sections of a user prompt. */
export function parsePrompt(user = '') {
  const get = (label) => (user.match(new RegExp(`^${label}: (.*)$`, 'm')) || [])[1]?.trim() || '';
  const nums = user.match(/^NOW: (\d{4})\s+HORIZON: (\d{4})/m) || [];
  const section = (label) => {
    const m = user.match(new RegExp(`^${label}:\\n([\\s\\S]*?)(?=^[A-Z]{3,}:|(?![\\s\\S]))`, 'm'));
    return m ? m[1].split('\n').map((l) => l.trim()).filter(Boolean) : [];
  };
  const map = section('MAP').map((l) => {
    const m = l.match(/^[-*\s]*(\S+)\s+\[(\w+)\]\s+(.*?)(?:\s+\((\d{4})\))?(?:\s+\{[^}]*\})?(?:\s+\|.*)?$/);
    return m ? { id: m[1], type: m[2], text: m[3], year: m[4] ? +m[4] : undefined, raw: l } : null;
  }).filter(Boolean);
  const links = section('LINKS').map((l) => {
    const m = l.match(/^(\S+?):\s+(\S+)\s.*?->\s+(\S+)/);
    return m ? { id: m[1], from: m[2], to: m[3] } : null;
  }).filter(Boolean);
  const regenerate = section('REGENERATE').map((l) => {
    const m = l.match(/^-\s*(\S+)\s+\[(\w+)\]\s+(.*?)\s*\|\s*parent\s+(\S+)/);
    return m ? { id: m[1], group: m[2], text: m[3], parent: m[4] } : null;
  }).filter(Boolean);
  const firstId = (s) => s.split(/\s+/)[0] || '';
  return {
    idea: get('IDEA'), question: get('QUESTION'), now: +nums[1] || 2026, horizon: +nums[2] || 2040,
    target: firstId(get('TARGET')), targetText: get('TARGET').replace(/^\S+\s+(\[\w+\]\s+)?/, ''),
    other: firstId(get('OTHER')), claim: firstId(get('CLAIM')), objection: get('OBJECTION'),
    replacementId: firstId(get('REPLACEMENT')), replacement: get('REPLACEMENT').replace(/^\S+\s+/, ''),
    original: get('ORIGINAL').replace(/^\S+\s+/, ''), focus: get('FOCUS').split(/[\s,]+/).filter(Boolean),
    map, links, regenerate,
  };
}

/** Noun phrase of the idea, for generic templates: "What if every street had a repair café?" -> "repair café". */
function nounOf(idea) {
  const clause = idea.replace(/^\s*what if\s+/i, '').replace(/\s+by\s+\d{4}.*$/i, '').replace(/[?.!]+\s*$/, '');
  const m = clause.match(/\b(?:had|has|have|got|ran|run|were|was|is|are|became|become|used|offered|shared|built)\s+(.+)$/i);
  return (m ? m[1] : clause.split(/\s+/).slice(-3).join(' ')).replace(/^(a|an|the|its|their|our)\s+/i, '').trim() || 'idea';
}

const isLibrary = (idea) => /library of things|tool library/i.test(idea);

// ---------------------------------------------------------------------------------------------
// Line scripts, one per task. Each returns an array of objects (one NDJSON line each).

const S = {};

S['orchestrator:frame'] = (p) => {
  const lib = isLibrary(p.idea);
  return [
    { t: 'say', text: lib ? 'Who can actually reach the tool they need, in time for the job?' : `Who gains from the ${nounOf(p.idea)}, and who carries its cost?` },
    { t: 'node', ref: 'a1', type: 'assumption', text: lib ? 'Older and disabled residents can reach their branch' : `People without spare time can still use the ${nounOf(p.idea)}` },
    { t: 'node', ref: 'k1', type: 'stakeholder', text: lib ? 'Residents with limited mobility' : 'People working irregular shifts', year: p.now },
    { t: 'edge', from: 'idea', to: 'k1', verb: 'affects', because: 'They depend most on what is close by.', assumes: ['a1'] },
  ];
};

S['scout:signals'] = (p) => {
  const n = nounOf(p.idea);
  if (isLibrary(p.idea)) return [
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
  return [
    { t: 'node', ref: 's1', type: 'signal', text: `Several European cities pilot a shared ${n} in one district`, year: p.now - 1, lead: true,
      source: { publisher: 'Eurocities', location: `Search: ${n} pilot district city` } },
    { t: 'node', ref: 'd1', type: 'driver', text: 'Rising cost of space in dense neighbourhoods', year: p.now },
    { t: 'edge', from: 's1', to: 'd1', verb: 'evidence_for' },
    { t: 'edge', from: 'd1', to: 'idea', verb: 'amplifies', because: 'Shared provision saves space each household would otherwise need.', evidence: ['s1'] },
    { t: 'node', ref: 's2', type: 'signal', text: `A national survey finds most households use their own ${n} rarely`, year: p.now - 2, lead: true,
      source: { publisher: 'National statistics office', location: `Search: household survey ownership ${n} usage` } },
    { t: 'edge', from: 's2', to: 'd1', verb: 'evidence_for' },
    { t: 'say', text: 'Two leads so far, neither verified yet.' },
  ];
};

function consequenceScript(p, from = 'idea', fromText = '') {
  const y = (k) => Math.min(p.horizon, p.now + k);
  if (isLibrary(p.idea) && from === 'idea') return [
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
  const n = nounOf(p.idea);
  const base = fromText ? fromText.replace(/[.]$/, '').toLowerCase() : `the ${n}`;
  return [
    { t: 'node', ref: 'a1', type: 'assumption', text: `Enough people live within a short walk of the ${n}` },
    { t: 'node', ref: 'c1', type: 'consequence', text: `Residents reorganise weekly errands around ${base}`, year: y(4) },
    { t: 'edge', from, to: 'c1', verb: 'may_lead_to', because: 'What is close and reliable becomes part of the routine.', assumes: ['a1'] },
    { t: 'node', ref: 'a2', type: 'assumption', text: 'Demand clusters on evenings and weekends' },
    { t: 'node', ref: 'c2', type: 'consequence', text: 'Weekend queues leave shift workers without access', year: y(6) },
    { t: 'edge', from: 'c1', to: 'c2', verb: 'may_lead_to', because: 'Shared routines concentrate use in the same hours.', assumes: ['a2'] },
    { t: 'node', ref: 'a3', type: 'assumption', text: 'Someone is paid to maintain what is shared' },
    { t: 'node', ref: 'c3', type: 'consequence', text: 'Upkeep becomes a paid local job in each neighbourhood', year: y(7) },
    { t: 'edge', from, to: 'c3', verb: 'may_lead_to', because: 'Heavily shared things wear out faster than owned ones.', assumes: ['a3'] },
    { t: 'node', ref: 'k1', type: 'stakeholder', text: 'Local shops selling what is now shared', year: y(5) },
    { t: 'node', ref: 'a4', type: 'assumption', text: 'Households buy less of what they can borrow' },
    { t: 'edge', from: 'c1', to: 'k1', verb: 'affects', because: 'Borrowing replaces some purchases nearby.', assumes: ['a4'] },
    { t: 'say', text: 'Weekend queues could shut out shift workers.' },
  ];
}
S['systems:consequences'] = (p) => consequenceScript(p);
S['systems:round'] = (p) => {
  if (isLibrary(p.idea)) {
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
  }
  const focus = p.map.find((m) => m.id === (p.focus[0] || p.target) && m.type !== 'idea') || p.map.find((m) => m.type === 'consequence');
  return focus ? consequenceScript({ ...p, idea: 'generic' }, focus.id, focus.text) : consequenceScript(p);
};
S['systems:expand'] = (p) => {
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

// The concept's drill table, keyed by the claim being regenerated; anything else gets a plain variant.
const REGEN_LIB = [
  [/close to home|borrow the tools/i, 'Staff have to arrange a transfer between branches'],
  [/misses saturday|drill is out/i, 'The drill might arrive too late for the job'],
  [/bus fares/i, 'The loan stays free; the wait replaces the fare'],
  [/longer waits|recorded demand/i, 'Transfer delays, not distance, now shape recorded demand'],
  [/saturdays|overdue/i, 'Transfers take staff time away from the counter'],
  [/lending staff/i, 'Staff who now also pack and log transfers'],
  [/unwanted/i, 'A late delivery can still make a tool look unwanted'],
];
function regenText(orig, i, alt, lib) {
  if (lib) for (const [re, text] of REGEN_LIB) if (re.test(orig || '')) return text;
  if (i < alt.length) return alt[i];
  const o = String(orig || 'the same claim').replace(/[.]$/, '');
  return `When the change holds, ${o.charAt(0).toLowerCase()}${o.slice(1)} only in part`;
}

S['systems:compare'] = (p) => {
  const lines = [];
  const refOf = new Map();
  const lib = isLibrary(p.idea);
  const alt = lib
    ? ['Staff have to arrange a transfer between branches', 'The drill might arrive too late for the job', 'Transfers take staff time away from the counter']
    : ['The service brings it to people instead', 'Delivery delays decide who can use it in time', 'Coordination becomes the main cost'];
  p.regenerate.forEach((r, i) => {
    const ref = `r${i + 1}`;
    refOf.set(r.id, ref);
    const m = p.map.find((x) => x.id === r.id);
    lines.push({ t: 'node', ref, type: m?.type && m.type !== 'assumption' ? m.type : 'consequence', text: regenText(r.text, i, alt, lib), year: m?.year || p.now + 5, replaces: r.id });
    lines.push({ t: 'edge', from: refOf.get(r.parent) || r.parent || 'idea', to: ref, verb: 'may_lead_to', because: `Under the new premise: ${p.replacement.toLowerCase()}.`, assumes: [p.replacementId] });
  });
  lines.push({ t: 'say', text: lib ? 'The drill travels instead of the borrower.' : 'The burden moves from people to the service.' });
  return lines;
};

S['systems:connect'] = (p) => [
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
S['scenarios:matrix'] = (p) => {
  const lib = isLibrary(p.idea);
  const n = nounOf(p.idea);
  const u1 = lib ? 'Who pays: shared budget or fee per loan?' : `Who pays for the ${n}: public budget or users?`;
  const u2 = lib ? 'What travels: the borrower or the tool?' : `Who runs it: residents or a city service?`;
  const quads = lib ? QUADS_LIB : [
    ['Common ground', `Residents run a publicly funded ${n} together; rotas are the weak point.`, 'plausible', 'Builds on existing volunteer groups.'],
    ['The city desk', `A city service runs the ${n} on a fixed budget with long opening hours.`, 'probable', 'Fits how cities fund basic services.'],
    ['Members only', `Residents run it for paying members; non-members drift away.`, 'possible', 'Fees and volunteer control rarely mix well.'],
    ['Pay as you go', `A contractor runs it per use; prices follow demand peaks.`, 'possible', 'Needs a market for small public services.'],
  ];
  const out = [
    { t: 'node', ref: 'u1', type: 'uncertainty', text: u1, year: p.horizon },
    { t: 'node', ref: 'u2', type: 'uncertainty', text: u2, year: p.horizon },
  ];
  quads.forEach(([text, detail, band, bandReason], i) => {
    out.push({ t: 'node', ref: `sc${i + 1}`, type: 'scenario', text, detail, year: p.horizon, band, bandReason });
    out.push({ t: 'edge', from: 'u1', to: `sc${i + 1}`, verb: 'varies' });
    out.push({ t: 'edge', from: 'u2', to: `sc${i + 1}`, verb: 'varies' });
  });
  out.push({ t: 'say', text: lib ? `Who pays? Four futures for ${p.horizon} hang on the answer.` : `Four futures for ${p.horizon}: who pays, who runs it.` });
  return out;
};

S['scenarios:arcs'] = (p) => {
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

S['scenarios:wildcard'] = (p) => {
  const out = [{ t: 'node', ref: 'w1', type: 'wildcard', text: isLibrary(p.idea) ? 'A recall takes every cordless drill out of circulation' : 'A two-week citywide power cut', year: Math.min(p.horizon, p.now + 7), detail: 'Unlikely, large impact.' }];
  for (const sc of p.map.filter((m) => m.type === 'scenario').slice(0, 4)) {
    out.push({ t: 'edge', from: sc.id, to: 'w1', verb: 'responds_to', because: `${sc.text} absorbs it unevenly; whoever has the least slack waits longest.` });
  }
  out.push({ t: 'say', text: 'Shared stock recovers faster than private stock.' });
  return out;
};

const PREMISES = ['Every branch stocks the tools its neighbours need', 'Borrowers can travel to another branch at no cost', 'Staff have time to handle each extra loan', 'Residents trust shared items to work'];
S['critic:links'] = (p) => {
  const out = [];
  const links = p.links.length ? p.links : p.map.filter((m) => m.type === 'consequence').slice(0, 2).map((m) => ({ id: '', to: m.id }));
  // Later passes find other premises: offset by how many inferred ones the map already has.
  // (The map listing is capped, so also vary by which links this pass reads.)
  const offset = p.map.filter((m) => /\{[^}]*inferred/.test(m.raw || '')).length + (p.links.length ? hash(p.links.map((l) => l.id).join()) % 3 : 0);
  links.slice(0, 2).forEach((l, i) => {
    out.push({ t: 'node', ref: `a${i + 1}`, type: 'assumption', text: PREMISES[(i + offset) % PREMISES.length], inferred: true });
    out.push({ t: 'edge', from: l.to, to: `a${i + 1}`, verb: 'rests_on', because: 'Without it the link does not follow.', link: l.id });
  });
  if (out.length && !p.map.some((m) => m.type === 'tension')) {
    out.push({ t: 'node', ref: 't1', type: 'tension', text: 'Our local branch has a sewing machine; the drill is two buses away', year: p.now + 2 });
    out.push({ t: 'edge', from: 't1', to: 'a1', verb: 'contradicts', because: 'Stock differs from branch to branch.' });
  }
  out.push({ t: 'say', text: `That link assumes ${PREMISES[offset % PREMISES.length].toLowerCase()}.` });
  return out;
};
S['critic:critique'] = (p) => {
  const claim = p.claim || p.target;
  const lines = S['critic:links']({ ...p, links: [{ id: p.target.startsWith('e_') ? p.target : '', to: claim }] });
  // An absent voice: who the claim leaves out.
  const say = lines.pop();
  lines.push(
    { t: 'node', ref: 'k1', type: 'stakeholder', text: isLibrary(p.idea) ? 'Residents who cannot travel across town' : 'People the service does not reach', year: p.now + 4 },
    { t: 'edge', from: claim, to: 'k1', verb: 'affects', because: 'The claim holds for those who can make the trip, not for everyone.', assumes: ['Borrowers can travel to another branch at no cost'] },
    say,
  );
  return lines;
};
S['critic:object'] = (p) => [
  { t: 'node', ref: 'a1', type: 'assumption', text: PREMISES[0], inferred: true },
  { t: 'edge', from: p.claim || p.target, to: 'a1', verb: 'rests_on', because: 'The link only holds if the nearby branch has the tool.', link: p.target },
  { t: 'suggest', kind: 'compare', target: 'a1', replacement: 'Branches share one stock and tools travel on request', label: 'Compare' },
  { t: 'say', text: 'That link assumes every branch stocks the tools its neighbours need. What if the drill travels?' },
];

S['narrator:tangible'] = (p) => {
  const lib = isLibrary(p.idea);
  const sc = p.target;
  return [
    { t: 'node', ref: 'p1', type: 'persona', text: lib ? 'Mira, 67, needs a drill to put up shelves on Saturday' : 'Jonas, 41, night nurse, needs it on a weekday morning', year: p.horizon,
      detail: lib ? 'Fiction. Mira has asked a friend to help with shelves on Saturday. She reserves a drill on Tuesday. On Friday a slip arrives. She cancels, and borrows a neighbour’s instead.' : 'Fiction. Jonas finishes at seven and finds the service opens at nine. He waits, then gives up and buys one.' },
    { t: 'edge', from: 'p1', to: sc, verb: 'part_of' },
    { t: 'node', ref: 'x1', type: 'artefact', text: lib ? 'Reservation slip 014' : 'Opening-hours notice', year: p.horizon,
      detail: lib ? 'Fiction. Neighbourhood Tool Library · Reservation 014 · Cordless drill · Collection at your local branch · Ready Monday morning · No charge · Still need it? Confirm by Friday evening.' : 'Fiction. Open Tue–Sat 9:00–17:00 · Returns through the slot · Questions? Ask at the counter.' },
    { t: 'edge', from: 'x1', to: sc, verb: 'part_of' },
    { t: 'node', ref: 'a1', type: 'assumption', text: 'Cancelled reservations are not counted anywhere' },
    { t: 'node', ref: 'c1', type: 'consequence', text: lib ? 'The loan counter stays at zero though the need was real' : 'Unmet early-morning demand never shows in the figures', year: p.horizon },
    { t: 'edge', from: sc, to: 'c1', verb: 'may_lead_to', because: 'Only completed loans are recorded.', assumes: ['a1'] },
    { t: 'say', text: lib ? 'Mira cancels. The loan counter stays at zero.' : 'Jonas gives up; nobody records it.' },
  ];
};

S['strategist:backcast'] = (p) => {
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

for (const a of ['scout', 'systems', 'scenarios', 'narrator', 'critic', 'strategist']) {
  S[`${a}:reply`] = (p) => [
    { t: 'say', text: `Good point. ${a === 'critic' ? 'It rests on who gets counted.' : 'Here is one effect worth checking.'}` },
    { t: 'node', ref: 'a1', type: 'assumption', text: 'The comment describes a common situation' },
    { t: 'node', ref: 'c1', type: 'consequence', text: 'Some residents quietly stop asking', year: p.now + 3 },
    { t: 'edge', from: p.target || 'idea', to: 'c1', verb: 'may_lead_to', because: 'Repeated friction discourages requests.', assumes: ['a1'] },
  ];
}

S['orchestrator:summary'] = (p) => {
  const ass = p.map.find((m) => m.type === 'assumption' && /stock|branch|walk/i.test(m.text)) || p.map.find((m) => m.type === 'assumption');
  const sc = p.map.find((m) => m.type === 'scenario');
  // A draft's extra round is asked the previous hand-back's question: report the second ring then.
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
  if (ass) out.push({ t: 'suggest', kind: 'compare', target: ass.id, replacement: isLibrary(p.idea) ? 'Branches share one stock and tools travel on request' : `The opposite: ${ass.text.toLowerCase()} does not hold`, label: 'Compare: the tool travels' });
  if (sc) out.push({ t: 'suggest', kind: 'tangible', target: sc.id, label: `Make tangible: ${sc.text}` });
  return out;
};

// ---------------------------------------------------------------------------------------------

export function createMockLLM({ speed = Number(process.env.FS_MOCK_SPEED) || 1, scripts = {} } = {}) {
  const table = { ...S, ...scripts };
  const wait = (ms, signal) => new Promise((res) => {
    if (signal?.aborted) return res(false);
    const t = setTimeout(() => res(true), ms * speed);
    signal?.addEventListener('abort', () => { clearTimeout(t); res(false); }, { once: true });
  });

  async function streamLines({ system = '', user = '', signal, onLine, agent = '', onText } = {}) {
    const t0 = performance.now();
    const p = parsePrompt(user);
    const key = table[agent] ? agent : Object.keys(table).find((k) => agent && k.startsWith(agent.split(':')[0] + ':')) || 'systems:consequences';
    const objs = table[key](p);
    const rand = rng(hash(agent + user.slice(0, 200)));
    const lines = [];
    const splitter = createLineSplitter((obj) => { if (!signal?.aborted) { lines.push(obj); try { onLine?.(obj); } catch (e) { console.error('[mock] onLine', e); } } });
    let ttftMs = null;
    if (!(await wait(260 + rand() * 80, signal))) return done();
    for (const obj of objs) {
      const text = JSON.stringify(obj) + '\n';
      // Split each line into two chunks at a random point, like real SSE deltas.
      const cut = 1 + Math.floor(rand() * (text.length - 2));
      for (const part of [text.slice(0, cut), text.slice(cut)]) {
        if (signal?.aborted) return done();
        if (ttftMs === null) ttftMs = Math.round(performance.now() - t0);
        onText?.(part);
        splitter.push(part);
        if (!(await wait(10 + rand() * 20, signal))) return done();
      }
      if (!(await wait(50 + rand() * 200, signal))) return done();
    }
    splitter.end();
    return done();
    function done() {
      return { lines, ttftMs, ms: Math.round(performance.now() - t0), usage: { prompt_tokens: Math.round((system.length + user.length) / 4), completion_tokens: lines.length * 30 }, aborted: !!signal?.aborted, bad: splitter.stats.bad, agent };
    }
  }

  async function complete({ user = '', signal, agent = 'orchestrator:summary' } = {}) {
    let out = '';
    await streamLines({ user, signal, agent, onText: (d) => { out += d; } });
    return out;
  }

  return { streamLines, complete, models: { fast: 'mock-fast', smart: 'mock-smart' }, mock: true };
}
