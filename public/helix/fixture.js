// Static fixture: the library-of-things map from docs/concept.md, shaped exactly like the
// protocol's GraphNode / GraphEdge records. Used by public/helix-demo.html and tests.

import { AGENTS, DEFAULT_SETTINGS } from '../../shared/protocol.js';

const agent = (id) => ({ kind: 'agent', id, name: AGENTS[id].name });
const person = (name) => ({ kind: 'person', id: 'p_' + name.toLowerCase(), name });
const AT = '2026-12-20T10:00:00.000Z';

export const settings = { ...DEFAULT_SETTINGS, now: 2026, horizon: 2040 };

const N = [];
const n = (id, type, text, year, by, extra = {}) => N.push({ id, type, text, ...(year != null ? { year } : {}), author: agent(by), status: 'accepted', branch: 'main', version: 1, ...extra });

n('idea', 'idea', 'What if every neighbourhood had a library of things by 2040?', 2026, 'orchestrator', { author: person('Facilitator') });

// context: signals, drivers, stakeholders
const src = (publisher, passage, state = 'attached', observed = '2025', url) => ({ publisher, ...(url ? { url } : {}), ...(passage ? { passage } : {}), observed, retrieved: '2026-12-20', state });
n('s_mitte', 'signal', 'Mitte lends drills. Collect at the branch that lists them', 2025, 'scout', {
  source: src('Stadtbibliothek Berlin-Mitte', 'Items must be collected and returned at the branch that lists them. Items are not transported between branches.', 'attached', '2025',
    'https://www.berlin.de/stadtbibliothek-mitte/angebote-fuer-jugendliche-und-erwachsene/bibliothek-der-dinge/artikel.1700953.php') });
n('s_leipzig', 'signal', "Leipzig's Leila lends over a thousand things from one shop", 2024, 'scout', { source: src('Leila Leipzig', 'A members-run shop that lends household items and tools.', 'checked', '2024') });
n('s_repair', 'signal', 'Repair cafés report longer queues for power tools', 2026, 'scout', { source: src('Local newsletter', null, 'unverified', '2026') });
n('s_cargo', 'signal', 'Couriers move parcels between district offices by cargo bike', 2025, 'scout', { source: src('District office', 'Internal post now travels by cargo bike twice a day.', 'attached', '2025') });
n('s_budget', 'signal', 'Berlin library budgets are frozen for two years', 2026, 'scout', { source: src('Senate budget plan', 'Allocations for public libraries remain at 2025 levels.', 'attached', '2026') });
n('d_budget', 'driver', 'Pressure on branch budgets', 2027, 'scout');
n('d_share', 'driver', 'Fewer people want to own rarely used things', 2028, 'scout');
n('d_climate', 'driver', 'Climate targets for household consumption', 2029, 'scout');
n('st_staff', 'stakeholder', 'Lending staff', 2032, 'critic');
n('st_carless', 'stakeholder', 'Residents without a car', 2035, 'critic');
n('st_shops', 'stakeholder', 'Local hardware shops', 2033, 'critic');

// premises
n('a_stock', 'assumption', 'Every branch stocks what its neighbours need', null, 'critic', { inferred: true, status: 'proposed' });
n('a_travel', 'assumption', 'Residents will travel across the district for a tool', null, 'systems');
n('a_single', 'assumption', 'A single drill serves several libraries', null, 'systems');
n('a_loans', 'assumption', "Next year's budget follows completed loans", null, 'critic', { inferred: true, status: 'proposed' });
n('a_council', 'assumption', 'Councils count shared tools towards climate targets', null, 'systems');

// futures
const objection = { id: 'o_1', by: person('Participant'), text: 'Our local branch has a sewing machine. The drill is two buses away.', premise: 'Every branch stocks what its neighbours need', at: AT };
n('c_nearby', 'consequence', 'A tool nearby for everyone', 2030, 'systems', { status: 'contested', objections: [objection] });
n('c_fares', 'consequence', 'A free loan costs two bus fares', 2033, 'systems');
n('c_unwanted', 'consequence', 'Slow service makes a tool look unwanted', 2036, 'systems');
n('c_fewer', 'consequence', 'Households buy fewer drills', 2032, 'systems');
n('c_special', 'consequence', 'Branches specialise in different tools', 2033, 'systems');
n('c_repair', 'consequence', 'Repair skills spread through the neighbourhood', 2035, 'systems');
n('c_staff', 'consequence', 'Staff time shifts from the counter to logistics', 2034, 'systems');
n('c_weekend', 'consequence', 'Weekend demand outstrips the stock', 2031, 'systems');
n('c_tips', 'consequence', 'Residents trade tips on bus routes to collections', 2038, 'narrator');
n('c_queue', 'consequence', 'Popular tools earn their shelf space', 2038, 'scenarios');
n('c_cancel', 'consequence', 'Requests that never become loans go uncounted', 2035, 'critic');
n('u_pay', 'uncertainty', 'Who pays?', 2037, 'scenarios');
n('u_move', 'uncertainty', 'Do tools travel, or people?', 2036, 'scenarios');
const pref = [{ by: person('Participant'), at: AT }];
n('sc_trail', 'scenario', 'The tool trail', 2040, 'scenarios', { band: 'plausible', bandReason: 'Branches already differ in what they stock.' });
n('sc_van', 'scenario', 'The night van', 2040, 'scenarios', { band: 'plausible', bandReason: 'Needs a transfer route the city does not run yet.', prefs: pref });
n('sc_counter', 'scenario', 'The hire counter', 2040, 'scenarios', { band: 'probable', bandReason: 'Fees follow budget pressure.' });
n('sc_slot', 'scenario', 'The delivery slot', 2040, 'scenarios', { band: 'possible', bandReason: 'Requires a full shared catalogue.' });
n('w_recall', 'wildcard', 'A recall takes every cordless drill out of circulation', 2038, 'scenarios');
n('p_mira', 'persona', 'Mira, 67, needs a drill for Saturday', 2040, 'narrator');
n('ar_slip', 'artefact', 'Reservation 014: ready Monday morning', 2040, 'narrator');
n('t_counter', 'tension', 'Faster transfers compete with time at the counter', 2035, 'critic');
n('ac_pilot', 'action', 'Two branches try one transfer route', 2027, 'strategist');

// a proposed comparison branch: the drill travels instead of the borrower
const cmp = { branch: 'cmp_1', status: 'proposed' };
n('v_travel', 'assumption', 'What if the drill travels?', null, 'orchestrator', cmp);
n('v_transfer', 'consequence', 'Staff have to arrange a transfer', 2031, 'systems', cmp);
n('v_late', 'consequence', 'The drill might arrive too late for the job', 2033, 'systems', cmp);

const E = [];
let k = 0;
const e = (from, to, verb, because, assumptions = [], evidence = [], extra = {}) => E.push({
  id: 'e_' + (++k).toString(36).padStart(2, '0'), from, to, verb, ...(because ? { because } : {}), assumptions, evidence,
  author: agent(extra.by || 'systems'), status: 'accepted', branch: 'main', version: 1, ...extra,
});

e('idea', 'c_nearby', 'may_lead_to', 'A branch in every neighbourhood puts a collection point within walking distance.', ['a_stock'], ['s_mitte'], { status: 'contested', objections: [objection] });
e('c_nearby', 'a_stock', 'rests_on', null, [], [], { by: 'critic' });
e('s_mitte', 'c_nearby', 'evidence_for', null, [], [], { by: 'scout' });
e('s_mitte', 'a_travel', 'evidence_for', null, [], [], { by: 'scout' });
e('idea', 'c_special', 'may_lead_to', 'Branches with little space pick a focus.', ['a_travel']);
e('idea', 'c_repair', 'may_lead_to', 'Shared tools come with shared know-how.', [], ['s_repair']);
e('s_repair', 'c_repair', 'evidence_for', null, [], [], { by: 'scout' });
e('d_climate', 'idea', 'affects', 'Climate targets give councils a reason to fund sharing.', ['a_council']);
e('d_climate', 'a_council', 'rests_on', null);
e('c_nearby', 'c_fares', 'may_lead_to', "The drill sits at one branch, so 'nearby' means a bus ride.", ['a_travel'], ['s_mitte']);
e('c_fares', 'a_travel', 'rests_on', null);
e('c_nearby', 'c_fewer', 'may_lead_to', 'If borrowing is easy, buying matters less.', ['a_stock'], ['s_leipzig']);
e('c_nearby', 'c_weekend', 'may_lead_to', 'Most repairs happen at the weekend.', ['a_stock']);
e('s_leipzig', 'd_share', 'evidence_for', null, [], [], { by: 'scout' });
e('d_share', 'c_fewer', 'amplifies', 'People already rent what they rarely use.', [], ['s_leipzig']);
e('d_climate', 'd_share', 'amplifies', 'Consumption targets favour sharing over owning.', ['a_council']);
e('s_budget', 'd_budget', 'evidence_for', null, [], [], { by: 'scout' });
// the feedback loop: fares -> unwanted -> budget pressure -> fares
e('c_fares', 'c_unwanted', 'may_lead_to', 'People who give up leave no trace in the loan count.', ['a_loans']);
e('c_unwanted', 'd_budget', 'amplifies', 'Low recorded demand weakens the case for funding.', ['a_loans']);
e('d_budget', 'c_fares', 'may_lead_to', 'Cuts concentrate tools in fewer branches.', ['a_travel'], ['s_budget']);
e('c_unwanted', 'a_loans', 'rests_on', null, [], [], { by: 'critic' });
e('c_fares', 'st_carless', 'affects', 'Fares fall on those without a car.', ['a_travel']);
e('c_fewer', 'st_shops', 'affects', 'Fewer drills are sold locally.', ['a_stock']);
e('c_special', 'c_tips', 'may_lead_to', 'Specialised branches reward knowing the routes.', ['a_travel']);
e('c_weekend', 'c_staff', 'may_lead_to', 'Peaks mean moving tools between branches.', ['a_single']);
e('c_staff', 'a_single', 'rests_on', null);
e('c_staff', 'st_staff', 'affects', 'Transfers take time away from helping borrowers.', ['a_single']);
e('c_staff', 't_counter', 'may_lead_to', 'Time spent on transfers is not spent at the counter.', ['a_single']);
e('s_cargo', 'c_staff', 'evidence_for', null, [], [], { by: 'scout' });
e('c_fares', 'u_move', 'may_lead_to', 'Whether fares matter depends on who moves.', ['a_travel']);
e('d_budget', 'u_pay', 'may_lead_to', 'Budget pressure opens the question of fees.', [], ['s_budget']);
for (const s of ['sc_trail', 'sc_van', 'sc_counter', 'sc_slot']) { e('u_pay', s, 'varies', null, [], [], { by: 'scenarios' }); e('u_move', s, 'varies', null, [], [], { by: 'scenarios' }); }
e('sc_van', 'w_recall', 'responds_to', null, [], [], { by: 'scenarios' });
e('sc_trail', 'w_recall', 'responds_to', null, [], [], { by: 'scenarios' });
e('p_mira', 'sc_van', 'part_of', null, [], [], { by: 'narrator' });
e('ar_slip', 'sc_van', 'part_of', null, [], [], { by: 'narrator' });
e('ar_slip', 'c_cancel', 'may_lead_to', 'A Monday slot is too late for a Saturday job.', ['a_single']);
e('c_cancel', 'c_unwanted', 'may_lead_to', 'Unrecorded demand looks like no demand.', ['a_loans']);
e('c_tips', 'sc_trail', 'part_of', null, [], [], { by: 'scenarios' });
e('c_queue', 'sc_counter', 'part_of', null, [], [], { by: 'scenarios' });
e('ac_pilot', 'sc_van', 'backcasts_to', null, [], [], { by: 'strategist' });
// the comparison branch (ghost)
e('c_nearby', 'v_travel', 'rests_on', null, [], [], { ...cmp, by: 'orchestrator' });
e('c_nearby', 'v_transfer', 'may_lead_to', 'If the drill travels, someone has to move it.', ['v_travel'], [], cmp);
e('v_transfer', 'v_late', 'may_lead_to', 'Transfers run on a timetable, jobs do not.', ['v_travel'], ['s_cargo'], cmp);

export const nodes = N;
export const edges = E;
export const fixture = { nodes: N, edges: E, settings };

/** A larger synthetic graph for performance checks: ~count nodes hanging off the fixture. */
export function stress(count = 300) {
  const nodes = N.map((x) => ({ ...x })), edges = E.map((x) => ({ ...x }));
  const types = ['consequence', 'consequence', 'signal', 'driver', 'stakeholder', 'assumption', 'uncertainty', 'action', 'tension', 'persona'];
  let seed = 7; const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  for (let i = nodes.length; i < count; i++) {
    const parent = nodes[Math.floor(rnd() * nodes.length)];
    const type = types[Math.floor(rnd() * types.length)];
    const id = 'x_' + i;
    const year = Math.min(2040, Math.max(2026, (parent.year || 2030) + Math.floor(rnd() * 4)));
    nodes.push({ id, type, text: `Synthetic claim ${i}`, year, author: agent('systems'), status: 'proposed', branch: 'main', version: 1 });
    edges.push({ id: 'xe_' + i, from: parent.id, to: id, verb: 'may_lead_to', because: 'Synthetic.', assumptions: ['a_stock'], evidence: [], author: agent('systems'), status: 'proposed', branch: 'main', version: 1 });
  }
  return { nodes, edges, settings };
}
